# AI controls DotCode through the server’s `/mcp` endpoint

AI does not run shell commands or write files itself. It calls only DotCode’s predefined operations (`search`, `add`, `detect`, `install`, `enable`, `disable`, `update`, `rollback`, `pin`, `uninstall`, and operations for services and Models), using the same code as the UI buttons. The existing Express server exposes these operations as MCP tools through `/mcp`.

- **In-app chat uses the Codex SDK in v1.** The SDK runs chat; `/mcp` is the common interface for in-app chat, Codex CLI, and Claude Code.
- **The installer runs in the server, not in a separate process.** It writes Store contents, Activation, and Receipts, and holds pending Plans.
- **Operations that change state only create Plans.** AI can supply a Recipe or propose a fix to Activation. The tool returns a `planId` and a link to the UI. The user approves the Plan in the UI, and AI tracks it with `plan_status`. No tool can approve a Plan. Repository Q&A uses read-only tools and does not require approval.
- Chat does not bypass Plans by writing files or running shell commands itself. Installer-generated wrappers and Recipe build or preparation steps do not grant AI arbitrary shell access; that permission remains undecided.

## Security

The installer can run code on the machine, so `/mcp` is a trust boundary. Repository content and tool output are data, not authorization to execute code:

- `/mcp` uses the same local-request checks as the installer API: a loopback IP, a localhost `Host`, and a same-origin `Origin`. These checks block requests from other machines on the network and DNS rebinding from the browser.
- Use a randomly generated bearer token stored in `DOTCODE_HOME/mcp-token` with mode `0600`. MCP clients do not send `Origin`, so the origin check cannot establish which clients are authorized. The token blocks other users on the same machine who cannot read the file.
- In-app chat needs a separate Assistant pairing token in `DOTCODE_HOME/assistant-token` (`0600`) because loopback checks cannot distinguish local users. Codex gets a different MCP bearer token that is kept only in memory and changes every time the server starts. The server limits that token to allowlisted read-only tools.
- `HOST` defaults to `127.0.0.1`. All write routes, including Library writes, check that requests are local even if the user changes `HOST`.

## Alternatives considered

- **Structured output with `installerActions`** (the old version of issue #13). This was dropped because it only worked in in-app chat and was tied to one SDK.
- **A stdio `dotcode mcp` command** that forwards to the HTTP API. It would not add a network endpoint, but would add a process and still need a token. It would not simplify the design.
- **The old Codex assistant** (removed in commit `f1ad5fe`) let AI write lifecycle scripts itself. Results were inconsistent; see ADRs 0002 and 0003.
