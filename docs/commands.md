# Commands

There are two kinds:
- **`/bigbang` and `/gravity`** run inside your AI tool. How you start a skill can differ between tools; these are written as in Claude Code.
- **`npx bigbang-kb`** runs in a terminal, and needs [Node.js](https://nodejs.org) 18 or later.

Run them all in your knowledge hub. `<project>` is the project's folder name in `projects/`; a path to a `T0.yaml` works too for `/bigbang` and `/gravity`.

## `/bigbang`

| Command | What it does |
|---|---|
| `/bigbang <project>` | Builds the project's knowledge base and assistant from its T0. If it was interrupted, run it again to continue. |
| `/bigbang` | Uses the `T0.yaml` in the current folder, or lists the hub's projects and asks which one. |
| `/bigbang init <where>` | Drafts a T0 for you to check and complete. |

If the knowledge base already exists, `/bigbang` doesn't rebuild it; use `/gravity` to update it. To start over, ask for a fresh run.

**`<where>`** is one of:

| Start from | Example |
|---|---|
| A wiki page about the project | `/bigbang init https://wiki.example.com/pages/shop` or `mcp://wiki/spaces/SHOP/pages/Overview` |
| One repository | `/bigbang init https://github.com/my-org/my-app` |
| A whole project or org | `/bigbang init https://github.com/my-org` |
| A folder (default: the current one) | `/bigbang init ../my-project-repos` |

| Option | What it does |
|---|---|
| `--name <name>` | The project's name. Default: taken from the page, URL or folder. |
| `--pages <n>` | From a wiki page: the most pages to read. Default: 20. |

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
| `--quiet` | Prints errors only. |

`npx bigbang-kb --help` and `--version` do what you'd expect.

## Environment variables

Set these where bigbang runs. All are optional.

| Variable | What it does |
|---|---|
| `BIGBANG_UNIVERSE_URL` | Universe's address, when it isn't on port 4100 of the same machine. See [Connect bigbang to universe](connect-universe.md). |
| `BIGBANG_UNIVERSE_TOKEN` | The token for publishing to a universe that needs one. |
| `BIGBANG_CACHE` | An absolute path for the clones bigbang makes, e.g. on a larger disk. Default: `.bigbang-cache/` in the hub. |

Universe has its own settings, listed in the [universe README](../universe/README.md#settings).
