// The code map: bigbang's list of where things are in the code. It helps an
// agent find a file; only the file itself is evidence.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { codeWords } from "../src/knowledge/code-words.js";
import { contentHash, validatePublication, type CodeMapFile, type PublishPublication } from "../src/knowledge/publication.js";
import { SourceReader } from "../src/knowledge/sources.js";
import { createUniverse, type Universe } from "../src/universe.js";
import { REPO_ROOT, samplePublication, testConfig, variant } from "./helpers.js";
import { readChunks, resolverFor, scriptedModel, type ScriptStep } from "./scripted-model.js";

const FILES: CodeMapFile[] = [
  { file: "shop:src/types/refund-types.ts", kind: "code", lines: 90, logic: 0, names: ["RefundDto:3", "RefundState:20"] },
  { file: "shop:src/refunds/refund-service.ts", kind: "code", page: "components/orders-service.md", lines: 120, logic: 18, about: "Decides who gets money back.", names: ["RefundService:4", "approve:12"], routes: ["POST /refunds:30"] },
  { file: "shop:src/ocpp/status.ts", kind: "code", lines: 40, logic: 6, names: ["StatusNotificationHandler:2"], env: ["HEARTBEAT_SECONDS"], words: "charger faulted connector" },
  { file: "shop:src/db/orders.sql", kind: "migration", lines: 12, logic: 0, tables: ["customer_orders"] },
];
const withMap = (files = FILES) => {
  const p = samplePublication();
  p.code_map = { files: structuredClone(files) };
  return p;
};

let tmp: string;
let repoUrl: string;
let revision: string;
let universe: Universe;

beforeAll(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "universe-code-map-"));
  const work = path.join(tmp, "repo");
  mkdirSync(path.join(work, "src/refunds"), { recursive: true });
  writeFileSync(path.join(work, "src/refunds/refund-service.ts"), Array.from({ length: 120 }, (_, i) => `// line ${i + 1}`).join("\n") + "\n");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: work, encoding: "utf8" }).trim();
  git("init", "--quiet");
  git("add", "-A");
  git("commit", "--quiet", "-m", "init");
  revision = git("rev-parse", "HEAD");
  repoUrl = pathToFileURL(work).href;
});
// Publishing copies the repository in the background; Windows can't delete a folder git still uses.
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }));
afterEach(() => universe?.close());

function setup(script: ScriptStep[], publication: PublishPublication, env: Record<string, string> = {}) {
  const model = scriptedModel(script, { repeatLast: true });
  universe = createUniverse(testConfig(env), {
    version: "test",
    databaseFile: ":memory:",
    resolveModel: resolverFor(model),
    logError: () => {},
    sources: new SourceReader({ cacheDir: path.join(tmp, "cache"), gitHome: null, allowedHosts: null, allowFileRemotesForTests: true }),
  });
  (publication.state as { sources: Record<string, unknown> }).sources = {
    shop: { section: "project", kind: "git", from: repoUrl, revision, status: "read" },
  };
  universe.registry.publish(publication, "local");
  return model;
}

async function ask(question: string) {
  const res = await universe.app.request("http://127.0.0.1:4100/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "universe_owner=own_00000000-0000-4000-8000-0000000000aa" },
    body: JSON.stringify({ agentId: "ag_sample", question }),
  });
  expect(res.status).toBe(200);
  return readChunks(res);
}
const offered = (model: ReturnType<typeof scriptedModel>, call = 0) => (model.doStreamCalls[call]!.tools ?? []).map((t) => t.name);

describe("publishing a code map", () => {
  it("is optional, and checked when it's there", () => {
    expect(validatePublication(samplePublication()).ok).toBe(true);
    expect(validatePublication(withMap()).ok).toBe(true);
    expect(validatePublication(withMap([{ file: "no-source", kind: "code" }])).ok).toBe(false);
    expect(validatePublication(withMap([{ file: "shop:a.ts" } as CodeMapFile])).ok).toBe(false);
  });

  it("is part of the knowledge: a new map makes a new snapshot, and knowledge without one keeps its hash", () => {
    const plain = samplePublication();
    const { code_map: _none, ...same } = withMap();
    expect(contentHash(same as PublishPublication)).toBe(contentHash(plain));
    expect(contentHash(withMap())).not.toBe(contentHash(plain));
    expect(contentHash(withMap(FILES.slice(1)))).not.toBe(contentHash(withMap()));
  });

  it("is sent by bigbang-kb announce when the project has one", () => {
    const hub = path.join(tmp, "hub");
    cpSync(path.join(REPO_ROOT, "projects/sample"), path.join(hub, "projects/sample"), { recursive: true });
    const { buildPublication } = createRequire(import.meta.url)(path.join(REPO_ROOT, "bin/announce.js")) as {
      buildPublication(hub: string, slug: string, version: string): PublishPublication;
    };
    const file = path.join(hub, "projects/sample/.bigbang/code-map.jsonl");
    rmSync(file, { force: true });
    expect(buildPublication(hub, "sample", "1").code_map).toBeUndefined();
    writeFileSync(file, [{ bigbang_code_map: 1, read_known: true, sources: {} }, ...FILES].map((x) => JSON.stringify(x)).join("\n") + "\n");
    const sent = buildPublication(hub, "sample", "1");
    expect(sent.code_map!.files).toEqual(FILES);
    expect(validatePublication(sent).ok).toBe(true);
    writeFileSync(file, "{broken\n");
    expect(() => buildPublication(hub, "sample", "1")).toThrow(/code-map\.jsonl isn't valid/);
  });
});

describe("searching the code map", () => {
  const search = (q: string, limit = 5) => universe.knowledge.open("sample")!.searchCode(q, limit);

  it("splits names into words", () => {
    expect(codeWords("StatusNotification OCPPRouter get_user")).toBe("StatusNotification Status Notification OCPPRouter OCPP Router get_user");
  });

  it("finds files by path, name, route, table and setting, and puts logic before lists of types", () => {
    setup([{ text: "Hi." }], withMap());
    expect(search("refund").map((p) => p.path)).toEqual(["src/refunds/refund-service.ts", "src/types/refund-types.ts"]);
    for (const q of ["status notification", "StatusNotification", "statusnotificationhandler", "heartbeat seconds", "faulted connectors"]) expect(search(q)[0]?.path, q).toBe("src/ocpp/status.ts");
    expect(search("customer orders")[0]!.path).toBe("src/db/orders.sql");
    expect(search("who approves refunds")[0]).toMatchObject({ sourceId: "shop", page: "components/orders-service.md", lines: 120, about: "Decides who gets money back." });
    expect(search("approve")[0]!.names[0]).toBe("approve:12");
    expect(search("refund", 1)).toHaveLength(1);
    expect(search("\" OR *")).toEqual([]);
  });

  it("stays inside its project and snapshot", () => {
    setup([{ text: "Hi." }], withMap());
    universe.registry.publish(variant("other", (p) => { p.code_map = { files: [{ file: "x:src/refund-other.ts", kind: "code" }] }; }), "local");
    expect(search("refund").every((p) => p.sourceId === "shop")).toBe(true);
    expect(universe.knowledge.open("other")!.searchCode("refund", 5).map((p) => p.path)).toEqual(["src/refund-other.ts"]);
  });
});

describe("search_code", () => {
  it("is offered only with a map, and only to agents that may open the code", async () => {
    const script: ScriptStep[] = [{ text: "Hi." }];
    let model = setup(script, withMap());
    await ask("Hi?");
    expect(offered(model)).toEqual(expect.arrayContaining(["search_code", "read_source"]));
    // Conversations of an older version keep the tools they started with.
    universe.db.$client.prepare("UPDATE agent_versions SET template_version = 3").run();
    await ask("Hi?");
    expect(offered(model, 1)).not.toContain("search_code");
    universe.close();

    model = setup(script, samplePublication());
    await ask("Hi?");
    expect(offered(model)).toContain("read_source");
    expect(offered(model)).not.toContain("search_code");
    universe.close();

    model = setup(script, withMap(), { UNIVERSE_READ_SOURCES: "false" });
    await ask("Hi?");
    expect(offered(model)).not.toContain("search_code");
    expect(offered(model)).not.toContain("read_source");
  });

  it("is no evidence: a citation counts only after the file was opened", async () => {
    setup(
      [
        { tools: [{ name: "search_code", input: { query: "refund" } }] },
        { text: "It's in [src:shop:src/refunds/refund-service.ts#L12]." },
        { tools: [{ name: "read_source", input: { source: "shop", path: "src/refunds/refund-service.ts", startLine: 1, endLine: 40 } }] },
        { text: "It's on line 12 [src:shop:src/refunds/refund-service.ts#L12]." },
      ],
      withMap(),
    );
    const verified = (chunks: Awaited<ReturnType<typeof ask>>) =>
      (chunks.find((c) => c.type === "data-citations")!.data as { verified: boolean; reason?: string }[]).map((c) => [c.verified, c.reason]);
    const guess = await ask("Who approves a refund?");
    const found = guess.find((c) => c.type === "tool-output-available")!.output as { files: { path: string }[]; note: string };
    expect(found.files[0]!.path).toBe("src/refunds/refund-service.ts");
    expect(found.note).toMatch(/open the lines with read_source/);
    expect(verified(guess)).toEqual([[false, "not_retrieved"]]);
    expect(universe.db.$client.prepare("SELECT count(*) AS n FROM evidence").get()).toEqual({ n: 0 });
    expect(verified(await ask("Are you sure?"))).toEqual([[true, undefined]]);
  });
});
