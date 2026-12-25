# Claude Agent SDK access probe — #108

Throwaway asset: [`backend/claude-access.prototype.mjs`](../backend/claude-access.prototype.mjs). No product changes. Scope: [design #97](https://github.com/t1end4t/dotcode/issues/97#issuecomment-7836429903), [disclosure #95](https://github.com/t1end4t/dotcode/issues/95#issuecomment-7835634150), [authorization #96](https://github.com/t1end4t/dotcode/issues/96#issuecomment-7835985574). Human review pending.

## Reproduce

From the repo root on x86-64 NixOS, with `bwrap` and the glibc loader available. The npm step downloads packages; the runtime has a separate network namespace with private loopback, no real home or repo mounted, and dummy credentials. Do not run the probe outside the sandbox. The namespace has read-only access to `/nix/store` for runtime dependencies; this is test isolation, not a proposed product sandbox.

```sh
direnv exec . sh -eu -c '
  sdk=$(mktemp -d /tmp/dotcode-sdk.XXXXXX)
  npm install --prefix "$sdk" --ignore-scripts @anthropic-ai/claude-agent-sdk@0.3.358
  timeout 65 bwrap --unshare-all --die-with-parent --clearenv \
    --ro-bind /nix/store /nix/store --ro-bind "$sdk" /sdk \
    --ro-bind "$PWD/backend/claude-access.prototype.mjs" /probe.mjs \
    --ro-bind "$(realpath /lib64/ld-linux-x86-64.so.2)" /lib64/ld-linux-x86-64.so.2 \
    --ro-bind "$(command -v bash)" /bin/bash --proc /proc --dev /dev --tmpfs /tmp \
    --dir /fixture/work --setenv HOME /fixture/home \
    --setenv PATH "$(dirname "$(command -v node)"):/bin" --setenv SHELL /bin/bash \
    --chdir /fixture/work -- "$(command -v node)" /probe.mjs
'
```

## Observed

SDK `0.3.358`, bundled executable reported `2.1.358`, Node `24.22.2`. The loopback mock returned one `Write` call, then a completion. Each row reached the mock twice and returned SDK success; the file existence check determines whether the write happened.

| Case | Callback calls | Fixture file created |
| --- | ---: | --- |
| Default, callback denies | 1 | No |
| Default, callback allows | 1 | Yes |
| `allowedTools: ['Write']`, callback configured to deny | 0 | Yes |
| `disallowedTools: ['Write']` | 0 | No |
| `PreToolUse` denial with `Write` pre-approved | 0 | No |

The SDK also emitted `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` for the bare allow rule. A successful turn does not imply a requested action ran. A callback alone cannot enforce Ask before changes when another rule decides first. Hook denial is observed for this path and version only. A prompt is guidance, not enforcement. Re-run these checks on version changes and with every supported executable; the bundled result does not establish compatibility with a user-selected executable.

## Mode decision for step 1

No complete combination is verified. In the table, **withhold** is a release recommendation, not a claim the SDK rejected the mode.

| Execution | Protected | Native |
| --- | --- | --- |
| Read only | Withhold: one file-tool denial is not system-wide read-only or filtered disclosure. | Withhold: verify all reachable mutation paths under trusted native settings. |
| Ask before changes | Withhold: use isolated tools and broker reviewed host effects; verify disclosure and exact grants. | Withhold: callback-only gate is contradicted by the pre-approved Write observation. |
| Auto | Withhold: SDK classifier is not proof of a task-bound grant or per-occurrence exceptions. | Withhold: validate actual effects and exception gates, not a mode name. |
| Full access | Withhold: unrestricted host/native access cannot be called Protected without a separate disclosure boundary. | Unverified: no full-access run; requires explicit opt-in and honest disclosure, retention and observability limits. |

Pending evidence: alternate executable and version pairs; settings discovery and rule precedence beyond these cases; project/user instructions, memory, plugins and subagents; direct and indirect file/shell/network effects; scoped DotCode MCP, revocation and synthetic approval endpoint isolation; session resume, persistence and retained data. `settingSources: []`, `persistSession: false` and private namespaces are fixture configuration, not evidence those controls cover every production path. No real accounts, real installations or personal configuration were used.

Safe fallback pending evidence: expose filtered, scoped diagnostics and explicit human-operated changes without claiming native host execution is governed. Never silently switch a Protected session to Native or reuse Native history as filtered context. Step 2 can revisit whether these policies need separate UI modes; this probe does not change #97.
