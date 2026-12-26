// Reading and searching the projects' source code, for the read_source and
// find_text tools.
//
// Universe keeps its own bare copy of each source repo, so there is no working
// tree and nothing from a repo is ever run. A copy holds every file of the
// revisions the knowledge bases were built from, and no history: files are read
// (`git cat-file`) and searched (`git grep`) at exactly that revision, so the
// agent sees the code its knowledge describes. When a git host won't give out
// a single revision, or it takes too long, the copy is a partial clone instead
// (`--filter=blob:none`): it fetches each file when it's read, and can't be
// searched.
//
// Hardening:
// - git runs through execFile with an argument list, never a shell, and
//   options end with `--` before any URL or path;
// - only https:// and ssh remotes; never file://, ext:: or local paths, and
//   an optional allowlist of hosts;
// - no prompts, no system git config, and a HOME of universe's own, which
//   holds credentials only if the admin mounted some (UNIVERSE_GIT_HOME);
// - paths are normalized: no `..`, absolute paths or backslashes; symlinks
//   are refused; bigbang's built-in excludes (.env, keys, ...) always apply;
// - passwords, keys and tokens in a file are replaced before an agent sees it;
// - sizes, lines and time are capped.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { Excludes } from "./excludes.js";
import { redactLines } from "./redact.js";
import { sourceFileUrl } from "./source-urls.js";
import type { ProjectContext } from "./store.js";

export const MAX_FILE_BYTES = 1024 * 1024;
export const MAX_LINES = 400;
const MAX_TEXT_CHARS = 40_000;
const FAILURE_COOLDOWN_MS = 5 * 60 * 1000;

export const MIN_FIND_CHARS = 3;
/** At most this many files with matches from one source; the agent narrows a search that finds more. */
export const MAX_FOUND_FILES = 32;
export const MAX_FOUND_LINES = 5;
const MAX_FOUND_CHARS = 240;
const FIND_AT_ONCE = 8;
/** Set in the git config of a copy that holds all files. */
const FULL_COPY = "universe.full";
/** Longer lines are generated or packed, and too long for the redaction rules. */
const MAX_SEARCHED_LINE = 20_000;
// Tests repeat a name often without saying what it means. Mirrors TEST in
// skills/bigbang/scripts/lib/files.mjs.
const TEST =
  /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|spec|specs|e2e|fixtures|testdata|test-[\w-]+)\/|[._-](test|tests|spec|e2e)\.\w+$|(^|\/)(test_[^/]*|conftest)\.py$|(Test|Tests|IT)\.(java|kt|cs)$/;

/** Runs git with an argument list. Throws GitError when git fails. */
export type GitRunner = (
  args: readonly string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number; maxBytes: number },
) => Promise<Buffer>;

export class GitError extends Error {
  constructor(
    message: string,
    readonly timedOut: boolean,
    /** git's exit code, when it ended by itself. */
    readonly exitCode: number | null = null,
  ) {
    super(message);
  }
}

export const execGit: GitRunner = (args, { env, timeoutMs, maxBytes }) =>
  new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      { env, timeout: timeoutMs, maxBuffer: maxBytes, encoding: "buffer", windowsHide: true, shell: false },
      (err, stdout, stderr) => {
        if (!err) return resolve(stdout);
        const timedOut = (err as { killed?: boolean }).killed === true;
        const detail = stderr.toString("utf8").trim().split("\n").at(-1) ?? "";
        reject(new GitError(timedOut ? "git took too long" : detail || err.message, timedOut, typeof err.code === "number" ? err.code : null));
      },
    );
  });

/** A source as the snapshot recorded it. */
export interface SourceRef {
  id: string;
  from: string | null;
  revision: string | null;
  /** state.json's kind: only git sources can be fetched. */
  kind: string | null;
  /** The source's own exclude globs from T0, plus T0 safety.exclude. */
  excludes: readonly string[];
}

export interface SourceFile {
  sourceId: string;
  path: string;
  revision: string;
  startLine: number;
  endLine: number;
  totalLines: number;
  /** The lines, each prefixed with its number: "61| …". */
  text: string;
  url: string | null;
}

export type SourceReadResult = { ok: true; file: SourceFile } | { ok: false; reason: string };

export interface FoundFile {
  sourceId: string;
  path: string;
  test: boolean;
  /** The first matching lines, each prefixed with its number: "61| …". */
  lines: string[];
  /** How many lines match in all. */
  total: number;
}

/** `more`: other files match too. */
export type SourceFindResult = { ok: true; files: FoundFile[]; more: boolean } | { ok: false; reason: string };

/** Which files a copy holds: all of its revisions' files, or only the ones read so far. */
type CopyKind = "full" | "partial";

export interface SourceReaderOptions {
  /** Where the bare copies live, e.g. <data dir>/sources. */
  cacheDir: string;
  /** HOME for git: a mounted folder with credentials (a .gitconfig credential helper, .ssh). Null: an empty one. */
  gitHome: string | null;
  /** Hosts universe may fetch from; null allows any. */
  allowedHosts: readonly string[] | null;
  cloneTimeoutMs?: number;
  readTimeoutMs?: number;
  git?: GitRunner;
  logError?: (err: unknown) => void;
  /** Tests only: accept file:// remotes. Configuration can't set this. */
  allowFileRemotesForTests?: boolean;
}

interface Remote {
  url: string;
  host: string;
  dir: string;
}

export class SourceReader {
  private readonly git: GitRunner;
  private readonly env: NodeJS.ProcessEnv;
  private readonly home: string;
  private readonly cloneTimeoutMs: number;
  private readonly readTimeoutMs: number;
  /** Clones and fetches in progress, by cache folder. */
  private readonly inFlight = new Map<string, Promise<void>>();
  /** Recent failures, by cache folder, so a broken remote isn't retried on every read. */
  private readonly failures = new Map<string, { at: number; reason: string }>();
  /** What kind of copy each cache folder holds, once known. */
  private readonly copies = new Map<string, CopyKind>();

  constructor(private readonly options: SourceReaderOptions) {
    this.git = options.git ?? execGit;
    this.cloneTimeoutMs = options.cloneTimeoutMs ?? 60_000;
    this.readTimeoutMs = options.readTimeoutMs ?? 15_000;
    this.home = options.gitHome ?? path.join(options.cacheDir, ".git-home");
    this.env = gitEnvironment(this.home, options.allowFileRemotesForTests === true);
  }

  /** Starts fetching a source in the background, so the first read is quick. */
  prefetch(source: SourceRef): void {
    const remote = this.remoteFor(source);
    if (typeof remote === "string" || !source.revision || !isRevision(source.revision)) return;
    this.ensure(remote, source.revision).catch((err: unknown) => this.options.logError?.(err));
  }

  async read(source: SourceRef, request: { path: string; startLine?: number; endLine?: number }): Promise<SourceReadResult> {
    const filePath = normalizePath(request.path);
    if (typeof filePath !== "string") return fail(filePath.reason);
    const excludedBy = new Excludes(source.excludes).match(filePath);
    if (excludedBy) return fail(`${filePath} is never read (it matches ${excludedBy}): files like it can hold secrets or aren't source code.`);

    const copy = await this.open(source);
    if ("reason" in copy) return fail(copy.reason);
    try {
      return await this.readFile(copy.remote, source, copy.revision, filePath, request);
    } catch (err) {
      this.options.logError?.(err);
      return fail(`reading ${filePath} failed${err instanceof GitError && err.timedOut ? " (it took too long)" : ""}.`);
    }
  }

  /**
   * Finds `text` in the source's files, as it stands and in upper or lower
   * case, in all files or under one path. Every file returned was loaded and
   * redacted first, and matches in what an agent may see: a search can't
   * reveal a secret, nor confirm a guess at one.
   */
  async find(source: SourceRef, request: { text: string; path?: string }): Promise<SourceFindResult> {
    const { text } = request;
    if (text.trim().length < MIN_FIND_CHARS) return fail(`give at least ${MIN_FIND_CHARS} characters to look for.`);
    if (/[\u0000-\u0008\u000a-\u001f]/.test(text)) return fail("give text from a single line.");
    const under = request.path === undefined ? null : normalizePath(request.path);
    if (under !== null && typeof under !== "string") return fail(under.reason);

    const copy = await this.open(source);
    if ("reason" in copy) return fail(copy.reason);
    const { remote, revision } = copy;
    if (this.copies.get(remote.dir) !== "full") {
      return fail(`${source.id} can't be searched, because its git host only gave out files one by one. Its files can be read with read_source.`);
    }

    try {
      const candidates = await this.grep(remote, revision, text, under);
      const excludes = new Excludes(source.excludes);
      const allowed = candidates.filter((p) => !excludes.match(p));
      const ordered = [...allowed.filter((p) => !TEST.test(p)), ...allowed.filter((p) => TEST.test(p))];

      const files: FoundFile[] = [];
      let next = 0;
      while (next < ordered.length && files.length < MAX_FOUND_FILES) {
        const batch = ordered.slice(next, (next += FIND_AT_ONCE));
        const found = await Promise.all(batch.map((p) => this.matchesIn(remote, source, revision, p, text)));
        files.push(...found.filter((f) => f !== null));
      }
      const more = files.length > MAX_FOUND_FILES || next < ordered.length;
      return { ok: true, files: files.slice(0, MAX_FOUND_FILES), more };
    } catch (err) {
      this.options.logError?.(err);
      return fail(`searching ${source.id} failed or found too much. Look for a longer text, or give a path.`);
    }
  }

  /** The files at `revision` that hold `text`, by path. */
  private async grep(remote: Remote, revision: string, text: string, under: string | null): Promise<string[]> {
    const args = ["--literal-pathspecs", "-C", remote.dir, "grep", "-l", "-z", "-I", "-i", "-F", "--full-name", "-e", text, revision, "--"];
    try {
      const out = await this.git(under ? [...args, under] : args, { env: this.env, timeoutMs: this.readTimeoutMs, maxBytes: 8 * 1024 * 1024 });
      // "<revision>:<path>", each ended by a NUL.
      return out.toString("utf8").split("\0").filter(Boolean).map((p) => p.slice(revision.length + 1));
    } catch (err) {
      if (err instanceof GitError && err.exitCode === 1) return []; // nothing found
      throw err;
    }
  }

  private async matchesIn(remote: Remote, source: SourceRef, revision: string, filePath: string, text: string): Promise<FoundFile | null> {
    const lines = await this.load(remote, source, revision, filePath);
    if (!Array.isArray(lines)) return null;
    const wanted = text.toLowerCase();
    const shown: string[] = [];
    let total = 0;
    lines.forEach((line, i) => {
      const at = line.length > MAX_SEARCHED_LINE ? -1 : line.toLowerCase().indexOf(wanted);
      if (at === -1) return;
      total++;
      if (shown.length < MAX_FOUND_LINES) shown.push(`${i + 1}| ${excerpt(line, at, wanted.length)}`);
    });
    return total ? { sourceId: source.id, path: filePath, test: TEST.test(filePath), lines: shown, total } : null;
  }

  /** Gets a source ready to read at its revision, or says why it can't be. */
  private async open(source: SourceRef): Promise<{ remote: Remote; revision: string } | { reason: string }> {
    const remote = this.remoteFor(source);
    if (typeof remote === "string") return { reason: remote };
    const revision = source.revision;
    if (!revision || !isRevision(revision)) return { reason: `the revision of ${source.id} isn't known, so its code can't be read.` };

    const ready = await withDeadline(this.ensure(remote, revision), this.readTimeoutMs);
    if (ready === "timeout") return { reason: `${source.id} is still being fetched. Try again in a minute, or answer from the knowledge base.` };
    if (ready instanceof Error) return { reason: `${source.id} couldn't be fetched (${ready.message}). Answer from the knowledge base.` };
    return { remote, revision };
  }

  /** A file's lines with secrets removed, or why it can't be shown. The path must have passed the excludes. */
  private async load(remote: Remote, source: SourceRef, revision: string, filePath: string): Promise<string[] | { reason: string }> {
    const run = (args: string[], maxBytes = 64 * 1024) =>
      this.git(["-C", remote.dir, ...args], { env: this.env, timeoutMs: this.readTimeoutMs, maxBytes });

    // "<mode> <type> <object> <size>\t<path>", or nothing when there's no such path.
    const entry = (await run(["ls-tree", "-z", "-l", "--full-tree", revision, "--", filePath])).toString("utf8").split("\0")[0] ?? "";
    const m = entry.match(/^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t/);
    if (!m) return { reason: `there's no ${filePath} in ${source.id} at ${revision.slice(0, 12)}.` };
    const [, mode, type, object, size] = m as unknown as [string, string, string, string, string];
    if (mode === "120000") return { reason: `${filePath} is a symbolic link; links aren't followed.` };
    if (type === "tree") {
      const names = (await run(["ls-tree", "-z", "--name-only", revision, "--", `${filePath}/`]))
        .toString("utf8")
        .split("\0")
        .filter(Boolean)
        .map((n) => n.slice(filePath.length + 1));
      return { reason: `${filePath} is a folder. It holds: ${names.slice(0, 100).join(", ")}${names.length > 100 ? ", …" : ""}` };
    }
    if (type !== "blob") return { reason: `${filePath} isn't a file (it's a ${type}).` };

    if (Number(size) > MAX_FILE_BYTES) return { reason: `${filePath} is too large to read (${Math.round(Number(size) / 1024)} KB).` };
    const content = await run(["cat-file", "blob", object], MAX_FILE_BYTES + 1024);
    if (content.subarray(0, 8000).includes(0)) return { reason: `${filePath} is a binary file.` };

    // All lines, not only the ones asked for: a private key can start above them.
    const lines = redactLines(content.toString("utf8").replace(/\r\n/g, "\n").split("\n"));
    if (lines.at(-1) === "") lines.pop();
    return lines;
  }

  private async readFile(
    remote: Remote,
    source: SourceRef,
    revision: string,
    filePath: string,
    request: { startLine?: number; endLine?: number },
  ): Promise<SourceReadResult> {
    const lines = await this.load(remote, source, revision, filePath);
    if (!Array.isArray(lines)) return fail(lines.reason);
    const total = lines.length;
    const start = Math.max(1, request.startLine ?? 1);
    if (start > Math.max(total, 1)) return fail(`${filePath} has only ${total} lines.`);
    let end = Math.min(total, request.endLine ?? start + MAX_LINES - 1, start + MAX_LINES - 1);
    if (end < start) end = start;

    let text = "";
    for (let n = start; n <= end; n++) {
      const line = `${n}| ${lines[n - 1] ?? ""}\n`;
      if (text.length + line.length > MAX_TEXT_CHARS) {
        end = n - 1;
        break;
      }
      text += line;
    }
    if (end < start) return fail(`line ${start} of ${filePath} is too long to show.`);

    return {
      ok: true,
      file: {
        sourceId: source.id,
        path: filePath,
        revision,
        startLine: start,
        endLine: end,
        totalLines: total,
        text,
        url: sourceFileUrl(source.from, revision, filePath, { start, end }),
      },
    };
  }

  /** The remote to fetch and its cache folder, or why the source can't be read. */
  private remoteFor(source: SourceRef): Remote | string {
    if (source.kind && source.kind !== "git") {
      return `${source.id} isn't a git repository universe can fetch (bigbang read it as "${source.kind}"). Answer from the knowledge base.`;
    }
    if (!source.from) return `universe doesn't know where ${source.id} lives. Answer from the knowledge base.`;
    const remote = parseRemote(source.from, this.options.allowFileRemotesForTests === true);
    if (typeof remote === "string") return `${source.id} can't be fetched: ${remote}. Answer from the knowledge base.`;
    const allowed = this.options.allowedHosts;
    if (allowed && remote.host !== "" && !allowed.some((h) => h.toLowerCase() === remote.host)) {
      return `${source.id} is on ${remote.host}, which universe isn't allowed to fetch from (UNIVERSE_GIT_ALLOWED_HOSTS).`;
    }
    return { url: remote.url, host: remote.host, dir: path.join(this.options.cacheDir, ...remote.cachePath) };
  }

  /** Makes sure the cache has `revision`: makes the copy on first use, fetches when the revision is new. */
  private ensure(remote: Remote, revision: string): Promise<void> {
    const key = remote.dir;
    const failed = this.failures.get(key);
    if (failed && Date.now() - failed.at < FAILURE_COOLDOWN_MS) return Promise.reject(new GitError(failed.reason, false));

    const previous = this.inFlight.get(key) ?? Promise.resolve();
    const next = previous
      .catch(() => {})
      .then(() => this.fetchRevision(remote, revision))
      .then(
        () => {
          this.failures.delete(key);
        },
        (err: unknown) => {
          const reason = err instanceof Error ? err.message.slice(0, 200) : "git failed";
          this.failures.set(key, { at: Date.now(), reason });
          throw new GitError(reason, err instanceof GitError && err.timedOut);
        },
      )
      .finally(() => {
        if (this.inFlight.get(key) === next) this.inFlight.delete(key);
      });
    this.inFlight.set(key, next);
    return next;
  }

  private async fetchRevision(remote: Remote, revision: string): Promise<void> {
    const { dir } = remote;
    mkdirSync(this.home, { recursive: true });
    const kind = this.copies.get(dir) ?? ((await this.isFullCopy(dir)) ? "full" : null);
    if (!kind) return this.makeCopy(remote, revision);
    this.copies.set(dir, kind);
    if (await this.hasCommit(dir, revision)) return;
    await this.fetchInto(dir, remote.url, revision, kind);
    if (!(await this.hasCommit(dir, revision))) throw new GitError(`revision ${revision.slice(0, 12)} isn't in the repository`, false);
  }

  /**
   * Makes the copy next to its final folder, then moves it into place: a failed
   * one leaves nothing half-made. A partial clone from before is replaced, or
   * kept when that doesn't work now: each start of universe tries once.
   */
  private async makeCopy(remote: Remote, revision: string): Promise<void> {
    const { dir, url } = remote;
    mkdirSync(path.dirname(dir), { recursive: true });
    const attempt = async (kind: CopyKind) => {
      const temp = `${dir}.tmp-${process.pid}-${Date.now()}`;
      const opts = { env: this.env, timeoutMs: this.cloneTimeoutMs, maxBytes: 1024 * 1024 };
      try {
        if (kind === "full") await this.git(["init", "--bare", "--quiet", "--", temp], opts);
        else await this.git(["clone", "--bare", "--filter=blob:none", "--no-tags", "--quiet", "--", url, temp], opts);
        if (kind === "full" || !(await this.hasCommit(temp, revision))) await this.fetchInto(temp, url, revision, kind);
        if (!(await this.hasCommit(temp, revision))) throw new GitError(`revision ${revision.slice(0, 12)} isn't in the repository`, false);
        if (kind === "full") await this.git(["-C", temp, "config", FULL_COPY, "true"], opts);
        rmSync(dir, { recursive: true, force: true });
        renameSync(temp, dir);
        this.copies.set(dir, kind);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    };
    try {
      await attempt("full");
    } catch (err) {
      this.options.logError?.(err);
      if (existsSync(dir) && (await this.hasCommit(dir, revision))) this.copies.set(dir, "partial");
      else await attempt("partial");
    }
  }

  /** Fetches one revision: with all its files and no history, or only its list of files. */
  private async fetchInto(dir: string, url: string, revision: string, kind: CopyKind): Promise<void> {
    // The ref keeps git's own clean-up from removing the revision.
    const what = kind === "full" ? ["--depth=1", "--", url, `+${revision}:refs/universe/${revision}`] : ["--filter=blob:none", "origin", revision];
    await this.git(["-C", dir, "fetch", "--quiet", "--no-tags", ...what], { env: this.env, timeoutMs: this.cloneTimeoutMs, maxBytes: 1024 * 1024 });
  }

  private async isFullCopy(dir: string): Promise<boolean> {
    if (!existsSync(dir)) return false;
    try {
      const out = await this.git(["-C", dir, "config", "--get", FULL_COPY], { env: this.env, timeoutMs: this.readTimeoutMs, maxBytes: 1024 });
      return out.toString("utf8").trim() === "true";
    } catch {
      return false;
    }
  }

  private async hasCommit(dir: string, revision: string): Promise<boolean> {
    try {
      await this.git(["-C", dir, "cat-file", "-e", `${revision}^{commit}`], { env: this.env, timeoutMs: this.readTimeoutMs, maxBytes: 1024 });
      return true;
    } catch {
      return false;
    }
  }
}

/** A snapshot's sources, with the excludes its T0 adds for each. */
export function sourcesOf(context: ProjectContext): SourceRef[] {
  return context.freshness.sources.map((s) => ({
    id: s.id,
    from: s.from,
    revision: s.revision,
    kind: s.kind,
    excludes: [...context.hints.excludes, ...(context.hints.sources[s.id]?.excludes ?? [])],
  }));
}

function fail(reason: string): { ok: false; reason: string } {
  return { ok: false, reason };
}

/** The part of a line around a match. */
function excerpt(line: string, at: number, length: number): string {
  if (line.length <= MAX_FOUND_CHARS) return line.trim();
  const start = Math.max(0, at - Math.max(0, Math.floor((MAX_FOUND_CHARS - length) / 2)));
  const end = Math.min(line.length, start + MAX_FOUND_CHARS);
  return `${start > 0 ? "…" : ""}${line.slice(start, end).trim()}${end < line.length ? "…" : ""}`;
}

function isRevision(revision: string): boolean {
  return /^[0-9a-f]{7,64}$/i.test(revision);
}

/** A repo-relative path with forward slashes, or why it isn't acceptable. */
export function normalizePath(input: string): string | { reason: string } {
  const p = input.trim();
  if (!p) return { reason: "give a file path inside the repository." };
  if (p.length > 1024) return { reason: "that path is too long." };
  if (/[\u0000-\u001f]/.test(p)) return { reason: "that path has control characters." };
  if (p.includes("\\")) return { reason: "use forward slashes in paths." };
  if (p.startsWith("/") || /^[A-Za-z]:/.test(p)) return { reason: "give a path inside the repository, not an absolute one." };
  const parts = p.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.some((s) => s === "..")) return { reason: "paths can't go up out of the repository (..)." };
  if (parts.length === 0) return { reason: "give a file path inside the repository." };
  if (parts[0]!.startsWith("-")) return { reason: "that path isn't valid." };
  return parts.join("/");
}

/** Checks a clone URL and works out its cache folder. A string result is why it's refused. */
export function parseRemote(from: string, allowFile: boolean): { url: string; host: string; cachePath: string[] } | string {
  const url = from.trim();
  if (/^[A-Za-z][A-Za-z0-9+.-]*::/.test(url)) return "remote helpers (such as ext::) aren't allowed";
  if (!url || /[\s\u0000-\u001f]/.test(url) || url.startsWith("-")) return "its address isn't a valid git URL";

  if (allowFile && url.startsWith("file://")) {
    const digest = createHash("sha256").update(url).digest("hex").slice(0, 16);
    return { url, host: "", cachePath: ["_local", `${digest}.git`] };
  }

  const scp = url.match(/^(?:([A-Za-z0-9._-]+)@)?([A-Za-z0-9.-]+):(?!\/\/)([^:]+)$/);
  if (scp && !/^[A-Za-z]$/.test(scp[2]!)) {
    return { url, host: scp[2]!.toLowerCase(), cachePath: cachePathFor(scp[2]!, scp[3]!) };
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "only https:// and ssh git URLs are allowed, not local paths";
  }
  if (parsed.protocol === "https:") {
    if (parsed.password || parsed.username) return "credentials in URLs aren't used; mount them instead (see universe's README)";
  } else if (parsed.protocol !== "ssh:") {
    return `${parsed.protocol.replace(/:$/, "")} URLs aren't allowed; only https:// and ssh`;
  }
  if (!parsed.hostname) return "its address has no host";
  return { url, host: parsed.hostname.toLowerCase(), cachePath: cachePathFor(parsed.hostname, parsed.pathname) };
}

function cachePathFor(host: string, repoPath: string): string[] {
  const safe = (s: string) => (s.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+$/, "_") || "_");
  const parts = repoPath.replace(/\.git\/?$/, "").split("/").filter(Boolean).map(safe);
  if (parts.length === 0) parts.push("_");
  parts[parts.length - 1] = `${parts.at(-1)}.git`;
  return [safe(host.toLowerCase()), ...parts];
}

/** git's environment: nothing from the user's own git setup, no prompts, only the allowed protocols. */
function gitEnvironment(home: string, allowFile: boolean): NodeJS.ProcessEnv {
  const passThrough = [
    "PATH",
    "Path",
    "SystemRoot",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    // Corporate networks: proxies and certificate authorities.
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
    "NO_PROXY",
    "no_proxy",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "GIT_SSL_CAINFO",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of passThrough) if (process.env[key] !== undefined) env[key] = process.env[key];
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_ALLOW_PROTOCOL: allowFile ? "file:https:ssh" : "https:ssh",
    // Fail rather than ask about unknown SSH hosts: add them to the mounted known_hosts.
    GIT_SSH_COMMAND: "ssh -o BatchMode=yes -o StrictHostKeyChecking=yes",
  };
}

/**
 * Waits for `p` at most `ms`: its error, "timeout", or undefined when it
 * succeeded. `p` carries on after a timeout; a late failure is absorbed here.
 */
async function withDeadline(p: Promise<void>, ms: number): Promise<Error | "timeout" | undefined> {
  const settled = p.then(
    () => undefined,
    (err: unknown) => (err instanceof Error ? err : new Error(String(err))),
  );
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), ms);
  });
  try {
    return await Promise.race([settled, deadline]);
  } finally {
    clearTimeout(timer);
  }
}
