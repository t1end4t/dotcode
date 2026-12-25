# DotCode manages AI and development tools; Nix manages the base system

Two tools manage the machine: `nixos-conf` (NixOS and Home Manager) and DotCode. Nix manages the base system: drivers, Docker, nix-ld, networking, fonts, the desktop, and `nodejs`. DotCode manages AI and development tools that change frequently: CLIs, skills, plugins, subagents, MCP servers, services, LLM runtimes, and Models. DotCode never modifies `nixos-conf`. If something is needed at the system level, such as the CUDA toolkit, DotCode only notifies the user.

> [ADR 0006](0006-navigate-by-lifecycle-not-kind.md) supersedes this ADR where it treats `service` as a Component Kind or assigns Model management to DotCode. A Service has its own runtime identity; DotCode uses Model references only for Service diagnosis. The original decisions below are retained for history.

## New Kinds

| Kind | Store | Activation |
|---|---|---|
| `plugin` | Checkout at a pinned commit | Register through the agent’s CLI: `claude plugin marketplace add <storePath>` plus `install`/`enable`; `codex plugin marketplace add` plus `add`. Codex has no enable or disable command, so DotCode edits only the `[plugins."<name>@<mkt>"] enabled` setting in `~/.codex/config.toml` |
| `subagent` | Retain the selected file unchanged from a sparse checkout at a pinned commit (`files` backend) | Symlink `.md` files in `~/.claude/agents/` and `.toml` files in `~/.codex/agents/`. Do not convert between agent formats |
| `service` | An installation of a `cli` Component | A `systemd --user` unit containing `# managed-by: dotcode` |

- **A whole plugin is one Component.** The plugin manages its own skills, agents, hooks, and MCP servers; DotCode does not split them out. In a marketplace with multiple plugins, each plugin is a Component.
- **Activate a plugin only for the agent that matches its manifest:** `.claude-plugin/plugin.json` for Claude, and `.codex-plugin/plugin.json` for Codex.
- **An LLM runtime (llama.cpp, Ollama, vLLM) is a `cli`** with variants, plus a `service` when it runs as a server.
- **A service has three controls:** enable/disable creates or removes the unit; start/stop controls the process; autostart is on by default when the service is enabled and starts it at login without opening DotCode. Starting at boot before login requires linger to be configured outside DotCode. Running state, port, and logs are independent of Activation state. Check for port conflicts before starting.
- **Observation does not grant management rights.** The user manager reports process state even if a unit has drifted. DotCode blocks mutations when the fragment, drop-ins, pending reload, or managed login link conflict with the Receipt. The user can stop tracking a conflicting service by removing only the Receipt; the unit, login behavior, process, CLI and data are left alone.
- **Repair known DotCode configuration errors through a Plan.** For 9router, the [published 0.6.5 package](https://registry.npmjs.org/9router/-/9router-0.6.5.tgz) (`cli.js` and `src/cli/utils/input.js`) takes the interactive exit path without a TTY unless tray mode is selected. `--tray` skips that menu and keeps the server up even if no tray icon is available; `--skip-update` already selects tray mode for non-TTY stdin in 0.6.5. New DotCode 9router service Recipes include the tray flag. Assistant can propose a repair for an older matching managed Recipe after checking service status. The user approves the Plan before it runs; DotCode rechecks ownership before changing it and preserves login autostart and data. Adopted units are never rewritten.
- **A service references a CLI.** Do not disable or uninstall a CLI while any service depends on it. Updating or rolling back a CLI stops running services before switching versions and restarts them afterwards. Uninstalling only the service leaves the CLI installed.
- **Agent configuration:** Prefer the official CLI. If a file must be edited, modify only entries owned by DotCode and preserve everything else, including comments. Refuse to write configuration managed by Nix or Home Manager.

## Service secrets

DotCode does not store or display secret values or send them to AI. A Recipe records only the names of required variables. On installation, DotCode creates `~/.config/dotcode/secrets/<service>.env` with mode `0600` and one `KEY=` line per variable. The user fills in the values. DotCode reads the file only to check which keys are still missing and blocks start if any are missing. The unit reads the file through `EnvironmentFile=`. DotCode never overwrites an existing file. On uninstall, it keeps the file unless the user opts to delete the data.

There is no encryption in v1 because the machine does not have sops or agenix. `systemd-creds` and gnome-keyring were ruled out because services typically read secrets from environment variables, which would require a wrapper for each service. The keyring also unlocks only after login. Once `nixos-conf` has sops or agenix, the unit can point `EnvironmentFile=` at the file decrypted by Nix.

## Not Kinds

- **Hook.** Neither Claude Code nor Codex has a standalone hook format; plugins are how hooks are packaged. A hook written directly into `settings.json` breaks when its path changes (anthropics/claude-code#18517). Codex requires hook approval again whenever the hash changes. A repository that only contains hook scripts gets just the `Hook` badge.
- **Library.** A package with no executable entry point (`bin`, `[project.scripts]`) is installed into a project and has no user-level Activation destination. It gets just the `Library` badge.

## Model

A Model is registered in place in `DOTCODE_MODELS` (default: `~/LOCAL-AI-MODELS`), not moved into the Store. Files tens of gigabytes in size should not be duplicated, and the user still manages that directory. A service references a Model; a Model cannot be removed while any service uses it. v1 does not download Models from Hugging Face.

## Unmanaged

DotCode makes a read-only inventory of PATH, units in `~/.config/systemd/user/`, skill and agent directories, and installed plugins. Anything pointing into `/nix/store` belongs to Nix and is excluded. Everything else without a Receipt is Unmanaged. If an existing installation conflicts with a new one, DotCode tells the user to resolve it before retrying. DotCode does not run old lifecycle scripts. An active systemd user service can be adopted in place after the user approves a Plan linked to its Library Card. DotCode records the unit identity, not its commands or secrets. It leaves the running process, unit file, links and CLI untouched; only start, stop and unregister are available afterward. A changed unit requires unregistering and reviewing adoption again. Drop-ins and units that have pending config reloads are not supported. The `dotcode-9router.service` unit created by the old Runtime flow is Unmanaged until adopted.

## Alternatives considered

- **Install a plugin by symlinking it into `~/.claude/skills/`.** Claude automatically loads a skill directory containing `.claude-plugin/plugin.json`, but the documentation does not mention symlinks. This was dropped because it is not officially supported.
- **Manage all agent configuration and secrets.** This is Home Manager’s responsibility, and the machine does not yet have sops or agenix to encrypt secrets.

## Consequences

- Subagent Activation is a symlink. Claude Code 2.1.333 included a symlinked Markdown agent's prompt in a request captured by a local stub; Codex CLI 0.177.0 listed a symlinked TOML agent in `codex debug prompt-input`. Both checks used isolated user directories, regular-file controls, and no model calls. No copy fallback is needed for these versions.
- Out of scope for v1: Docker containers, Hugging Face datasets, and global instruction files.
