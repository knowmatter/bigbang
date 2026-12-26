// A map of the code: every readable file with the names it defines. It says where to
// look, never what the code does. Made without AI, so it can cover a large project.
import fs from "node:fs";
import path from "node:path";
import { lfHash, isFile, plural, readJson, sha256, writeJson, writeText } from "./util.mjs";
import { MAX_FILE, classify, componentsOf, listFiles, readSourceFile, splitLines } from "./files.mjs";
import { redactLines } from "./redact.mjs";
import { citationsOf, mapFile } from "./verify.mjs";

const cacheFile = (dirs) => path.join(dirs.notes, "run", "code-map.json");

/** Raise it when the map of an unchanged project would come out different. */
const VERSION = 3;
/** Code read in full in a standard run, besides start files, in characters. About 60,000 tokens. */
export const KEY_CHARS = 216_000;
const KEY_MAX = 60_000;       // a larger file would take the room of several others
const KEY_MIN_LOGIC = 8;      // fewer decisions than this: a list of types, or glue
const PER_AREA = 2;
const MAX_NAMES = 80;
const MAX_WORDS = 30;
const MAX_ROWS = 30;

export const NOT_MAPPED = { test: "tests", generated: "generated", boilerplate: "boilerplate" };
export const CODE_KINDS = new Set(["code", "route", "model", "entry", "migration"]);

// ---------------------------------------------------------------------------
// What one file defines

const family = (file) => {
  const ext = file.match(/\.(\w+)$/)?.[1].toLowerCase();
  if (/^([cm]?[jt]sx?|vue|svelte)$/.test(ext)) return "js";
  if (/^(java|cs|fs|vb|kts?|scala|groovy|swift|php)$/.test(ext)) return "jvm";
  if (/^(c|cc|cpp|h|hpp)$/.test(ext)) return "c";
  if (/^(sh|bash|ps1|psm1)$/.test(ext)) return "shell";
  if (/^(exs?|clj)$/.test(ext)) return "lisp";
  return { py: "py", go: "go", rb: "rb", rs: "rs", sql: "sql", lua: "shell", pl: "shell", r: "shell" }[ext];
};

const JS_MODIFIER = "(?:(?:public|private|protected|static|async|override|readonly|abstract|get|set)\\s+)";
const MODIFIER = "(?:(?:public|private|protected|internal|static|final|abstract|sealed|synchronized|async|virtual|override|partial|readonly|open|data|inline|suspend|fileprivate|default|native|new)\\s+)";
/** Per language: patterns whose first group is a name. */
const NAMES = {
  js: [
    /^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:class|interface|(?:const\s+)?enum|function\s*\*?|namespace)\s+([A-Za-z_$][\w$]*)/,
    // "type X," in a list of imports isn't a definition.
    /^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<.*>\s*)?=/,
    /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)/,
    /^(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:function\b|\([^)]*\)\s*(?::[^=]+)?=>|\w+\s*=>)/,
    new RegExp(`^\\s+${JS_MODIFIER}+(#?[A-Za-z_$][\\w$]*)\\s*(?:<[^>]*>)?\\(`),
    /^\s{1,4}([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\([^()]*\)\s*(?::\s*[^={]+)?\{\s*$/,
  ],
  py: [/^\s*(?:async\s+)?(?:def|class)\s+(\w+)/],
  go: [/^func\s+(?:\([^)]*\)\s*)?(\w+)/, /^type\s+(\w+)/],
  jvm: [
    new RegExp(`^\\s*${MODIFIER}*(?:class|interface|enum(?:\\s+class)?|record|struct|object|trait|protocol|extension|@interface)\\s+(\\w+)`),
    new RegExp(`^\\s*${MODIFIER}*(?:fun|func|function|def)\\s+(?:<[^>]+>\\s*)?(?:[\\w.]+\\.)?(\\w+)`),
    new RegExp(`^\\s*${MODIFIER}+[\\w<>\\[\\],.? ]+\\s(\\w+)\\s*\\(`),
  ],
  rb: [/^\s*(?:class|module|def)\s+(?:self\.)?([\w:]+[?!]?)/],
  rs: [/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|unsafe|const|extern)\s+)*(?:fn|struct|enum|trait|mod|type|union)\s+(\w+)/],
  sql: [/\bcreate\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+|materialized\s+)?(?:view|function|procedure|trigger|type)\s+(?:if\s+not\s+exists\s+)?["`[]?([\w.]+)/i],
  shell: [/^\s*(?:function\s+([\w-]+)|([\w-]+)\s*\(\)\s*\{)/i, /^\s*(\w+)\s*(?:<-|=)\s*function\b/],
  c: [/^\s*(?:typedef\s+)?(?:class|struct|enum(?:\s+class)?|union|namespace)\s+(\w+)\s*[:{]?\s*[^;]*$/, /^[A-Za-z_][\w:*&<>,\s]*\s[*&]*([\w:~]+)\s*\([^;]*$/],
  lisp: [/^\s*\(?(?:def|defp|defn|defmodule|defprotocol|defrecord|defmacro)-?\s+([\w.?!-]+)/],
};
const NO_NAME = /^(if|for|while|switch|catch|return|function|constructor|super|await|else|do|try|with|new|typeof|describe|it|test|init|main|override|get|set|async|static|void|String|this)$/;

const VERB = "Get|Post|Put|Patch|Delete|Head|Options";
/** Groups: verb, path. A plain call such as cache.get("x") isn't a route, so there the path starts with "/". */
const ROUTES = [
  new RegExp(`@(${VERB}|All|route|api_route)\\(\\s*\\[?\\s*["'\`]([^"'\`\\s]*)["'\`]`, "gi"),
  new RegExp(`@(?:[\\w.]+\\.)?(${VERB}|route|api_route|websocket)\\(\\s*["'](/[^"'\\s]*)["']`, "gi"),
  new RegExp(`[@[](?:(${VERB}|Request)Mapping|Http(${VERB}))\\s*\\(\\s*(?:(?:value|path|Name)\\s*=\\s*)?\\{?\\s*"([^"\\s]*)"`, "g"),
  new RegExp(`\\.(${VERB}|All|route|Handle|HandleFunc|HandleFunction|MapGet|MapPost|MapPut|MapDelete|MapPatch)\\(\\s*["'\`](/[^"'\`\\s]*)["'\`]`, "gi"),
  /\b(path|re_path|url)\(\s*r?["']([\w^$<>:/.()?+\\-]+\/[\w^$<>:/.()?+\\-]*)["']\s*,/g,
];
const TABLES = [
  /\b(?:tableName|__tablename__|db_table|table_name)\s*[:=]\s*["'`](\w[\w.]*)["'`]/g,
  /\b(?:pgTable|mysqlTable|sqliteTable|createTable|create_table|ToTable|renameTable|dropTable)\(?\s*:?["'`]?(\w[\w.]*)["'`]?/g,
  /[@[]Table\(\s*(?:\{\s*)?(?:name\s*=\s*)?["'](\w[\w.]*)["']/g,
  /@Entity\(\s*(?:\{\s*name:\s*)?["'](\w[\w.]*)["']/g,
  /\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?["'`[]?(\w[\w.]*)/gi,
];
const ENVS = [
  /\b(?:process\.env|import\.meta\.env)\.([A-Z_][A-Z0-9_]+)\b/g,
  /\b(?:process\.env|import\.meta\.env|os\.environ|ENV)\[\s*["'`]([A-Za-z_][\w]+)["'`]\s*\]/g,
  /\b(?:os\.getenv|os\.environ\.get|os\.Getenv|os\.LookupEnv|System\.getenv|Environment\.GetEnvironmentVariable|ENV\.fetch|getenv|env::var|std::env::var)\(\s*["'`]([A-Za-z_]\w+)["'`]/g,
];
const LOGIC = /\b(?:if|elif|elsif|for|foreach|while|switch|case|when|match|catch|except|rescue|throw|raise|await|return)\b/g;
const COMMENT = /^\s*(?:\/\/+|\/\*+|\*+\/?|#(?![!\w[])|--(?!>)|"""|''')\s?/;
const NOT_ABOUT = /copyright|licen[cs]e|spdx|eslint|prettier|@ts-|istanbul|noqa|pylint|generated|coding[:=]|todo|fixme|region|all rights/i;

const NOT_CODE = /^\s*(?:import\b|from\b|package\b|using\b|use\b|require\b|#include|["']use |@\w|\[\w|export \* from|[}\])]|[\w$]+,?\s*$)/;

/** The comment above the first definition, or else at the top of the file, as one short sentence. */
function aboutOf(lines, first) {
  const blocks = [];
  let block = null;
  let code = false;
  let gap = false;
  const close = () => { if (block) blocks.push(block); block = null; };
  for (const l of lines.slice(0, Math.min(first ? first - 1 : 40, 400))) {
    if (gap && COMMENT.test(l)) { if (code) block = null; else close(); }
    gap = !l.trim();
    if (COMMENT.test(l)) (block ??= []).push(l.replace(COMMENT, "").replace(/\*\/\s*$|"""\s*$|'''\s*$/, "").trim());
    else if (gap) continue;
    // A comment between lines of code is about those lines, not about the file.
    else if (NOT_CODE.test(l)) close();
    else { if (code) block = null; else close(); code = true; }
  }
  if (first || !code) close();
  for (const b of blocks.reverse()) {
    const text = b.filter((l) => !/^@\w|\S+@\S+\.\w/.test(l)).join(" ").replace(/<[^>]+>|\{@\w+\s+([^}]+)\}/g, "$1").replace(/\s+/g, " ").replace(/^["'`\s]+|["'`\s]+$/g, "");
    if (text.length < 15 || text.split(" ").length < 3 || NOT_ABOUT.test(b.join(" ")) || /[;{}]\s*$/.test(text)) continue;
    return text.match(/^.{15,160}?[.!?](?=\s|$)/)?.[0] ?? (text.length > 160 ? `${text.slice(0, 157)}...` : text);
  }
  return null;
}

/** What a file defines. */
export const outline = (text, file) => outlineOf(redactLines(splitLines(text)), file);

/** lines: with the secrets removed, before anything is taken from them. */
function outlineOf(lines, file) {
  const out = { lines: lines.length };
  const lang = family(file);
  if (!lang) {
    const title = /\.(md|mdx|markdown|rst|adoc)$/i.test(file) && lines.slice(0, 60).map((l) => l.match(/^(?:#+|=)\s+(.+)$|^title:\s*(.+)$/)).find(Boolean);
    if (title) out.about = (title[1] ?? title[2]).replace(/^["']|["']$/g, "").slice(0, 160);
    return out;
  }
  const names = new Map();
  const routes = new Set();
  const tables = new Set();
  const env = new Set();
  let logic = 0;
  lines.forEach((l, i) => {
    if (!l.trim() || l.length > 1000 || COMMENT.test(l)) return;
    logic += l.match(LOGIC)?.length ?? 0;
    for (const re of NAMES[lang]) {
      const m = l.match(re);
      const name = m && (m[1] ?? m[2]);
      if (!name) continue;
      if (!NO_NAME.test(name) && name.length > 1 && !names.has(name)) names.set(name, i + 1);
      break;
    }
    if (/["'`]/.test(l) || lang === "sql") {
      for (const re of ROUTES) for (const m of l.matchAll(re)) {
        const [verb, where] = m.length > 3 ? [m[1] ?? m[2], m[3]] : [m[1], m[2]];
        routes.add(`${/^(map)?(get|post|put|patch|delete|head|options)$/i.test(verb) ? `${verb.replace(/^map/i, "").toUpperCase()} ` : ""}${where || "/"}:${i + 1}`);
      }
      for (const re of TABLES) for (const m of l.matchAll(re)) if (!/^(if|exists|name|table)$/i.test(m[1])) tables.add(m[1]);
    }
    for (const re of ENVS) for (const m of l.matchAll(re)) env.add(m[1]);
  });
  const about = aboutOf(lines, names.size ? Math.min(...names.values()) : null);
  if (about) out.about = about;
  out.logic = logic;
  if (names.size) out.names = [...names].slice(0, MAX_NAMES).map(([n, at]) => `${n}:${at}`);
  if (names.size > MAX_NAMES) out.more_names = names.size - MAX_NAMES;
  if (routes.size) out.routes = [...routes].slice(0, MAX_NAMES);
  if (tables.size) out.tables = [...tables].slice(0, MAX_NAMES);
  if (env.size) out.env = [...env].slice(0, MAX_NAMES);
  return out;
}

// ---------------------------------------------------------------------------
// The map of all sources

export const nameOf = (entry) => entry.replace(/:\d+$/, "");
const fileId = (id, file) => `${id}:${file}`;

const splitNames = (text) => text.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();

/** How often each word is used in code and comments. Text in quotes is left out: it can be data. */
function wordsIn(lines, entry) {
  const own = new Set(splitNames([entry.path, ...(entry.names ?? [])].join(" ")).match(/[a-z]{3,}/g));
  const code = lines.join("\n").replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`/g, " ");
  const count = new Map();
  for (const w of splitNames(code).match(/[a-z]{4,24}/g) ?? []) if (!own.has(w)) count.set(w, (count.get(w) ?? 0) + 1);
  return count;
}

/**
 * Every readable file of the sources, except tests and generated code. words: what a file
 * talks about besides its names, so that a search finds it.
 * Returns {files: [{id, path, kind, component, lines, names, words, …, uses, hash}], left: {id: {files, tests, generated, secret}}}.
 */
export function buildMap(sources, t0) {
  const files = [];
  const left = {};
  const code = [];
  const inFiles = new Map();
  for (const s of sources) {
    const { root, files: list, secret } = listFiles(s, t0);
    const components = componentsOf(list);
    const n = left[s.id] = { files: list.length, mapped: 0, tests: 0, generated: 0, boilerplate: 0, secret };
    for (const file of list) {
      const kind = classify(file, components);
      if (NOT_MAPPED[kind]) { n[NOT_MAPPED[kind]]++; continue; }
      n.mapped++;
      const component = components.filter((c) => c === "" || file.startsWith(c + "/")).sort((a, b) => b.length - a.length)[0] || ".";
      const entry = { id: s.id, path: file, kind, component };
      files.push(entry);
      let text = null;
      try { if (fs.statSync(path.join(root, file)).size <= MAX_FILE) text = readSourceFile(root, file); } catch { /* gone since it was listed */ }
      if (text === null) continue;
      const lines = redactLines(splitLines(text));
      Object.assign(entry, outlineOf(lines, file));
      if (!CODE_KINDS.has(kind)) continue;
      entry.hash = sha256(text).slice(7, 23);
      const count = wordsIn(lines, entry);
      for (const w of count.keys()) inFiles.set(w, (inFiles.get(w) ?? 0) + 1);
      // A large project has millions of words: only the most used ones of each file are kept.
      code.push([entry, root, [...count].sort((a, b) => b[1] - a[1]).slice(0, Math.max(MAX_WORDS, Math.min(120, Math.floor(2_000_000 / list.length))))]);
    }
  }
  // Used by: in how many folders other files mention a name that only this file (or one more)
  // defines. Folders, because a hundred files of the same sort next to each other are one user.
  const definedIn = new Map();
  for (const [e] of code) for (const n of new Set((e.names ?? []).map(nameOf))) if (n.length > 4) definedIn.set(n, [...(definedIn.get(n) ?? []), e]);
  for (const [n, where] of definedIn) if (where.length > 2) definedIn.delete(n);
  const usedIn = new Map();
  // The files are read again, because the text of a large project doesn't fit in memory.
  for (const [e, root] of code) {
    let text;
    try { text = readSourceFile(root, e.path); } catch { continue; }
    const used = new Set();
    for (const x of new Set((text ?? "").match(/[A-Za-z_]\w{4,}/g))) for (const d of definedIn.get(x) ?? []) if (d !== e) used.add(d);
    for (const d of used) usedIn.set(d, (usedIn.get(d) ?? new Set()).add(`${e.id}:${path.posix.dirname(e.path)}`));
    if (used.size) e.calls = used.size;
  }
  for (const [d, folders] of usedIn) d.uses = folders.size;
  // A word tells files apart when this one uses it often and few others do.
  for (const [e, , count] of code) {
    const top = count.filter(([w]) => code.length < 20 || inFiles.get(w) < code.length / 4)
      .map(([w, n]) => [w, (1 + Math.log(n)) * Math.log((code.length + 1) / inFiles.get(w))]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_WORDS);
    if (top.length) e.words = top.map(([w]) => w).join(" ");
  }
  return { files, left };
}

/** The map for the current run. Kept until a source changes, because building it takes seconds. */
export function loadMap({ sources, t0, dirs, fresh = false }) {
  const key = sha256(JSON.stringify([VERSION, t0.safety?.exclude ?? [], sources.map((s) => [s.id, s.revision, s.include ?? [], s.exclude ?? []])]));
  const cached = readJson(cacheFile(dirs), null);
  if (!fresh && cached?.key === key) return cached;
  const map = { key, ...buildMap(sources, t0) };
  writeJson(cacheFile(dirs), map);
  return map;
}

// ---------------------------------------------------------------------------
// Finding a file by words

const stem = (w) => (w.length > 4 ? w.replace(/(?:ing|ed|es|s)$/, "") : w);
// Rare in code, so they would count as telling words.
const FILLER = new Set("the and for are was were has have had does did not but its this that these those with without from into onto than then when where which what who whom whose why how any all some each every both can could may might must should would will shall there their they them you your our ours his her him she one two out over under about after before again also only just more most much many such same other another very being been isn doesn don didn aren hasn wasn won an as at be by do he if in is it me my no nor of on or so to up us we am".split(" "));
/** The words of a text or a name, without their endings and filler words: "StatusNotifications" gives status, notification. */
export const termsOf = (text) => (splitNames(text).match(/[\p{L}\p{N}]{2,}/gu) ?? []).filter((w) => !FILLER.has(w)).map(stem);

/** Lists of types and constants: they have the names, but decide nothing. */
export const isThin = (f) => CODE_KINDS.has(f.kind) && f.kind !== "migration" && !f.logic;

/**
 * Prepares a search over the map. find(text) returns [{f, score}], best first: a word counts
 * most in the path, a rare word more than a common one, and a file that decides something
 * more than a list of types. weight(term) says how much a word tells files apart.
 */
export function finder(map) {
  const files = [];
  const inFiles = new Map();
  for (const f of map.files) {
    if (f.kind === "docs" || f.kind === "changelog") continue;
    const tf = new Map();
    const count = (text, n) => { for (const t of new Set(termsOf(text))) tf.set(t, (tf.get(t) ?? 0) + n); };
    count(f.path, 4);
    count((f.names ?? []).map(nameOf).join(" "), 1);
    count([...(f.routes ?? []), ...(f.tables ?? []), ...(f.env ?? []), f.about ?? ""].join(" "), 1);
    count(f.words ?? "", 1);
    for (const t of tf.keys()) inFiles.set(t, (inFiles.get(t) ?? 0) + 1);
    files.push({ f, tf });
  }
  const weight = (t) => { const n = inFiles.get(t); return n ? Math.log(1 + (files.length - n + 0.5) / (n + 0.5)) : 0; };
  const find = (text) => {
    const terms = [...new Set(termsOf(text))].filter((t) => inFiles.has(t));
    const out = [];
    for (const { f, tf } of files) {
      let score = 0;
      let got = 0;
      for (const t of terms) { const n = tf.get(t); if (n) { got++; score += weight(t) * n * 2.2 / (n + 1.2); } }
      if (got) out.push({ f, got, of: terms.length, score: score * (1 + Math.min(f.logic ?? 0, 20) / 40) });
    }
    return out.sort((a, b) => b.score - a.score || (a.f.path < b.f.path ? -1 : 1));
  };
  return { find, weight };
}

// ---------------------------------------------------------------------------
// Areas: folders that belong together

const PASS = /^(src|lib|libs|source|main|app|pkg|internal|java|kotlin)$/i;

/** A function that gives a file's area: at most two folders below its component that tell something. */
export function areasOf(files) {
  const kids = new Map();
  const own = new Map();
  for (const f of files) {
    const parts = `${f.id}:${f.path}`.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (i === parts.length - 1) own.set(dir, (own.get(dir) ?? 0) + 1);
      else kids.set(dir, (kids.get(dir) ?? new Set()).add(parts[i]));
    }
  }
  return (f) => {
    const dirs = f.path.split("/").slice(0, -1);
    const skip = f.component === "." ? 0 : f.component.split("/").length;
    let told = 0;
    let to = skip;
    while (to < dirs.length && told < 2) {
      to++;
      const dir = `${f.id}:${dirs.slice(0, to).join("/")}`;
      if (!PASS.test(dirs[to - 1]) && !(kids.get(dir)?.size === 1 && !own.has(dir))) told++;
    }
    return `${f.id}:${dirs.slice(0, to).join("/") || "."}`;
  };
}

// ---------------------------------------------------------------------------
// Key code: what a standard run reads in full

// Code that is about the project, not of it.
const ASIDE = /(^|\/)(seed(er)?s?|examples?|samples?|demos?|stories|scripts|tools|bench(marks?)?|playground)\/|\.stories\./i;
const HELPER = /(^|\/)(utils?|helpers?|common|shared)\/|(utils?|helpers?)\.\w+$/i;
const WORTH = 0.35;           // less than this part of its component's best score: filler

const log = (n) => Math.log2(1 + (n ?? 0));
/**
 * A file explains the system when it brings many parts together and decides something.
 * That others use it counts less, or helpers would win. A shorter file wins from an equal one.
 * Each number counts by its logarithm, so that a long file full of decisions doesn't win by length.
 */
export const scoreOf = (f, size) => log(f.logic) * (0.5 + log(f.calls)) * (1 + log(f.uses) / 4) / (size / 3.6 + 300) ** 0.25 * (ASIDE.test(f.path) ? 0.2 : HELPER.test(f.path) ? 0.6 : 1);

/**
 * Mark the key code of the newly planned sources as "must be read". A project whose code
 * fits is read completely. Else every component gets its best file while there is room,
 * those without a start file first, and the rest is shared out by how much logic they have.
 */
export function markKeyCode({ plan, map, planned }) {
  const byPath = new Map(map.files.map((f) => [fileId(f.id, f.path), f]));
  const eligible = (s) => s.section !== "docs" && s.depth === "standard" && !s.chosen;
  let room = KEY_CHARS;
  const all = [];
  const seen = new Set();
  for (const [id, s] of Object.entries(plan.sources)) {
    for (const f of s.files) {
      const m = byPath.get(fileId(id, f.path));
      if (f.key && !planned.has(id)) room -= f.size;
      if (f.must || f.why || !planned.has(id) || !eligible(s) || !m || m.logic === undefined || !["code", "route", "model", "migration"].includes(f.kind) || f.size > MAX_FILE) continue;
      if (seen.has(m.hash)) { f.why = "the same as another file"; continue; }
      seen.add(m.hash);
      all.push({ f, m, score: scoreOf(m, f.size) });
    }
  }
  const mark = ({ f }) => { f.must = true; f.key = true; f.rank = 5.5; room -= f.size; };
  if (all.reduce((n, x) => n + x.f.size, 0) <= room) { all.forEach(mark); return; }

  const good = all.filter(({ f, m }) => f.kind !== "migration" && m.logic >= KEY_MIN_LOGIC && f.size <= KEY_MAX).sort((a, b) => b.score - a.score || (a.f.path < b.f.path ? -1 : 1));
  const area = areasOf(map.files.filter((f) => CODE_KINDS.has(f.kind)));
  const components = new Map();
  for (const x of good) {
    const c = `${x.m.id}:${x.m.component}`;
    components.set(c, [...(components.get(c) ?? []), x]);
  }
  const started = new Set(Object.entries(plan.sources).flatMap(([id, s]) => s.files.filter((f) => f.must && f.kind === "entry").map((f) => { const m = byPath.get(fileId(id, f.path)); return `${id}:${m?.component}`; })));
  const logic = (c) => components.get(c).reduce((n, x) => n + x.m.logic, 0);
  const order = [...components.keys()].sort((a, b) => started.has(a) - started.has(b) || logic(b) - logic(a));
  const perArea = new Map();
  const take = (x) => { const a = area(x.m); if ((perArea.get(a) ?? 0) >= PER_AREA || x.f.size > room) return false; perArea.set(a, (perArea.get(a) ?? 0) + 1); mark(x); return true; };
  // The best file of each component, but none may take the room of the components after it.
  order.forEach((c, i) => {
    const most = Math.max(12_000, 2 * room / (order.length - i));
    components.get(c).find((x) => x.f.size <= most && take(x));
  });
  const worth = (x) => x.score >= WORTH * components.get(`${x.m.id}:${x.m.component}`)[0].score;
  const total = order.reduce((n, c) => n + logic(c), 0);
  const free = room;
  for (const c of [...order].sort((a, b) => logic(b) - logic(a))) {
    let share = free * logic(c) / total;
    for (const x of components.get(c)) if (!x.f.must && worth(x) && x.f.size <= share && take(x)) share -= x.f.size;
  }
  // What was too small a share for one component is still room for another.
  for (const x of good) if (!x.f.must && worth(x)) take(x);
}

// ---------------------------------------------------------------------------
// What was read, on the pages and in the published map

/**
 * How much of each file was read: "full" (handed out), "part" (opened, or cited on a page).
 * full: Set of ids; opened: Set of ids; pages: from readPages.
 */
export function readStates({ map, full, opened, pages }) {
  const part = new Set(opened);
  for (const { text } of pages.values()) for (const c of citationsOf(text)) part.add(fileId(c.id, c.path));
  return new Map(map.files.map((f) => { const k = fileId(f.id, f.path); return [k, full.has(k) ? "full" : part.has(k) ? "part" : null]; }));
}

/** The name that stands for a file: the one it is called after, else the first that isn't a helper type. */
function mainName(f) {
  const plain = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const file = plain(path.posix.basename(f.path).replace(/\.\w+$/, ""));
  const names = (f.names ?? []).map(nameOf);
  return names.find((n) => plain(n) === file) ?? names.find((n) => plain(n).length > 4 && (plain(n).includes(file) || file.includes(plain(n)))) ?? names.find((n) => !/(Props|Type|Options|Params)$/.test(n)) ?? names[0];
}

/** A component's code, one row per area, the ones with the most logic first. */
export function areaRows({ map, states, belongs }) {
  const code = map.files.filter((f) => CODE_KINDS.has(f.kind));
  const area = areasOf(code);
  const rows = new Map();
  for (const f of code) {
    if (!belongs(f)) continue;
    const a = area(f);
    const r = rows.get(a) ?? { area: a, files: 0, full: 0, part: 0, logic: 0, list: [] };
    r.files++;
    r.logic += f.logic ?? 0;
    const state = states.get(fileId(f.id, f.path));
    if (state) r[state]++;
    r.list.push(f);
    rows.set(a, r);
  }
  return fold([...rows.values()]).sort((a, b) => b.logic - a.logic || b.files - a.files || (a.area < b.area ? -1 : 1)).map((r) => {
    const best = r.list.sort((a, b) => scoreOf(b, 2000) - scoreOf(a, 2000) || (b.uses ?? 0) - (a.uses ?? 0));
    const names = [...new Set(best.map(mainName).filter(Boolean))];
    return { area: r.area, files: r.files, full: r.full, part: r.part, names };
  });
}

const howRead = (r) => (r.full || r.part ? [r.full ? `${r.full} in full` : null, r.part ? `${r.part} in part` : null].filter(Boolean).join(", ") : "only mapped");

export const areaLines = (rows) => rows.slice(0, MAX_ROWS).map((r) => `  ${r.area} | ${plural(r.files, "file")} | ${howRead(r)} | ${r.names.slice(0, 6).join(", ")}`)
  .concat(rows.length > MAX_ROWS ? [`  and ${rows.length - MAX_ROWS} smaller folders`] : []);

const BLOCK = /\n*<!-- bigbang:code -->[\s\S]*?<!-- \/bigbang:code -->/;

/**
 * Too many folders for one table: put folders together under the one they are in, those with
 * the least logic first. So lists of types take one row, and every file is still counted.
 */
function fold(rows) {
  while (rows.length > MAX_ROWS) {
    const groups = new Map();
    for (const r of rows) {
      const parts = r.area.split("/");
      for (let n = parts.length; n > 0; n--) { const a = parts.slice(0, n).join("/"); if (!groups.has(a)) groups.set(a, []); groups.get(a).push(r); }
    }
    let best = null;
    for (const [area, list] of groups) {
      if (list.length < 2) continue;
      const g = { area, list, logic: list.reduce((n, r) => n + r.logic, 0) };
      if (!best || g.logic < best.logic || (g.logic === best.logic && g.area.length > best.area.length)) best = g;
    }
    if (!best) break;
    const sum = (k) => best.list.reduce((n, r) => n + r[k], 0);
    rows = rows.filter((r) => !best.list.includes(r)).concat({ area: best.area, files: sum("files"), full: sum("full"), part: sum("part"), logic: best.logic, list: best.list.flatMap((r) => r.list) });
  }
  return rows;
}

/** The page with the table of all code that belongs to no component page, such as shared packages. */
export const REST_PAGE = "architecture.md";

/** The pages that get a table, each with its rows. */
export function codeTables({ map, states, owner, planned }) {
  const own = [...new Set(planned.map((x) => x.page).filter((x) => x.startsWith("components/")))];
  return [...own, REST_PAGE].map((page) => ({ page, rows: areaRows({ map, states, belongs: (f) => (page === REST_PAGE ? !owner(f) : owner(f) === page) }) }));
}

function codeBlock(rows, rest) {
  const files = rows.reduce((n, r) => n + r.files, 0);
  const read = rows.reduce((n, r) => n + r.full + r.part, 0);
  const more = rows.slice(MAX_ROWS);
  return [
    "<!-- bigbang:code -->", rest ? "## Where the other code is" : "## Where the code is", "",
    `${rest ? "Code that belongs to no component page, such as shared packages: " : ""}${plural(files, "code file")}, of which ${read === files ? "all" : read} ${read === 1 ? "was" : "were"} read for this knowledge base.${read < files ? " \"Only mapped\" means that nobody read the code: the names say where to look, not what it does." : ""} Counted by bigbang's script.`, "",
    "| Folder | Files | Read | Main names |", "|---|---|---|---|",
    ...rows.slice(0, MAX_ROWS).map((r) => `| \`${r.area}\` | ${r.files} | ${howRead(r)} | ${r.names.slice(0, 6).map((n) => `\`${n}\``).join(", ")} |`),
    ...(more.length ? ["", `And ${plural(more.length, "smaller folder")} with ${plural(more.reduce((n, r) => n + r.files, 0), "file")}.`] : []),
    "<!-- /bigbang:code -->",
  ].join("\n");
}

/** Put the table into a page. rest: it is about code outside the components. Returns true when the page changed. */
export function writeCodeBlock(file, rows, rest = false) {
  const text = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n");
  const block = rows.length ? `\n\n${codeBlock(rows, rest)}` : "";
  const next = BLOCK.test(text) ? text.replace(BLOCK, () => block) : block ? `${text.trimEnd()}${block}\n` : text;
  if (next === text) return false;
  writeText(file, next);
  return true;
}

/** Totals for sources.md, the receipt and the report. */
export function countCode({ map, states }) {
  const code = map.files.filter((f) => CODE_KINDS.has(f.kind));
  const count = (s) => code.filter((f) => states.get(fileId(f.id, f.path)) === s).length;
  const sum = (k) => Object.values(map.left).reduce((n, s) => n + (s[k] ?? 0), 0);
  return { files: code.length, full: count("full"), part: count("part"), mapped: count(null), tests: sum("tests"), generated: sum("generated"), secret: sum("secret") };
}

/**
 * Write .bigbang/code-map.jsonl: a first line about the map, then one line per file.
 * counted: false when it isn't known which files were read in full.
 */
export function writeMap({ stateDir, map, states, planned, owner, generated, counted = true }) {
  const about = {
    bigbang_code_map: 1,
    about: "Where things are in the code. Made by a script: names tell where to look, not what the code does. Open the file before you say anything about it.",
    generated, read_known: counted, sources: map.left,
    pages: Object.fromEntries(planned.filter((x) => x.page.startsWith("components/")).map((x) => [x.page, x.places.map((y) => fileId(y.id, y.path))])),
  };
  const lines = map.files.map(({ id, path: p, kind, component, lines: n, logic, about: what, names, more_names, routes, tables, env, words }) => {
    const f = { id, path: p };
    return { file: fileId(id, p), kind, component, page: owner(f), read: states.get(fileId(id, p)) ?? undefined, lines: n, logic, about: what, names, more_names, routes, tables, env, words };
  });
  writeText(mapFile(stateDir), [about, ...lines].map((x) => JSON.stringify(x)).join("\n") + "\n");
  return lfHash(mapFile(stateDir));
}

/** The map with the files of sources that aren't on this machine now, as the last map had them. */
export function withKept(map, old, ids) {
  const missing = ids.filter((id) => !map.left[id] && old?.about.sources?.[id]);
  if (!missing.length) return map;
  const kept = old.files.map(({ file, page, read, ...f }) => ({ ...f, id: file.slice(0, file.indexOf(":")), path: file.slice(file.indexOf(":") + 1) })).filter((f) => missing.includes(f.id));
  return { ...map, files: [...map.files, ...kept], left: { ...map.left, ...Object.fromEntries(missing.map((id) => [id, old.about.sources[id]])) } };
}

/** The component pages and their folders as the last map has them, in the form of the page plan. */
export const plannedIn = (old) => Object.entries(old?.about.pages ?? {}).map(([page, list]) => ({ page, places: list.map((x) => ({ id: x.slice(0, x.indexOf(":")), path: x.slice(x.indexOf(":") + 1) })) }));

/** {about, files}, or null when there is no map. */
export function readMap(stateDir) {
  if (!isFile(mapFile(stateDir))) return null;
  try {
    const [about, ...files] = fs.readFileSync(mapFile(stateDir), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
    return about?.bigbang_code_map === 1 ? { about, files } : null;
  } catch { return null; }
}
