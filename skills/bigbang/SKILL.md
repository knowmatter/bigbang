---
name: bigbang
description: Builds a standardized knowledge base and a project-specific assistant skill for one software project from its T0.yaml (a single repo up to a whole git project of 100+ repos, plus shared libraries, docs, environments and live log or monitoring systems). Use when the user runs /bigbang, asks to create or initialize a T0.yaml, or wants a knowledge base or project skill generated for a project.
---

# bigbang

bigbang turns one project's scattered engineering artifacts into:

- `knowledgebase/`: a standardized, cited knowledge base;
- `skills/<slug>/`: a skill that answers questions about the project, e.g. `/sample`;
- `.bigbang/`: state that `/gravity` uses to keep the knowledge base up to date, and a map of all the code.

All three are written **next to the T0.yaml**. The project skill is also installed into the AI tool you are running in, when possible.

**A script leads the run; you read, judge and write.** The script comes with this skill and needs only Node.js 18 or later, no install. It checks the T0, hands you the files to read, records what was read and searched, and checks the result. `<bb>` below means `node <skill>/scripts/bb.mjs`, run from the hub or the project folder.

- **Do what it prints, and don't work around it.** Every command ends with what to do next. When it refuses, fix what it names.
- **Only `<bb> finish` completes a run.** Never set `"status": "complete"` in `state.json`, and never write `T0.last.yaml`, `run.json` or `code-map.jsonl` yourself. The publish step checks them again.
- **Never report what the script didn't confirm.** Say "unchanged", "read" or "checked" only when its output says so.
- **No Node.js, or no shell?** Check with `node --version`. Then follow "Without the script" at the end of this file.

For everything else, use whatever your tool offers to read and write files, run shell commands, fetch URLs and call MCP servers. Where a step names an optional capability (such as subagents) and your tool lacks it, do the step the plain way.

Files in this skill folder (`<skill>` below means the folder containing this SKILL.md):

| File | Read it when |
|---|---|
| `scripts/bb.mjs` | Never needed: run it. `<bb> --help` lists its commands |
| `T0.yaml` | Writing a new T0 (the template) |
| `examples/large-project.T0.yaml`, `examples/hub.T0.base.yaml` | Writing a T0 for a large project, or a base T0 (`projects/T0.base.yaml`) |
| `t0.schema.json` | Looking up a T0 key; the script checks the T0 against it |
| `references/sources.md` | Steps 3 and 4, reading sources |
| `references/safety.md` | Before step 3, and before writing any KB file |
| `references/knowledgebase.md` | Step 5, writing the KB |
| `references/project-skill.md` | Step 6, writing the project skill |
| `references/install.md` | Step 7, installing the project skill |
| `references/html.md` | Step 8, only if `knowledgebase.html: true` |
| `references/init.md` | Running `/bigbang init` |

Read a reference when you reach its step, not all at once.

## What the user typed

The text after `/bigbang` decides what to do:

| Input | Action |
|---|---|
| A path ending in `.yaml` or `.yml` | Bang that T0. |
| `init [<source> ...]` | Draft a T0 from one or more sources, in any mix: a folder to scan (default: the current one), a repo's URL, a git host project or org whose repos to list, a project's wiki page. If the project already has a T0, offer to add them to it. Follow `references/init.md`. |
| A name, e.g. `sample` | Find `projects/<name>/T0.yaml` in the hub (see "Finding the hub" below). If it doesn't exist, offer to run init for that name. |
| Nothing | Use `./T0.yaml` if it exists. Otherwise find the hub, list every `projects/*/T0.yaml` in it and ask which one. If there are none, offer init. |

**Finding the hub.** The hub is the folder that holds `projects/`; it can be any repository, and nothing records where it is. To find it, start in the current folder and move up one parent at a time. Stop at the first folder that contains `projects/<name>/T0.yaml` (for a name) or a `projects/` folder with at least one `*/T0.yaml` (otherwise). Don't go above the root of the git repository the current folder is in. That way names work from the hub root, from `projects/`, or from inside any project folder. If no hub is found, say where you looked and ask for the T0's path.

`projects/T0.base.yaml` is a base T0 (see `examples/hub.T0.base.yaml`), not a project: never list or bang it.

**If `knowledgebase/` already exists** next to the T0 and has a `manifest.json`, don't rebuild. Tell the user the project already exists and that `/gravity` updates it. Rebuild only if they explicitly ask for a fresh bang. In that case, after confirming:

1. **Save the human notes.** If any page contains `<!-- human -->` blocks, copy each block, with its page path and section heading, to a temporary file outside `knowledgebase/`.
2. **Save the changelog.** Copy the existing entries of `changelog.md`.
3. **Delete** `knowledgebase/`, `skills/<slug>/` and `.bigbang/`.
4. **Run the bang.**
5. **Restore the human notes.** Put each human block back into the same page and section, if they still exist. List any block that couldn't be placed.
6. **Restore the changelog.** Put the saved changelog entries back below the new bang entry.

**If `.bigbang/state.json` exists with `"status": "in-progress"`**, a previous run was interrupted. Offer to continue it: `<bb> start <slug>` and then `<bb> next` pick up where it stopped, with everything already read and noted.

**If it says `"status": "updating"`**, a `/gravity` run was interrupted. The knowledge base is intact, so suggest running `/gravity` again rather than a new bang.

## The bang

Below, `<root>` means the folder that contains the T0.yaml, and `<slug>` is the project slug.

### Step 1: Load and check the T0

Run `<bb> start <what the user typed>`: a project name or a path, or nothing. It

- finds the hub and the T0, checks it against the schema and merges its base (`extends`);
- checks what the schema can't: unique ids, environments, references, environment variables, local paths;
- compares the T0 key by key with the last completed run;
- begins the run: `.bigbang/state.json` with `"status": "in-progress"`, `.bigbang/.gitignore` and `.gitattributes`.

If it reports problems, pass them on with how to fix each, and stop. Nothing has been read yet.

The rules it applies, for reference:
- **Merging a base:** maps (`environments`, `glossary`, `sources.shared`, `sources.docs`, `live`, `safety`, `knowledgebase`) merge by key, with the project's T0 winning; `conventions` are joined, base first. Every later step works on this **resolved T0**.
- **Slug:** `project.slug`, else `project.name` in lowercase, with each run of other characters than `a-z0-9` replaced by `-`.
- **Defaults:** `knowledgebase`: `depth: standard`, `diagrams: mermaid`, `html: false`; `assistant`: `name: <slug>`, `install: true`; `gravity`: `triggers: [manual]`; `safety`: `redact_secrets: true`, `commands: ask`, `live: allow`; sources in `shared`: `depth: quick`.

### Step 2: Show the run plan

First **expand collections** (`references/sources.md`, "Collections"): list the repos of every source whose `from` is a whole project, org, group or folder, apply `repos`, skip archived repos, and turn each repo into its own source with the repo name (plus `prefix`) as its id. If an expanded id clashes with another source, stop and suggest a `prefix`.

Show the user, in one message, what `start` printed plus the expanded collections:

- the project name and slug, the base file if `extends` is used, and the output folders (`<root>/knowledgebase`, `<root>/skills/<slug>`, `<root>/.bigbang`);
- the cache folder that clones and snapshots will go into ("Where fetched material goes" in `references/sources.md`), and the repos already in it;
- a table of sources: id, section (project, shared, docs), how it will be read (local, git clone, URL fetch, MCP, package lookup, command), and `ref` if set. A collection is one row with its repo count ("parcel: 97 repos"), followed by the list of repo names, compact;
- the environments, and the live systems with how each is reached (MCP, command, links only). Live systems are not read for content; say so;
- that `shared` sources are read only if the project uses them, at the version it uses (decided in step 3);
- every `$ command` exactly as it will run, after `${env:...}` expansion is applied **inside the shell**. Show `${env:NAME}`, not the value;
- the depth, and whether HTML and the skill install are on.

Then say that you are starting, e.g. "Downloading 1 repository and building the knowledge base…", and **go on without asking**. Running `/bigbang` is the go-ahead to clone, fetch and write the output.

**The one exception is `$ command` sources**, which run arbitrary commands on the user's machine. If the plan has any and `safety.commands` is `ask`, ask once before starting. A yes covers the commands listed; on a no, mark those sources as skipped and carry on with the rest. If it is `deny`, mark them as skipped without asking.

### Step 3: Acquire sources

Follow `references/sources.md` and `references/safety.md`.

- **Record every source in `state.json`** as soon as you have it (format in `references/knowledgebase.md`). The script finds the files through it, and `<bb> next` names any source that is missing or doesn't match. Each source gets a kind and a revision:
  - git: the commit SHA;
  - a local path inside a git work tree: its HEAD SHA;
  - anything else: a content hash, or the fetch time plus ETag.
- **Order:** acquire `project` and `docs` sources first. Then, for each `shared` source, find whether and at which version the project uses it, **before** acquiring it ("Shared sources: who uses them, and which version" in `references/sources.md`). Unused shared sources are not cloned or read. Used ones are read at the version in use.
- Remote material goes into the cache: `BIGBANG_CACHE` if set, else `<hub>/.bigbang-cache/` in a hub, else `<root>/.bigbang/cache/`. Git clones there are shared between projects ("Where fetched material goes" in `references/sources.md`). Record each source's cache folder in `state.json`. Local paths are read in place.
- Large wiki spaces are read tree first, then by relevance ("Large docs sources" in `references/sources.md`). For those, also write `.bigbang/inventory/<id>.json` with the pages read and skipped.
- Collections: record the expanded repo list in `state.collections.<id>` (format in `references/knowledgebase.md`).
- **A source that fails is recorded and skipped; the run continues.** Failures include a clone error, missing MCP server, denied command or HTTP error. Record the reason in `state.json` and say it in `sources.md` and `open-questions.md`. Stop the run only if every source failed.

### Step 4: Read and compare

Run `<bb> next`, do what it asks, and run it again, until it asks for the page plan (step 5).

**Read everything it prints.** Don't cut its output with `head` or `tail`: you would take notes on something you never saw. The last line is the command for the next step, often with a `--code`. Run it as it is printed. If you don't have that line, your tool cut the output: get it again in smaller pieces with `--again --max-chars 8000`.

**Reading.** The script chooses the files that must be read (`references/sources.md`, "Depth") and prints them in packets, with line numbers and secrets removed. That includes the most important code. The rest of the code goes on a map, so that it can be found and opened later.

- **Write the notes for each packet** to the file it names, before you ask for the next one. For every file: the facts the pages will need, each with its line, or "nothing relevant". `references/sources.md`, "Survey checklist", says what to look for in each kind of file.
- **Mark `CONFLICT:`** when two places can't both be true, including a document that disagrees with the code. Don't mark places that agree.
- You will be asked to settle every conflict, and the run can't finish before that.
- **When a source is finished,** write its summary to `<root>/.bigbang/notes/<id>.md`: what it is, its components and entry points, and what it **seems to be and how it relates to the rest**, with the evidence ("Inferring roles and relations" in `references/sources.md`). A source can hold several components (a monorepo): name each one, because every component gets its own page.
- **Leave a file out only for a good reason:** `<bb> next --skip <id>:<path or glob> --reason "<why>"`. The reason is published on the sources page. "To save time" isn't one.
- Notes on `shared` sources cover only what this project uses: which repos use it at which version, the version read, the parts of the API it calls, the settings it configures.

If your tool can run subagents, let them read at the same time, one per source: `<bb> next --source <id>`. For a large source, use several, each with its own `--worker <name>`. Give each one this step's instructions. This also keeps your own context small, because **later steps work from the notes**.

**Comparing.** When everything is read, `next` lists the conflicts you noted, and what the script found itself: dead links, folders and names that don't exist, ports that differ. Look each one up in the code or config with `<bb> search` and `<bb> open`, and write a verdict: `contradiction`, `fine` or `unsure`, with the place that settles it. A document isn't proof of itself, and half true is a contradiction. What a setting does is in the code that reads it, so look there. A contradiction means both places can't be true. Two programs with their own settings, or an old and a new way that both still work, are `fine`.

**Two more commands, here and in step 5:**
- `<bb> search "<words>"` searches every file of every source, also those that weren't read.
- `<bb> open <id>:<path>#L10-L80` reads a file or a part of it.

Use these rather than your tool's own search and file reading for sources: they apply the excludes and the redaction, and they are recorded.

### Step 5: Write the knowledge base

Keep running `<bb> next`. It leads the writing too:

1. **The page plan.** Write `<root>/.bigbang/notes/page-plan.md`: which component, API and database pages this project needs, and the folders or files each one is about. For a component, name its whole folder. Code that is no component, such as shared packages, gets an `other:` line, so that no large part of the code is overlooked. Found another component later? Add it to the plan.
2. **One page at a time.** For each page, `next` prints what it must contain and your own notes for it. By now you no longer have most of what you read in view, so **write from these notes, not from memory**, and look up details with `<bb> search` and `<bb> open`. Write the page, then run `next` again.
3. **What reached no page.** At the end, `next` lists the files whose facts are cited nowhere. Add what a reader would look for. For the rest, say why in `<root>/.bigbang/notes/left-out.md`.
4. **The second look.** When `<bb> check` finds nothing else wrong, `next` puts what you wrote next to the sources once more: every contradiction and unknown, every statement that only a document or a comment supports, and every one whose names aren't in the lines it cites. For each unknown it adds the parts of the code most likely to answer it, also from files you never opened: read them, because many unknowns turn out to be answered there. Compare the words with the lines, then correct the page, or write in `<root>/.bigbang/notes/second-look.md` why the statement stands. This is where false statements are caught, so don't hurry through it.

**Never write that something "was not checked" or "isn't in the lines read".** Check it. The script refuses such sentences.

Follow `references/knowledgebase.md` for:
- the fixed layout and page format;
- citations;
- what each page must contain;
- how `depth` changes what you read.

Apply redaction (`references/safety.md`) to everything you write.

Inferences become part of the KB, not guesses hidden in prose: each component's role, exposure, related sources and the evidence for them go into `manifest.json` and onto its page. `notes` in the T0 override any inference.

**Before you call something unknown, search for it** in at least two ways, and open what looks like an answer. `open-questions.md` keeps contradictions, unknowns and things you didn't read apart; its format is in `references/knowledgebase.md`, with the **questions a team asks**. Go through those before you write it: what the sources don't say about running the project is as useful to the team as what they do say.

Write the first entry of `changelog.md`, and `manifest.json` last. Then:

1. **Run `<bb> check`.** It checks the citations, links, pages, manifest and open questions, and that every page got its notes. It also fills in the page hashes, adds what was read to `sources.md`, and adds "Where the code is" to each component page and "Where the other code is" to `architecture.md`. Fix what it reports. When only the second look is left, it sends you back to `next`; run `check` again after that, until it passes.
2. **Check by reading,** for a sample of about 15 citations spread over the pages, that the cited lines say what the page claims (`<bb> open`). The script can't judge that.

### Step 6: Write the project skill

Follow `references/project-skill.md`. Fill `<skill>/templates/project-skill.SKILL.md` and write it to `<root>/skills/<slug>/SKILL.md`.

### Step 7: Install the project skill

If `assistant.install` is true, follow `references/install.md`.

### Step 8: HTML site

Only if `knowledgebase.html` is true: follow `references/html.md` and write `<root>/knowledgebase/html/`.

### Step 9: Finish

1. **Run `<bb> finish`.** It repeats all checks. When they pass, it completes `state.json`, writes what `/gravity` compares with (`T0.last.yaml`, `provenance.json`, and the file lists in `inventory/` for local folders), and writes the map of the code, `code-map.jsonl`, and the receipt `run.json`. When they don't, it says what to fix; the run isn't complete until it passes.
2. **Publish to universe.** From the hub root, run `npx bigbang-kb announce <slug>`. It sends the knowledge base to a universe if one is configured (`BIGBANG_UNIVERSE_URL`) or running on this machine, and does nothing otherwise. The universe then creates or updates the project's agent. If Node isn't available, skip this and say that `npx bigbang-kb announce <slug>` publishes later. A failure here never fails the run: report it in one line. The one to act on is "didn't pass the check": run `<bb> check`, fix it, and run `<bb> finish` again.
3. Report to the user, briefly, with the numbers `finish` printed:
   - the pages written, as a count plus the path to `index.md`;
   - how many files were read, and what was skipped or over the limit and why;
   - how much of the code was read, and that the rest is on the map: the assistant finds it there and opens it when someone asks;
   - the sources skipped and why;
   - the number of contradictions and unknowns, and the one or two that matter most, in the words of the page;
   - what bigbang itself is missing, such as environments or live systems in the T0. This belongs here, not on `open-questions.md`;
   - if the T0 has no `environments` and the KB inferred some, a ready-to-paste `environments:` block for the T0, so the next run can rely on it;
   - where the skill was installed and how to call it (`/<slug>`);
   - what the publish step said, in one line, e.g. "Published to universe: agent Online Boutique created", or "No universe found";
   - that `/gravity` keeps the KB current, and `/gravity <slug> --check` shows whether it is behind;
   - that the folder is ready to commit, except `.bigbang/notes/` and the cache, which are git-ignored.

## Rules that apply throughout

- **Never invent.** Every fact in the KB comes from a source, a convention or a note in the T0, and carries a citation. Mark inferences as `(inferred)` and record their evidence. If a page or section has no source material, leave it out and add it to `open-questions.md`.
- **A name is not evidence.** What a file, function, setting or job is called tells you where to look, not what it does. Read the code that does it, and write what that code says. If you can't read it, leave it out or list it as unknown.
- **A value is a claim too.** A default, a limit, "not set" and "none" come from the line that sets the value, or the place where it would be set. Read it, and cite it. Count with a command, or leave the number out: an estimate is a guess.
- **Read-only towards sources.** Never modify, commit to, or push to a source repo, wiki, database or any system you read from.
- **Live systems are not sources.** bigbang does not read logs, metrics or tickets to build the KB. It may note identifiers that a live system exposes (log index names, dashboard names, alert rules) when they are in the sources or a quick read-only listing shows them, never data. Don't run commands other than those in `$ command` sources, plus this skill's script and read-only helpers: `git clone`, `git rev-parse`, `git log`, listing files and computing hashes. The one exception is the publish step's `npx bigbang-kb announce`.
- **Schema, not data.** For databases, read structure only. Never read or copy row data.
- **No secrets in output.** Follow `references/safety.md`. Never print secrets in chat either.
- **Paths.** Resolve paths in T0 relative to `<root>`. Write paths in the KB and state files with forward slashes, relative to `<root>` or to the source root.
- **Write files with your file-writing tool,** one page per call. Don't pass page contents through a shell command: Windows limits how long a command can be, and quoting can corrupt the text. If the shell is all you have, write one file per command, and split a long page into several appends.
- **Tell the user about their project, not about your work.** Keep progress messages short and say what is happening ("Reading 12 services…"). Leave out internal checks, retries that succeeded and how you read the command. Always report what affects the result: skipped or failed sources, and anything the user must fix.
- **Say "run bigbang" to the user,**.
- **Ask, don't guess, about scope.** Ask the user when something about scope is ambiguous, e.g. a monorepo with unrelated projects. Don't ask about things you can find out by reading.

## Without the script

Only when Node.js 18 or later isn't available, or your tool can't run commands. The knowledge base is the same; what is lost is the proof of what was read.

- **Step 1:** check the T0 against `<skill>/t0.schema.json` and the rules in step 1 yourself. Create `.bigbang/` with `state.json` (`"status": "in-progress"`, `"completed_steps": []`, format in `references/knowledgebase.md`) and `.gitignore` (`cache/` and `notes/`), and `.gitattributes` (`* text=auto eol=lf`) next to the T0. After each step, append its number to `completed_steps`; a resumed run starts at the first one missing.
- **Step 4:** list each source's files, apply the excludes (`references/safety.md`), and read every file that `references/sources.md`, "Depth", names for the configured depth, **in full**. Write the notes per source to `.bigbang/notes/<id>.md`. For the key code, take the files that bring the most parts together, at least one per component. Then take what you marked `CONFLICT:` and look each one up.
- **Step 5:** before you write a page, reread the notes that belong to it; don't write from memory. At the end, go through all notes once more and add what is on no page. Search all sources before calling anything unknown. Check every citation by hand: the path exists, the lines are within the file. Compute the page hashes for `manifest.json`.
- **Step 9:** copy the T0 to `.bigbang/T0.last.yaml` (with `extends`, the resolved T0 as YAML), set `state.json` to `"status": "complete"` with the finish time and a `history` entry. Write `provenance.json`, and `inventory/<id>.json` for local folders outside Git (formats in `references/knowledgebase.md`). Don't write `run.json` or `code-map.jsonl`.
- **Say so:** add the line "What was read wasn't checked by bigbang's script." to `sources.md`, and tell the user the same.
