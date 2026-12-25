Use `direnv exec . <command>` for development commands; direnv provides the repo's tools and dependencies.
Before installing a missing tool, check it inside direnv and inspect `flake.nix`.

- `npm test`: run the test suite (`node --test`).
- `npm run lint`: type-check frontend and backend.
- `npm run dev`: start the local app and backend on port 3000.

Run `lint` and `test` before committing; CI runs both on every push and PR.

## Agent skills

### Issue tracker

Track issues and specs in GitHub Issues for `t1end4t/dotcode`.
See `docs/agents/issue-tracker.md`.
For the next step, read the Implementation sequence in the open `wayfinder:map` issue.

### Domain docs

Use a single-context layout: root `GLOSSARY.md` and `docs/adr/`.
See `docs/agents/domain.md`.

## graphify

For callers, dependencies, or change impact across files, use `graphify explain <symbol>` or `graphify affected <symbol>` if the CLI is available. Build or refresh the worktree-local graph with `graphify extract . --code-only` when needed. Verify results against current source. Use `rg` for exact text, test names, or when the graph is unavailable or incomplete.
