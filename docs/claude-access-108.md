# Claude Agent SDK access probe — #108

Throwaway asset: [`backend/claude-access.prototype.mjs`](../backend/claude-access.prototype.mjs). No product changes. Scope: [design #97](https://github.com/t1end4t/dotcode/issues/97#issuecomment-7836429903), [disclosure #95](https://github.com/t1end4t/dotcode/issues/95#issuecomment-7835634150), [authorization #96](https://github.com/t1end4t/dotcode/issues/96#issuecomment-7835985574). Human review pending.

## Reproduce

Run from the repo root on x86-64 NixOS with `bwrap` and the glibc loader available. npm downloads packages before execution. The runtime has a private network namespace with loopback only, a disposable home, no real home or repo mounted, and dummy credentials. Do not run the probe outside the namespace. Read-only `/nix/store` access is a fixture dependency, not a proposed production policy. The mock records only known marker presence and selected tool metadata; it does not retain request bodies. The SDK itself may keep native transcripts in the disposable namespace, as the persistence tests show.

```sh
direnv exec . sh -eu -c '
  sdk=$(mktemp -d /tmp/dotcode-sdk.XXXXXX)
  trap '\''rm -rf -- "$sdk"'\'' EXIT
  npm install --prefix "$sdk" --ignore-scripts @anthropic-ai/claude-agent-sdk@0.3.358
  timeout 120 bwrap --unshare-all --die-with-parent --clearenv \
    --ro-bind /nix/store /nix/store --ro-bind "$sdk" /sdk \
    --ro-bind "$PWD/backend/claude-access.prototype.mjs" /probe.mjs \
    --ro-bind "$(realpath /lib64/ld-linux-x86-64.so.2)" /lib64/ld-linux-x86-64.so.2 \
    --ro-bind "$(command -v bash)" /bin/bash --proc /proc --dev /dev --tmpfs /tmp \
    --dir /fixture/work --setenv HOME /fixture/home \
    --setenv PATH "$(dirname "$(command -v node)"):/bin" --setenv SHELL /bin/bash \
    --chdir /fixture/work -- "$(command -v node)" /probe.mjs
'
```

For a second executable smoke test, stage a complete alternate binary under `$sdk` before `bwrap` and pass its **sandbox** path via `--setenv FIXTURE_ALTERNATE_BINARY /sdk/<path-to-binary>`. An initialization and mock turn prove compatibility for those operations only. For release qualification, rerun the full probe against every supported pair and revalidate downstream controls after changing either version.

## Observations

NixOS `26.05`, Linux `6.18.55`, bubblewrap `0.12.0`, Node `24.22.2`, SDK `0.3.358`, executable `2.1.358`. The SDK found the bundled executable automatically and also initialized it via an explicit path. The previous executable (`0.3.357` npm package) could not be staged: downloads hit the time limit and left an incomplete file; it was not run. No installed personal executable or account was used.

### Permission paths

The mock returned one `Write`, then a completion. Every turn below reported success, including the denials. File existence, not turn status or `permission_denials` alone, determined whether the write took effect. The explicit deny cases did not emit a `Write` entry in `permission_denials` in this fixture.

| Case | `canUseTool` calls | File created |
| --- | ---: | --- |
| Default, callback denies / allows | 1 each | No / yes |
| `allowedTools: ['Write']`, callback would deny | 0 | Yes |
| `disallowedTools: ['Write']`, with or without hook allow | 0 | No |
| `PreToolUse` denies pre-approved `Write` | 0 | No |
| `dontAsk`, unapproved / pre-approved | 0 each | No / yes |
| `plan`, callback denies | 1 | No |
| `acceptEdits` | 0 | Yes |
| `bypassPermissions` with SDK opt-in | 0 | Yes |

`CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` corroborated the pre-approval behavior. The `plan` row includes a denying callback; it does not prove a write would be denied with an allowing callback. A native `Read` reached the mock without a callback. A fixed `Bash` write was refused by the callback and succeeded when `Bash` was pre-approved. A pre-approved shell command could also read from the test loopback service, and its result reached model context. The namespace, not the SDK permission mode, removed external network interfaces. No external destination was probed.

### Configuration, broker, and retention

| Area | Observed | Limit |
| --- | --- | --- |
| User settings and instructions | `settingSources: []` excluded fixture user/project `CLAUDE.md` and the user `Write` allow rule. Enabling `user` and `project` included both instruction markers; the user allow rule wrote without the callback. | Only those sources and rules were tested. Instructions cannot authorize a change. |
| Automatic memory | The fixture `MEMORY.md` marker reached the mock even with `settingSources: []` and `persistSession: false`. `settings: { autoMemoryEnabled: false }` removed it in the control. | Do not share a Native home with Protected, or treat settings discovery/history settings as a disclosure boundary. |
| Plugins and subagents | An explicitly loaded local plugin and programmatic agent advertised their fixture descriptions. SDK init also listed bundled plugins. Without `Read` in the parent toolset, the SDK refused the child because its toolset resolved to empty. With parent `Read` enabled, both child provider requests advertised only `Read`, the fixture marker reached the mock, and the SDK reported completion. | This demonstrates one child toolset and its disclosure, not complete subagent permission inheritance or plugin execution. Keep extensions out of constrained profiles until their reachable paths are verified. |
| Scoped SDK MCP | The broker returned a whitelisted port-conflict marker without the dummy secret stored beside it. The mutation handler denied the target before approval, denied the wrong target after approval, wrote the synthetic flag once for the matching grant, and denied it after revocation. SDK pre-approval did not invoke `canUseTool`; the handler made all four decisions. | No production DotCode MCP, bearer lifetime, concurrency, or already-running command revocation claim. Use per-operation validation and scope, not discovery or SDK approval alone. |
| Synthetic approval API | Same loopback endpoint: no credentials `403`, fixture provider credential `403`, separate human-side credential `204`. | Tests fixture authorization only, not protection against a same-OS-user process that can access human credentials. Do not infer human identity from localhost. |
| Session and retention | `getSessionMessages` found prior synthetic prompt and write contents for a persisted session; resume reused the ID and replayed the markers to the mock. A `persistSession: false` control had no SDK session messages and no temporary-prompt marker in files scanned under `.claude`, but still sent the prompt to the mock. | Not a guarantee of zero retention, deletion, crash recovery, or safe resumption after a policy change. Never replay Native history into Protected blindly. |

## Protected / Native decision for step 1

**Observed** means a capability worked in the stated fixture. **Blocked** means an observed result rules out a proposed mapping, not that all implementations are impossible. **Unverified** means no end-to-end profile was established. Withhold unverified profiles; don't silently switch modes.

| Execution | Protected | Native |
| --- | --- | --- |
| Read only | Unverified end to end. A filtered diagnostic worked, but that isn't OS-wide read-only. Use a read-only broker and no direct host writes or commands. | `dontAsk` alone is blocked as a mapping: pre-approved writes still execute. Native read also forwards results without DotCode filtering. |
| Ask before changes | Observed narrow mechanism: isolate native effects, require a matching grant at the broker, and filter before disclosure. Product approval, dispatch, and host effect boundaries remain unverified. | Callback-only mapping blocked by bare tool and user-setting allow rules. Validate enforcement across every enabled path before offering it. |
| Auto | Unverified: SDK init reported effective `auto`, but this scripted mock cannot validate a real classifier. `acceptEdits` is not a substitute for a bounded task grant with per-occurrence exceptions. | Unverified for the same reason. Do not equate native `auto` with DotCode's authorization policy. |
| Full access | Blocked for unrestricted native host access with no independent disclosure boundary. No constrained end-to-end implementation verified. | `bypassPermissions` worked for a fixture write. Unverified as a product profile; requires explicit opt-in and visibility into what DotCode cannot observe or govern. Installer invariants are separate. |

Safe fallback: filtered scoped diagnostics with changes performed explicitly by the human, or brokered changes only after the real approval boundary is independently verified. Use isolated homes, explicit tool/settings allowlists, restricted host mounts and network routes, and a separate user approval surface. Keep raw runtime history out of DotCode's history by default. Stop or explain when guarantees can't be met. Step 2 can revisit which policies belong in the UI; this probe does not change #97.

## Isolated Session integration — #115

With project dependencies installed, run `direnv exec . sh tests/check-claude-session.sh` from the repo root. This reuses the pinned SDK and mock provider in a private network namespace, with no Codex launcher or real credentials. The test uses the same Claude connection discovery and diagnostic loop as the main server with a synthetic bearer, model alias and gateway path. The existing local Session API exposes the fixture profile, starts work independently of its HTTP response, reconnects through GET without replay, and aborts the SDK/provider request on Stop. The test checks that the broker returns the port-conflict marker without transmitting the adjacent secret or project instructions.

This fixture is not registered by production startup. It does not certify a production access mode, billing route, native configuration, repair, browser flow, or restart recovery.

Browser demo: `direnv exec . sh tests/check-claude-session.sh --demo`, then open `http://127.0.0.1:3002` (override with `PORT`). The launcher builds the dock and exposes it via a private Unix socket relay; Claude and the mock provider stay in the isolated network namespace. The demo has no Codex launcher, uses disposable app state, and sends composer text only.
