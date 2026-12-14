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

Open **http://127.0.0.1:3000**. The development server opens your browser automatically; set `BROWSER=none` to disable this.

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

GitHub requests use `GITHUB_TOKEN`, or `gh auth token` when available. Without a
token, search still works with lower anonymous limits and shows a warning.
Credentials stay on the server and are sent only to `api.github.com`.

The **Unmanaged** section shows local CLIs, user units, skills, subagents, plugins,
and older app installs without a Receipt. The scan is read-only and flags name
and port conflicts. If an existing install blocks a new one, resolve it yourself;
DotCode does not remove it or run its old lifecycle scripts.

### Ask the Assistant

Select **Attach to chat** on a Card or GitHub search result, or drag it into the
**Assistant**. Attach multiple repositories to compare them, or include a GitHub
repository name or URL in your question. The integrated Codex SDK reads repository
metadata and READMEs through a server-enforced subset of DotCode’s read-only
MCP tools. The Assistant disables Codex’s shell and code mode and starts in a
read-only sandbox with network access and approvals disabled. This constrains
sandboxed commands, not Codex itself: Codex still contacts its provider and
DotCode MCP. The sandbox is not a filesystem read boundary.

The first time you open the Assistant on a page, paste the token from
`DOTCODE_HOME/assistant-token` (owner-only, `0600`). The page keeps it in memory
and sends it only with chat requests; reload to forget it. DotCode gives Codex a
separate per-start MCP bearer that can call only the tools listed above. To rotate
the pairing token, delete the file and restart DotCode.

Set `CODEX_API_KEY` in the server environment, or sign in with `codex login`
using Codex’s default file-backed credential store. Codex ignores
`OPENAI_API_KEY` and `OPENAI_BASE_URL`, so DotCode does not forward them. DotCode’s bundled Codex reads
`auth.json` from the server’s `CODEX_HOME` (default `~/.codex`). It ignores
`config.toml`, including any setting that changes the credential store, so a
keyring-only login is not sufficient. It also ignores rules, hooks, plugins,
memories, and your MCP servers. Codex still reads `$CODEX_HOME/AGENTS.md` and
may read personal skills. Chat history stays in the open page; each request
sends recent turns to Codex, and reloading clears it.
While the Assistant runs the Detector, Install and other installer actions report
that another task is running; retry when the answer arrives.

## Your Workspace

DotCode keeps managed data outside this repository, under `~/.dotcode` by default:

```text
.dotcode/
  catalog.json     Your library, notes, and tags
  inventory.json   Installation records and run logs
  mcp-token        Bearer token for /mcp (owner read/write only)
  assistant-token  Pairing token for the in-app Assistant (owner read/write only)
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
| `BROWSER` | Default browser | Set to `none` to skip opening the browser in development. |
| `GITHUB_TOKEN` | Unset | Optional token for higher GitHub API limits; falls back to `gh auth token`. |

**Keep DotCode local.** Do not expose it as an unauthenticated public service, including through a reverse proxy. DotCode listens only on loopback by default. Changing `HOST` changes the listener address; API writes still require a loopback connection, a local `Host`, and a same-origin `Origin` header if sent.

The loopback check uses the immediate socket peer. A reverse proxy that connects to DotCode over loopback is inside that trust boundary: DotCode sees the proxy as the peer even when the original client is remote. The Assistant’s chat route also requires the pairing token, so another local OS user who cannot read `DOTCODE_HOME/assistant-token` cannot start Codex. Other UI routes still rely on the loopback and same-origin checks.

## Ask an agent over MCP

DotCode serves an MCP endpoint at `http://127.0.0.1:3000/mcp`
(Streamable HTTP, JSON responses). Tools:

| Tool | Returns |
| --- | --- |
| `search` | GitHub search results with Detector badges, like Search in the UI. |
| `repo_info` | Repository metadata, README, and the Library Card if one exists. |
| `detect` | Ranked candidate Recipes from the Detector. |
| `list_components` | Installed Components from Receipts, with Activation status. |
| `list_unmanaged` | The read-only Unmanaged inventory and its conflict warnings. |
| `plan` | One install Plan for selected skill directories (`subpaths`) and/or a detected CLI, AppImage, MCP or subagent `recipe` from one Card, with a link for approval in DotCode. |
| `plan_status` | The status of an existing Plan. |

No tool adds Cards, writes Receipts, or installs anything. `search` and `detect`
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

`direnv exec . npm run dev` serves the connected workspace at **http://127.0.0.1:3000/**.
Create or control services from installed CLIs, review local GGUF files, and search detected Unmanaged installations. Service logs stay local; the Logs button shows the `journalctl` command. Migration drafts do not change existing installations.
Settings can export repository and Component references or save an import as a browser-local restore list; importing does not install anything.
`npm run build` bundles the workspace for `npm start`.

Run `direnv exec . npm run dev:ui` for the standalone UI preview at
**http://127.0.0.1:5173/**. It uses sample data, does not call the backend,
and resets when reloaded. With the preview open in an Orca browser tab, run
`direnv exec . node tests/check-ui.mjs <browserPageId> [width] [height]` for its interaction check.
For Search/Add and Assistant, run `node tests/check-github-ui.mjs <browserPageId>`
against a local app tab. Browser fixtures cover Search/Add and chat replies,
sign-in errors, and connection errors without writing Cards or calling Codex.

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start development mode with file watching. |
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

The offline demo creates a two-skill Git repository and exercises chat selection,
approval, and independent Receipt controls without a live Codex session or Nix:

```sh
node --test --test-name-pattern='a two-skill Card' tests/chat.test.mjs
```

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

The Launcher switch only adds or removes DotCode's own desktop entry. Uninstall
also removes the Store installation and Receipt, leaving the Card, app data,
other launchers, and NixOS and Home Manager configuration unchanged.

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
