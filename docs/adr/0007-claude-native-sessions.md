# Run Claude Code natively next to Codex without substituting a provider

This supersedes only the Codex-only in-app runtime clause of [ADR 0005](0005-ai-through-mcp.md). Following Orca, DotCode drives the user's installed Claude Code through the Agent SDK and asks that CLI for its models, effort levels and applied settings, instead of reimplementing them. A Claude conversation does not share Codex history. DotCode does not use subscription login, persist a second credential, or fall back to another account, route or agent when the selected one is unavailable.

## Considered options

Loading all native settings would also load authority unrelated to the user's connection choice: [the access probe](../claude-access-108.md) showed that native allow rules can pre-approve writes and automatic memory can reach a provider. So only the connection, model aliases and effort cross over; hooks, plugins, memory and project settings stay out. Native tools run in the chosen folder, and a DotCode `PreToolUse` hook that fails closed asks the user for every call, including reads the CLI would otherwise run unprompted. This is not OS isolation. The Installer, external MCP and Plan decisions in ADR 0005 still apply; adding DotCode context and tools to Claude is a later step.

In **Read only**, Claude asks before each read and is never offered edits or commands. That narrows, and does not replace, ADR 0005's rule that Read only never grants approvals for changes.
