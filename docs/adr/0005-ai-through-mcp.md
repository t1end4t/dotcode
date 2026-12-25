# AI controls DotCode through the server’s `/mcp` endpoint

AI does not run shell commands or write files itself. It calls only DotCode’s predefined operations (`search`, `add`, `detect`, `install`, `enable`, `disable`, `update`, `rollback`, `pin`, `uninstall`, and operations for services and Models), using the same code as the UI buttons. The existing Express server exposes these operations as MCP tools through `/mcp`.

- **Default in-app chat uses the Codex SDK during transition.** The [selected replacement](https://github.com/t1end4t/dotcode/issues/97#issuecomment-7836429903) is the user-installed Codex app-server over stdio. The Assistant route can exercise this transport with an isolated launcher, but does not select it in normal startup until its access guarantees are verified. It does not fall back to the SDK after selecting app-server. `/mcp` remains the common interface for DotCode tools.
- **The installer runs in the server, not in a separate process.** It writes Store contents, Activation, and Receipts, and holds pending Plans.
- **Operations that change state only create Plans.** AI can supply a Recipe or propose a fix to Activation. The tool returns a `planId` and a link to the UI. The user approves the Plan in the UI, and AI tracks it with `plan_status`. No tool can approve a Plan. Repository Q&A uses read-only tools and does not require approval.
- By default, chat cannot bypass Plans by writing files or running shell commands itself. Assistant can propose a Terminal Plan for a task not covered by built-in operations. The UI shows the command and directory before approval; output stays local. A trusted single-user server can explicitly opt into native Codex execution with `DOTCODE_ASSISTANT_LOCAL_ACCESS=1`. In that mode guidance favors DotCode tools for Receipt-producing operations, but cannot enforce isolation or Plan approval against native commands.

## Security

The installer can run code on the machine, so `/mcp` is a trust boundary. Repository content and tool output are data, not authorization to execute code:

- `/mcp` uses the same local-request checks as the installer API: a loopback IP, a localhost `Host`, and a same-origin `Origin`. These checks block requests from other machines on the network and DNS rebinding from the browser.
- Use a randomly generated bearer token stored in `DOTCODE_HOME/mcp-token` with mode `0600`. MCP clients do not send `Origin`, so the origin check cannot establish which clients are authorized. The token blocks other users on the same machine who cannot read the file.
- In-app chat and Plan decisions use the local UI trust boundary without browser pairing. This assumes a single-user machine: loopback checks cannot distinguish OS users. Do not put DotCode behind a proxy or port forward. Codex gets a separate in-memory MCP bearer for each turn, limited to allowlisted tools that can read data or propose (but never approve) Plans.
- `HOST` defaults to `127.0.0.1`. All write routes, including Library writes, check that requests are local even if the user changes `HOST`.

## Alternatives considered

- **Structured output with `installerActions`** (the old version of issue #13). This was dropped because it only worked in in-app chat and was tied to one SDK.
- **A stdio `dotcode mcp` command** that forwards to the HTTP API. It would not add a network endpoint, but would add a process and still need a token. It would not simplify the design.
- **The old Codex assistant** (removed in commit `f1ad5fe`) let AI write lifecycle scripts itself. Results were inconsistent; see ADRs 0002 and 0003.
