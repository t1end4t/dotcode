import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

const companions = new Map([
  ['https://github.com/stablyai/orca', {
    name: 'orca-ide', member: 'resources/bin/orca-ide',
    // Match Orca's AppRun: do not hand back to a session CLI from this entry point.
    environment: 'export ORCA_CLI_HANDOFF="${ORCA_CLI_COMMAND:-}"\n',
  }],
]);

export const appImageCompanion = githubUrl => companions.get(githubUrl);
export const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";

export async function appImageOffset(image) {
  // The squashfs in a little-endian ELF64 Type 2 AppImage starts after the section headers.
  const file = await open(image, constants.O_RDONLY | constants.O_NOFOLLOW);
  const header = Buffer.alloc(64);
  try {
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length ||
        header.readUInt32BE(0) !== 0x7f454c46 || header[4] !== 2 || header[5] !== 1 ||
        !header.subarray(8, 11).equals(Buffer.from('414902', 'hex'))) return;
    const offset = Number(header.readBigUInt64LE(40)) + header.readUInt16LE(58) * header.readUInt16LE(60);
    if (Number.isSafeInteger(offset) && offset >= header.length && offset < (await file.stat()).size) return offset;
  } finally { await file.close(); }
}

export function hasExecutableMember(listing, member) {
  return listing.split('\n').some(line => {
    const match = /^-[r-][w-][xs]\S{6}\s+\d+\/\d+\s+\d+\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+squashfs-root\/(\S+)$/.exec(line);
    return match?.[1] === member;
  });
}

export function companionScripts(companion, image, runner, entry) {
  // appimage-run runs its debug entry inside the FHS environment after preparing APPDIR.
  // It passes no arguments and prints cache info on stdout. Carry argv separately without
  // shell evaluation or consuming stdin, and reserve fd 3 for the real command's stdout.
  return {
    wrapper: `#!/bin/sh
set -eu
DOTCODE_APPIMAGE_ARGS=$(mktemp -d /tmp/dotcode-appimage.XXXXXXXXXX)
trap 'rm -rf -- "$DOTCODE_APPIMAGE_ARGS"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM
export DOTCODE_APPIMAGE_ARGS
if [ "$#" -eq 0 ]; then : > "$DOTCODE_APPIMAGE_ARGS/argv"; else printf '%s\\0' "$@" > "$DOTCODE_APPIMAGE_ARGS/argv"; fi
APPIMAGE_DEBUG_EXEC=${shellQuote(entry)} ${shellQuote(runner)} ${shellQuote(image)} 3>&1 >&2
`,
    entry: `#!/usr/bin/env bash
set -eu
mapfile -d '' -t args < "$DOTCODE_APPIMAGE_ARGS/argv"
unset DOTCODE_APPIMAGE_ARGS APPIMAGE_DEBUG_EXEC
cd -- "\${OWD:-$PWD}"
${companion.environment ?? ''}exec "$APPDIR"/${shellQuote(companion.member)} "\${args[@]}" >&3 3>&-
`,
  };
}
