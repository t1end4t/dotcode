import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { attachApi } from '../backend/api.mjs';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/viewer';
const version = 'v1.2.3';
const asset = `Viewer-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}.AppImage`;
const downloadUrl = `${githubUrl}/releases/download/${version}/${asset}`;
const otherRepo = 'https://github.com/another/viewer';
const otherDownload = `${otherRepo}/releases/download/${version}/${asset}`;
const cdn = 'https://release-assets.githubusercontent.com/example';
const digest = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'; // SHA-256 of abc

const orcaUrl = 'https://github.com/stablyai/orca';
const member = 'resources/bin/orca-ide';
const icon = Buffer.from('89504e470d0a1a0a', 'hex');
const sha256 = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

function type2Image(contents) {
  const header = Buffer.alloc(64);
  Buffer.from('7f454c4602010100414902', 'hex').copy(header);
  header.writeBigUInt64LE(64n, 40);
  return Buffer.concat([header, Buffer.from(contents)]);
}

async function fixture(t, sourceDigest = digest, payload = 'abc', { repo = githubUrl } = {}) {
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
      if ([`${repo}/releases/download/${release.tag}/${release.assetName}`, otherDownload, cdn].includes(url)) {
        downloads.push(url);
        assert.equal(options.headers?.authorization, undefined);
        return url === cdn ? new Response(payload) : Response.redirect(cdn);
      }
      const { origin, pathname } = new URL(url);
      assert.equal(origin, 'https://api.github.com');
      if (releaseOnly) assert.equal(pathname, `/repos${new URL(repo).pathname}/releases/latest`);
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

  const toolPackage = path.join(options.nixRoots[0], 'squashfs');
  const tool = path.join(toolPackage, 'bin/unsquashfs');
  await mkdir(path.dirname(tool), { recursive: true });
  await writeFile(tool, '', { mode: 0o755 });
  const icon = Buffer.from('89504e470d0a1a0a', 'hex');
  const repaired = createInstaller({ ...options, run: async (file, args) => {
    if (file === 'nix') {
      assert.match(args.join(' '), /#squashfsTools\b/);
      return { stdout: `${toolPackage}\n` };
    }
    assert.equal(file, tool);
    assert.deepEqual(args, ['-processors', '1', '-offset', '64', '-cat', path.join(receipt.storePath, 'app.AppImage'), '.DirIcon']);
    return { stdout: icon };
  } });
  const apply = async action => repaired.execute((await repaired.plan({ action, componentId: receipt.id })).id);
  await apply('repair');
  const repairedEntry = await readFile(launcher, 'utf8');
  const iconPath = /^Icon=(.+)$/m.exec(repairedEntry)?.[1];
  assert.ok(iconPath);
  assert.ok(!iconPath.startsWith(`${receipt.storePath}/`), 'Repair must not modify the installed Store version');
  assert.deepEqual(await readFile(iconPath), icon);
  assert.equal(repairedEntry, legacy.replace('X-DotCode-Component=', `Icon=${iconPath}\nX-DotCode-Component=`));
  assert.equal((await repaired.snapshot()).receipts[0].status, 'enabled');
  await rm(iconPath);
  await apply('repair');
  assert.deepEqual(await readFile(iconPath), icon);
  await writeFile(iconPath, Buffer.concat([icon, Buffer.from('user replacement')]));
  await assert.rejects(apply('uninstall'), { code: 'CONFLICT' });
  assert.match((await readFile(iconPath)).toString('utf8'), /user replacement/);
  assert.ok((await stat(launcher)).isFile());
  await writeFile(iconPath, icon);
  await apply('uninstall');
  await assert.rejects(stat(iconPath), { code: 'ENOENT' });
  assert.deepEqual(downloads, [downloadUrl, cdn]);
});

test('a non-Orca AppImage can use the PNG named by its bundled desktop entry', async t => {
  const image = type2Image('fixture');
  const { options } = await fixture(t, sha256(image), image);
  const toolPackage = path.join(options.nixRoots[0], 'squashfs');
  const tool = path.join(toolPackage, 'bin/unsquashfs');
  await mkdir(path.dirname(tool), { recursive: true });
  await writeFile(tool, '', { mode: 0o755 });
  const runNix = options.run;
  const installer = createInstaller({ ...options, run: async (file, args) => {
    if (file === 'nix' && args[1]?.endsWith('#squashfsTools')) return { stdout: `${toolPackage}\n` };
    if (file !== tool) return runNix(file, args);
    const member = args.at(-1);
    if (member === '*.desktop') return { stdout: 'squashfs-root\nsquashfs-root/viewer.desktop\n' };
    if (member === 'viewer.desktop') return { stdout: Buffer.from('[Desktop Entry]\nType=Application\nIcon=viewer-symbol\n') };
    if (member === 'usr/share/icons/hicolor/*/apps/viewer-symbol.png') return { stdout: 'squashfs-root/usr/share/icons/hicolor/256x256/apps/viewer-symbol.png\n' };
    if (member === 'usr/share/icons/hicolor/256x256/apps/viewer-symbol.png') return { stdout: icon };
    throw new Error(`No AppImage file ${member}`);
  } });
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [receipt] = (await installer.snapshot()).receipts;
  assert.deepEqual(Object.keys(receipt.activations), ['launcher']);
  const launcher = await readFile(receipt.activations.launcher.path, 'utf8');
  const iconPath = /^Icon=(.+)$/m.exec(launcher)?.[1];
  assert.ok(iconPath);
  assert.deepEqual(await readFile(iconPath), icon);
});

async function orcaFixture(t, payload, { localBinOnPath = true } = {}) {
  const base = await fixture(t, sha256(payload), payload, { repo: orcaUrl });
  const { options, home } = base;
  const localBin = path.join(home, '.local/bin');
  const bin = localBinOnPath ? localBin : path.join(home, '.dotcode/bin');
  const toolPackage = path.join(options.nixRoots[0], 'squashfs');
  const tool = path.join(toolPackage, 'bin/unsquashfs');
  await mkdir(path.dirname(tool), { recursive: true });
  await writeFile(tool, '', { mode: 0o755 });
  const runtime = path.join(options.nixRoots[0], 'appimage-run/bin/appimage-run');
  // Model appimage-run's debug entry: prepare APPDIR, run the selected program without CLI args.
  await writeFile(runtime, `#!/bin/sh
set -eu
if [ -z "\${APPIMAGE_DEBUG_EXEC:-}" ]; then exit 1; fi
export APPDIR="$HOME/fake-appdir"
mkdir -p "$APPDIR/resources/bin"
printf '#!/bin/sh\\nprintf "%%s\\\\n" "$@"\\n' > "$APPDIR/${member}"
chmod +x "$APPDIR/${member}"
exec "$APPIMAGE_DEBUG_EXEC"
`);
  const runNix = options.run;
  options.run = async (file, args) => {
    if (file === 'nix' && args[1]?.endsWith('#squashfsTools')) return { stdout: `${toolPackage}\n` };
    if (file === tool) {
      if (args.at(-1) === '.DirIcon') return { stdout: icon };
      assert.equal(args.at(-1), member);
      const contents = (await readFile(args.at(-2))).toString('utf8', 64);
      return { stdout: contents.startsWith('cli:') ? `-rwxr-xr-x 0/0 4571 2026-12-16 05:15 squashfs-root/${member}\n` : '' };
    }
    return runNix(file, args);
  };
  options.searchPath = localBinOnPath ? localBin : '';
  return { ...base, bin, installer: createInstaller(options) };
}

test('an AppImage companion command works on PATH and follows repair, update, rollback and uninstall', async t => {
  const payload = type2Image('cli:first');
  const { installer, options, publish, downloads, bin, home } = await orcaFixture(t, payload);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl: orcaUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl: orcaUrl, recipe })).id);
  const current = async () => (await createInstaller(options).snapshot()).receipts[0];
  const first = await current();
  const command = path.join(bin, 'orca-ide');
  const firstTarget = await readlink(command);
  assert.equal(first.activations.companion.path, command);
  assert.equal(first.activations.companion.enabled, true);
  const runCli = (...args) => execFileSync('orca-ide', args, {
    encoding: 'utf8', env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
  });
  assert.equal(runCli('--version', 'a space', "a'b", '$literal', ''), "--version\na space\na'b\n$literal\n\n");
  await rm(path.join(home, 'fake-appdir'), { recursive: true });
  assert.equal(runCli('--version'), '--version\n');
  const apply = async action => installer.execute((await installer.plan({ action, componentId: first.id })).id);
  await rm(firstTarget); // The PATH link is still present but its generated wrapper is missing.
  await apply('repair');
  assert.equal(await readlink(command), firstTarget);
  assert.equal(runCli('--version'), '--version\n');
  assert.equal(downloads.length, 2);

  const next = type2Image('cli:second');
  publish('v2.0.0', sha256(next), next);
  await apply('update');
  assert.notEqual(await readlink(command), firstTarget);
  assert.equal((await current()).version, 'v2.0.0');
  await apply('rollback');
  assert.equal(await readlink(command), firstTarget);
  assert.equal(runCli('--version'), '--version\n');
  assert.equal(downloads.length, 4);
  await apply('uninstall');
  await assert.rejects(readlink(command), { code: 'ENOENT' });
  assert.deepEqual((await installer.snapshot()).receipts, []);
});

test('repair adds a newly supported companion to an existing Receipt without replacing a user command', async t => {
  const payload = type2Image('cli:legacy');
  const { installer, options, downloads, bin } = await orcaFixture(t, payload, { localBinOnPath: false });
  const upgradedRun = options.run;
  const legacy = createInstaller({ ...options, run: async (file, args) => args[1]?.endsWith('#squashfsTools') ? {} : upgradedRun(file, args) });
  const { candidates: [{ recipe }] } = await legacy.detect({ githubUrl: orcaUrl });
  await legacy.execute((await legacy.plan({ action: 'install', githubUrl: orcaUrl, recipe })).id);
  const [first] = (await installer.snapshot()).receipts;
  assert.deepEqual(Object.keys(first.activations), ['launcher']);
  const launcher = await readFile(first.activations.launcher.path, 'utf8');
  const command = path.join(bin, 'orca-ide');
  await mkdir(bin, { recursive: true });
  await writeFile(command, 'user file');
  const repair = () => installer.plan({ action: 'repair', componentId: first.id }).then(plan => installer.execute(plan.id));
  await assert.rejects(repair(), { code: 'CONFLICT' });
  assert.equal(await readFile(command, 'utf8'), 'user file');
  assert.equal(await readFile(first.activations.launcher.path, 'utf8'), launcher);
  await rm(command);
  await repair();
  const [repaired] = (await installer.snapshot()).receipts;
  assert.deepEqual(repaired.activations.companion, { path: command, enabled: true });
  assert.equal(repaired.needsPath, true);
  assert.match(await readFile(first.activations.launcher.path, 'utf8'), /^Icon=/m);
  assert.equal(downloads.length, 2);
  const toggle = async action => installer.execute((await installer.plan({ action, componentId: first.id, agent: 'companion' })).id);
  await toggle('disable');
  await assert.rejects(readlink(command), { code: 'ENOENT' });
  assert.equal((await installer.snapshot()).receipts[0].activations.launcher.enabled, true);
  await toggle('enable');
  assert.equal((await installer.snapshot()).receipts[0].activations.companion.enabled, true);
});

test('repair refuses to drop a recorded companion when it cannot restore its files', async t => {
  const { installer, options, downloads, bin } = await orcaFixture(t, type2Image('cli:first'));
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl: orcaUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl: orcaUrl, recipe })).id);
  const [receipt] = (await installer.snapshot()).receipts;
  const command = path.join(bin, 'orca-ide');
  const wrapper = await readlink(command);
  const launcher = receipt.activations.launcher.path;
  const originalEntry = await readFile(launcher, 'utf8');
  const receiptPath = path.join(options.directory, 'receipts.json');
  const originalReceipt = await readFile(receiptPath, 'utf8');
  await rm(wrapper);
  const unavailableExtractor = createInstaller({ ...options, run: (file, args, config) =>
    file === 'nix' && args[1]?.endsWith('#squashfsTools') ? Promise.resolve({}) : options.run(file, args, config) });
  const plan = await unavailableExtractor.plan({ action: 'repair', componentId: receipt.id });
  await assert.rejects(unavailableExtractor.execute(plan.id), { code: 'INVALID_SOURCE', message: /Could not restore the bundled companion CLI/ });
  assert.equal(await readlink(command), wrapper);
  assert.equal(await readFile(launcher, 'utf8'), originalEntry);
  assert.equal(await readFile(receiptPath, 'utf8'), originalReceipt);
  assert.equal(downloads.length, 2);
});

test('an AppImage release that drops a companion CLI removes its command until rollback', async t => {
  const payload = type2Image('cli:first');
  const { installer, publish, bin } = await orcaFixture(t, payload);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl: orcaUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl: orcaUrl, recipe })).id);
  const [first] = (await installer.snapshot()).receipts;
  const command = path.join(bin, 'orca-ide');
  const target = await readlink(command);
  const apply = async action => installer.execute((await installer.plan({ action, componentId: first.id })).id);
  const next = type2Image('no cli');
  publish('v2.0.0', sha256(next), next);
  await apply('update');
  const [updated] = (await installer.snapshot()).receipts;
  assert.equal(updated.activations.companion, undefined);
  assert.equal(updated.activations.launcher.enabled, true);
  await assert.rejects(readlink(command), { code: 'ENOENT' });
  await apply('rollback');
  assert.equal(await readlink(command), target);
  await apply('uninstall');
  await assert.rejects(readlink(command), { code: 'ENOENT' });
});

test('Check updates reports a public release tag without planning an unverified AppImage', async t => {
  const { options, downloads } = await fixture(t);
  const fetchRemote = options.fetchRemote;
  let updating = false;
  let attempts = 0;
  const installer = createInstaller({ ...options, getGithubToken: async () => 'fixture-token', fetchRemote: async (url, options) => {
    if (updating && url === `https://api.github.com/repos${new URL(githubUrl).pathname}/releases/latest`) {
      attempts++;
      return new Response(null, { status: 504 });
    }
    if (updating && url === `${githubUrl}/releases/latest`) {
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers.authorization, undefined);
      return Response.redirect(`${githubUrl}/releases/tag/v2.0.0`);
    }
    return fetchRemote(url, options);
  } });
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [original] = (await installer.snapshot()).receipts;
  const before = downloads.length;
  updating = true;
  await assert.rejects(installer.plan({ action: 'update', componentId: original.id }), /GitHub lists v2\.0\.0.*could not verify/i);
  assert.equal(attempts, 2);
  assert.equal(downloads.length, before);
  assert.equal((await installer.snapshot()).receipts[0].version, original.version);
});

test('AppImage update reports downloaded bytes while the Installer is locked', { timeout: 5000 }, async t => {
  const { installer, options, publish } = await fixture(t);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [receipt] = (await installer.snapshot()).receipts;
  publish('v2.0.0', digest);

  let stream;
  const app = express();
  const stop = attachApi(app, { directory: options.directory, installerOptions: { ...options, fetchRemote: (url, init) => url !== cdn
    ? options.fetchRemote(url, init) : new Response(new ReadableStream({ start(controller) { stream = controller; controller.enqueue(Buffer.from('a')); } })),
  } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await stop(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = `http://127.0.0.1:${server.address().port}/api/installer`;
  const post = (route, body) => fetch(`${base}/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const plan = await post('plan', { action: 'update', componentId: receipt.id });
  assert.equal(plan.status, 200);
  const { id } = await plan.json();
  const progressUrl = `${base}/plans/${id}`;
  const execution = post('execute', { planId: id });
  try {
    let status;
    for (let i = 0; i < 50; i++) {
      status = await (await fetch(progressUrl)).json();
      if (status.progress?.bytes === 1) break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.deepEqual(status, { status: 'running', progress: { stage: 'downloading', bytes: 1, total: 3 } });
    assert.equal((await fetch(base)).status, 409, 'Only progress bypasses the running Installer lock');
  } finally {
    if (stream) { stream.enqueue(Buffer.from('bc')); stream.close(); }
  }
  assert.equal((await execution).status, 200);
  assert.equal((await (await fetch(progressUrl)).json()).status, 'done');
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

  publish('v2.0.0', `sha256:${digest.slice(7).toUpperCase()}`);
  await apply('update');
  const second = await current();
  assert.deepEqual(second.recipe, { ...first.recipe, version: 'v2.0.0',
    source: { ...first.recipe.source, asset: asset.replace('Viewer-', 'Viewer-v2.0.0-'), digest } });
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
