# Every Component follows the Store, Activation, and Receipt model

All Kinds (`cli`, `desktop-app`, `skill`, `mcp`, `plugin`, `subagent`, `service`) share the same model, adapted from skills-manager (see `docs/research/skills-manager.md`):

- Installations live in the Store, with a separate location for each version.
- DotCode creates Activation to make an installation available for use.
- The Receipt records both.

The installer performs Component operations using predefined code. AI chooses how to install and proposes a Plan (ADR 0003), but does not execute it:

| Operation | How it works |
|---|---|
| Enable / disable | Create / remove Activation |
| Update | Install the new version alongside the old one, verify it, then switch Activation. Keep one previous version for rollback |
| Uninstall | Remove Activation, delete the Store installation, and delete the Receipt |

There is no separate “trial” state: installing is how the user tries a Component. Uninstall must therefore remove it cleanly.

## Consequences

- **Writes outside the workspace.** Activation is written to a fixed set of user-level destinations: `~/.local/bin` (or `~/.dotcode/bin` if `~/.local/bin` is not on PATH), `~/.local/share/applications`, the agent’s skill directory, and MCP configuration. The old policy allowed writes only inside the workspace; this policy expands that scope. DotCode still does not use sudo or edit NixOS or Home Manager configuration.
- **Remove only what is known to belong to DotCode.** Check with `lstat`: remove only symlinks pointing into the Store or wrappers containing `# managed-by: dotcode`. Never recursively delete an actual directory.
- **CLIs use wrappers instead of symlinks.** The wrapper adds Requirements to PATH and launches the Store binary. On NixOS, a foreign release binary uses `nix-ld` if it handles the binary's interpreter path, or `nix-alien` otherwise (ADR 0002).
- **Uninstall preserves app data and configuration.** Delete them only when the user selects specific paths from a list.
- **When updating a skill,** list any files present in the old version but absent from the new one so the user can approve the replacement.
- **`service` follows the same model** (ADR 0004): Activation is a `systemd --user` unit. The old Runtime flow has been removed.
