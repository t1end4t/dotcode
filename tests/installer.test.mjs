import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, readlink, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/skills';
const commit = 'a'.repeat(40);
async function fixture(t, options = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-installer-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data');
  const home = path.join(root, 'home');
  const calls = [];
  const run = async (program, args, { cwd }) => {
    if (program === 'gh') return { stdout: '' };
    calls.push([program, args]);
    if (args.includes('checkout')) {
      await mkdir(path.join(cwd, 'skills/review'), { recursive: true });
      await writeFile(path.join(cwd, 'skills/review/SKILL.md'), '# Review');
      await writeFile(path.join(cwd, 'unrelated.txt'), 'must not be installed');
    }
    return { stdout: args.includes('rev-parse') ? `${commit}\n` : '' };
  };
  const fetchRemote = async url => new Response(JSON.stringify(url.includes('/commits/')
    ? { sha: commit }
    : { tree: [{ path: 'skills/review/SKILL.md', type: 'blob', mode: '100644' }] }));
  const installer = createInstaller({ directory, home, run, fetchRemote, ...options });
  const install = async () => installer.execute((await installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' })).id);
  return { root, directory, home, calls, installer, install };
}

test('installing a subdirectory pins a Store version and activates it for both agents', async t => {
  const { installer, directory, home, calls } = await fixture(t);
  const plan = await installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' });
  assert.equal(calls.length, 0);
  await assert.rejects(readdir(directory), { code: 'ENOENT' });
  await installer.execute(plan.id);
  const { receipts } = await installer.snapshot();
  assert.equal(receipts.length, 1);
  const receipt = receipts[0];
  assert.equal(receipt.version, commit);
  assert.equal(receipt.recipe.backend, 'files');
  assert.equal(receipt.recipe.source.subpath, 'skills/review');
  assert.equal(receipt.status, 'enabled');
  assert.deepEqual(await readdir(receipt.storePath), ['SKILL.md']);
  assert.equal(await readFile(path.join(receipt.storePath, 'SKILL.md'), 'utf8'), '# Review');
  for (const agent of ['codex', 'claude']) {
    assert.equal(receipt.activations[agent].enabled, true);
    assert.equal(await readlink(receipt.activations[agent].path), receipt.storePath);
    assert.ok(receipt.activations[agent].path.startsWith(home + path.sep));
  }
  assert.equal(JSON.parse(await readFile(path.join(directory, 'receipts.json'), 'utf8')).receipts.length, 1);
  await assert.rejects(installer.execute(plan.id), /used|expired/);
});

test('a Pin blocks version checks and updates until the Component is unpinned', async t => {
  const { installer, install, calls } = await fixture(t);
  await install();
  const [original] = (await installer.snapshot()).receipts;
  const plan = action => installer.plan({ action, componentId: original.id });
  await installer.execute((await plan('pin')).id);
  assert.equal((await installer.snapshot()).receipts[0].pinnedVersion, original.version);
  const downloads = calls.length;
  await assert.rejects(plan('update'), { code: 'PINNED' });
  assert.equal(calls.length, downloads);
  await installer.execute((await plan('unpin')).id);
  assert.equal((await installer.snapshot()).receipts[0].pinnedVersion, undefined);
  assert.equal((await plan('update')).version, original.version);
});

test('Check updates retries a transient GitHub gateway timeout without a token', async t => {
  const next = 'b'.repeat(40);
  let updating = false;
  let attempts = 0;
  const { installer, install } = await fixture(t, { fetchRemote: async (url, options) => {
    assert.equal(options.headers.authorization, undefined);
    if (url.includes('/commits/')) {
      if (updating && ++attempts === 1) return new Response(null, { status: 504 });
      return Response.json({ sha: updating ? next : commit });
    }
    return Response.json({ tree: [{ path: 'skills/review/SKILL.md', type: 'blob', mode: '100644' }] });
  } });
  await install();
  const [original] = (await installer.snapshot()).receipts;
  updating = true;
  const plan = await installer.plan({ action: 'update', componentId: original.id });
  assert.equal(attempts, 2);
  assert.equal(plan.version, next);
  assert.equal((await installer.snapshot()).receipts[0].version, commit, 'Checking does not install the update');
});

test('a skill update lists lost files and requires a new approval when the list changes', async t => {
  let revision = commit;
  let checkoutRevision;
  const next = 'c'.repeat(40);
  const { installer, install } = await fixture(t, {
    async run(program, args, { cwd }) {
      if (program === 'gh') return { stdout: '' };
      if (args.includes('fetch')) checkoutRevision = args.at(-1);
      if (args.includes('checkout')) {
        const skill = path.join(cwd, 'skills/review');
        await mkdir(path.join(skill, 'notes'), { recursive: true });
        await writeFile(path.join(skill, 'SKILL.md'), checkoutRevision);
        if (checkoutRevision === commit) await writeFile(path.join(skill, 'notes/obsolete.md'), 'v1');
        else await writeFile(path.join(skill, 'new.txt'), 'v2');
      }
      return { stdout: args.includes('rev-parse') ? `${checkoutRevision}\n` : '' };
    },
    fetchRemote: async url => new Response(JSON.stringify(url.includes('/commits/') ? { sha: revision } : {
      tree: ['SKILL.md', ...(revision === next ? ['new.txt'] : [])].map(name => ({ path: `skills/review/${name}`, type: 'blob', mode: '100644' })),
    })),
  });
  await install();
  const [original] = (await installer.snapshot()).receipts;
  const apply = async body => installer.execute((await installer.plan({ componentId: original.id, ...body })).id);
  await apply({ action: 'disable', agent: 'claude' });
  const plan = () => installer.plan({ action: 'update', componentId: original.id });
  revision = next;
  const approval = await plan();
  assert.deepEqual(approval.removedFiles, ['notes/obsolete.md']);
  await writeFile(path.join(original.storePath, 'local.txt'), 'local notes');
  await assert.rejects(installer.execute(approval.id, 'ui', approval.removedFiles), { code: 'FILES_CHANGED' });
  assert.equal(await readlink(original.activations.codex.path), original.storePath);
  assert.equal((await installer.snapshot()).receipts[0].version, commit);
  assert.deepEqual(await readdir(path.dirname(original.storePath)), [commit]);
  const replacement = await plan();
  assert.deepEqual(replacement.removedFiles, ['local.txt', 'notes/obsolete.md']);
  await assert.rejects(installer.execute(replacement.id), { code: 'APPROVAL_REQUIRED' });
  await installer.execute(replacement.id, 'ui', replacement.removedFiles);
  const [updated] = (await installer.snapshot()).receipts;
  assert.equal(updated.version, next);
  assert.equal(updated.previous.version, commit);
  assert.equal(updated.activations.claude.enabled, false);
  assert.equal(await readFile(path.join(original.activations.codex.path, 'SKILL.md'), 'utf8'), next);
  await apply({ action: 'pin' });
  const rollback = await installer.plan({ action: 'rollback', componentId: original.id });
  assert.deepEqual(rollback.removedFiles, ['new.txt']);
  await assert.rejects(installer.execute(rollback.id), { code: 'APPROVAL_REQUIRED' });
  await installer.execute(rollback.id, 'ui', rollback.removedFiles);
  assert.equal((await installer.snapshot()).receipts[0].pinnedVersion, commit);
  const [restored] = (await installer.snapshot()).receipts;
  assert.equal(await readFile(path.join(original.activations.codex.path, 'local.txt'), 'utf8'), 'local notes');
  const target = restored.previous.storePath;
  await rename(target, `${target}-moved`);
  await mkdir(target);
  await writeFile(path.join(target, 'SKILL.md'), 'Unmanaged replacement');
  await assert.rejects(installer.plan({ action: 'rollback', componentId: original.id }), { code: 'CONFLICT' });
  await assert.rejects(apply({ action: 'uninstall' }), { code: 'CONFLICT' });
  assert.equal(await readFile(path.join(target, 'SKILL.md'), 'utf8'), 'Unmanaged replacement');
  assert.equal(await readlink(original.activations.codex.path), original.storePath);
});

test('Activation toggles preserve Store and the other agent and never download again', async t => {
  const { installer, install, calls } = await fixture(t);
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  const downloads = calls.length;
  const action = (action, agent) => installer.plan({ action, componentId: receipt.id, agent }).then(plan => installer.execute(plan.id));
  await action('disable', 'codex');
  let current = (await installer.snapshot()).receipts[0];
  assert.equal(current.activations.codex.enabled, false);
  assert.equal(current.activations.claude.enabled, true);
  assert.equal(current.status, 'enabled');
  assert.equal(await readFile(path.join(receipt.storePath, 'SKILL.md'), 'utf8'), '# Review');
  await action('disable', 'claude');
  assert.equal((await installer.snapshot()).receipts[0].status, 'disabled');
  await action('enable', 'codex');
  current = (await installer.snapshot()).receipts[0];
  assert.equal(current.status, 'enabled');
  assert.equal(current.activations.codex.enabled, true);
  assert.equal(current.activations.claude.enabled, false);
  assert.equal(calls.length, downloads);
});

test('uninstall removes all Activations, Store and Receipt but preserves the Card and old inventory', async t => {
  const { installer, install, directory } = await fixture(t);
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  await writeFile(path.join(directory, 'catalog.json'), '[{"id":"keep-card"}]');
  await writeFile(path.join(directory, 'inventory.json'), '{"installations":[]}');
  const plan = await installer.plan({ action: 'uninstall', componentId: receipt.id });
  await installer.execute(plan.id);
  assert.deepEqual((await installer.snapshot()).receipts, []);
  for (const target of [receipt.storePath, ...Object.values(receipt.activations).map(entry => entry.path), path.join(directory, 'receipts.json')]) {
    await assert.rejects(readFile(target), { code: 'ENOENT' });
  }
  assert.equal(await readFile(path.join(directory, 'catalog.json'), 'utf8'), '[{"id":"keep-card"}]');
  assert.equal(await readFile(path.join(directory, 'inventory.json'), 'utf8'), '{"installations":[]}');
  await assert.rejects(installer.execute(plan.id), /used|expired/);
});


test('foreign Activation paths reject the entire action without changing any files', async t => {
  for (const replacement of ['directory', 'file', 'symlink']) {
    for (const action of ['enable', 'disable', 'uninstall']) {
      const { installer, install, directory, root } = await fixture(t);
      await install();
      const [receipt] = (await installer.snapshot()).receipts;
      const original = await readFile(path.join(directory, 'receipts.json'), 'utf8');
      const target = receipt.activations.claude.path;
      await rm(target);
      if (replacement === 'directory') {
        await mkdir(target);
        await writeFile(path.join(target, 'keep'), 'foreign');
      } else if (replacement === 'file') await writeFile(target, 'foreign');
      else await symlink(path.join(root, 'foreign'), target);
      await assert.rejects(installer.plan({ action, componentId: receipt.id, agent: 'codex' }), { code: 'CONFLICT' });
      assert.equal(await readFile(path.join(directory, 'receipts.json'), 'utf8'), original);
      assert.equal(await readlink(receipt.activations.codex.path), receipt.storePath);
      assert.equal(await readFile(path.join(receipt.storePath, 'SKILL.md'), 'utf8'), '# Review');
      assert.equal((await installer.snapshot()).receipts[0].status, 'conflict');
      if (replacement === 'directory') assert.equal(await readFile(path.join(target, 'keep'), 'utf8'), 'foreign');
    }
  }
});

test('occupied install names and symlinked Activation parents are conflicts before any writes', async t => {
  for (const symlinkedParent of [false, true]) {
    const { installer, directory, home, root, calls } = await fixture(t);
    const skills = path.join(home, '.claude/skills');
    if (symlinkedParent) {
      await mkdir(path.dirname(skills), { recursive: true });
      await mkdir(path.join(root, 'foreign'));
      await symlink(path.join(root, 'foreign'), skills);
    } else await mkdir(path.join(skills, 'review'), { recursive: true });
    await assert.rejects(installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' }), { code: 'CONFLICT' });
    assert.equal(calls.length, 0);
    await assert.rejects(readdir(directory), { code: 'ENOENT' });
    await assert.rejects(readdir(path.join(home, '.agents')), { code: 'ENOENT' });
  }
});

test('an Unmanaged item at an Activation path blocks install with a clear message and is left alone', async t => {
  const { installer, home } = await fixture(t);
  const foreign = path.join(home, '.claude/skills/review');
  await mkdir(foreign, { recursive: true });
  await writeFile(path.join(foreign, 'SKILL.md'), '# Mine');
  await assert.rejects(installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' }), { code: 'CONFLICT', message: /Unmanaged .*review.* blocks .*yourself/ });
  assert.equal(await readFile(path.join(foreign, 'SKILL.md'), 'utf8'), '# Mine');
});

test('inventory records with a missing or absent location do not block install, an existing one does', async t => {
  let installations = [];
  const { installer, root } = await fixture(t, { loadInstallations: async () => installations });
  const record = { name: 'Old review', githubUrl, installed: true };
  installations = [record, { ...record, location: path.join(root, 'gone') }];
  await installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' });
  await mkdir(path.join(root, 'gone'));
  await assert.rejects(installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' }), { code: 'CONFLICT', message: /Unmanaged Old review blocks/ });
});

test('deleted legacy npm installs disappear from inventory and unmanaged scan without rewriting history', async t => {
  let installations = [];
  const { installer, root } = await fixture(t, { loadInstallations: async () => installations });
  const location = path.join(root, 'npm/lib/node_modules/9router');
  await mkdir(location, { recursive: true });
  const record = { name: '9router', githubUrl: 'https://github.com/decolua/9router', installed: true, version: '0.5.116', location };
  installations = [record];
  assert.deepEqual(await installer.inventory(installations), [record]);
  assert.ok((await installer.unmanaged()).items.some(item => item.path === location));
  await rm(location, { recursive: true });
  assert.deepEqual(await installer.inventory(installations), []);
  assert.equal((await installer.unmanaged()).items.some(item => item.path === location), false);
  assert.equal(record.installed, true, 'historical record is not mutated');
});

test('PATH entries that resolve to the same directory, like /bin and /usr/bin on merged /usr, are scanned once', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-path-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(path.join(root, 'usr/bin'), { recursive: true });
  await writeFile(path.join(root, 'usr/bin/tool'), '#!/bin/sh\n', { mode: 0o755 });
  await symlink('usr/bin', path.join(root, 'bin'));
  const { installer } = await fixture(t, { searchPath: [path.join(root, 'usr/bin'), path.join(root, 'bin')].join(':') });
  const { items, warnings } = await installer.unmanaged();
  assert.deepEqual(items.map(item => item.path), [path.join(root, 'usr/bin/tool')]);
  assert.equal(warnings.some(warning => warning.includes('multiple PATH entries')), false);
});

test('Unmanaged scan lists CLIs, skills, subagents, plugins and units without a Receipt, skips Nix, and writes nothing', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-unmanaged-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const nix = path.join(root, 'nix-store');
  const bin = path.join(root, 'bin');
  await mkdir(path.join(nix, 'pkg/bin'), { recursive: true });
  await mkdir(path.join(nix, 'skill'));
  await writeFile(path.join(nix, 'pkg/bin/nixtool'), '', { mode: 0o755 });
  await writeFile(path.join(nix, 'nix.service'), 'ExecStart=/bin/true --port 20128\n');
  await mkdir(bin);
  await writeFile(path.join(bin, 'foreign'), '#!/bin/sh\n', { mode: 0o755 });
  await writeFile(path.join(bin, 'notes.txt'), 'not executable');
  await symlink(path.join(nix, 'pkg/bin/nixtool'), path.join(bin, 'nixtool'));
  await symlink(path.join(nix, 'pkg/bin'), path.join(root, 'nix-bin'));
  const { installer, install, home, directory, calls } = await fixture(t, { nixRoots: [nix], searchPath: [bin, bin, path.join(root, 'nix-bin'), 'relative'].join(':') });
  await install();
  const at = (...parts) => path.join(home, ...parts);
  await mkdir(at('.codex'), { recursive: true });
  await symlink(at('.agents/skills'), at('.codex/skills'));
  await rm(at('.claude/skills/review'));
  await mkdir(at('.claude/skills/review'));
  await mkdir(at('.claude/skills/mine'), { recursive: true });
  await symlink(path.join(nix, 'skill'), at('.claude/skills/home-manager'));
  await mkdir(at('.claude/agents'), { recursive: true });
  await writeFile(at('.claude/agents/helper.md'), '# Helper');
  await writeFile(at('.claude/agents/notes.txt'), 'not a subagent');
  await mkdir(at('.codex/agents'), { recursive: true });
  await writeFile(at('.codex/agents/helper.toml'), 'name = "helper"');
  await mkdir(at('.claude/plugins/cache/tool'), { recursive: true });
  await writeFile(at('.claude/plugins/installed_plugins.json'), JSON.stringify({ version: 2, plugins: {
    'tool@market': [{ installPath: at('.claude/plugins/cache/tool') }], 'nix@market': [{ installPath: path.join(nix, 'pkg') }],
  } }));
  await writeFile(at('.codex/config.toml'), 'model = "x"\n[plugins]\n"lint@market" = { enabled = true }\n"not-installed-inline@market" = { enabled = true }\n[plugins."disabled@market"]\nenabled = false\n[plugins."missing@market"]\nenabled = true\n[plugins."nix@market"]\nenabled = true\n');
  const codexCache = at('.codex/plugins/cache/market');
  for (const [name, version] of [['lint', '1.2.3'], ['disabled', 'local'], ['cache-only', 'local']]) {
    const manifest = path.join(codexCache, name, version, '.codex-plugin');
    await mkdir(manifest, { recursive: true });
    await writeFile(path.join(manifest, 'plugin.json'), JSON.stringify({ name }));
  }
  await mkdir(path.join(codexCache, 'missing', 'not a version'), { recursive: true });
  await symlink(path.join(nix, 'pkg'), path.join(codexCache, 'nix'));
  await mkdir(at('.config/systemd/user/default.target.wants'), { recursive: true });
  await writeFile(at('.config/systemd/user/dotcode-9router.service'), 'ExecStart=/usr/bin/env 9router --host 127.0.0.1 --port 20128\n');
  await writeFile(at('.config/systemd/user/other-9router.service'), 'Environment=PORT=20128\nExecStart=/bin/router\n');
  await symlink(path.join(nix, 'nix.service'), at('.config/systemd/user/nix.service'));
  const listener = createServer();
  t.after(() => listener.close());
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await writeFile(at('.config/systemd/user/listener.service'), `# --port 42\nExecStart=/bin/router --port ${port}\n`);
  const tree = async folder => Promise.all((await readdir(folder, { recursive: true })).sort().map(async entry => [entry, await readFile(path.join(folder, entry), 'utf8').catch(error => error.code)]));
  const before = await Promise.all([tree(root), tree(path.dirname(directory))]);
  const commandCount = calls.length;

  const { items, warnings } = await installer.unmanaged();
  assert.deepEqual(items.map(item => [item.kind, item.name, item.agent ?? null]), [
    ['cli', 'foreign', null],
    ['skill', 'mine', 'claude'], ['skill', 'review', 'claude'],
    ['subagent', 'helper', 'claude'], ['subagent', 'helper', 'codex'],
    ['plugin', 'cache-only@market', 'codex'], ['plugin', 'disabled@market', 'codex'], ['plugin', 'lint@market', 'codex'], ['plugin', 'tool@market', 'claude'],
    ['service', 'dotcode-9router.service', null], ['service', 'listener.service', null], ['service', 'other-9router.service', null],
  ]);
  assert.equal(items[0].path, path.join(bin, 'foreign'));
  assert.equal(items.find(item => item.name === 'lint@market').path, path.join(codexCache, 'lint'));
  assert.deepEqual(items.filter(item => item.kind === 'service').map(item => item.ports), [[20128], [port], [20128]]);
  assert.ok(warnings.some(warning => /skill review .*same name as a DotCode Component/.test(warning)));
  assert.ok(warnings.some(warning => /Port 20128 .*dotcode-9router\.service.*other-9router\.service/.test(warning)));
  if (process.platform === 'linux') assert.ok(warnings.some(warning => warning.includes(`Port ${port}`) && warning.includes('already listening')));
  assert.equal(calls.length, commandCount);
  assert.deepEqual(await Promise.all([tree(root), tree(path.dirname(directory))]), before);
});

test('only the matching installation is hidden when a repo has a Receipt', async t => {
  const { installer, install, root } = await fixture(t, { searchPath: '' });
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  const records = [
    { name: 'Old desktop app', githubUrl, installed: true, kind: 'desktop-app', location: path.join(root, 'old-app') },
    { name: receipt.name, githubUrl, installed: true, kind: 'skill', location: path.join(root, 'old-skill') },
    { name: receipt.name, githubUrl: 'https://github.com/EXAMPLE/SKILLS.GIT/', installed: true, location: receipt.activations.claude.path },
    { name: 'Store record', githubUrl, installed: true, location: receipt.storePath },
  ];
  await mkdir(records[0].location);
  await mkdir(records[1].location);
  const legacyApps = async () => (await installer.unmanaged(records)).items.filter(item => item.kind === 'app').map(item => item.name);
  assert.deepEqual(await legacyApps(), ['Old desktop app', receipt.name]);
  await rm(receipt.activations.claude.path);
  await mkdir(receipt.activations.claude.path);
  assert.deepEqual(await legacyApps(), ['Old desktop app', receipt.name, receipt.name]);
});

test('execution rechecks ownership after planning, rejects once, and preserves the other Activation', async t => {
  const { installer, install, directory } = await fixture(t);
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  const before = await readFile(path.join(directory, 'receipts.json'), 'utf8');
  const plan = await installer.plan({ action: 'uninstall', componentId: receipt.id });
  await rm(receipt.activations.claude.path);
  await mkdir(receipt.activations.claude.path);
  await assert.rejects(installer.execute(plan.id), { code: 'CONFLICT' });
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  assert.equal(await readFile(path.join(directory, 'receipts.json'), 'utf8'), before);
  assert.equal(await readlink(receipt.activations.codex.path), receipt.storePath);
});

test('MCP skill Plans require a matching approval and report their final status', async t => {
  let clock = 0;
  const { installer, directory, home, calls } = await fixture(t, { now: () => clock });
  const propose = () => installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' }, undefined, 'mcp');
  const untouched = async () => {
    assert.deepEqual(await installer.snapshot(), { receipts: [] });
    assert.equal(calls.length, 0);
    await assert.rejects(readdir(path.join(directory, 'store')), { code: 'ENOENT' });
    await assert.rejects(readdir(home), { code: 'ENOENT' });
  };
  const rejected = await propose();
  assert.equal(rejected.source, 'mcp');
  assert.equal(rejected.status, 'pending');
  assert.equal(rejected.link, `/#plan-${rejected.id}`);
  assert.match(rejected.description, /review.*skills\/review.*Codex.*Claude/);
  assert.deepEqual(installer.listPlans(), [rejected]);
  await assert.rejects(installer.execute(rejected.id), { code: 'INVALID_PLAN' });
  assert.equal(installer.reject(rejected.id).status, 'rejected');
  await assert.rejects(installer.execute(rejected.id, 'mcp'), { code: 'INVALID_PLAN' });
  assert.equal(installer.planStatus(rejected.id).status, 'rejected');
  await untouched();

  const expiring = await propose();
  clock += 16 * 60 * 1000;
  assert.equal(installer.planStatus(expiring.id).status, 'pending', 'MCP Plans outlive UI Plans');
  clock = expiring.expiresAt;
  assert.deepEqual(installer.listPlans(), []);
  await assert.rejects(installer.execute(expiring.id, 'mcp'), { code: 'INVALID_PLAN' });
  assert.equal(installer.planStatus(expiring.id).status, 'expired');
  await untouched();

  const stale = await propose();
  await mkdir(directory);
  await writeFile(path.join(directory, 'receipts.json'), '{"receipts":[]}');
  await assert.rejects(installer.execute(stale.id, 'mcp'), { code: 'CONFLICT' });
  assert.equal(installer.planStatus(stale.id).status, 'failed');
  await untouched();

  const changed = await propose();
  const target = path.join(home, '.agents/skills/review');
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, 'keep'), 'user file');
  await assert.rejects(installer.execute(changed.id, 'mcp'), { code: 'CONFLICT' });
  assert.equal(installer.planStatus(changed.id).status, 'failed');
  assert.equal(await readFile(path.join(target, 'keep'), 'utf8'), 'user file');
  await rm(home, { recursive: true });
  await untouched();

  const valid = await propose();
  const results = await Promise.allSettled([installer.execute(valid.id, 'mcp'), installer.execute(valid.id, 'mcp')]);
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected']);
  assert.equal(calls.filter(([, args]) => args.includes('checkout')).length, 1);
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.version, commit);
  assert.equal(await readFile(path.join(receipt.storePath, 'SKILL.md'), 'utf8'), '# Review');
  for (const { path: target } of Object.values(receipt.activations)) assert.equal(await readlink(target), receipt.storePath);
  assert.equal(installer.planStatus(valid.id).status, 'done');
  await assert.rejects(installer.execute(valid.id, 'mcp'), { code: 'INVALID_PLAN' });
  assert.deepEqual(installer.listPlans(), []);
});

test('plans expire and stale Receipts cannot authorize mutations', async t => {
  let clock = 0;
  const { installer, install, directory } = await fixture(t, { now: () => clock });
  const plan = await installer.plan({ action: 'install', githubUrl, subpath: 'skills/review' });
  clock = 16 * 60 * 1000;
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  const stale = await installer.plan({ action: 'uninstall', componentId: receipt.id });
  await writeFile(path.join(directory, 'receipts.json'), await readFile(path.join(directory, 'receipts.json'), 'utf8') + ' ');
  await assert.rejects(installer.execute(stale.id), { code: 'CONFLICT' });
  assert.equal(await readlink(receipt.activations.codex.path), receipt.storePath);
});

test('invalid sources, incomplete trees and failed checkout leave nothing installed', async t => {
  const { installer } = await fixture(t);
  for (const value of [{ githubUrl: 'file:///tmp/repo' }, { githubUrl, subpath: '../escape' }, { githubUrl, subpath: '/absolute' }, { githubUrl, subpath: 'x/../../escape' }]) {
    await assert.rejects(installer.plan({ action: 'install', ...value }), { code: 'INVALID_INPUT' });
  }
  const broken = await fixture(t, { run: async () => { throw new Error('git failed'); } });
  await assert.rejects(broken.install(), /git failed/);
  assert.deepEqual((await broken.installer.snapshot()).receipts, []);
  await assert.rejects(readdir(path.join(broken.home, '.agents')), { code: 'ENOENT' });
  const incomplete = await fixture(t, { fetchRemote: async url => new Response(JSON.stringify(url.includes('/commits/') ? { sha: commit } : { tree: [], truncated: true })) });
  await assert.rejects(incomplete.installer.plan({ action: 'install', githubUrl }), /incomplete/);
});


test('real Git sparse checkout materializes only the pinned skill directory', async t => {
  const origin = await mkdtemp(path.join(tmpdir(), 'dotcode-skill-origin-'));
  t.after(() => rm(origin, { recursive: true, force: true }));
  const command = promisify(execFile);
  const git = args => command('git', args, { cwd: origin });
  await git(['init']);
  await mkdir(path.join(origin, 'skills/review'), { recursive: true });
  await writeFile(path.join(origin, 'skills/review/SKILL.md'), '# Real skill');
  await writeFile(path.join(origin, 'unrelated.txt'), 'exclude this');
  await git(['add', '.']);
  await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Skill fixture']);
  const sha = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const { installer, install } = await fixture(t, {
    fetchRemote: async url => new Response(JSON.stringify(url.includes('/commits/') ? { sha } : { tree: [{ path: 'skills/review/SKILL.md', type: 'blob', mode: '100644' }] })),
    run: (program, args, options) => program === 'gh' ? Promise.resolve({ stdout: '' }) : command(program, args.includes('remote') ? [...args.slice(0, -1), origin] : args, options),
  });
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.version, sha);
  assert.deepEqual(await readdir(receipt.storePath), ['SKILL.md']);
  assert.equal(await readFile(path.join(receipt.storePath, 'SKILL.md'), 'utf8'), '# Real skill');
});

test('changing the returned plan cannot change the server-side action', async t => {
  const { installer, install } = await fixture(t);
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  const plan = await installer.plan({ action: 'disable', componentId: receipt.id, agent: 'codex' });
  plan.action = 'uninstall';
  await installer.execute(plan.id);
  const [current] = (await installer.snapshot()).receipts;
  assert.equal(current.activations.codex.enabled, false);
  assert.equal(current.activations.claude.enabled, true);
  assert.equal(await readFile(path.join(current.storePath, 'SKILL.md'), 'utf8'), '# Review');
});

test('Detector uses an explicitly supplied GitHub token without including it in the Plan', async t => {
  const authorization = [];
  const { installer } = await fixture(t, {
    getGithubToken: async () => 'private-test-token',
    fetchRemote: async (url, options) => {
      authorization.push(options.headers.authorization);
      return new Response(JSON.stringify(url.includes('/commits/') ? { sha: commit } : { tree: [{ path: 'SKILL.md', type: 'blob', mode: '100644' }] }));
    },
  });
  const plan = await installer.plan({ action: 'install', githubUrl });
  assert.deepEqual(authorization, ['Bearer private-test-token', 'Bearer private-test-token']);
  assert.ok(!JSON.stringify(plan).includes('private-test-token'));
  assert.ok(!JSON.stringify(await installer.snapshot()).includes('private-test-token'));
});
