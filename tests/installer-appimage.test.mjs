import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/viewer';
const version = 'v1.2.3';
const asset = `Viewer-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}.AppImage`;
const downloadUrl = `${githubUrl}/releases/download/${version}/${asset}`;
const otherRepo = 'https://github.com/another/viewer';
const otherDownload = `${otherRepo}/releases/download/${version}/${asset}`;
const cdn = 'https://release-assets.githubusercontent.com/example';
const digest = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'; // SHA-256 of abc

async function fixture(t, sourceDigest = digest, payload = 'abc') {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-appimage-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data space%');
  const home = path.join(root, 'home');
  const nixStore = path.join(root, 'nix');
  const runtime = path.join(nixStore, 'appimage-run');
  const config = path.join(home, 'nix-dev/nixos-conf/configuration.nix');
  await mkdir(path.dirname(config), { recursive: true });
  await writeFile(config, '# do not modify\n');
  await mkdir(path.join(runtime, 'bin'), { recursive: true });
  await writeFile(path.join(runtime, 'bin/appimage-run'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  const downloads = [];
  const builds = [];
  let release = { tag: version, assetName: asset, sourceDigest };
  let releaseOnly = false;
  const options = { directory, home, searchPath: '', env: { GITHUB_TOKEN: 'fixture-secret' }, nixRoots: [nixStore],
    run: async (file, args) => {
      assert.equal(file, 'nix');
      if (args[0] === 'search') return { stdout: '{}' };
      assert.deepEqual([args[0], args[1].split('#')[1], args[2]], ['build', 'appimage-run', '--out-link']);
      builds.push(args);
      await symlink(runtime, args[3]);
      return { stdout: '' };
    },
    fetchRemote: async (url, options) => {
      if ([`${githubUrl}/releases/download/${release.tag}/${release.assetName}`, otherDownload, cdn].includes(url)) {
        downloads.push(url);
        assert.equal(options.headers?.authorization, undefined);
        return url === cdn ? new Response(payload) : Response.redirect(cdn);
      }
      const { origin, pathname } = new URL(url);
      assert.equal(origin, 'https://api.github.com');
      if (releaseOnly) assert.equal(pathname, '/repos/example/viewer/releases/latest');
      if (pathname.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
      if (pathname.includes('/git/trees/')) return Response.json({ tree: [] });
      if (pathname.includes('/releases/')) return Response.json({ tag_name: release.tag, assets: [
        { id: 1, name: `Viewer-${process.arch === 'arm64' ? 'x86_64' : 'aarch64'}.AppImage`, digest, size: 3 },
        { id: 2, name: release.assetName, digest: release.sourceDigest, size: Buffer.byteLength(payload) },
      ] });
      return Response.json({ full_name: 'example/viewer', topics: [] });
    },
  };
  const publish = (tag, sourceDigest, contents = 'abc') => {
    releaseOnly = true;
    release = { tag, sourceDigest, assetName: `Viewer-${tag}-${asset.slice('Viewer-'.length)}` };
    payload = contents;
  };
  return { options, directory, home, config, downloads, builds, publish, installer: createInstaller(options) };
}

test('AppImage is downloaded and gets a menu launcher only after user approval', async t => {
  const { installer, options, directory, home, config, downloads, builds } = await fixture(t);
  const { detection } = await installer.inspect(githubUrl);
  const { candidates } = await installer.detect({ githubUrl }, detection);
  assert.deepEqual(candidates.map(({ kind }) => kind), ['desktop-app']);
  const plan = await installer.plan({ action: 'install', githubUrl, recipe: candidates[0].recipe }, detection, 'mcp', true);
  assert.equal(plan.version, version);
  assert.match(plan.description, /AppImage.*v1\.2\.3/);
  assert.deepEqual(downloads, []);
  assert.deepEqual(builds, []);
  await assert.rejects(stat(directory), { code: 'ENOENT' });
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  await installer.execute(plan.id, 'mcp');

  assert.deepEqual(downloads, [downloadUrl, cdn]);
  assert.equal(builds.length, 1);
  const restarted = createInstaller(options);
  const [receipt] = (await restarted.snapshot()).receipts;
  assert.equal(receipt.kind, 'desktop-app');
  assert.equal(receipt.version, version);
  assert.equal(receipt.digest, digest);
  assert.equal(receipt.unverified, false);
  assert.equal(receipt.status, 'enabled');
  assert.equal(await readFile(path.join(receipt.storePath, 'app.AppImage'), 'utf8'), 'abc');
  const launcher = receipt.activations.launcher.path;
  assert.equal(path.dirname(launcher), path.join(home, '.local/share/applications'));
  const desktopEntry = await readFile(launcher, 'utf8');
  assert.match(desktopEntry, /^\[Desktop Entry\]\nType=Application\nName=viewer\n/m);
  const store = receipt.storePath.replaceAll('%', '%%');
  assert.ok(desktopEntry.includes(`Exec="${store}/requirements/appimage-run/bin/appimage-run" "${store}/app.AppImage"\n`));
  assert.equal(await readFile(config, 'utf8'), '# do not modify\n');
});

test('AppImage repair adds the bundled icon without redownloading and keeps the launcher managed', async t => {
  const image = Buffer.alloc(65);
  Buffer.from('7f454c4602010100414902', 'hex').copy(image);
  image.writeBigUInt64LE(64n, 40);
  const hash = 'sha256:' + createHash('sha256').update(image).digest('hex');
  const { installer, options, downloads, home } = await fixture(t, hash, image);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [receipt] = (await installer.snapshot()).receipts;
  const launcher = receipt.activations.launcher.path;
  const legacy = await readFile(launcher, 'utf8');
  assert.doesNotMatch(legacy, /^Icon=/m);

  const tool = path.join(home, 'unsquashfs');
  await writeFile(tool, '', { mode: 0o755 });
  const icon = Buffer.from('89504e470d0a1a0a', 'hex');
  const repaired = createInstaller({ ...options, searchPath: home, run: async (file, args) => {
    assert.equal(file, tool);
    assert.deepEqual(args, ['-processors', '1', '-offset', '64', '-cat', path.join(receipt.storePath, 'app.AppImage'), '.DirIcon']);
    return { stdout: icon };
  } });
  const apply = async action => repaired.execute((await repaired.plan({ action, componentId: receipt.id })).id);
  await apply('repair');
  const iconPath = path.join(receipt.storePath, 'icon.png');
  assert.deepEqual(await readFile(iconPath), icon);
  assert.equal(await readFile(launcher, 'utf8'), legacy.replace('X-DotCode-Component=', `Icon=${iconPath}\nX-DotCode-Component=`));
  assert.equal((await repaired.snapshot()).receipts[0].status, 'enabled');
  await apply('uninstall');
  await assert.rejects(stat(iconPath), { code: 'ENOENT' });
  assert.deepEqual(downloads, [downloadUrl, cdn]);
});

test('AppImage updates verify before switching, retain one rollback, and carry its Pin', async t => {
  const { installer, options, publish, downloads, builds } = await fixture(t, null);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const current = async () => (await createInstaller(options).snapshot()).receipts[0];
  const first = await current();
  const launcher = first.activations.launcher.path;
  const original = await readFile(launcher, 'utf8');
  const plan = action => installer.plan({ action, componentId: first.id });
  const apply = async action => installer.execute((await plan(action)).id);

  publish('v2.0.0', digest, 'bad');
  const update = await plan('update');
  assert.equal(update.version, 'v2.0.0');
  assert.equal(downloads.length, 2);
  await assert.rejects(installer.execute(update.id), { code: 'INVALID_SOURCE', message: /digest does not match/ });
  assert.deepEqual(await current(), first);
  assert.equal(await readFile(launcher, 'utf8'), original);

  publish('v2.0.0', digest);
  await apply('update');
  const second = await current();
  assert.equal(second.version, 'v2.0.0');
  assert.equal(second.unverified, false);
  assert.equal(second.previous.unverified, true);

  publish('v3.0.0', null);
  await apply('update');
  const third = await current();
  assert.equal(third.unverified, true);
  assert.equal(third.previous.version, second.version);
  await assert.rejects(stat(first.storePath), { code: 'ENOENT' });
  assert.ok((await stat(path.join(second.storePath, 'requirements/appimage-run'))).isDirectory());

  await apply('pin');
  await assert.rejects(plan('update'), { code: 'PINNED' });
  const beforeRollback = downloads.length;
  await apply('rollback');
  const rolledBack = await current();
  assert.equal(rolledBack.version, second.version);
  assert.equal(rolledBack.pinnedVersion, second.version);
  assert.equal(rolledBack.unverified, false);
  assert.ok((await readFile(launcher, 'utf8')).includes(second.storePath.replaceAll('%', '%%')));
  assert.equal(downloads.length, beforeRollback);
  assert.equal(builds.length, 3);
});

test('an update does not reuse a retained AppImage that disagrees with the published digest', async t => {
  const { installer, publish } = await fixture(t);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [first] = (await installer.snapshot()).receipts;
  const plan = action => installer.plan({ action, componentId: first.id });
  const apply = async action => installer.execute((await plan(action)).id);
  publish('v2.0.0', digest);
  await apply('update');
  await apply('rollback');

  publish('v2.0.0', `sha256:${'0'.repeat(64)}`);
  await assert.rejects(plan('update'), { code: 'INVALID_SOURCE', message: /metadata changed/ });
  const [current] = (await installer.snapshot()).receipts;
  assert.equal(current.version, first.version);
  assert.equal(current.status, 'enabled');
});

test('AppImages from different repositories with the same name have independent launchers', async t => {
  const { installer } = await fixture(t);
  for (const url of [githubUrl, otherRepo]) {
    const { candidates: [{ recipe }] } = await installer.detect({ githubUrl: url });
    await installer.execute((await installer.plan({ action: 'install', githubUrl: url, recipe })).id);
  }
  const [first, second] = (await installer.snapshot()).receipts;
  assert.notEqual(first.activations.launcher.path, second.activations.launcher.path);
  await installer.execute((await installer.plan({ action: 'uninstall', componentId: first.id })).id);
  assert.equal((await installer.snapshot()).receipts[0].status, 'enabled');
});

test('uninstall preserves unexpected files in the AppImage Store', async t => {
  const { installer } = await fixture(t);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [receipt] = (await installer.snapshot()).receipts;
  const unexpected = path.join(receipt.storePath, 'notes.txt');
  await writeFile(unexpected, 'Keep this');
  await assert.rejects(installer.plan({ action: 'uninstall', componentId: receipt.id }), { code: 'CONFLICT' });
  assert.equal(await readFile(unexpected, 'utf8'), 'Keep this');
  assert.ok((await stat(receipt.activations.launcher.path)).isFile());
});

test('an AppImage digest mismatch leaves no installation, launcher or Receipt', async t => {
  const { installer, directory, home, builds } = await fixture(t, `sha256:${'0'.repeat(64)}`);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  const plan = await installer.plan({ action: 'install', githubUrl, recipe });
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_SOURCE', message: /digest does not match/ });
  assert.equal(installer.planStatus(plan.id).status, 'failed');
  assert.deepEqual(builds, []);
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  await assert.rejects(stat(path.join(directory, 'receipts.json')), { code: 'ENOENT' });
  await assert.rejects(stat(path.join(home, '.local/share/applications')), { code: 'ENOENT' });
  // A clean retry can plan again without a stale Store version blocking it.
  await installer.plan({ action: 'install', githubUrl, recipe });
});

test('an unverified AppImage records its hash and only its owned launcher is toggled or removed', async t => {
  const { installer, home, config, downloads } = await fixture(t, null);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  const install = await installer.plan({ action: 'install', githubUrl, recipe });
  assert.match(install.description, /unverified/);
  await installer.execute(install.id);
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.digest, digest);
  assert.equal(receipt.unverified, true);
  const launcher = receipt.activations.launcher.path;
  const entry = await readFile(launcher, 'utf8');
  const other = path.join(path.dirname(launcher), 'other.desktop');
  await writeFile(other, 'Other app');
  const appData = path.join(home, '.config/viewer.json');
  await mkdir(path.dirname(appData));
  await writeFile(appData, 'User settings');
  const plan = action => installer.plan({ action, componentId: receipt.id });
  const disable = await plan('disable');
  await rm(launcher);
  await symlink(other, launcher);
  await assert.rejects(installer.execute(disable.id), { code: 'CONFLICT' });
  await assert.rejects(plan('uninstall'), { code: 'CONFLICT' });
  await rm(launcher);
  await installer.execute((await plan('enable')).id);
  assert.equal(await readFile(launcher, 'utf8'), entry);
  await installer.execute((await plan('disable')).id);
  await assert.rejects(stat(launcher), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(receipt.storePath, 'app.AppImage'), 'utf8'), 'abc');
  assert.equal((await installer.snapshot()).receipts[0].status, 'disabled');
  await installer.execute((await plan('enable')).id);
  await installer.execute((await plan('uninstall')).id);
  for (const target of [launcher, receipt.storePath]) await assert.rejects(stat(target), { code: 'ENOENT' });
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  assert.deepEqual(downloads, [downloadUrl, cdn]);
  assert.equal(await readFile(other, 'utf8'), 'Other app');
  assert.equal(await readFile(appData, 'utf8'), 'User settings');
  assert.equal(await readFile(config, 'utf8'), '# do not modify\n');
});
