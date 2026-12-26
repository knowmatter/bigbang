// What changed in the sources since the last run, where the cited lines are now, and which
// pages that affects. All of it has one right answer, so /gravity gets it from here.
// Compares what is on this machine: fetching the newest version is the AI's part.
import fs from "node:fs";
import path from "node:path";
import { isFile, lfHash, plural, readJson, sha256, sizeOf } from "./util.mjs";
import { classify, componentsOf, git, headOf, listFiles, mayRead, readSourceFile, splitLines } from "./files.mjs";
import { CODE_KINDS, NOT_MAPPED, REST_PAGE } from "./codemap.mjs";
import { citationsOf, mapCitations, readQuestions } from "./verify.mjs";
import { TOPICS, ownerIn } from "./writing.mjs";
import { statementsOf } from "./review.mjs";
import { redactLines } from "./redact.mjs";

const quietly = (f) => { try { return f(); } catch { return null; } };

// ---------------------------------------------------------------------------
// Where lines of the old file are in the new one

/**
 * hunks: [{o, oc, n, nc}] of a diff without context: oc old lines from o became nc new ones
 * from n. same: nothing in or between lines from..to changed. gone: nothing is left of them.
 */
export function mapRange(hunks, from, to) {
  const place = (l, end) => {
    const h = hunks.find((x) => x.oc && x.o <= l && l < x.o + x.oc);
    if (!h) return l + hunks.filter((x) => (x.oc ? x.o + x.oc - 1 : x.o) < l).reduce((n, x) => n + x.nc - x.oc, 0);
    if (h.oc === h.nc) return h.n + l - h.o;
    // Of removed lines, n is the line before them.
    return end ? h.n + Math.max(h.nc - 1, 0) : h.nc ? h.n : h.n + 1;
  };
  const same = !hunks.some((h) => (h.oc ? h.o <= to && h.o + h.oc > from : h.o >= from && h.o < to));
  const r = { from: place(from), to: place(to, true), same };
  return { ...r, gone: r.to < r.from };
}

const textOf = (lines) => lines.map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);

/** The one place where the same lines stand in the new file, whatever their indentation; or null. */
function findMoved(was, now) {
  const want = textOf(was);
  if (want.join("").length < 20) return null;
  const rows = now.map((l, i) => [textOf([l])[0], i + 1]).filter(([l]) => l);
  const at = rows.map((_, i) => i).filter((i) => want.every((w, k) => rows[i + k]?.[0] === w));
  return at.length === 1 ? { from: rows[at[0]][1], to: rows[at[0] + want.length - 1][1] } : null;
}

const wordsOf = (l) => new Set(l.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []);

/** The line among from..to that has at least half of its words in common with this one, or null. */
function findSimilar(line, now, from, to) {
  const want = wordsOf(line);
  let best = null;
  for (let n = from; n <= to; n++) {
    const has = wordsOf(now[n - 1]);
    const both = [...has].filter((w) => want.has(w)).length;
    const score = both / (has.size + want.size - both);
    if (score >= 0.5 && score > (best?.score ?? 0)) best = { n, score };
  }
  return best?.n ?? null;
}

/**
 * Lines from..to of a changed file: {from, to, state: "same" | "changed" | "gone" | "unknown"}.
 * near: of gone lines, what stands in their place now.
 */
export function follow({ hunks, old, now }, from, to) {
  if (!hunks || !old || !now) return { from, to, state: "unknown" };
  const r = mapRange(hunks, from, to);
  const was = old.slice(from - 1, to);
  if (r.same || (!r.gone && textOf(now.slice(r.from - 1, r.to)).join("\n") === textOf(was).join("\n"))) return { from: r.from, to: r.to, state: "same" };
  const moved = findMoved(was, now);
  if (moved) return { ...moved, state: "same" };
  // Git puts neighbouring changes into one block: find the lines that are meant.
  const loose = (l) => hunks.some((h) => h.oc && h.oc !== h.nc && h.o <= l && l < h.o + h.oc);
  const near = { from: r.from, to: r.to };
  const a = loose(from) ? findSimilar(old[from - 1], now, near.from, near.to) : near.from;
  const b = loose(to) ? findSimilar(old[to - 1], now, a ?? near.from, near.to) : near.to;
  // Neither end is recognized, or a few lines became a whole new part: which of its lines
  // say it now is for the AI to find.
  const length = to - from + 1;
  const [first, last] = [a ?? near.from, b ?? near.to];
  return r.gone || (a ?? b) === null || last - first + 1 > Math.max(3 * length, length + 10) ? { from, to, near, state: "gone" } : { from: first, to: last, state: "changed" };
}

// ---------------------------------------------------------------------------
// One source, then and now

/** The changed files between two versions: [{was, path, state, hunks}]. rev: as git diff takes them. A hunk holds its old lines. */
function diffFiles(dir, rev, only) {
  const args = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "-M", "-l0", "--relative"];
  const names = git(dir, ...args, "--name-status", "-z", ...rev, "--", only).split("\0").filter(Boolean);
  const files = [];
  for (let i = 0; i < names.length;) {
    const state = { A: "added", D: "deleted", R: "renamed" }[names[i++][0]] ?? "modified";
    const was = names[i++];
    files.push({ was, path: state === "renamed" ? names[i++] : was, state, hunks: null });
  }
  const parts = git(dir, ...args, "-U0", ...rev, "--", only).split(/^diff --git /m).slice(1);
  if (parts.length === files.length) parts.forEach((part, i) => {
    if (/^Binary files /m.test(part)) return;
    files[i].hunks = part.split(/^@@ /m).slice(1).map((h) => {
      const [head, ...body] = h.split("\n");
      const m = head.match(/^-(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
      return { o: +m[1], oc: +(m[2] ?? 1), n: +m[3], nc: +(m[4] ?? 1), old: body.filter((l) => l.startsWith("-")).map((l) => l.slice(1).replace(/\r$/, "")) };
    });
  });
  // Only its rights changed: that says nothing new.
  return files.filter((f) => f.state !== "modified" || f.hunks?.length !== 0);
}

/** The old lines of a file, from the new ones and what was replaced in them. */
function undo(now, hunks) {
  const out = [];
  let at = 0;
  for (const h of hunks) {
    const start = h.nc ? h.n - 1 : h.n;
    out.push(...now.slice(at, start), ...h.old);
    at = start + h.nc;
  }
  return [...out, ...now.slice(at)];
}

const hex = (h) => h.replace(/^sha256:/, "");
/** Is this the hash of the file, with whatever line endings it had then? */
function hasHash(hash, buffer) {
  const lf = buffer.toString("latin1").replace(/\r\n/g, "\n");
  return [buffer, Buffer.from(lf, "latin1"), Buffer.from(lf.replace(/\n/g, "\r\n"), "latin1")].some((b) => hex(sha256(b)) === hex(hash));
}

/** The hash of every readable file, for a folder that isn't in Git. */
export const hashFiles = (source, t0) => { const { root, files } = listFiles(source, t0); return Object.fromEntries(files.map((f) => [f, lfHash(path.join(root, f))])); };

// A source can be one file of a repository.
const scope = (s) => (isFile(s.dir) ? path.basename(s.dir) : ".");
const commitOf = (revision) => revision.replace(/-dirty$/, "");

/** The revision a source has now, as state.json writes it. */
export function revisionOf(s, t0) {
  if (s.kind === "git") return headOf(s.root);
  if (s.kind === "local-git") return headOf(s.root) + (quietly(() => git(s.root, "status", "--porcelain", "--", scope(s))) ? "-dirty" : "");
  return sha256(Object.entries(hashFiles(s, t0)).map(([f, h]) => `${f}:${hex(h)}`).join("\n"));
}

/**
 * Compare a source with the last run. base: {kind, revision} of the repository it is in, or
 * null; inventory: {path: hash} of the last run, or null; mapped: the files on its code map;
 * hashes: Map(path → hash) of the cited ones. Returns {id, shared, root, commit, from, to, files, list, was, lines}: was =
 * the files of the last run; lines = false when only whole files could be compared.
 */
function compareSource(s, { from, base, t0, inventory, mapped, hashes, redact }) {
  const may = mayRead(s, t0);
  const { files: list } = listFiles(s, t0);
  const has = new Set(list);
  const components = componentsOf(list);
  const commit = base && commitOf(base.revision);
  const lines = Boolean(commit) && quietly(() => git(s.root, "cat-file", "-e", `${commit}^{commit}`)) !== null;
  const plain = (state) => (f) => ({ was: f, path: f, state, hunks: null });
  let files;
  if (lines) {
    files = diffFiles(s.root, base.kind === "git" ? [commit, "HEAD"] : [commit], scope(s));
    if (base.kind !== "git") files.push(...git(s.root, "ls-files", "-z", "--others", "--exclude-standard", "--", scope(s)).split("\0").filter(Boolean).map(plain("added")));
  } else {
    // The map doesn't list tests and generated files, so nobody knows whether they are new.
    const known = inventory ? new Set(Object.keys(inventory)) : new Set(mapped);
    files = [...(known.size ? list.filter((f) => !known.has(f) && (inventory || !NOT_MAPPED[classify(f, components)])).map(plain("added")) : []), ...[...known].filter((f) => !has.has(f)).map(plain("deleted"))];
  }
  // Without the old commit, or when there were changes on top of it, the hashes of that run tell.
  if (!lines || commit !== base.revision) for (const [f, hash] of new Map([...Object.entries(inventory ?? {}), ...hashes])) {
    const found = files.find((x) => x.was === f);
    const now = has.has(f) ? quietly(() => fs.readFileSync(path.join(s.root, f))) : null;
    if (now && hasHash(hash, now)) files = files.filter((x) => x !== found);
    else if (!found) files.push(plain(now ? "modified" : "deleted")(f));
    else if (found.state === "added") found.state = "modified";
    else if (found.hunks && !hasHash(hash, Buffer.from(quietly(() => git(s.root, "show", `${commit}:./${f}`, "--")) ?? ""))) found.hunks = null;
  }
  // A file that may not be read, then or now, is new or gone.
  files = files.flatMap((f) => (f.state === "deleted" ? (may(f.was) ? [f] : [])
    : has.has(f.path) ? [f.state === "added" || may(f.was) ? f : plain("added")(f.path)] : may(f.was) && f.state !== "added" ? [plain("deleted")(f.was)] : []));
  const clean = (lines) => (lines && redact ? redactLines(lines) : lines);
  for (const f of files) {
    Object.assign(f, { id: s.id, kind: classify(f.path, components) });
    // Read once, and only when needed: most changed files are cited nowhere.
    let texts;
    f.texts = () => {
      if (texts) return texts;
      const now = f.state === "deleted" ? null : quietly(() => splitLines(readSourceFile(s.root, f.path)));
      return (texts = { hunks: f.hunks, now: clean(now), old: f.hunks && f.state !== "added" && (now || f.state === "deleted") ? clean(undo(now ?? [], f.hunks)) : null });
    };
  }
  const fresh = new Set(files.filter((f) => ["added", "renamed"].includes(f.state)).map((f) => f.path));
  const was = [...list.filter((f) => !fresh.has(f)), ...files.filter((f) => ["deleted", "renamed"].includes(f.state)).map((f) => f.was)];
  return { id: s.id, shared: s.section === "shared", root: s.root, commit, from, to: files.length || base ? revisionOf(s, t0) : from, files, list, was, lines };
}

/**
 * A clone that nobody fetched since the last run says nothing about what is new. Projects share
 * clones, so it can even be older. Returns "fetch", "checkout" when only that is missing, or null.
 */
function whatIsMissing(s, finished, last) {
  if (s.kind !== "git" || s.section === "shared" || /^[0-9a-f]{40}$/.test(s.ref ?? "")) return null;
  const at = (f) => quietly(() => fs.statSync(path.join(s.dir, ".git", f)).mtimeMs);
  if ((at("FETCH_HEAD") ?? at("HEAD")) <= Date.parse(finished)) return "fetch";
  // The checkout can fail, such as when a path is too long for Windows. Then the old files are still here.
  const fetched = quietly(() => fs.readFileSync(path.join(s.dir, ".git", "FETCH_HEAD"), "utf8").match(/^[0-9a-f]{40}/)[0]);
  const now = headOf(s.root);
  return fetched && fetched !== now && now === commitOf(last) ? "checkout" : null;
}

/**
 * Compare the sources with the last run. ready: from resolveSources; only: a source or
 * collection id. Wikis, web pages, packages and commands aren't compared: other = their ids.
 */
export function compareSources({ ready, state, receipt, t0, stateDir, oldMap, only }) {
  const provenance = Object.values(readJson(path.join(stateDir, "provenance.json"), {})).flat();
  // What the last run finished with counts, not what somebody wrote into state.json since.
  const revision = (id) => receipt?.revisions?.[id] ?? state.sources[id].revision;
  const out = { compared: [], unfetched: [], other: [] };
  for (const s of ready) {
    if (only && s.id !== only && s.collection !== only) continue;
    if (!["git", "local-git", "local", "inner"].includes(s.kind)) { out.other.push(s.id); continue; }
    const step = whatIsMissing(s, state.finished, revision(s.id));
    if (step) out.unfetched.push({ ...s, step });
    const home = s.kind === "inner" ? ready.find((x) => x.id === s.from.slice(0, s.from.indexOf(":"))) : s;
    const base = ["git", "local-git"].includes(home?.kind) ? { kind: home.kind, revision: revision(home.id) } : null;
    const inventory = readJson(path.join(stateDir, "inventory", `${s.id}.json`), null)?.files;
    const mapped = (oldMap?.files ?? []).filter((f) => f.file.startsWith(`${s.id}:`)).map((f) => f.file.slice(s.id.length + 1));
    const hashes = new Map(provenance.filter((x) => x.source === s.id && x.hash).map((x) => [x.path, x.hash]));
    out.compared.push(compareSource(s, { from: revision(s.id), base, t0, inventory, mapped, hashes, redact: t0.safety?.redact_secrets !== false }));
  }
  return out;
}

// ---------------------------------------------------------------------------
// Which pages that affects

// Files that explain the system: a change in them counts, cited or not. Other code counts
// when a page cites it, or when it is new.
const TELLS = new Set(["docs", "changelog", "api-spec", "build", "ci", "deploy", "observability", "config", "entry"]);
const TELLS_WHEN_NEW = new Set(["route", "model", "migration"]);
const MAX = { cited: 10, file: 20, fresh: 120, uncited: 40_000, page: 60_000 };
const HOW = { added: "New file", deleted: "File gone", renamed: "Renamed file", modified: "Changed file" };

/** Numbered lines of a file, without the empty ones. */
function rows(sign, lines, from, to, max) {
  const list = (lines ?? []).slice(from - 1, to).map((l, i) => `    ${sign} ${from + i}\t${l.replace(/\t/g, "  ").trimEnd().slice(0, 200)}`).filter((l) => !/\t$/.test(l));
  return list.length > max ? [...list.slice(0, max), `    … and ${list.length - max} more lines`] : list;
}

/** What changed in a file: old lines with "-", new ones with "+". Of lines then..now only, if given. */
function changesIn(f, then = { from: 1, to: Infinity }, now = then, max = MAX.file) {
  if (!f.hunks) return [`    What changed isn't known. Read it: open ${f.id}:${f.path}`];
  const t = f.texts();
  const part = (sign, lines, from, n, within) => rows(sign, lines, Math.max(from, within.from), Math.min(from + n - 1, within.to), max);
  const all = f.hunks.flatMap((h) => [...part("-", t.old, h.o, h.oc, then), ...part("+", t.now, h.n, h.nc, now)]);
  return all.length > 2 * max ? [...all.slice(0, 2 * max), `    … and more. Read it: open ${f.id}:${f.path}`] : all;
}

const childrenOf = (files, folder) => new Set(files.filter((f) => folder === "." || f.startsWith(`${folder}/`)).map((f) => (folder === "." ? f : f.slice(folder.length + 1)).split("/")[0]));

/**
 * pages: from readPages; planned: component pages with their folders; ids: the project's sources.
 * Returns {affected: [{page, reasons, show}], corrected: Map(page → text whose citations point
 * at the right lines), moved: how many of them only moved}.
 */
export function affectedPages({ compared, pages, planned, ids }) {
  const changed = new Map(compared.flatMap((c) => c.files.filter((f) => f.state !== "added").map((f) => [`${c.id}:${f.was}`, f])));
  const out = new Map();
  const seen = new Set(); // changed files that a page is asked about
  const add = (page, reason, ...show) => {
    if (!pages.has(page)) return;
    if (!out.has(page)) out.set(page, { page, reasons: new Set(), show: [] });
    out.get(page).reasons.add(reason);
    out.get(page).show.push(...show);
  };

  /** Where a citation points now: {raw, why?, show?}. why: someone must look at it. */
  const place = (c) => {
    const at = (p, from, to, mark = "") => `[${c.id}:${p}${from ? `#L${from}${to > from ? `-L${to}` : ""}${mark}` : ""}]`;
    const file = c.path.replace(/^\.\//, "").replace(/\/+$/, "") || ".";
    if (!ids.has(c.id)) return { raw: c.raw, lost: true, why: "This source is no longer part of the project." };
    const f = changed.get(`${c.id}:${file}`);
    if (!f) {
      const s = compared.find((x) => x.id === c.id);
      if (!s || c.from || s.list.includes(file)) return { raw: c.raw };
      const [then, now] = [childrenOf(s.was, file), childrenOf(s.list, file)];
      const [fresh, gone] = [[...now].filter((x) => !then.has(x)), [...then].filter((x) => !now.has(x))];
      return { raw: c.raw, why: fresh.length || gone.length ? `The folder changed.${fresh.length ? ` New: ${fresh.slice(0, 15).join(", ")}.` : ""}${gone.length ? ` Gone: ${gone.slice(0, 15).join(", ")}.` : ""}` : undefined };
    }
    const { old, now } = f.texts();
    if (f.state === "deleted") return { raw: c.raw, lost: true, why: "This file is gone.", show: c.from ? rows("-", old, c.from, c.to, MAX.cited) : [] };
    if (!c.from) return { raw: at(f.path), why: "The file changed.", show: changesIn(f) };
    const r = follow(f.texts(), c.from, c.to);
    if (r.state === "same") return { raw: at(f.path, r.from, r.to) };
    if (r.state === "gone") return { raw: at(f.path, c.from, c.to, "-gone"), file: at(f.path), why: `These lines are gone.${r.near.to < r.near.from ? "" : " In their place:"}`, show: [...rows("-", old, c.from, c.to, MAX.cited), ...rows("+", now, r.near.from, r.near.to, MAX.cited)] };
    if (r.state === "unknown") return { raw: at(f.path, r.from, r.to), file: at(f.path), why: "The file changed, and which lines isn't known. The cited lines now:", show: rows(" ", now, r.from, r.to, MAX.cited) };
    return { raw: at(f.path, r.from, r.to), file: at(f.path), why: "These lines changed.", show: changesIn(f, c, r, MAX.cited) };
  };

  // 1. What the pages cite.
  const corrected = new Map();
  let moved = 0;
  for (const [page, { text }] of pages) {
    const open = new Map();
    const next = mapCitations(text, (c) => {
      if (c.id === "T0" || c.badRange) return null;
      const r = place(c);
      // Past entries of the changelog say what was true then: they keep the file, without lines.
      if (page === "changelog.md") return r.lost ? `\`${c.id}:${c.path}\`` : r.file ?? r.raw;
      if (r.why) { open.set(r.raw, r); seen.add(changed.get(`${c.id}:${c.path.replace(/^\.\//, "")}`)); }
      else if (r.raw !== c.raw) moved++;
      return r.raw;
    });
    if (next !== text) corrected.set(page, next);
    if (!open.size) continue;
    const show = [];
    for (const { said, cites } of [...statementsOf(next), { said: null, cites: [...open.keys()].map((raw) => ({ raw })) }]) {
      const mine = [...new Set(cites.map((c) => c.raw))].filter((raw) => open.has(raw) && (said || !open.get(raw).told));
      if (mine.length && said) show.push(`* ${said.slice(0, 400)}`);
      for (const raw of mine) {
        const r = open.get(raw);
        show.push(...(r.told ? [`  ${raw} See above.`] : [`  ${raw} ${r.why}`, ...(r.show ?? [])]));
        r.told = true;
      }
    }
    add(page, `${plural(open.size, "citation")} of changed lines or files`, ...show);
  }

  // 2. Files that explain the system, for the pages about them. The first one shows the change.
  const owner = ownerIn(planned);
  const cites = [...pages].filter(([p]) => p !== "changelog.md").map(([page, { text }]) => ({ page, files: citationsOf(text).map((c) => `${c.id}:${c.path}`) }));
  const homesOf = (f) => {
    const homes = new Set([owner(f), ...Object.entries(TOPICS).filter(([, t]) => t.kinds?.includes(f.kind) || t.files?.test(f.path)).map(([p]) => p)].filter((p) => pages.has(p)));
    const folder = `${f.id}:${path.posix.dirname(f.path)}`;
    if (TELLS_WHEN_NEW.has(f.kind) || f.kind === "api-spec") for (const { page, files } of cites) if (/^(apis|data)\//.test(page) && files.some((x) => path.posix.dirname(x) === folder)) homes.add(page);
    if (homes.size) return [...homes];
    const most = cites.map(({ page, files }) => [page, files.filter((x) => x === `${f.id}:${f.was}`).length]).sort((a, b) => b[1] - a[1])[0];
    return [most?.[1] ? most[0] : f.kind === "docs" ? "overview.md" : REST_PAGE];
  };
  // Of a shared library, only what the pages say about it matters to this project.
  const own = compared.filter((c) => !c.shared);
  const others = new Map();
  const fresh = [];
  for (const f of own.flatMap((c) => c.files)) {
    const name = `${f.id}:${f.path}`;
    if (TELLS.has(f.kind) || (f.state !== "modified" && TELLS_WHEN_NEW.has(f.kind))) {
      if (f.state === "added") fresh.push(name);
      const { now } = f.texts();
      const show = f.state === "added" ? rows("+", now, 1, now?.length ?? 0, MAX.fresh) : f.state === "deleted" ? [] : changesIn(f);
      homesOf(f).forEach((page, i, all) => add(page, `${HOW[f.state].toLowerCase()} ${name}`, `${HOW[f.state]}: ${name}${f.state === "renamed" ? `, was ${f.was}` : ""}${i && show.length ? `. What is in it was shown for ${all[0]}; to see it again: open ${name}` : ""}`, ...(i ? [] : show)));
    } else if (CODE_KINDS.has(f.kind) && !seen.has(f)) {
      const page = owner(f) ?? REST_PAGE;
      others.set(page, [...(others.get(page) ?? []), f]);
    }
  }

  // 3. Components that came or went.
  for (const c of own) {
    const then = new Set(componentsOf(c.was));
    for (const folder of componentsOf(c.list)) if (folder && !then.has(folder) && !owner({ id: c.id, path: folder })) add(REST_PAGE, `new folder that builds something: ${c.id}:${folder}`, `New folder that builds something: ${c.id}:${folder}. If it is a component, it needs a page of its own.`);
    for (const { page, places } of planned) if (places.length && places.every((x) => x.id === c.id && childrenOf(c.was, x.path).size && !childrenOf(c.list, x.path).size)) add(page, "its folder is gone", `The folder of this component is gone: ${places.map((x) => `${x.id}:${x.path}`).join(", ")}. Delete the page if nothing took its place, and its links and its entry in manifest.json with it.`);
  }

  // 4. Other code: new files may bring something this page should say. Changed ones, by name.
  for (const [page, list] of others) {
    const added = list.filter((f) => f.state === "added").length;
    if (!added && !out.has(page)) continue;
    const names = [...list].sort((a, b) => (a.state === "added" ? 0 : 1) - (b.state === "added" ? 0 : 1)).map((f) => `${f.id}:${f.path}${f.state === "modified" ? "" : ` (${{ added: "new", deleted: "gone", renamed: "renamed" }[f.state]})`}`);
    add(page, added ? plural(added, "new code file") : `changes in ${plural(list.length, "code file")} that no page cites`, `Code of this part with changes that no page cites: ${names.slice(0, 20).join(", ")}${names.length > 20 ? ` and ${names.length - 20} more` : ""}. Open what may change or add something a reader looks for here.`);
  }

  // 5. Users notice changes that no page describes too. The changelog is where they belong.
  const size = (f) => (f.hunks ?? []).reduce((n, h) => n + h.oc + h.nc, 0);
  const uncited = [...others.values()].flat().sort((a, b) => size(b) - size(a));
  let room = MAX.uncited;
  if (uncited.length) add("changelog.md", `changes in ${plural(uncited.length, "code file")} that no page cites`, "Changes in code that no page cites, the largest first. Start the new entry with what users and operators will notice of it, and add that to the page it belongs to. Leave out the rest:",
    ...uncited.flatMap((f) => {
      const show = f.state === "deleted" || room <= 0 ? [] : f.state === "added" ? rows("+", f.texts().now, 1, Infinity, MAX.cited) : changesIn(f, undefined, undefined, MAX.cited);
      room -= sizeOf(show.join("\n"));
      return [`${HOW[f.state]}: ${f.id}:${f.path}${f.state === "renamed" ? `, was ${f.was}` : ""}`, ...show];
    }));

  // 6. What nobody knew may be in a new file.
  const unknown = readQuestions(pages.get("open-questions.md")?.text ?? "").Unknown ?? [];
  if (fresh.length && unknown.length) add("open-questions.md", "new files may answer an unknown", `New files: ${fresh.slice(0, 20).join(", ")}${fresh.length > 20 ? ` and ${fresh.length - 20} more` : ""}. Does one of them answer one of these?`, ...unknown.map((u) => `  - ${u.replace(/\s+/g, " ").slice(0, 200)}`));

  // sources.md names the revisions.
  let sources = corrected.get("sources.md") ?? pages.get("sources.md")?.text;
  for (const { from, to } of sources ? compared : []) if (from !== to && /^[0-9a-f]{40}/.test(from)) sources = sources.replace(new RegExp(`\\b${from.slice(0, 7)}[0-9a-f]*(-dirty)?`, "g"), (m) => to.slice(0, m.replace("-dirty", "").length) + (to.endsWith("-dirty") ? "-dirty" : ""));
  if (sources && sources !== pages.get("sources.md").text) corrected.set("sources.md", sources);

  const affected = [...out.values()].map(({ page, reasons, show }) => {
    let used = 0;
    const end = show.findIndex((l) => (used += sizeOf(l) + 1) > MAX.page);
    return { page, reasons: [...reasons], show: end < 0 ? show : [...show.slice(0, end), "… and more than fits here. Open the other changed files that this page is about."] };
  });
  return { affected, corrected, moved };
}

/** A page without the tables that the script writes into it. */
export const pageKey = (text) => sha256(text.replace(/\r\n/g, "\n").replace(/<!-- bigbang:(\w+) -->[\s\S]*?<!-- \/bigbang:\1 -->/g, "").trim());

/** For each page the files it cites, with their hashes: what the next run compares with. */
export function provenanceOf({ pages, sources, t0 }) {
  const hashes = new Map(sources.map((s) => { const { root, files } = listFiles(s, t0); const has = new Set(files); return [s.id, (f) => (has.has(f) ? lfHash(path.join(root, f)) : null)]; }));
  const hashOf = (id, f) => { const get = hashes.get(id); return get ? get(f) : null; };
  return Object.fromEntries([...pages].map(([page, { text }]) => [page, [...new Map(citationsOf(text).map((c) => [`${c.id}:${c.path}`, { source: c.id, path: c.path, hash: hashOf(c.id, c.path) }])).values()].filter((x) => x.hash)]));
}
