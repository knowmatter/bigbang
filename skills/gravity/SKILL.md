---
name: gravity
description: Keeps a bigbang knowledge base and project skill up to date. Detects what changed in a project's sources and T0.yaml since the last run, rewrites only the affected pages, and records the changes in plain language in the changelog. Use when the user runs /gravity, asks to update or refresh a project's knowledge base, or asks whether a knowledge base is out of date.
---

# gravity

`/bigbang` builds a project's knowledge base once. `/gravity` keeps it true as the project changes. It finds what changed since the last completed run, works out which pages that affects, and rewrites only those pages. Then it records what changed in `changelog.md`, in plain language anyone can read.

gravity ships with bigbang and depends on it. `<bigbang>` below means the `bigbang` skill folder next to this one (`../bigbang/` from this file). If it isn't there, stop and tell the user to install bigbang alongside gravity.

`<bb>` below means `node <bigbang>/scripts/bb.mjs`, bigbang's script, run from the hub or the project folder. It needs Node.js 18 or later and no install. It finds what changed, corrects line numbers that only moved, hands you each affected page with its changes, and checks the result. You fetch the sources, judge and write.

- **Follow `<bb> next`.** Don't look for changed files or affected pages yourself where the script can.
- **Never say "unchanged" about the T0 unless `<bb> start` said so.**
- **Only `<bb> finish` completes a run.** Never set `"status": "complete"` in `state.json`, and never write `T0.last.yaml` or `run.json` yourself.
- **No Node.js, or no shell?** Do these steps by hand, as `references/change-detection.md` and "Without the script" in `<bigbang>/SKILL.md` say. Delete `.bigbang/run.json` if it exists, because it no longer matches, and say in the report that the result wasn't checked by bigbang's script.

For everything else, use whatever your tool offers to read and write files, run shell commands, fetch URLs and call MCP servers.

| File | Read it when |
|---|---|
| `references/change-detection.md` | Steps 2 and 3, and `--check` |
| `references/impact.md` | Step 4 |
| `references/scheduling.md` | The user asks to automate gravity, or the T0 has `schedule` |
| `<bigbang>/references/knowledgebase.md` | Writing or updating any page, the manifest, state or provenance |
| `<bigbang>/references/sources.md` | Reading a changed source; surveying new files |
| `<bigbang>/references/safety.md` | Before reading anything; before writing anything |
| `<bigbang>/references/project-skill.md`, `<bigbang>/references/install.md` | Step 9, refreshing the project skill |
| `<bigbang>/references/html.md` | Step 10, if `knowledgebase.html` is true |

## What the user typed

| Input | Action |
|---|---|
| A path to a T0.yaml, or a name such as `sample` (meaning `projects/<name>/T0.yaml` in the hub) | Update that project. |
| Nothing | Use `./T0.yaml` if it exists. Otherwise find the hub, list its `projects/*/T0.yaml` that have a knowledge base, and ask which one. |
| `--all` | Find the hub, then every `projects/*/T0.yaml` in it with a completed knowledge base, one after another. Show one combined plan, and ask at most once (step 6). |
| `--check` | Only report how far behind the knowledge base is. Change nothing (step 3 only). |
| `--dry-run` | Run steps 1–5 and show the plan, then stop. Change nothing. |
| `--only <id>` | Look for changes in that source only: a source id, a repo id from a collection, or a collection id (its listing and all its repos). Changes to the T0 itself are still applied. |
| `schedule` | Print the job that runs gravity on the T0's `gravity.schedule`. Follow `references/scheduling.md`. |

Flags combine: `/gravity --all --check` gives a freshness table for the whole hub.

Names and `--all` find the hub the same way bigbang does ("Finding the hub" in `<bigbang>/SKILL.md`): by walking up from the current folder to the folder that holds `projects/`. So they work from the hub root, from `projects/` or from inside a project folder. A path works from anywhere. `projects/T0.base.yaml` is a base, not a project: never treat it as one.

## The run

`<root>` is the folder that contains the T0.yaml.

### Step 1: Load

1. **Check the state.** Read `<root>/.bigbang/state.json`:
   - **Missing:** there is no knowledge base yet. Suggest `/bigbang` and stop.
   - **`status: in-progress`:** a bang was interrupted. Suggest `/bigbang` to resume it, and stop.
   - **`status: updating`:** a previous gravity run was interrupted. That's fine: carry on. The last completed state is still in place (see "Write the revisions last" in `knowledgebase.md`). `<bb> next` goes on where it stopped.
2. **Check the T0:** run `<bb> start <project>`. It checks the T0 and its base, and compares it with the last completed run. It changes nothing here, because a knowledge base exists. If it reports problems, pass them on and stop.

### Step 2: What changed in the T0

The output of `<bb> start` lists every key that changed, old → new, or says "unchanged". Follow `references/change-detection.md` § T0 for what each change means.

### Step 3: What changed in the sources

**With `--check`,** only look, and fetch nothing: follow `references/change-detection.md` § Collections and § Sources. Show a table of source | last revision | now | status (up to date / N commits behind / changed / not checked, with the reason). Lead with one plain sentence, e.g. "The Sample knowledge base is behind in 2 of 19 sources; run `/gravity sample` to update it." Then stop.

Otherwise:

1. **Collections and shared sources.** Follow `references/change-detection.md` § Collections and § `shared` sources: which repos came or went, and which library versions the project uses now.
2. **New sources** from step 2 or a collection: acquire them and record them in `state.json`, as bigbang does ("Step 3" in `<bigbang>/SKILL.md`). **Never change the revision of a source that was there before:** `<bb> finish` does that. The script compares with it.
3. **Run `<bb> changes`** (with `--only <id>`: `<bb> changes --source <id>`). It writes nothing. First it lists the clones to fetch, with the commands. Run those, then `<bb> changes` again. It then shows:
   - which files changed in each Git source and local folder;
   - which pages that affects, and why;
   - which pages somebody edited by hand;
   - which sources only you can compare.
4. **Wikis, web pages, packages and commands:** compare them as `references/change-detection.md` § Sources says.

**If nothing changed** in the T0 or any source, say "Everything is up to date (last updated <date>)" and stop. Write nothing.

### Step 4: Work out the affected pages

`<bb> changes` lists the pages that changed files affect. Add what it can't know, following `references/impact.md`:
- pages affected by changes in the T0, by new or removed sources, and by the sources you compared yourself;
- pages to **add** and to **delete**;
- whether the **project skill** needs refreshing, and whether the **HTML** needs rebuilding.

If the code changed but no page is affected, still do the last steps: `<bb> next`, the changelog, and `<bb> finish`, which makes a new map of the code.

### Step 5: Check for hand edits

`<bb> changes` names the pages that somebody edited by hand since the last run, and `<bb> next` says so again on the page itself. For each one that you're about to update or delete:

- Text inside `<!-- human -->…<!-- /human -->` blocks is always kept, so edits there are fine.
- If the page was also edited outside those blocks, tell the user what changed and ask:
  - **overwrite** the edit;
  - **skip** this page this time: it stays as it is, flagged in the report. Give "edited by hand, skipped" as the reason when `<bb> next` asks for the page; or
  - **keep the edit as a human note** by wrapping the edited text in human markers, then update the page around it.

Without the script, compare each page's SHA-256, computed with LF line endings, with its `hash` in `manifest.json`. If you can't compute it, never assume the page is unchanged: compare it with its last committed version, and say so in the plan.

### Step 6: Show the plan

Show, in one message:
- the T0 changes, key by key with old → new values, or "T0 unchanged", exactly as `<bb> start` reported it (it includes the base file, if the T0 uses `extends`);
- repos added to or removed from collections;
- the changed sources, with old → new revision and the number of files;
- the pages to update, add and delete, each with a short reason;
- whether the skill and the HTML will be refreshed;
- every `$ command` that will run.

Then:
- **Almost a new project:** if `knowledgebase.depth` changed, or more than half of the sources are new or gone, say that a fresh `/bigbang` may give a better result. Let the user choose. Many affected pages are no reason to ask: they are pages to look at, and often little on them has to change.
- **`--dry-run`:** stop here.
- **`$ command` sources:** if any will run and `safety.commands` is `ask`, ask once before running them. On a no, mark them "not checked" and carry on with the rest.
- **Otherwise** say that you are starting and go on without asking. For runs nobody is watching, see "Unattended runs" below.

Then set `state.json` `"status": "updating"` and `"gravity": { "started": <now> }`.

### Step 7: Read what the script can't show

`<bb> next` shows the changes in Git sources and local folders, page by page. Read the rest yourself, applying excludes and redaction (`<bigbang>/references/safety.md`), and write focused notes to `.bigbang/notes/<id>.md`, with `path#L` citations:

- **Changed wiki pages, web pages, packages and commands:** what each change means. The existing pages are your baseline, so you don't need to read unchanged parts again.
- **New sources:** read every file bigbang's depth table names ("Depth" in `<bigbang>/references/sources.md`), and take notes as in its survey.

`<bb> search "<words>"` searches every file of every source, and `<bb> open <id>:<path>#L10-L80` reads a part of one, without excluded files and secrets. Before you call something unknown, search for it in at least two ways.

### Step 8: Update the pages

**Run `<bb> next`** (with `--only <id>`: `<bb> next --source <id>` the first time), and do what it says until it has no more pages.

- It first corrects the citations whose lines only moved, on all pages. It also corrects them in the changelog, and the revisions on `sources.md`.
- Then it hands out each affected page with the statements to check, the old and new lines, and new files. `changelog.md` comes with the changed code that no page cites.
- Update the page. If nothing on it has to change, write down why, in the file it names. `<bb> finish` refuses while a page is open.
- **If a source can't be fetched,** it asks for a reason. Give one only after you tried, and say it in the report.

**Then the pages that need your judgment** (step 4): T0 changes, the sources from step 7, pages to add and delete, and the summary pages, by the cascade rules in `impact.md`.

For every page, follow `<bigbang>/references/knowledgebase.md` for the format and the audience layering (plain language first). Write each page with your file-writing tool, not through a shell command: Windows limits how long a command can be.

- **Update in place.**
  - Keep the page's structure, and every section whose citations still hold.
  - Rewrite only the sections the change touches.
  - Remove facts whose cited file or source is gone.
  - Add new facts, with citations.
- **Keep every human block** exactly as written, in its section. If its section no longer exists, put it at the end of the page under `## Notes from the team`.
- **Update `updated`** in the frontmatter. Update `summary` if it is no longer accurate.
- **New pages:** write them in full, as bigbang would.
- **Deleted pages:** remove them, and fix or remove every link to them in other pages.
- **Redaction** runs again on everything you write.
- **Leave the script's own parts alone:** "What was read" on `sources.md`, which describes the full bigbang run, and "Where the code is" on component pages and `architecture.md`, which `<bb> check` updates.

### Step 9: Changelog, project skill and check

1. **Add a changelog entry** at the top of `changelog.md`, or complete the one you began in step 8, in the format from `knowledgebase.md`:
   - **What changed in the project** comes first. Write it in plain language, leading with the effect on users or the business. Every item has a citation.
   - Then the pages updated, added and removed, and the source revision ranges.
2. **Refresh the project skill** if `impact.md` says so. Re-fill the template as in `<bigbang>/references/project-skill.md` and write `<root>/skills/<slug>/SKILL.md`. If `state.install` records an installed copy, reinstall it as in `<bigbang>/references/install.md`.
3. **Update `manifest.json`:** changed entries, removed pages gone, `generated` set to now. Leave the hashes alone: the check updates them, except on pages that somebody edited by hand and you left alone, so that edit stays visible.
4. **Run `<bb> check`** and fix what it reports. Problems on pages you wrote or were given block the run. Problems on other pages are warnings: mention them in the report, and fix one only if this run's changes caused it. Then read a sample of the citations you added, and confirm the cited lines say what the page claims.

### Step 10: HTML

If `knowledgebase.html` is true:
- regenerate the HTML for every page written or added (pages where only line numbers changed have it already);
- delete the HTML for deleted pages;
- regenerate `assets/nav.js` if pages were added, removed or renamed.

Follow `<bigbang>/references/html.md`.

### Step 11: Save state and report

Write these **last** (see "Write the revisions last" in `knowledgebase.md`):

1. `inventory/<id>.json` for wiki spaces read by page tree. Delete inventories of removed sources.
2. `state.json`:
   - the new revisions of the sources you compared yourself, and of new ones. `<bb> finish` records those of Git sources and local folders;
   - `collections` with the new repo lists;
   - removed sources gone;
   - `gravity.summary`: one plain sentence on what changed, for the history.
3. **Run `<bb> finish`.** It checks once more. Then it sets the status, revisions, `t0_hash` and `history`, removes the `gravity` field, and writes `T0.last.yaml`, `provenance.json`, a new map of the code and the receipt. If it reports a problem, fix it and run it again: the run isn't complete until it passes.

**Publish to universe**, as in bigbang step 9: from the hub root, run `npx bigbang-kb announce <slug>`. The universe moves the project's agent to the updated knowledge base. It does nothing when no universe is configured or running on this machine, and a failure never fails the run. Skip it in unattended runs (see below).

**Report** in plain language:
- what changed in the project, in 2–5 bullets that mirror the changelog entry;
- the pages updated, added and removed, as counts plus a link to `changelog.md`;
- pages skipped because of hand edits, and pages you left as they are, with the reason (`finish` prints them);
- sources that failed and why;
- whether the skill was refreshed;
- what the publish step said, in one line.

## Unattended runs

gravity may run with nobody watching: a scheduled job, a CI pipeline, or an AI tool in headless mode. The request or the environment says so. In that case:

- Don't ask anything in step 6. With `--dry-run`, just print the plan.
- **Never run `$ command` sources** unless `safety.commands` is `allow`. Mark them "not checked".
- **Never overwrite a hand-edited page.** Skip it and list it in the report.
- **Never start a fresh `/bigbang`,** even for large changes. Recommend one in the report.
- **Don't publish to universe.** The changes still need review; the hub's publish-on-merge job publishes them once they are merged.
- End with the report. The job that ran gravity decides what to do with the changes, e.g. open a pull request.

## Rules

All of bigbang's rules apply. Never invent; a name is not evidence, so read the code behind it; be read-only towards sources; read schemas only; no secrets in the output.

In addition:

- **Change only what changed.** Don't restyle, reorder or "improve" pages and sections that no change touched. Small, reviewable diffs are the point.
- **Keep page paths stable.** Other pages, the skill and people's bookmarks link to them.
- **Never lose human notes.**
- **The changelog is append-only.** Never edit past entries.
