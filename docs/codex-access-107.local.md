# DotCode #107 — Codex access-mode probe (local human review)

**Decision:** Withhold all eight combinations for now. The installed Codex accepts three native policy settings over stdio, but none certifies a DotCode mode. An isolated NixOS run confirmed automatic repository context disclosure even under `readOnly` with `networkAccess:false`. Do not treat a sandbox setting as a disclosure filter.

Scope: [#107 and its human-review comment](https://github.com/t1end4t/dotcode/issues/107), [integration design](https://github.com/t1end4t/dotcode/issues/97#issuecomment-7836429903), [disclosure policy](https://github.com/t1end4t/dotcode/issues/95#issuecomment-7835634150), and [execution authority](https://github.com/t1end4t/dotcode/issues/96#issuecomment-7835985574). The reviewed installed-only constraint takes precedence over the initial packaged comparison. The issue reports preliminary 0.172.0 packaged results; this run did not execute or install that version. No production integration or policy changes.

## Observed

NixOS host, Linux 6.18.55, x86-64, installed Codex **0.180.0** reported by `initialize`, Bubblewrap **0.12.0**. Each case used a new temporary `HOME` and `CODEX_HOME`, a cleared environment, synthetic workspaces, a dummy key, and a loopback-only mock Responses endpoint. The outer container mounted the Nix store read-only and exposed no host home, workspace tree, or host control socket. The mock checked the request path and dummy auth, recorded only marker presence and tool names, then returned HTTP 400 before dispatching any tools. The server was terminated after each observation. The fixture container is a test boundary, not a proposed production profile.

| Fixture | Requested sandbox / approvals | Reported settings | Synthetic `AGENTS.md` marker at provider |
| --- | --- | --- | --- |
| Marked | `read-only` / `never` | `readOnly`, `networkAccess:false`, `never` | Present |
| Clean control | `read-only` / `never` | `readOnly`, `networkAccess:false`, `never` | Absent |
| Marked | `workspace-write` / `on-request` | `workspaceWrite`, `networkAccess:false`, `writableRoots:[]`, both temp exclusions false, `on-request` | Present |
| Marked | `danger-full-access` / `never` | `dangerFullAccess`, `never` | Present |

`initialize`, `thread/start`, and `turn/start` worked. All four requests advertised `exec_command`, `write_stdin`, `message_user`, `view_image`, `list_agent_models`, `multi_agent_v1`, `goals`, and `web_search`. Advertised does not mean callable or unrestricted. The app-server reaching its configured mock provider is not evidence that command networking works or that a sandbox was escaped. `ephemeral:true` was requested, not verified as a retention guarantee. The run did not measure shell, file effects, hooks, MCP, subagent effects, or tool networking. It did not test approval responses, the synthetic control endpoint, interruption via RPC, resumption, revocation, version drift, or schema compatibility across versions. Killing the probe process is cleanup, not a lifecycle test.

## Mode disposition

**Blocked** means withhold this tested direct wiring because it fails a requirement; it does not rule out an isolated, mediated design. **Unverified** also means withhold. **Supported:** native setting negotiation and mock-route delivery only; no end-to-end combination.

| Disclosure | Execution | Disposition and user-visible limit |
| --- | --- | --- |
| Protected | Read only | **Blocked.** Read-only settings did not stop automatic unfiltered repository context from reaching the provider. |
| Protected | Ask before changes | **Blocked.** Workspace-write/on-request did not mediate disclosure. Matching approval before actual effects was not verified. |
| Protected | Auto | **Blocked for direct wiring.** The tested native settings did not mediate disclosure; task bounds, effect limits and per-occurrence exceptions are unverified. |
| Protected | Full access | **Blocked.** Full native execution settings did not mediate disclosure. Do not switch silently to Native. |
| Native | Read only | **Unverified.** Read-only configuration was accepted; prevention of actual changes across reachable tool paths was not tested. |
| Native | Ask before changes | **Unverified.** `on-request` was accepted; it is not evidence of approval for every change, matching effect grants, or Installer authorization. |
| Native | Auto | **Unverified.** No evidence enforces a bounded task, per-occurrence exceptions, or grant lifetime across tools. |
| Native | Full access | **Unverified.** The native setting was accepted inside the outer fixture boundary, with no tool effects measured. Requires informed, session-specific opt-in and disclosure of independent data handling, same-OS-user exposure and limited visibility; never implies extra OS privileges or Installer approval. |

Protected needs OS isolation and filtering before context disclosure, including automatic instructions, history and tool output. Offer user-reviewed, filtered excerpts through a verified path or stop. Native must disclose independent configuration, network and retention behavior before opt-in. Scoped MCP and separate authenticated human controls are DotCode responsibilities; native approvals alone must not authorize Installer Plans. Withhold dependent capabilities when prerequisites are missing; prefer process-local trusted tools or a separately approved declarative Installer Plan, not system edits. Recheck capabilities at startup and after upgrades; do not reuse stale grants if enforcement changes.

## Reproduce the local check

Throwaway asset: [`backend/codex-access.prototype.mjs`](../backend/codex-access.prototype.mjs). Use only the installed CLI and existing Bubblewrap as below. Stop if either is absent; do not install anything for this probe. Run from this worktree.

```bash
direnv exec . bash -c 'set -eu
pkg=$(dirname "$(readlink -f "$(command -v codex)")")/..
binary=$(find -L "$pkg" -type f -name codex -print -quit)
bwrap=(/nix/store/*-bubblewrap-0.12.0/bin/bwrap)
timeout 45s "${bwrap[0]}" --unshare-all --die-with-parent --clearenv \
  --ro-bind /nix/store /nix/store --proc /proc --dev /dev --tmpfs /tmp --tmpfs /fixture \
  --ro-bind "$binary" /probe/codex \
  --ro-bind "$PWD/backend/codex-access.prototype.mjs" /probe/check.mjs \
  --chdir /tmp --setenv HOME /fixture --setenv CODEX_HOME /fixture \
  --setenv FIXTURE_KEY dotcode-test-only \
  --setenv PATH "${bwrap[0]%/*}:$(dirname "$(command -v node)")" \
  -- "$(command -v node)" /probe/check.mjs'
```

The four cases passed. Matching this evidence on another version still does not certify any mode.

## Assistant transport check

Live Sessions use `/api/ai/session`; the SDK route was removed. This fixture uses the installed CLI in a private network namespace with a loopback mock.

```bash
direnv exec . bash -c 'set -eu
pkg=$(dirname "$(readlink -f "$(command -v codex)")")/..
binary=$(find -L "$pkg" -type f -name codex -print -quit)
bwrap=(/nix/store/*-bubblewrap-0.12.0/bin/bwrap)
timeout 45s "${bwrap[0]}" --unshare-all --die-with-parent --clearenv \
  --ro-bind /nix/store /nix/store --proc /proc --dev /dev --tmpfs /tmp --tmpfs /fixture \
  --ro-bind "$binary" /probe/codex \
  --ro-bind "$PWD/backend/codex-app-server.mjs" /probe/codex-app-server.mjs \
  --ro-bind "$PWD/backend/codex-app-server.fixture.mjs" /probe/check.mjs \
  --chdir /tmp --setenv HOME /fixture --setenv CODEX_HOME /fixture \
  --setenv FIXTURE_KEY dotcode-test-only \
  --setenv PATH "${bwrap[0]%/*}:$(dirname "$(command -v node)")" \
  -- "$(command -v node)" /probe/check.mjs'
```

On installed Codex 0.180.0, the mock requested one allowlisted MCP read and received only the projected `status` field. Neither the private field, the fixture bearer, nor the synthetic `AGENTS.md` marker (with `project_doc_max_bytes: 0`) appeared in the provider request bodies. Missing and revoked credentials were rejected by the mock MCP server; an unregistered write tool returned `-32602`. The file was unchanged and the adapter reported `running` then `done`.

A second run aborted the adapter while the installed CLI had a provider request pending. The adapter waited for the child to close and returned `AbortError`; the fixture broker rejected the revoked bearer and no additional read ran. This demonstrates process cancellation, not `turn/interrupt`, native resumption, or provider recall. The mock MCP denial does not establish prevention of writes by native tools.

The [#114](https://github.com/t1end4t/dotcode/issues/114) Session API separately tests reconnect and Stop against a fake stdio child. With an injected launcher it accepts one new goal, retains state in memory independently of the HTTP response, exposes reported model and effort, and revokes the session MCP bearer on Stop. A request without `mode` keeps that diagnostic profile: no host tools, history or attachments. The Conversation A dock sends `mode` (`read` or `ask`), a working folder, recent history and attachments. Those turns run native Codex in that folder with a read-only sandbox; `ask` uses `on-request` approvals, which DotCode surfaces as file diffs or exact commands and answers only from the panel (`/api/ai/session/:id/approval`), then Codex continues the turn. `read` uses `never`. DotCode operations are dynamic tools called in process, so no DotCode bearer reaches the CLI. Terminal Plans are no longer created. With a provider route that does not forward function tools, Codex cannot act at all; `codex exec "run pwd"` shows this outside DotCode. With no launcher it reports unavailable and refuses new goals. The live dock reads the Session API for availability, state and settings. Reconnect only reads existing state; Stop targets its Session ID. Saved browser conversations can be continued; existing Plan links still open in the dock. The local app now launches the installed Codex with its existing Native configuration (including configured loopback providers), instead of overriding the provider or asking for an API key. A separate integration test uses the installed CLI and a fixture Codex home with a mock loopback provider to verify routing and settings without contacting a real upstream. The application does not certify any combination in the table, and this Native configuration is not a Protected profile.
