// Reading source code: real git, against a small repository made for the test.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execGit, GitError, normalizePath, parseRemote, SourceReader, type GitRunner, type SourceFindResult, type SourceRef } from "../src/knowledge/sources.js";

let tmp: string;
let repoUrl: string;
let revision: string;
/** A later commit, which no knowledge base was built from. */
let later: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
  }).trim();

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "universe-sources-"));
  const work = path.join(tmp, "repo");
  const file = (rel: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(work, rel)), { recursive: true });
    writeFileSync(path.join(work, rel), content);
  };
  mkdirSync(work);
  git(work, "init", "--quiet");
  file("src/charge.js", Array.from({ length: 1000 }, (_, i) => `const line${i + 1} = ${i + 1};`).join("\n") + "\n");
  file("src/server.js", "export const port = 8080;\n");
  file(".env", "PAYMENT_KEY=real-looking-secret\n");
  file(".env.example", "PAYMENT_KEY=\n");
  file("deploy/tls/server.pem", "-----BEGIN PRIVATE KEY-----\n");
  file("config/secrets/token.txt", "token\n");
  file("src/credentials/service.ts", ["export class CredentialsService {", '  password = "Sup3rS3cret";', "}", "-----BEGIN PRIVATE KEY-----", "abc", "-----END PRIVATE KEY-----", ""].join("\n"));
  file("src/credentials/credentials.json", "{}\n");
  file("docs/notes.md", "# Notes\n");
  file("src/settings.ts", ['export const retries = setting("Pay.Retries", 4);', "// pay.retries: how often a payment is tried", ""].join("\n"));
  file("src/pay/pay.test.ts", 'set("pay.retries", 1);\n');
  file("src/rows.ts", "const twice = rows[0] * 2;\n");
  file("src/pay/use.ts", 'const n = get("pay.retries");\n');
  file("src/many.txt", Array.from({ length: 9 }, () => "again and again").join("\n") + "\n");
  file("src/long.js", `const a = "${"x".repeat(400)}needle in a haystack${"y".repeat(400)}";\n`);
  for (let i = 0; i < 40; i++) file(`src/copies/copy${i}.txt`, "the same line\n");
  file("assets/big.txt", "x".repeat(1024 * 1024 + 10));
  file("assets/blob.dat", Buffer.from([0x50, 0x4b, 0x00, 0x01, 0x02]));
  git(work, "add", "-A");
  // A symbolic link, made without the file system (works on Windows too).
  const target = execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: work, input: ".env", encoding: "utf8" }).trim();
  git(work, "update-index", "--add", "--cacheinfo", `120000,${target},src/config-link`);
  git(work, "commit", "--quiet", "-m", "test repository");
  revision = git(work, "rev-parse", "HEAD");
  file("src/settings.ts", 'export const retries = setting("pay.retries", 9);\n');
  git(work, "commit", "--quiet", "-am", "later");
  later = git(work, "rev-parse", "HEAD");
  repoUrl = pathToFileURL(work).href;
});

afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));

function reader(options: Partial<ConstructorParameters<typeof SourceReader>[0]> = {}) {
  return new SourceReader({
    cacheDir: path.join(tmp, `cache-${Math.random().toString(36).slice(2)}`),
    gitHome: null,
    allowedHosts: null,
    allowFileRemotesForTests: true,
    ...options,
  });
}

const source = (over: Partial<SourceRef> = {}): SourceRef => ({
  id: "shop",
  from: repoUrl,
  revision,
  kind: "git",
  excludes: [],
  ...over,
});

async function reason(r: SourceReader, s: SourceRef, p: string): Promise<string> {
  const result = await r.read(s, { path: p });
  if (result.ok) throw new Error(`expected ${p} to be refused`);
  return result.reason;
}

describe.concurrent("SourceReader", () => {
  it("reads numbered lines at the pinned revision", async () => {
    const result = await reader().read(source(), { path: "src/charge.js", startLine: 61, endLine: 85 });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file).toMatchObject({ sourceId: "shop", path: "src/charge.js", revision, startLine: 61, endLine: 85, totalLines: 1000 });
    expect(result.file.text.split("\n")[0]).toBe("61| const line61 = 61;");
    expect(result.file.text.trim().split("\n")).toHaveLength(25);
    // file:// repos have no web page to link to.
    expect(result.file.url).toBeNull();
  });

  it("caps how many lines one read returns", async () => {
    const result = await reader().read(source(), { path: "./src//charge.js" });
    expect(result.ok && [result.file.path, result.file.startLine, result.file.endLine]).toEqual(["src/charge.js", 1, 400]);
    const tail = await reader().read(source(), { path: "src/charge.js", startLine: 990, endLine: 2000 });
    expect(tail.ok && [tail.file.startLine, tail.file.endLine]).toEqual([990, 1000]);
    expect(await reason(reader(), source(), "src/server.js").catch(() => "ok")).toBe("ok");
  });

  it("refuses paths that leave the repository", () => {
    for (const p of ["../etc/passwd", "src/../../x", "/etc/passwd", "C:/Windows/win.ini", "src\\charge.js", "--output=x", "", "a\u0000b"]) {
      expect(typeof normalizePath(p), p).toBe("object");
    }
    expect(normalizePath("./src//a.js")).toBe("src/a.js");
  });

  it("never reads secrets or other excluded files, but reads example env files", async () => {
    const r = reader();
    expect(await reason(r, source(), ".env")).toMatch(/never read.*\*\*\/\.env/);
    expect(await reason(r, source(), "deploy/tls/server.pem")).toMatch(/never read/);
    expect(await reason(r, source(), "config/secrets/token.txt")).toMatch(/never read/);
    expect((await r.read(source(), { path: ".env.example" })).ok).toBe(true);
    // A T0 can add excludes, for the whole project or one source.
    expect(await reason(r, source({ excludes: ["docs/"] }), "docs/notes.md")).toMatch(/matches docs\//);
  });

  it("reads programs that handle credentials, with the secrets removed", async () => {
    const r = reader();
    const whole = await r.read(source(), { path: "src/credentials/service.ts" });
    expect(whole.ok && whole.file.text.split("\n").slice(0, 5)).toEqual([
      "1| export class CredentialsService {",
      '2|   password = "[REDACTED:secret]";',
      "3| }",
      "4| [REDACTED:private-key]",
      "5| [REDACTED:private-key]",
    ]);
    // Also when the lines asked for don't show that a private key started above them.
    const part = await r.read(source(), { path: "src/credentials/service.ts", startLine: 5, endLine: 5 });
    expect(part.ok && part.file.text).toBe("5| [REDACTED:private-key]\n");
    expect(await reason(r, source(), "src/credentials/credentials.json")).toMatch(/never read/);
  });

  it("refuses symbolic links, folders, binary, large and missing files", async () => {
    const r = reader();
    expect(await reason(r, source(), "src/config-link")).toMatch(/symbolic link/);
    expect(await reason(r, source(), "src")).toMatch(/is a folder\. It holds: charge\.js, config-link, copies, credentials, .*server\.js/);
    expect(await reason(r, source(), "assets/blob.dat")).toMatch(/binary/);
    expect(await reason(r, source(), "assets/big.txt")).toMatch(/too large/);
    expect(await reason(r, source(), "src/nope.js")).toMatch(/there's no src\/nope\.js/);
  });

  it("refuses remotes it shouldn't fetch", async () => {
    const strict = reader({ allowFileRemotesForTests: false });
    expect(await reason(strict, source(), "src/server.js")).toMatch(/only https:\/\/ and ssh|file URLs aren't allowed/);
    for (const [from, why] of [
      ["ext::sh -c touch% /tmp/pwned", /remote helpers/],
      ["C:/repos/shop", /only https|isn't a valid/],
      ["/srv/repos/shop.git", /only https/],
      ["http://git.example.com/shop.git", /http URLs aren't allowed/],
      ["https://user:pass@git.example.com/shop.git", /credentials in URLs/],
      ["-uhttps://x/y", /isn't a valid git URL/],
    ] as const) {
      expect(await reason(strict, source({ from }), "src/server.js"), from).toMatch(why);
    }
    const allowlisted = reader({ allowedHosts: ["github.com"] });
    expect(await reason(allowlisted, source({ from: "https://git.example.com/shop.git" }), "a.js")).toMatch(/isn't allowed to fetch from/);
    expect(await reason(reader(), source({ kind: "local-git" }), "a.js")).toMatch(/isn't a git repository universe can fetch/);
    expect(await reason(reader(), source({ revision: "sha256:abc" }), "a.js")).toMatch(/revision .* isn't known/);
  });

  it("says when a revision can't be found", async () => {
    const missing = "0123456789abcdef0123456789abcdef01234567";
    expect(await reason(reader(), source({ revision: missing }), "src/server.js")).toMatch(/couldn't be fetched/);
  });

  it("answers while a slow clone carries on in the background", async () => {
    let release!: () => void;
    const slow: GitRunner = (args) =>
      args[0] === "init" ? new Promise((resolve) => (release = () => resolve(Buffer.alloc(0)))) : Promise.reject(new Error("no"));
    const r = reader({ git: slow, readTimeoutMs: 50 });
    expect(await reason(r, source({ from: "https://git.example.com/shop.git" }), "a.js")).toMatch(/still being fetched/);
    release();
  });

  it("runs git with argument lists that end options before URLs and paths", async () => {
    const calls: (readonly string[])[] = [];
    const recording: GitRunner = (args, opts) => {
      calls.push(args);
      expect(opts.env.GIT_TERMINAL_PROMPT).toBe("0");
      expect(opts.env.GIT_ALLOW_PROTOCOL).toBe("file:https:ssh");
      return execFileSync("git", args, { env: opts.env, encoding: "buffer", maxBuffer: opts.maxBytes }) as unknown as Promise<Buffer>;
    };
    const r = reader({ git: async (args, opts) => recording(args, opts) });
    expect((await r.read(source(), { path: "src/server.js" })).ok).toBe(true);
    const fetch = calls.find((a) => a.includes("fetch"))!;
    expect(fetch.slice(2)).toEqual(["fetch", "--quiet", "--no-tags", "--depth=1", "--", repoUrl, `+${revision}:refs/universe/${revision}`]);
    const lsTree = calls.find((a) => a.includes("ls-tree"))!;
    expect(lsTree.slice(-2)).toEqual(["--", "src/server.js"]);
  });
});

describe.concurrent("find", () => {
  const paths = (r: SourceFindResult) => (r.ok ? r.files.map((f) => f.path) : r.reason);
  let r: SourceReader;
  beforeAll(() => {
    r = reader();
  });

  it("finds text in all files at the pinned revision, with tests last", async () => {
    const result = await r.find(source(), { text: "PAY.retries" });
    expect(result).toEqual({
      ok: true,
      more: false,
      files: [
        { sourceId: "shop", path: "src/pay/use.ts", test: false, lines: ['1| const n = get("pay.retries");'], total: 1 },
        {
          sourceId: "shop",
          path: "src/settings.ts",
          test: false,
          lines: ['1| export const retries = setting("Pay.Retries", 4);', "2| // pay.retries: how often a payment is tried"],
          total: 2,
        },
        { sourceId: "shop", path: "src/pay/pay.test.ts", test: true, lines: ['1| set("pay.retries", 1);'], total: 1 },
      ],
    });
  });

  it("looks only under a path when one is given", async () => {
    expect(paths(await r.find(source(), { text: "pay.retries", path: "src/pay" }))).toEqual(["src/pay/use.ts", "src/pay/pay.test.ts"]);
    expect(paths(await r.find(source(), { text: "pay.retries", path: "src/settings.ts" }))).toEqual(["src/settings.ts"]);
    expect(paths(await r.find(source(), { text: "pay.retries", path: "src/*.ts" }))).toEqual([]);
    expect(paths(await r.find(source(), { text: "pay.retries", path: "../elsewhere" }))).toMatch(/can't go up/);
  });

  it("never finds secrets, in excluded files or in code, not even a guess that is right", async () => {
    for (const text of ["PAYMENT_KEY=real", "real-looking-secret", "BEGIN PRIVATE KEY", "Sup3rS3cret", "Sup3", "abc"]) {
      expect(paths(await r.find(source(), { text }))).toEqual([]);
    }
    expect(await r.find(source(), { text: "password =" })).toMatchObject({
      files: [{ path: "src/credentials/service.ts", lines: ['2| password = "[REDACTED:secret]";'] }],
    });
    expect(paths(await r.find(source(), { text: "payment_key" }))).toEqual([".env.example"]);
    expect(paths(await r.find(source({ excludes: ["src/pay/"] }), { text: "pay.retries" }))).toEqual(["src/settings.ts"]);
    expect(paths(await r.find(source(), { text: "payment_key", path: ".env" }))).toEqual([]);
  });

  it("takes the text as it stands, never as a pattern or an option", async () => {
    expect(paths(await r.find(source(), { text: "rows[0] *" }))).toEqual(["src/rows.ts"]);
    expect(paths(await r.find(source(), { text: "pay.r.tries" }))).toEqual([]);
    expect(paths(await r.find(source(), { text: ".*" }))).toMatch(/at least 3 characters/);
    expect(paths(await r.find(source(), { text: "--open-files-in-pager=touch x" }))).toEqual([]);
    expect(paths(await r.find(source(), { text: "retries\nport" }))).toMatch(/single line/);
  });

  it("caps what it returns", async () => {
    const many = await r.find(source(), { text: "again" });
    expect(many.ok && many.files[0]).toMatchObject({ total: 9, lines: { length: 5 } });
    const copies = await r.find(source(), { text: "the same line" });
    expect(copies.ok && [copies.files.length, copies.more]).toEqual([32, true]);
    const long = await r.find(source(), { text: "needle in a haystack" });
    expect(long.ok && long.files[0]!.lines[0]).toMatch(/^1\| …x+needle in a haystacky+…$/);
    expect(long.ok && long.files[0]!.lines[0]!.length).toBeLessThan(260);
  });

  it("follows the knowledge base to a new revision, and keeps the old one", async () => {
    const cacheDir = path.join(tmp, "cache-two-revisions");
    const r = reader({ cacheDir });
    const setting = async (rev: string) => {
      const found = await r.find(source({ revision: rev }), { text: "pay.retries", path: "src/settings.ts" });
      return found.ok ? found.files[0]!.lines[0] : found.reason;
    };
    expect(await setting(revision)).toContain(", 4)");
    expect(await setting(later)).toContain(", 9)");
    // git's own clean-up removes what nothing refers to.
    git(path.join(cacheDir, ...cachePath()), "gc", "--quiet", "--prune=now");
    expect(await setting(revision)).toContain(", 4)");
  });

  it("still reads files, but doesn't search, when the git host won't give out one revision", async () => {
    const refusing: GitRunner = (args, opts) => (args.includes("--depth=1") ? Promise.reject(new GitError("not our ref", false, 128)) : execGit(args, opts));
    const cacheDir = path.join(tmp, "cache-refusing");
    const r = reader({ git: refusing, cacheDir });
    expect((await r.read(source(), { path: "src/server.js" })).ok).toBe(true);
    expect(paths(await r.find(source(), { text: "pay.retries" }))).toMatch(/can't be searched.*read with read_source/);
    // It may have been a bad day: the next start tries again.
    expect(paths(await reader({ cacheDir }).find(source(), { text: "pay.retries" }))).toContain("src/settings.ts");
  });

  it("replaces a copy that an earlier universe made, or keeps it when that fails", async () => {
    const old = (name: string) => {
      const cacheDir = path.join(tmp, name);
      const dir = path.join(cacheDir, ...cachePath());
      mkdirSync(path.dirname(dir), { recursive: true });
      git(tmp, "clone", "--bare", "--filter=blob:none", "--no-tags", "--quiet", "--", repoUrl, dir);
      return cacheDir;
    };
    expect(paths(await reader({ cacheDir: old("cache-old") }).find(source(), { text: "pay.retries" }))).toContain("src/settings.ts");

    const refusing: GitRunner = (args, opts) =>
      args.includes("--depth=1") || args[0] === "clone" ? Promise.reject(new GitError("host is down", false, 128)) : execGit(args, opts);
    const r = reader({ cacheDir: old("cache-old-kept"), git: refusing });
    expect((await r.read(source(), { path: "src/server.js" })).ok).toBe(true);
    expect(paths(await r.find(source(), { text: "pay.retries" }))).toMatch(/can't be searched/);
  });
});

/** Where the test repository's copy lives in a cache folder. */
function cachePath(): string[] {
  const remote = parseRemote(repoUrl, true);
  if (typeof remote === "string") throw new Error(remote);
  return remote.cachePath;
}

describe("parseRemote", () => {
  it("accepts https and ssh remotes, with a cache folder per repo", () => {
    expect(parseRemote("https://github.com/GoogleCloudPlatform/microservices-demo.git", false)).toEqual({
      url: "https://github.com/GoogleCloudPlatform/microservices-demo.git",
      host: "github.com",
      cachePath: ["github.com", "GoogleCloudPlatform", "microservices-demo.git"],
    });
    expect(parseRemote("git@gitlab.example.com:team/app.git", false)).toMatchObject({ host: "gitlab.example.com", cachePath: ["gitlab.example.com", "team", "app.git"] });
    expect(parseRemote("ssh://git@git.example.com:7999/shop/../api.git", false)).toMatchObject({ host: "git.example.com" });
    expect((parseRemote("ssh://git@git.example.com/a/../../b.git", false) as { cachePath: string[] }).cachePath).not.toContain("..");
  });
});
