# The Detector proposes candidates; AI chooses how to install and asks only when needed

AI does not need to inspect the repository and machine from scratch for every installation. The Detector does that using predefined code:

- Inspect the file tree, release assets, manifests (`flake.nix`, `package.json`, `pyproject.toml`, `Cargo.toml`, `go.mod`, `SKILL.md`, and others), and the README’s installation section.
- Read information about the machine: architecture, libc, Nix, GPU, and PATH.
- Return ranked Recipe candidates.

## When to use each approach

| Situation | What happens |
|---|---|
| The user clicks Install and enough information is available | AI uses the Detector’s results and DotCode’s installation guidance to choose the Component, Recipe, and variant, then presents a Plan for approval |
| The decision depends on the user’s preference | AI asks in chat and offers clickable options while still accepting free-form answers. Answering does not approve the Plan |
| The Detector lacks information, or the README is the only source of instructions | AI supplies a Recipe within the installer’s supported capabilities. If it cannot, it explains why |
| The user asks about or compares repositories | The user can attach search results or Cards to chat by dragging and dropping or using the keyboard. Q&A uses read-only tools and does not automatically Add or Install anything |
| An installation exists but is missing a launcher | AI proposes a Plan to add Activation without downloading the installation again |

## Consequences

- **AI does not write files directly.** Chat calls read-only tools or proposes a Plan through `/mcp` (ADR 0005). The installer executes the approved Plan and updates the Receipt. If the installer does not support the fix, AI explains the limitation instead of writing the files itself.
- **Adding a repository does not require AI.** Search GitHub directly in the app or paste a URL. The Detector runs on Add and saves the results to the Card. On Install, it runs again if the results are more than 24 hours old.
- **The GitHub token** is optional and explicitly set in Settings, never imported from the shell or GitHub CLI. The server keeps it in `DOTCODE_HOME/github-token.json` (`0600`), does not return it to the browser, and sends it only to the GitHub API. Without it, GitHub lookups use anonymous limits.
