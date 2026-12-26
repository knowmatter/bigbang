// Claims to compare: places where the documentation may disagree with the code,
// the config or itself. Code lines them up, the AI judges each one.
import fs from "node:fs";
import path from "node:path";
import { isFile, readJson, writeJson } from "./util.mjs";
import { classify, listFiles, splitLines } from "./files.mjs";
import { eachFile } from "./search.mjs";
import { NO_CLAIM, renderFile, runDir } from "./packets.mjs";
import { redactLines } from "./redact.mjs";

const MAX_FOUND = 40;    // items found by code; what the AI notes has no limit
export const BATCH = 15;

const claimsFile = (dirs) => path.join(runDir(dirs), "claims.json");
export const verdictFile = (dirs) => path.join(dirs.notes, "compare.md");

const isDoc = (kind) => kind === "docs" || kind === "changelog";
const place = (f, i) => ({ at: `${f.id}:${f.file}#L${i + 1}`, text: f.lines[i].trim().replace(/\s+/g, " ").slice(0, 160) });
const ignorable = (f) => f.kind === "test" || f.kind === "generated" || f.kind === "boilerplate" || f.kind === "changelog";

// ---------------------------------------------------------------------------
// The same port, once encrypted and once not

function ports(files) {
  const found = new Map();
  for (const f of files) {
    if (ignorable(f) || !(isDoc(f.kind) || /\.(ya?ml|json|toml|env[^/]*|properties|conf)$/i.test(f.file))) continue;
    f.lines.forEach((l, i) => {
      for (const m of l.matchAll(/\b(wss?|https?|grpcs?|amqps?|mqtts?|rediss?):\/\/[^\s/:"'`)\]|]+:(\d{2,5})\b/gi)) {
        const scheme = m[1].toLowerCase();
        const e = found.get(m[2]) ?? { secure: new Map(), plain: new Map(), doc: false };
        const side = /^(wss|https|grpcs|amqps|mqtts|rediss)$/.test(scheme) ? e.secure : e.plain;
        // http and ws are the same connection; http and amqp are not.
        const family = scheme.replace(/^(wss?|https?)$/, "web").replace(/s$/, "");
        if (!side.has(family)) side.set(family, []);
        side.get(family).push(place(f, i));
        e.doc ||= isDoc(f.kind);
        found.set(m[2], e);
      }
    });
  }
  const items = [];
  for (const [port, e] of found) {
    if (!e.doc) continue;
    for (const [family, secure] of e.secure) {
      const plain = e.plain.get(family);
      if (!plain) continue;
      items.push({ type: "port", question: `Port ${port} appears with an encrypted and with an unencrypted address. Which is right? Check the code or config that opens it.`, places: [...uniq(secure).slice(0, 3), ...uniq(plain).slice(0, 3)] });
    }
  }
  return items;
}

const uniq = (places) => [...new Map(places.map((p) => [p.at, p])).values()];

// ---------------------------------------------------------------------------
// Names in the documentation that nothing else contains

const NAME = /`([A-Za-z_][A-Za-z0-9_]*)`|\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;
const looksLikeName = (n) => /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(n) || /^[a-z]+([A-Z][a-z0-9]*)+$/.test(n) || /^[a-z]+(_[a-z0-9]+)+$/.test(n);

/** Shell variables a guide sets and then uses itself: `REGION=eu`, `--region $REGION`. */
function ownVariables(lines) {
  const set = new Set();
  const used = new Set();
  for (const l of lines) {
    for (const m of l.matchAll(/(?:^|[\s;`])(?:export\s+|\$(?:env:)?)?([A-Za-z_]\w*)\s?=(?!=)/g)) set.add(m[1]);
    for (const m of l.matchAll(/\$(?:env:)?\{?([A-Za-z_]\w*)|%([A-Za-z_]\w*)%/g)) used.add(m[1] ?? m[2]);
  }
  return new Set([...set].filter((n) => used.has(n)));
}

/** A value in example output (`state: REVISION_READY`), not a setting. `- name: X` does name one. */
const isValue = (line, n) => new RegExp(`^[\\s-]*(?!name\\b)["']?[\\w.-]+["']?\\s*:\\s*["']?${n}["']?,?\\s*$`).test(line);

function names(files, index) {
  const inDocs = new Map();
  for (const f of files) {
    if (f.kind !== "docs") continue;
    const own = ownVariables(f.lines);
    f.lines.forEach((l, i) => {
      for (const m of l.matchAll(NAME)) {
        const n = m[1] ?? m[2];
        if (n.length < 6 || !looksLikeName(n) || index.stems.has(n.toLowerCase()) || own.has(n) || isValue(l, n)) continue;
        if (!inDocs.has(n)) inDocs.set(n, []);
        inDocs.get(n).push(place(f, i));
      }
    });
  }
  if (!inDocs.size) return [];
  const lower = new Map([...inDocs.keys()].map((n) => [n.toLowerCase(), n]));
  const literal = new Set();
  const similar = new Map();
  for (const f of files) {
    if (isDoc(f.kind)) continue;
    for (const l of f.lines) {
      for (const m of l.matchAll(/[A-Za-z_][A-Za-z0-9_]{5,}/g)) {
        const w = m[0];
        if (inDocs.has(w)) literal.add(w);
        else if (lower.has(w.toLowerCase())) similar.set(lower.get(w.toLowerCase()), w);
      }
    }
  }
  // Two spellings of one name in the docs themselves.
  for (const n of inDocs.keys()) {
    const other = [...inDocs.keys()].find((o) => o !== n && /^[a-z]/.test(n) && o.toLowerCase() === n.toLowerCase());
    if (other && !literal.has(n) && !similar.has(n)) similar.set(n, other);
  }
  // DATABASE_HOST in the docs and database_host in the code is how settings are usually mapped.
  const mapped = (n) => similar.has(n) && similar.get(n) !== similar.get(n).toUpperCase() && n === n.toUpperCase();
  const absent = [...inDocs.keys()].filter((n) => !literal.has(n) && !mapped(n));
  // Many settings with one prefix are usually built from it: CITRUS_DATABASE_HOST.
  const families = new Map();
  for (const n of absent) if (/^[A-Z]/.test(n)) { const k = n.split("_")[0]; families.set(k, [...(families.get(k) ?? []), n]); }
  const items = [];
  const grouped = new Set();
  for (const [prefix, list] of families) {
    if (list.length < 5) continue;
    list.forEach((n) => grouped.add(n));
    items.push({ type: "name", weight: 1, question: `${list.length} settings starting with ${prefix}_ are in the docs, but not written out in the code or config. Are they built from a prefix there? Check one or two.`, places: list.slice(0, 3).flatMap((n) => inDocs.get(n).slice(0, 1)) });
  }
  for (const n of absent) {
    if (grouped.has(n)) continue;
    const near = similar.get(n);
    items.push({ type: "name", weight: near ? 3 : 2, question: near ? `The docs say \`${n}\`; elsewhere it is \`${near}\`. Which is right, and does it still exist?` : `The docs name \`${n}\`, but no code or config contains it. Was it renamed or removed?`, places: inDocs.get(n).slice(0, 3) });
  }
  return items.sort((a, b) => b.weight - a.weight).slice(0, 15);
}

// ---------------------------------------------------------------------------
// Paths and folder trees in the documentation that don't exist

function pathIndex(entries) {
  const known = new Set();   // <id>:<path> of every file and folder
  const ends = new Set();    // every ending of every path, to resolve paths relative to any folder
  const stems = new Set();   // file names without their ending
  for (const f of entries) {
    const parts = f.file.split("/");
    stems.add(parts[parts.length - 1].replace(/\..*$/, "").toLowerCase());
    for (let i = 1; i <= parts.length; i++) known.add(`${f.id}:${parts.slice(0, i).join("/")}`);
    for (let i = 0; i < parts.length; i++) for (let j = i + 1; j <= Math.min(parts.length, i + 6); j++) ends.add(parts.slice(i, j).join("/").toLowerCase());
  }
  return { known, ends, stems };
}

function paths(files, index) {
  const levels = [...index.known].map((k) => k.slice(k.indexOf(":") + 1).split("/"));
  const tops = new Set(levels.filter((p) => p.length === 1).map((p) => p[0]));
  const second = new Set(levels.filter((p) => p.length === 2).map((p) => p[1]));
  const found = new Map();
  for (const f of files) {
    if (f.kind !== "docs") continue;
    f.lines.forEach((l, i) => {
      for (const m of l.matchAll(/`((?:\.{0,2}\/)*[\w.@-]+(?:\/[\w.@-]+)+)\/?`/g)) {
        const p = m[1].replace(/^(?:\.{0,2}\/)+/, "");
        const first = p.split("/")[0];
        // Only things that look like a path in this project, not API routes, images or packages.
        if (first.startsWith("@") || !(tops.has(first) || (second.has(first) && /\.\w+$/.test(p))) || index.ends.has(p.toLowerCase())) continue;
        if (/node_modules|dist\/|build\/|coverage|\.env|your[-_]|my[-_]|example|\bv?X\.Y/i.test(p)) continue;
        if (!found.has(p)) found.set(p, []);
        found.get(p).push(place(f, i));
      }
    });
  }
  const byFolder = new Map();
  for (const [p, places] of found) {
    const k = p.split("/").slice(0, 2).join("/");
    byFolder.set(k, [...(byFolder.get(k) ?? []), [p, places]]);
  }
  return [...byFolder].slice(0, 8).map(([, list]) => ({
    type: "path",
    question: `The docs point to ${list.slice(0, 3).map(([p]) => `\`${p}\``).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}, which ${list.length > 1 ? "don't" : "doesn't"} exist. Where is it now?`,
    places: list.slice(0, 3).flatMap(([, pl]) => pl.slice(0, 1)),
  }));
}

/** Links in the project's own documents to files that aren't there. */
function links(files, index) {
  const items = [];
  for (const f of files) {
    if (!isDoc(f.kind)) continue;
    const dead = new Map();
    let fence = false;
    f.lines.forEach((raw, i) => {
      if (/^\s*(```|~~~)/.test(raw)) fence = !fence;
      if (fence) return;
      const l = raw.replace(/`[^`]*`/g, (c) => " ".repeat(c.length)).replace(/!\[[^\]]*\]\([^)]*\)/g, "image");
      for (const m of l.matchAll(/\]\(\s*<?([^)\s>]+)|^\s*\[[^\]]+\]:\s+<?([^\s>]+)/g)) {
        const shown = m[1] ?? m[2];
        let to = shown.replace(/[#?].*$/, "");
        if (!to || /^[a-z][\w+.-]*:|^\/\/|[{}$<*]/i.test(to)) continue;
        try { to = decodeURIComponent(to); } catch { /* keep it as it is */ }
        const page = f.file.replace(/\.\w+$/, "");
        const exists = (from) => {
          const p = path.posix.normalize(path.posix.join(from, to)).replace(/\/+$/, "");
          // Outside the source nothing can be said about it.
          return p.startsWith("..") || p === "." || p === "" || [p, `${p}.md`, `${p}.mdx`, p.replace(/\.html?$/, ".md")].some((x) => index.known.has(`${f.id}:${x}`));
        };
        // A site may serve docs/a.md as docs/a/, and "/x" may start at a folder of the site.
        const top = to.replace(/^\/+/, "").split("/")[0];
        if (to.startsWith("/") ? exists(".") || !index.known.has(`${f.id}:${top}`) : exists(path.posix.dirname(f.file)) || exists(page)) continue;
        if (!dead.has(shown)) dead.set(shown, place(f, i));
      }
    });
    if (!dead.size) continue;
    const list = [...dead];
    items.push({
      type: "link",
      question: `${f.file} links to ${list.slice(0, 4).map(([t]) => `\`${t}\``).join(", ")}${list.length > 4 ? ` and ${list.length - 4} more` : ""}, which ${list.length > 1 ? "don't" : "doesn't"} exist. What the text says about ${list.length > 1 ? "them" : "it"} may be gone too. What is there today instead?`,
      places: list.slice(0, 4).map(([, p]) => p),
    });
  }
  return items.slice(0, 12);
}

const base = (f) => (path.posix.dirname(f.file) === "." ? "" : path.posix.dirname(f.file));

/** Folder trees drawn with ├── and └──. */
function trees(files, index) {
  const items = [];
  for (const f of files) {
    if (f.kind !== "docs") continue;
    let start = -1;
    let stack = [];
    let gone = [];
    const close = () => {
      if (gone.length) {
        const parent = gone[0].parent;
        const folder = `${f.id}:${[index.known.has(`${f.id}:${parent}`) || !parent ? "" : base(f), parent].filter(Boolean).join("/")}`.replace(/:$/, ":");
        const inside = folder.endsWith(":") ? folder : folder + "/";
        const siblings = [...index.known].filter((k) => k.startsWith(inside)).map((k) => k.slice(inside.length)).filter((k) => k && !k.includes("/"));
        items.push({ type: "path", question: `The folder tree in ${f.file} shows ${gone.slice(0, 4).map((g) => `\`${g.path}\``).join(", ")}, not found. ${parent || "That folder"} holds: ${siblings.slice(0, 12).join(", ") || "nothing"}.`, places: gone.slice(0, 4).map((g) => place(f, g.line)) });
      }
      start = -1; stack = []; gone = [];
    };
    f.lines.forEach((l, i) => {
      const m = l.match(/^([\s│|]*)[├└]─{1,3} ([\w.@-][^\s#←(]*)/);
      if (!m) { if (start >= 0 && !/^[\s│|]*$/.test(l)) close(); return; }
      if (start < 0) start = i;
      const column = m[1].replace(/\t/g, "    ").length;
      const name = m[2].replace(/\/+$/, "");
      stack = [...stack.filter((s) => s.column < column), { column, name }];
      if (/[*…<>{}/]|^\.+$/.test(name)) return;
      const has = (p) => index.known.has(`${f.id}:${p}`) || (base(f) && index.known.has(`${f.id}:${base(f)}/${p}`));
      const p = stack.map((s) => s.name).join("/");
      const parent = stack.slice(0, -1).map((s) => s.name).join("/");
      if (!has(p) && (!parent || has(parent)) && !/^(node_modules|dist|build|coverage|\.env.*)$/.test(name)) gone.push({ path: p, parent, line: i });
    });
    close();
  }
  return items.slice(0, 6);
}

// ---------------------------------------------------------------------------
// The project's own version

function versions(files, sources) {
  const own = new Map();
  const project = new Set(sources.filter((s) => s.section === "project").map((s) => s.id));
  for (const f of files) {
    if (!project.has(f.id) || !["build", "deploy", "changelog"].includes(f.kind)) continue;
    const take = (v, i) => { if (v && !/^0\.0\.0/.test(v)) own.set(`${f.id}:${f.file}#L${i + 1}`, v); };
    if (/(^|\/)(package\.json|composer\.json)$/.test(f.file)) {
      let v;
      try { v = JSON.parse(f.lines.join("\n")).version; } catch { /* not valid JSON: no version */ }
      if (typeof v === "string") take(v, Math.max(0, f.lines.findIndex((l) => l.includes('"version"') && l.includes(v))));
    }
    else if (/(^|\/)(Chart\.yaml|pyproject\.toml|Cargo\.toml)$/.test(f.file)) { const i = f.lines.findIndex((l) => /^(appVersion|version)\s*[:=]/.test(l)); if (i >= 0) take(f.lines[i].match(/[:=]\s*["']?v?([\w.+-]+)/)?.[1], i); }
    else if (f.kind === "changelog") { const i = f.lines.findIndex((l) => /^#+\s.*\d+\.\d+/.test(l)); if (i >= 0) take(f.lines[i].match(/(\d+\.\d+(?:\.\d+)?)/)?.[1], i); }
  }
  if (!own.size) return [];
  const values = new Set([...own.values()].map((v) => v.replace(/^v/, "")));
  const lines = [];
  for (const f of files) {
    if (f.kind !== "docs") continue;
    f.lines.forEach((l, i) => {
      if (!/\b(current(ly)?|latest|newest|released?|stable|now (at|on)|as of)\b/i.test(l)) return;
      const said = [...l.matchAll(/\bv?(\d+\.\d+(?:\.\d+)?)\b/g)].map((m) => m[1]);
      if (said.length && !said.some((v) => values.has(v) || [...values].some((o) => o.startsWith(v + ".")))) lines.push(place(f, i));
    });
  }
  if (!lines.length) return [];
  const ownText = [...own].slice(0, 8).map(([at, v]) => `${v} [${at}]`).join(", ");
  return [{ type: "version", question: `These lines name a current or released version that isn't one of the project's own: ${ownText}. Is any of them out of date? Ignore versions of other products.`, places: lines.slice(0, 8) }];
}

// ---------------------------------------------------------------------------
// What the AI noted while reading

/** The words of a noted claim, without its places: they may be corrected later. */
export const claimKey = (text) => text.replace(/\[[^\]]*(\]|$)/g, " ").replace(/\s+/g, " ").trim().slice(0, 300);

/** The lines a note cites, so that a claim is judged by what is really there. Never from an excluded file. */
function citedText(sources, t0, redact) {
  const read = new Map();
  const lists = new Map();
  return (at) => {
    const m = at.match(/^([^:]+):(.+)#L(\d+)(?:-L?(\d+))?$/);
    const s = m && sources.find((x) => x.id === m[1]);
    if (!s) return "";
    const key = `${m[1]}:${m[2]}`;
    if (!read.has(key)) {
      if (!lists.has(s.id)) lists.set(s.id, listFiles(s, t0));
      const { root, files } = lists.get(s.id);
      read.set(key, files.includes(m[2]) ? renderFile(root, m[2], { redact }) : []);
    }
    return read.get(key).slice(+m[3] - 1, Math.min(+(m[4] ?? m[3]), +m[3] + 5)).map((l) => l.trim()).filter(Boolean).join(" / ").replace(/\s+/g, " ").slice(0, 260);
  };
}

function noted(dirs, sources) {
  const items = [];
  const number = (n) => parseInt(n, 10);
  for (const s of sources) {
    const dir = path.join(dirs.notes, s.id);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir).filter((n) => /^\d+\.md$/.test(n)).sort((a, b) => number(a) - number(b))) {
      for (const l of splitLines(fs.readFileSync(path.join(dir, f), "utf8"))) {
        const m = l.match(/^\W*(CHECK|CONFLICT)(?!\w)[^\w"“]*(.+)$/);
        if (!m || NO_CLAIM.test(m[2])) continue;
        const refs = [...m[2].matchAll(/([a-z0-9][a-z0-9_-]*:[^\]\s,]+#L\d+(?:-L?\d+)?)/g)].map((r) => r[1]);
        const text = claimKey(m[2]);
        items.push({ type: m[1].toLowerCase(), source: s.id, key: text, question: m[1] === "CHECK" ? `The document says: ${text} Is that exactly what the code or config does?` : `Noted while reading: ${text} Which side does the code confirm?`, places: refs.map((at) => ({ at, text: "" })) });
      }
    }
  }
  // Conflicts first, then claims from all sources in turn.
  const turn = {};
  return items.map((it) => ({ ...it, order: it.type === "conflict" ? -1 : (turn[it.source] = (turn[it.source] ?? 0) + 1) }))
    .sort((a, b) => a.order - b.order);
}

/**
 * Collect the claims; they keep their ids for the rest of the run. What code finds is
 * collected once. What the AI notes is all compared, also when it is noted later.
 */
export function collectClaims({ sources, t0, dirs }) {
  const saved = readJson(claimsFile(dirs), null);
  const known = new Set((saved?.items ?? []).map((i) => i.key));
  const fresh = noted(dirs, sources).filter((i) => !known.has(i.key) && known.add(i.key));
  if (saved && !fresh.length) return saved;
  let found = [];
  if (!saved) {
    const files = [];
    for (const { source, file, text } of eachFile(sources, t0)) {
      const kind = classify(file, []);
      files.push({ id: source.id, file, kind, lines: text === null || text.length > 500_000 ? [] : splitLines(text) });
    }
    // Paths are checked against every file, also those that are never read.
    const index = pathIndex(sources.flatMap((s) => listFiles(s, t0).all.map((file) => ({ id: s.id, file }))));
    found = [...ports(files), ...links(files, index), ...trees(files, index), ...versions(files, sources), ...names(files, index), ...paths(files, index)];
  }
  const redact = t0.safety?.redact_secrets !== false;
  const textAt = citedText(sources, t0, redact);
  for (const i of fresh) for (const p of i.places) p.text = textAt(p.at);
  const before = saved?.items ?? [];
  const items = [...found.slice(0, MAX_FOUND), ...fresh].map(({ type, key, question, places }, i) => ({
    id: `C${before.length + i + 1}`, type, key, question,
    places: places.map((p) => ({ at: p.at, text: redact ? redactLines([p.text])[0] : p.text })),
  }));
  const claims = { items: [...before, ...items], dropped: saved?.dropped ?? Math.max(0, found.length - MAX_FOUND) };
  writeJson(claimsFile(dirs), claims);
  return claims;
}

export const loadClaims = (dirs) => readJson(claimsFile(dirs), null);

/**
 * The AI's verdicts: lines such as "C3: contradiction [a:x#L1] [b:y#L2] reason".
 * X1, X2, … are contradictions the AI found on its own, judged the same way.
 * Returns {verdicts: Map(id → {verdict, text, refs}), open: [{item, problem}]}.
 */
export function readVerdicts(dirs, claims) {
  const text = isFile(verdictFile(dirs)) ? fs.readFileSync(verdictFile(dirs), "utf8") : "";
  const verdicts = new Map();
  for (const l of splitLines(text)) {
    const m = l.match(/^\W*([CX]\d+)\W+(contradiction|fine|unsure)\b[\s:.,–—-]*(.*)$/i);
    if (m) verdicts.set(m[1].toUpperCase(), { verdict: m[2].toLowerCase(), text: m[3], refs: [...m[3].matchAll(/\[([a-z0-9][a-z0-9_-]*:[^\]]+)\]/g)].map((r) => r[1]) });
  }
  const open = [];
  for (const item of claims.items) {
    const v = verdicts.get(item.id);
    if (!v) { open.push({ item, problem: null }); continue; }
    const fileOf = (r) => r.replace(/#.*$/, "");
    const own = new Set(item.places.map((p) => fileOf(p.at)));
    if (v.verdict !== "unsure" && !v.refs.length) open.push({ item, problem: "needs the place that settles it, as [<source>:<path>#L<line>]" });
    else if (item.type === "check" && v.verdict === "fine" && v.refs.every((r) => own.has(fileOf(r)))) open.push({ item, problem: "cites only the document that makes the claim. Search the code or config and cite what confirms it" });
    else if (item.type === "link" && v.verdict === "fine" && v.refs.every((r) => own.has(fileOf(r)))) open.push({ item, problem: "cites only the document with the dead link. Cite what is there instead; if nothing is, it is a contradiction" });
    else if (v.verdict === "unsure" && v.text.trim().length < 10) open.push({ item, problem: "say why it can't be settled" });
  }
  return { verdicts, open };
}

