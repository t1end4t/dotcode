// Disposable #104 fixtures. Commands and outputs are strings, never executed.
export type Evidence = { title: string; status: 'Read' | 'Failed' | 'Found' | 'Applied' | 'Verified'; note: string; command: string; output: string };
export const incidents = {
  orca: {
    title: 'Orca AppImage integration', target: 'orca.AppImage', kind: 'Desktop app', ownership: 'Unmanaged AppImage',
    prompt: 'Orca opens, but its launcher has a blank icon and `orca` isn’t available in a fresh shell. Can you fix both without replacing my AppImage?',
    diagnosis: 'The launcher points to an icon that was never installed. The companion CLI is bundled, but nothing exposes it on your PATH.',
    recovery: 'The built-in repair preview matched the launcher but found no standalone CLI. Inspecting the bundled entry revealed a separate companion, so the proposed fix leaves the original image alone.',
    evidence: [
      { title: 'Inspect the existing launcher', status: 'Read', note: 'The launcher points to the right AppImage.', command: 'grep -E "^(Exec|Icon)=" ~/.local/share/applications/orca.desktop', output: 'Exec=/home/demo/Applications/orca.AppImage\nIcon=orca\n\nNo matching icon in the user icon cache.' },
      { title: 'Built-in repair could not find the CLI', status: 'Failed', note: 'The preview matched the launcher, not the companion. Nothing changed.', command: 'DotCode / Repair preview', output: 'Launcher: matched ~/.local/share/applications/orca.desktop\nCompanion CLI: no standalone release asset\nResult: no complete Repair Plan\nWrites: 0' },
      { title: 'Find the companion and icon in the bundle', status: 'Found', note: 'Both assets were found in an isolated fixture.', command: 'Inspect isolated AppImage inventory', output: 'usr/share/icons/hicolor/256x256/apps/orca.png\nresources/cli/orca\nSnapshot only; AppImage not launched on the host.' },
    ],
    plan: { title: 'Install the icon and expose the companion CLI', description: 'Keep the current AppImage and launcher. Add a user-level icon and a wrapper for the bundled companion.', scope: ['~/.local/share/icons/hicolor/256x256/apps/orca.png', '~/.local/bin/orca', 'Refresh the user icon cache; verify launcher and fresh-shell CLI'], recovery: 'Remove only the two new files and refresh the user icon cache. The AppImage and launcher are untouched.', diff: '+ ~/.local/share/icons/hicolor/256x256/apps/orca.png\n+ ~/.local/bin/orca → existing AppImage companion\n  ~/Applications/orca.AppImage (unchanged)' },
    apply: { title: 'Apply the two user-level changes', status: 'Applied', note: 'Icon and wrapper added. Original image unchanged.', command: 'Apply approved Unmanaged repair', output: 'Created the user icon and CLI wrapper.\nOriginal AppImage checksum unchanged.\nNo Installer Receipt created.' },
    checks: [
      { title: 'Render Orca’s launcher in a cold cache', status: 'Verified', note: 'Desktop entry resolves the bundled Orca icon.', command: 'Inspect launcher from a cold desktop cache', output: 'Icon=orca\nResolved asset matches the bundled Orca icon.\nThe rendered launcher uses the resolved asset.' },
      { title: 'Run Orca from a fresh login shell', status: 'Verified', note: 'The wrapper reaches the correct bundled CLI.', command: 'bash -lc "command -v orca && orca --version"', output: '/home/demo/.local/bin/orca\nOrca CLI 0.14.2\nTarget: ~/Applications/orca.AppImage (bundled companion)' },
    ],
    outcome: 'The launcher shows the Orca icon, and the companion CLI responds from a fresh login shell.', boundary: 'The original AppImage is unchanged and remains Unmanaged.',
  },
  router: {
    title: '9router service failure', target: '9router.service', kind: 'User service', ownership: 'Unmanaged user service',
    prompt: 'My 9router user service exits with status 0, but the endpoint stops responding. Can you get the service to stay up?',
    diagnosis: 'The unit uses a command that returns after launch. An unrelated process also owns its configured port, so a successful exit or an open port does not prove 9router is up.',
    recovery: 'Rather than restart the same unit or stop an unrelated process, run 9router in the foreground on an unused loopback port.',
    evidence: [
      { title: 'Inspect the user unit and filtered journal', status: 'Read', note: 'systemd records exit 0, then marks the unit inactive.', command: 'systemctl --user status 9router.service', output: 'Active: inactive (dead)\nMain PID: 4512 (code=exited, status=0/SUCCESS)\nJournal: Error: address already in use on port 20128\n1 sensitive field removed before display.' },
      { title: 'Probe the configured endpoint', status: 'Failed', note: 'Port 20128 responds, but it is not 9router.', command: 'curl -fsS http://127.0.0.1:20128/health', output: 'HTTP/1.1 200 OK\n{"service":"fixture-preview"}\nCheck failed: expected service identity 9router.' },
      { title: 'Identify a safe alternative', status: 'Found', note: 'Port 20129 is free; the unrelated listener can stay running.', command: 'Inspect loopback listeners and unit arguments', output: '127.0.0.1:20128  fixture-preview (PID 2021)\n127.0.0.1:20129  free\nUser unit is not generated by Nix or Home Manager.' },
    ],
    plan: { title: 'Keep 9router in the foreground on port 20129', description: 'Back up the existing user unit, bind to loopback only, then reload and restart just 9router. Clients must use port 20129.', scope: ['~/.config/systemd/user/9router.service', 'Reload user systemd and restart only 9router.service', 'Check service identity and continued availability on port 20129'], recovery: 'Restore the prior unit from the backup and reload the user manager. Do not stop the other listener.', diff: '- ExecStart=/home/demo/.local/bin/9router start --port 20128\n+ ExecStart=/home/demo/.local/bin/9router serve --host 127.0.0.1 --port 20129\n  Other listener on 20128 (unchanged)' },
    apply: { title: 'Reload and restart the approved user unit', status: 'Applied', note: 'Unit reloaded and restart accepted. Health is still unproven.', command: 'systemctl --user restart 9router.service', output: 'Original user unit backed up.\nReload accepted; restart accepted.\nNew MainPID: 4763\nUnrelated process (PID 2021) untouched.' },
    checks: [
      { title: 'Check the intended service and response', status: 'Verified', note: 'Port 20129 belongs to the active 9router process.', command: 'curl -fsS http://127.0.0.1:20129/health', output: 'MainPID=4763 ActiveState=active\nHTTP/1.1 200 OK\n{"service":"9router","status":"ready"}' },
      { title: 'Repeat checks past the prior failure window', status: 'Verified', note: 'Same process and expected response at 15, 30 and 60 seconds.', command: 'Observe the expected response over 60 seconds (simulated)', output: '+15s  PID 4763  200  service=9router\n+30s  PID 4763  200  service=9router\n+60s  PID 4763  200  service=9router\nPrevious failure point: +4s' },
    ],
    outcome: '9router stayed active and served the expected response on 127.0.0.1:20129 through the 60-second observation window.', boundary: 'Clients still need the new port. The service remains Unmanaged.',
  },
} satisfies Record<string, { title: string; target: string; kind: string; ownership: string; prompt: string; diagnosis: string; recovery: string; evidence: Evidence[]; plan: { title: string; description: string; scope: string[]; recovery: string; diff: string }; apply: Evidence; checks: Evidence[]; outcome: string; boundary: string }>;

export type Incident = keyof typeof incidents;
export const runtimes = { Codex: ['GPT-5.4', 'GPT-5.4 Mini'], 'Claude Code': ['Sonnet 5.6', 'Opus 5.6'] };
export type Agent = keyof typeof runtimes;
