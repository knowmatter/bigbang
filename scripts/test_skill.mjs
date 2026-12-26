// Tests for the skill's scripts (skills/bigbang/scripts/), on a small made-up
// bookshop. A stand-in for the AI writes the notes and pages.
// Usage: node --test scripts/test_skill.mjs      (Node 18+, needs git)
import test, { after, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BB = path.join(REPO, "skills", "bigbang", "scripts", "bb.mjs");
const lib = (name) => import(pathToFileURL(path.join(REPO, "skills", "bigbang", "scripts", "lib", name)).href);
const T0 = await lib("t0.mjs");
const { redactLines } = await lib("redact.mjs");
const { glob, lfHash } = await lib("util.mjs");
const { classify, isExcluded, sortFiles } = await lib("files.mjs");
const { areasOf, buildMap, markKeyCode, outline, readMap } = await lib("codemap.mjs");
const { verifyProject, REQUIRED_PAGES, citationsOf, mapCitations } = await lib("verify.mjs");
const { affectedPages, follow, mapRange } = await lib("changes.mjs");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "bigbang-test-"));
after(() => fs.rmSync(work, { recursive: true, force: true }));

const write = (root, files) => {
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), Array.isArray(text) ? text.join("\n") + "\n" : text);
  }
};

const SPEC = {
  openapi: "3.0.0", info: { title: "Shop API", version: "2.1.0" },
  paths: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`/books/${i}`, { get: { summary: `Get book ${i}`, description: "A long text. ".repeat(20), responses: {} } }])),
  components: { securitySchemes: { key: { type: "apiKey", in: "header" } } },
};
const PASSWORD = "Sup3rS3cretPassw0rd";

const APP = {
  "README.md": ["# Shop", "", "The shop supports payments in EUR and USD.", "", "```", "shop/", "├── src/", "│   ├── web/", "│   └── config.js", "```", "Set `SHOP_SIGNIN_MODE` to `off` for tests.", "", "The guide is at `src/handlers/orders.js`.", "", "```", "BACKUP_BUCKET=my-bucket", "upload --to $BACKUP_BUCKET", "state: BACKUP_READY", "- name: SHOP_OLD_LIMIT", "export SHOP_DEBUG_LEVEL=2", "```"],
  "package.json": ['{ "name": "shop", "version": "2.1.0",', '  "scripts": { "start": "node src/index.js" } }'],
  "src/index.js": ["import http from 'node:http';", "http.createServer().listen(8081); // no TLS"],
  "src/config.js": ["export const currencies = ['EUR'];"],
  "src/website/page.js": ["export const page = 1;"],
  "docker-compose.yml": ["services:", "  db:", "    image: postgres:16", "    environment:", `      POSTGRES_PASSWORD: ${PASSWORD}`],
  ".github/workflows/certs.yml": ["name: Renew certificates", "on:", "  schedule:", "    - cron: '0 0 1 * *'"],
  "openapi.json": JSON.stringify(SPEC, null, 2),
  ".env": `SECRET=${PASSWORD}`,
  "keys/server.pem": "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
  "test/index.test.js": ["test('x')"],
};
const DOCS = {
  "guide.md": ["# Guide", "", "Connect to wss://localhost:8081 for live orders.", "", "The current release is 2.0.0."],
  "security.md": ["# Security", "", "Locally, use ws://localhost:8081.", "", ...Array.from({ length: 900 }, (_, i) => `Rule ${i}: orders older than ${i} days are archived by the nightly job.`)],
};

let count = 0;
/** A hub with one project: a git repository and a docs folder that isn't in git. copy: a hub to start from. */
function hub({ t0 = "", html = false, depth = "standard", copy } = {}) {
  const dir = path.join(work, `hub${++count}`);
  if (copy) fs.cpSync(copy, dir, { recursive: true });
  else write(path.join(dir, ".bigbang-cache", "git", "example.com", "shop@main"), APP);
  const repo = path.join(dir, ".bigbang-cache", "git", "example.com", "shop@main");
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "init.defaultBranch=main", "-C", repo, ...a], { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" });
  if (!copy) { git("init", "-q"); git("add", "-A", "-f"); git("commit", "-qm", "x"); }
  if (!copy) write(path.join(dir, "docs"), DOCS);
  if (!copy) write(path.join(dir, "projects", "shop"), {
    "T0.yaml": ["bigbang: 1", "project: Shop", "sources:", "  project:", "    shop: https://example.com/shop.git", "  docs:", "    guide: ../../docs", `knowledgebase: { html: ${html}, depth: ${depth} }`, ...[].concat(t0 || [])],
  });
  const p = { dir, repo, root: path.join(dir, "projects", "shop"), revision: git("rev-parse", "HEAD").trim() };
  p.file = (f) => path.join(p.root, f);
  p.read = (f) => fs.readFileSync(p.file(f), "utf8");
  // Like an AI that runs the last line it got: next gets the code that stood there.
  const codes = new Map();
  p.bb = (...args) => {
    const worker = args[args.indexOf("--worker") + 1 || args.length] ?? "main";
    if (args[0] === "next" && !args.includes("--code") && !args.includes("--again") && codes.has(worker)) args.push("--code", codes.get(worker));
    return new Promise((resolve) => {
      execFile(process.execPath, [BB, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, BIGBANG_CACHE: "" } },
        (e, stdout, stderr) => {
          const end = stdout.match(/--code ([a-z0-9]{4})\s*$/);
          if (end) codes.set(worker, end[1]);
          resolve({ code: e ? e.code : 0, out: stdout + stderr });
        });
    });
  };
  /** A new version of the shop. null deletes a file. */
  p.commit = (files) => {
    write(repo, Object.fromEntries(Object.entries(files).filter(([, t]) => t !== null)));
    for (const [f, t] of Object.entries(files)) if (t === null) fs.rmSync(path.join(repo, f));
    git("add", "-A", "-f"); git("commit", "-qm", "y");
    p.fetched();
    return git("rev-parse", "HEAD").trim();
  };
  /** As if somebody had run git fetch, and nothing was new. */
  p.fetched = () => write(repo, { ".git/FETCH_HEAD": "" });
  p.state = (change) => write(p.root, { ".bigbang/state.json": JSON.stringify({ ...JSON.parse(p.read(".bigbang/state.json")), ...change }) });
  p.record = () => {
    const s = JSON.parse(p.read(".bigbang/state.json"));
    s.sources = {
      shop: { section: "project", kind: "git", from: "https://example.com/shop.git", revision: p.revision, cache: "git/example.com/shop@main", status: "read" },
      guide: { section: "docs", kind: "local", from: "../../docs", revision: "sha256:1", status: "read" },
    };
    fs.writeFileSync(p.file(".bigbang/state.json"), JSON.stringify(s));
  };
  return p;
}

/** What a careful AI would do with a packet: one note for every part. */
function takeNotes(p, out, extra = "") {
  const file = out.match(/Write your notes to (\S+\.md):/)[1];
  const notes = [...out.matchAll(/^--- ([a-z]+:\S+?)(?: lines (\d+)-(\d+))?(?: \(.*\))? ---$/gm)]
    .map((m) => `- fact [${m[1]}#L${m[2] ?? 1}${m[3] ? `-L${m[3]}` : ""}]`);
  write(p.dir, { [file]: [...notes, extra] });
  p.cites = [...(p.cites ?? []), ...notes.map((n) => n.replace("- fact ", ""))];
}

/** Read everything. Returns all packets. */
async function readAll(p, extra) {
  const packets = [];
  for (let i = 0; i < 40; i++) {
    const { out } = await p.bb("next");
    if (/^Packet \d+ of/.test(out)) { packets.push(out); takeNotes(p, out, packets.length === 1 ? extra : ""); continue; }
    const summaries = [...out.matchAll(/Write (\S+\/notes\/[a-z]+\.md):/g)];
    if (!summaries.length) return { packets, out };
    for (const [, f] of summaries) write(p.dir, { [f]: "What it is, its components, and how it relates to the rest. ".repeat(5) });
  }
  throw new Error("reading never ended");
}

async function settleClaims(p, verdict = (id) => `${id}: fine [shop:src/index.js#L2] checked`) {
  for (let i = 0; i < 10; i++) {
    const { out } = await p.bb("next");
    const ids = [...out.matchAll(/^(C\d+): /gm)].map((m) => m[1]);
    if (!ids.length) return out;
    fs.appendFileSync(p.file(".bigbang/notes/compare.md"), ids.map(verdict).join("\n") + "\n");
  }
  throw new Error("comparing never ended");
}

const page = (title, body = "") => `---\ntitle: ${title}\nsummary: About ${title}.\nsources: [shop]\nupdated: 2026-01-01\n---\n\n# ${title}\n\n${body}\n`;
const QUESTIONS = '## Contradictions\n\n1. The guide says encrypted, the code opens it without TLS. [guide:guide.md#L3] [shop:src/index.js#L2]\n\n## Unknown\n\nNone.\n\n## Not read\n\nNone.\n';
const TEAM = Array.from({ length: 12 }, (_, i) => `Q${i + 1}: not relevant, this is a very small shop\n`).join("");
function writePages(p, questions = QUESTIONS) {
  for (const f of REQUIRED_PAGES) write(p.file("knowledgebase"), { [f]: page(f.replace(".md", ""), f === "open-questions.md" ? questions : f === "development.md" ? (p.cites ?? []).join("\n") : "The shop starts here. [shop:src/index.js#L1-L2]") });
  write(p.file("knowledgebase"), { "manifest.json": JSON.stringify({ bigbang: 1, project: { name: "Shop", slug: "shop" }, pages: REQUIRED_PAGES.map((f) => ({ path: f, title: f })), sources: [] }) });
  write(p.root, { "skills/shop/SKILL.md": "---\nname: shop\ndescription: x\n---\n" });
}
/** Write the pages, and take the notes for each one until the script has nothing left to hand out. */
async function finishWriting(p, questions = QUESTIONS) {
  write(p.root, { ".bigbang/notes/page-plan.md": "none: a very small shop, everything is on the other pages\n", ".bigbang/notes/team-questions.md": TEAM });
  writePages(p, questions);
  for (let i = 0; i < 60; i++) {
    const { out } = await p.bb("next");
    if (/^Page \d+ of/.test(out)) continue;
    if (/^Second look/.test(out)) await secondLook(p);
    return out;
  }
  throw new Error("writing never ended");
}

/** Look at every statement again, and let each one stand. Returns everything that was shown. */
async function secondLook(p) {
  const shown = [];
  for (let i = 0; i < 20; i++) {
    const { out } = await p.bb("next");
    if (!/^Second look/.test(out)) return shown.join("\n");
    shown.push(out);
    fs.appendFileSync(p.file(".bigbang/notes/second-look.md"), out.split(/\n(?=R\d+ \()/).slice(1).map((b) => `${b.match(/^R\d+/)[0]}: stands ${b.match(/most likely to answer it:\n\s*(\[.+\])/)?.[1] ?? "[shop:src/index.js#L2]"} the code shows it\n`).join(""));
  }
  throw new Error("the second look never ended");
}
const RULES = ["// Rules for orders.", "export const RETURN_DAYS = 14;", "", "export function canReturn(order) {", "  return order.age <= RETURN_DAYS;", "}", "", "export function shippingCosts(order) {", "  return order.total > 50 ? 0 : 5;", "}"];
const NOTE = "<!-- human -->\nAsk Kim about [shop:src/rules.js#L9].\n<!-- /human -->";
const appGit = (dir, ...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-C", path.join(dir, "my-app"), ...a], { stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).trim();

/** A finished knowledge base for the tests of /gravity. Built once, then copied for each of them. */
let base;
async function finished() {
  base ??= (async () => {
    const p = hub();
    p.revision = p.commit({ "src/rules.js": RULES, "docs/old.md": "# Old\n\nThe old shop closes in June.\n" });
    // A folder that somebody works in: its last change isn't committed.
    write(path.join(p.dir, "my-app"), { "README.md": "# My app\n", "src/rules.js": RULES, "src/limits.js": ["// Limits.", "export const MAX_BOOKS = 20;"] });
    appGit(p.dir, "init", "-q"); appGit(p.dir, "add", "-A"); appGit(p.dir, "commit", "-qm", "x");
    write(path.join(p.dir, "my-app"), { "src/limits.js": ["// Limits.", "export const MAX_BOOKS = 25;"] });
    write(p.root, { "T0.yaml": p.read("T0.yaml").replace("  docs:", "    app: ../../my-app\n  docs:") });
    await p.bb("start", "shop"); p.record();
    p.state({ sources: { ...JSON.parse(p.read(".bigbang/state.json")).sources, app: { section: "project", kind: "local-git", revision: `${appGit(p.dir, "rev-parse", "HEAD")}-dirty`, status: "read" } } });
    await readAll(p); await settleClaims(p); await finishWriting(p);
    const say = (f, text) => fs.appendFileSync(p.file(`knowledgebase/${f}`), `\n${text}\n`);
    say("operations.md", `Orders above 50 ship for free. [shop:src/rules.js#L8-L10]\n\n${NOTE}`);
    say("platforms.md", "Books can be returned for 14 days. [shop:src/rules.js#L2] The old shop closes in June. [shop:docs/old.md#L3]");
    say("decisions.md", "The app ships for free above 50. [app:src/rules.js#L9] At most 25 books. [app:src/limits.js#L2] The guide speaks of wss. [guide:guide.md#L3]");
    say("sources.md", `| shop | \`${p.revision}\` | ${p.revision.slice(0, 7)} |`);
    say("changelog.md", "Returns are possible for 14 days [shop:src/rules.js#L2], shipping is free above 50 [shop:src/rules.js#L9], see [shop:docs/old.md#L3].");
    await p.bb("check"); await secondLook(p);
    const r = await p.bb("finish");
    assert.equal(r.code, 0, r.out);
    return p.dir;
  })();
  const p = hub({ copy: await base });
  p.fetched();
  return p;
}
const updating = { status: "updating", gravity: { started: "x", summary: "The shop changed." } };
/** Go through the pages of an update. deal(page, out) changes the page, or returns why it is still right. */
async function dealWith(p, deal = () => "nothing on this page changes") {
  const shown = new Map();
  for (let i = 0; i < 80; i++) {
    const { out } = await p.bb("next");
    const page = out.match(/^Page \d+ of \d+: (\S+\.md)/m)?.[1];
    assert.ok(Buffer.byteLength(out) <= 22_000, `${page}: ${Buffer.byteLength(out)} bytes`);
    if (!page) return { shown, out };
    shown.set(page, (shown.get(page) ?? "") + out);
    if (/More for this page follows/.test(out)) continue;
    const why = deal(page, out);
    if (why) fs.appendFileSync(p.file(".bigbang/notes/still-right.md"), `${page}: ${why}\n`);
  }
  throw new Error("the update never ended");
}

/** A run up to the point where the pages are written. */
async function runTo(p, questions) {
  await p.bb("start", "shop"); p.record();
  await readAll(p);
  await settleClaims(p);
  await finishWriting(p, questions);
}

// ---------------------------------------------------------------------------

describe("the skill's scripts", { concurrency: Math.min(10, Math.max(4, os.cpus().length >> 1)) }, () => {

test("the T0 validator agrees with the shared cases", async () => {
  const schema = T0.loadSchema();
  const cases = JSON.parse(fs.readFileSync(path.join(REPO, "scripts", "t0_cases.json"), "utf8"));
  for (const c of cases.valid) assert.deepEqual(T0.validate(schema, c.t0), [], c.name);
  for (const c of cases.invalid) assert.notEqual(T0.validate(schema, c.t0).length, 0, c.name);
});

test("start checks the T0 and stops on errors", async () => {
  const p = hub({ t0: ["safety: { live: sometimes }", "live: { logs: { via: mcp://logs, env: prod } }", "environments: { test: Test }"] });
  const r = await p.bb("start", "shop");
  assert.equal(r.code, 1);
  assert.match(r.out, /safety\.live: must be one of: allow, ask, deny/);
  assert.ok(!fs.existsSync(p.file(".bigbang")));
  fs.writeFileSync(p.file("T0.yaml"), p.read("T0.yaml").replace("sometimes", "ask"));
  assert.match((await p.bb("start", "shop")).out, /live\.logs\.env: "prod" isn't in environments/);
});

test("the T0 comparison finds html: false → true, and a change in the base", async () => {
  const p = hub();
  await runTo(p);
  assert.equal((await p.bb("finish")).code, 0);
  assert.match((await p.bb("start", "shop")).out, /T0 compared with the last run: unchanged\./);
  const t0 = p.read("T0.yaml");
  fs.writeFileSync(p.file("T0.yaml"), "# a comment\n" + t0);
  assert.match((await p.bb("start", "shop")).out, /unchanged \(only comments or formatting differ\)/);
  fs.writeFileSync(p.file("T0.yaml"), t0.replace("html: false", "html: true"));
  const changed = await p.bb("start", "shop");
  assert.match(changed.out, /1 change\.\n {2}knowledgebase\.html: false → true/);
  assert.match(changed.out, /Nothing was changed/);
  write(p.dir, { "projects/T0.base.yaml": "bigbang: 1\nbase: true\nsafety: { live: deny }\n" });
  fs.writeFileSync(p.file("T0.yaml"), t0 + "extends: ../T0.base.yaml\n");
  assert.match((await p.bb("start", "shop")).out, /safety: \(not set\) → \{"live":"deny"\}/);
});

test("next waits for the sources, then for the notes of every file", async () => {
  const p = hub();
  await p.bb("start", "shop");
  assert.match((await p.bb("next")).out, /shop: not in state\.json yet/);
  p.record();
  const state = JSON.parse(p.read(".bigbang/state.json"));
  state.sources.shop.revision = "0".repeat(40);
  fs.writeFileSync(p.file(".bigbang/state.json"), JSON.stringify(state));
  assert.match((await p.bb("next")).out, /but the folder is at/);
  p.record();

  const first = await p.bb("next");
  assert.match(first.out, /^Packet 1 of shop/);
  let r = await p.bb("next");
  assert.equal(r.code, 1);
  assert.match(r.out, /still open/);
  const file = first.out.match(/Write your notes to (\S+\.md):/)[1];
  write(p.dir, { [file]: "- Starts the shop [shop:README.md#L1]\n- all other files: nothing relevant" });
  r = await p.bb("next");
  assert.equal(r.code, 1);
  assert.match(r.out, /Missing:[\s\S]*\[shop:docker-compose\.yml\]/);
  assert.doesNotMatch(r.out, /\[shop:README\.md\]/);
  takeNotes(p, first.out);
  assert.equal((await p.bb("next")).code, 0);
});

test("everything that must be read is read; secrets and excluded files are never shown", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  const { packets } = await readAll(p);
  const all = packets.join("\n");
  for (const f of ["README.md", "package.json", "docker-compose.yml", ".github/workflows/certs.yml", "src/index.js"]) assert.ok(all.includes(`--- shop:${f}`), f);
  // All code fits here, so it is all read, with a hint on what to note.
  for (const f of ["src/config.js", "src/website/page.js"]) assert.ok(all.includes(`--- shop:${f}`), f);
  assert.match(all, /For code: what it does and decides/);
  assert.ok(!all.includes(PASSWORD));
  assert.match(all, /POSTGRES_PASSWORD: \[REDACTED:secret\]/);
  assert.doesNotMatch(all, /server\.pem ---|shop:\.env ---|index\.test\.js ---/);
  // A big API spec is summarized; a long page is split and every part is read.
  assert.match(all, /openapi\.json \(summary by bigbang/);
  assert.match(all, /L\d+ GET \/books\/149 Get book 149/);
  assert.match(all, /guide:security\.md lines 1-\d+/);
  assert.match(all, /904\tRule 899/);
  for (const packet of packets) assert.ok(packet.length < 28_000, String(packet.length));
});

test("a source can be one file", async () => {
  const p = hub();
  write(p.root, { "note.md": ["# Note", "", "Parcels wait for nine days."], ".env": `SECRET=${PASSWORD}`, "T0.yaml": p.read("T0.yaml").replace("guide: ../../docs", "guide: ../../docs\n    note: ./note.md\n    keys: ./.env") });
  await p.bb("start", "shop"); p.record();
  const state = JSON.parse(p.read(".bigbang/state.json"));
  for (const id of ["note", "keys"]) state.sources[id] = { kind: "local", revision: "x1" };
  write(p.root, { ".bigbang/state.json": JSON.stringify(state) });
  const { packets } = await readAll(p);
  assert.match(packets.join("\n"), /--- note:note\.md[^\n]*---\n[\s\S]*Parcels wait for nine days/);
  assert.ok(!packets.join("\n").includes(PASSWORD));
  assert.match((await p.bb("search", "nine days")).out, /note:note\.md#L3/);
});

test("--again gives the open packet in smaller pieces without losing anything", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  assert.match((await p.bb("next", "--source", "guide")).out, /Packet 1 of guide/);
  const small = await p.bb("next", "--source", "guide", "--again", "--max-chars", "4000");
  assert.match(small.out, /Packet 1 of guide/);
  assert.ok(small.out.length < 6_000);
  let last = small.out;
  const seen = [];
  for (let i = 0; i < 60 && /^Packet/.test(last); i++) {
    seen.push(...[...last.matchAll(/^(\d+)\tRule/gm)].map((m) => +m[1]));
    takeNotes(p, last);
    last = (await p.bb("next", "--source", "guide", "--max-chars", "4000")).out;
  }
  assert.deepEqual(seen, Array.from({ length: 900 }, (_, i) => i + 5));
});

test("several workers read one source at the same time without overlap", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  const a = (await p.bb("next", "--source", "guide", "--worker", "a", "--max-chars", "9000")).out;
  const b = (await p.bb("next", "--source", "guide", "--worker", "b", "--max-chars", "9000")).out;
  const lines = (out) => new Set([...out.matchAll(/^(\d+)\tRule/gm)].map((m) => m[1]));
  assert.ok(lines(a).size && lines(b).size);
  assert.ok(![...lines(a)].some((l) => lines(b).has(l)));
  assert.match(b, /Packet 2 of guide/);
});

test("compare lines up the claims and wants evidence for each verdict", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  const { out } = await readAll(p, "CONFLICT: the README promises EUR and USD, the code only takes EUR [shop:README.md#L3] [shop:src/config.js#L1]");
  assert.match(out, /Port 8081 appears with an encrypted and with an unencrypted address/);
  assert.match(out, /folder tree in README\.md shows `src\/web`/);
  assert.match(out, /`src\/handlers\/orders\.js`, which doesn't exist/);
  assert.match(out, /The docs name `SHOP_SIGNIN_MODE`/);
  // A setting a guide only sets is a claim; its own shell variables and example output aren't.
  assert.match(out, /`SHOP_OLD_LIMIT`/);
  assert.match(out, /`SHOP_DEBUG_LEVEL`/);
  assert.doesNotMatch(out, /BACKUP_BUCKET|BACKUP_READY/);
  const id = out.match(/^(C\d+): Noted while reading: the README promises EUR and USD/m)[1];
  // The line itself is shown, not only what the AI wrote down.
  assert.match(out, /shop:README\.md#L3\] The shop supports payments in EUR and USD\./);
  write(p.root, { ".bigbang/notes/compare.md": `${id}: fine it says so` });
  assert.match((await p.bb("next")).out, /Your verdict needs the place that settles it/);
  await settleClaims(p, (i) => (i === id ? `${i}: contradiction [shop:README.md#L3] [shop:src/config.js#L1] only EUR` : `${i}: fine [shop:src/index.js#L2]`));
  writePages(p);
  // A contradiction that isn't on the open questions page is reported.
  const r = await p.bb("check");
  assert.equal(r.code, 1);
  assert.match(r.out, new RegExp(`open-questions\\.md: ${id} \\(contradiction\\) isn't there`));
});

test("finish refuses unread files, unsearched unknowns and broken citations", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  writePages(p);
  let r = await p.bb("finish");
  assert.equal(r.code, 1);
  assert.match(r.out, /nothing has been read yet/);
  takeNotes(p, (await p.bb("next")).out);
  r = await p.bb("finish");
  assert.match(r.out, /must still be read/);
  assert.equal(JSON.parse(p.read(".bigbang/state.json")).status, "in-progress");
  assert.ok(!fs.existsSync(p.file(".bigbang/run.json")));

  await readAll(p); await settleClaims(p); await finishWriting(p);
  const unknown = (searched) => QUESTIONS.replace("## Unknown\n\nNone.", `## Unknown\n\n2. When certificates are renewed isn't stated.${searched}`);
  writePages(p, unknown(""));
  assert.match((await p.bb("finish")).out, /search for it first, in at least two ways/);
  writePages(p, `${QUESTIONS}\n## To clarify\n\n1. When are certificates renewed?\n`);
  assert.match((await p.bb("finish")).out, /has a section "To clarify"/);
  writePages(p, unknown(' Searched: "renew certificates", "certificate expiry"'));
  assert.match((await p.bb("finish")).out, /no search for "renew certificates", "certificate expiry" was run/);
  const found = await p.bb("search", "renew certificates", "certificate expiry");
  assert.match(found.out, /shop:\.github\/workflows\/certs\.yml#L1/);
  assert.match(found.out, /Nothing holds "certificate expiry"/);
  assert.match((await p.bb("finish")).out, /1 open question or statement without a second look/);
  await secondLook(p);
  assert.equal((await p.bb("finish")).code, 0);
});

test("finish catches wrong citations, links and pages", async () => {
  const p = hub();
  await runTo(p);
  write(p.file("knowledgebase"), {
    "overview.md": page("Overview", "A [shop:src/nope.js#L1] B [shop:src/index.js#L99] C [other:x.js] D [T0:environments] E [x](missing.md) F [shop:keys/server.pem#L1] G [shop:src/index.js#2]"),
    "extra.md": page("Extra"),
  });
  const { out, code } = await p.bb("finish");
  assert.equal(code, 1);
  for (const re of [/src\/nope\.js#L1\]: no such file/, /#L99\]: the file has 2 lines/, /no source is called "other"/, /the T0 has no "environments"/, /links to missing\.md/, /server\.pem#L1\]: this file is excluded/, /write lines as #L10/, /doesn't list extra\.md/]) assert.match(out, re);
});

test("the writing goes page by page, each with the notes that belong to it", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  await readAll(p); let out = await settleClaims(p);
  assert.match(out, /First decide which component, API and database pages/);
  assert.match(out, /Folders that build something: \[shop:\.\]/);
  assert.match(out, /API specs: \[shop:openapi\.json\]/);
  const plan = (text) => write(p.root, { ".bigbang/notes/page-plan.md": text });
  plan("components/shop.md: [shop:src]\napis/shop-api.md: [shop:nope.json]\n");
  assert.match((await p.bb("next")).out, /apis\/shop-api\.md: \[shop:nope\.json\] doesn't exist/);
  // A fact that must reach a page even though the reading is long over.
  const notes = fs.readdirSync(p.file(".bigbang/notes/shop")).map((f) => `.bigbang/notes/shop/${f}`).find((f) => p.read(f).includes("certs.yml"));
  fs.appendFileSync(p.file(notes), "\n- Certificates are renewed yearly by a scheduled job [shop:.github/workflows/certs.yml#L4]\n");
  plan("components/shop.md: [shop:src]\napis/shop-api.md: [shop:openapi.json]\n");

  const given = {};
  for (let i = 0; i < 60; i++) {
    ({ out } = await p.bb("next"));
    const name = out.match(/^Page \d+ of \d+: (\S+?\.md)/)?.[1];
    if (!name) break;
    given[name] = (given[name] ?? "") + out;
    if (/More notes for this page follow/.test(out)) continue;
    if (Object.keys(given).length === 1) {
      const again = await p.bb("next");
      assert.equal(again.code, 1);
      assert.match(again.out, /components\/shop\.md doesn't exist yet/);
      assert.match((await p.bb("next", "--again")).out, /^Page 1 of 16: components\/shop\.md/);
    }
    write(p.file("knowledgebase"), { [name]: page(name, name === "open-questions.md" ? QUESTIONS : "The shop. [shop:src/index.js#L1] [shop:.github/workflows]") });
  }
  assert.deepEqual(Object.keys(given).slice(0, 3), ["components/shop.md", "apis/shop-api.md", "architecture.md"]);
  assert.equal(Object.keys(given).at(-1), "index.md");
  assert.match(given["components/shop.md"], /\[shop:src\/index\.js#L1\]/);
  assert.doesNotMatch(given["components/shop.md"], /certs\.yml/);
  assert.match(given["operations.md"], /renewed yearly/);
  assert.match(given["security.md"], /\*\*security\.md\*\*[\s\S]*renewed yearly/);
  assert.match(given["index.md"], /architecture\.md \| architecture\.md \| About/);

  // Citing the folder isn't citing the file: the facts that reached no page are named.
  assert.match(out, /cited on no page/);
  assert.match(out, /\[shop:\.github\/workflows\/certs\.yml\]\n[\s\S]*?renewed yearly/);
  assert.match((await p.bb("check")).out, /with facts in your notes are cited on no page/);
  write(p.file("knowledgebase"), { "operations.md": page("Operations", "Certificates are renewed yearly. [shop:.github/workflows/certs.yml#L4]") });
  write(p.root, { ".bigbang/notes/left-out.md": "- [shop:**]: too short\n" });
  assert.doesNotMatch((await p.bb("next")).out, /certs\.yml/);
  write(p.root, { ".bigbang/notes/left-out.md": "- [shop:**] [guide:**]: nothing here that a reader would look for\n" });
  assert.match((await p.bb("next")).out, /every fact has its place/);
});

test("the check refuses \"not checked\", and a contradiction found while writing gets a second look", async () => {
  const p = hub();
  await runTo(p);
  const second = QUESTIONS.replace("## Unknown", "2. The shop and the guide differ. [shop:src/config.js#L1] [guide:guide.md#L5]\n\n## Unknown");
  writePages(p, second);
  const r = await p.bb("check");
  assert.equal(r.code, 1);
  assert.match(r.out, /1 problem to fix:\n  1 open question or statement without a second look/);
  assert.match(await secondLook(p), /contradiction\): The shop and the guide differ/);
  assert.equal((await p.bb("check")).code, 0);

  const says = async (text, file = "operations.md") => {
    write(p.file("knowledgebase"), { [file]: page(file, `${text} [shop:src/index.js#L1]`) });
    return /says you didn't look/.test((await p.bb("check")).out);
  };
  for (const t of ["The port was not checked.", "Its schedule is not in the lines read.", "The rest wasn't verified.", "The file was read to line 90.", "The limit is not stated in the files we read."]) assert.ok(await says(t), t);
  for (const t of ["The token's signature is not verified by the gateway.", "Emails are not confirmed before checkout.", "A user whose email has not been verified can't log in.", "Orders not read by the job stay in the queue.", "The client reads the file to the end.", "<!-- human -->\nThis was not checked.\n<!-- /human -->", "Write `was not checked` to the log."]) assert.ok(!(await says(t)), t);
  write(p.file("knowledgebase"), { "operations.md": page("Operations") });
  assert.ok(!(await says("The wiki was not opened: no access.", "sources.md")));
});

test("a link in a document to a file that isn't there is compared", async () => {
  const p = hub();
  write(p.repo, {
    ".github/workflows/README.md": ["# Workflows", "", "Merge `src/vX.Y.Z` first.", "", "[certs](certs.yml) renews. [nightly](nightly.yml) builds [twice](./nightly.yml#L3).", "", "```", "[x](in-a-block.md)", "```", "`[y](in-code.md)` ![z](picture.png) [home](/README.md) [up](../../../elsewhere/a.md) [web](https://example.com/a.md) [here](#top) [site](/pricing)", "", "[ref]: ../gone.md"],
    "docs/a.md": ["[b](b) [b too](../b/) [c](b.html)"],
    "docs/b.md": ["# B"],
  });
  await p.bb("start", "shop"); p.record();
  const { out, packets } = await readAll(p);
  assert.match(packets.join("\n"), /--- shop:\.github\/workflows\/README\.md/);
  const id = out.match(/^(C\d+): \.github\/workflows\/README\.md links to `nightly\.yml`, `\.\/nightly\.yml#L3`, `\.\.\/gone\.md`, which don't exist/m)?.[1];
  assert.ok(id, out);
  assert.equal(out.match(/links to/g).length, 1);
  assert.doesNotMatch(out, /The docs point to[^\n]*vX\.Y\.Z/);
  write(p.root, { ".bigbang/notes/compare.md": `${id}: fine [shop:.github/workflows/README.md#L5] it says so` });
  assert.match((await p.bb("next")).out, /cites only the document with the dead link/);
});

test("a handout that was cut can't pass as read", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  const first = (await p.bb("next")).out;
  const code = first.match(/--code ([a-z0-9]{4})\n$/)[1];
  takeNotes(p, first);
  // The notes are complete, but without the last line nobody knows whether the packet was.
  const none = await p.bb("next", "--code", "");
  assert.equal(none.code, 1);
  assert.match(none.out, /The last line of packet 1 of shop has a code[\s\S]*--again --max-chars 8000/);
  assert.ok(!none.out.includes(code));
  assert.match((await p.bb("next", "--code", "zzzz")).out, /"zzzz" isn't the code/);
  const second = (await p.bb("next", "--code", code)).out;
  assert.match(second, /^Packet 1 of guide/);
  takeNotes(p, second);
  await readAll(p); await settleClaims(p);
  write(p.root, { ".bigbang/notes/page-plan.md": "none: a very small shop, everything is on the other pages\n" });
  assert.match((await p.bb("next")).out, /^Page 1 of/);
  assert.match((await p.bb("next", "--code", "")).out, /The last line of the notes for architecture\.md has a code/);
});

test("the second look shows each doubtful statement next to the code, and again when it changes", async () => {
  const p = hub();
  fs.mkdirSync(path.join(p.repo, "src/orders"), { recursive: true });
  write(p.repo, {
    "src/orders/limits.js": ["// Orders are kept for `keepDays`: 30 days.", "export const keepDays = 14;", "", "export function mayReturn(order) {", "  return order.age < keepDays;", "}"],
    "docs/orders.md": ["# Orders", "", "Set `keepDays` to change how long orders stay: 30 days.", "The `nightly-export` job sends them to the archive."],
  });
  const unknown = QUESTIONS.replace("## Unknown\n\nNone.", '## Unknown\n\n2. **When can an order be returned?** The rule isn\'t stated [shop:src/orders/limits.js#L4]. Searched: "keep days", "may return"');
  await p.bb("start", "shop"); p.record();
  await readAll(p); await settleClaims(p);
  await p.bb("search", "keep days", "may return"); await p.bb("open", "shop:src/orders/limits.js");
  await finishWriting(p, unknown);
  const page = (extra) => { const text = p.read("knowledgebase/operations.md"); write(p.root, { "knowledgebase/operations.md": `${text.split("\n## Orders")[0]}\n## Orders\n\n${extra}\n` }); };
  const table = "| Job | What it does |\n|---|---|\n| `nightly-export` | Sends `orders` away [shop:docs/orders.md#L4] |";
  page(`Orders are kept for 30 days, see \`keepDays\` [shop:docs/orders.md#L3]. The code has \`keepDays\` [shop:src/orders/limits.js#L2]. A comment says \`keepDays\` is 30 [shop:src/orders/limits.js#L1]. Returns use \`refundWindow\` [shop:src/orders/limits.js#L5].\n\n${table}`);

  // Nothing else is wrong, so check sends it back to next.
  const before = await p.bb("check");
  assert.equal(before.code, 1);
  assert.match(before.out, /1 problem to fix:\n  4 open questions and statements without a second look/);
  const { out } = await p.bb("next");
  const block = (words) => out.split("\n\n").find((b) => /^R\d+ /.test(b) && b.includes(words)) ?? "";
  assert.match(block("Orders are kept for 30 days"), /only a document or comment says so[\s\S]*In code and config:\n    \[shop:src\/orders\/limits\.js#L2\] export const keepDays = 14;/);
  assert.match(block("A comment says"), /only a document or comment/);
  assert.match(block("`nightly-export` | Sends"), /Nowhere in code or config: "nightly-export"/);
  assert.match(block("refundWindow"), /the cited lines don't have these names/);
  assert.equal(block("The code has"), "");
  const id = (words) => block(words).match(/^R\d+/)[0];

  // "stands" needs a reason. A corrected statement comes back once; one with code behind it doesn't.
  const [a, b, c, d] = ["Orders are kept for 30 days", "A comment says", "`nightly-export` | Sends", "refundWindow"].map(id);
  fs.appendFileSync(p.file(".bigbang/notes/second-look.md"), `${a}: stands\n${b}: stands the comment is quoted as a comment\n${c}: stands only the team knows the job\n${d}: stands the name is from the guide\n`);
  assert.match((await p.bb("next")).out, /Second look: 1 statement left[\s\S]*Your line: say why it stands/);
  page(`Orders are kept for 14 days, see \`keepDays\` [shop:src/orders/limits.js#L2]. A comment says \`keepDays\` is thirty [shop:src/orders/limits.js#L1].\n\n${table}`);
  const again = (await p.bb("next")).out;
  assert.match(again, /Second look: 1 statement left/);
  assert.match(again, /is thirty/);
  await secondLook(p);
  assert.equal((await p.bb("check")).code, 0);
  assert.match(p.read("knowledgebase/sources.md"), /\*\*Second look:\*\* \d+ open questions and statements/);
});

test("the second look puts an unknown next to the lines around it, and names files that are never read", async () => {
  const p = hub();
  fs.mkdirSync(path.join(p.repo, "ops"), { recursive: true });
  write(p.repo, { "ops/renew.sh": ["openssl genpkey -out certs/storeKey.pem", "git add certs", "git commit -m renew", "git push origin main"], "certs/storeKey.pem": "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----" });
  await p.bb("start", "shop"); p.record();
  await readAll(p); await settleClaims(p);
  await p.bb("search", "store key", "git add"); await p.bb("open", "shop:ops/renew.sh");
  const asks = QUESTIONS.replace("## Unknown\n\nNone.", '## Unknown\n\n2. **Is `storeKey.pem` pushed?** The job adds the folder [shop:ops/renew.sh#L2]. Searched: "store key", "git add"');
  await finishWriting(p, QUESTIONS);
  writePages(p, asks);
  const { out } = await p.bb("next");
  assert.match(out, /^Second look/);
  assert.match(out, /\(open-questions\.md; unknown\): \*\*Is `storeKey\.pem` pushed\?/);
  assert.match(out, /    4\tgit push origin main/);
  assert.match(out, /Never read, so not searched: shop:certs\/storeKey\.pem/);
  assert.ok(!out.includes("BEGIN PRIVATE KEY"));
  // An open question can't stand without the place that was looked at.
  const id = out.match(/^(R\d+) \(open-questions\.md; unknown\)/m)[1];
  fs.appendFileSync(p.file(".bigbang/notes/second-look.md"), `${id}: stands nobody says whether it is pushed\n`);
  assert.match((await p.bb("next")).out, /Your line: cite the place you looked at/);
});

test("every conflict the AI notes is compared, also one noted later", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  const many = Array.from({ length: 60 }, (_, i) => `- CONFLICT: rule ${i} of the guide differs [guide:guide.md#L${1 + (i % 3)}]`).join("\n") + "\n- CONFLICT: none in the other files";
  await readAll(p, many);
  let { out } = await p.bb("next");
  const total = +out.match(/^Compare: 0 of (\d+)/)[1];
  assert.ok(total >= 60, `${total} claims`);
  assert.doesNotMatch(out, /none in the other files/);
  await settleClaims(p); await finishWriting(p);
  assert.equal((await p.bb("check")).code, 0);
  const notes = p.file(`.bigbang/notes/shop/${fs.readdirSync(p.file(".bigbang/notes/shop"))[0]}`);
  fs.appendFileSync(notes, "\n- CONFLICT: the port is 80 here and 81 there [shop:src/index.js#L1] [guide:guide.md#L2]\n");
  out = (await p.bb("check")).out;
  assert.match(out, new RegExp(`1 claim without a complete verdict: C${total + 1}`));
  out = (await p.bb("next")).out;
  assert.match(out, new RegExp(`${total} of ${total + 1} claims are settled[\\s\\S]*the port is 80 here and 81 there`));
  // A corrected place doesn't make it a new claim.
  fs.appendFileSync(p.file(".bigbang/notes/compare.md"), `C${total + 1}: fine [shop:src/index.js#L1] two ports\n`);
  fs.writeFileSync(notes, fs.readFileSync(notes, "utf8").replace("[shop:src/index.js#L1] [guide:guide.md#L2]", "[shop:src/index.js#L2] [guide:guide.md#L2]"));
  assert.equal((await p.bb("check")).code, 0);
});

test("the questions a team asks need an answer", async () => {
  const p = hub({ depth: "quick" });
  fs.mkdirSync(path.join(p.repo, "src/deep/er/still"), { recursive: true });
  fs.writeFileSync(path.join(p.repo, "src/deep/er/still/parcel.js"), "// how long a parcel waits\nexport const parcelDays = 9;\n");
  await runTo(p);
  assert.equal((await p.bb("check")).code, 0);
  const asks = QUESTIONS.replace("## Unknown\n\nNone.", '## Unknown\n\n2. **How long does a parcel wait?** Nobody says. Searched: "parcel days", "parcel waits"');
  writePages(p, asks);
  await p.bb("search", "parcel days");
  assert.match((await p.bb("check")).out, /How long does a parcel wait.*no search for "parcel waits" was run/);
  await p.bb("search", "parcel waits");
  assert.match(await secondLook(p), /parcel\.js#L2\] export const parcelDays = 9;/);
  assert.equal((await p.bb("check")).code, 0);

  const team = async (text) => { write(p.root, { ".bigbang/notes/team-questions.md": text }); return (await p.bb("check")).out; };
  assert.match(await team("Q1: answered operations.md\n"), /no line for Q2, Q3/);
  assert.match(await team(TEAM.replace(/^Q1:.*$/m, "Q1: answered nowhere.md")), /Q1: nowhere\.md doesn't exist/);
  assert.match(await team(TEAM.replace(/^Q1:.*$/m, "Q1: answered")), /Q1: name the page/);
  assert.match(await team(TEAM.replace(/^Q1:.*$/m, 'Q1: open "Who feeds the cat?"')), /Q1: write open/);
  assert.match(await team(TEAM.replace(/^Q1:.*$/m, "Q1: not relevant")), /Q1: say why/);
  assert.match(await team(TEAM.replace(/^Q1:.*$/m, 'Q1: open "How long does a parcel wait?"').replace(/^Q2:.*$/m, "- **Q2**: answered by operations.md and security.md")), /All checks passed/);
});

test("an unknown is put next to the code most likely to answer it, and can't stand without it", async () => {
  const p = hub({ depth: "quick" });
  const other = Array.from({ length: 40 }, (_, i) => `  if (order.step === ${i}) return "step ${i}";`);
  write(p.repo, {
    // The answer: far down in the file, in other words than the question, and no search was run for it.
    "src/shipping/parcel-timer.js": ["import { parcelDays, parcelReturn } from '../types/parcel.js';", "export function step(order) {", ...other, "}", "export function returnParcel(parcel) {", "  if (parcel.age > parcelDays) {", "    return sendBack(parcel);", "  }", "}"],
    "src/types/parcel.js": ["export const parcelDays = 9;", "export const parcelReturn = 'return';", "export const parcelWaits = 'waits';"],
    "src/other/colour.js": "export function paint(colour) { if (colour) return colour; }\n",
  });
  await runTo(p);
  assert.equal((await p.bb("check")).code, 0);
  writePages(p, QUESTIONS.replace("## Unknown\n\nNone.", '## Unknown\n\n2. **When does a parcel that waits too long return?** Nobody says. Searched: "parcel waits", "waiting parcel"'));
  await p.bb("search", "parcel waits", "waiting parcel");
  // Nothing was opened, and that isn't a problem to fix: the second look brings the code.
  assert.match((await p.bb("check")).out, /1 problem to fix:\n  1 open question or statement without a second look/);
  const { out } = await p.bb("next");
  assert.match(out, /Parts of the code most likely to answer it:[\s\S]*\[shop:src\/shipping\/parcel-timer\.js#L\d+-L\d+\][\s\S]*if \(parcel\.age > parcelDays\) \{\n.*return sendBack/);
  assert.ok(!out.includes("colour.js"));
  const id = out.match(/^(R\d+) \(open-questions\.md; unknown\)/m)[1];
  const stands = (text) => write(p.root, { ".bigbang/notes/second-look.md": `${p.read(".bigbang/notes/second-look.md").replace(new RegExp(`^${id}:.*\n`, "gm"), "")}${id}: stands ${text}\n` });
  stands("the readme says nothing about it [shop:README.md#L1]");
  assert.match((await p.bb("next")).out, /Your line: cite one of the parts below, or a file you opened for it/);
  stands("it goes back after some days, but nobody says why nine [shop:src/shipping/parcel-timer.js#L44]");
  assert.match((await p.bb("check")).out, /All checks passed/);
  // With little room, the least likely parts are left out, not cut.
  fs.rmSync(p.file(".bigbang/notes/second-look.md"));
  const small = (await p.bb("next", "--max-chars", "5600")).out;
  assert.ok(Buffer.byteLength(small) <= 5600, `${Buffer.byteLength(small)}`);
  assert.match(small, /sendBack/);
});

test("a path that holds brackets can be cited, planned, opened and left out", async () => {
  const p = hub({ depth: "quick" });
  write(p.repo, { "src/app/[...slug]/page.js": ["export function Page() {", "  return 1;", "}"], "src/app/[[...all]]/page.js": "export function All() { return 2; }\n", "src/app/[id]/page.js": "export function One() { return 3; }\n" });
  await runTo(p);
  const cite = async (text) => { write(p.file("knowledgebase"), { "development.md": page("Development", `${p.cites.join("\n")}\n${text}`) }); return (await p.bb("check")).out; };
  assert.match(await cite("The page returns 1 [shop:src/app/[...slug]/page.js#L2], the other 2 [shop:src/app/[[...all]]/page.js#L1]."), /All checks passed/);
  assert.match(await cite("The page returns 1 [shop:src/app/[...slug]/page.js#L9]."), /page\.js#L9\]/);
  assert.match(await cite("The page returns 1 [shop:src/app/[...slug]/none.js#L1]."), /none\.js#L1\]/);
  assert.match((await p.bb("open", "[shop:src/app/[...slug]/page.js#L1-L2]")).out, /export function Page/);
  assert.match((await p.bb("open", "shop:src/app/[id]")).out + (await p.bb("open", "shop:src/app/[id]/page.js")).out, /export function One/);
  await cite("");
  write(p.root, { ".bigbang/notes/page-plan.md": "components/web.md: [shop:src/app/[...slug]]\n" });
  assert.match((await p.bb("next")).out, /components\/web\.md[\s\S]*shop:src\/app\/\[\.\.\.slug\] \| 1 file \| 1 in part \| Page/);
  assert.ok(glob("src/app/[id]/page.js")("src/app/[id]/page.js") && glob("src/app/[id]")("src/app/[id]/page.js") && glob("src/[ab].js")("src/a.js") && !glob("src/[ab].js")("src/c.js"));
});

test("code that belongs to no component gets its own table, also after /gravity", async () => {
  const p = hub({ depth: "quick" });
  write(p.repo, { "src/orders/cancel.js": "export function cancelOrder(o) { if (o) return o; }\n", "packages/money/round.js": "export function roundMoney(m) { if (m) return m; }\n" });
  await runTo(p);
  write(p.root, { ".bigbang/notes/page-plan.md": "components/orders.md: [shop:src]\n" });
  assert.match((await p.bb("next")).out, /^Page \d+ of \d+: components\/orders\.md/);
  write(p.file("knowledgebase"), { "components/orders.md": page("Orders", "It starts here. [shop:src/index.js#L1-L2]"), "manifest.json": p.read("knowledgebase/manifest.json").replace(/"pages":\s*\[/, '"pages":[{"path":"components/orders.md","title":"Orders"},') });
  for (let i = 0; i < 20 && /^(Page|Second look)/.test((await p.bb("next")).out); i++) await secondLook(p).catch(() => {});
  assert.equal((await p.bb("finish")).code, 0);
  const table = /## Where the other code is\n\nCode that belongs to no component page[\s\S]*\| `shop:packages\/money` \| 1 \| only mapped \| `roundMoney` \|/;
  assert.match(p.read("knowledgebase/architecture.md"), table);
  assert.ok(!p.read("knowledgebase/architecture.md").includes("src/orders") && !p.read("knowledgebase/components/orders.md").includes("packages/money"));
  assert.equal(verifyProject(p.root).status, "verified");

  write(p.repo, { "packages/money/tax.js": "export function addTax(m) { if (m) return m; }\n" });
  p.state({ status: "updating", gravity: { started: "x", summary: "Tax." } });
  p.commit({});
  assert.match([...(await dealWith(p)).shown.values()].join(""), /2 new code files[\s\S]*shop:packages\/money\/tax\.js \(new\)/);
  const g = await p.bb("finish");
  assert.equal(g.code, 0, g.out);
  assert.match(p.read("knowledgebase/architecture.md"), /\| `shop:packages\/money` \| 2 \| only mapped \|/);
  assert.equal(p.read("knowledgebase/architecture.md").match(/## Where the other code is/g).length, 1);
});

test("a page plan that leaves much of the code to no page is sent back", async () => {
  const p = hub({ depth: "quick" });
  const files = (folder, n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`${folder}/part${i}.js`, `export function part${i}(o) { if (o) return o; }\n`]));
  write(p.repo, { ...files("src/orders", 12), ...files("packages/money", 11) });
  await runTo(p);
  const plan = async (text) => { write(p.root, { ".bigbang/notes/page-plan.md": text }); return p.bb("next"); };
  const few = await plan("components/orders.md: [shop:src/index.js] [shop:src/orders/part1.js]\n");
  assert.equal(few.code, 1);
  assert.match(few.out, /24 of the 26 code files of shop belong to no component page: \[shop:packages\/money\] 11, \[shop:src\/orders\] 11, /);
  // Saying "it is something else" about the component's own folder is no way out.
  assert.match((await plan("components/orders.md: [shop:src/index.js]\nother: [shop:src] the rest of the shop\nother: [shop:packages] sums of money\n")).out, /\[shop:src\] holds what components\/orders\.md is about/);
  assert.match((await plan("components/orders.md: [shop:src]\nother: [shop:packages/money]\n")).out, /other: say in a few words what \[shop:packages\/money\] is/);
  assert.match((await plan("components/orders.md: [shop:src]\nother: [shop:packages/money] sums of money, for all services\n")).out, /^Page \d+ of \d+: components\/orders\.md/);
});

test("a fact that a page already has is named so on the next one, and parts stay put", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  await readAll(p); await settleClaims(p);
  const notes = p.file(`.bigbang/notes/shop/${fs.readdirSync(p.file(".bigbang/notes/shop"))[0]}`);
  const long = "The login token of the shop is checked by the gateway before any request reaches it, ".repeat(3);
  fs.appendFileSync(notes, `\n- ${long}and this is the end of it [shop:src/index.js#L1]\n- See the README for the colour of the cat [shop:src/../src/config.js#L1]\n`);
  // A file's name isn't the name of a component.
  write(p.root, { ".bigbang/notes/page-plan.md": "components/shop.md: [shop:src/index.js]\ncomponents/other.md: [shop:README.md]\n" });
  const given = {};
  let changed = false;
  for (let i = 0; i < 60; i++) {
    const { out } = await p.bb("next", "--max-chars", "6000");
    const name = out.match(/^Page \d+ of \d+: (\S+?\.md)/)?.[1];
    if (!name) break;
    given[name] = (given[name] ?? "") + out;
    if (/More notes for this page follow/.test(out)) {
      // Another page changes while the parts are handed out.
      if (!changed) write(p.file("knowledgebase"), { "components/shop.md": page("Shop", "Changed. [shop:src/index.js#L1-L2] [guide:guide.md]") });
      changed = true;
      continue;
    }
    write(p.file("knowledgebase"), { [name]: page(name, "The shop. [shop:src/index.js#L1]") });
  }
  assert.match(given["components/shop.md"], /and this is the end of it/);
  assert.doesNotMatch(given["components/other.md"], /colour of the cat/);
  assert.match(given["security.md"], /Already on components\/\w+\.md\. Link to it[\s\S]*and this is the end of it \[shop:src\/index\.js#L1\]/);
});

test("with several projects, the one that is being worked on is meant", async () => {
  const p = hub();
  write(path.join(p.dir, "projects", "bakery"), { "T0.yaml": "bigbang: 1\nproject: Bakery\nsources:\n  project:\n    bakery: ../../docs\n" });
  assert.match((await p.bb("search", "shop")).out, /which project\? bakery, shop/);
  await p.bb("start", "shop"); p.record();
  assert.match((await p.bb("search", "guide")).out, /found in/);
});

test("no handout is larger than what an AI's tool shows", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  await readAll(p); await settleClaims(p);
  const long = (n, what) => Array.from({ length: n }, (_, i) => `- ${what} ${i} is a detail of the gateway and its login token, ${"x".repeat(120)} [shop:src/index.js#L1]`).join("\n");
  fs.appendFileSync(p.file(".bigbang/notes/shop.md"), "\n" + long(150, "Summary"));
  const notes = p.file(`.bigbang/notes/shop/${fs.readdirSync(p.file(".bigbang/notes/shop"))[0]}`);
  fs.appendFileSync(notes, "\n" + long(300, "Fact") + "\n");
  write(p.root, { ".bigbang/notes/page-plan.md": "components/shop.md: [shop:src]\n" });
  const got = new Map();
  for (let i = 0; i < 90; i++) {
    const { out } = await p.bb("next");
    assert.ok(out.length < 26_000, `${out.length} characters: ${out.slice(0, 60)}`);
    const name = out.match(/^Page \d+ of \d+: (\S+?\.md)/)?.[1];
    if (!name) break;
    got.set(name, (got.get(name) ?? "") + out);
    if (!/More notes for this page follow/.test(out)) write(p.file("knowledgebase"), { [name]: page(name, "The shop.") });
  }
  for (const i of [0, 149]) assert.match(got.get("architecture.md"), new RegExp(`Summary ${i} is`));
  for (const i of [0, 150, 299]) assert.match(got.get("security.md"), new RegExp(`Fact ${i} is`));
});

test("a skip needs a reason, and the reason is on the sources page", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  assert.match((await p.bb("next", "--skip", "guide:security.md")).out, /needs a reason/);
  const first = await p.bb("next", "--skip", "guide:security.md", "--reason", "An archive of old rules, no longer used");
  assert.match(first.out, /^Skipped 1 file: security\.md/);
  takeNotes(p, first.out);
  const { packets } = await readAll(p);
  assert.ok(!packets.join("").includes("guide:security.md"));
  await settleClaims(p); await finishWriting(p);
  const r = await p.bb("finish");
  assert.equal(r.code, 0, r.out);
  assert.match(p.read("knowledgebase/sources.md"), /An archive of old rules, no longer used: `guide\/security\.md`/);
  assert.match(r.out, /1 skipped with a reason/);
});

test("a finished run has a receipt that catches changes made behind its back", async () => {
  const p = hub({ html: true });
  await runTo(p);
  assert.match((await p.bb("finish")).out, /html\/index\.html: doesn't exist/);
  assert.equal((await p.bb("check")).code, 0);
  const html = () => { for (const f of REQUIRED_PAGES) write(p.file("knowledgebase/html"), { [f.replace(".md", ".html")]: `<script>${p.read(`knowledgebase/${f}`)}</script>` }); };
  html();
  const done = await p.bb("finish");
  assert.equal(done.code, 0, done.out);
  const state = JSON.parse(p.read(".bigbang/state.json"));
  assert.equal(state.status, "complete");
  assert.ok(state.sources.shop.files_read >= 6);
  const { hash } = JSON.parse(p.read("knowledgebase/manifest.json")).pages[0];
  assert.match(hash, /^sha256:/);
  assert.equal(verifyProject(p.root).status, "verified");

  const keep = Object.fromEntries(["knowledgebase/overview.md", ".bigbang/run.json", ".bigbang/state.json", ".bigbang/T0.last.yaml"].map((f) => [f, p.read(f)]));
  const restore = () => write(p.root, keep);
  // A note added by hand is fine, and named.
  fs.appendFileSync(p.file("knowledgebase/overview.md"), "<!-- human -->\nA note.\n<!-- /human -->\n");
  assert.deepEqual([verifyProject(p.root).status, verifyProject(p.root).edited], ["verified", ["overview.md"]]);
  fs.appendFileSync(p.file("knowledgebase/overview.md"), "[gone](gone.md)\n");
  assert.equal(verifyProject(p.root).status, "failed");
  restore();
  write(p.root, { ".bigbang/run.json": keep[".bigbang/run.json"].replace(/"read": \d+/, '"read": 999') });
  assert.match(verifyProject(p.root).problems[0], /changed by hand/);
  restore();
  write(p.root, { ".bigbang/state.json": keep[".bigbang/state.json"].replace(/"finished": "[^"]+",\n {2}"t0_hash"/, '"finished": "2030-01-01T00:00:00Z",\n  "t0_hash"') });
  assert.match(verifyProject(p.root).problems[0], /without bigbang's finish command/);
  restore();
  fs.rmSync(p.file(".bigbang/run.json"));
  assert.equal(verifyProject(p.root).status, "none");
});

test("a source that failed must be named under Not read", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  const state = JSON.parse(p.read(".bigbang/state.json"));
  state.sources.guide = { section: "docs", kind: "local", status: "failed", reason: "no access" };
  write(p.root, { ".bigbang/state.json": JSON.stringify(state) });
  await readAll(p); await settleClaims(p);
  await finishWriting(p, QUESTIONS.replace("[guide:guide.md#L3]", "[shop:README.md#L3]"));
  assert.match((await p.bb("finish")).out, /"Not read" is empty, but not everything was read: source guide failed \(no access\)/);
  writePages(p, QUESTIONS.replace("[guide:guide.md#L3]", "[shop:README.md#L3]").replace("## Not read\n\nNone.", "## Not read\n\n2. The guide: no access."));
  await secondLook(p);
  const r = await p.bb("finish");
  assert.equal(r.code, 0, r.out);
});

test("a gravity run is checked on the pages it wrote, and keeps the reading record", async () => {
  const p = await finished();
  const before = JSON.parse(p.read(".bigbang/run.json"));
  p.state({ status: "updating", gravity: { started: "x", summary: "The shop starts faster." } });
  p.commit({ "src/index.js": ["import http from 'node:http';", "http.createServer().listen(9090); // no TLS"] });
  assert.match((await p.bb("finish")).out, /the changes haven't been looked at yet/);
  await dealWith(p, (f) => (f === "overview.md" ? void write(p.file("knowledgebase"), { [f]: page("Overview", "[shop:src/index.js#L50]") }) : "it says nothing about the port"));
  const bad = await p.bb("finish");
  assert.equal(bad.code, 1);
  assert.match(bad.out, /1 problem to fix:\n {2}overview\.md/);
  write(p.file("knowledgebase"), { "overview.md": page("Overview", "[shop:src/index.js#L1]") });
  const r = await p.bb("finish");
  assert.equal(r.code, 0, r.out);
  const after = JSON.parse(p.read(".bigbang/run.json"));
  assert.equal(after.run, "gravity");
  assert.deepEqual(after.reading, before.reading);
  const done = JSON.parse(p.read(".bigbang/state.json"));
  assert.equal(done.gravity, undefined);
  assert.deepEqual(done.history.map((h) => [h.run, h.summary]), [["bigbang", "Knowledge base created from 3 sources."], ["gravity", "The shop starts faster."]]);
  assert.equal(verifyProject(p.root).status, "verified");
});

test("lines are followed from the old version of a file to the new one", () => {
  const old = ["import a", "", "const limit = 14;", "function cancel(order) {", "  if (order.sent) return false;", "  return true;", "}", "const last = 1;"];
  // Two lines more at the top.
  const above = [{ o: 1, oc: 0, n: 2, nc: 2 }];
  assert.deepEqual(mapRange(above, 1, 1), { from: 1, to: 1, same: true, gone: false });
  assert.deepEqual(mapRange(above, 3, 7), { from: 5, to: 9, same: true, gone: false });
  assert.equal(mapRange(above, 1, 3).same, false);
  // Line 3 changed, line 6 is gone.
  const both = [{ o: 3, oc: 1, n: 3, nc: 1 }, { o: 6, oc: 1, n: 5, nc: 0 }];
  assert.deepEqual([mapRange(both, 3, 3), mapRange(both, 8, 8)].map((r) => [r.from, r.to, r.same]), [[3, 3, false], [7, 7, true]]);
  assert.equal(mapRange(both, 6, 6).gone, true);
  const at = (hunks, now, from, to) => { const r = follow({ hunks, old, now }, from, to); return `${r.state} ${r.from}-${r.to}`; };
  const changed = [...old]; changed[2] = "const limit = 30;";
  assert.equal(at([{ o: 3, oc: 1, n: 3, nc: 1 }], changed, 3, 3), "changed 3-3");
  // A line that was added right above it is in the same block for Git.
  const next = [...old.slice(0, 2), "// Agreed with support.", "const limit = 30;", ...old.slice(3)];
  assert.equal(at([{ o: 3, oc: 1, n: 3, nc: 2 }], next, 3, 3), "changed 4-4");
  // Only the indentation is new.
  const indented = [...old]; indented[4] = "      if (order.sent) return false;";
  assert.equal(at([{ o: 5, oc: 1, n: 5, nc: 1 }], indented, 4, 5), "same 4-5");
  // The function moved below the last line.
  const moved = [...old.slice(0, 3), old[7], ...old.slice(3, 7)];
  assert.equal(at([{ o: 4, oc: 4, n: 3, nc: 0 }, { o: 8, oc: 0, n: 5, nc: 4 }], moved, 4, 7), "same 5-8");
  // One line became forty: which of them says it now isn't for the script to guess.
  const rewritten = [...old.slice(0, 2), ...Array.from({ length: 40 }, (_, i) => `rule ${i}`), ...old.slice(3)];
  assert.equal(at([{ o: 3, oc: 1, n: 3, nc: 40 }], rewritten, 3, 3), "gone 3-3");
  // Another text took the place of the function.
  const replaced = [...old.slice(0, 3), "// Orders are final.", "import b", old[7]];
  assert.equal(at([{ o: 4, oc: 4, n: 4, nc: 2 }], replaced, 5, 6), "gone 5-6");
  assert.equal(follow({ hunks: null, old: null, now: old }, 3, 3).state, "unknown");
});

test("citations are changed in the text only, not in code, notes from people or the script's tables", () => {
  const keep = ["<!-- human -->\nWe checked [shop:a.js#L1]\n<!-- /human -->", "`[shop:a.js#L1]`", "```\n[shop:a.js#L1]\n```", "<!-- bigbang:code -->\n[shop:a.js#L1]\n<!-- /bigbang:code -->", "[T0:project.name] [a:b](c.md)"].join("\n");
  assert.equal(mapCitations(`One [shop:a.js#L1].\n${keep}\nTwo [shop:a/[id].js#L1]`, (c) => (c.id === "shop" ? `[shop:${c.path}#L9]` : null)), `One [shop:a.js#L9].\n${keep}\nTwo [shop:a/[id].js#L9]`);
});

test("/gravity: the script finds the changes, corrects moved lines, and hands out the affected pages", async () => {
  const p = await finished();
  // finish wrote what this run compares with.
  const cites = JSON.parse(p.read(".bigbang/provenance.json"))["platforms.md"];
  assert.deepEqual(cites.map((c) => c.path).sort(), ["docs/old.md", "src/index.js", "src/rules.js"]);
  assert.match(cites[0].hash, /^sha256:[0-9a-f]{64}$/);
  assert.match((await p.bb("changes")).out, /nothing in the sources that were compared\nNo changes: shop, app, guide\n\nPages to look at: 0 of 14/);
  const htmlOf = (f) => ({ [f.replace(/\.md$/, ".html")]: `<script type="text/markdown">${p.read(`knowledgebase/${f}`)}</script>\n` });
  write(p.root, { "T0.yaml": p.read("T0.yaml").replace("html: false", "html: true") });
  for (const f of REQUIRED_PAGES) write(p.file("knowledgebase/html"), htmlOf(f));

  // The new version: two lines more at the top, another limit, a page of the docs gone and one new.
  const now = ["// Rules for orders.", "// Agreed with the support team.", "import { log } from './log.js';", "export const RETURN_DAYS = 30;", ...RULES.slice(2)];
  const head = p.commit({ "src/rules.js": now, "docs/old.md": null, "docs/gifts.md": ["# Gift cards", "", "Gift cards never expire.", `password: ${PASSWORD}`], "src/log.js": "export const log = 1;\n" });
  const all = () => JSON.stringify(fs.readdirSync(p.root, { recursive: true }).filter((f) => fs.statSync(p.file(f)).isFile()).map((f) => [f, p.read(f)]));
  const before = all();
  const plan = await p.bb("changes");
  assert.equal(all(), before, "changes writes nothing");
  assert.match(plan.out, /shop: [0-9a-f]{7} → [0-9a-f]{7}, 4 files \(2 new, 1 gone\)/);
  assert.match(plan.out, /platforms\.md: 2 citations of changed lines or files/);
  assert.match(plan.out, /overview\.md: .*new file shop:docs\/gifts\.md/);
  assert.match(plan.out, /Citations whose lines only moved: \d+\./);
  assert.ok(!/operations\.md:/.test(plan.out), "a page whose lines only moved needs nobody");

  p.state({ status: "updating", gravity: { started: "x", summary: "Books can be returned for 30 days." } });
  const first = (await p.bb("next")).out;
  assert.match(first, /^\d+ citations? whose lines only moved ha(s|ve) the right line numbers again\.\nPage 1 of/);
  const operations = p.read("knowledgebase/operations.md");
  assert.match(operations, /ship for free\. \[shop:src\/rules\.js#L10-L12\]/);
  assert.ok(operations.includes(NOTE), "notes from people stay as they are");
  assert.ok(p.read("knowledgebase/html/operations.html").includes("#L10-L12]"));
  assert.match(p.read("knowledgebase/changelog.md"), /14 days \[shop:src\/rules\.js\], shipping is free above 50 \[shop:src\/rules\.js#L11\], see `shop:docs\/old\.md`\./);
  assert.ok(p.read("knowledgebase/sources.md").includes(`\`${head}\` | ${head.slice(0, 7)} |`));
  // Going on later doesn't move the lines twice.
  assert.equal((await p.bb("next", "--again")).code, 0);
  assert.equal(p.read("knowledgebase/operations.md"), operations);

  const change = (f, ...pairs) => write(p.file("knowledgebase"), { [f]: pairs.reduce((text, [a, b]) => text.replace(a, b), p.read(`knowledgebase/${f}`)) });
  const deal = (f) => {
    if (f === "platforms.md") return void change(f, ["14 days", "30 days"], [/ The old shop closes.*\]/, ""]);
    if (f === "development.md") return void change(f, [/^.*shop:docs\/old\.md.*$/gm, ""]);
    return "it says nothing about this";
  };
  const started = first.match(/^Page 1 of \d+: (\S+)/m)[1];
  const why = deal(started);
  if (why) write(p.root, { ".bigbang/notes/still-right.md": `${started}: ${why}\n` });
  const { shown, out } = await dealWith(p, deal);
  const given = first + [...shown.values()].join("");
  assert.match(given, /\* The old shop closes in June\.\n {2}\[shop:docs\/old\.md#L3\] This file is gone\.\n {4}- 3\tThe old shop closes in June\./);
  assert.match(given, /\* Books can be returned for 14 days\.\n {2}\[shop:src\/rules\.js#L4\] These lines changed\.\n {4}- 2\t.*= 14;\n {4}\+ 4\t.*= 30;/);
  assert.match(given, /New file: shop:docs\/gifts\.md\n[\s\S]*Gift cards never expire\.\n.*\[REDACTED/);
  assert.ok(!given.includes(PASSWORD));
  assert.match(out, /pages that the changed files affect are done: 2 pages updated, \d+ still right/);
  // The pages that changed need new HTML pages; the ones whose numbers were corrected have them.
  const html = await p.bb("finish");
  assert.match(html.out, /operations\.md: \[shop:src\/rules\.js#L9\]: those lines are empty\. Somebody's own note says so: don't change it, tell the user/);
  assert.match(html.out, /2 problems to fix:\n {2}html\/development\.html.*\n {2}html\/platforms\.html/);
  write(p.file("knowledgebase/html"), { ...htmlOf("platforms.md"), ...htmlOf("development.md") });
  const end = await p.bb("finish");
  assert.equal(end.code, 0, end.out);
  assert.match(end.out, /Updated: 2 pages\. Line numbers corrected in \d+ citations?[\s\S]*Looked at and left as they are:[\s\S]*overview\.md: it says nothing about this/);
  const state = JSON.parse(p.read(".bigbang/state.json"));
  assert.deepEqual([state.sources.shop.revision, state.history.at(-1).pages, state.gravity], [head, 2, undefined]);
  assert.ok(!fs.existsSync(p.file(".bigbang/update.json")));
  assert.equal(verifyProject(p.root).status, "verified");

  // An AI that writes the new revision too early doesn't hide a change.
  const third = p.commit({ "src/rules.js": ["// One more line.", ...now] });
  p.state({ ...updating, sources: { ...state.sources, shop: { ...state.sources.shop, revision: third } } });
  await dealWith(p);
  assert.match(p.read("knowledgebase/operations.md"), /#L11-L13\]/);
});

test("/gravity: folders and components that come and go, and libraries the project shares", () => {
  const source = (id, was, list, shared = false) => {
    const file = (state) => (f) => ({ id, was: f, path: f, state, hunks: null, kind: classify(f, []), texts: () => ({ hunks: null, now: state === "added" ? ["new"] : null, old: null }) });
    return { id, shared, from: "a", to: "b", was, list, files: [...list.filter((f) => !was.includes(f)).map(file("added")), ...was.filter((f) => !list.includes(f)).map(file("deleted"))] };
  };
  const pages = new Map(Object.entries({
    "components/cart.md": "The cart. [shop:cart/main.js]", "components/mail.md": "Sends mails. [shop:mail/main.js#L3]",
    "architecture.md": "The services are all here. [shop:.] Handlers: [shop:cart/handlers]", "overview.md": "Text.", "platforms.md": "The log format. [log:docs/format.md#L2]", "glossary.md": "Words.",
  }).map(([page, text]) => [page, { text }]));
  const shop = source("shop", ["cart/main.js", "cart/package.json", "cart/handlers/add.js", "mail/main.js", "mail/package.json"], ["cart/main.js", "cart/package.json", "cart/handlers/add.js", "cart/handlers/gift.js", "pay/main.js", "pay/package.json"]);
  const log = source("log", ["docs/format.md", "docs/a.md"], ["docs/b.md", "docs/c.md"], true);
  const planned = [{ page: "components/cart.md", places: [{ id: "shop", path: "cart" }] }, { page: "components/mail.md", places: [{ id: "shop", path: "mail" }] }];
  const { affected } = affectedPages({ compared: [shop, log], pages, planned, ids: new Set(["shop", "log"]) });
  const of = (page) => { const a = affected.find((x) => x.page === page); return a ? [...a.reasons, ...a.show].join("\n") : null; };
  assert.match(of("architecture.md"), /\[shop:\.\] The folder changed\. New: pay\. Gone: mail\./);
  assert.match(of("architecture.md"), /\[shop:cart\/handlers\] The folder changed\. New: gift\.js\./);
  assert.match(of("architecture.md"), /New folder that builds something: shop:pay\. If it is a component, it needs a page of its own\./);
  assert.match(of("components/mail.md"), /its folder is gone[\s\S]*\[shop:mail\/main\.js#L3\] This file is gone\.[\s\S]*Delete the page if nothing took its place/);
  // Of the library, only what a page says about it counts.
  assert.match(of("platforms.md"), /\[log:docs\/format\.md#L2\] This file is gone/);
  assert.ok(!affected.some((a) => /docs\/[abc]\.md/.test([...a.reasons, ...a.show].join(""))));
  assert.equal(of("glossary.md"), null);
  // A source that left the project.
  const left = affectedPages({ compared: [], pages, planned, ids: new Set(["shop"]) }).affected;
  assert.deepEqual(left.map((a) => a.page), ["platforms.md"]);
  assert.match(left[0].show.join(""), /This source is no longer part of the project/);
});

test("/gravity ends only when every affected page was looked at, and lost lines are cited anew", async () => {
  const p = await finished();
  p.commit({ "src/rules.js": RULES.slice(0, 7) });
  p.state(updating);
  const { out } = await p.bb("next");
  assert.match(out, /^Page 1 of \d+: operations\.md\nWhy: 1 citation of changed lines or files[\s\S]*\* Orders above 50 ship for free\.\n {2}\[shop:src\/rules\.js#L8-L10-gone\] These lines are gone\.\n {4}- 8\texport function shippingCosts/);
  // Not updated, and no reason either.
  const again = await p.bb("next");
  assert.equal(again.code, 1);
  assert.match(again.out, /operations\.md is still as it was: update it, or add a line to .*still-right\.md/);
  assert.match((await p.bb("finish")).out, /1 page that the changes affect is still open: operations\.md/);
  // A reason doesn't help when the lines are gone.
  write(p.root, { ".bigbang/notes/still-right.md": "- `operations.md`: the shop still ships its orders\n" });
  await dealWith(p);
  assert.match((await p.bb("finish")).out, /1 problem to fix:\n {2}operations\.md: \[shop:src\/rules\.js#L8-L10-gone\]: these lines are gone\. Cite what says so now/);
  write(p.file("knowledgebase"), { "operations.md": page("operations", "The shop starts here. [shop:src/index.js#L1-L2]") });
  const end = await p.bb("finish");
  assert.equal(end.code, 0, end.out);
});

test("the last handout counts only when its code comes back", async () => {
  const p = await finished();
  p.commit({ "src/rules.js": RULES.slice(0, 7) });
  p.state(updating);
  await p.bb("next");
  write(p.file("knowledgebase"), { "operations.md": page("operations", "The shop starts here. [shop:src/index.js#L1-L2]") });
  assert.match((await p.bb("finish")).out, /1 page that the changes affect is still open: operations\.md\. Run: .* next/);
  assert.match((await p.bb("next")).out, /^All 1 page that the changed files affect are done: 1 page updated/);
  const end = await p.bb("finish");
  assert.equal(end.code, 0, end.out);
});

test("/gravity keeps a page that somebody edited by hand, and says so", async () => {
  const p = await finished();
  const hash = () => JSON.parse(p.read("knowledgebase/manifest.json")).pages.find((x) => x.path === "platforms.md").hash;
  const was = hash();
  fs.appendFileSync(p.file("knowledgebase/platforms.md"), "\nKim adds: shipping is free above 50 [shop:src/rules.js#L9], call the warehouse first.\n");
  p.commit({ "src/rules.js": ["// New.", RULES[0], "export const RETURN_DAYS = 30;", ...RULES.slice(2)] });
  assert.match((await p.bb("changes")).out, /Edited by hand since the last run: platforms\.md/);
  p.state(updating);
  const { shown } = await dealWith(p, () => "edited by hand, the team decides");
  assert.match(shown.get("platforms.md"), /SOMEBODY EDITED THIS PAGE BY HAND/);
  assert.equal((await p.bb("finish")).code, 0);
  assert.match(p.read("knowledgebase/platforms.md"), /Kim adds: shipping is free above 50 \[shop:src\/rules\.js#L10\]/);
  assert.equal(hash(), was, "the next run still sees the edit");
});

test("/gravity asks for what wasn't fetched, and goes on without it only with a reason", async () => {
  const p = await finished();
  p.state(updating);
  const old = new Date(Date.now() - 3_600_000);
  for (const f of ["HEAD", "FETCH_HEAD"]) fs.utimesSync(path.join(p.repo, ".git", f), old, old);
  const stop = await p.bb("next");
  assert.equal(stop.code, 1);
  assert.match(stop.out, /Not fetched since the last run[\s\S]*git -C ".*shop@main" fetch --depth 1 origin HEAD\n {2}git -C ".*shop@main" checkout --quiet --detach FETCH_HEAD/);
  assert.ok(!fs.existsSync(p.file(".bigbang/update.json")));
  assert.match((await p.bb("next", "--reason", "no access today")).out, /The changed files affect no page/);
  const end = await p.bb("finish");
  assert.equal(end.code, 0);
  assert.match(end.out, /not compared, so nobody knows whether they changed: shop \(no access today\)/);
});

test("/gravity doesn't take a failed checkout for an unchanged source", async () => {
  const p = await finished();
  const last = JSON.parse(p.read(".bigbang/state.json")).sources.shop.revision;
  // The new version was fetched, but the files here are still the old ones.
  write(p.repo, { ".git/FETCH_HEAD": `${"a".repeat(40)}\t\tbranch 'main' of https://example.com/shop\n` });
  const { out } = await p.bb("changes");
  assert.match(out, /^Fetched, but the checkout failed or never ran[^\n]*\n {2}git -C ".*shop@main" checkout --quiet --detach FETCH_HEAD\nThen run changes again\./);
  assert.match(out, /No changes: app, guide\n/);
  p.state(updating);
  assert.equal((await p.bb("next")).code, 1);
  // Fetched, and nothing was new.
  write(p.repo, { ".git/FETCH_HEAD": `${last}\t\tbranch 'main' of https://example.com/shop\n` });
  assert.match((await p.bb("next")).out, /^The changed files affect no page/);
});

test("/gravity hands out changed code that no page cites with the changelog, and knows a component by its folder", async () => {
  const p = await finished();
  // From before the page plan had to name whole folders: one file, while the manifest has the folder.
  const map = p.read(".bigbang/code-map.jsonl").split("\n");
  map[0] = JSON.stringify({ ...JSON.parse(map[0]), pages: { "components/shop.md": ["shop:src/index.js"] } });
  write(p.root, { ".bigbang/code-map.jsonl": map.join("\n") });
  write(p.file("knowledgebase"), { "components/shop.md": page("Shop", "It starts here. [shop:src/index.js#L1-L2]") });
  const manifest = JSON.parse(p.read("knowledgebase/manifest.json"));
  manifest.pages.push({ path: "components/shop.md", title: "Shop", hash: lfHash(p.file("knowledgebase/components/shop.md")), component: { source: "shop", path: "src" } });
  manifest.sources = [{ id: "shop", section: "project", revision: "old", status: "read" }];
  write(p.file("knowledgebase"), { "manifest.json": JSON.stringify(manifest) });
  const head = p.commit({ "src/gifts.js": ["export function giftCard(sum) {", "  if (sum > 100) throw new Error('too much');", "  return sum;", "}"], "src/rules.js": RULES.map((l, i) => (i === 4 ? "  return order.age < RETURN_DAYS;" : l)) });
  assert.match((await p.bb("changes")).out, /components\/shop\.md: 1 new code file\n[\s\S]*changelog\.md: changes in 2 code files that no page cites/);
  p.state(updating);
  const { shown } = await dealWith(p);
  assert.match(shown.get("changelog.md"), /New file: shop:src\/gifts\.js\n[\s\S]*\+ 2\t {2}if \(sum > 100\)/);
  // Pages cite this file, but not the line that changed.
  assert.match(shown.get("changelog.md"), /Changed file: shop:src\/rules\.js\n {4}- 5\t.*<= RETURN_DAYS;\n {4}\+ 5\t.*< RETURN_DAYS;/);
  const end = await p.bb("finish");
  assert.equal(end.code, 0, end.out);
  assert.match(p.read("knowledgebase/components/shop.md"), /\| `shop:src` \| \d+ \|/);
  assert.equal(JSON.parse(p.read("knowledgebase/manifest.json")).sources.find((s) => s.id === "shop").revision, head);
});

test("/gravity follows a folder without Git by its hashes, and work that isn't committed", async () => {
  const p = await finished();
  write(path.join(p.dir, "my-app"), { "src/rules.js": ["// New.", ...RULES], "src/limits.js": ["// Limits.", "export const MAX_BOOKS = 40;"], "docs/new.md": "# New\n\nNot in Git yet.\n" });
  write(path.join(p.dir, "docs"), { "guide.md": DOCS["guide.md"].map((l) => l.replace("wss:", "ws:")), "faq.md": Array.from({ length: 300 }, (_, i) => `Question ${i}: ${"how do I pay for this book? ".repeat(8)}`) });
  const plan = await p.bb("changes");
  assert.match(plan.out, /app: [0-9a-f]{7} with uncommitted changes → [0-9a-f]{7} with uncommitted changes, 3 files \(1 new, 0 gone\)/);
  assert.match(plan.out, /guide: other files → other files, 2 files \(1 new, 0 gone\)/);
  p.state(updating);
  const { shown } = await dealWith(p, (f) => (f === "decisions.md" ? void write(p.file("knowledgebase"), { [f]: p.read(`knowledgebase/${f}`).replace("At most 25", "At most 40") }) : "it says nothing about this"));
  assert.match([...shown.values()].join(""), /, part 1 of 2[\s\S]*More for this page follows[\s\S]*, part 2 of 2/);
  assert.match(p.read("knowledgebase/decisions.md"), /above 50\. \[app:src\/rules\.js#L10\]/);
  // The old text was never in Git: the citation is looked at, not moved.
  assert.match(shown.get("decisions.md"), /\* At most 25 books\.\n {2}\[app:src\/limits\.js#L2\] The file changed, and which lines isn't known\. The cited lines now:\n {4} {2}2\t.*40/);
  assert.match(shown.get("decisions.md"), /\[guide:guide\.md#L3\] The file changed, and which lines isn't known/);
  const end = await p.bb("finish");
  assert.equal(end.code, 0, end.out);
  assert.ok(JSON.parse(p.read(".bigbang/inventory/guide.json")).files["faq.md"]);
  assert.match((await p.bb("changes")).out, /nothing in the sources that were compared/);
});

test("/gravity without the old commit compares whole files, and says how to get it", async () => {
  const p = await finished();
  p.commit({ "src/rules.js": ["// New.", ...RULES], "docs/new.md": "# New\n" });
  const other = "a".repeat(40);
  const receipt = JSON.parse(p.read(".bigbang/run.json"));
  write(p.root, { ".bigbang/run.json": JSON.stringify({ ...receipt, revisions: { ...receipt.revisions, shop: other } }) });
  const plan = await p.bb("changes");
  assert.match(plan.out, new RegExp(`The old version isn't here[\\s\\S]*git -C ".*shop@main" fetch --depth 1 origin ${other}`));
  assert.match(plan.out, /2 files \(1 new, 0 gone\)[\s\S]*operations\.md: 1 citation of changed lines or files/);
});

test("open shows a part of a file, and nothing outside the source", async () => {
  const p = hub();
  await p.bb("start", "shop"); p.record();
  assert.match((await p.bb("open", "shop:src/index.js#L2-L2")).out, /^--- shop:src\/index\.js#L2-L2 of 2 ---\n2\thttp/);
  assert.match((await p.bb("open", "shop:src")).out, /is a folder with 3 files/);
  for (const f of ["shop:.env", "shop:keys/server.pem", "shop:../../../../docs/guide.md", "guide:../projects/shop/T0.yaml"]) {
    const r = await p.bb("open", f);
    assert.equal(r.code, 1, f);
    assert.match(r.out, /has no readable file/);
  }
});

test("links that lead out of a source aren't followed", (t) => {
  const dir = path.join(work, "links");
  write(dir, { "in/a.md": "a", "in/real.md": "real", "out/b.md": "secret" });
  try { fs.symlinkSync(path.join(dir, "out", "b.md"), path.join(dir, "in", "b.md")); } catch { return t.skip("no right to create links here"); }
  fs.symlinkSync(path.join(dir, "in", "real.md"), path.join(dir, "in", "c.md"));
  assert.deepEqual(sortFiles({ dir: path.join(dir, "in"), kind: "local", section: "docs" }, {}).files.map((f) => f.path), ["a.md", "c.md", "real.md"]);
});

test("redaction hides values, not names, code or placeholders", async () => {
  const cases = JSON.parse(fs.readFileSync(path.join(REPO, "scripts", "redact_cases.json"), "utf8"));
  const line = (l) => [].concat(l).join("");
  for (const l of cases.hidden.map(line)) assert.match(redactLines([l])[0], /\[REDACTED:/, l);
  for (const l of cases.kept.map(line)) assert.equal(redactLines([l])[0], l);
  assert.deepEqual(redactLines(["a", "-----BEGIN RSA PRIVATE KEY-----", "abc", "-----END RSA PRIVATE KEY-----", "b"]), ["a", "[REDACTED:private-key]", "[REDACTED:private-key]", "[REDACTED:private-key]", "b"]);
});

test("credentials: programs that handle them are read, files that hold them aren't", async () => {
  const cases = JSON.parse(fs.readFileSync(path.join(REPO, "scripts", "exclude_cases.json"), "utf8"));
  for (const f of cases.hidden) assert.equal(isExcluded(f), true, f);
  for (const f of cases.readable) assert.equal(isExcluded(f), false, f);
  // A folder with that name is walked into, also outside Git.
  const dir = path.join(work, "credentials-rule");
  write(dir, { "src/credentials/service.ts": "export class CredentialsService {}", "src/credentials/credentials.json": PASSWORD, "credentials/prod.json": PASSWORD, "credentials/readme.ts": "x" });
  assert.deepEqual(sortFiles({ dir, kind: "local", section: "project" }, {}).files.map((f) => f.path).sort(), ["credentials/readme.ts", "src/credentials/service.ts"]);
});

test("the code map names what a file defines, in each language", () => {
  const names = (file, ...lines) => (outline(lines.join("\n"), file).names ?? []).join(" ");
  assert.equal(names("a.ts", "import x from 'y';", "export class Orders {", "  constructor() {}", "  async cancel(id: string): Promise<void> {", "    if (id) {", "    }", "  }", "}", "export const LIMIT = 3;", "const helper = (a) => a;"), "Orders:2 cancel:4 LIMIT:9 helper:10");
  assert.equal(names("b.ts", "import {", "  type Imported,", "  type Other as Renamed,", "} from './x';", "export { type Again } from './y';", "export type Own<T> = T | null;", "type Plain =", "  | 'a';"), "Own:6 Plain:7");
  assert.equal(names("a.py", "class Orders:", "    def cancel(self):", "        pass", "async def main_loop():"), "Orders:1 cancel:2 main_loop:4");
  assert.equal(names("a.go", "type Store struct {", "func (s *Store) Get(id string) error {", "func NewStore() *Store {"), "Store:1 Get:2 NewStore:3");
  assert.equal(names("A.java", "public class Orders extends Base {", "  private final int x = 1;", "  public List<Order> findAll(String id) {", "    return repo.load(id);"), "Orders:1 findAll:3");
  assert.equal(names("A.kt", "data class Order(val id: String)", "suspend fun cancel(id: String) {"), "Order:1 cancel:2");
  assert.equal(names("A.cs", "public sealed class Orders : Base", "    public async Task<Order> GetOrder(string id)"), "Orders:1 GetOrder:2");
  assert.equal(names("a.rb", "module Shop", "  class Orders", "    def cancel!"), "Shop:1 Orders:2 cancel!:3");
  assert.equal(names("a.php", "final class Orders", "    public function cancel(string $id): void"), "Orders:1 cancel:2");
  assert.equal(names("a.rs", "pub struct Order {", "pub async fn cancel(id: u32) {"), "Order:1 cancel:2");
  assert.equal(names("a.sql", "CREATE OR REPLACE FUNCTION refresh_totals() RETURNS void"), "refresh_totals:1");
  const o = outline(["// Copyright 2026 Example", "", "/** Decides when an order may be cancelled. More text. */", "@Controller('orders')", "export class Orders {", "  @Get('/:id')", "  one() {", "    const url = process.env.ORDERS_URL;", `    const password = "${PASSWORD}";`, "    router.post('/orders/cancel', x);", "    cache.get('orders');", "    if (url) return url;"].join("\n"), "orders.ts");
  assert.equal(o.about, "Decides when an order may be cancelled.");
  assert.deepEqual([o.routes, o.env, o.logic], [["GET /:id:6", "POST /orders/cancel:10"], ["ORDERS_URL"], 2]);
  assert.ok(!JSON.stringify(o).includes(PASSWORD));
  assert.deepEqual(outline("CREATE TABLE IF NOT EXISTS orders (id int);", "a.sql").tables, ["orders"]);
  assert.deepEqual(outline("whatever it is", "a.zig"), { lines: 1 });
});

test("a table of code has at most 30 rows and still counts every file", async () => {
  const { areaRows } = await lib("codemap.mjs");
  const file = (path, logic) => ({ id: "shop", path, component: "", kind: "code", logic, names: ["x:1"], uses: 0 });
  const files = [...Array.from({ length: 45 }, (_, i) => [1, 2, 3, 4].map((n) => file(`packages/types/src/t${i}/f${n}.ts`, 0))), ...Array.from({ length: 12 }, (_, i) => [1, 2, 3, 4].map((n) => file(`packages/core/src/m${i}/f${n}.ts`, 50 + i)))].flat();
  const rows = areaRows({ map: { files }, states: new Map(), belongs: () => true });
  assert.ok(rows.length <= 30, `${rows.length} rows`);
  assert.equal(rows.reduce((n, r) => n + r.files, 0), files.length);
  // What decides something keeps its own row, the types are put together.
  for (let i = 0; i < 12; i++) assert.ok(rows.some((r) => r.area === `shop:packages/core/src/m${i}`), `m${i}`);
  assert.ok(rows.some((r) => r.area.startsWith("shop:packages/types")));
});

test("key code: a small project is read completely, in a large one every component gets some", () => {
  const make = (name, files) => { const dir = path.join(work, name); write(dir, files); return { id: name, dir, root: dir, kind: "local", section: "project", revision: "1" }; };
  const plan = (s, t0 = {}) => {
    const r = sortFiles(s, t0);
    const p = { sources: { [s.id]: { section: s.section, depth: r.depth, chosen: r.chosen, files: r.files } } };
    const map = buildMap([s], t0);
    markKeyCode({ plan: p, map, planned: new Set([s.id]) });
    return { key: r.files.filter((f) => f.key), must: r.files.filter((f) => f.must).map((f) => f.path), map };
  };
  const logic = (n) => Array.from({ length: n }, (_, i) => `  if (x === ${i}) return rules.check(${i}); // ${"a rule ".repeat(12)}`).join("\n");
  const small = make("small", { "package.json": "{}", "src/a.js": logic(3), "src/b.js": "export const b = 1;", "test/a.test.js": "test('x')" });
  assert.deepEqual(plan(small).must.sort(), ["package.json", "src/a.js", "src/b.js"]);
  assert.deepEqual(plan(small, { knowledgebase: { depth: "quick" } }).key, []);

  const files = { "package.json": "{}" };
  for (const c of ["orders", "stock", "mail"]) {
    files[`services/${c}/package.json`] = "{}";
    for (let i = 0; i < (c === "orders" ? 40 : 8); i++) files[`services/${c}/src/part${i % 5}/file${i}.js`] = `import { ${c}1 } from "./x";\nexport function ${c}${i}(x) {\n${logic(60 + i)}\n}\n`;
    files[`services/${c}/src/types.js`] = Array.from({ length: 300 }, (_, i) => `export const type${c}${i} = "${i}";`).join("\n");
  }
  files["services/mail/src/copy/file1.js"] = files["services/mail/src/part1/file1.js"];
  const { key, map } = plan(make("large", files));
  const of = (c) => key.filter((f) => f.path.startsWith(`services/${c}/`));
  for (const c of ["orders", "stock", "mail"]) assert.ok(of(c).length >= 1, c);
  assert.ok(of("orders").length >= of("mail").length);
  assert.ok(key.reduce((n, f) => n + f.size, 0) <= 216_000);
  assert.ok(!key.some((f) => /types\.js$/.test(f.path)));
  const area = areasOf(map.files);
  const perArea = new Map();
  for (const f of key) { const a = area(map.files.find((m) => m.path === f.path)); perArea.set(a, (perArea.get(a) ?? 0) + 1); }
  assert.ok(Math.max(...perArea.values()) <= 2);
  assert.equal(map.files.filter((f) => f.kind === "code").length, 60);
});

test("key code: many similar files don't push out the code that several folders use", () => {
  const logic = (n) => Array.from({ length: n }, (_, i) => `  if (x === ${i}) return rules.check(${i}); // ${"a rule ".repeat(12)}`).join("\n");
  const parts = ["alerts", "storage", "login", "reports", "search", "sharing", "history", "export"];
  const files = { "package.json": "{}", "src/formats/base.js": `export class BaseFormat {\n${logic(10)}\n}\n` };
  for (let i = 0; i < 30; i++) files[`src/formats/format${i}.js`] = `import { BaseFormat } from "./base";\nimport { ${parts.map((p) => `${p}Service`).join(", ")} } from "../services";\nexport class Format${i} extends BaseFormat {\n${logic(300 + i)}\n}\n`;
  parts.forEach((p, i) => files[`src/${p}/service.js`] = `import { ${parts[(i + 1) % parts.length]}Service } from "../services";\nexport function ${p}Service(x) {\n${logic(12)}\n}\n`);
  const dir = path.join(work, "similar");
  write(dir, files);
  const s = { id: "similar", dir, root: dir, kind: "local", section: "project", revision: "1" };
  const { files: list, depth, chosen } = sortFiles(s, {});
  const map = buildMap([s], {});
  markKeyCode({ plan: { sources: { similar: { section: "project", depth, chosen, files: list } } }, map, planned: new Set(["similar"]) });
  const uses = (p) => map.files.find((f) => f.path === p).uses;
  assert.equal(uses("src/formats/base.js"), 1);
  assert.equal(uses("src/login/service.js"), 2);
  const key = list.filter((f) => f.key).map((f) => f.path);
  for (const p of parts) assert.ok(key.includes(`src/${p}/service.js`), `${p}: ${key}`);
});

test("the code map is published with the run, and the pages say what was read and what wasn't", async () => {
  const p = hub({ depth: "quick" });
  write(p.repo, { "src/orders/cancel.js": ["// Decides when an order may be cancelled.", "export function cancelOrder(order) {", `  const token = "${PASSWORD}";`, "  if (order.sent) throw new Error('sent');", "}"], "src/credentials.json": PASSWORD });
  await p.bb("start", "shop"); p.record();
  await readAll(p); await settleClaims(p);
  await finishWriting(p);
  write(p.root, { ".bigbang/notes/page-plan.md": "components/shop.md: [shop:src]\n" });
  const { out } = await p.bb("next");
  assert.match(out, /components\/shop\.md[\s\S]*The code of this component[\s\S]*shop:src\/orders \| 1 file \| only mapped \| cancelOrder/);
  write(p.file("knowledgebase"), { "components/shop.md": page("Shop", "It starts here. [shop:src/index.js#L1-L2]"), "manifest.json": p.read("knowledgebase/manifest.json").replace('"pages":[', '"pages":[{"path":"components/shop.md","title":"Shop"},').replace(/"pages": \[/, '"pages": [{"path":"components/shop.md","title":"Shop"},') });
  for (let i = 0; i < 20 && /^(Page|Second look)/.test((await p.bb("next")).out); i++) await secondLook(p).catch(() => {});
  const done = await p.bb("finish");
  assert.equal(done.code, 0, done.out);
  assert.match(done.out, /Code: 0 of 4 code files read in full, 1 in part, 3 only on the code map/);

  const { about, files } = readMap(p.file(".bigbang"));
  const by = Object.fromEntries(files.map((f) => [f.file, f]));
  assert.deepEqual([by["shop:src/orders/cancel.js"].names, by["shop:src/orders/cancel.js"].about, by["shop:src/orders/cancel.js"].read, by["shop:src/orders/cancel.js"].page], [["cancelOrder:2"], "Decides when an order may be cancelled.", undefined, "components/shop.md"]);
  assert.deepEqual([by["shop:README.md"].read, by["shop:src/index.js"].read], ["full", "part"]);
  for (const f of ["src/config.js", "src/website/page.js", "docker-compose.yml", "README.md"]) assert.ok(by[`shop:${f}`], f);
  for (const f of [".env", "keys/server.pem", "src/credentials.json", "test/index.test.js"]) assert.ok(!by[`shop:${f}`], f);
  // Other words of the code can be searched, but nothing in quotes and no secret gets on the map.
  assert.match(by["shop:src/orders/cancel.js"].words, /\bsent\b/);
  assert.match(by["shop:src/index.js"].words, /\blisten\b/);
  assert.ok(!new RegExp(`${PASSWORD}|node:http`, "i").test(p.read(".bigbang/code-map.jsonl")));
  assert.equal(about.sources.shop.tests, 1);
  const shop = p.read("knowledgebase/components/shop.md");
  assert.match(shop, /## Where the code is[\s\S]*"Only mapped" means that nobody read the code[\s\S]*\| `shop:src\/orders` \| 1 \| only mapped \| `cancelOrder` \|/);
  assert.match(p.read("knowledgebase/sources.md"), /\*\*The code:\*\* \d+ files\. 0 read in full, 1 in part, and \d+ only mapped/);
  assert.equal(verifyProject(p.root).status, "verified");

  // /gravity makes a new map, keeps what is known about reading, and updates the blocks of the pages it wrote.
  write(p.repo, { "src/orders/refund.js": "export function refundOrder() { return 1; }\n" });
  p.commit({});
  p.state({ status: "updating", gravity: { started: "x", summary: "Refunds." } });
  await dealWith(p);
  const g = await p.bb("finish");
  assert.equal(g.code, 0, g.out);
  const after = Object.fromEntries(readMap(p.file(".bigbang")).files.map((f) => [f.file, f]));
  assert.equal(after["shop:src/orders/refund.js"].page, "components/shop.md");
  assert.deepEqual([after["shop:README.md"].read, after["shop:src/index.js"].read], ["full", "part"]);
  assert.match(p.read("knowledgebase/components/shop.md"), /\| `shop:src\/orders` \| 2 \| only mapped \|/);
  assert.equal(p.read("knowledgebase/components/shop.md").match(/## Where the code is/g).length, 1);
  fs.appendFileSync(p.file(".bigbang/code-map.jsonl"), "{}\n");
  assert.match(verifyProject(p.root).problems[0], /code-map\.jsonl isn't the one/);
});

test("globs, file kinds and citations", async () => {
  assert.ok(glob("**/secrets/**")("a/secrets/b/c") && glob("legacy/")("legacy/x/y") && glob("*.pem", { anyDepth: true })("a/b.pem"));
  assert.ok(!glob("*.md")("docs/a.md") && glob("docs/{a,b}.md")("docs/b.md") && !glob("src/*")("srcs/a"));
  const kind = (f) => classify(f, ["", "apps/web"]);
  assert.equal(kind(".github/workflows/publish-swagger.yml"), "ci");
  assert.deepEqual(["README.md", "apps/web/src/main.ts", "apps/web/src/a/b/c/main.ts", ".github/workflows/ci.yml", "charts/x/templates/a.yaml", "src/orders.controller.ts", "test/a.ts", "apps/web/src/pages/settings/User.vue", "config/app.ts"].map(kind),
    ["docs", "entry", "code", "ci", "deploy", "route", "test", "code", "config"]);
  assert.deepEqual(["src/domain/order.ts", "apps/web/src/components/Domain/OrderCard.vue"].map(kind), ["model", "code"]);
  assert.deepEqual(citationsOf("x [shop:a.md#L1-L2] `[shop:no.md]` [note: hi] [T0:project.name] [a:b](c.md)\n```\n[shop:no.md]\n```").map((c) => c.raw), ["[shop:a.md#L1-L2]", "[T0:project.name]"]);
});

});
