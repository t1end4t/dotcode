# DotCode

A local dashboard for finding, installing, and managing GitHub repositories: CLIs, desktop apps, coding-agent skills, and MCP servers.

The UI shows the Library of saved Cards with server-side GitHub search and
installation controls. 
## What You Can Do

- **Library:** Search GitHub, save repositories as Cards, and check releases.
- **Install:** Approve a Plan to install Components from a Card, including native Claude Code and Codex subagents. The Detector prefers mise for compatible CLIs and falls back to Nix.

## Get Started

You need **Node.js 24 and npm**.

Run these commands from the repository root:

```bash
npm install
npm run dev
```

The development server opens **http://127.0.0.1:3000**. For Codex and Claude Code connections, see [Ask the Assistant](#ask-the-assistant).

For production:

```bash
npm run build
npm start
```

## Use the Library

In **Library**, open **Add repository**, then use **Search GitHub** to search by keyword or paste an
`https://github.com/owner/repo` URL. Results show stars, language, description,
latest release date and Detector badges. **Add** saves a Card with a suggested
category and detection results, without AI or installation. Adding the same repo
again keeps the existing Card. Install refreshes detection older than 24 hours.

To raise GitHub API limits, add a personal access token in **Settings → GitHub token**.
DotCode does not read `GITHUB_TOKEN` or import credentials from `gh`. Without a token,
public repository search uses anonymous API limits. The saved token stays on the
server and is sent only to `api.github.com`. It is not part of a setup export.

The **Unmanaged** section shows local CLIs, user units, skills, subagents, plugins,
and older app installs without a Receipt. The scan is read-only and flags name
and port conflicts. If an existing install blocks a new one, resolve it yourself;
DotCode does not remove it or run its old lifecycle scripts. Ask Assistant to adopt
an existing running user service under its Library Card. Approval registers the
unit without restarting it or changing its files, CLI or login behavior. Services
can then start, stop or unregister it; unregistering does not stop it.

### Ask the Assistant

Select **Attach to chat** on a Card or GitHub search result, or drag it into the
**Assistant**. Attach multiple repositories to compare them, or include a GitHub
repository name or URL in your question. The Assistant can inspect local inventory,
verify a repository, and propose adding it to the Library or installing from an
existing Card without starting from the Library. **Prepare migration** in a saved
Unmanaged draft opens an editable chat request with the current installation and
replacement source.

Open the model picker next to Send, choose the **Codex** or **Claude Code** icon on the left, then pick a model. Switching agents after a message starts a separate conversation, without sending the previous transcript.

**Claude Code** uses the Claude Agent SDK with the `claude` executable on the server `PATH` (`DOTCODE_CLAUDE_BINARY` selects another). Like Orca, DotCode asks that CLI for its models, effort levels and applied settings at startup with control messages only, no model turn. It passes your existing connection (`ANTHROPIC_BASE_URL` plus `ANTHROPIC_API_KEY` or `ANTHROPIC_AUTH_TOKEN`), model aliases (`ANTHROPIC_MODEL`, `ANTHROPIC_DEFAULT_*_MODEL`) and effort from the server environment or `~/.claude/settings.json`. No DotCode key is needed. Subscription login, cloud profiles, credential helpers, hooks, plugins, memory and project settings are not loaded. For a gateway, only aliases you configured for Claude Code are listed, and on a loopback gateway only those still in its public `/v1/models` catalog. Restart DotCode after changing aliases or the connection; a removed selection requires a new choice.

The model picker shows the recipient and billing route. Claude works in the conversation's folder with its native Read, Glob and Grep tools, plus Edit, Write and Bash in **Ask before changes**. Each tool call pauses for **Approve** or **Reject**; approval covers that call only, and its result goes to your provider. Each step shows the agent's note, the command or diff, and the tail of its output with the provider credential redacted. Approved commands run with your home directory and Claude's environment, including its provider credential, so review them before approving. Like Codex, each Claude turn sends the DotCode role, recent messages from the conversation, attached repositories, workspace items, Install Cards and images, and Claude can use the same DotCode tools (Plans still need your approval). Suggested answers are Codex-only for now. While Claude works, the composer queues your next message: Claude answers it in the same conversation after the current reply, and Stop returns unsent messages to the composer. Stop cancels the turn; Reconnect reads it without resending.

**Codex** is the default. DotCode
finds `codex` on the server `PATH` (including package-manager shims) and starts
`codex app-server`; `DOTCODE_CODEX_BINARY` selects another trusted executable. DotCode
does not sign in, read credentials, or override Codex's provider or billing route; if
Codex is configured for a local router, the Session uses it. The composer shows the
model and effort for the conversation (your configured defaults from `config/read`, per folder); choose from the models your Codex configuration
lists, or type any model ID your provider accepts. Effort offers only the levels the
selected model supports. The shield button switches between **Ask before changes** and
**Read only**.

This is **Native Codex configuration**, not Protected mode or OS isolation. Codex runs
with its own tools in the conversation's **working folder** (the folder button in the
composer; home by default, and a new conversation starts from the previous folder). The
sandbox is read-only: Codex can read files and run inspection commands on its own, and
the transcript shows its plan, commands and output as they happen. When it needs to edit
a file or run a command that writes, the turn pauses on **Approval needed** with the diff
or exact command. **Approve** applies it and Codex continues; **Reject** tells Codex, which
adapts or explains. **Read only** (the shield button) never approves changes.
DotCode tools for the Library, installs, services and Models are available alongside
Codex's own tools; DotCode Plans still need approval, and the outcome is sent back to
Codex so the conversation continues. **Stop** cancels the turn without retracting data
already sent to the provider. If the connection drops, **Reconnect** reads the turn's state
without resending. The Assistant can only act if your Codex model and provider support
tool calls; check with `codex exec "run pwd"`.

Conversations are saved in this browser for this DotCode address. **New session**
keeps the old conversation in the session strip and **Chat history**. Use the trash
button next to any idle session in **Chat history** to delete it from this browser
without deleting its Plans. Each request sends recent turns from the current
conversation and attachment scope to Codex.
While the Assistant runs the Detector, Install and other installer actions report
that another task is running; retry when the answer arrives.

## Your Workspace

DotCode keeps managed data outside this repository, under `~/.dotcode` by default:

```text
.dotcode/
  catalog.json     Your library, notes, and tags
  inventory.json   Installation records and run logs
  mcp-token        Bearer token for /mcp (owner read/write only)
  github-token.json  Optional GitHub token set in Settings (owner read/write only)
```

This directory holds machine-local data, not application source. Keep it out of Git.

- Set `DOTCODE_HOME` to use another data directory. Existing data is not moved automatically.
- When migrating an older data directory, retain a symlink at its old location until stored installation paths and service references have been updated.
- Keep one DotCode server running per machine. Logs may contain local paths and command output.

## Configuration

Set environment variables when starting the server. See `.env.example` for basic settings.

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | HTTP bind address. |
| `PORT` | `3000` | HTTP port. |
| `DOTCODE_HOME` | `~/.dotcode` | Managed data directory. |
| `BROWSER` | Default browser | Set to `none` to skip automatic browser launch in development. |

**Keep DotCode local.** Do not expose it as an unauthenticated public service, including through a reverse proxy. DotCode listens only on loopback by default. Changing `HOST` changes the listener address; API writes still require a loopback connection, a local `Host`, and a same-origin `Origin` header if sent.

The browser UI (including chat and Plan decisions) trusts local clients on a single-user machine. Loopback checks cannot distinguish OS users; do not run DotCode on a shared host. Do not expose it through a reverse proxy or port forward: DotCode checks the immediate socket peer, which may be on loopback even when the original client is remote. `/mcp` still requires its own bearer token.

## Ask an agent over MCP

DotCode serves an MCP endpoint at `http://127.0.0.1:3000/mcp`
(Streamable HTTP, JSON responses). Tools:

| Tool | Returns |
| --- | --- |
| `search` | GitHub search results with Detector badges, like Search in the UI. |
| `repo_info` | Repository metadata, README, and the Library Card if one exists. |
| `detect` | Skill directories and ranked candidate Recipes from the Detector. |
| `list_components` | Installed Components from Receipts, with Activation status. |
| `list_unmanaged` | The read-only Unmanaged inventory and its conflict warnings. |
| `existing_service_status` | Actual systemd state and eligibility for adopting a named user service. No logs, commands or environment values. |
| `plan` | Proposes adding a repository to the Library, installing selected Components from a saved Card, repairing an AppImage launcher, or managing a service, including adoption. Each Plan needs approval in DotCode. |
| `plan_status` | The status of an existing Plan. |

No tool executes a Plan. Adding a Card does not adopt or install anything. `search` and `detect`
may evaluate a repository's flake, which can fetch its source into the Nix store.

Each request needs a loopback connection, a local `Host`, no foreign `Origin`,
and `Authorization: Bearer <token>`. DotCode creates the token on first start in
`DOTCODE_HOME/mcp-token` with mode `0600`. To rotate it, delete the file and
restart DotCode.

Connect Codex CLI (`~/.dotcode` is the default `DOTCODE_HOME`):

```sh
codex mcp add dotcode --url http://127.0.0.1:3000/mcp --bearer-token-env-var DOTCODE_MCP_TOKEN
export DOTCODE_MCP_TOKEN="$(cat ~/.dotcode/mcp-token)"   # in the shell that starts codex
```

Connect Claude Code:

```sh
claude mcp add --transport http dotcode http://127.0.0.1:3000/mcp \
  --header 'Authorization: Bearer ${DOTCODE_MCP_TOKEN}'
export DOTCODE_MCP_TOKEN="$(cat ~/.dotcode/mcp-token)"   # in the shell that starts claude
```

The single quotes keep `${DOTCODE_MCP_TOKEN}` unexpanded, so Claude's config stores
the reference and reads the token from the environment at startup.

## Development

Built with React, TypeScript, Vite, and Express. Server code is in `backend/`, the UI in `frontend/src/`.

### Workspace UI

Create or control services from installed CLIs, review local GGUF files, and search detected Unmanaged installations. Models **On disk** reads local files; **Discover** uses a sample catalog and **Try model** simulates a conversation without loading a model. The **Logs** button shows the service’s user journal on demand, newest first. **Load older** reads back through the retained history. Logs may contain sensitive data; they are shown only in the local UI and are not attached to Assistant or MCP requests. Migration drafts do not change existing installations.
Settings can export repository and Component references or save an import as a browser-local restore list; importing does not install anything.

For Search/Add and Assistant, run `node tests/check-github-ui.mjs <browserPageId>`
against a local app tab. Browser fixtures cover Search/Add and chat replies,
sign-in errors, and connection errors without writing Cards or calling Codex.
For the offline UI fixture, run `direnv exec . npm exec -- vite frontend --mode prototype`, then run
`direnv exec . node tests/check-ui.mjs <browserPageId> [width] [height]` against its tab.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the connected workspace with file watching. |
| `npm test` | Run tests with Node's built-in test runner. |
| `npm run test:watch` | Rerun tests as files change. |
| `npm run lint` | Check TypeScript types. |
| `npm run build` | Type-check the frontend and tests, then bundle the frontend. |
| `npm start` | Serve the production build. |

`backend/server.ts` is the server entry point and `backend/api.mjs` holds the API routes. `frontend/src/` contains the UI. `tests/` contains regression tests.

Production still needs the server source and dependencies. The build does not type-check the server.

### GitHub skills

On a Library Card, click **Install** to find skills containing `SKILL.md`
(or legacy `skill.md`). Choose one or more skills in chat, then check the exact
selection in **Pending Plans** before approving. Git must be available on `PATH`;
installing skills does not require Nix.


The files Backend fetches the selected directory at an exact Git commit into
`DOTCODE_HOME/store/skills/<component>/<commit>`. Receipts live separately in
`DOTCODE_HOME/receipts.json`; the legacy inventory is unchanged. Installation
activates the skill globally for Codex (`~/.agents/skills/<name>`) and Claude
(`~/.claude/skills/<name>`). Each agent switch removes or recreates only its
symlink, without downloading the skill again. **Uninstall** removes both
Activations, the Store version and its Receipt, preserving the Card.

Existing files, real directories, foreign symlinks and symlinked parent
folders cause a conflict; DotCode leaves them untouched. Skills currently
support regular files and directories. Repositories without a skill marker
cannot be installed as skills.

### GitHub subagents

Click **Install** on a Library Card to choose a subagent in chat, then approve
its Plan. The Detector looks for native Markdown and TOML definitions,
prioritizes `agents/` directories, and excludes plugin contents. Each file is a
separate Component.

DotCode uses a sparse checkout of the pinned commit to store the selected file
unchanged and symlinks it to
`~/.claude/agents/<name>.md` for Claude Code or `~/.codex/agents/<name>.toml`
for Codex. The switch changes only the recorded symlink; uninstall removes
that symlink and Store file. A replacement or existing user file blocks the
operation and stays untouched.

### CLI installation on NixOS

Click **Install** on a Library Card. The Assistant proposes a versioned Plan;
review it in **Pending Plans** and approve to install. Installed Cards show the
version and let you enable, disable, or uninstall the Component.

`POST /api/installer/detect` returns ranked Recipes: compatible mise candidates
first, then the repository's default flake package and matching nixpkgs packages.
For npm, PyPI, and Cargo, the exact published version must link back to the Card's
repository. PyPI requires a wheel; Cargo uses `cargo-binstall` without a source
build fallback. Go projects can use GitHub Releases or Nix; mise's Go backend is
not offered because it compiles source.

The Detector recognizes conventional root manifests and release filenames. It
excludes assets with incompatible OS, architecture, libc, CPU or GPU labels and
reports why. It offers CPU, CUDA, Vulkan or ROCm variants when supported by the
host. Known builds that need multiple archives are excluded. The Assistant
prefers stable Recipes, defaults to a compatible CPU build for a generic
install, and asks before proposing a prerelease unless you already opted in.
The Plan and Receipt show the exact selected asset. Filename checks do not
verify every driver or library requirement.

DotCode obtains its own pinned mise and Component Requirements from Nix. mise's
data, config, cache, and state stay under `DOTCODE_HOME/mise`; tool files and
Requirement out-links stay under `DOTCODE_HOME/store/mise/<component>/<version>`.
Uninstall removes the version and its out-links, not shared caches or application
data. The wrapper calls the Store executable directly when possible. A release
binary with a foreign ELF loader on NixOS uses the existing `nix-ld` setup or a
pinned `nix-alien` Requirement. Requirements are scoped to the invocation; no
mise shims or global PATH edits are used.

The top-ranked Recipe is the default unless the user chooses another. A flake
Plan uses the Card's detected commit. A nixpkgs match needs a repository URL
match and either a valid `meta.mainProgram` or a separate `bin` output with a
valid `pname`. Discovery failures appear in `warnings`; a failed nixpkgs lookup
does not block a detected mise or flake Recipe.

A mixed Card offers **Install skill** for remaining skill directories and
**Install CLI** when the Detector has CLI evidence. The optional nixpkgs lookup
on Skill Cards has a five-second budget; if it times out, skills remain
installable and CLI availability stays unknown. Search for the repository and
use **Refresh detection** to pick up new evidence on a previously saved Card.

Pass the chosen `recipe`, the same `githubUrl`, and `action: "install"` to
`POST /api/installer/plan`, then pass the returned `id` as `planId` to
`POST /api/installer/execute`. The Card must already be in the Library.
Nix installs pin the repository or nixpkgs revision and use `nix build` with
an out-link under `DOTCODE_HOME/store/nix/`. That out-link is the GC root.
No Nix profile, sudo, NixOS configuration or Home Manager changes are used.

The CLI wrapper has an ownership marker and launches the Store binary.
It goes in `~/.local/bin` when that directory is on the server's PATH;
otherwise it goes in `~/.dotcode/bin`, independent of `DOTCODE_HOME`.
`GET /api/installer` returns CLI Receipts with `activations.cli.path` and
`needsPath` so a UI can offer PATH setup guidance. Enable/disable plans use
the Receipt's `componentId` without an `agent`. Disable removes only the
wrapper; uninstall also removes the out-link and Receipt, leaving shared
Nix store paths for Nix GC.

### Updating skills and Nix CLIs

On the Card, click **Check for updates** and review the target revision. For a
skill, the Plan lists files that will disappear from the active version,
including local additions. If the list changes, check again and approve the
new Plan. A failed verification leaves the current version active.

**Rollback** switches to the previous version without downloading or building
it again. If a skill rollback would hide files, it asks for approval first.
Per-agent skill switches and the CLI PATH switch keep their settings. **Pin**
blocks updates until **Unpin**; a rollback moves the Pin to the restored version.
DotCode keeps one rollback version and retries cleanup of older versions that
are still in use.

### AppImage installation on NixOS

Click **Install** on an AppImage Card, or **Install desktop app** on a mixed
Card. Review the release and asset in **Pending Plans**. Only after approval
does DotCode download the AppImage, obtain pinned `appimage-run` through Nix,
and create a launcher in `~/.local/share/applications`.

DotCode rejects a mismatched release digest. If GitHub supplies no digest,
DotCode records the download's SHA-256 in the Receipt and labels it **Unverified**.
This badge describes digest verification, not whether the app is safe to run.

DotCode obtains a pinned `unsquashfs` from Nix to read the PNG `.DirIcon` from
supported Type 2 AppImages. If that is unavailable, DotCode looks for a bundled
PNG named in the AppImage's desktop entry. Apps without a supported icon still
get a launcher. For a supported companion CLI (currently `orca-ide` from Orca),
DotCode links a managed wrapper in `~/.local/bin` if it is on the backend's PATH,
or in `~/.dotcode/bin` with PATH guidance. The wrapper runs the bundled command
through `appimage-run`, without depending on an existing extraction cache.
DotCode keeps these generated files apart from the installed AppImage in the
Store, so they can be repaired without modifying the installed version.

Use **Repair** on an existing AppImage Card, or ask the Assistant for a Repair
Plan, to restore the launcher, icon, and supported companion CLI without
re-downloading or launching the app. The Launcher and Companion CLI switches
control their own Activations. Updates and rollbacks use the selected version's
icon and companion command. Uninstall removes only DotCode's Activations, Store
installation and Receipt, leaving the Card, app data, other launchers, and shell,
NixOS and Home Manager configuration unchanged.

### MCP servers for coding agents

On an MCP Card, click **Install** (or **Install MCP server** on a mixed Card)
and select Codex or Claude Code in chat. Review the pinned package, command,
Requirements, and target config in **Pending Plans**. DotCode can propose MCP
Recipes for published npm or PyPI executables with MCP signals. Approval builds
Component-local Requirements from nixpkgs and registers an `npx` or `uvx`
wrapper at user scope. The agent starts the server when it loads the entry;
DotCode does not start it during installation. Review the package before approval:
the agent runs it with your user's permissions.

The Card switch removes or restores just that entry. Uninstall also removes the
wrapper, Requirements links, and Receipt. DotCode refuses to modify symlinked
or read-only config, including files managed by Nix or Home Manager, and leaves
other MCP entries and settings unchanged. Restart or reload the agent to pick up
changes. This does not configure DotCode's own `/mcp` endpoint.
