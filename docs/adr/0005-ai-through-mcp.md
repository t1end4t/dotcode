# AI controls DotCode through the server’s `/mcp` endpoint

External MCP clients do not run shell commands or write files through DotCode. They call only DotCode’s predefined operations (`search`, `add`, `detect`, `install`, `enable`, `disable`, `update`, `rollback`, `pin`, `uninstall`, and operations for services and Models), using the same code as the UI buttons. The existing Express server exposes these operations as MCP tools through `/mcp`.

- **In-app chat runs the user's installed Codex app-server over stdio, with Codex's own tools.** Codex resolves its existing configuration and provider. Each conversation has a working folder (home by default; new conversations inherit the previous one). The thread uses a read-only sandbox: Codex reads and inspects freely, and every file change or writing command pauses the turn until the user approves or rejects it in the panel, after which Codex continues. DotCode operations are added as dynamic tools called in process, so no DotCode bearer reaches the CLI. There is no SDK fallback. [ADR 0007](0007-claude-native-sessions.md) adds Claude Code as a separately selected agent; it is not a fallback for Codex.
- **The installer runs in the server, not in a separate process.** It writes Store contents, Activation, and Receipts, and holds pending Plans.
- **Operations that change state only create Plans.** AI can supply a Recipe or propose a fix to Activation. The tool returns a `planId` and a link to the UI. The user approves the Plan in the UI, and AI tracks it with `plan_status`. No tool can approve a Plan. Repository Q&A uses read-only tools and does not require approval.
- DotCode-managed changes (Library, installs, services, Models) still go through Plans. After the user approves or rejects one, the outcome is sent back to Codex in the same conversation so it can verify or adapt. Terminal Plans are no longer created: Codex's own approval-gated commands replace them. Read only mode never grants approvals.

## Security

The installer can run code on the machine, so `/mcp` is a trust boundary. Repository content and tool output are data, not authorization to execute code:

- `/mcp` uses the same local-request checks as the installer API: a loopback IP, a localhost `Host`, and a same-origin `Origin`. These checks block requests from other machines on the network and DNS rebinding from the browser.
- Use a randomly generated bearer token stored in `DOTCODE_HOME/mcp-token` with mode `0600`. MCP clients do not send `Origin`, so the origin check cannot establish which clients are authorized. The token blocks other users on the same machine who cannot read the file.
- In-app chat and Plan decisions use the local UI trust boundary without browser pairing. This assumes a single-user machine: loopback checks cannot distinguish OS users. Do not put DotCode behind a proxy or port forward. DotCode does not issue any MCP bearer to the native Codex process.
- `HOST` defaults to `127.0.0.1`. All write routes, including Library writes, check that requests are local even if the user changes `HOST`.

## Alternatives considered

- **Structured output with `installerActions`** (the old version of issue #13). This was dropped because it only worked in in-app chat and was tied to one SDK.
- **A stdio `dotcode mcp` command** that forwards to the HTTP API. It would not add a network endpoint, but would add a process and still need a token. It would not simplify the design.
- **The old Codex assistant** (removed in commit `f1ad5fe`) let AI write lifecycle scripts itself. Results were inconsistent; see ADRs 0002 and 0003.
