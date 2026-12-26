// The writing plan: which pages, in which order, and the notes that belong to
// each. An AI forgets what it read long before it writes the last page, so the
// notes are handed out again, page by page, and what reached no page is named.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CITATION, endCode, escapeRe, glob, isFile, readJson, sizeOf, withoutBrackets, writeJson } from "./util.mjs";
import { listFiles, splitLines } from "./files.mjs";
import { runDir } from "./packets.mjs";
import { claimKey } from "./claims.mjs";
import { CODE_KINDS } from "./codemap.mjs";
import { REQUIRED_PAGES, citationsOf, covers, normalWords } from "./verify.mjs";

export const pagePlanFile = (dirs) => path.join(dirs.notes, "page-plan.md");
export const unusedFile = (dirs) => path.join(dirs.notes, "left-out.md");
const progressFile = (dirs, name) => path.join(runDir(dirs), `${name}.json`);
const LAYOUT = fileURLToPath(new URL("../../references/knowledgebase.md", import.meta.url));

export const LEFT_BATCH = 40;

// ---------------------------------------------------------------------------
// The pages that differ per project: components, APIs, databases

const REF = new RegExp(CITATION, "g");
const clean = (p) => path.posix.normalize(p.trim().replace(/#.*$/, "") || ".").replace(/\/+$/, "") || ".";
const under = (file, place) => place === "." || file === place || file.startsWith(place + "/");

/**
 * Read the AI's page plan: lines such as "components/orders.md: [shop:services/orders]", and
 * "other: [shop:packages/ui] shared screens" for code that is no component.
 * Returns {pages: [{page, places: [{id, path}]}], problems, none, absent}.
 */
export function readPagePlan({ dirs, sources, t0, plan }) {
  if (!isFile(pagePlanFile(dirs))) return { pages: [], problems: [], none: false, absent: true };
  const pages = [];
  const problems = [];
  const other = [];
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
    const m = l.match(/^\W*((?:components|apis|data)\/[a-z0-9][\w./-]*?\.md)\b(.*)$/i) ?? l.match(/^\W*(other)\W*?:(.*)$/i);
    if (!m) continue;
    const places = [...m[2].matchAll(REF)].map((r) => ({ id: r[1], path: clean(r[2]) }));
    if (!places.length) problems.push(`${m[1]}: name the folder or file it is about, as [<source>:<path>]`);
    for (const p of places) if (!exists(p.id, p.path)) problems.push(`${m[1]}: [${p.id}:${p.path}] doesn't exist`);
    if (/^other$/i.test(m[1])) {
      if (!/\w{3}/.test(m[2].replace(REF, ""))) problems.push(`other: say in a few words what ${m[2].trim() || "it"} is`);
      other.push(...places);
      continue;
    }
    if (pages.some((x) => x.page === m[1])) problems.push(`${m[1]} is listed twice`);
    pages.push({ page: m[1], places });
  }
  if (!pages.length && !none) problems.push('it lists no page. If there is no component, API or database at all, write "none: <why>"');
  for (const o of other) for (const { page, places } of pages) if (page.startsWith("components/") && places.some((p) => p.id === o.id && p.path !== o.path && under(p.path, o.path))) problems.push(`other: [${o.id}:${o.path}] holds what ${page} is about. Give that page the whole folder, or name only the folders beside it`);
  if (!none && !problems.length) problems.push(...codeWithoutPage({ plan, pages, other }));
  return { pages, problems, none, absent: false };
}

/** Sources with much code that no component page is about. A page that names a few files of its component gets few notes, and /gravity can't tell where new code belongs. */
function codeWithoutPage({ plan, pages, other }) {
  const owner = ownerIn(pages);
  return Object.entries(plan.sources).filter(([, s]) => s.section === "project").flatMap(([id, s]) => {
    const code = s.files.filter((f) => CODE_KINDS.has(f.kind));
    const free = code.filter((f) => !owner({ id, path: f.path }) && !other.some((o) => o.id === id && under(f.path, o.path)));
    if (free.length < 10 || free.length <= code.length / 10) return [];
    const folders = new Map();
    for (const f of free) { const k = f.path.split("/").slice(0, -1).slice(0, 2).join("/") || "."; folders.set(k, (folders.get(k) ?? 0) + 1); }
    const list = [...folders].sort((a, b) => b[1] - a[1]);
    return [`${free.length} of the ${code.length} code files of ${id} belong to no component page: ${list.slice(0, 20).map(([f, n]) => `[${id}:${f}] ${n}`).join(", ")}${list.length > 20 ? ` and ${list.length - 20} more folders` : ""}. Name the whole folder of a component, not single files in it. Is a component missing? Add its page. For code that is no component, such as shared packages, add a line: "other: [${id}:<folder>] <what it is>"`];
  });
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
  const compared = new Set((claims?.items ?? []).map((i) => i.key).filter(Boolean));
  const refsOf = (text) => citationsOf(text).filter((c) => c.id !== "T0").map((c) => ({ ...c, path: clean(c.path) }));
  for (const id of Object.keys(plan.sources)) {
    const dir = path.join(dirs.notes, id);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((n) => /^\d+\.md$/.test(n)).sort((a, b) => parseInt(a) - parseInt(b))) {
      let last = null;
      for (const line of splitLines(fs.readFileSync(path.join(dir, f), "utf8"))) {
        const text = line.trim();
        if (!text || /^#|^```/.test(text) || /nothing relevant/i.test(text) || /^\W*nothing\b/i.test(plain(text))) { last = null; continue; }
        const claim = text.match(/^\W*CONFLICT\W+(.+)$/);
        if (claim) {
          last = null;
          if (compared.has(claimKey(claim[1]))) continue;
          notes.push({ source: id, text: `NOT COMPARED YET, look at the code before you use it: ${claim[1]}`, refs: refsOf(text) });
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
    const what = item ? `${item.question.replace(/^Noted while reading: |\s*Which side does the code confirm\?$/g, "")} ` : "";
    notes.push({ source: refs[0]?.id, verdict: v.verdict, text: `${id}, compared: ${v.verdict}. ${what}${v.text}`, refs });
  }
  return notes;
}

// ---------------------------------------------------------------------------
// Which note belongs to which page

// By the kind of file a note comes from, or by what it talks about.
export const TOPICS = {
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
const plain = withoutBrackets;

/** Which component page a file {id, path} belongs to. Of two nested components, the inner one. */
export function ownerIn(planned) {
  const components = planned.filter((p) => p.page.startsWith("components/"));
  return (r) => {
    let best = null;
    for (const c of components) for (const p of c.places) if (p.id === r.id && under(r.path, p.path) && (!best || p.path.length > best.length || best.path === ".")) best = { page: c.page, length: p.path.length, path: p.path };
    return best?.page;
  };
}

/** The notes for each page of the order, as Map(page → [note]). */
export function assignNotes({ notes, planned, order, plan }) {
  const files = new Map(Object.entries(plan.sources).flatMap(([id, s]) => s.files.map((f) => [`${id}:${f.path}`, f])));
  const owner = ownerIn(planned);
  const out = new Map(order.map((p) => [p, []]));
  for (const { page, places } of planned) {
    const slug = path.posix.basename(page, ".md");
    // A folder is named after what it holds. A file often isn't: README.md, values.yaml.
    const names = [...new Set([slug, ...places.filter((p) => !/\.\w+$/.test(p.path) || p.path === ".").map((p) => (p.path === "." ? p.id : path.posix.basename(p.path)))])].filter((n) => n.length > 3 && !GENERIC.has(n.toLowerCase()));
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

/**
 * The notes of a page as lines. What an earlier page already says comes last, under
 * that page's name: here a link is often enough. Nothing is left out or shortened.
 */
export function noteLines({ notes, pages, page }) {
  // A component's own page comes first: that is where the details are.
  const others = [...pages].filter(([p]) => p !== page).map(([p, { text }]) => ({ page: p, cites: citationsOf(text) }))
    .sort((a, b) => b.page.includes("/") - a.page.includes("/"));
  const fresh = [];
  const told = new Map();
  for (const n of notes) {
    const own = citationsOf(n.text);
    const on = n.verdict || !own.length ? null : others.find((o) => own.every((r) => o.cites.some((c) => covers(c, r))));
    if (on) told.set(on.page, [...(told.get(on.page) ?? []), n.text]);
    else fresh.push(n.text);
  }
  return [...fresh, ...[...told].flatMap(([p, l]) => [`Already on ${p}. Link to it, and repeat only what a reader needs here:`, ...l])];
}

/** Split lines into parts of at most `max` bytes. */
export function splitParts(lines, max) {
  const parts = [[]];
  let used = 0;
  for (const l of lines) {
    if (used + sizeOf(l) + 1 > max && parts[parts.length - 1].length) { parts.push([]); used = 0; }
    parts[parts.length - 1].push(l);
    used += sizeOf(l) + 1;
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

/** name: "writing" for /bigbang, "updating" for /gravity. */
export const writingProgress = (dirs, name = "writing") => readJson(progressFile(dirs, name), { done: [], open: null });

/** The pages whose handouts were read to the end: the code of the last part came back, also for the last page. */
export function pagesSeen(dirs, name) {
  const { done, open } = writingProgress(dirs, name);
  return open?.code ? done.filter((x) => x !== open.page) : done;
}

/**
 * The next part of a page's notes, or the page that must be written first. The parts of
 * the open page are kept, so that nothing gets lost when other pages change meanwhile.
 * `code`: what stood at the end of the last part.
 * Returns {page, part, of, lines, exists, code}, {unseen: page}, {write: page} or {finished: true}.
 */
export function nextPage({ dirs, name = "writing", order, exists, lines, room, again, code }) {
  const p = writingProgress(dirs, name);
  const show = () => {
    const { page, parts, at } = p.open;
    p.done = p.done.filter((x) => x !== page);
    if (at + 1 >= parts.length) p.done.push(page);
    p.open.code = endCode();
    writeJson(progressFile(dirs, name), p);
    return { page, part: at, of: parts.length, lines: parts[at], exists: exists(page), code: p.open.code };
  };
  if (p.open?.code && !again) {
    if (code?.toLowerCase() !== p.open.code) return { unseen: p.open.page };
    delete p.open.code;
    writeJson(progressFile(dirs, name), p);
  }
  if (p.open && again) {
    p.open.parts.splice(p.open.at, 1, ...splitParts(p.open.parts[p.open.at], room(p.open.page)));
    return show();
  }
  if (p.open && p.open.at + 1 < p.open.parts.length) { p.open.at++; return show(); }
  for (const page of order) {
    if (p.done.includes(page) && exists(page)) continue;
    if (p.done.includes(page)) return { write: page };
    p.open = { page, parts: splitParts(lines(page), room(page)), at: 0 };
    return show();
  }
  return { finished: true };
}

// ---------------------------------------------------------------------------
// The questions a team asks

export const teamFile = (dirs) => path.join(dirs.notes, "team-questions.md");

/** The questions in references/knowledgebase.md, as Map("Q1" → text). */
export const teamQuestions = () => new Map([...pageSpec("open-questions.md").matchAll(/^- \*\*(Q\d+)\*\* (.+)$/gm)].map((m) => [m[1], m[2]]));

/** Each question is answered on a page, listed as open, or doesn't matter here. Returns problems. */
export function checkTeamQuestions({ dirs, pages, items }) {
  const all = teamQuestions();
  const said = new Map();
  if (isFile(teamFile(dirs))) for (const l of splitLines(fs.readFileSync(teamFile(dirs), "utf8"))) {
    const m = l.match(/^\W*(Q\d+)\W+(answered|open|not relevant)\b[\s:,.–—-]*(.*)$/i);
    if (m) said.set(m[1].toUpperCase(), { how: m[2].toLowerCase(), rest: m[3].trim() });
  }
  const missing = [...all.keys()].filter((q) => !said.has(q));
  const problems = missing.length ? [`no line for ${missing.join(", ")}. The questions are under open-questions.md in references/knowledgebase.md`] : [];
  for (const [q, { how, rest }] of said) {
    if (!all.has(q)) continue;
    if (how === "answered") {
      const named = [...rest.matchAll(/[\w./-]+\.md\b/g)].map((m) => m[0].replace(/^\.\//, ""));
      if (!named.length) problems.push(`${q}: name the page that answers it`);
      else for (const n of named) if (!pages.has(n)) problems.push(`${q}: ${n} doesn't exist`);
    } else if (how === "open") {
      const title = normalWords(rest);
      if (title.length < 8 || !items.some((i) => normalWords(i).includes(title))) problems.push(`${q}: write open "<title>", with the title of its item on open-questions.md`);
    } else if (rest.length < 10) problems.push(`${q}: say why it doesn't matter for this project`);
  }
  return problems;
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
