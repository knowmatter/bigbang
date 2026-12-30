# Commands

There are two kinds:
- **`/bigbang` and `/gravity`** run inside your AI tool. How you start a skill can differ between tools; these are written as in Claude Code.
- **`npx bigbang-kb`** runs in a terminal, and needs [Node.js](https://nodejs.org) 18 or later.

While it works, `/bigbang` runs a script of its own, `bb.mjs`, from the skill's folder. You may see it in your AI tool; you don't need to run it yourself.

Run them all in your knowledge hub. `<project>` is the project's folder name in `projects/`; a path to a `T0.yaml` works too for `/bigbang` and `/gravity`.

## `/bigbang`

| Command | What it does |
|---|---|
| `/bigbang <project>` | Builds the project's knowledge base and assistant from its T0. If it was interrupted, run it again to continue. |
| `/bigbang` | Uses the `T0.yaml` in the current folder, or lists the hub's projects and asks which one. |
| `/bigbang init <where> ...` | Drafts a T0 for you to check and complete, or adds to the one you have. |

If the knowledge base already exists, `/bigbang` doesn't rebuild it; use `/gravity` to update it. To start over, ask for a fresh run.

**`<where>`** is one or more of these, in any mix:

| Start from | Example |
|---|---|
| A wiki page about the project | `/bigbang init https://wiki.example.com/pages/shop` or `mcp://wiki/spaces/SHOP/pages/Overview` |
| One repository | `/bigbang init https://github.com/my-org/my-app` |
| A whole project or org | `/bigbang init https://github.com/my-org` |
| A folder (default: the current one) | `/bigbang init ../my-project-repos` |

| Option | What it does |
|---|---|
| `--name <name>` | The project's name. Default: taken from the page, URL or folder. |
| `--pages <n>` | From wiki pages: the most pages to read, all together. Default: 20. |

**Several at once.** Separate them with spaces, and put an address that contains a space in quotes:

```text
/bigbang init https://github.com/my-org/shop https://github.com/my-org/payments "mcp://wiki/spaces/SHOP/pages/Shop Overview"
```

You get one T0 with all of them. A repository you give twice, e.g. as a folder and as a URL, is listed once. A source that can't be read is written as a comment, with the reason.

**Adding to a T0 you have.** Give the project's name:

```text
/bigbang init https://github.com/my-org/invoices --name shop
```

It asks whether to add to the T0 or start over. Adding only inserts lines: everything you wrote stays as it is.

## `/gravity`

| Command | What it does |
|---|---|
| `/gravity <project>` | Updates the knowledge base to match what changed in the sources and the T0. |
| `/gravity <project> --check` | Says how far behind the knowledge base is. Changes nothing. |
| `/gravity <project> --dry-run` | Shows which pages it would update, and why. Changes nothing. |
| `/gravity <project> --only <id>` | Looks for changes in one source only. Changes to the T0 still apply. |
| `/gravity --all` | Every project in the hub. Works with the options above, e.g. `/gravity --all --check`. |
| `/gravity schedule` | Prints CI jobs that run gravity on a schedule and publish merged changes to universe. It doesn't create them. |

## `npx bigbang-kb init`

Installs the skills into the current folder and makes it a knowledge hub.

| Option | What it does |
|---|---|
| `--tool <name>` | The AI tool: see below. Default: detected from the folder, otherwise it asks. |
| `--dir <path>` | The hub folder. Default: the current one. |
| `--force` | Replace skills that are already installed. |

| `--tool` | Skills folder |
|---|---|
| `claude` | `.claude/skills` |
| `copilot` | `.github/skills` |
| `codex` | `.agents/skills` |
| `cursor` | `.cursor/skills` |
| `gemini` | `.gemini/skills` |

## `npx bigbang-kb update`

Replaces the installed skills with the version you run it from. For the newest one: `npx bigbang-kb@latest update`. It never changes your projects. It takes `--tool` and `--dir` too.

## `npx bigbang-kb announce`

Publishes knowledge bases to universe. bigbang and gravity run it for you at the end of a run, so you need it only to publish by hand, e.g. when you start universe later.

| Command | What it does |
|---|---|
| `npx bigbang-kb announce <project>` | Publishes one or more projects. |
| `npx bigbang-kb announce --all` | Publishes every project in the hub. |
| `npx bigbang-kb announce --withdraw <project>` | Archives the project's agent in universe. Publishing the project again restores it. |

| Option | What it does |
|---|---|
| `--url <address>` | Universe's address, for this command only. |
| `--dir <path>` | The hub folder. Default: the current one, or the nearest one above it. |
| `--require-verified` | Refuses a knowledge base that was built without bigbang's checks. |
| `--quiet` | Prints errors only. |

Before publishing, it checks each knowledge base, as `verify` below does. It refuses one that doesn't pass.

## `npx bigbang-kb verify`

Checks finished knowledge bases without AI, e.g. in CI. Every bigbang and gravity run ends with a receipt, `.bigbang/run.json`: what was read, what was skipped and why, and a fingerprint of every page and of the code map. `verify` compares it with the files. It exits with an error when something doesn't match.

| Command | What it does |
|---|---|
| `npx bigbang-kb verify <project>` | Checks one or more projects. |
| `npx bigbang-kb verify --all` | Checks every project in the hub that has a knowledge base. |

| It says | Meaning |
|---|---|
| `verified` | The files are as the last run left them, and everything that had to be read was read or skipped with a reason. Pages edited by hand since are named. |
| `pages verified, reading not recorded` | The pages were checked by a gravity run, but the knowledge base was first built without bigbang's checks. |
| `not verified` | There is no receipt: an older knowledge base, or one built without Node.js. This is an error only with `--require-verified`. |
| `didn't pass the check` | A page is missing, a link is broken, or the run was never finished. |

It proves what the AI was given to read, not that it understood it. It takes `--dir`, `--quiet` and `--require-verified` too.

`npx bigbang-kb --help` and `--version` do what you'd expect.

## Environment variables

Set these where bigbang runs. All are optional.

| Variable | What it does |
|---|---|
| `BIGBANG_UNIVERSE_URL` | Universe's address, when it isn't on port 4100 of the same machine. See [Connect bigbang to universe](connect-universe.md). |
| `BIGBANG_UNIVERSE_TOKEN` | The token for publishing to a universe that needs one. |
| `BIGBANG_CACHE` | An absolute path for the clones bigbang makes, e.g. on a larger disk. Default: `.bigbang-cache/` in the hub. |

Universe has its own settings, listed in the [universe README](../universe/README.md#settings).
