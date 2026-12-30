# bigbang

**The answers are in your code. Let the whole company ask.**

bigbang reads a project's repos, docs and configs, and builds a knowledge base with sources. universe gives every project its own AI agent, so anyone can ask in the browser. Open source, and you run it yourself.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

**See bigbang and universe in two minutes:**

https://github.com/user-attachments/assets/64262cbc-7780-4532-b1df-878845d58a7f

> **Status: early stage.** bigbang has been tested end to end in Claude Code and GitHub Copilot; OpenAI Codex and Cursor are untested so far. Universe has had its first release (0.1.0). Try it, break it and tell us what happened. See the [roadmap](#roadmap).

**See a real one:** [knowmatter/demo-online-boutique](https://github.com/knowmatter/demo-online-boutique) holds the knowledge base and assistant that bigbang generated from Google's Online Boutique, with the knowledge base pages exactly as bigbang wrote them. Read it on GitHub, or clone it and ask `/online-boutique` questions.

**Contents:** [What are bigbang, gravity and universe?](#what-are-bigbang-gravity-and-universe) · [How to try it](#how-to-try-it) · [Install and use universe](#install-and-use-universe) · [Install and use bigbang](#install-and-use-bigbang) · [What it looks like](#what-it-looks-like) · [What you get](#what-you-get-after-bigbang) · [Using it across a company](#using-bigbang-across-a-company) · [Safety and privacy](#safety-and-privacy) · [Troubleshooting](#troubleshooting) · [Documentation](#documentation) · [Roadmap](#roadmap) · [Contributing](#contributing)

---

## What are bigbang, gravity and universe?

**Today, engineering knowledge is scattered.**

- Code is in Git repositories.
- API definitions are elsewhere.
- Infrastructure and deployment configs are somewhere else.
- Architecture decisions are in documents and wikis.
- Operational knowledge is spread across teams.

**Your AI tool sees almost none of it.** It sees the repository you have open and guesses the rest.

**People have the same problem.** New team members spend weeks piecing it together. Product owners wait for the one person who knows. Support has to find out what an alert means and who owns it.

**bigbang brings it together, one project at a time.** You list your sources once in a small `T0.yaml` file and run `/bigbang`. It reads them and creates:

- **A knowledge base for your AI to work from.** It covers the architecture, components, APIs, data, deployment and operations, and every fact cites its source. People can read it too, as markdown or as a website.
- **An assistant that knows your project,** e.g. `/my-project`. An engineer can ask *"how does an order reach the database?"* and a product owner can ask *"what happens if a book sells out during checkout?"* Both get an answer they can follow, with sources.

**gravity keeps it up to date.** When the project changes, run `/gravity` and it updates the knowledge base to match.

**universe puts every project in the browser.** It's a self-hosted web app where anyone in the company picks a project's agent and asks it anything, without an AI coding tool. bigbang publishes each knowledge base to it, so you never create an agent by hand. *(early)*

### The names

bigbang borrows its vocabulary from cosmology. It's a little playful, and it maps to how the pieces fit together.

| Name | What it is |
|---|---|
| **`T0.yaml`** | The project's configuration. Time doesn't exist before the big bang; T0 is where it starts. |
| **`/bigbang`** | Creates the project's knowledge base and assistant from its T0. |
| **`/gravity`** | Keeps the knowledge base up to date as code, configs and tools change. It makes things that are floating around fall into place. |
| **universe** | A self-hosted web app where anyone in the company chats with an agent for each project, built on its knowledge base. *(early)* |

### How it works

```mermaid
flowchart LR
    sources["Git repos · CI/CD · Registries<br/>API specs and gateways · DB schemas<br/>Docs and wikis · Infrastructure · Monitoring"]
    t0["T0.yaml"] --> run["/bigbang"]
    sources --> run
    run --> kb["knowledgebase/"]
    run --> skill["skills/#lt;project#gt;/"]
    skill --> tools["Claude Code · Copilot · Codex · Cursor"]
    gravity["/gravity"] -. keeps up to date .-> kb
    kb -. published to .-> universe["universe: one agent per project"]
```

### Why bigbang

- **Made for any AI tool.** bigbang is a set of agent skills in the open `SKILL.md` format, which Claude Code, GitHub Copilot, OpenAI Codex, Cursor and other tools support. It has been tested in Claude Code and GitHub Copilot so far.
- **It shows what it read.** A small script inside the skill picks the files that must be read, checks every citation and link, and doesn't let a run finish with gaps it can see. What was read, what was skipped and why is in the knowledge base, next to the contradictions it found between your docs and your code.
- **No new connectors, and bigbang needs no server.** It uses the access your AI tool already has: your files, `git`, your shell, and any MCP servers you've connected. (MCP servers are connectors your AI tool can use to reach other systems, e.g. Confluence, Jira, Grafana or a database.)
- **Live answers too.** If you've connected your log, monitoring or ticket systems, the assistant can look things up there, e.g. *"why are orders failing in production right now?"*

## How to try it

### What you need

- **For bigbang:**
  - an AI coding tool that supports `SKILL.md` skills, e.g. Claude Code;
  - `git`;
  - [Node.js](https://nodejs.org) 18 or later, for the one-line installer and for the script that checks bigbang's work. Without it bigbang still runs, but nothing confirms what was read;
  - read access to the project's sources: the repos, and any wiki or other systems you want included.
- **For universe (optional):** [Docker](https://docs.docker.com/get-docker/) and an API key for a model provider (Anthropic by default; OpenAI and local models through Ollama can be configured).

### Two parts, in this order

1. **[Install and use universe](#install-and-use-universe)** (optional): the web app where each project gets an agent.
2. **[Install and use bigbang](#install-and-use-bigbang)**: builds the knowledge base and the assistant, and keeps them up to date with gravity.

Start universe first, and each project's agent appears in it on its own as soon as its bigbang run finishes.

## Install and use universe

> **Universe is optional.** It needs Docker and an API key for a model provider, and each answer costs a little.
> Prefer to start with bigbang alone? It gives you a knowledge base, `/gravity` to keep it up to date, and an assistant named after your project in your AI tool. [Skip universe for now and go to Install and use bigbang](#install-and-use-bigbang).
> You can start universe any time later. Projects you've already run bigbang on then need one command to show up in Universe: `npx bigbang-kb announce --all`, run in your knowledge hub.

Put your API key in a `.env` file and start the ready-made image:

```bash
echo "ANTHROPIC_API_KEY=..." > .env      # or another provider's key: see .env.example
docker run -d --name universe --restart unless-stopped \
  -p 127.0.0.1:4100:4100 --env-file .env -v universe-data:/data \
  ghcr.io/knowmatter/universe:latest
```

On Windows PowerShell:

```powershell
Set-Content -Path .env -Value "ANTHROPIC_API_KEY=..." -Encoding ascii
docker run -d --name universe --restart unless-stopped `
  -p 127.0.0.1:4100:4100 --env-file .env -v universe-data:/data `
  ghcr.io/knowmatter/universe:latest
```

Open http://127.0.0.1:4100. **The page is empty for now:** your first project's agent appears there once you run bigbang on it, in the next part.

- [`universe/.env.example`](universe/.env.example) lists every setting: other model providers' keys (OpenAI, or a local model through Ollama), the model, whether agents may read source code, the question log, and team mode. Add the ones you need to your `.env`, one `NAME=value` per line.
- `-v universe-data:/data` keeps the agents, conversations and knowledge in a volume, so they survive updates. `127.0.0.1:` keeps universe reachable from this machine only.
- **Universe on another port or another machine?** bigbang finds universe on its own only at http://127.0.0.1:4100. Anywhere else, set the `BIGBANG_UNIVERSE_URL` environment variable before you start your AI tool: [Connect bigbang to universe](docs/connect-universe.md) shows how, on Windows, macOS and Linux.
- Updates, backups, building it yourself with docker compose, and running it for a team: see the [universe README](universe/README.md).

Universe is now running. Leave it running, and go on to install bigbang.

## Install and use bigbang

Installing bigbang installs gravity too: they work as a pair.

### 1. Install the skills into a knowledge hub

bigbang writes every project's T0, knowledge base and assistant into one folder of your own, the **knowledge hub**. Create it and install the skills into it:

```bash
mkdir knowledge-hub && cd knowledge-hub
npx bigbang-kb init
```

It asks which AI tool you use, or detects it from the folder, and copies the skills into that tool's skills folder. Use `--tool claude|copilot|codex|cursor|gemini` to choose directly. You now have:

```text
knowledge-hub/
├── .claude/skills/     bigbang and gravity (the folder depends on your AI tool)
└── projects/           your projects go here, one folder each
```

Open your AI tool in `knowledge-hub/` and run everything there. Later, `npx bigbang-kb update` replaces the skills with the newest version and never touches your projects.

<details>
<summary>Without Node.js: copy the skills by hand</summary>

```bash
git clone https://github.com/knowmatter/bigbang.git
mkdir -p knowledge-hub/.claude/skills knowledge-hub/projects
cp -r bigbang/skills/bigbang bigbang/skills/gravity knowledge-hub/.claude/skills/
```

On Windows (PowerShell):

```powershell
git clone https://github.com/knowmatter/bigbang.git
New-Item -ItemType Directory -Force knowledge-hub/.claude/skills, knowledge-hub/projects | Out-Null
Copy-Item -Recurse bigbang/skills/bigbang, bigbang/skills/gravity knowledge-hub/.claude/skills/
```

These use Claude Code's skills folder. For other tools, copy the two folders into that tool's folder instead:

| Tool | Project skills folder |
|---|---|
| Claude Code | `.claude/skills/` |
| GitHub Copilot | `.github/skills/` |
| OpenAI Codex | `.agents/skills/` |
| Cursor | `.cursor/skills/` (also reads `.claude/skills/` and `.agents/skills/`) |
| Gemini CLI | `.gemini/skills/` |
| Others | Check your tool's docs for where it loads `SKILL.md` skills from |

</details>

To share the knowledge hub with your team, make it a git repository (`git init`) and commit it.

### 2. Describe your project in a T0.yaml

A `T0.yaml` is a configuration file that lists where your project's knowledge lives: its repos, wikis, configs and live systems. Each project gets a folder in `projects/` with its T0 inside, e.g. `projects/my-project/T0.yaml`.

You list where to look; bigbang works out the rest by reading (which repos are APIs or front ends, what's exposed, where things run) and records its evidence, so you can check it and correct it.

There are two ways to get a T0.

**Let bigbang draft it** from wherever your project is described. In your AI tool:

```text
/bigbang init https://github.com/my-org/my-app                 # one repository
/bigbang init https://git.example.com/projects/PROJ            # a whole project or org on your git host
/bigbang init ../my-project-repos                              # a folder with your cloned repos
/bigbang init "mcp://wiki/spaces/PROJ/pages/Project Overview"  # the project's wiki page (or its URL)
```

Give several at once if your project is spread out, in any mix:

```text
/bigbang init https://github.com/my-org/shop https://github.com/my-org/payments https://wiki.example.com/pages/shop
```

It writes `projects/<project name>/T0.yaml`. To add sources to a T0 you already have, name its project, e.g. `--name shop`. From a wiki page, it reads that page and up to 20 related pages (`--pages` changes that). It drafts the repos, environments, log and monitoring links and owners from them, and marks every value with the page it came from, so you can check it.

**The draft is a starting point.** Check it, and add the wikis, config repos and live systems it couldn't find: the more sources the T0 lists, the more complete the knowledge base.

**Or write it yourself.** The smallest T0 that works names the project and one source. Save it as `projects/my-project/T0.yaml`:

```yaml
bigbang: 1
project: My Project
sources:
  project:
    app: ../my-app
```

That's enough to start, but the more the T0 lists (other repos, wikis, API specs, environments, log and monitoring systems), the more complete the knowledge base. To add them, see [T0 configuration](docs/t0.md), which describes every setting, the commented [template](skills/bigbang/T0.yaml), or a [large-project example](skills/bigbang/examples/large-project.T0.yaml) with ~100 repos, several environments and live log systems.

> **Trying it out first?** Use a public demo project instead of your own. [Online Boutique](https://github.com/GoogleCloudPlatform/microservices-demo) is a demo shop of 12 microservices. Save this as `projects/online-boutique/T0.yaml`, and read `online-boutique` wherever the steps below say `my-project`:
>
> ```yaml
> # yaml-language-server: $schema=../../.claude/skills/bigbang/t0.schema.json
> bigbang: 1
> project:
>   name: Online Boutique
>   description: A demo web shop made of 12 microservices that talk over gRPC, deployed to Kubernetes.
> sources:
>   project:
>     microservices-demo: https://github.com/GoogleCloudPlatform/microservices-demo.git
> knowledgebase:
>   depth: quick      # a fast first look; standard and deep read more
>   html: true        # also build a small website from the knowledge base
> ```

### 3. Run bigbang

In your AI tool:

```text
/bigbang my-project
```

bigbang shows what it will read, then starts. It clones the repos, reads them, and writes the knowledge base and the assistant next to the T0, in `projects/my-project/`. The assistant is named after `project.name`.

When universe is running on the same machine, bigbang publishes the project's knowledge base to it at the end of the run, and the run's report says so.

- **Time and cost.** A run reads a lot of files, which takes time and uses your AI tool's tokens. Start with `depth: quick` (under `knowledgebase:` in the T0). `standard` (the default) and `deep` read more and take longer, so use them once you've seen what you get.
- **It doesn't read every line of a large project.** bigbang reads the documents, configuration, pipelines and the most important code, and writes the pages from them. A script lists all other code on a map, without AI. When someone asks about code that no page describes, the assistant finds it on the map, opens the file and answers from that. Each component page says which code was read and which is only on the map. In a small project, all code outside tests is read.
- **Your AI tool's model reads your code.** bigbang runs inside your AI tool, so what it reads is sent to that tool's model. Use a tool and model your organization allows for that code.

### 4. Ask it

**In your AI tool**, ask the assistant:

```text
/my-project in plain terms, what does this project do?
/my-project how do I run this locally?
/online-boutique what happens when a customer checks out?
```

**In universe**, if it's running: the project's agent is already there. Open http://127.0.0.1:4100, pick the project and chat with it. Its answers cite the pages and source lines it read. Started universe after running bigbang? Run `npx bigbang-kb announce --all` in the knowledge hub to publish your projects to it.

To read the pages yourself, open `projects/my-project/knowledgebase/index.md`, or `knowledgebase/html/index.html` in a browser when the T0 has `html: true`.

### 5. Keep it up to date with gravity

```text
/gravity my-project --check     # how far behind is the knowledge base?
/gravity my-project             # update it
```

gravity finds what changed since the last run, in the sources and in the T0, and rewrites only the affected pages. It adds a plain-language entry to `changelog.md` describing what changed in the project, and publishes the update to universe when it's running. Notes your team adds to pages inside `<!-- human -->…<!-- /human -->` blocks are always kept.

All the options, e.g. `--dry-run` to see the plan first, are in [Commands](docs/commands.md#gravity).

You don't have to remember to check. The project assistant can compare the knowledge base with its git sources, and tells you when it is behind for what you asked about.

## What it looks like

Every page opens in plain language and then goes into technical detail. Every fact ends with a citation: which source, which file, which lines. This sentence is from the Online Boutique page for its shipping service:

> Any non-empty cart costs **$8.99**, an empty one $0 [microservices-demo:src/shippingservice/quote.go#L34-L39].

`microservices-demo` is the source's name in the T0, then the file in it, then lines 34–39. Anyone can open those lines and check. `/gravity` uses the same citations to know which pages a change affects.

The assistant answers from these pages and cites them too:

> **You:** `/online-boutique` what does shipping cost?
>
> **Assistant:** A flat $8.99 for any order with at least one item, whatever the address or the number of items. The quote comes from the shipping service (`components/shippingservice.md`, citing `src/shippingservice/quote.go#L34-L39`)…

In universe, every citation in an answer is checked against what the agent actually read in that conversation. A click opens the page or the source lines, so you can check the answer yourself; a citation the agent never read is crossed out.

The complete Online Boutique knowledge base and assistant are in the [demo repo](https://github.com/knowmatter/demo-online-boutique). [`projects/sample/`](projects/sample/) shows the complete layout for a fictional bookshop. It's a skeleton: the files, frontmatter and sections are real, but there's no content, because its sources are imaginary.

## What you get after bigbang

Everything is written next to your `T0.yaml`:

```text
projects/my-project/
├── T0.yaml
├── knowledgebase/
│   ├── index.md              start here: a map of every page
│   ├── overview.md           purpose, users, tech stack
│   ├── architecture.md       components, communication, main flows
│   ├── components/<id>.md    one page per component: what it is, related config, where it runs
│   ├── apis/<name>.md        endpoints, gateway routes, consumers
│   ├── data/<name>.md        tables, ER diagram, migrations
│   ├── build-and-deploy.md   pipelines, artifacts, environments
│   ├── infrastructure.md     runtime, networking, what is deployed where
│   ├── security.md           who can call what, and how they authenticate
│   ├── operations.md         logs, dashboards, alerts, batch schedules, runbooks
│   ├── platforms.md          other teams' libraries and platforms it uses
│   ├── development.md        local setup, tests, conventions
│   ├── decisions.md          architecture decisions
│   ├── glossary.md           project terms
│   ├── sources.md            what was read, from where, at which revision
│   ├── open-questions.md     what bigbang couldn't determine
│   ├── changelog.md          what changed in the project, run by run, in plain language
│   ├── manifest.json         machine-readable index
│   └── html/                 optional static site for people
├── skills/my-project/
│   └── SKILL.md              the project assistant (also installed into your tool)
└── .bigbang/                 what /gravity needs for incremental updates:
    ├── state.json            revisions of every source (and every repo of a collection) at the last run
    ├── provenance.json       which source files each page cites
    ├── T0.last.yaml          the T0 as of the last run
    ├── code-map.jsonl        where things are in all of the code, so the assistant can find and open it
    └── inventory/            file lists for local folders outside git or with uncommitted changes, and pages read from wikis
```

Commit the whole folder. Only `.bigbang/notes/` is git-ignored. Anyone who checks it out can use the assistant and run `/gravity`.

## Using bigbang across a company

bigbang works on one project at a time, and a company has many. The intended setup is a single **knowledge hub** repository that holds every project's knowledge base:

```text
knowledge-hub/
├── .claude/skills/          bigbang and gravity, plus every generated project skill
├── .bigbang-cache/          shared clones and snapshots (never committed)
├── projects/
│   ├── T0.base.yaml         what every project shares (optional)
│   ├── storefront/          T0.yaml, knowledgebase/, skills/storefront/
│   ├── payments/            T0.yaml, knowledgebase/, skills/payments/
│   └── data-platform/       ...
```

Nothing records where the knowledge hub is. `/bigbang <name>`, `/gravity <name>` and `/gravity --all` find it by looking up from the folder you're in for the folder that holds `projects/`, like git finds its repository. So they work from the hub root, from `projects/`, or from inside a project folder. A path to a T0 works from anywhere. Everything a run writes goes next to that T0, and the project skill is installed at the hub root, e.g. `.claude/skills/<name>/`.

1. **Run bigbang on each project.** Each team writes a T0 for its project (`/bigbang init` gets them most of the way) and runs `/bigbang <name>` in the knowledge hub.
   - Shared libraries can get their own bigbang project in the hub, and the projects that use them link to it.
2. **Commit to the knowledge hub.** Commit the knowledge bases and skills. Anyone who clones it gets an assistant for every project in their AI tool.
3. **Keep it up to date.**
   - Run `/gravity <project>` after changes, or `/gravity --all` for the whole hub. `/gravity --all --check` shows which projects are behind.
   - To automate it, `/gravity schedule` prints a ready-made scheduled CI job for the hub that opens a pull request with the updates.
4. **Run universe for the team** (see below). Every bigbang and gravity run is then published to it, and anyone in the organization (engineering, product, business, support) can chat with each project's agent in the browser, without an AI coding tool.

### Universe for a team

Run universe on a server in shared mode, behind your sign-in proxy, and let the knowledge hub's CI publish each merged change: `/gravity schedule` prints the workflow. The CI job needs two secrets: `BIGBANG_UNIVERSE_URL` (universe's address, reachable from the CI runner) and `BIGBANG_UNIVERSE_TOKEN` (universe's `UNIVERSE_PUBLISH_TOKEN`). The hub never needs to be mounted or reachable from universe.

Team members' own bigbang and gravity runs don't publish: they find no universe and say so in one line. That's on purpose, so changes reach universe only after review. Anyone who should publish directly sets the same two variables before starting their AI tool. The [universe README](universe/README.md) covers the settings, deployment modes, private repositories, and where data goes.

A hosted universe and a knowledge base registry are planned later, as the way bigbang sustains itself.

### Where clones go

Repositories and wiki pages that bigbang fetches go into a cache that is never committed:
- In a knowledge hub, that is one shared `.bigbang-cache/` at the hub root, so a repo used by several projects is cloned once.
- Outside a hub, it is `.bigbang/cache/` in the project.
- Set `BIGBANG_CACHE` to put it anywhere else, e.g. a larger disk.

Clones are shallow (latest commit only). Deleting the cache is always safe; the next run fetches what it needs.

**Big wikis.** bigbang lists a wiki space's page titles first, then reads only the pages relevant to the project: about 20 at `quick` depth and 100 at `standard`. It skips meeting notes, retros and long-abandoned pages, and records what it read and skipped. `include`/`exclude` on page paths let you steer it.

### Sharing settings across projects: the base T0 (optional)

Projects in one company usually share a lot:
- the same environments and data centres;
- the same log, monitoring and ticket systems, with the same links per environment;
- the same company-wide libraries and API gateway;
- the same conventions.

Repeating all of that in every project's T0 means 20 copies to keep in step. When a log URL changes, some get missed, and the assistants drift apart.

A **base T0** (`projects/T0.base.yaml`, next to the project folders) holds those shared things once. Each project's T0 includes it with `extends` and keeps only what is specific to that project:

```yaml
# projects/T0.base.yaml: what every project shares
bigbang: 1
base: true
environments: { test: Test, prod: { name: Production, sites: [dc1, dc2] } }
live:
  logs: { via: mcp://logs, urls: { test: https://logs-test.example.com, prod: https://logs.example.com } }
```

```yaml
# projects/payments/T0.yaml: only what is specific to this project
bigbang: 1
extends: ../T0.base.yaml
project: Payments
sources:
  project:
    payments: https://git.example.com/projects/PAY
```

- **Merging.** bigbang merges the base into the project's T0 before it starts. Where both set the same key, the project's T0 wins, so one project can override or add to anything shared.
- **Updates.** A change to the base reaches every project on its next `/gravity` run.
- **Limits.** A base never holds a project or project sources, and bigbang never runs on a base by itself.
- **New projects.** `/bigbang init` adds the `extends` line automatically when `projects/T0.base.yaml` exists.
- **Explicit only.** bigbang uses a base only when a project's T0 names it in `extends`, so nothing is merged in silently.
- **When to skip it.** A knowledge hub works fine without a base. You don't need one for a single project or for projects that share nothing.

Full example: [`T0.base.yaml`](skills/bigbang/examples/hub.T0.base.yaml).

## Safety and privacy

A knowledge base is shared widely, so bigbang is careful about what goes into it:

- **Read-only.** It never writes, commits or pushes to the systems it reads.
- **Schema only.** It never reads row data from databases.
- **Redaction.** It redacts secrets (keys, tokens, passwords, connection strings) and skips `.env` files, private keys and files that hold credentials, such as `credentials.json`. Programs that only handle credentials, such as `credentials.ts`, are read with secrets removed.
- **Confirmation.** If your T0 lists commands to run (`$ command` sources), it shows them and asks first; `safety.commands` changes that. It reads the repos and pages in the T0 without asking.
- **Live lookups are read-only.** The project assistant only reads logs, monitoring and tickets, keeps queries narrow, masks personal data, and never stores the results. `safety.live` can make it ask first, or turn lookups off.
- **Honesty.** It doesn't invent. Every fact is cited, and gaps go into `open-questions.md`.
- **Your AI tool's model sees what bigbang reads.** bigbang runs inside your AI tool, so the code and documents it reads are sent to the model that tool uses. Use a tool and model your organization allows for that material. The same goes for universe's model provider.

Details are in [`references/safety.md`](skills/bigbang/references/safety.md).

## Troubleshooting

- **The project assistant doesn't show up.** Some tools only load skills at startup. Restart your tool or start a new session, then try `/<project>` again.
- **The project's agent doesn't show up in universe.** Check that universe is running at http://127.0.0.1:4100 on the same machine, then run `npx bigbang-kb announce --all` in the knowledge hub. If universe uses another port or runs on a server, bigbang needs its address: see [Connect bigbang to universe](docs/connect-universe.md).
- **The knowledge base says something wrong.** Add a correction to the T0, e.g. under `notes` for that source, and run `/gravity <project>`. Corrections in the T0 always win over what bigbang inferred. Or add a note to the page inside `<!-- human -->…<!-- /human -->`, which every update keeps.
- **A run was interrupted.** Run the same command again. bigbang and gravity record their progress and carry on where they stopped.
- **A run takes too long.** Set `knowledgebase.depth: quick`, or narrow what is read with `include`/`exclude` on a source.

## Documentation

- [T0 configuration](docs/t0.md): every setting, with examples
- [Connect bigbang to universe](docs/connect-universe.md): the universe address and token, and what to do when a project doesn't show up
- [Commands](docs/commands.md): `/bigbang`, `/gravity`, `npx bigbang-kb` and environment variables
- [Universe](universe/README.md): running it, its settings, models, backups and team mode

For developers:

- [How it works inside](docs/how-it-works.md): what bigbang, gravity and universe do step by step, and where to make a change
- [Design decisions](docs/design-decisions.md): why they are built this way, and what was tried and removed

## Roadmap

**Phase 1: bigbang and gravity**
- [x] T0 format, JSON Schema and template
- [x] T0 for large projects: whole-project collections, shared and docs sources, environments, conventions, live systems, base files
- [x] `/bigbang` skill (instructions, references, templates), drafted
- [x] Sample project skeleton showing the output layout
- [x] `/gravity` skill (change detection, page impact, changelog, freshness check, scheduling), drafted
- [x] First real end-to-end run on a public project ([Online Boutique](https://github.com/GoogleCloudPlatform/microservices-demo), 12 services), in Claude Code
- [x] First gravity update on a real upstream change
- [x] Tested in GitHub Copilot, on a real project
- [ ] Tested in OpenAI Codex and Cursor
- [x] `npx bigbang-kb` installer that installs `/bigbang` and `/gravity` together
- [ ] Claude Code plugin marketplace listing

**Phase 2: the universe**
- [x] Self-hostable universe app: choose a project agent and chat with it, with answers that cite the knowledge base and the source code (universe 0.1.0, early; [ready-made Docker image](universe/README.md#the-ready-made-image))
- [x] Every bigbang run is published to universe, which creates and manages the project's agent (bigbang 0.2.0), and a knowledge hub's CI can publish each merged change
- [ ] Tested with more model providers than Anthropic's
- [ ] Webhooks that trigger `/gravity` automatically

**Later**
- [ ] Hosted universe
- [ ] Knowledge base registry

## Repository layout

```text
skills/bigbang/
├── SKILL.md                  the /bigbang skill: entry point and steps
├── T0.yaml                   T0 template
├── t0.schema.json            T0 JSON Schema
├── examples/                 large-project T0 and hub base file
├── references/               details loaded step by step (sources, KB layout, safety, install…)
├── scripts/                  the script that leads a run and checks the result (Node.js, nothing to install)
└── templates/                project skill template, HTML site
skills/gravity/
├── SKILL.md                  the /gravity skill: usage and steps
└── references/               change detection, page impact, scheduling
docs/                         T0 configuration, connecting to universe, commands; how it works inside, design decisions
projects/sample/              example T0 and the output layout (skeleton)
bin/cli.js, package.json      the npx bigbang-kb installer, announce and verify (no dependencies)
scripts/                      checks run by CI: T0 files, the skill's script, the sample knowledge base, links, the installer
universe/                     the universe web app (TypeScript; its own README, tests and Docker image)
```

## Contributing

Contributions are very welcome. The project is young, so trying it on a real project and [reporting back](https://github.com/knowmatter/bigbang/issues/new?template=bang-report.yml) is one of the most useful things you can do.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the principles, good first contributions and how to change the T0 format. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). To report a security problem, such as a secret copied into a knowledge base, see [SECURITY.md](SECURITY.md).

## License

[Apache License 2.0](LICENSE). If you share bigbang, or something you built from it, keep the [NOTICE](NOTICE) with it.
