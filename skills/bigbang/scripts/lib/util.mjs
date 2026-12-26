// Small helpers shared by the bigbang scripts. Node 18+, built-in modules only.
import fs from "node:fs";
import path from "node:path";
import { createHash, randomInt } from "node:crypto";

/** A problem the caller can fix. Printed without a stack trace. */
export class UserError extends Error {}

export const toPosix = (p) => p.split(path.sep).join("/");

export const isDir = (p) => {
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
};
export const isFile = (p) => {
  try { return fs.statSync(p).isFile(); } catch { return false; }
};

export const sha256 = (data) => "sha256:" + createHash("sha256").update(data).digest("hex");

/** Hash of a text file with LF line endings, so a Windows checkout gives the same hash. */
export const lfHash = (file) =>
  sha256(Buffer.from(fs.readFileSync(file).toString("latin1").replace(/\r\n/g, "\n"), "latin1"));

export function readJson(file, fallback) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (fallback !== undefined && e.code === "ENOENT") return fallback;
    throw new UserError(`can't read ${toPosix(file)}: ${e.message}`);
  }
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new UserError(`${toPosix(file)} isn't valid JSON: ${e.message}`);
  }
}

/** Size as a tool counts it: some cut by bytes, and "–" or "ü" takes more than one. */
export const sizeOf = (s) => Buffer.byteLength(s);

/**
 * A short code printed at the very end of a handout. Only someone who got the end of it
 * can give it back, so a handout that a tool cut can't pass as read.
 */
export const endCode = () => Array.from({ length: 4 }, () => "abcdefghjkmnpqrstuvwxyz23456789"[randomInt(31)]).join("");

/** Write through a temporary file, so an interrupted run never leaves half a file. */
export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
export const writeJson = (file, value) => writeText(file, JSON.stringify(value, null, 2) + "\n");

export const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// A path can hold brackets itself: [web:app/[...slug]/page.tsx#L3], or [web:app/[[...slug]]/page.tsx].
const PLAIN = "[^\\[\\]\\n]";
/** Source of a regular expression: one character inside a citation, or one bracketed part. */
export const CITED = `(?:${PLAIN}|\\[(?:${PLAIN}|\\[${PLAIN}*\\])*\\])`;
/** Source of a regular expression for a citation of a file. Groups: source id, path with lines. */
export const CITATION = `\\[([a-z0-9][a-z0-9_-]*):(${CITED}+)\\]`;
const BRACKETS = new RegExp(`\\[${CITED}*\\]`, "g");
/** A text without its citations and anything else in brackets. */
export const withoutBrackets = (text) => text.replace(BRACKETS, " ");

export const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A glob as a function on forward-slash paths. Supports *, **, ?, {a,b} and [abc].
 * anyDepth: a pattern without a slash matches in every folder ("*.pem").
 * A pattern that matches a folder also matches everything in it.
 */
export function glob(pattern, { anyDepth = false } = {}) {
  let p = pattern.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  const whole = p.replace(/^\//, "").toLowerCase();
  if (p.startsWith("/")) p = p.slice(1);
  else if (anyDepth && !p.includes("/")) p = `**/${p}`;
  let re = "";
  let braces = 0;
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === "*") {
      if (p[i + 1] === "*") {
        i++;
        if (p[i + 1] === "/") { i++; re += "(?:[^/]+/)*"; } else re += ".*";
      } else re += "[^/]*";
    } else if (c === "?") re += "[^/]";
    else if (c === "{") { braces++; re += "(?:"; }
    else if (c === "}" && braces) { braces--; re += ")"; }
    else if (c === "," && braces) re += "|";
    else if (c === "[" && p.indexOf("]", i) > i) {
      const end = p.indexOf("]", i);
      re += "[" + p.slice(i + 1, end).replace(/^!/, "^").replace(/\\/g, "\\\\") + "]";
      i = end;
    } else re += escapeRe(c);
  }
  re += ")".repeat(braces);
  const compiled = new RegExp(`^(?:${re})(?:/.*)?$`, "i");
  if (!whole.includes("[")) return (file) => compiled.test(file);
  // app/[id] can also be the name of a folder.
  return (file) => compiled.test(file) || file.toLowerCase() === whole || file.toLowerCase().startsWith(`${whole}/`);
}
