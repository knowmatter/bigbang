// The reading plan: which files must be read, handed out in packets, with the
// notes checked before the next one. Working data lives in .bigbang/notes/run/.
import fs from "node:fs";
import path from "node:path";
import { UserError, endCode, escapeRe, glob, isFile, readJson, sizeOf, writeJson } from "./util.mjs";
import { BUDGET, readSourceFile, sortFiles, splitLines } from "./files.mjs";
import { loadMap, markKeyCode } from "./codemap.mjs";
import { summarizeSpec } from "./openapi.mjs";
import { redactLines } from "./redact.mjs";

/** Size of everything one command prints. AI tools cut long output, often at 30,000. */
export const DEFAULT_CHARS = 22_000;
/** What is printed around the material: the instructions, and the list of files. */
export const FRAME = 2_600;
const LONG_LINE = 1_500;
const SPEC_IN_FULL = 30_000;

export const runDir = (dirs) => path.join(dirs.notes, "run");
const planFile = (dirs) => path.join(runDir(dirs), "plan.json");
const progressFile = (dirs, id) => path.join(runDir(dirs), "sources", `${id}.json`);

// ---------------------------------------------------------------------------
// The plan

/**
 * Create the plan, or add sources that were recorded since. A source whose
 * revision changed is planned again.
 */
export function updatePlan(sources, t0, dirs) {
  const plan = readJson(planFile(dirs), { sources: {} });
  let changed = false;
  const planned = new Set();
  for (const s of sources) {
    if (plan.sources[s.id]?.revision === s.revision) continue;
    const sorted = sortFiles(s, t0);
    for (const f of sorted.files) {
      if (!f.must || f.kind !== "api-spec" || f.size <= SPEC_IN_FULL) continue;
      const spec = /\.(json|ya?ml)$/i.test(f.path) && summarizeSpec(readSourceFile(s.root, f.path), f.path);
      if (spec) { f.summary = true; f.fullSize = f.size; f.size = spec.lines.join("\n").length; }
      else if (f.size > 200_000) { f.must = false; f.why = `large (${Math.round(f.size / 1000)} KB)`; }
    }
    plan.sources[s.id] = { revision: s.revision, section: s.section, depth: sorted.depth, excluded: sorted.excluded, chosen: sorted.chosen || undefined, files: sorted.files };
    planned.add(s.id);
    fs.rmSync(progressFile(dirs, s.id), { force: true });
    changed = true;
  }
  for (const id of Object.keys(plan.sources)) if (!sources.some((s) => s.id === id)) { delete plan.sources[id]; changed = true; }
  if (!changed) return plan;
  if (planned.size) markKeyCode({ plan, planned, map: loadMap({ sources, t0, dirs }) });

  // One budget for the whole run: the most important files of all sources first.
  const order = { project: 0, docs: 0, shared: 1 };
  const all = Object.entries(plan.sources).flatMap(([id, s]) => s.files.filter((f) => f.must || f.cut).map((f) => ({ id, s, f })));
  all.sort((a, b) => order[a.s.section] - order[b.s.section] || a.f.rank - b.f.rank ||
    a.f.path.split("/").length - b.f.path.split("/").length || (a.f.path < b.f.path ? -1 : 1));
  let left = BUDGET;
  for (const { id, f } of all) {
    const already = readJson(progressFile(dirs, id), null);
    f.cut = !already && f.size > left;
    f.must = !f.cut;
    if (f.cut) f.why = "the reading limit for one run was reached"; else { delete f.why; left -= f.size; }
  }
  writeJson(planFile(dirs), plan);
  return plan;
}

export const loadPlan = (dirs) => readJson(planFile(dirs), null);

// ---------------------------------------------------------------------------
// Progress of one source

/** Files in reading order: what belongs together stays together, the overview comes first. */
function queueOf(files) {
  const area = (p) => { const parts = p.split("/"); return parts.length === 1 ? "" : parts.slice(0, Math.min(2, parts.length - 1)).join("/"); };
  return files.filter((f) => f.must)
    .sort((a, b) => (area(a.path) < area(b.path) ? -1 : area(a.path) > area(b.path) ? 1 : 0) || a.rank - b.rank || (a.path < b.path ? -1 : 1))
    .map((f) => ({ path: f.path, from: 1 }));
}

export function progressOf(plan, dirs, id) {
  return readJson(progressFile(dirs, id), null) ?? { queue: queueOf(plan.sources[id].files), open: {}, done: [], skipped: [] };
}

/** Change a source's progress while no other worker does. */
function withProgress(plan, dirs, id, change) {
  const lock = path.join(runDir(dirs), "sources", `${id}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const until = Date.now() + 15_000;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (e) {
      if (e.code !== "EEXIST" && e.code !== "EPERM") throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10_000) { fs.rmdirSync(lock); continue; } } catch { continue; }
      if (Date.now() > until) throw new UserError(`${id} is in use by another process. Try again`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const p = progressOf(plan, dirs, id);
    const result = change(p);
    writeJson(progressFile(dirs, id), p);
    return result;
  } finally {
    try { fs.rmdirSync(lock); } catch { /* already gone */ }
  }
}

/** Counts for one source: must-read files, and how many are done. */
export function readingStatus(plan, dirs, id) {
  const p = progressOf(plan, dirs, id);
  const pending = new Set([...p.queue.map((q) => q.path), ...Object.values(p.open).flatMap((o) => o.units.map((u) => u.path))]);
  const must = plan.sources[id].files.filter((f) => f.must);
  const skipped = p.skipped.filter((s) => must.some((f) => f.path === s.path));
  const read = must.filter((f) => !pending.has(f.path) && !skipped.some((s) => s.path === f.path));
  return {
    must: must.length, read: read.map((f) => f.path), skipped, pending: [...pending],
    open: p.open, packets: p.done.length, nothing: p.done.reduce((n, d) => n + d.nothing.length, 0),
    cut: plan.sources[id].files.filter((f) => f.cut).map((f) => f.path),
    left: p.queue.length,
  };
}

// ---------------------------------------------------------------------------
// Packets

const numbered = (n, line) => `${n}\t${line.length > LONG_LINE ? `${line.slice(0, LONG_LINE)} …[${line.length - LONG_LINE} more characters on this line]` : line}`;

/** The text of a file as shown to the AI: redacted, numbered, without empty lines. */
export function renderFile(dir, file, { summary, lines: limit, redact }) {
  const text = readSourceFile(dir, file) ?? "";
  let lines = summary ? summarizeSpec(text, file).lines : splitLines(text);
  if (limit) lines = lines.slice(0, limit);
  if (redact) lines = redactLines(lines);
  return lines;
}

/** Fill a packet from the front of the queue. Splits a file only between lines. */
function take(progress, source, files, max, redact) {
  const units = [];
  let room = max;
  while (progress.queue.length) {
    const q = progress.queue[0];
    const f = files.find((x) => x.path === q.path);
    const lines = renderFile(source.root, q.path, { summary: f.summary, lines: f.lines, redact });
    const body = [];
    let used = 2 * sizeOf(q.path) + 90;
    let i = q.from - 1;
    for (; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      const l = f.summary ? lines[i] : numbered(i + 1, lines[i]);
      if (used + sizeOf(l) + 1 > room && (units.length || body.length)) break;
      body.push(l);
      used += sizeOf(l) + 1;
    }
    const finished = i >= lines.length;
    // Don't start a file when only a small part of it fits.
    if (!finished && units.length && used < max / 4) break;
    units.push({ path: q.path, from: q.from, to: finished ? lines.length : i, whole: q.from === 1 && finished, summary: f.summary, head: f.lines && finished ? f.lines : undefined, body });
    room -= used;
    if (finished) progress.queue.shift();
    else { q.from = i + 1; break; }
    if (room < 400) break;
  }
  return units;
}

export const notesPath = (dirs, id, n) => path.join(dirs.notes, id, `${String(n).padStart(2, "0")}.md`);

/** "CHECK: none" says that there is no claim. */
export const NO_CLAIM = /^(none|nothing|no claims?|n\/a)\b/i;

// Only letters and digits, without markdown: how a quote and its document are compared.
const bareWords = (text) => text.replace(/\]\([^)]*\)/g, "]").replace(/<[^>]+>/g, " ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * CHECK lines must hold what a document says, in its own words. An AI that writes down
 * its own version compares the code with itself, and finds everything fine.
 * Returns [{line, problem}]. read(path) returns the lines of a file, or null.
 */
export function checkQuotes({ text, id, files, read }) {
  const kinds = new Map(files.map((f) => [f.path, f.kind]));
  const isDoc = (p) => ["docs", "changelog"].includes(kinds.get(p)) || /\.(md|mdx|rst|adoc|txt)$/i.test(p);
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\W*CHECK(?!\w)\W*?(["“].+|\w.*)$/);
    if (!m || NO_CLAIM.test(m[1])) continue;
    const refs = [...m[1].matchAll(/\[([a-z0-9][a-z0-9_-]*):([^\]#]+)[^\]]*\]/g)];
    const own = refs.filter((r) => r[1] === id && isDoc(r[2]));
    if (!own.length) {
      if (!refs.some((r) => r[1] !== id && isDoc(r[2]))) out.push({ line, problem: "it cites no document. What you read in code or config is a fact: leave out CHECK" });
      continue;
    }
    const said = m[1].replace(/\[[a-z0-9][a-z0-9_-]*:[^\]]*\]/g, " ");
    const quotes = [said.match(/["“](.+)["”]/)?.[1], ...[...said.matchAll(/["“]([^"“”]+)["”]/g)].map((q) => q[1])].filter(Boolean)
      .map((q) => q.split(/…|\.\.\./).map(bareWords).filter(Boolean)).filter((parts) => parts.join(" ").length >= 8);
    if (!quotes.length) { out.push({ line, problem: "quote the document's own words, between \" and \"" }); continue; }
    const docs = own.map((r) => bareWords((read(r[2]) ?? []).join(" ")));
    if (!quotes.some((parts) => docs.some((d) => parts.every((q) => ` ${d} `.includes(` ${q} `))))) out.push({ line, problem: `these words aren't in ${own[0][2]}. Copy the document's own words` });
  }
  return out;
}

/** Which units of a packet the notes say nothing about, and which hold "nothing relevant". */
export function checkNotes(units, text) {
  const missing = [];
  const nothing = [];
  const lines = text.split(/\r?\n/);
  for (const u of units) {
    const re = new RegExp(`(?:^|[^\\w./-])(?:[a-z0-9][a-z0-9_-]*:)?${escapeRe(u.path)}(?:#L(\\d+)(?:-L?(\\d+))?)?(?![\\w/-]|\\.\\w)`, "g");
    let found = false;
    let empty = false;
    for (const line of lines) {
      for (const m of line.matchAll(re)) {
        const none = /nothing relevant/i.test(line);
        const from = m[1] ? +m[1] : null;
        const to = m[2] ? +m[2] : from;
        // A part of a split file needs a line from that part, or its range.
        const inPart = u.whole || u.summary || (from !== null && from <= u.to && to >= u.from);
        // A short file may be cited as a whole; a longer one needs a line.
        const short = u.summary || (u.whole && u.to < 60);
        if (!inPart || (!none && from === null && !short)) continue;
        if (none) empty = true; else found = true;
      }
    }
    if (found) continue;
    if (empty) nothing.push(u.path); else missing.push(u);
  }
  return { missing, nothing };
}

/**
 * Close the worker's open packet if its notes are complete, then hand out the
 * next one. `code`: what stood at the end of the open one.
 * Returns {blocked}, {packet} or {finished: true}.
 */
export function nextPacket({ plan, dirs, source, t0, max = DEFAULT_CHARS, worker = "main", again = false, code }) {
  const files = plan.sources[source.id].files;
  const redact = t0.safety?.redact_secrets !== false;
  return withProgress(plan, dirs, source.id, (p) => {
    const open = p.open[worker];
    if (open && again) {
      // Show it again, in a smaller size when asked: put its files back in front.
      const back = open.units.map((u) => ({ path: u.path, from: u.from }));
      const rest = p.queue.filter((q) => !back.some((b) => b.path === q.path));
      p.queue = [...back, ...rest];
      delete p.open[worker];
    } else if (open) {
      const file = notesPath(dirs, source.id, open.n);
      if (open.code && code?.toLowerCase() === open.code) delete open.code;
      if (open.code) return { blocked: { n: open.n, file, unseen: true, code } };
      if (!isFile(file)) return { blocked: { n: open.n, file, missing: open.units, absent: true } };
      const text = fs.readFileSync(file, "utf8");
      const { missing, nothing } = checkNotes(open.units, text);
      if (missing.length) return { blocked: { n: open.n, file, missing } };
      const quotes = checkQuotes({ text, id: source.id, files, read: (f) => (files.some((x) => x.path === f) ? renderFile(source.root, f, { redact }) : null) });
      if (quotes.length) return { blocked: { n: open.n, file, quotes } };
      p.done.push({ n: open.n, units: open.units, nothing });
      delete p.open[worker];
    }
    if (!p.queue.length) return { finished: true, others: Object.keys(p.open) };
    const n = again && open ? open.n : 1 + Math.max(0, ...p.done.map((d) => d.n), ...Object.values(p.open).map((o) => o.n));
    const units = take(p, source, files, Math.max(1500, max - FRAME), redact);
    const end = endCode();
    p.open[worker] = { n, code: end, units: units.map(({ body, ...u }) => u) };
    const leftChars = p.queue.reduce((sum, q) => sum + (files.find((f) => f.path === q.path)?.size ?? 0), 0);
    return { packet: { n, units, code: end, file: notesPath(dirs, source.id, n), more: p.queue.length, about: Math.ceil((leftChars * 1.1) / (max - FRAME)) } };
  });
}

/** Leave must-read files out, with a reason. Returns the paths. */
export function skipFiles({ plan, dirs, id, pattern, reason }) {
  if (!plan.sources[id]) throw new UserError(`no source "${id}" in the reading plan`);
  if (!reason || reason.trim().length < 10) throw new UserError('a skip needs a reason people can understand: --reason "..."');
  const match = glob(pattern);
  return withProgress(plan, dirs, id, (p) => {
    const paths = [...new Set([...p.queue, ...Object.values(p.open).flatMap((o) => o.units)].map((q) => q.path).filter((f) => match(f)))];
    if (!paths.length) throw new UserError(`no unread must-read file in ${id} matches ${pattern}`);
    p.queue = p.queue.filter((q) => !paths.includes(q.path));
    for (const [w, o] of Object.entries(p.open)) {
      o.units = o.units.filter((u) => !paths.includes(u.path));
      if (!o.units.length) delete p.open[w];
    }
    p.skipped.push(...paths.map((f) => ({ path: f, reason: reason.trim() })));
    return paths;
  });
}
