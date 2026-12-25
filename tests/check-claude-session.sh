#!/bin/sh
# Run from the repo root with direnv exec . sh tests/check-claude-session.sh
set -eu
sdk=$(mktemp -d /tmp/dotcode-session-sdk.XXXXXX)
trap 'rm -rf -- "$sdk"' EXIT
npm install --prefix "$sdk" --ignore-scripts @anthropic-ai/claude-agent-sdk@0.3.358
timeout 60 bwrap --unshare-all --die-with-parent --clearenv \
  --ro-bind /nix/store /nix/store --ro-bind "$sdk" /sdk \
  --ro-bind "$PWD/backend" /app/backend --ro-bind "$PWD/node_modules" /app/node_modules \
  --ro-bind "$(realpath /lib64/ld-linux-x86-64.so.2)" /lib64/ld-linux-x86-64.so.2 \
  --ro-bind "$(command -v bash)" /bin/bash --proc /proc --dev /dev --tmpfs /tmp \
  --dir /fixture/work --setenv HOME /fixture/home \
  --setenv PATH "$(dirname "$(command -v node)"):/bin" --setenv SHELL /bin/bash \
  --chdir /fixture/work -- "$(command -v node)" /app/backend/claude-access.prototype.mjs --session
