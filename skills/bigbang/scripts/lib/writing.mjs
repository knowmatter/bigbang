// The writing plan: which pages, in which order, and the notes that belong to
// each. An AI forgets what it read long before it writes the last page, so the
// notes are handed out again, page by page, and what reached no page is named.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { escapeRe, glob, isFile, readJson, writeJson } from "./util.mjs";
import { listFiles, splitLines } from "./files.mjs";
import { runDir } from "./packets.mjs";
import { REQUIRED_PAGES, citationsOf } from "./verify.mjs";

export const pagePlanFile = (dirs) => path.join(dirs.notes, "page-plan.md");
export const unusedFile = (dirs) => path.join(dirs.notes, "left-out.md");
const progressFile = (dirs) => path.join(runDir(dirs), "writing.json");
const LAYOUT = fileURLToPath(new URL("../../references/knowledgebase.md", import.meta.url));

export const LEFT_BATCH = 40;

// ---------------------------------------------------------------------------
// The pages that differ per project: components, APIs, databases

const REF = /\[([a-z0-9][a-z0-9_-]*):([^\]\n]+)\]/g;
const clean = (p) => p.trim().replace(/#.*$/, "").replace(/^\.\//, "").replace(/\/+$/, "") || ".";
const under = (file, place) => place === "." || file === place || file.startsWith(place + "/");

/**
 * Read the AI's page plan: lines such as "components/orders.md: [shop:services/orders]".
 * Returns {pages: [{page, places: [{id, path}]}], problems, none, absent}.
 */
export function readPagePlan({ dirs, sources, t0 }) {
  if (!isFile(pagePlanFile(dirs))) return { pages: [], problems: [], none: false, absent: true };
  const pages = [];
  const problems = [];
  let none = false;
  const lists = new Map();
  const exists = (id, p) => {
    const source = sources.find((s) => s.id === id);
    if (!source) return false;
    if (!lists.has(id)) lists.set(id, listFiles(source, t0).all);
    return lists.get(id).some((f) => under(f, p));
  };
  for (const l of splitLines(fs.readFileSync(pagePlanFile(dirs), "utf8"))) {
    if (/^\W*none\W+\S.{9,}/i.test(l)) none = true;
    const m = l.match(/^\W*((?:components|apis|data)\/[a-z0-9][\w./-]*?\.md)\b(.*)$/i);
    if (!m) continue;
    const places = [...m[2].matchAll(REF)].map((r) => ({ id: r[1], path: clean(r[2]) }));
    if (!places.length) problems.push(`${m[1]}: name the folder or file it is about, as [<source>:<path>]`);
    for (const p of places) if (!exists(p.id, p.path)) problems.push(`${m[1]}: [${p.id}:${p.path}] doesn't exist`);
    if (pages.some((x) => x.page === m[1])) problems.push(`${m[1]} is listed twice`);
    pages.push({ page: m[1], places });
  }
  if (!pages.length && !none) problems.push('it lists no page. If there is no component, API or database at all, write "none: <why>"');
  return { pages, problems, none, absent: false };
}

/** What the files suggest: folders that build something, API specs, database folders. */
export function pageHints(plan) {
  const folder = (f) => (f.includes("/") ? path.posix.dirname(f) : ".");
  const pick = (test) => [...new Set(Object.entries(plan.sources).flatMap(([id, s]) => s.files.filter(test).map((f) => `[${id}:${folder(f.path)}]`)))];
  return {
    components: pick((f) => f.kind === "build" && !/requirements|\.sln$|mkdocs/i.test(f.path) || /(^|\/)([^/]*Dockerfile[^/]*|Containerfile)$/i.test(f.path)),
    apis: Object.entries(plan.sources).flatMap(([id, s]) => s.files.filter((f) => f.kind === "api-spec").map((f) => `[${id}:${f.path}]`)),
    data: pick((f) => f.kind === "migration"),
  };
}

// Details first, then the pages that sum them up, the map last.
const LAST = ["architecture.md", "build-and-deploy.md", "infrastructure.md", "security.md", "operations.md", "platforms.md", "development.md", "decisions.md", "overview.md", "glossary.md", "sources.md", "open-questions.md", "changelog.md", "index.md"];
if (LAST.length !== REQUIRED_PAGES.length || LAST.some((p) => !REQUIRED_PAGES.includes(p))) throw new Error("the writing order misses a page");

export function pageOrder(planned) {
  const rank = (p) => ["components/", "apis/", "data/"].findIndex((d) => p.page.startsWith(d));
  return [...[...planned].sort((a, b) => rank(a) - rank(b)).map((p) => p.page), ...LAST];
}

// ---------------------------------------------------------------------------
// The notes

/**
 * Every fact the AI wrote down: [{text, refs: [{id, path}], verdict?}]. A claim that
 * was compared since comes with its verdict instead of the line in the notes.
 */
export function collectNotes({ dirs, plan, claims, verdicts }) {
  const notes = [];
  const compared = (claims?.items ?? []).filter((i) => i.type === "check" || i.type === "conflict").map((i) => i.question);
  const refsOf = (text) => citationsOf(text).filter((c) => c.id !== "T0").map((c) => ({ id: c.id, path: c.path }));
  for (const id of Object.keys(plan.sources)) {
    const dir = path.join(dirs.notes, id);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((n) => /^\d+\.md$/.test(n)).sort((a, b) => parseInt(a) - parseInt(b))) {
      let last = null;
      for (const line of splitLines(fs.readFileSync(path.join(dir, f), "utf8"))) {
        const text = line.trim();
        if (!text || /^#|^```/.test(text) || /nothing relevant/i.test(text) || /^\W*nothing\b/i.test(plain(text))) { last = null; continue; }
        const claim = text.match(/^\W*(CHECK|CONFLICT)\W+(.+)$/);
        if (claim) {
          last = null;
          if (compared.some((q) => q.includes(claim[2].slice(0, 300)))) continue;
          notes.push({ source: id, text: `NOT COMPARED YET, look at the code before you use it: ${claim[2]}`, refs: refsOf(text) });
          continue;
        }
        const refs = refsOf(text);
        // A line without a place belongs to the one before it.
        if (!refs.length && last) { last.text += `\n  ${text}`; continue; }
        last = { source: id, text, refs };
        notes.push(last);
      }
    }
  }
  for (const [id, v] of verdicts) {
    const item = claims?.items.find((i) => i.id === id);
    const refs = [...v.refs, ...(item?.places ?? []).map((p) => p.at)].map((r) => { const [, s, p] = r.match(/^([^:]+):(.*)$/); return { id: s, path: clean(p) }; });
    const what = item ? `${item.question.replace(/^(The docs claim|Noted while reading): |\s*(Does the code or config confirm it|Which side does the code confirm)\?$/g, "")} ` : "";
    notes.push({ source: refs[0]?.id, verdict: v.verdict, text: `${id}, compared: ${v.verdict}. ${what}${v.text}`, refs });
  }
  return notes;
}

// ---------------------------------------------------------------------------
// Which note belongs to which page

// By the kind of file a note comes from, or by what it talks about.
const TOPICS = {
  "architecture.md": { words: /\b(calls?|publish\w*|subscrib\w*|queues?|topics?|exchanges?|gateway|prox(y|ies)|communicat\w*|protocols?|connects? to|webhooks?|event[- ]driven|architecture)\b/i },
  "build-and-deploy.md": { kinds: ["ci", "build", "changelog"], words: /\b(pipelines?|workflows?|releases?|registry|artifacts?|docker images?|container images?|published? (to|as|on)|deploy\w*|rollback|tags?)\b/i },
  "infrastructure.md": { kinds: ["deploy"], words: /\b(clusters?|namespaces?|replicas?|helm|terraform|kubernetes|k8s|ingress|load balancer|volumes?|dns|hosts?|vms?|autoscal\w*|buckets?|regions?|ports?)\b/i },
  "security.md": { words: /\b(auth\w*|tokens?|secrets?|credentials?|certificates?|certs?|tls|ssl|https|encrypt\w*|roles?|permissions?|passwords?|access|cors|log[- ]?in|sign[- ]?in|oauth\w*|oidc|saml|api keys?|private keys?|signatures?|personal data|allow-?lists?|anonymous\w*)\b/i },
  "operations.md": { kinds: ["observability"], words: /\b(logs?|logging|metrics?|alerts?|dashboards?|monitor\w*|health\w*|probes?|schedul\w*|cron|daily|weekly|monthly|nightly|hourly|jobs?|backups?|retention|timeouts?|retr(y|ies)|runbooks?|on-call|renew\w*|expir\w*|clean-?up|tracing|sla|slos?)\b/i },
  "platforms.md": { shared: true, words: /\b(external|third[- ]party|saas|cloud|aws|azure|gcp|s3|sdks?|identity provider|depends on|vendor)\b/i },
  "development.md": { kinds: ["tooling"], files: /(^|\/)(CONTRIBUTING|DEVELOP\w*|AGENTS|CLAUDE|HACKING|STYLE\w*)[^/]*$/i, words: /\b(lint\w*|formatters?|tests?|testing|coverage|locally|local setup|prerequisites?|install\w*|node(\.js)? \d|python \d|java \d|contribut\w*|branch\w*|commits?|pull requests?|debug\w*|seed\w*|migrations?|dev server|hot reload)\b/i },
  "decisions.md": { files: /(^|\/)(adrs?|decisions?|rfcs?)(\/|[-_.])|roadmap/i, words: /\b(decision|decided|chosen|chose|deprecated?|legacy|replaced?|roadmap|planned|superseded|instead of|migrated?|moved to|will be removed)\b/i },
  "overview.md": { files: /^(README|index|overview)[^/]*$|^docs?\/(README|index|overview|about|introduction)[^/]*$/i, words: /\b(purpose|customers?|business|use cases?|capabilit\w*|key features?)\b/i },
};

const GENERIC = new Set(["src", "source", "app", "apps", "api", "apis", "server", "service", "services", "client", "web", "packages", "package", "libs", "docs", "config", "data", "database", "main", "core", "common", "shared", "openapi", "swagger", "schema", "migrations", "models", "routes"]);
const plain = (text) => text.replace(/\[[^\]\n]*\]/g, " ");

/** The notes for each page of the order, as Map(page → [note]). */
export function assignNotes({ notes, planned, order, plan }) {
  const files = new Map(Object.entries(plan.sources).flatMap(([id, s]) => s.files.map((f) => [`${id}:${f.path}`, f])));
  const components = planned.filter((p) => p.page.startsWith("components/"));
  // Of two nested components, a file belongs to the inner one.
  const owner = (r) => {
    let best = null;
    for (const c of components) for (const p of c.places) if (p.id === r.id && under(r.path, p.path) && (!best || p.path.length > best.length || best.path === ".")) best = { page: c.page, length: p.path.length, path: p.path };
    return best?.page;
  };
  const out = new Map(order.map((p) => [p, []]));
  for (const { page, places } of planned) {
    const slug = path.posix.basename(page, ".md");
    const names = [...new Set([slug, ...places.map((p) => (p.path === "." ? p.id : path.posix.basename(p.path).replace(/\.\w+$/, "")))])].filter((n) => n.length > 3 && !GENERIC.has(n.toLowerCase()));
    const named = names.length ? new RegExp(`(?<![\\w-])(?:${names.map((n) => escapeRe(n).replace(/[-_]/g, "[-_ ]")).join("|")})(?![\\w-])`, "i") : null;
    const isComponent = page.startsWith("components/");
    out.set(page, notes.filter((n) => n.refs.some((r) => (isComponent ? owner(r) === page : places.some((p) => p.id === r.id && under(r.path, p.path)))) || named?.test(plain(n.text))));
  }
  for (const [page, t] of Object.entries(TOPICS)) {
    out.set(page, notes.filter((n) => {
      if (n.refs.some((r) => { const f = files.get(`${r.id}:${r.path}`); return (f && t.kinds?.includes(f.kind)) || t.files?.test(r.path); })) return true;
      if (t.shared && plan.sources[n.source]?.section === "shared") return true;
      return t.words.test(plain(n.text));
    }));
  }
  out.set("open-questions.md", notes.filter((n) => n.verdict === "contradiction" || n.verdict === "unsure"));
  return out;
}

/** Split a page's notes into parts of at most `max` characters, sources kept together. */
export function splitParts(notes, max) {
  const parts = [[]];
  let used = 0;
  for (const n of notes) {
    if (used + n.text.length + 3 > max && parts[parts.length - 1].length) { parts.push([]); used = 0; }
    parts[parts.length - 1].push(n);
    used += n.text.length + 3;
  }
  return parts;
}

/** What references/knowledgebase.md says a page contains. */
export function pageSpec(page) {
  const name = /^(components|apis|data)\//.test(page) ? page.replace(/\/.*$/, page.startsWith("components/") ? "/\\<id\\>.md" : "/\\<name\\>.md") : page;
  const lines = splitLines(fs.readFileSync(LAYOUT, "utf8"));
  const from = lines.findIndex((l) => l.startsWith(`**${name}**`));
  if (from < 0) return "";
  const out = [];
  let fence = false;
  for (const l of lines.slice(from)) {
    if (/^\s*```/.test(l)) fence = !fence;
    if (!fence && out.length && (/^## /.test(l) || /^\*\*[^*]+\.md\*\*/.test(l))) break;
    out.push(l);
  }
  return out.join("\n").trim();
}

// ---------------------------------------------------------------------------
// Progress

export const writingProgress = (dirs) => readJson(progressFile(dirs), { shown: {}, done: [] });

/**
 * The next part of a page's notes, or the page that must be written first.
 * parts(page) returns its parts. Returns {page, part, parts, exists}, {write: page} or {finished: true}.
 */
export function nextPage({ dirs, order, exists, parts, again }) {
  const p = writingProgress(dirs);
  if (again) {
    const page = p.current;
    if (page) { p.shown[page] = Math.max(0, (p.shown[page] ?? 1) - 1); p.done = p.done.filter((x) => x !== page); }
  }
  for (const page of order) {
    if (p.done.includes(page) && exists(page)) continue;
    if (p.done.includes(page)) return { write: page };
    const all = parts(page);
    const part = p.shown[page] ?? 0;
    p.shown[page] = part + 1;
    p.current = page;
    if (part + 1 >= all.length) p.done.push(page);
    writeJson(progressFile(dirs), p);
    return { page, part, parts: all, exists: exists(page) };
  }
  return { finished: true };
}

// ---------------------------------------------------------------------------
// Facts that reached no page

/** Lines of left-out.md: "[shop:src/x.ts] why it is left out". A glob may name several files. */
function readUnused(dirs) {
  if (!isFile(unusedFile(dirs))) return [];
  return splitLines(fs.readFileSync(unusedFile(dirs), "utf8")).flatMap((l) => {
    const reason = l.replace(REF, "").replace(/^[\s\-*:,.]+/, "").trim();
    return reason.length < 10 ? [] : [...l.matchAll(REF)].map((r) => ({ id: r[1], match: glob(clean(r[2])) }));
  });
}

/**
 * Files with facts in the notes that no page cites. Citing a file's folder isn't enough.
 * Returns {left: [{file, facts}], files, leftOut}.
 */
export function leftovers({ dirs, notes, pages }) {
  const cited = new Set([...pages.values()].flatMap(({ text }) => citationsOf(text).map((c) => `${c.id}:${c.path}`)));
  const unused = readUnused(dirs);
  const byFile = new Map();
  for (const n of notes) {
    if (n.verdict || !n.refs.length) continue;
    const key = `${n.refs[0].id}:${n.refs[0].path}`;
    const e = byFile.get(key) ?? { file: key, facts: [], used: false, out: false };
    e.facts.push(n.text);
    e.used ||= n.refs.some((r) => cited.has(`${r.id}:${r.path}`));
    e.out ||= n.refs.every((r) => unused.some((u) => u.id === r.id && u.match(r.path)));
    byFile.set(key, e);
  }
  const all = [...byFile.values()];
  return { left: all.filter((e) => !e.used && !e.out), files: all.length, leftOut: all.filter((e) => !e.used && e.out).length };
}
