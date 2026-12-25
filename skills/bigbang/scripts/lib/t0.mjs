// T0.yaml: find it, load it, check it, merge its base, and compare it with the
// T0 of the last completed run.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseDocument, stringify } from "../vendor/yaml.mjs";
import { UserError, isDir, isFile, readJson, toPosix } from "./util.mjs";

const SCHEMA = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "t0.schema.json");

// ---------------------------------------------------------------------------
// Finding the T0 and the hub

// The projects of a hub: folders in projects/ that hold a T0.yaml. The base T0 is not one.
export const listProjects = (hub) =>
  fs.readdirSync(path.join(hub, "projects"), { withFileTypes: true })
    .filter((e) => e.isDirectory() && isFile(path.join(hub, "projects", e.name, "T0.yaml")))
    .map((e) => e.name)
    .sort();

/** Walk up from `start` to the folder that holds projects/, not above the git repository's root. */
function findHub(start, name) {
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (isDir(path.join(dir, "projects"))) {
      if (name ? isFile(path.join(dir, "projects", name, "T0.yaml")) : listProjects(dir).length) return dir;
    }
    if (fs.existsSync(path.join(dir, ".git")) || path.dirname(dir) === dir) return null;
  }
}

/** The T0's path from what the user typed: a path, a project name, or nothing. */
export function locateT0(arg, cwd = process.cwd()) {
  if (arg && /\.ya?ml$/i.test(arg)) {
    const file = path.resolve(cwd, arg);
    if (!isFile(file)) throw new UserError(`no such file: ${toPosix(file)}`);
    return file;
  }
  if (arg) {
    const hub = findHub(cwd, arg);
    if (hub) return path.join(hub, "projects", arg, "T0.yaml");
    if (isFile(path.join(path.resolve(cwd, arg), "T0.yaml"))) return path.join(path.resolve(cwd, arg), "T0.yaml");
    throw new UserError(`no projects/${arg}/T0.yaml in ${toPosix(path.resolve(cwd))} or the folders above it, up to the repository's root`);
  }
  if (isFile(path.join(cwd, "T0.yaml"))) return path.resolve(cwd, "T0.yaml");
  const hub = findHub(cwd);
  if (!hub) throw new UserError("no T0.yaml here and no projects/ folder above. Give the path to a T0.yaml");
  const names = listProjects(hub);
  if (names.length === 1) return path.join(hub, "projects", names[0], "T0.yaml");
  // Several projects, but a run is going on in only one: it is about that one.
  const busy = names.filter((n) => ["in-progress", "updating"].includes(readJson(path.join(hub, "projects", n, ".bigbang", "state.json"), null)?.status));
  if (busy.length === 1) return path.join(hub, "projects", busy[0], "T0.yaml");
  throw new UserError(`which project? ${names.join(", ")}`);
}

/** Folders that belong to a project. */
export function layout(t0File, env = process.env) {
  const root = path.dirname(t0File);
  const parent = path.dirname(root);
  const hub = path.basename(parent) === "projects" ? path.dirname(parent) : null;
  const cache = env.BIGBANG_CACHE ? path.resolve(env.BIGBANG_CACHE)
    : hub ? path.join(hub, ".bigbang-cache") : path.join(root, ".bigbang", "cache");
  const state = path.join(root, ".bigbang");
  return { t0File, root, hub, cache, state, notes: path.join(state, "notes"), kb: path.join(root, "knowledgebase") };
}

// ---------------------------------------------------------------------------
// Loading and checking

export function parseYaml(text, name) {
  const doc = parseDocument(text, { version: "1.2", merge: true });
  if (doc.errors.length) throw new UserError(`${name} isn't valid YAML: ${doc.errors[0].message}`);
  return doc.toJS({ maxAliasCount: 100 });
}

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);
const same = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
const sortKeys = (v) =>
  Array.isArray(v) ? v.map(sortKeys)
    : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])]))
      : v;

/**
 * Check a value against the part of JSON Schema that t0.schema.json uses.
 * Returns [{path, message}]. An unknown keyword throws, so a schema change
 * can't silently go unchecked.
 */
export function validate(schema, value, root = schema, at = "") {
  const errors = [];
  const fail = (message, where = at) => errors.push({ path: where || "(top level)", message });
  const sub = (s, v, where) => validate(s, v, root, where);
  const join = (key) => (at ? `${at}.${key}` : String(key));
  if (schema === true) return errors;
  if (schema === false) return [{ path: at, message: "isn't allowed here" }];
  const type = typeOf(value);
  const isObject = type === "object";

  for (const [keyword, rule] of Object.entries(schema)) {
    switch (keyword) {
      case "$schema": case "title": case "description": case "default": case "$defs":
      case "then": case "else":
        break;
      case "$ref":
        errors.push(...sub(rule.slice(2).split("/").reduce((o, k) => o[k], root), value, at));
        break;
      case "type":
        if (type !== rule && !(rule === "number" && type === "integer")) fail(`must be ${rule === "object" ? "a map" : rule === "array" ? "a list" : `a ${rule}`}, found ${type}`);
        break;
      case "const": if (!same(value, rule)) fail(`must be ${JSON.stringify(rule)}`); break;
      case "enum": if (!rule.some((r) => same(r, value))) fail(`must be one of: ${rule.join(", ")}`); break;
      case "minLength": if (type === "string" && [...value].length < rule) fail("is empty"); break;
      case "pattern": if (type === "string" && !new RegExp(rule, "u").test(value)) fail(`"${value}" may hold only lowercase letters, digits, "-" and, in ids, "_"`); break;
      case "minItems": if (type === "array" && value.length < rule) fail("is an empty list"); break;
      case "uniqueItems":
        if (rule && type === "array" && new Set(value.map((v) => JSON.stringify(sortKeys(v)))).size < value.length) fail("holds the same entry twice");
        break;
      case "items": if (type === "array") value.forEach((v, i) => errors.push(...sub(rule, v, `${at}[${i}]`))); break;
      case "contains": if (type === "array" && !value.some((v) => !sub(rule, v, at).length)) fail("misses a required entry"); break;
      case "minProperties": if (isObject && Object.keys(value).length < rule) fail("is empty"); break;
      case "required": if (isObject) for (const k of rule) if (!(k in value)) fail(`'${k}' is required`); break;
      case "propertyNames":
        if (isObject) for (const k of Object.keys(value)) errors.push(...sub(rule, k, join(k)));
        break;
      case "properties":
        if (isObject) for (const [k, s] of Object.entries(rule)) if (k in value) errors.push(...sub(s, value[k], join(k)));
        break;
      case "additionalProperties":
        if (isObject) for (const k of Object.keys(value)) {
          if (schema.properties && k in schema.properties) continue;
          if (rule === false) fail("unknown key", join(k));
          else errors.push(...sub(rule, value[k], join(k)));
        }
        break;
      case "allOf": for (const s of rule) errors.push(...sub(s, value, at)); break;
      case "anyOf": case "oneOf": {
        const results = rule.map((s) => sub(s, value, at));
        const passed = results.filter((r) => !r.length).length;
        if (keyword === "oneOf" ? passed === 1 : passed > 0) break;
        if (passed > 1) { fail("matches more than one form"); break; }
        // Report the form that got furthest: the one whose type fits.
        const fits = results.filter((r) => !r.some((e) => e.path === (at || "(top level)") && /^must be a /.test(e.message)));
        errors.push(...(fits.sort((a, b) => a.length - b.length)[0] ?? [{ path: at, message: `has the wrong form (${type})` }]));
        break;
      }
      case "if": {
        const branch = sub(rule, value, at).length ? schema.else : schema.then;
        if (branch !== undefined) errors.push(...sub(branch, value, at));
        break;
      }
      default: throw new Error(`t0.schema.json uses "${keyword}", which the validator doesn't know`);
    }
  }
  const seen = new Set();
  return errors.filter((e) => !seen.has(e.path + e.message) && seen.add(e.path + e.message));
}

export const loadSchema = () => JSON.parse(fs.readFileSync(SCHEMA, "utf8"));

const SECTIONS = ["project", "shared", "docs"];
const MERGED = ["environments", "glossary", "live", "safety", "knowledgebase"];

/** The base merged under the project's T0: maps by key with the T0 winning, conventions joined. */
export function merge(base, t0) {
  const out = { ...t0 };
  for (const k of MERGED) if (base[k]) out[k] = { ...base[k], ...t0[k] };
  if (base.conventions) out.conventions = [...base.conventions, ...(t0.conventions ?? [])];
  if (base.sources) {
    out.sources = { ...t0.sources };
    for (const s of SECTIONS) if (base.sources[s]) out.sources[s] = { ...base.sources[s], ...t0.sources?.[s] };
  }
  return out;
}

export const slugify = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** Every source in the T0 as {id, section, from, ...options}. Collections are not expanded. */
export const listSources = (t0) =>
  SECTIONS.flatMap((section) =>
    Object.entries(t0.sources?.[section] ?? {}).map(([id, v]) => ({
      id, section, ...(typeof v === "string" ? { from: v } : v),
    })));

const GIT_HOSTS = /^https?:\/\/(?:[^/@]*@)?(github\.com|gitlab\.com|bitbucket\.org)(\/|$)/i;

/** What form a `from` has: the rules in references/sources.md, "Resolving `from`", in order. */
export function kindOf(source, ids) {
  const from = source.from;
  if (from.startsWith("$ ")) return "command";
  if (from.startsWith("mcp://")) return source.repos ? "collection" : "mcp";
  if (source.repos || source.per_repo || source.prefix) return "collection";
  if (/^(git@|ssh:\/\/)/.test(from) || /\.git$/.test(from)) return "git";
  if (GIT_HOSTS.test(from)) {
    const parts = new URL(from).pathname.split("/").filter(Boolean);
    return parts.length >= 2 ? "git" : "collection";
  }
  if (/^https?:\/\//.test(from)) {
    if (/\/projects\/[^/]+\/?$/.test(from)) return "collection";
    return /\/(scm|git|repos)\//.test(from) ? "git" : "url";
  }
  if (/^(npm|maven|pypi|nuget|helm|oci|go|cargo|gem):/.test(from)) return "package";
  const inner = from.match(/^([a-z0-9][a-z0-9_-]*):/);
  if (inner && ids.has(inner[1])) return "inner";
  return "local";
}

/** The checks a schema can't do. Returns {errors, envNames}. */
function crossCheck(t0, root, env) {
  const errors = [];
  const add = (p, message) => errors.push({ path: p, message });
  const sources = listSources(t0);
  const ids = new Map();
  for (const s of sources) {
    const where = `sources.${s.section}.${s.id}`;
    if (ids.has(s.id)) add(where, `the id "${s.id}" is already used in sources.${ids.get(s.id)}`);
    else ids.set(s.id, s.section);
  }
  if (t0.environments) {
    const known = new Set(Object.keys(t0.environments));
    const envs = (value, where) => {
      for (const e of [].concat(value ?? [])) if (!known.has(e)) add(where, `"${e}" isn't in environments (${[...known].join(", ")})`);
    };
    for (const s of sources) {
      envs(s.env, `sources.${s.section}.${s.id}.env`);
      for (const [repo, o] of Object.entries(s.per_repo ?? {})) envs(o.env, `sources.${s.section}.${s.id}.per_repo.${repo}.env`);
    }
    for (const [id, l] of Object.entries(t0.live ?? {})) {
      if (typeof l === "string") continue;
      envs(l.env, `live.${id}.env`);
      envs(Object.keys(l.urls ?? {}).filter((k) => k !== "all"), `live.${id}.urls`);
    }
  }
  for (const s of sources) {
    const where = `sources.${s.section}.${s.id}`;
    const from = s.from.replace(/\$\{env:(\w+)\}/g, (_, n) => env[n] ?? "");
    const kind = kindOf({ ...s, from }, ids);
    const ref = from.match(/^([a-z][a-z0-9_-]+):(?!\/\/|\\)/);
    if (kind === "local" || (kind === "collection" && !/^\w+:\/\//.test(from) && !from.startsWith("git@"))) {
      if (ref && !fs.existsSync(path.resolve(root, from))) add(where, `"${ref[1]}" isn't the id of a source in this T0`);
      else if (!fs.existsSync(path.resolve(root, from))) add(where, `no such file or folder: ${toPosix(path.resolve(root, from))}`);
    }
  }
  const envNames = [...new Set([...JSON.stringify(t0).matchAll(/\$\{env:(\w+)\}/g)].map((m) => m[1]))];
  for (const n of envNames) if (!env[n]) add("${env:" + n + "}", "this environment variable isn't set");
  return errors;
}

/** Load a T0 and its base. Returns {t0 (resolved, with defaults apart), extends, slug, errors}. */
export function loadT0(t0File, env = process.env) {
  const schema = loadSchema();
  const text = fs.readFileSync(t0File, "utf8");
  const own = parseYaml(text, path.basename(t0File));
  const prefix = (list, name) => list.map((e) => ({ ...e, path: `${name}: ${e.path}` }));
  let errors = validate(schema, own);
  if (own?.base === true) throw new UserError(`${toPosix(t0File)} is a base for other T0s (base: true), not a project`);
  if (errors.length) return { errors, text };
  let t0 = own;
  let base = null;
  if (own.extends) {
    base = path.resolve(path.dirname(t0File), own.extends);
    if (!isFile(base)) return { errors: [{ path: "extends", message: `no such file: ${toPosix(base)}` }], text };
    const b = parseYaml(fs.readFileSync(base, "utf8"), own.extends);
    errors = prefix(validate(schema, b), own.extends);
    if (!errors.length && b.base !== true) errors.push({ path: own.extends, message: "'base: true' is required in a base T0" });
    if (errors.length) return { errors, text };
    t0 = merge(b, own);
  }
  const project = typeof t0.project === "string" ? { name: t0.project } : t0.project;
  const slug = project.slug ?? slugify(project.name);
  errors = crossCheck(t0, path.dirname(t0File), env);
  if (!slug) errors.push({ path: "project.slug", message: "the name has no letters or digits; set a slug" });
  return { t0, text, slug, project, extends: own.extends ?? null, errors };
}

export const settings = (t0, slug) => ({
  knowledgebase: { depth: "standard", diagrams: "mermaid", html: false, ...t0.knowledgebase },
  assistant: { name: slug, install: true, ...t0.assistant },
  gravity: { triggers: ["manual"], ...t0.gravity },
  safety: { redact_secrets: true, commands: "ask", live: "allow", exclude: [], ...t0.safety },
});

/** What goes into .bigbang/T0.last.yaml: the T0's own bytes, or the merged T0 when it has a base. */
export const lastText = (loaded) =>
  loaded.extends
    ? `# Written by bigbang: the T0 with its base (${loaded.extends}) merged in, as of the last completed run.\n` + stringify(loaded.t0, { lineWidth: 0 })
    : loaded.text;

// ---------------------------------------------------------------------------
// What changed since the last completed run

/** Key-by-key differences between two values, as [{key, old, new}]. */
export function diff(before, after, key = "") {
  if (same(before, after)) return [];
  const maps = [before, after].every((v) => v && typeof v === "object" && !Array.isArray(v));
  if (!maps) return [{ key, old: before, new: after }];
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .flatMap((k) => diff(before[k], after[k], key ? `${key}.${k}` : k));
}

/**
 * Compare the T0 with .bigbang/T0.last.yaml.
 * Returns {status: "first" | "unknown" | "unchanged" | "changed", changes, formatting}.
 */
export function compareWithLast(loaded, stateDir) {
  const last = path.join(stateDir, "T0.last.yaml");
  const statePath = path.join(stateDir, "state.json");
  if (!fs.existsSync(last)) return { status: fs.existsSync(statePath) ? "unknown" : "first", changes: [] };
  const lastFile = fs.readFileSync(last, "utf8");
  const before = parseYaml(lastFile, "T0.last.yaml");
  const after = { ...loaded.t0 };
  // A shorthand and its long form mean the same thing.
  for (const t of [before, after]) if (typeof t.project === "string") t.project = { name: t.project };
  const changes = diff(before, after);
  const lf = (s) => s.replace(/\r\n/g, "\n");
  return {
    status: changes.length ? "changed" : "unchanged",
    changes,
    formatting: !changes.length && !loaded.extends && lf(lastFile) !== lf(loaded.text),
  };
}
