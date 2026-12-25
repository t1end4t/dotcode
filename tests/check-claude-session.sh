#!/bin/sh
# Run from the repo root with direnv exec . sh tests/check-claude-session.sh
set -eu
sdk=$(mktemp -d /tmp/dotcode-session-sdk.XXXXXX)
trap 'rm -rf -- "$sdk"' EXIT
sandbox() {
  bwrap --unshare-all --die-with-parent --clearenv \
    --ro-bind /nix/store /nix/store --ro-bind "$PWD/node_modules" /sdk/node_modules \
    --ro-bind "$PWD/backend" /app/backend --ro-bind "$PWD/node_modules" /app/node_modules \
    --ro-bind "$(realpath /lib64/ld-linux-x86-64.so.2)" /lib64/ld-linux-x86-64.so.2 \
    --ro-bind "$(realpath "${DOTCODE_CLAUDE_BINARY:-$(command -v claude)}")" /bin/claude \
    --ro-bind "$(command -v bash)" /bin/bash --proc /proc --dev /dev --tmpfs /tmp \
    --dir /fixture/work --setenv HOME /fixture/home \
    --setenv PATH "$(dirname "$(command -v node)"):/bin" --setenv SHELL /bin/bash \
    --chdir /fixture/work "$@"
}
if [ "${1:-}" != --demo ]; then
  sandbox -- "$(command -v node)" /app/backend/claude-access.prototype.mjs --session
  exit
fi
npm run build
mkdir "$sdk/bridge"
sandbox --bind "$sdk/bridge" /bridge --ro-bind "$PWD/frontend/dist" /app/dist \
  -- "$(command -v node)" /app/backend/claude-access.prototype.mjs --demo &
worker=$!
trap 'kill "$worker" 2>/dev/null || true; wait "$worker" 2>/dev/null || true; rm -rf -- "$sdk"' EXIT
trap 'exit 130' INT TERM
for attempt in 1 2 3 4 5 6 7 8 9 10; do
  [ -S "$sdk/bridge/demo.sock" ] && break
  sleep 1
done
test -S "$sdk/bridge/demo.sock"
node --input-type=module -e '
  import { connect, createServer } from "node:net";
  const [socket, port] = process.argv.slice(1);
  createServer(client => {
    const target = connect(socket);
    client.on("error", () => target.destroy());
    target.on("error", () => client.destroy());
    client.on("close", () => target.destroy());
    target.on("close", () => client.destroy());
    client.pipe(target).pipe(client);
  }).listen(Number(port), "127.0.0.1", () => console.log(`Claude demo: http://127.0.0.1:${port}`));
' "$sdk/bridge/demo.sock" "${PORT:-3002}"
