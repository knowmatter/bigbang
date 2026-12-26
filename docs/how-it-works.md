# How it works inside

This page is for developers who want to understand or change bigbang, gravity or universe. To use them, start with the [README](../README.md). Why things are built this way, and what we tried and removed, is in [Design decisions](design-decisions.md).

- [The three parts](#the-three-parts)
- [Words you will meet](#words-you-will-meet)
- [bigbang: building a knowledge base](#bigbang-building-a-knowledge-base)
- [The project skill: answering in an AI tool](#the-project-skill-answering-in-an-ai-tool)
- [gravity: keeping it up to date](#gravity-keeping-it-up-to-date)
- [Publishing: from the hub to universe](#publishing-from-the-hub-to-universe)
- [universe: answering in the browser](#universe-answering-in-the-browser)
- [What it can't do](#what-it-cant-do)
- [Where to make a change](#where-to-make-a-change)
- [Trying a change without paying for AI](#trying-a-change-without-paying-for-ai)

## The three parts

| Part | What it is | Runs in | Uses AI |
|---|---|---|---|
| **bigbang** | A skill: instructions in markdown, plus a script | The user's AI tool, e.g. Claude Code | Yes, the one in that tool |
| **gravity** | A second skill, which uses bigbang's script and references | The same | Yes, the same |
| **universe** | A web app: TypeScript, Hono, SQLite, React | A server or a laptop | Yes, through a provider's API |

universe shares no code with the two skills. **They are connected by files:** bigbang writes a folder, gravity updates it, and `npx bigbang-kb announce` sends its contents to universe.

```mermaid
flowchart LR
    src["Sources: repos, docs, configs"] --> bb["/bigbang"]
    t0["T0.yaml"] --> bb
    bb --> folder["Project folder in the hub:<br/>knowledgebase/, skills/, .bigbang/"]
    src --> gr["/gravity"]
    gr --> folder
    folder --> skill["Project skill<br/>answers in the AI tool"]
    folder --> ann["npx bigbang-kb announce"]
    ann --> uni["universe<br/>answers in the browser"]
```

So the layout of that folder is a contract. It is described in [`references/knowledgebase.md`](../skills/bigbang/references/knowledgebase.md).

## Words you will meet

| Word | Meaning |
|---|---|
| **Hub** | The folder or repository that holds `projects/<name>/` for one or more projects |
| **T0** | `T0.yaml`, a project's settings: which sources to read |
| **Source** | One repo, folder, wiki space, URL or command listed in the T0. A **collection** is a whole org or folder of repos |
| **Citation** | `[shop:src/main.ts#L12]`: source id, path, line. Every fact in a knowledge base has one |
| **Packet** | A portion of files that the script prints for the AI to read |
| **Claim** | A possible contradiction. The AI looks it up and gives a **verdict**: contradiction, fine or unsure |
| **Key code** | The code that explains the system best. It is read in full |
| **Code map** | A list of all readable files with the names they define. Made by the script |
| **Second look** | Doubtful statements put next to the code once more, before a run can end |
| **Receipt** | `.bigbang/run.json`: what was read, and a fingerprint of every page. Written only when all checks passed |
| **Snapshot** | One published version of a knowledge base in universe |
| **Evidence** | What a universe agent retrieved in a conversation. Citations are checked against it |

## bigbang: building a knowledge base

### A script leads, the AI reads and writes

The AI doesn't decide what to read or when it is done. A script does: [`skills/bigbang/scripts/bb.mjs`](../skills/bigbang/scripts/bb.mjs). The AI runs it, does what it prints, and runs it again.

| The script | The AI |
|---|---|
| Chooses the files that must be read | Reads them and takes notes |
| Finds dead links, missing folders and names | Looks each one up in the code and judges it |
| Hands out the notes that belong to a page | Writes the page |
| Checks citations, links and the manifest | Fixes what is wrong |
| Decides whether the run is complete | Reports to the user |

The script needs only Node.js 18, has nothing to install, never uses the network and never runs anything from a source. Its commands are `start`, `next`, `search`, `open`, `check` and `finish`; `--help` lists the options.

### One run, step by step

```mermaid
flowchart TD
    A["start: check the T0, begin the run"] --> B["The AI fetches the sources<br/>and records them in state.json"]
    B --> C["next: a packet of files"]
    C --> D["The AI writes notes for every file"]
    D -->|"more files"| C
    D -->|"all read"| E["next: claims to compare"]
    E --> F["The AI gives verdicts"]
    F --> G["The AI plans the pages"]
    G --> H["next: one page and its notes"]
    H --> I["The AI writes the page"]
    I -->|"more pages"| H
    I -->|"all written"| J["next: facts that are on no page"]
    J --> K["check"]
    K -->|"problems"| L["The AI fixes them"]
    L --> K
    K -->|"nothing else wrong"| M["next: second look"]
    M --> K
    K -->|"passed"| N["Project skill, install, HTML"]
    N --> O["finish: receipt and code map"]
    O --> P["announce: publish to universe"]
```

1. **Start.** `start` finds the T0, checks it against the [schema](../skills/bigbang/t0.schema.json), merges its base file and compares it with the last run. Code: `lib/t0.mjs`.
2. **Fetch.** The AI gets the sources with the access its tool has (`git`, MCP servers, URLs) and records each one, with its revision, in `.bigbang/state.json`. This is the one step the script can't do, because it never uses the network. It does refuse to go on while a source is missing or at another revision.
3. **Read.** `next` prints the files that must be read, a packet at a time, with line numbers and without secrets. The AI writes notes: the facts of each file with their lines, or "nothing relevant". The next packet comes only when every file of the last one is covered. Code: `lib/files.mjs` (which files), `lib/packets.mjs` (handing out), `lib/redact.mjs` (secrets).
4. **Compare.** The AI marks `CONFLICT:` in its notes when two places can't both be true. The script adds what it can find itself: dead links, folders and names that don't exist, one port with and without encryption. The AI looks each one up and writes a verdict with the place that settles it. Code: `lib/claims.mjs`.
5. **Write.** The AI plans the component, API and database pages, each with the folders it is about; the other 14 pages are the same for every project. The script sends the plan back when much of the code belongs to no component page and nobody said what it is. For each page, `next` prints what it must contain and the notes that belong to it, because by then the AI no longer has most of what it read in view. Afterwards it lists the files whose facts reached no page. Code: `lib/writing.mjs`.
6. **Check.** `check` lists everything that is unfinished or wrong. See [What stops a run](#what-stops-a-run-from-finishing).
7. **Second look.** When nothing else is wrong, `next` shows each doubtful statement next to the lines it cites and to what the code has about the same names. These are:
   - every contradiction and unknown on `open-questions.md`;
   - statements that only a document or a comment supports;
   - statements whose names aren't in the lines they cite.

   For an unknown, the script also shows up to 13 short parts of the code that are most likely to answer it. The AI corrects the page, or writes down why the statement stands. A corrected statement comes back once. Code: `lib/review.mjs`.
8. **Finish.** The AI writes the project skill and installs it. `finish` repeats all checks, then writes the receipt and the code map. Code: `lib/verify.mjs`, `lib/codemap.mjs`.

Two commands help the AI in steps 4 to 7. `search` goes through every readable file of every source, also those that weren't handed out, and `open` shows a part of one. Both leave out excluded files and secrets, and both are recorded. That is how the check knows whether an "unknown" was really searched for.

**A handout that was cut can't pass as read.** AI tools often cut long output. So the script prints at most 22,000 bytes at a time, and the last line holds a short code that the next command needs. Without it, the AI is told to fetch the handout again in smaller pieces.

**An interrupted run continues.** All progress is in `.bigbang/notes/`. Running `/bigbang` again picks it up.

**Several AIs can read at once.** With `--source` and `--worker`, subagents each get their own packets.

### Which files are read

The script sorts every file by its path. At the default depth, `standard`:

| Group | What | What happens |
|---|---|---|
| **Read in full** | Documentation, API specs, build files, pipelines, deployment, configuration, start files | Handed out in packets, and used on the pages |
| **Key code** | About 60,000 tokens for the whole project | The same |
| **On the map** | All other code | Not read. Found with `search` or the map, and opened when needed |
| **Counted only** | Tests, generated code, licenses | Named as numbers on `sources.md` |
| **Never read** | `.env` files, keys, certificates and other files that can hold secrets, also binaries and dependencies | The full list is in [`references/safety.md`](../skills/bigbang/references/safety.md) |

- **How key code is chosen:** files that bring many other parts together, decide a lot (`if`, loops, errors) and are used in many folders score highest. A long file doesn't win by its length alone. Every component gets at least one while there is room, and one folder gets at most two. When all code of a project fits, all of it is read.
- **Limit:** about 400,000 tokens per run. The most important files come first, and what is over the limit is listed on `sources.md`.
- **Other depths:** `quick` reads less and no key code. `deep` reads all code outside tests, up to the limit.

### The code map

`.bigbang/code-map.jsonl` has one line per file. A shortened example:

```json
{"file":"shop:src/refunds.ts","kind":"code","component":".","page":"components/shop.md","lines":88,"logic":21,"names":["RefundService:12","cancelOrder:40"],"routes":["POST /refunds:18"]}
```

The script makes it with patterns per language, without AI. It is used in four ways:

- to choose the key code;
- to find the code that may answer an unknown;
- for the tables "Where the code is" on component pages and "Where the other code is" on `architecture.md`, which say what was read and what wasn't;
- to find a file when someone asks a question (universe, and the project skill when the source isn't on the computer).

**The map says where to look, never what the code does.** Nobody read what is only on the map, so no page and no answer may describe it from its names.

### What stops a run from finishing

`finish` refuses while any of these is true:

- a file that must be read has no notes, or was skipped without a reason;
- a claim has no verdict, or a contradiction isn't on `open-questions.md`;
- a citation points to a file or line that doesn't exist, or a link is dead;
- a required page is missing, or the manifest doesn't match the pages;
- a file with facts in the notes is cited on no page, and nobody wrote down why;
- an unknown wasn't searched for in at least two ways;
- one of the 12 questions a team asks, such as how to roll back a release or who is called when it breaks, is neither answered, listed as open nor marked as not relevant;
- a page says that something "wasn't checked";
- a doubtful statement had no second look.

**What the checks can't do:** they prove that a cited line exists, not that it says what the page claims. The second look and a sample at the end are there for that, and both depend on the AI's judgement.

### What a run leaves behind

The README shows [the whole folder](../README.md#what-you-get-after-bigbang). In `.bigbang/`:

| File | Used by |
|---|---|
| `state.json`: every source with its revision | gravity, the project skill, universe |
| `provenance.json`: which files each page cites, with their hashes. `inventory/`: the same for whole folders that aren't in Git | gravity |
| `T0.last.yaml`: the T0 of the last run | gravity |
| `run.json`: the receipt | `announce` and `verify` |
| `code-map.jsonl` | universe, the project skill |
| `notes/`: notes, verdicts, page plan, logs. Not committed | The run itself, and you, when you want to know why a page says something |

## The project skill: answering in an AI tool

`skills/<project>/SKILL.md` is written from [a template](../skills/bigbang/templates/project-skill.SKILL.md) and installed into the AI tool. It says what exists and which rules apply, not which steps to follow. The order it gives for finding an answer:

1. **The pages.** If they answer the question, that is enough.
2. **The source code,** when it is on this computer: search it, open the file, cite the lines. The skill names the folder of every source.
3. **The code map,** only when the source isn't here: it shows which file is needed, and a git source can then be cloned.

For questions about right now, such as "why are orders failing?", it lists the live systems from the T0 and how to reach them, read-only.

## gravity: keeping it up to date

gravity rewrites only the pages that a change affects. As in bigbang, **the script leads and the AI judges**: `bb.mjs changes` shows what changed and writes nothing, and `next` hands out the affected pages one by one. The code is in `lib/changes.mjs`.

1. **What changed in the T0?** `bb.mjs start` compares it with `T0.last.yaml`, key by key.
2. **What changed in the sources?** The AI fetches the clones that the script names, because the script never uses the network. The script then compares the revision of the last run with the new one, using `git diff`. Folders outside Git, and changes that weren't committed, are compared by file hashes. Wikis, web pages, packages and commands are compared by the AI. The rules are in [`change-detection.md`](../skills/gravity/references/change-detection.md).
3. **Which pages does that affect?** The script follows every citation from the old version of a file to the new one:
   - **The lines only moved,** within the file or because the file was renamed: the script corrects the citation. Nobody has to look at it.
   - **The lines changed:** the page is affected.
   - **The lines or the file are gone:** the page is affected, and the citation is marked `-gone`. The checks refuse that mark, so the AI must cite something else or take the statement out.

   Files that explain the system, such as docs, pipelines, deployment and config, count even when no page cites them. So does new code. Changes in the T0 and the summary pages are the AI's part, by the rules in [`impact.md`](../skills/gravity/references/impact.md).
4. **Was a page edited by hand?** Its hash then differs from the one in `manifest.json`. gravity asks before it overwrites such a page, and in an unattended run it skips it. Text between `<!-- human -->` and `<!-- /human -->` is always kept.
5. **Update.** `next` shows, for each affected page, the statements to check with their old and new lines, and new files. The AI updates the page, or writes down why nothing on it has to change. Changed code that no page cites is handed out with `changelog.md`, because users may notice it too. The entry there is in plain language.
6. **Check and finish** with the same script. `finish` refuses while an affected page is open. Problems on pages of this run block it; problems on other pages are warnings. `finish` records the new revisions, and makes a new code map and receipt. The receipt keeps the reading record of the last full `/bigbang` run.

**The work list is committed.** While a run is going on, `.bigbang/update.json` holds the affected pages and their changes. Line numbers may be corrected only once, so this list must stay together with the pages it belongs to. `finish` deletes it.

## Publishing: from the hub to universe

`npx bigbang-kb announce <project>` ([`bin/announce.js`](../bin/announce.js)):

1. **Finds a universe:** `--url`, else `BIGBANG_UNIVERSE_URL`, else one on this machine. Without one it does nothing.
2. **Checks the receipt.** A page changed by hand since the run is allowed when its links and citations still hold, and is named. A knowledge base that doesn't match its receipt is refused. One without a receipt is published as "not verified".
3. **Sends one bundle:** the T0, manifest, state, all pages, the code map, and the "About" and "Good questions" sections of the project skill. The format is [`publication.v1.json`](../universe/src/schema/publication.v1.json).

universe never reads the hub's folders. For a team, the hub's CI publishes after a change is merged: see [Connect bigbang to universe](connect-universe.md#for-a-team-publish-from-ci).

## universe: answering in the browser

### When a knowledge base arrives

1. The route checks who may publish, then the bundle's format, page paths and sizes. A bundle is treated as untrusted. Code: `server/routes/publications.ts`, `knowledge/publication.ts`.
2. The **registry** compares it with what it has. The same content changes nothing, and an older one is ignored. Anything else becomes a new snapshot, and the project switches to it in one step. Snapshots are never changed afterwards. Code: `knowledge/registry.ts`.
3. An event tells the **agent manager**, which creates the project's agent or brings it up to date. Nobody creates an agent by hand. Code: `agents/manager.ts`.
4. The git sources are fetched in the background, so that the first question about code is quick. Code: `knowledge/sources.ts`.

An agent gets a **new version** when its instructions, model, effort, permissions or the team's `persona` change, not when its knowledge changes.

### When someone asks a question

```mermaid
sequenceDiagram
    participant U as Browser
    participant E as Engine
    participant M as Model
    participant K as Knowledge and code
    U->>E: question
    E->>E: fix the agent version and the snapshot
    E->>M: instructions, page index, history, question
    loop until answered, by default at most 12 steps
        M->>K: search_kb, read_page, search_code, find_text, read_source
        K-->>M: text, recorded as evidence
    end
    M-->>U: the answer, as it is written
    E->>E: check each citation against the evidence
    E-->>U: verified or not, per citation
```

The engine ([`agents/engine.ts`](../universe/src/agents/engine.ts)) fixes two things when a question comes in:

- **The agent version** the conversation started with, so a conversation behaves the same throughout.
- **The snapshot** that is current now, so an update during the answer never mixes old and new knowledge.

The tools are in [`agents/tools.ts`](../universe/src/agents/tools.ts). All are read-only and see one project:

| Tool | Returns | Counts as evidence |
|---|---|---|
| `list_pages` | Titles and summaries | No |
| `search_kb` | The best matching sections, with a snippet | Yes, that section |
| `read_page` | A page or a section | Yes, and so do the source citations in that text |
| `search_code` | Files from the code map: places to look | **No** |
| `find_text` | Lines with an exact text, from all source files: places to look | **No** |
| `read_source` | Up to 400 lines of a file, at the revision the knowledge base was built from | Yes, those lines |

`search_code` is offered only when the project has a code map and the agent may read source code: a place that can't be opened answers nothing. `find_text` needs no map. The map finds a file by words that describe it; `find_text` finds a name or a value anywhere in a file, such as one setting among hundreds.

**The last step only writes.** The model may then no longer use a tool, and is told to answer from what it read and to say what it couldn't find out. Such a run is recorded as `limit`.

**Citations are checked by code, not by the model** ([`agents/citations.ts`](../universe/src/agents/citations.ts)). A citation is a link only when what it names is in the conversation's evidence, at the right revision and including the cited lines. Otherwise it is crossed out. This proves that the agent retrieved it, not that the sentence is right, so the page shows no tick.

**Search** is SQLite's full-text search (FTS5) over page sections and over the code map. Names in code are also stored as separate words, so "status notification" finds `StatusNotification`.

### How the code is organized

| Folder in `universe/src/` | What it does |
|---|---|
| `knowledge/` | Receives, stores and searches knowledge; reads source code. Knows nothing about agents |
| `agents/` | Agents and their versions, instructions, tools, the engine, citations, conversations |
| `db/` | Tables and migrations |
| `server/` | The HTTP API and its guards |
| `shared/` | Types shared with the web app in `universe/web/` |

- `universe.ts` puts the parts together, in the same way for the server and the tests.
- Agents and the web app read knowledge only through `KnowledgeStore` (`knowledge/store.ts`). Its interface says nothing about SQLite, so the storage can be replaced behind it.
- The model comes from `UNIVERSE_MODEL` through the AI SDK (`agents/model.ts`). No other file knows about providers.

### Reading source code safely

universe keeps a bare copy per repository, with the files of the revisions it needs: no working files, and nothing from it is ever run. Only `https` and `ssh` remotes are allowed. The same files are excluded and the same secrets removed as in bigbang, also when searching: a match counts only if it is still there after the secrets are removed. More is in universe's README under [Source code](../universe/README.md#source-code) and [Deployment modes](../universe/README.md#deployment-modes).

## What it can't do

- **Not all code of a large project is read.** The pages say which code was, and the rest is found when someone asks.
- **The AI can still be wrong.** The checks catch missing, broken and unsupported facts. A wrong reading of the right line can pass, and two runs on the same project give different pages.
- **The script knows files by their path and simple patterns.** It can sort an unusual project wrongly, and it misses some names in the code. The path is always on the map.
- **gravity notices what a page cites.** Code that changed and that no page cites is only named to the AI. When a statement cites the wrong lines, a change to the right ones goes unnoticed.
- **In gravity, the AI still compares wikis and web pages,** and decides about changes in the T0 and about summary pages. No script checks that it did.
- **universe can only open code in git repositories it can reach,** not in a folder on someone's computer or in a wiki.
- **universe has no access control per project.** Anyone who can open it can ask every agent in it.
- **Without Node.js or a shell,** bigbang still works by its written instructions, but nothing proves what was read.

## Where to make a change

Some things exist in two places, because bigbang must run without an install and universe is a separate app. **Change them together:**

| To change | Edit | And also |
|---|---|---|
| Which files are read, and what counts as key code | `lib/files.mjs`, `lib/codemap.mjs` | "Depth" in `references/sources.md` |
| Files that are never read | `lib/files.mjs` | `universe/src/knowledge/excludes.ts`, `references/safety.md`, the cases in `scripts/exclude_cases.json` |
| How secrets are removed | `lib/redact.mjs` | `universe/src/knowledge/redact.ts`, `references/safety.md`, the cases in `scripts/redact_cases.json` |
| What a page must contain, or the questions a team asks | `references/knowledgebase.md`. **The script reads this file:** keep the form of `**page.md**` and `- **Q1** …` | `projects/sample`, gravity's `impact.md` |
| What /gravity counts as a change, and which pages it affects | `lib/changes.mjs` | gravity's `impact.md` and `change-detection.md` |
| Which pages every project has | `REQUIRED_PAGES` in `lib/verify.mjs` | `LAST` and `TOPICS` in `lib/writing.mjs`, and everything in the row above |
| The T0 format | `t0.schema.json` | See [Changing the T0 format](../CONTRIBUTING.md#changing-the-t0-format), and [docs/t0.md](t0.md) |
| The rules an assistant follows | `templates/project-skill.SKILL.md` | `universe/src/agents/templates/knowledge-agent.ts`, and raise its `TEMPLATE_VERSION`; `projects/sample/skills/sample/SKILL.md` |
| What is sent to universe | `bin/announce.js` | `publication.v1.json` and `knowledge/publication.ts` in universe |
| universe's tables | A new migration in `db/migrations.ts` | `db/schema.ts` |
| Where AI tools look for skills | `bin/cli.js` | `references/install.md` |

`lib/`, `references/` and `templates/` are in `skills/bigbang/`, `lib/` under its `scripts/`.

Read the [principles](../CONTRIBUTING.md#principles) first. The one that is broken most easily is **general rules only**: a rule that helps one project often harms the next, so try it on others.

## Trying a change without paying for AI

**The tests** need no AI: [CONTRIBUTING.md](../CONTRIBUTING.md#checks) lists them. In universe, a stand-in model plays back a script.

**The script** can be run by hand. Make a small hub outside this repository, with a `T0.yaml` in `projects/try/` that names a local git repository:

```yaml
bigbang: 1
project:
  name: Try
sources:
  project:
    app: ../../../my-app
```

```bash
node <this repo>/skills/bigbang/scripts/bb.mjs start try
```

Record the source in `projects/try/.bigbang/state.json`, as the AI would:

```json
"sources": { "app": { "section": "project", "kind": "local-git", "revision": "<full commit id>", "status": "read" } }
```

Then run the `next` command that `start` printed. It hands out the first packet. You play the AI: write the notes where it says, and run what it prints.

**universe** shows knowledge bases without an API key; only the chat needs one. To see the sample project, start it as in [its README](../universe/README.md#run-it-without-docker), then run this in the root of this repository:

```bash
node bin/cli.js announce sample
```

**When a real run goes wrong,** look in the project's `.bigbang/notes/`: the notes per source, `compare.md` (verdicts), `page-plan.md`, `left-out.md`, `second-look.md`, and in `run/` everything the AI searched for and opened.
