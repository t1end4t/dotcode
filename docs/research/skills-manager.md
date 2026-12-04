# Lessons from xingkongliang/skills-manager

Source: https://github.com/xingkongliang/skills-manager, commit `f374817` (2026-11-14).
The Rust code in `src-tauri/src/core` was also reviewed, not just the README.

Status: research notes. Decisions are recorded in ADRs 0001–0003 and take precedence over this file. The "Extending this to DotCode" section below has been superseded by ADR 0002. This file is retained for implementation details not covered by the ADRs: ownership rules, safe updates, and content hashes.

## Why update, disable/enable, and uninstall are easy

They separate **installing a skill** from **enabling a skill for an agent**:

```
~/.skills-manager/skills/<name>/      ← library: one actual copy of each skill
~/.claude/skills/<name>  → symlink    ← deployment: link to the library
~/.codex/skills/<name>   → symlink
```

There are two record tables (`core/migrations.rs:72-106`):

- **`skills`**: where a skill comes from and which version is installed. Includes `source_type` (git, skillssh, local, zip), `source_ref`, `source_subpath`, `source_branch`, `source_revision` (installed commit), `remote_revision`, `content_hash`, `update_status`, `last_checked_at`, `last_check_error`.
- **`skill_targets`**: where a skill has been placed and for which agent. Includes `tool`, `target_path`, `mode` (symlink or copy), `source_hash`, `UNIQUE(skill_id, tool)`.

| Operation | Approach |
|---|---|
| Enable for an agent | Create a symlink and add a row to `skill_targets` (`commands/sync.rs:300`) |
| Disable | Delete the symlink. The copy in the library remains, so it can be enabled again immediately |
| Update | Replace the directory in the library. All symlinks automatically see the new version; only copies need to be resynchronized (`resync_copy_targets`) |
| Uninstall | Remove the recorded targets, delete the library directory and record, and write an audit log (`commands/skills.rs:750`) |
| Check for updates | Run `git ls-remote` and compare the commit with `source_revision`; no clone is needed. Skills from the same large repo query the remote only once (`check_all_skill_updates`) |

## DotCode at the time of these notes

- A skill is written in a form, then saved directly to `workspace/.agents|.claude/skills/<name>/SKILL.md` (`runtime.mjs` `agentFiles`).
- Disable means **deleting the file** and saving a backup in `runtime/backups/`. Enabling it again requires rewriting the content.
- Each skill belongs to exactly one agent (ID `agent:skill:name`). Using it for both Codex and Claude requires two copies.
- Third-party skills (`npx skills add …` in `frontend/src/data/items.ts`) go through AI chat like an ordinary tool, with `install.sh`/`update.sh`. This is heavyweight and produces inconsistent results for what is only a directory of files.
- Global skills (`~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`) are displayed but cannot be managed (`installedSkills`).

## Lessons to adopt, ranked by value

1. **Library + symlink deployment.** This is the core change. Store skills in `DOTCODE_HOME/skills/<name>/` and symlink them into `workspace/.agents/skills/` or `workspace/.claude/skills/`. One skill can be used by both agents, and disabling it only removes the link.

2. **Record provenance when installing from GitHub.** Save the repo, subpath, branch, commit, and content hash. With these fields, updating becomes a deterministic server operation, with no AI-generated script required. Skill installation should also be separated from the tool lifecycle-scripts flow.

3. **Delete only what is certainly ours** (`core/sync_engine.rs:83-230`, `:475-530`).
   - Check the target type with `lstat` (without following symlinks). The possibilities are: absent, our link, an unknown link, a real directory, or a real file.
   - Deletion permission is represented by `ReplacePolicy` (an enum, not a bool), so every caller must state its intent explicitly.
   - *"A row is a statement about the past, never proof that whatever is on disk is ours."* A record saying `symlink` must not permit deletion of a real directory that has replaced that link.
   - The deletion function must match the type checked: use `unlink` for a link, not `remove_dir_all`. If the disk changes between the check and deletion, the operation fails instead of deleting the wrong thing.
   - Reject cases where src and dst are nested in either direction.
   - For symlinks: a link pointing into the library is certainly DotCode's.

4. **Safe updates** (`core/removals.rs`, `update_git_skill_internal` in `commands/skills.rs`).
   - Extract the new version into a sibling staging directory, then swap it into place with `rename`. A guard cleans up the staging directory on failure.
   - Before swapping, list **existing files that are absent from the new version**. These may be files written into the directory by the user or the skill itself (issue #256: a user lost a template). An entirely removed directory is reported as one `dir/` line.
   - The user must approve that exact list. If the list changes, ask again. During bulk updates, that skill is held back rather than updated automatically.
   - This fits DotCode's existing Plan/approval mechanism.

5. **Small details**
   - Treat a directory as a skill only if it contains `SKILL.md` (accept `skill.md` for older versions), not `README.md` or `CLAUDE.md` (`docs/skill-format-detection-spec.md`).
   - Ignore `__pycache__`, `*.pyc`, `.DS_Store` when calculating the content hash; otherwise copies will always be considered modified (`core/content_hash.rs`).
   - Extract zip files safely, preventing zip-slip. An archive must contain exactly one skill (`core/installer.rs`).
   - Do not hold a lock during network calls: resolve the remote first, then acquire the lock.

6. **Adopt.** Their `skills adopt <dir> --dry-run` command moves an existing skill into the library and replaces it with a symlink. DotCode could use this approach for global skills that are currently read-only. A policy decision is needed, because DotCode currently allows changes only within the workspace.

7. **Let AI call commands instead of writing files itself.** The `manage-skills` skill lets an agent control the app through the CLI (`--json`, `--dry-run`, typed errors such as `TARGET_CONFLICT`), rather than writing directly into an agent's directory. Applied to DotCode: the assistant calls deterministic operations such as install-from-repo, enable, disable, update, and remove.

## What not to adopt

SQLite (the current JSON state is sufficient), the merge and Git backup engine, support for 56 agents, and Windows junctions. Presets can wait.

## Extending this to DotCode: more than skills

DotCode manages many kinds of items: skills, MCP, instructions, CLI tools, desktop apps, services, and learning materials. The lesson is not specific to skills. It is an organizational pattern that can apply to everything: **versioned installation → Activation (link) → provenance record**. Package managers already have this model:

| | Installation location | Activation | Removal / rollback |
|---|---|---|---|
| skills-manager | `~/.skills-manager/skills/<name>` | symlink into the agent directory | delete the link |
| Nix | `/nix/store/<hash>-pkg` | profile / gc-root | remove the root, roll back the generation |
| Scoop (Windows) | `apps/<name>/<version>` | `current` junction + shim | `scoop reset`, uninstall |
| Homebrew (macOS) | `Cellar/<name>/<version>` | symlink into the prefix | `brew unlink` / `switch` |

DotCode does not need to reinvent this. Its role is to provide a common contract over the backends: install, update, uninstall, verify, and a provenance record.

### By item kind

| Kind | Approach |
|---|---|
| Skill, MCP, instruction | Just files. DotCode manages them with deterministic code (library + symlink), without AI or Nix |
| CLI tool, desktop app | Install through a backend, preferring Nix |
| Service | As above, with runtime support added (currently systemd user) |
| Learning materials | Not installed; only a Card (at most, clone into the workspace for reading) |

### Nix is the preferred backend, not the central model

Nix runs on NixOS, other Linux distributions, and macOS. On Windows it only works through WSL.

Proposed order of preference:

1. Repo with an existing `flake.nix`
2. Package in nixpkgs
3. Release binary with a pinned checksum (wrap with `buildFHSEnv` / `steam-run` if needed)
4. Language package manager (`uvx`, `npx`, `cargo`)
5. Finally, a custom derivation (AI easily gets hashes and dependencies wrong)

To check for updates automatically without asking AI, pin the revision (flake ref or nixpkgs rev) in the provenance record.

### Data-based Recipes instead of arbitrary scripts

Currently AI writes an arbitrary `install.sh` for each app. Gradually move to AI generating a data-based Recipe that the server executes deterministically:

```json
{ "backend": "nix-flake", "ref": "github:owner/repo/<rev>", "attr": "default" }
{ "backend": "nixpkgs", "attr": "ripgrep", "rev": "<nixpkgs-rev>" }
{ "backend": "github-release", "repo": "owner/repo", "asset": "...", "sha256": "..." }
```

Then update, disable, and uninstall become deterministic operations, with AI needed only to select a Recipe. Arbitrary scripts remain a last resort.

## Decided (2026-11-20)

- **No separate "trial" state.** Installing and using something is the trial; uninstall it if it does not work out. Consequently, uninstall must be clean and reliable, because that is what makes "just install and try it" safe.
- **Cross-platform support (Windows, macOS) remains open, but is not a current target.** Do not separate backends now. Only avoid hard-coding where easy to do so; for example, prompts should say "choose a backend for the detected platform, preferring Nix when available" rather than "always use .nix". Note: DotCode is already tied to Linux (bash scripts, systemd user, `.desktop` launchers), so future Windows support is a separate project.
- **The GitHub repo installation flow has been decided**; see the ADRs and terminology in `GLOSSARY.md`:
  - [0001](../adr/0001-store-activation-receipt.md): the Store → Activation → Receipt model for every Kind.
  - [0002](../adr/0002-recipes-on-nix-and-mise.md): Recipes run on Nix and mise Backends, with v1 limited to NixOS.
  - [0003](../adr/0003-detector-first-ai-fallback.md): the Detector runs first; AI is used only when needed.
  - Compared with the sections above, mise replaces "release binary" and "language package manager" in the Nix priority order.
  - Existing apps using `install.sh` remain unchanged for now.
  - Library organization will be discussed separately.

## Minor error found

The `skills-manager` Card in `frontend/src/data/items.ts` contains incorrect information. The installation command is not `cargo install skills-manager` (the app is downloaded from the release page, and the CLI is named `skills-manager-cli`), and the library is at `~/.skills-manager`, not `~/.skills`.
