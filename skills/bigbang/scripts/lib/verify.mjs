// Checks on a knowledge base, and the receipt that says they passed.
// Used by check and finish during a run, and by `npx bigbang-kb announce` and
// `verify` afterwards, when the sources may not be on this machine.
import fs from "node:fs";
import path from "node:path";
import { isDir, isFile, lfHash, plural, readJson, sha256, UserError, writeJson, writeText } from "./util.mjs";
import { parseYaml } from "./t0.mjs";
import { classify, listFiles, readSourceFile, splitLines } from "./files.mjs";
import { normalizeQuery } from "./search.mjs";

export const REQUIRED_PAGES = [
  "index.md", "overview.md", "architecture.md", "build-and-deploy.md", "infrastructure.md", "security.md", "operations.md",
  "platforms.md", "development.md", "decisions.md", "glossary.md", "sources.md", "open-questions.md", "changelog.md",
];
export const mapFile = (stateDir) => path.join(stateDir, "code-map.jsonl");
export const receiptFile = (stateDir) => path.join(stateDir, "run.json");

/** Every markdown page of the knowledge base, as Map(path → {file, text}). */
export function readPages(kb) {
  const pages = new Map();
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) { if (r !== "html") walk(path.join(dir, e.name), r); }
      else if (e.name.endsWith(".md")) pages.set(r, { file: path.join(dir, e.name), text: fs.readFileSync(path.join(dir, e.name), "utf8") });
    }
  };
  if (isDir(kb)) walk(kb, "");
  return new Map([...pages].sort(([a], [b]) => (a < b ? -1 : 1)));
}

const withoutCode = (text) => text.replace(/^([ \t]*)(```|~~~)[\s\S]*?^\1\2.*$/gm, (m) => m.replace(/[^\n]/g, "")).replace(/`[^`\n]*`/g, "");

/** Citations in a page: [{id, path, from, to, raw}]. */
export function citationsOf(text) {
  const out = [];
  for (const m of withoutCode(text).matchAll(/\[([a-z0-9][a-z0-9_-]*|T0):([^\s\]][^\]\n]*)\](?!\()/g)) {
    const [target, line] = m[1] === "T0" ? [m[2]] : m[2].split(/#(?=[^#]*$)/);
    const range = line?.match(/^L(\d+)(?:-L(\d+))?$/);
    out.push({ raw: m[0], id: m[1], path: target, badRange: line !== undefined && !range, from: range ? +range[1] : null, to: range ? +(range[2] ?? range[1]) : null });
  }
  return out;
}

/** Does a dotted key exist in the T0? Keys may hold dots or spaces; conventions count from 1. */
function hasKey(value, key) {
  if (key === "") return value !== undefined;
  if (Array.isArray(value)) { const m = key.match(/^(\d+)(?:\.(.*))?$/); return !!m && hasKey(value[m[1] - 1], m[2] ?? ""); }
  if (!value || typeof value !== "object") return false;
  return Object.keys(value).some((k) => (key === k && value[k] !== undefined) || (key.startsWith(k + ".") && hasKey(value[k], key.slice(k.length + 1))));
}

/**
 * Check the pages themselves. With `sources`, citations are checked against the
 * files too. Returns [{page, message}].
 */
export function checkPages({ kb, pages, sourceIds, t0, sources }) {
  const problems = [];
  const lists = new Map();
  const lineCache = new Map();
  const project = t0 && { ...t0, project: typeof t0.project === "string" ? { name: t0.project } : t0.project };
  const listOf = (id) => {
    if (!lists.has(id)) {
      const s = sources?.find((x) => x.id === id);
      if (!s) lists.set(id, null);
      else {
        const l = listFiles(s, t0);
        lists.set(id, { ...l, readable: new Set(l.files), all: new Set(l.all), folders: new Set(l.all.flatMap((f) => { const p = f.split("/"); return p.slice(1).map((_, i) => p.slice(0, i + 1).join("/")); })) });
      }
    }
    return lists.get(id);
  };
  const linesOf = (l, id, file) => {
    const k = `${id}:${file}`;
    if (!lineCache.has(k)) lineCache.set(k, splitLines(readSourceFile(l.root, file) ?? ""));
    return lineCache.get(k);
  };

  for (const [page, { file, text }] of pages) {
    const add = (message) => problems.push({ page, message });
    const fm = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
    if (!fm) add("has no frontmatter");
    else {
      try {
        const data = parseYaml(fm[1], "the frontmatter");
        for (const k of ["title", "summary", "sources", "updated"]) if (data?.[k] === undefined || data[k] === null || data[k] === "") add(`the frontmatter misses "${k}"`);
      } catch (e) { add(e.message); }
    }
    for (const [, link] of withoutCode(text).matchAll(/\]\(([^)#\s]+\.md)(?:#[^)]*)?\)/g)) {
      if (!/^\w+:/.test(link) && !fs.existsSync(path.resolve(path.dirname(file), decodeURI(link)))) add(`links to ${link}, which doesn't exist`);
    }
    const seen = new Set();
    for (const c of citationsOf(text)) {
      if (seen.has(c.raw)) continue;
      seen.add(c.raw);
      if (c.id === "T0") {
        if (project && !hasKey(project, c.path)) add(`${c.raw}: the T0 has no "${c.path}". If this is about how bigbang is set up, leave it out and say it in your report`);
        continue;
      }
      if (!sourceIds.has(c.id)) { add(`${c.raw}: no source is called "${c.id}"`); continue; }
      if (c.badRange) { add(`${c.raw}: write lines as #L10 or #L10-L20`); continue; }
      const l = listOf(c.id);
      if (!l) continue;
      const p = c.path.replace(/^\.\//, "").replace(/\/+$/, "") || ".";
      if (!l.all.has(p)) {
        if (p !== "." && !l.folders.has(p)) add(`${c.raw}: no such file or folder`);
        else if (c.from) add(`${c.raw}: a folder has no lines`);
        continue;
      }
      if (!c.from) continue;
      if (!l.readable.has(p)) { add(`${c.raw}: this file is excluded, so its lines can't be cited`); continue; }
      const lines = linesOf(l, c.id, p);
      if (c.from < 1 || c.to < c.from || c.to > lines.length) add(`${c.raw}: the file has ${lines.length} lines`);
      else if (lines.slice(c.from - 1, c.to).every((x) => !x.trim())) add(`${c.raw}: those lines are empty`);
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Open questions

export const QUESTION_SECTIONS = ["Contradictions", "Unknown", "Not read"];

/** The page's items: {Contradictions: [text], Unknown: [...], "Not read": [...]}; null for a missing section. `other`: further headings. */
export function readQuestions(text) {
  const out = { ...Object.fromEntries(QUESTION_SECTIONS.map((s) => [s, null])), other: [] };
  let section = null;
  for (const line of splitLines(text)) {
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      section = QUESTION_SECTIONS.find((s) => h[1].toLowerCase() === s.toLowerCase() || h[1].toLowerCase() === s.toLowerCase() + "s") ?? null;
      if (section) out[section] = []; else out.other.push(h[1]);
    } else if (section) {
      if (/^(\d+[.)]|[-*])\s+/.test(line)) out[section].push(line.replace(/^(\d+[.)]|[-*])\s+/, ""));
      else if (out[section].length && line.trim()) out[section][out[section].length - 1] += "\n" + line.trim();
    }
  }
  return out;
}

const start = (item) => `"${item.replace(/\s+/g, " ").slice(0, 70)}…"`;

/**
 * searches: [{q, files, top}]; seenFiles: Set of "<id>:<path>" that were read or opened;
 * notRead: what the script knows wasn't read.
 */
const ANSWERS = new Set(["entry", "route", "model", "code", "config", "deploy", "ci", "build", "migration"]);

export function checkQuestions({ text, searches, seenFiles, notRead = [] }) {
  const problems = [];
  const add = (message) => problems.push({ page: "open-questions.md", message });
  const q = readQuestions(text);
  for (const s of QUESTION_SECTIONS) if (!q[s]) add(`needs a "## ${s}" section (write "None." when it is empty)`);
  for (const h of q.other) add(`has a section "${h}". Put its items under ${QUESTION_SECTIONS.map((s) => `"${s}"`).join(", ")}, or on the page they belong to`);
  if (q["Not read"]?.length === 0 && notRead.length) add(`"Not read" is empty, but not everything was read: ${notRead.slice(0, 5).join("; ")}`);
  for (const item of q.Contradictions ?? []) {
    if (new Set(citationsOf(item).map((c) => c.raw)).size < 2) add(`${start(item)}: a contradiction cites both sides`);
  }
  const log = new Map(searches.map((s) => [s.q, s]));
  for (const item of q.Unknown ?? []) {
    const m = item.match(/Searched(?: for)?:\s*([^\n]*)/i);
    const terms = m ? [...m[1].matchAll(/["“`]([^"”`]+)["”`]/g)].map((t) => normalizeQuery(t[1])) : [];
    if (new Set(terms).size < 2) { add(`${start(item)}: search for it first, in at least two ways, and end the item with: Searched: "first words", "other words"`); continue; }
    const never = terms.filter((t) => !log.has(t));
    if (never.length) { add(`${start(item)}: no search for ${never.map((t) => `"${t}"`).join(", ")} was run`); continue; }
    const hits = terms.flatMap((t) => log.get(t).top ?? []);
    if (hits.length && !hits.some((f) => seenFiles.has(f))) add(`${start(item)}: your searches found files you haven't opened, e.g. ${hits.slice(0, 2).join(", ")}. Look there first`);
    else {
      // Documents often don't have the answer; the code that uses a thing usually does.
      const unopened = [...new Set(terms.flatMap((t) => (log.get(t).top ?? []).filter((f) => ANSWERS.has(classify(f.slice(f.indexOf(":") + 1), []))).slice(0, 3)))].filter((f) => !seenFiles.has(f));
      if (unopened.length) add(`${start(item)}: your searches found it in ${unopened.slice(0, 3).join(", ")}, which you haven't opened. The answer may be there`);
    }
  }
  return problems;
}

/** Does citation c cover the place r cites: the same file, and lines that overlap? */
export const covers = (c, r) => c.id === r.id && c.path === r.path && (!c.from || !r.from || (c.from <= (r.to ?? r.from) && (c.to ?? c.from) >= r.from));

/** Only the words of a text, to compare titles. */
export const normalWords = (text) => text.replace(/\[[^\]]*\]/g, " ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const overlap = (c, ref) => {
  const m = ref.match(/^([^:]+):(.*?)(?:#L(\d+)(?:-L?(\d+))?)?$/);
  if (!m || c.id !== m[1] || c.path !== m[2]) return false;
  if (!c.from || !m[3]) return true;
  return c.from <= +(m[4] ?? m[3]) && c.to >= +m[3];
};

/**
 * Every contradiction on the page was judged to be one. Two parts of a system with
 * different settings often look like a contradiction and aren't.
 */
export function checkJudged({ text, claims, verdicts }) {
  const problems = [];
  const judged = [...verdicts].map(([id, v]) => {
    const places = (claims?.items.find((i) => i.id === id)?.places ?? []).map((p) => p.at);
    return { id, v, refs: v.refs, all: [...v.refs, ...places], need: Math.min(2, v.refs.length || places.length) };
  });
  for (const item of readQuestions(text).Contradictions ?? []) {
    const cites = citationsOf(item);
    const hits = (refs) => new Set(cites.filter((c) => refs.some((r) => overlap(c, r))).map((c) => c.raw)).size;
    if (judged.some((j) => j.v.verdict === "contradiction" && j.need && hits(j.all) >= j.need)) continue;
    const fine = judged.find((j) => j.v.verdict === "fine" && j.refs.length && hits(j.refs) >= j.need);
    const how = problems.length ? "" : ". If both places can be true at once, such as two programs with their own settings, take it off the page. If not, add a line to compare.md: X1: contradiction [place] [place] <why both can't be true>";
    problems.push({ page: "open-questions.md", message: `${start(item)}: ${fine ? `you judged this "fine" in ${fine.id}` : "no verdict says this is a contradiction"}${how}` });
  }
  return problems;
}

/** Verdicts that aren't on the page: a contradiction needs one item that cites both sides. */
export function checkListed({ text, claims, verdicts }) {
  const problems = [];
  const fileOf = (r) => r.replace(/#.*$/, "");
  const q = readQuestions(text);
  const filesOf = (item) => new Set(citationsOf(item).map((c) => `${c.id}:${c.path}`));
  const contradictions = (q.Contradictions ?? []).map(filesOf);
  const anywhere = filesOf(text);
  for (const [id, v] of verdicts) {
    const item = claims.items.find((x) => x.id === id);
    if (v.verdict === "fine" || (!item && id.startsWith("C"))) continue;
    const files = [...new Set([...v.refs, ...(item?.places ?? []).map((p) => p.at)].map(fileOf))];
    const both = Math.min(2, new Set(v.refs.map(fileOf)).size || files.length);
    const listed = v.verdict === "contradiction" ? contradictions.some((c) => files.filter((f) => c.has(f)).length >= both) : files.some((f) => anywhere.has(f));
    if (files.length && !listed) problems.push({ page: "open-questions.md", message: `${id} (${v.verdict}) isn't there: ${(item?.question ?? v.text).slice(0, 120)}` });
  }
  return problems;
}

// "Not checked" is about the writer, not about the project: the answer may be one search away.
const UNCHECKED = [
  /\b(?:was|were)(?: not|n[\u2019']t)(?: \w+ly)? (?:verified|confirmed)\b/i,
  /\b(?:was|were|has|have|had)(?: not|n[\u2019']t)(?: been)?(?: \w+ly)? (?:checked|opened|examined|inspected|investigated|looked (?:up|at|into))\b/i,
  /\b(?:not|nothing|nowhere)\b[^.\n]{0,40}\b(?:in|from|by) the (?:lines|files|parts?|packets?|notes|excerpts?|material)(?: that were| we| I)? (?:read|seen|opened|shown|checked)\b/i,
  /\bin the (?:read|seen|opened) (?:lines|files|parts?)\b/i,
];
const PARTLY = /\b(?:only )?(?:was |were )?(?:read|seen|checked) (?:only )?(?:up )?to line \d+/i;

/** Sentences that admit something wasn't looked up. sources.md and "Not read" may say what wasn't read. */
export function checkWording(pages) {
  const problems = [];
  for (const [page, { text }] of pages) {
    if (page === "sources.md" || page === "changelog.md") continue;
    const body = withoutCode(text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "").replace(/<!-- human -->[\s\S]*?<!-- \/human -->/g, ""));
    let section = "";
    for (const line of splitLines(body)) {
      section = line.match(/^##\s+(.+?)\s*$/)?.[1].toLowerCase() ?? section;
      const notRead = page === "open-questions.md" && section === "not read";
      const m = [...(notRead ? [] : UNCHECKED), PARTLY].map((re) => line.match(re)).find(Boolean);
      const how = problems.length ? "" : ". Look now, with search and open, and write what you find. If no source answers it, it is an Unknown on open-questions.md. If the sentence is about the product itself, write it in the present tense";
      if (m) problems.push({ page, message: `"…${line.slice(Math.max(0, m.index - 70), m.index + m[0].length + 20).trim()}…" says you didn't look${how}` });
    }
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Manifest, HTML and the reading summary

/** Compare manifest.json with the pages, and fill in their hashes. `only`: pages whose hash may change. */
export function checkManifest({ kb, pages, only = null, write = true }) {
  const file = path.join(kb, "manifest.json");
  if (!isFile(file)) return [{ page: "manifest.json", message: "doesn't exist. Write it last, after the pages" }];
  let manifest;
  try { manifest = readJson(file); } catch (e) { return [{ page: "manifest.json", message: e.message }]; }
  if (!Array.isArray(manifest.pages)) return [{ page: "manifest.json", message: 'needs a "pages" list' }];
  const problems = [];
  const listed = new Set(manifest.pages.map((p) => p.path));
  for (const p of pages.keys()) if (!listed.has(p)) problems.push({ page: "manifest.json", message: `doesn't list ${p}` });
  for (const p of listed) if (!pages.has(p)) problems.push({ page: "manifest.json", message: `lists ${p}, which doesn't exist` });
  let changed = false;
  for (const p of manifest.pages) {
    if (!pages.has(p.path) || (only && !only.has(p.path))) continue;
    const hash = lfHash(pages.get(p.path).file);
    if (p.hash !== hash) { p.hash = hash; changed = true; }
  }
  if (changed && write) writeJson(file, manifest);
  return problems;
}

const lf = (s) => s.replace(/\r\n/g, "\n").trim();

/** Every page has an HTML page that holds its current text. */
export function checkHtml({ kb, pages }) {
  const problems = [];
  for (const [page, { text }] of pages) {
    const file = path.join(kb, "html", page.replace(/\.md$/, ".html"));
    if (!isFile(file)) problems.push({ page: `html/${page.replace(/\.md$/, ".html")}`, message: "doesn't exist" });
    else if (!lf(fs.readFileSync(file, "utf8")).includes(lf(text.replace(/<\/script/gi, "<\\/script")))) problems.push({ page: `html/${page.replace(/\.md$/, ".html")}`, message: `doesn't hold the current text of ${page}. Build it again` });
  }
  return problems;
}

const BLOCK = /<!-- bigbang:reading -->[\s\S]*?<!-- \/bigbang:reading -->/;

/** The "What was read" section of sources.md, written by code so the numbers are right. */
export function readingBlock(reading, compared, facts, reviewed, code) {
  const rows = Object.entries(reading).map(([id, r]) => `| ${id} | ${r.files} | ${r.must} | ${r.read} | ${r.skipped.length} | ${r.not_read.length} |`);
  const out = [
    "<!-- bigbang:reading -->", "## What was read", "",
    "Counted by bigbang's script. The other files were searched, and opened when a page needed them.", "",
    "| Source | Files | To read | Read | Skipped | Over the limit |", "|---|---|---|---|---|---|", ...rows,
  ];
  if (code?.files) {
    const n = (x) => x.toLocaleString("en-US");
    const aside = [code.tests && `${n(code.tests)} tests`, code.generated && `${n(code.generated)} generated files`, code.secret && `${n(code.secret)} files that can hold secrets, which are never read`].filter(Boolean);
    out.push("", `**The code:** ${plural(code.files, "file").replace(/^\d+/, n(code.files))}. ${n(code.full)} read in full, ${n(code.part)} in part, and ${n(code.mapped)} only mapped: their names and places are known, what they do isn't on these pages.${aside.length ? ` Not on the map: ${aside.join(", ")}.` : ""}`);
  }
  const skipped = Object.entries(reading).flatMap(([id, r]) => r.skipped.map((s) => [s.reason, `${id}/${s.path}`]));
  if (skipped.length) {
    out.push("", "**Skipped, and why:**", "");
    const byReason = new Map();
    for (const [reason, p] of skipped) byReason.set(reason, [...(byReason.get(reason) ?? []), p]);
    for (const [reason, list] of byReason) out.push(`- ${reason.replace(/[\r\n]+/g, " ")}: ${list.slice(0, 10).map((p) => `\`${p}\``).join(", ")}${list.length > 10 ? ` and ${list.length - 10} more` : ""}`);
  }
  const over = Object.entries(reading).flatMap(([id, r]) => r.not_read.map((p) => `${id}/${p}`));
  if (over.length) out.push("", `**Not read, because the limit for one run was reached:** ${over.slice(0, 20).map((p) => `\`${p}\``).join(", ")}${over.length > 20 ? ` and ${over.length - 20} more` : ""}`);
  if (compared) out.push("", `**Claims compared with the code and config:** ${compared.items}, of which ${compared.contradictions} ${compared.contradictions === 1 ? "is a contradiction" : "are contradictions"} and ${compared.unsure} couldn't be settled.${compared.dropped ? ` The script found ${compared.dropped} more possible ones that weren't compared.` : ""}`);
  if (facts) out.push("", `**Facts noted while reading:** from ${facts.files} files. ${facts.leftOut ? `${facts.leftOut} of them ${facts.leftOut === 1 ? "is" : "are"} on no page, because a reader wouldn't look for what ${facts.leftOut === 1 ? "it says" : "they say"}.` : "All of them are cited on a page."}`);
  if (reviewed) out.push("", `**Second look:** ${reviewed} open questions and statements that had only a document behind them were put next to the code once more before the pages were accepted.`);
  out.push("<!-- /bigbang:reading -->");
  return out.join("\n");
}

/** Put the block into sources.md. Returns true when the page changed. */
export function writeReadingBlock(kb, block) {
  const file = path.join(kb, "sources.md");
  const text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const next = BLOCK.test(text) ? text.replace(BLOCK, () => block) : `${text.trimEnd()}\n\n${block}\n`;
  if (next === text) return false;
  writeText(file, next);
  return true;
}

// ---------------------------------------------------------------------------
// The receipt

const seal = ({ seal: _, ...rest }) => sha256(JSON.stringify(rest));

export function writeReceipt(stateDir, receipt) {
  const body = { bigbang: 1, about: "Written by bigbang's finish command after all checks passed. Don't edit.", ...receipt };
  writeJson(receiptFile(stateDir), { ...body, seal: seal(body) });
}

/**
 * Check a project folder against its receipt, without needing the sources.
 * status: "verified"; "pages-only" (updated by gravity, reading not covered by a
 * receipt); "none" (no receipt); "failed". edited: pages changed by hand since.
 */
export function verifyProject(root) {
  const stateDir = path.join(root, ".bigbang");
  const kb = path.join(root, "knowledgebase");
  const problems = [];
  const edited = [];
  if (!isFile(receiptFile(stateDir))) return { status: "none", problems, edited };
  let receipt;
  let state;
  try {
    receipt = readJson(receiptFile(stateDir));
    state = readJson(path.join(stateDir, "state.json"));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { status: "failed", problems: [e.message], edited };
  }
  if (receipt.seal !== seal(receipt)) problems.push("the receipt (.bigbang/run.json) was changed by hand");
  if (state.status !== "complete") problems.push(`the last run didn't finish (state.json status is "${state.status}")`);
  else if (state.finished !== receipt.finished) problems.push("state.json was completed without bigbang's finish command");
  const last = path.join(stateDir, "T0.last.yaml");
  if (!isFile(last) || lfHash(last) !== receipt.t0_hash) problems.push("T0.last.yaml isn't the one from the last completed run");
  if (receipt.code_map && (!isFile(mapFile(stateDir)) || lfHash(mapFile(stateDir)) !== receipt.code_map)) problems.push("code-map.jsonl isn't the one from the last completed run");
  const pages = readPages(kb);
  for (const p of Object.keys(receipt.pages ?? {})) if (!pages.has(p)) problems.push(`${p} is gone since the check`);
  const changed = new Map([...pages].filter(([p, { file }]) => receipt.pages?.[p] !== lfHash(file)));
  edited.push(...changed.keys());
  // Someone may have added a note by hand. That's fine, as long as the page still holds together.
  const ids = new Set(Object.keys(state.sources ?? {}));
  for (const p of checkPages({ kb, pages: changed, sourceIds: ids, t0: null })) problems.push(`${p.page}: ${p.message}`);
  return { status: problems.length ? "failed" : receipt.reading ? "verified" : "pages-only", problems, edited, receipt };
}

