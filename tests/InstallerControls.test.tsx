import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { InstallerControls, ModelList, Services, UpdateApproval, installationState, mergeInstallerReceipts, executeInstallerAction, modelRuntimeConfig, type CliReceipt, type ServiceReceipt, type SkillReceipt } from '../frontend/src/installer';

test('model runtime summary reads explicit context and offload settings without estimating them', () => {
  assert.deepEqual(modelRuntimeConfig(['-c', '2048', '--ctx-size=0', '--n-gpu-layers', '-1']), { context: 'From model', offload: 'All layers' });
  assert.deepEqual(modelRuntimeConfig(['--ctx-size', '--gpu-layers=auto']), { context: 'Runtime default', offload: 'Auto' });
  assert.deepEqual(modelRuntimeConfig(), { context: 'Runtime default', offload: 'Runtime default' });
});
import { INITIAL_ITEMS } from '../frontend/src/data/items';

test('adopted services link from the Library and expose only runtime and registration controls', () => {
  const item = { ...INITIAL_ITEMS[0], installed: false };
  const receipt: ServiceReceipt = { id: 'existing-unit', kind: 'service', name: 'example.service', version: '1', status: 'enabled',
    recipe: { backend: 'systemd-existing', source: { githubUrl: item.githubUrl, subpath: '', ref: 'HEAD' } },
    activations: { unit: { path: '/home/.config/systemd/user/example.service', enabled: true } }, service: { state: 'active' } };
  const [card] = mergeInstallerReceipts([item], [receipt]);
  assert.equal(installationState(card), 'enabled');
  assert.match(renderToStaticMarkup(<InstallerControls item={card} onChanged={async () => {}} />), /Manage in Services/);
  const html = renderToStaticMarkup(<Services receipts={[receipt]} loaded onChanged={async () => {}} onAttach={() => {}} />);
  assert.match(html, /Existing user unit/);
  assert.match(html, /aria-label="Stop example.service"/);
  assert.match(html, />Unregister</);
  assert.doesNotMatch(html, /aria-label="(?:Enable|Remove|Start).*example\.service/);
});

test('a running service with configuration drift offers stop tracking instead of removal', () => {
  const receipt: ServiceReceipt = { id: 'managed-unit', kind: 'service', name: 'dotcode-example.service', version: '1', status: 'conflict',
    recipe: { backend: 'systemd', cliId: 'example', args: [], source: { githubUrl: INITIAL_ITEMS[0].githubUrl, subpath: '', ref: 'HEAD' } },
    activations: { unit: { path: '/home/.config/systemd/user/dotcode-example.service', enabled: false } },
    service: { state: 'active', management: 'conflict', error: 'Unit changed outside DotCode.' } };
  const html = renderToStaticMarkup(<Services receipts={[receipt]} loaded onChanged={async () => {}} onAttach={() => {}} />);
  assert.match(html, />Running<\/span>/);
  assert.match(html, /1 running · 1 configured/);
  assert.match(html, />Stop tracking<\/button>/);
  assert.match(html, /Unit changed outside DotCode/);
  assert.match(html, /aria-label="Stop dotcode-example.service" disabled=""/);
  assert.doesNotMatch(html, /aria-label="Remove dotcode-example.service"/);
  assert.doesNotMatch(html, /Repair configuration/);
  const repairable: ServiceReceipt = { ...receipt, service: { state: 'inactive', management: 'ready', repair: '9router-non-tty' } };
  const repairHtml = renderToStaticMarkup(<Services receipts={[repairable]} loaded onChanged={async () => {}} onAttach={() => {}} />);
  assert.match(repairHtml, /DotCode configured 9router without <code>--tray<\/code>/);
  assert.doesNotMatch(repairHtml, /Repair configuration/);
  assert.doesNotMatch(repairHtml, /Stop tracking/);
});

test('AppImage Receipts show an unverified badge and a menu launcher switch', () => {
  const original = { ...INITIAL_ITEMS[0], installed: false };
  const saved = {
    id: 'viewer', name: 'viewer', kind: 'desktop-app' as const, version: 'v1.2.3', storePath: '/data/store/appimages/viewer', status: 'enabled' as const,
    recipe: { backend: 'appimage' as const, version: 'v1.2.3', source: { githubUrl: original.githubUrl, subpath: '', ref: 'HEAD', asset: 'Viewer.AppImage', size: 3 } },
    digest: `sha256:${'a'.repeat(64)}`, unverified: true,
    activations: { launcher: { path: '/home/.local/share/applications/dotcode-viewer.desktop', enabled: true } },
  };
  const render = (unverified: boolean, pinnedVersion?: string) => renderToStaticMarkup(<InstallerControls
    item={mergeInstallerReceipts([original], [{ ...saved, unverified, pinnedVersion, previous: { version: 'v1.0.0' } }])[0]} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(render(true), /AppImage viewer · v1\.2\.3 · enabled/);
  assert.match(render(true), />Unverified</);
  assert.match(render(true), /role="switch" aria-label="Enable viewer in the application menu" aria-checked="true"/);
  assert.match(render(true), /aria-label="Pin viewer"/);
  const pinned = render(false, saved.version);
  assert.doesNotMatch(pinned, /Unverified/);
  assert.match(pinned, /disabled=""[^>]*aria-label="Check for updates for viewer"/);
  assert.match(pinned, /aria-label="Roll back viewer to v1\.0\.0"/);
  assert.match(pinned, /aria-label="Unpin viewer"/);
  assert.match(pinned, /aria-label="Repair integration for viewer"/);
  const [withCli] = mergeInstallerReceipts([original], [{ ...saved, needsPath: true,
    activations: { ...saved.activations, companion: { path: '/home/.dotcode/bin/viewer-cli', enabled: true } } }]);
  const integrated = renderToStaticMarkup(<InstallerControls item={withCli} onChanged={async () => {}} />);
  assert.match(integrated, /role="switch" aria-label="Enable viewer-cli on PATH" aria-checked="true"/);
  assert.match(integrated, /Add \/home\/\.dotcode\/bin to PATH to run viewer-cli\./);
});

test('an MCP Receipt shows the chosen agent switch and no PATH controls', () => {
  const item = { ...INITIAL_ITEMS[0], installed: false };
  const saved = {
    id: 'tool', name: 'tool', kind: 'mcp' as const, agent: 'claude' as const, version: '1.2.3', storePath: '/data/store/mcp/tool', status: 'disabled' as const,
    recipe: { backend: 'mcp' as const, source: { githubUrl: item.githubUrl, subpath: '', ref: 'HEAD' } },
    activations: { mcp: { path: '/home/.claude.json', enabled: false } },
  };
  const [installed] = mergeInstallerReceipts([item], [saved]);
  assert.equal(installationState(installed), 'disabled');
  const html = renderToStaticMarkup(<InstallerControls item={installed} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(html, /MCP tool · 1\.2\.3 · disabled/);
  assert.match(html, /role="switch" aria-label="Enable tool for Claude Code" aria-checked="false"/);
  assert.match(html, />Uninstall<\/button>/);
  assert.doesNotMatch(html, /Codex|PATH|Check for updates/);
});

test('a subagent Card exposes only its native switch and offers remaining subagents', () => {
  const item = { ...INITIAL_ITEMS[0], installed: false };
  const version = 'a'.repeat(40);
  const detection = { source: 'github-detector' as const, checkedAt: new Date().toISOString(), commit: version, badges: ['Subagent'], skillPaths: [], subagents: [
    { subpath: 'agents/review.md', agent: 'claude' as const, name: 'review' },
    { subpath: 'agents/review.toml', agent: 'codex' as const, name: 'review' },
  ] };
  const saved = { id: 'review', name: 'review', kind: 'subagent' as const, agent: 'claude' as const, version, storePath: '/data/review.md', status: 'enabled' as const,
    recipe: { backend: 'files' as const, source: { githubUrl: item.githubUrl, subpath: 'agents/review.md', ref: 'HEAD' } },
    activations: { subagent: { path: '/home/.claude/agents/review.md', enabled: true } } };
  const [installed] = mergeInstallerReceipts([{ ...item, detection }], [saved]);
  const html = renderToStaticMarkup(<InstallerControls item={installed} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(html, /role="switch" aria-label="Enable review for Claude Code" aria-checked="true"/);
  assert.match(html, /role="group" aria-label="Add components">.*aria-label="Install subagent"/);
  assert.doesNotMatch(html, /Codex|Check for updates/);
});

const receipt: SkillReceipt = {
  id: 'review', name: 'review', kind: 'skill', version: 'a'.repeat(40), storePath: '/data/store/skills/review', status: 'enabled',
  recipe: { backend: 'files', source: { githubUrl: INITIAL_ITEMS[0].githubUrl, subpath: 'skills/review', ref: 'HEAD' } },
  activations: { codex: { path: '/home/.agents/skills/review', enabled: true }, claude: { path: '/home/.claude/skills/review', enabled: false } },
};

test('Cards expose all three installation states and independent accessible agent switches', () => {
  const item = { ...INITIAL_ITEMS[0], installed: false };
  assert.equal(installationState(item), 'available');
  const available = renderToStaticMarkup(<InstallerControls item={item} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(available, />Install<\/button>/);
  assert.doesNotMatch(available, /Skill directory|<input/);
  for (const status of ['enabled', 'disabled'] as const) {
    const saved = { ...receipt, status, activations: { ...receipt.activations, codex: { ...receipt.activations.codex, enabled: status === 'enabled' } } };
    const [installed] = mergeInstallerReceipts([item], [saved]);
    assert.equal(installationState(installed), status);
    const html = renderToStaticMarkup(<InstallerControls item={installed} onChanged={async () => {}} onInstall={() => {}} />);
    assert.match(html, /role="switch" aria-label="Enable review for Codex"/);
    assert.match(html, /role="switch" aria-label="Enable review for Claude" aria-checked="false"/);
    assert.match(html, new RegExp(`aria-label="Enable review for Codex" aria-checked="${status === 'enabled'}"`));
    assert.match(html, />Uninstall<\/button>/);
    assert.doesNotMatch(html, /aria-label="Install CLI"/);
    assert.doesNotMatch(html, /Skill directory/);
  }
  assert.equal(mergeInstallerReceipts([item], [])[0].installed, false);
});

test('the Card offers version controls and a Pin disables version changes', () => {
  const render = (saved: SkillReceipt) => renderToStaticMarkup(<InstallerControls
    item={mergeInstallerReceipts([INITIAL_ITEMS[0]], [saved])[0]} onChanged={async () => {}} onInstall={() => {}} />);
  const previous = { version: 'b'.repeat(40) };
  const html = render({ ...receipt, previous });
  assert.match(html, /aria-label="Check for updates for review"[^>]*>.*Check updates<\/button>/);
  assert.match(html, /aria-label="Roll back review to bbbbbbbbbbbb"[^>]*>.*Rollback<\/button>/);
  assert.match(html, /aria-label="Pin review"[^>]*>.*Pin<\/button>/);
  const pinned = render({ ...receipt, previous, pinnedVersion: receipt.version });
  assert.match(pinned, /disabled=""[^>]*aria-label="Check for updates for review"/);
  assert.doesNotMatch(pinned, /disabled=""[^>]*aria-label="Roll back review/);
  assert.match(pinned, /aria-label="Unpin review"[^>]*>.*Unpin<\/button>/);
});

test('a Nix CLI Receipt shows its source, version, status and PATH switch, even alongside a skill', () => {
  const cli: CliReceipt = {
    id: 'hello-cli', name: 'hello', kind: 'cli', version: 'b'.repeat(40), storePath: '/data/store/nix/hello', status: 'enabled', needsPath: true,
    recipe: { backend: 'nix', binary: 'hello', source: { githubUrl: INITIAL_ITEMS[0].githubUrl, subpath: '', ref: 'HEAD', type: 'nixpkgs', attribute: 'hello' } },
    activations: { cli: { path: '/home/.dotcode/bin/hello', enabled: true } },
  };
  const [item] = mergeInstallerReceipts([{ ...INITIAL_ITEMS[0], installed: false }], [cli]);
  assert.equal(installationState(item), 'enabled');
  assert.equal(item.currentVersion, 'bbbbbbbbbbbb');
  const html = renderToStaticMarkup(<InstallerControls item={item} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(html, /CLI hello/);
  assert.match(html, /nixpkgs#hello/);
  assert.match(html, /\/home\/.dotcode\/bin\/hello/);
  assert.match(html, /Add \/home\/.dotcode\/bin to PATH/);
  assert.match(html, /role="switch" aria-label="Enable hello on PATH" aria-checked="true"/);
  assert.match(html, />Uninstall<\/button>/);
  assert.doesNotMatch(html, /Codex|Claude/);
  const conflict = renderToStaticMarkup(<InstallerControls item={mergeInstallerReceipts([item], [{ ...cli, status: 'conflict', error: 'Path is not owned by this Component.' }])[0]} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(conflict, /role="alert"[^>]*>Path is not owned/);

  const [mixed] = mergeInstallerReceipts([{ ...item, githubUrl: `${item.githubUrl}.GIT/` }], [receipt, {
    ...cli, status: 'disabled', activations: { cli: { ...cli.activations.cli, enabled: false } },
  }]);
  assert.equal(mixed.installedComponents?.length, 2);
  assert.equal(mixed.currentVersion, 'bbbbbbbbbbbb');
  assert.equal(installationState(mixed), 'disabled');
  const mixedHtml = renderToStaticMarkup(<InstallerControls item={mixed} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(mixedHtml, /nixpkgs#hello · bbbbbbbbbbbb · disabled/);
  assert.match(mixedHtml, /aria-label="Enable review for Codex" aria-checked="true"/);
  assert.doesNotMatch(mixedHtml, />Install<\/button>|aria-label="Install (?:CLI|skill)"/);

  const detection = { checkedAt: new Date().toISOString(), commit: 'a'.repeat(40), badges: ['Skill', 'Nix flake'], skillPaths: ['skills/review'] };
  const render = (card: typeof item) => renderToStaticMarkup(<InstallerControls item={card} onChanged={async () => {}} onInstall={() => {}} />);
  assert.match(render({ ...item, detection }), /aria-label="Install skill"/, 'A CLI installed first does not hide the skill');
  const skillFirst = { ...item, installedComponents: [receipt], detection };
  const skillOnlyBadge = { ...detection, source: 'github-detector' as const, badges: ['Skill'] };
  assert.doesNotMatch(render({ ...skillFirst, detection: skillOnlyBadge }), /aria-label="Install CLI"/);
  assert.match(render({ ...skillFirst, detection: { ...skillOnlyBadge, nixpkgsCli: true } }), /aria-label="Install CLI"/);
  assert.doesNotMatch(render({ ...skillFirst, detection: { ...skillOnlyBadge, source: undefined, nixpkgsCli: true } }), /aria-label="Install CLI"/);
  const appImageOnly = { ...skillOnlyBadge, badges: ['Skill', 'AppImage'] };
  assert.match(render({ ...skillFirst, detection: appImageOnly }), /aria-label="Install desktop app"/);
  assert.doesNotMatch(render({ ...skillFirst, detection: appImageOnly }), /aria-label="Install CLI"/);
  for (const badge of ['CLI', 'Nix flake', 'npm CLI']) {
    const legacy = { ...detection, badges: ['Skill', badge] };
    assert.doesNotMatch(render({ ...skillFirst, detection: legacy }), /aria-label="Install CLI"/);
    const verified = { ...legacy, source: 'github-detector' as const };
    assert.match(render({ ...skillFirst, detection: verified }), /aria-label="Install CLI"/);
    assert.doesNotMatch(render({ ...skillFirst, detection: { ...verified, error: 'Detection unavailable' } }), /aria-label="Install CLI"/);
  }
  assert.doesNotMatch(render({ ...mixed, detection: { ...skillOnlyBadge, nixpkgsCli: true } }), />Install<\/button>|aria-label="Install (?:CLI|skill)"/, 'Installed Components do not need another Install button');
  assert.match(render({ ...mixed, detection: { ...detection, skillPaths: ['skills/review', ''] } }), /aria-label="Install skill"/, 'A root skill can still be missing');
});

test('a mise Receipt shows the exact CLI version and PATH controls', () => {
  const original = { ...INITIAL_ITEMS[0], installed: false };
  const version = '12.34.56-beta.1';
  const saved: CliReceipt = {
    id: 'tool', name: 'tool', kind: 'cli', version, storePath: '/data/store/mise/tool', status: 'enabled',
    recipe: { backend: 'mise', version, binary: 'tool', requirements: ['nodejs'],
      source: { githubUrl: original.githubUrl, subpath: '', ref: 'HEAD', type: 'npm', package: 'tool' } },
    activations: { cli: { path: '/home/.dotcode/bin/tool', enabled: true } }, needsPath: true, previous: { version: '12.34.55' },
  };
  const [item] = mergeInstallerReceipts([original], [saved]);
  assert.equal(item.currentVersion, version);
  assert.equal(installationState(item), 'enabled');
  const html = renderToStaticMarkup(<InstallerControls item={item} onChanged={async () => {}} onInstall={() => {}} />);
  assert.ok(html.includes('mise (npm:tool) · ' + version));
  assert.match(html, /role="switch" aria-label="Enable tool on PATH" aria-checked="true"/);
  assert.match(html, /aria-label="Check for updates for tool"/);
  assert.match(html, /aria-label="Roll back tool to 12\.34\.55"/);
  assert.match(html, /aria-label="Pin tool"/);
  assert.doesNotMatch(html, /Codex|Claude|>Install<\/button>/);
});

test('an installed app without a Receipt is Unmanaged and display-only', () => {
  const legacy = { ...INITIAL_ITEMS[0], installed: true, installedComponents: [] };
  assert.equal(installationState(legacy), 'unmanaged');
  const html = renderToStaticMarkup(<InstallerControls item={legacy} onChanged={async () => {}} onInstall={() => {}} />);
  assert.doesNotMatch(html, /<button/);
  assert.match(html, /Unmanaged · display only/);
});

test('checking for a skill update shows every removed file without executing the Plan', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls: unknown[] = [];
  const plan = { id: 'update-plan', componentName: 'review', currentVersion: 'a'.repeat(40), version: 'b'.repeat(40), removedFiles: ['local.txt', 'notes/obsolete.md'] };
  globalThis.fetch = async (url, options) => {
    calls.push([url, JSON.parse(options?.body as string)]);
    return new Response(JSON.stringify(String(url).endsWith('/plan') ? plan : { ok: true }));
  };
  const result = await executeInstallerAction({ action: 'update', componentId: 'review' });
  assert.deepEqual(calls, [['/api/installer/plan', { action: 'update', componentId: 'review' }]]);
  assert.deepEqual(result.approval, plan);
  const html = renderToStaticMarkup(<UpdateApproval plan={plan} disabled={false} onApprove={() => {}} onCancel={() => {}} />);
  assert.match(html, /local\.txt/);
  assert.match(html, /notes\/obsolete\.md/);
  assert.match(html, />Approve update<\/button>/);
  assert.match(html, />Cancel<\/button>/);

  const rollback = { ...plan, action: 'rollback' as const };
  globalThis.fetch = async url => {
    assert.ok(String(url).endsWith('/plan'), 'Rollback must not execute before file-removal approval.');
    return Response.json(rollback);
  };
  assert.deepEqual((await executeInstallerAction({ action: 'rollback', componentId: 'review' })).approval, rollback);
  assert.match(renderToStaticMarkup(<UpdateApproval plan={rollback} disabled={false} onApprove={() => {}} onCancel={() => {}} />), />Approve rollback<\/button>/);
});

test('explicit installer actions execute only the returned plan ID and surface typed conflicts', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls: unknown[] = [];
  globalThis.fetch = async (url, options) => {
    calls.push([url, JSON.parse(options?.body as string)]);
    return new Response(JSON.stringify(String(url).endsWith('/plan') ? { id: 'server-plan' } : { ok: true }));
  };
  await executeInstallerAction({ action: 'disable', componentId: 'review', agent: 'codex' });
  assert.deepEqual(calls, [
    ['/api/installer/plan', { action: 'disable', componentId: 'review', agent: 'codex' }],
    ['/api/installer/execute', { planId: 'server-plan' }],
  ]);
  const uninstall = { id: 'remove-service', action: 'uninstall', dataPaths: ['/fixture/service.env'] };
  globalThis.fetch = async url => {
    assert.equal(url, '/api/installer/plan', 'Uninstall must not execute before review of optional data removal.');
    return Response.json(uninstall);
  };
  assert.deepEqual((await executeInstallerAction({ action: 'uninstall', componentId: 'service' })).approval, uninstall);
  globalThis.fetch = async () => new Response(JSON.stringify({ code: 'CONFLICT', error: 'Foreign directory.' }), { status: 409 });
  await assert.rejects(executeInstallerAction({ action: 'uninstall', componentId: 'review' }), { code: 'CONFLICT', message: 'Foreign directory.' });
});

test('model actions require review and models render without services', async t => {
  const previous = globalThis.fetch;
  t.after(() => { globalThis.fetch = previous; });
  const calls: unknown[] = [];
  globalThis.fetch = async (url, options) => {
    calls.push([url, JSON.parse(options?.body as string)]);
    return Response.json({ id: 'model-plan', description: 'Review model change' });
  };
  for (const body of [{ action: 'attach-model', componentId: 'service', modelPath: '/models/a.gguf' }, { action: 'delete-model', modelPath: '/models/a.gguf' }]) {
    const result = await executeInstallerAction(body);
    assert.equal(result.approval?.id, 'model-plan');
    assert.equal(result.approval?.action, body.action);
  }
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => (call as string[])[0] === '/api/installer/plan'));
  const html = renderToStaticMarkup(<ModelList models={[{ path: '/models/a.gguf', name: 'a.gguf', size: 42, quant: 'Q4', mmproj: { path: '/models/mmproj-a.gguf', name: 'mmproj-a.gguf', size: 7 } }]} services={[]} locked={false} onAction={() => {}} />);
  assert.match(html, /a.gguf/);
  assert.match(html, /Q4/);
  assert.match(html, /mmproj/);
  assert.match(html, /Delete a.gguf/);
});
