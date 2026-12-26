// The second look: what the pages say, put next to the sources once more before the run
// can end. An AI that notes "check this later" often doesn't, and a sentence taken from a
// README reads just as sure as one taken from the code. So the script shows, for every
// open question and for every statement without code behind it, the lines it cites and
// what the code has about the same names.
import fs from "node:fs";
import path from "node:path";
import { isFile, readJson, sha256, writeJson } from "./util.mjs";
import { classify, listFiles, readSourceFile, splitLines } from "./files.mjs";
import { eachFile } from "./search.mjs";
import { runDir } from "./packets.mjs";
import { redactLines } from "./redact.mjs";
import { citationsOf, normalWords, readQuestions } from "./verify.mjs";

export const reviewFile = (dirs) => path.join(dirs.notes, "second-look.md");
const idsFile = (dirs) => path.join(runDir(dirs), "second-look.json");

// Pages without statements of their own, or with their own checks.
const NOT_REVIEWED = new Set(["open-questions.md", "sources.md", "changelog.md", "index.md"]);
const DOCS = new Set(["docs", "changelog"]);
const NO_PROOF = new Set(["docs", "changelog", "test", "boilerplate", "generated"]);
const KIND_ORDER = { code: 0, config: 0, deploy: 0, ci: 0, model: 0, route: 0, entry: 0, build: 1, migration: 1, data: 2, "api-spec": 2 };

const CITES = /((?:(?!\[(?:[a-z0-9][\w-]*|T0):[^\]\s])[^\n])+?)((?:\s*[,;]?\s*\[(?:[a-z0-9][\w-]*|T0):[^\]\n]+\](?!\())+)/g;
const NEVER_USEFUL = /(^|\/)(node_modules|vendor|dist|build|target|out|coverage|\.next|\.git)\/|\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|map|lock)$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|go\.sum)$/i;
const isComment = (line) => /^\s*(#(?!!|\w)|\/\/|\*|\/\*|<!--|--\s|;|"""|''')/.test(line);
const flat = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** Reads files of the sources, once each. Never an excluded file. */
function reader(sources, t0) {
  const lists = new Map();
  const files = new Map();
  return (id, file) => {
    const key = `${id}:${file}`;
    if (files.has(key)) return files.get(key);
    const s = sources.find((x) => x.id === id);
    if (s && !lists.has(id)) { const l = listFiles(s, t0); lists.set(id, { root: l.root, files: new Set(l.files) }); }
    const l = lists.get(id);
    let lines = null;
    try { if (l?.files.has(file)) lines = splitLines(readSourceFile(l.root, file) ?? ""); } catch { /* gone since it was listed */ }
    files.set(key, lines);
    return lines;
  };
}

/** The sentences and table cells of a page, each with the citations that follow it. */
export function statementsOf(text) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").replace(/<!-- (human|bigbang:reading) -->[\s\S]*?<!-- \/\1 -->/g, "")
    .replace(/^([ \t]*)(```|~~~)[\s\S]*?^\1\2.*$/gm, "");
  const out = [];
  for (const line of splitLines(body)) {
    for (const m of line.matchAll(CITES)) {
      const cites = citationsOf(m[2]).filter((c) => c.id !== "T0");
      if (!cites.length) continue;
      let said = m[1].replace(/^[\s.,;:|)*-]+/, "").trim();
      // A cell of a table says little without the row it is in.
      const row = line.match(/^\s*\|\s*([^|]+?)\s*\|/)?.[1];
      if (row && m.index > 0 && !said.includes(row)) said = `${row} | ${said}`;
      if (said) out.push({ said: said.replace(/\s+/g, " "), cites });
    }
  }
  return out;
}

/** Names worth looking up: what is in backticks, numbers, and words that look like a name. */
export function namesIn(text) {
  const plain = text.replace(/\]\([^)]*\)/g, "]").replace(/\[(?:[a-z0-9][\w-]*|T0):[^\]\n]*\]/g, " ");
  const names = new Map();
  const add = (n) => { const f = flat(n); if (f.length >= 4 && f.length <= 60 && !names.has(f)) names.set(f, n.trim()); };
  for (const [, q] of plain.matchAll(/`([^`]+)`/g)) {
    add(q);
    if (/^\w+(\.\w+)+$/.test(q)) for (const w of q.split(".")) add(w);
    if (/[\s/=]/.test(q)) for (const w of q.split(/[\s=]+/)) if (/[._/-]|[a-z][A-Z]|\d/.test(w)) add(w.includes("/") && /\.\w+$/.test(w) ? path.posix.basename(w) : w);
  }
  const words = plain.replace(/`[^`]*`/g, " ").split(/[\s,;:()"“”|*]+/).map((w) => w.replace(/^[.'’]+|[.'’?!]+$/g, "")).filter(Boolean);
  words.forEach((w, i) => {
    if (/[a-z][A-Z]|\w[_]\w|^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/.test(w) || /^\d{4,5}$/.test(w)) add(w);
    // "OCPP 2.1", "Redis 7": a name with its version.
    if (i && /^v?\d+(\.\d+)*$/.test(w) && /^[A-Z]/.test(words[i - 1]) && !/^\d/.test(words[i - 1])) add(`${words[i - 1]} ${w}`);
  });
  return names;
}

/**
 * Everything on the pages that needs a second look:
 * - each contradiction and unknown;
 * - each statement that rests only on documents or comments and names something;
 * - each statement whose names and numbers aren't in the lines it cites.
 * Ids stay the same as long as the text does: a corrected statement is looked at again.
 */
export function reviewItems({ pages, sources, t0, dirs }) {
  const lines = reader(sources, t0);
  const items = [];
  const questions = pages.has("open-questions.md") ? readQuestions(pages.get("open-questions.md").text) : {};
  for (const [section, type] of [["Contradictions", "contradiction"], ["Unknown", "unknown"]]) {
    for (const said of questions[section] ?? []) items.push({ type, page: "open-questions.md", said: said.replace(/\s+/g, " "), cites: citationsOf(said).filter((c) => c.id !== "T0") });
  }
  const statements = new Map();
  for (const [page, { text }] of pages) {
    if (NOT_REVIEWED.has(page)) continue;
    for (const { said, cites } of statementsOf(text)) {
      const names = namesIn(said);
      if (!names.size) continue;
      const backed = cites.some((c) => {
        const kind = classify(c.path, []);
        if (DOCS.has(kind)) return false;
        const l = c.from ? lines(c.id, c.path) : null;
        const cited = l?.slice(c.from - 1, c.to).filter((x) => x.trim()) ?? [];
        return !(cited.length && cited.filter(isComment).length > cited.length / 2);
      });
      let type = backed ? null : "document";
      if (backed && cites.every((c) => c.from)) {
        const near = flat(cites.map((c) => `${c.path} ${(lines(c.id, c.path) ?? []).slice(Math.max(0, c.from - 2), c.to + 1).join(" ")}`).join(" "));
        const sure = [...said.matchAll(/`([^`]+)`/g)].map((m) => flat(m[1])).filter((f) => f.length > 1);
        if (sure.length && !sure.some((f) => near.includes(f))) type = "misplaced";
      }
      if (!type) continue;
      const key = `${normalWords(said)} ${cites.map((c) => c.raw).join(" ")}`;
      if (statements.has(key)) statements.get(key).pages.push(page);
      else statements.set(key, { type, page, pages: [page], said, cites });
    }
  }
  // The same document next to each other, so its lines are shown once.
  const place = (i) => `${i.cites[0].id}:${i.cites[0].path}`;
  items.push(...[...statements.values()].sort((a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : (a.cites[0].from ?? 0) - (b.cites[0].from ?? 0))));

  const saved = readJson(idsFile(dirs), { ids: {} });
  let next = Object.keys(saved.ids).length;
  let changed = false;
  for (const i of items) {
    const key = sha256(`${i.type} ${normalWords(i.said.replace(/Searched(?: for)?:.*$/i, ""))} ${i.type === "unknown" ? "" : i.cites.map((c) => c.raw).join(" ")}`).slice(7, 27);
    if (!saved.ids[key]) { saved.ids[key] = `R${++next}`; changed = true; }
    i.id = saved.ids[key];
  }
  if (changed) writeJson(idsFile(dirs), saved);

  const settled = new Map();
  if (isFile(reviewFile(dirs))) for (const l of splitLines(fs.readFileSync(reviewFile(dirs), "utf8"))) {
    const m = l.match(/^\W*(R\d+)\W+stands\b[\s:.,–—-]*(.*)$/i);
    if (m) settled.set(m[1].toUpperCase(), m[2]);
  }
  const open = [];
  for (const i of items) {
    const why = settled.get(i.id);
    if (why === undefined) { open.push(i); continue; }
    if (why.replace(/\[[^\]]*\]/g, "").trim().length < 10) open.push({ ...i, problem: "say why it stands, in words" });
    else if (["contradiction", "unknown"].includes(i.type) && !citationsOf(why).length) open.push({ ...i, problem: "cite the place you looked at" });
  }
  return { items, open, looked: Object.keys(saved.ids).length };
}

/**
 * What the code and config have about the names in each item, best lines first. Adds
 * i.found: [{at, text}], i.nowhere and i.only: names found in no file, or only where they
 * are cited, and i.unread: files with such a name that are never read.
 */
export function addEvidence({ items, sources, t0 }) {
  const lines = reader(sources, t0);
  const wanted = new Map();
  for (const i of items) {
    const names = namesIn(i.said.replace(/Searched(?: for)?:.*$/i, ""));
    for (const [, q] of (i.said.match(/Searched(?: for)?:(.*)$/i)?.[1] ?? "").matchAll(/["“`]([^"”`]+)["”`]/g)) { const f = flat(q); if (f.length >= 4 && !names.has(f)) { names.set(f, q); (i.searched ??= new Set()).add(f); } }
    // A comment often names the file it talks about.
    i.points = new Set();
    for (const c of i.cites) for (const l of (c.from ? lines(c.id, c.path) ?? [] : []).slice((c.from ?? 1) - 1, Math.min(c.to ?? 1, (c.from ?? 1) + 12))) {
      for (const [p] of l.matchAll(/[\w@.-]+(?:\/[\w@.-]+)+\.\w+/g)) i.points.add(p.toLowerCase());
    }
    i.names = names;
    i.words = new Set(normalWords(i.said).split(" ").filter((w) => w.length > 3));
    for (const f of names.keys()) if (!wanted.has(f)) wanted.set(f, { files: 0, hits: [] });
  }
  const unread = sources.flatMap((s) => {
    const l = listFiles(s, t0);
    const readable = new Set(l.files);
    return l.all.filter((f) => !readable.has(f) && !NEVER_USEFUL.test(f)).map((f) => ({ at: `${s.id}:${f}`, name: flat(path.posix.basename(f)) }));
  });
  for (const { source, file, text } of eachFile(sources, t0)) {
    const kind = classify(file, []);
    if (text === null || NO_PROOF.has(kind)) continue;
    const whole = flat(text);
    const here = [...wanted].filter(([f]) => whole.includes(f));
    if (!here.length) continue;
    for (const [, w] of here) w.files++;
    const rows = splitLines(text);
    rows.forEach((l, n) => {
      if (l.length < 4 || isComment(l)) return;
      const low = flat(l.length > 2000 ? l.slice(0, 2000) : l);
      const got = here.filter(([f]) => low.includes(f)).map(([f]) => f);
      for (const f of got) if (wanted.get(f).hits.length < 400) wanted.get(f).hits.push({ id: source.id, file, kind, n: n + 1, l, got });
    });
  }
  for (const i of items) {
    const near = (h) => i.cites.some((c) => c.id === h.id && c.path === h.file && c.from && h.n >= c.from - 3 && h.n <= c.to + 12);
    const best = new Map();
    for (const f of i.names.keys()) for (const h of wanted.get(f).hits) {
      const at = `${h.id}:${h.file}#L${h.n}`;
      if (best.has(at) || near(h)) continue;
      const low = h.file.toLowerCase();
      // Rare names say more than common ones, and a file the comment points to says the most.
      const score = h.got.filter((g) => i.names.has(g)).reduce((s, g) => s + 1 / Math.log2(2 + wanted.get(g).files), 0)
        + ([...i.points].some((p) => low.endsWith(p)) ? 2 : 0) + (flat(path.posix.basename(h.file).replace(/\..*$/, "")).length > 5 && i.names.has(flat(path.posix.basename(h.file).replace(/\..*$/, ""))) ? 0.5 : 0) + 0.08 * [...i.words].filter((w) => low.includes(w)).length - 0.1 * (KIND_ORDER[h.kind] ?? 3)
        + (/\bif\b|[<>!=]==?\s|\?\s|=>|\bdefault\b/.test(h.l) ? 0.15 : 0);
      best.set(at, { at, file: `${h.id}:${h.file}`, text: h.l.trim().slice(0, 180), score });
    }
    const max = ["contradiction", "unknown"].includes(i.type) ? 7 : 3;
    const per = new Map();
    // One line of each file first: the answer is often in the file that uses the name least.
    const ranked = [...best.values()].sort((a, b) => b.score - a.score || (a.at < b.at ? -1 : 1))
      .map((h) => { const n = per.get(h.file) ?? 0; per.set(h.file, n + 1); return { ...h, n }; });
    i.found = [...ranked.filter((h) => h.n === 0), ...ranked.filter((h) => h.n === 1)].slice(0, max);
    // Words someone searched for are no names: that they are nowhere says nothing.
    const real = [...i.names].filter(([f]) => !i.searched?.has(f));
    i.nowhere = real.filter(([f]) => wanted.get(f).files === 0).map(([, n]) => n);
    i.only = real.filter(([f]) => { const w = wanted.get(f); return w.files > 0 && w.hits.length > 0 && w.hits.length < 400 && w.hits.every(near); }).map(([, n]) => n);
    i.unread = unread.filter((u) => [...i.names.keys(), ...(i.type === "unknown" ? i.words : [])].some((f) => f.length > 5 && u.name.includes(f))).slice(0, 4).map((u) => u.at);
  }
}

/** The lines a citation names, with some of what is around them for an open question. */
function cited(c, lines, wide, redact) {
  const l = lines(c.id, c.path);
  if (!l || !c.from) return [];
  const last = Math.min(c.to, c.from + (wide ? 7 : 4));
  const pick = [];
  for (let n = Math.max(1, c.from - (wide ? 3 : 1)); n <= last; n++) pick.push(n);
  if (wide) for (let n = Math.max(last + 1, c.to - 1); n <= Math.min(l.length, c.to + 8); n++) pick.push(n);
  const rows = pick.filter((n) => n <= l.length && l[n - 1].trim());
  const text = redact ? redactLines(l) : l;
  return rows.map((n) => `    ${n}\t${text[n - 1].trim().slice(0, 180)}`);
}

/** Print-ready blocks, one per item. */
export function formatReview({ items, sources, t0 }) {
  const redact = t0.safety?.redact_secrets !== false;
  const lines = reader(sources, t0);
  let before = "";
  return items.map((i) => {
    const wide = ["contradiction", "unknown"].includes(i.type);
    const label = { contradiction: "contradiction", unknown: "unknown", document: "only a document or comment says so", misplaced: "the cited lines don't have these names" }[i.type];
    const out = [`${i.id} (${(i.pages ?? [i.page]).join(", ")}; ${label}): ${wide ? i.said : i.said.slice(0, 400)}`];
    if (i.problem) out.push(`  Your line: ${i.problem}.`);
    const places = i.cites.slice(0, wide ? 4 : 2).map((c) => c.raw).join(" ");
    if (places === before && !wide) out.push(`  ${places}: see above`);
    else for (const c of i.cites.slice(0, wide ? 4 : 2)) out.push(`  ${c.raw}`, ...cited(c, lines, wide, redact));
    before = places;
    if (i.found?.length) out.push("  In code and config:", ...(redact ? redactLines(i.found.map((h) => h.text)) : i.found.map((h) => h.text)).map((t, n) => `    [${i.found[n].at}] ${t}`));
    if (i.only?.length) out.push(`  Only where it is cited, nowhere else in code or config: ${i.only.slice(0, 4).map((n) => `"${n}"`).join(", ")}`);
    if (i.unread?.length) out.push(`  Never read, so not searched: ${i.unread.join(", ")}`);
    if (i.nowhere?.length) out.push(`  Nowhere in code or config: ${i.nowhere.slice(0, 6).map((n) => `"${n}"`).join(", ")}`);
    return out.join("\n");
  });
}
