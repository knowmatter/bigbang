// Search every file of every source, and open files. Both are recorded, so
// "nobody wrote this down" can be told apart from "we didn't look".
import fs from "node:fs";
import path from "node:path";
import { UserError, escapeRe } from "./util.mjs";
import { classify, listFiles, readSourceFile, splitLines } from "./files.mjs";
import { runDir } from "./packets.mjs";
import { redactLines } from "./redact.mjs";

const MAX_BYTES = 2_000_000;
const ORDER = { docs: 0, ci: 0, deploy: 0, config: 0, build: 0, observability: 0, data: 1, entry: 1, "api-spec": 1, changelog: 1, route: 2, model: 2, code: 2, migration: 3, other: 3, tooling: 3, generated: 4, test: 4, boilerplate: 5 };

const append = (dirs, name, entry) => {
  fs.mkdirSync(runDir(dirs), { recursive: true });
  fs.appendFileSync(path.join(runDir(dirs), name), JSON.stringify(entry) + "\n");
};
const readLog = (dirs, name) => {
  try {
    return fs.readFileSync(path.join(runDir(dirs), name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};
export const readSearches = (dirs) => readLog(dirs, "searches.jsonl");
export const readOpened = (dirs) => readLog(dirs, "opened.jsonl");

export const normalizeQuery = (q) => q.toLowerCase().replace(/\s+/g, " ").trim();

/** Every readable text file of the sources, one at a time. */
export function* eachFile(sources, t0) {
  for (const s of sources) {
    const { root, files } = listFiles(s, t0);
    for (const file of files) {
      let text = null;
      try {
        if (fs.statSync(path.join(root, file)).size <= MAX_BYTES) text = readSourceFile(root, file);
      } catch { /* gone since it was listed */ }
      yield { source: s, root, file, text };
    }
  }
}

/**
 * Find lines with the whole phrase or with all its words, else files that hold
 * all the words. Records the search and returns {hits, files, words}.
 */
export function search({ query, sources, t0, dirs, record = true }) {
  const q = normalizeQuery(query);
  const words = [...new Set(q.split(/[\s,]+/).filter((w) => w.length > 1))];
  if (!words.length) throw new UserError("give at least one word to search for");
  // Match "renew certs" with renewCerts, renew-certs and renew_certs too.
  const phrase = new RegExp(words.map(escapeRe).join("[\\s_./-]*"), "i");
  const counts = Object.fromEntries(words.map((w) => [w, 0]));
  const byFile = [];
  for (const { source, file, text } of eachFile(sources, t0)) {
    const name = file.toLowerCase();
    const lower = text?.toLowerCase() ?? "";
    const present = words.filter((w) => lower.includes(w) || name.includes(w));
    for (const w of present) counts[w]++;
    if (present.length < words.length) continue;
    const kind = classify(file, []);
    const lines = text === null ? [] : splitLines(text);
    const exact = [];
    const all = [];
    const some = [];
    lines.forEach((l, i) => {
      if (phrase.test(l)) exact.push(i);
      else {
        const low = l.toLowerCase();
        const n = words.filter((w) => low.includes(w)).length;
        if (n === words.length) all.push(i); else if (n) some.push([n, i]);
      }
    });
    const inName = phrase.test(file);
    const best = exact.length || inName ? 0 : all.length ? 1 : 2;
    byFile.push({ id: source.id, file, kind, best, inName, lines, at: best === 2 ? some.sort((a, b) => b[0] - a[0] || a[1] - b[1]).map(([, i]) => i) : [...exact, ...all].sort((a, b) => a - b) });
  }
  byFile.sort((a, b) => a.best - b.best || b.inName - a.inName || (ORDER[a.kind] ?? 3) - (ORDER[b.kind] ?? 3) || b.at.length - a.at.length);
  const files = byFile.map((f) => `${f.id}:${f.file}`);
  if (record) append(dirs, "searches.jsonl", { q, files: files.length, top: files.slice(0, 200) });
  return { q, words, counts, files: byFile };
}

/** Print-ready search results. */
export function formatSearch({ q, words, counts, files }, redact, maxLines = 40) {
  const total = files.length;
  if (!total) {
    const each = words.length > 1 ? ` Files with each word: ${words.map((w) => `${w} ${counts[w]}`).join(", ")}.` : "";
    return `Nothing holds "${q}".${each}\nTry other words for the same thing before you call it unknown.`;
  }
  const out = [`"${q}": found in ${total} file${total === 1 ? "" : "s"}${files[0].best === 2 ? ", with the words on different lines" : ""}. Best matches first.`];
  let printed = 0;
  let shown = 0;
  for (const f of files) {
    if (printed >= maxLines) break;
    shown++;
    if (!f.at.length) { out.push(`${f.id}:${f.file}  (the file name)`); printed++; continue; }
    const per = Math.min(shown <= 5 ? 6 : 2, maxLines - printed);
    const lines = f.at.slice(0, per);
    const text = lines.map((i) => f.lines[i]);
    (redact ? redactLines(text) : text).forEach((l, i) => out.push(`${f.id}:${f.file}#L${lines[i] + 1}: ${l.trim().slice(0, 200)}`));
    if (f.at.length > per) out.push(`  … ${f.at.length - per} more lines in this file`);
    printed += lines.length;
  }
  if (shown < total) out.push(`… and ${total - shown} more files. Add a word to narrow it down.`);
  return out.join("\n");
}

/** Read `<id>:<path>[#La[-Lb]]`. Records it and returns numbered, redacted lines. */
export function openFile({ ref, sources, t0, dirs, max }) {
  const m = ref.trim().replace(/^\[([\s\S]*)\]$/, "$1").match(/^([a-z0-9][a-z0-9_-]*):(.+?)(?:#L(\d+)(?:-L?(\d+))?)?$/);
  if (!m) throw new UserError(`"${ref}" isn't a file reference. Write <source id>:<path>, or <source id>:<path>#L10-L80`);
  const source = sources.find((s) => s.id === m[1]);
  if (!source) throw new UserError(`no source "${m[1]}". Sources: ${sources.map((s) => s.id).join(", ")}`);
  const { root, files } = listFiles(source, t0);
  const file = m[2].replace(/^\.\//, "").replace(/\\/g, "/");
  if (!files.includes(file)) {
    const inside = files.filter((f) => f.startsWith(file.replace(/\/$/, "") + "/"));
    if (inside.length) return { text: `${source.id}:${file} is a folder with ${inside.length} files:\n${inside.slice(0, 80).join("\n")}${inside.length > 80 ? `\n… and ${inside.length - 80} more` : ""}` };
    const base = path.posix.basename(file).toLowerCase();
    const near = files.filter((f) => path.posix.basename(f).toLowerCase() === base).slice(0, 5);
    throw new UserError(`${source.id} has no readable file "${file}"${near.length ? `. Did you mean ${near.join(", ")}?` : " (it doesn't exist, or it is excluded)"}`);
  }
  const text = readSourceFile(root, file);
  if (text === null) throw new UserError(`${source.id}:${file} isn't a text file`);
  let lines = splitLines(text);
  if (t0.safety?.redact_secrets !== false) lines = redactLines(lines);
  const from = Math.max(1, Math.min(+(m[3] ?? 1), lines.length));
  const to = Math.min(+(m[4] ?? (m[3] ? +m[3] + 60 : lines.length)), lines.length);
  const out = [];
  let used = 0;
  let last = from - 1;
  for (let i = from; i <= to; i++) {
    const l = `${i}\t${lines[i - 1].slice(0, 1500)}`;
    if (used + l.length > max && out.length) break;
    last = i;
    if (lines[i - 1].trim()) { out.push(l); used += l.length + 1; }
  }
  append(dirs, "opened.jsonl", { file: `${source.id}:${file}`, from, to: last });
  const more = last < to ? `\n(continues: open ${source.id}:${file}#L${last + 1}-L${to})` : "";
  return { text: `--- ${source.id}:${file}#L${from}-L${last} of ${lines.length} ---\n${out.join("\n")}${more}` };
}
