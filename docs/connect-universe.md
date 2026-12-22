# Connect bigbang to universe

[Universe](../universe/README.md) is the web app where each project gets an agent. bigbang and gravity publish a project's knowledge base to it at the end of every run. This page is about telling them **where universe is**.

## Do I need to set anything?

| Where universe runs | What to set, where bigbang runs |
|---|---|
| On the same machine, on port 4100 (the default) | **Nothing.** bigbang finds it. |
| On the same machine, on another port | `BIGBANG_UNIVERSE_URL`, e.g. `http://127.0.0.1:4200` |
| On a server, for a team | `BIGBANG_UNIVERSE_URL` and `BIGBANG_UNIVERSE_TOKEN`, normally [only in the hub's CI](#for-a-team-publish-from-ci) |

If there's no universe, nothing is published and the run still succeeds. You can publish later.

## Set the variables

bigbang publishes from your AI tool's shell, so **set them before you start the AI tool**. If it's already open, close it and start it again from a new terminal. Leave out the token unless your universe needs one.

**For this terminal only.** Set them, then start your AI tool from the same terminal.

PowerShell:

```powershell
$env:BIGBANG_UNIVERSE_URL = "http://127.0.0.1:4200"
$env:BIGBANG_UNIVERSE_TOKEN = "<publish token>"
```

macOS or Linux:

```bash
export BIGBANG_UNIVERSE_URL="http://127.0.0.1:4200"
export BIGBANG_UNIVERSE_TOKEN="<publish token>"
```

**Permanently.**

- **Windows**, in PowerShell. Then open a new terminal; if you use the terminal inside an editor, restart the editor.

  ```powershell
  [Environment]::SetEnvironmentVariable("BIGBANG_UNIVERSE_URL", "http://127.0.0.1:4200", "User")
  ```

- **macOS or Linux:** add the `export` line to `~/.zshrc` (zsh) or `~/.bashrc` (bash), then start your AI tool from a new terminal.

The token is a password: never commit it to the hub or put it in a T0.

## Check that it works

In the knowledge hub, publish a project that bigbang has already been run on:

```bash
npx bigbang-kb announce my-project
```

When it worked, it prints the address it used:

```text
published my-project → http://127.0.0.1:4200 (created, agent active v1)
```

Then open universe in the browser: the project is in the list of agents. To publish every project in the hub, run `npx bigbang-kb announce --all`. Publishing the same knowledge base twice is safe.

## Which address is used

The first one that is set:
1. `--url <address>` on the `announce` command;
2. `BIGBANG_UNIVERSE_URL`;
3. `http://127.0.0.1:4100`, if a universe answers there.

When you set an address, bigbang doesn't fall back to the local one.

## Two sets of variables

They look alike but go in different places:

| Starts with | Goes | Example |
|---|---|---|
| `BIGBANG_` | where **bigbang** runs: your terminal, or the hub's CI | `BIGBANG_UNIVERSE_URL`, `BIGBANG_UNIVERSE_TOKEN` |
| `UNIVERSE_` | where **universe** runs: its `.env` file | `UNIVERSE_MODE`, `UNIVERSE_PUBLISH_TOKEN` |

The token must be the same on both sides: `BIGBANG_UNIVERSE_TOKEN` is the value of universe's `UNIVERSE_PUBLISH_TOKEN`. Universe's own settings are in the [universe README](../universe/README.md#settings).

## For a team: publish from CI

Run universe in [shared mode](../universe/README.md#deployment-modes), and let the hub's CI publish each merged change:
1. Run `/gravity schedule`. It prints a workflow that publishes when changes are merged.
2. Add `BIGBANG_UNIVERSE_URL` and `BIGBANG_UNIVERSE_TOKEN` as CI secrets. The address must be reachable from the CI runner.

Team members don't set anything. Their own runs find no universe and publish nothing, so changes reach universe only after review.

## When it doesn't work

| Message | What to do |
|---|---|
| `no universe found, nothing published` | Universe isn't running on port 4100 of this machine, and `BIGBANG_UNIVERSE_URL` isn't set where the command ran. If you just set it, start your AI tool again from a new terminal. |
| `couldn't reach <address>` | The address is wrong, or universe isn't running there. Open the address in a browser from the same machine. |
| `refused it (publishing needs a token …)` | Set `BIGBANG_UNIVERSE_TOKEN`. |
| `refused it (the publish token is wrong)` | Make it the same as universe's `UNIVERSE_PUBLISH_TOKEN`. |
| `no hub found at or above …` | Run the command inside the knowledge hub, the folder that holds `projects/`. |
