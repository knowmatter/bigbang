// Which files a source has, which of them may be read, and which must be.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { glob, isFile, readJson, sha256, toPosix } from "./util.mjs";
import { kindOf, listSources } from "./t0.mjs";

// Never read, in any source. The same list is explained in references/safety.md.
const SECRETS = [
  "**/.env", "**/.env.*",
  "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/*.jks", "**/*.keystore", "**/id_rsa*", "**/id_ed25519*",
  "**/secrets/**", "**/.secrets/**", "**/*secret*.y*ml", "**/.npmrc", "**/.pypirc", "**/.netrc",
].map((p) => glob(p));
const EXCLUDED = [
  "**/.git/**", "**/node_modules/**", "**/vendor/**", "**/.venv/**", "**/venv/**", "**/__pycache__/**",
  "**/dist/**", "**/build/**", "**/target/**", "**/out/**", "**/.next/**", "**/coverage/**",
  "**/*.min.js", "**/*.min.css", "**/*.map", "**/*.lock", "**/package-lock.json", "**/yarn.lock", "**/pnpm-lock.yaml", "**/go.sum",
  "**/*.{png,jpg,jpeg,gif,webp,svg,ico,bmp,pdf,docx,xlsx,pptx,zip,gz,tgz,tar,7z,rar,jar,war,class,so,dll,exe,bin,wasm,woff,woff2,ttf,eot,otf,mp3,mp4,mov,webm,db,sqlite,crt,cer,der}",
].map((p) => glob(p));
const EXCLUDE_EXCEPT = /(^|\/)\.env\.(example|sample|template)$/i;
// credentials.json holds credentials, but credentials.ts is a program that handles them.
// Shell and SQL stay out: such files often are the credentials.
const CREDENTIALS = glob("**/credentials*");
const PROGRAM = /\.(tsx?|jsx?|[cm][jt]s|vue|svelte|py|go|java|kts?|cs|fs|vb|rb|rs|php|scala|groovy|clj|exs?|swift|c|cc|cpp|h|hpp)$/i;

/** Never read, because it can hold a secret. */
export const holdsSecrets = (file) => !EXCLUDE_EXCEPT.test(file) && (SECRETS.some((x) => x(file)) || (CREDENTIALS(file) && !PROGRAM.test(file)));
/** Never read at all. */
export const isExcluded = (file) => holdsSecrets(file) || (!EXCLUDE_EXCEPT.test(file) && EXCLUDED.some((x) => x(file)));
/** A folder that isn't worth walking into. One named credentials can hold programs. */
const closedFolder = (dir) => [...SECRETS, ...EXCLUDED].some((x) => x(`${dir}/x`));

/** Git on this machine only: nothing here fetches. */
export const git = (dir, ...args) =>
  execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "core.quotepath=off", "-C", dir, ...args], {
    encoding: "utf8", maxBuffer: 1 << 30, stdio: ["ignore", "pipe", "ignore"],
  });

export const headOf = (dir) => {
  try { return git(dir, "rev-parse", "HEAD").trim(); } catch { return null; }
};

// ---------------------------------------------------------------------------
// Sources on disk

/**
 * The project's sources with their folder on this machine, from state.json.
 * Returns {ready: [...], missing: [{id, problem}]}: missing ones still need to be
 * acquired or recorded. moving: a clone may be at a newer revision than the recorded one.
 */
export function resolveSources(t0, dirs, { moving = false } = {}) {
  const state = readJson(path.join(dirs.state, "state.json"), {});
  const recorded = state.sources ?? {};
  const wanted = listSources(t0);
  const ids = new Set(wanted.map((s) => s.id));
  const ready = [];
  const missing = [];

  const entries = [];
  for (const s of wanted) {
    if (kindOf(s, ids) !== "collection") { entries.push([s.id, s, recorded[s.id]]); continue; }
    const repos = Object.entries(recorded).filter(([, r]) => r.collection === s.id);
    if (!repos.length) missing.push({ id: s.id, problem: "a collection: list its repos and record each one in state.json with \"collection\": \"" + s.id + "\"" });
    for (const [id, r] of repos) {
      const repo = Object.entries(state.collections?.[s.id]?.repos ?? {}).find(([, sid]) => sid === id)?.[0] ?? id;
      let o = { ...s, id };
      const keys = Object.keys(s.per_repo ?? {});
      for (const k of keys.filter((k) => k !== repo && glob(k)(repo))) o = { ...o, ...s.per_repo[k] };
      if (s.per_repo?.[repo]) o = { ...o, ...s.per_repo[repo] };
      entries.push([id, o, r]);
    }
  }

  for (const [id, source, rec] of entries) {
    if (!rec) { missing.push({ id, problem: "not in state.json yet" }); continue; }
    if (rec.status === "failed" || rec.status === "skipped") {
      if (!rec.reason) missing.push({ id, problem: `is "${rec.status}" without a "reason"` });
      continue;
    }
    const kind = rec.kind ?? kindOf(source, ids);
    let dir;
    if (rec.cache) dir = path.resolve(dirs.cache, rec.cache);
    else if (kind === "inner") {
      const [, parent, sub] = source.from.match(/^([^:]+):(.*)$/);
      const p = ready.find((r) => r.id === parent) ?? null;
      if (!p) { missing.push({ id, problem: `its parent source "${parent}" isn't ready` }); continue; }
      dir = path.resolve(p.dir, sub);
    } else if (kind === "local" || kind === "local-git") dir = path.resolve(dirs.root, rec.from ?? source.from);
    else { missing.push({ id, problem: "has no \"cache\" folder in state.json" }); continue; }
    if (!fs.existsSync(dir)) { missing.push({ id, problem: `its folder doesn't exist: ${toPosix(dir)}` }); continue; }
    if (!rec.revision) { missing.push({ id, problem: "has no \"revision\" in state.json" }); continue; }
    if (kind === "git" && !moving && state.status !== "updating") {
      const head = headOf(dir);
      if (head !== rec.revision) { missing.push({ id, problem: `state.json says revision ${rec.revision}, but the folder is at ${head}. Record the full commit id` }); continue; }
    }
    // A source can be one file. Its paths start at the folder it is in.
    ready.push({ ...source, id, kind, dir, root: isFile(dir) ? path.dirname(dir) : dir, revision: rec.revision, collection: rec.collection });
  }
  return { ready, missing, state };
}

// ---------------------------------------------------------------------------
// Listing

/** Which paths of a source may be read, by the built-in rules and the T0's. */
export function mayRead(source, t0) {
  const include = (source.include ?? []).map((p) => glob(p));
  const exclude = [...(source.exclude ?? []), ...(t0.safety?.exclude ?? [])].map((p) => glob(p, { anyDepth: true }));
  return (f) => !isExcluded(f) && (!include.length || include.some((x) => x(f))) && !exclude.some((x) => x(f));
}

/** Every file of a source that may be read, as sorted forward-slash paths. */
export function listFiles(source, t0) {
  const { dir } = source;
  if (isFile(dir)) {
    const one = path.basename(dir);
    const files = isExcluded(one) ? [] : [one];
    return { root: path.dirname(dir), files, all: [one], excluded: 1 - files.length, secret: holdsSecrets(one) ? 1 : 0 };
  }
  let all;
  if (source.kind === "git" || source.kind === "local-git" || source.kind === "inner") {
    try {
      all = git(dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
    } catch { /* a folder inside a snapshot, not git: walk it */ }
  }
  if (!all) {
    all = [];
    const walk = (d, rel) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) { if (!closedFolder(r)) walk(path.join(d, e.name), r); }
        else if (e.isFile() || e.isSymbolicLink()) all.push(r);
      }
    };
    walk(dir, "");
  }
  const may = mayRead(source, t0);
  const real = fs.realpathSync(dir);
  const files = [...new Set(all)].filter((f) => {
    if (!may(f)) return false;
    try {
      const full = path.join(dir, f);
      const st = fs.lstatSync(full);
      if (st.isSymbolicLink()) {
        // A link may lead out of the source; what it points to inside is listed anyway.
        const target = fs.realpathSync(full);
        return target.startsWith(real + path.sep) && fs.statSync(target).isFile() && !isExcluded(toPosix(path.relative(real, target)));
      }
      return st.isFile();
    } catch { return false; }
  });
  files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { root: dir, files, all, excluded: all.length - files.length, secret: all.filter(holdsSecrets).length };
}

/** A file of a source, only if the source's own list has it. Guards every path the AI passes in. */
export function readSourceFile(root, file) {
  const buf = fs.readFileSync(path.join(root, file));
  if (buf.subarray(0, 8000).includes(0)) return null;
  return buf.toString("utf8").replace(/^\uFEFF/, "");
}

export const splitLines = (text) => {
  const lines = text.split(/\r\n|\n|\r/);
  if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  return lines;
};

// ---------------------------------------------------------------------------
// Sorting: what must be read

const CODE = /\.(ts|tsx|js|jsx|mjs|cjs|py|go|java|kt|kts|cs|fs|vb|rb|rs|php|scala|clj|ex|exs|swift|c|cc|cpp|h|hpp|sh|bash|ps1|psm1|vue|svelte|sql|r|lua|pl|groovy)$/i;
const TEST = /(^|\/)(tests?|__tests__|__mocks__|__snapshots__|spec|specs|e2e|fixtures|testdata|test-[\w-]+)\/|[._-](test|tests|spec|e2e)\.\w+$|(^|\/)(test_[^/]*|conftest)\.py$|(Test|Tests|IT)\.(java|kt|cs)$/;
const GENERATED = /(^|\/)(generated|__generated__|gen|locales?|i18n|l10n|translations|lang)\/|\.(gen|generated|g|pb)\.\w+$|_pb2(_grpc)?\.py$|\.pb\.go$|\.d\.ts$|\.snap$/i;
const SCHEMA_DATA = /(^|\/)(json-?)?schemas?\/.*\.json$|\.schema\.json$/i;
const API_SPEC = /(^|\/)[^/]*(openapi|swagger|asyncapi)[^/]*\.(ya?ml|json)$|\.(proto|graphqls?|wsdl|avsc)$/i;
const CI = /^\.github\/(workflows|actions)\/|(^|\/)(\.gitlab-ci[^/]*\.yml|Jenkinsfile[^/]*|azure-pipelines[^/]*\.ya?ml|bitbucket-pipelines\.yml|cloudbuild[^/]*\.ya?ml|\.travis\.yml|\.drone\.yml)$|^\.(circleci|buildkite|gitlab|teamcity|azuredevops)\//i;
const DOC = /\.(md|mdx|markdown|rst|adoc|asciidoc)$|(^|\/)(README|CODEOWNERS|OWNERS|MAINTAINERS)[^/]*$|(^|\/)docs?\/.*\.(txt|html?)$/i;
const CHANGELOG = /(^|\/)(CHANGE(S|LOG)|HISTORY|RELEASES?|NEWS)[^/]*\.(md|rst|txt|adoc)$/i;
const BOILERPLATE = /(^|\/)(LICEN[CS]E|NOTICE|COPYING|CODE_OF_CONDUCT|ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE)/i;
const BUILD = /(^|\/)(package\.json|pnpm-workspace\.yaml|lerna\.json|nx\.json|turbo\.json|pom\.xml|(build|settings)\.gradle(\.kts)?|pyproject\.toml|setup\.(py|cfg)|requirements[^/]*\.txt|Pipfile|go\.(mod|work)|Cargo\.toml|Gemfile|composer\.json|mix\.exs|Makefile|Justfile|Taskfile\.ya?ml|CMakeLists\.txt|[^/]+\.(csproj|fsproj|sln)|mkdocs\.ya?ml)$/i;
const DEPLOY = /(^|\/)(Dockerfile[^/]*|[^/]+\.Dockerfile|Containerfile|(docker-)?compose[^/]*\.ya?ml|skaffold[^/]*\.ya?ml|Chart\.yaml|values[^/]*\.ya?ml|kustomization\.ya?ml|serverless\.ya?ml|Procfile|Tiltfile|fly\.toml|app\.ya?ml|Policyfile\.rb|metadata\.rb|plan\.(sh|ps1))$|\.(tf|tfvars|hcl|bicep)$|(^|\/)(charts?|helm[^/]*|k8s|kubernetes[^/]*|kustomize|manifests?|deploy(ment)?s?|terraform|infra(structure)?|ansible|playbooks|cookbooks|recipes|habitat|argocd|flux)\/.*\.(ya?ml|tpl|json|rb|toml|j2|conf|sh)$/i;
const OBSERVE = /(^|\/)(prometheus|alertmanager|alerts?|grafana|dashboards?|monitoring|observability|slo)\/.*\.(ya?ml|json|libsonnet)$|(^|\/)SLO[^/]*$/i;
const CONFIG = /(^|\/)(config|configs|conf|settings)\/|\.(properties|ini|conf|cfg|env\.(example|sample|template))$|(^|\/)(application|appsettings|settings|config|kong|nginx|envoy)[^/]*\.(ya?ml|json|toml|py|xml)$|\.config\.[cm]?[jt]s$/i;
const DATA_FILE = /\.(ya?ml|json|toml)$/i;
const TOOLING = /(^|\/)(\.vscode|\.idea|\.husky|\.changeset)\/|(^|\/)(tsconfig[^/]*\.json|\.?(eslint|prettier|babel|jest|vitest|playwright|postcss|tailwind|stylelint|commitlint|lint-?staged|renovate|dependabot|editorconfig)[^/]*)$/i;
const MIGRATION = /(^|\/)(migrations?|alembic|flyway|liquibase|db\/migrate)\//i;
const ROUTE = /(^|\/)[^/]*(route|router|controller|handler|endpoint|resource|resolver|consumer|listener|api)s?[^/]*\.\w+$/i;
const MODEL = /(^|\/)[^/]*(model|entity|schema)s?[^/]*\.\w+$|(^|\/)(models?|entities|domain)\//i;
// Screens are never data models, whatever their folder is called.
const SCREEN = /\.(vue|svelte|astro|tsx|jsx)$/i;
const ENTRY = /(^|\/)(main|server|app|application|program|startup|manage|wsgi|asgi|cli)\.\w+$|(^|\/)[^/]*Application\.(java|kt)$|(^|\/)cmd\/[^/]+\/[^/]+\.go$/i;

/** What a file is, from its path alone. */
export function classify(file, components) {
  if (BOILERPLATE.test(file)) return "boilerplate";
  if (TEST.test(file) && !CI.test(file)) return "test";
  if (GENERATED.test(file)) return "generated";
  if (API_SPEC.test(file) && !CI.test(file)) return "api-spec";
  if (CI.test(file) && !DOC.test(file)) return "ci";
  if (CHANGELOG.test(file)) return "changelog";
  if (DOC.test(file)) return "docs";
  if (BUILD.test(file)) return "build";
  if (DEPLOY.test(file)) return "deploy";
  if (OBSERVE.test(file)) return "observability";
  if (TOOLING.test(file)) return "tooling";
  if (MIGRATION.test(file)) return "migration";
  if (SCHEMA_DATA.test(file)) return "generated";
  if (CONFIG.test(file) && !CODE.test(file)) return "config";
  if (CODE.test(file)) {
    const home = components.filter((c) => c === "" || file.startsWith(c + "/")).sort((a, b) => b.length - a.length)[0] ?? "";
    const inside = file.slice(home ? home.length + 1 : 0);
    const depth = inside.split("/").length;
    // Config code sits near the top of its component too; settings/ deeper down is often a screen.
    if (/^([^/]+\/){0,2}(config|conf)\/([^/]+\/){0,1}[^/]+$|(^|\/)settings\.py$|(^|\/)settings\/[^/]+\.py$|\.config\.[cm]?[jt]s$/i.test(inside) && !/\.(jsx|tsx|vue|svelte)$/i.test(file)) return "config";
    // A start file sits near the top of its component: src/index.ts, not src/a/b/index.ts.
    if ((ENTRY.test(file) && depth <= 4) || (/(^|\/)index\.\w+$/.test(file) && depth <= 2)) return "entry";
    if (ROUTE.test(file)) return "route";
    if (MODEL.test(file) && !SCREEN.test(file)) return "model";
    return "code";
  }
  return DATA_FILE.test(file) ? "data" : "other";
}

// Lower rank is read first. What each depth reads in full: references/sources.md, "Depth".
const RANK = { "api-spec": 2, build: 2, ci: 2, deploy: 2, docs: 3, changelog: 3, observability: 3, entry: 3, config: 4, data: 5, route: 6, model: 6, migration: 7, code: 8 };
const MUST = {
  quick: new Set(["api-spec", "build", "ci", "deploy", "changelog"]),
  standard: new Set(["api-spec", "build", "ci", "deploy", "changelog", "docs", "observability", "entry", "config", "data"]),
  deep: new Set(["api-spec", "build", "ci", "deploy", "changelog", "docs", "observability", "entry", "config", "data", "route", "model", "migration", "code"]),
};
const README = /(^|\/)(README|index|overview)[^/]*\.(md|mdx|rst|adoc)$/i;
// README.fr.md, docs/ja/guide.md: the same text in another language.
const TRANSLATION = /(^|\/)README[._-]([a-z]{2}|[a-z]{2}[-_][A-Za-z]{2,4})\.\w+$|(^|\/)docs?\/(ar|bn|cs|de|es|fa|fr|he|hi|hu|id|it|ja|jp|ko|kr|nl|pl|pt|ru|th|tr|uk|vi|zh)([-_][A-Za-z]{2,4})?\//i;

const MAX_DATA = 30_000;       // a larger YAML or JSON file is data, not settings
export const MAX_FILE = 200_000;      // larger files are searched, not read
const CHANGELOG_LINES = 120;   // only the newest entries
const SIMILAR = 12;            // more data files than this in one folder: read a few as examples
const SAMPLES = 3;

/** Reading budget for one run, in characters. About 400,000 tokens. */
export const BUDGET = 1_400_000;

/** An index file that only passes on what other files export. */
const onlyExports = (text) => {
  const lines = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{[^{}]*\}/g, "{}").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("//"));
  return lines.length > 0 && lines.every((l) => /^(export\s+(type\s+)?(\*|\{)|import\b|from\b)/.test(l));
};

/** The folders that build something. "" is the top of the source. */
export const componentsOf = (files) => [...new Set(files.filter((f) => BUILD.test(f) || /(^|\/)Dockerfile[^/]*$/.test(f)).map((f) => (f.includes("/") ? path.posix.dirname(f) : "")))];

/**
 * Sort a source's files. Returns [{path, kind, size, must, lines?, why?}]:
 * must = read in full (or its first `lines`); why = the reason it isn't.
 */
export function sortFiles(source, t0) {
  const depth = source.depth ?? (source.section === "shared" ? "quick" : t0.knowledgebase?.depth ?? "standard");
  const { root, files, excluded } = listFiles(source, t0);
  const components = componentsOf(files);
  // Pages fetched from a wiki or a URL were chosen for this project: read them all.
  const chosen = ["mcp", "url", "package", "command"].includes(source.kind);
  const seen = new Map();
  const folderOf = (f) => path.posix.dirname(f);
  const kinds = new Map(files.map((f) => [f, classify(f, components)]));
  const dataFolders = new Map();
  if (!chosen) for (const f of files) if (kinds.get(f) === "data") dataFolders.set(folderOf(f), [...(dataFolders.get(folderOf(f)) ?? []), f]);
  const out = files.map((file) => {
    const kind = kinds.get(file);
    const size = fs.statSync(path.join(root, file)).size;
    const entry = { path: file, kind, size, must: false };
    if (!size) return { ...entry, why: "empty" };
    if (kind === "docs" && TRANSLATION.test(file)) return { ...entry, why: "a translation" };
    let must = chosen || MUST[depth].has(kind) || (depth === "quick" && README.test(file)) ||
      (source.section === "docs" && depth !== "quick" && kind === "other" && /\.(txt|html?)$/i.test(file));
    if (!must) return entry;
    const siblings = kind === "data" && dataFolders.get(folderOf(file));
    if (siblings?.length > SIMILAR && siblings.indexOf(file) >= SAMPLES) return { ...entry, why: `one of ${siblings.length} similar files in ${folderOf(file)}/` };
    if (kind === "data" && size > MAX_DATA) return { ...entry, why: "a large data file" };
    if (kind !== "api-spec" && size > MAX_FILE) return { ...entry, why: `large (${Math.round(size / 1000)} KB)` };
    const text = readSourceFile(root, file);
    if (text === null) return { ...entry, why: "not text" };
    if (kind === "entry" && onlyExports(text)) return { ...entry, why: "only re-exports other files" };
    const hash = sha256(text);
    if (size > 200 && seen.has(hash)) return { ...entry, why: `the same as ${seen.get(hash)}` };
    seen.set(hash, file);
    entry.must = true;
    entry.rank = README.test(file) ? (file.includes("/") ? 1 : 0) : chosen ? 1 : RANK[kind] ?? 5;
    if (kind === "changelog") { entry.lines = CHANGELOG_LINES; entry.size = splitLines(text).slice(0, CHANGELOG_LINES).join("\n").length; }
    return entry;
  });
  return { depth, root, excluded, chosen, files: out };
}
