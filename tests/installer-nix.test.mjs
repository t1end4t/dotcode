import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { mkdtemp, mkdir, readFile, readdir, readlink, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/hello';
const commit = 'a'.repeat(40);
const nixpkgsRevision = 'b'.repeat(40);

async function fixture(t, options = {}) {
  const repository = options.githubUrl ?? githubUrl;
  const root = await mkdtemp(path.join(tmpdir(), "dotcode-nix-'"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const directory = path.join(root, 'data');
  const initialOutput = path.join(root, 'nix-store/hello-1.0');
  const outputFor = args => options.outputFor?.(args, root) ?? initialOutput;
  const calls = [];
  const run = async (program, args, { cwd }) => {
    calls.push([program, args]);
    if (program === 'gh') return { stdout: '' };
    if (program === 'systemctl' || program === 'journalctl') return options.serviceCommand(program, args, home);
    if (options.skill && program === 'git') {
      if (args.includes('checkout')) await writeFile(path.join(cwd, 'SKILL.md'), '# Hello');
      return { stdout: args.includes('rev-parse') ? `${commit}\n` : '' };
    }
    assert.equal(program, 'nix');
    if (args[0] === 'search') {
      if (options.searchError) throw new Error('nixpkgs unavailable');
      return { stdout: JSON.stringify({ 'legacyPackages.x86_64-linux.hello': { pname: 'hello', version: '1.0' } }) };
    }
    if (args[0] === 'flake') return { stdout: JSON.stringify({ locked: { type: 'github', owner: 'NixOS', repo: 'nixpkgs', rev: nixpkgsRevision } }) };
    const output = outputFor(args);
    if (args[0] === 'eval') {
      if (options.metadataError && args.some(arg => arg.startsWith('nixpkgs#'))) throw new Error('package evaluation failed');
      return { stdout: JSON.stringify({ homepage: repository, mainProgram: 'hello', pname: 'hello', outputName: options.outputName ?? 'out', outputPath: output, ...options.metadata, ...options.metadataFor?.(args) }) };
    }
    if (args[0] === 'build') {
      await mkdir(path.join(output, 'bin'), { recursive: true });
      await writeFile(path.join(output, 'bin', options.metadataFor?.(args)?.mainProgram ?? 'hello'), options.executable ?? '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
      const suffix = options.outputName && options.outputName !== 'out' ? `-${options.outputName}` : '';
      const outLink = args[args.indexOf('--out-link') + 1] + suffix;
      await symlink(output, outLink);
      await options.afterBuild?.({ output, outLink, home });
      return { stdout: '' };
    }
    throw new Error(`Unexpected command: ${program} ${args}`);
  };
  const fetchRemote = async url => new Response(JSON.stringify(url.includes('/commits/')
    ? { sha: options.revision?.() ?? commit }
    : { tree: [
        ...(options.flake === false ? [] : [{ path: 'flake.nix', type: 'blob', mode: '100644' }]),
        ...(options.skill ? [{ path: 'SKILL.md', type: 'blob', mode: '100644' }] : []),
      ] }));
  const { pathEntries = () => [path.join(home, '.local/bin')], ...installerOptions } = options;
  const installer = createInstaller({ directory, home, run, fetchRemote, searchPath: pathEntries(home).join(path.delimiter), ...installerOptions });
  const install = async (type = 'flake') => {
    const { candidates } = await installer.detect({ githubUrl: repository });
    const recipe = candidates.find(candidate => candidate.recipe.source.type === type).recipe;
    return installer.execute((await installer.plan({ action: 'install', githubUrl: repository, recipe })).id);
  };
  return { root, home, directory, output: initialOutput, calls, installer, install };
}

const unitArgv = line => line.match(/"(?:[^"\\]|\\.)*"/g).map(arg => JSON.parse(arg).replaceAll('%%', '%'));

function userManager({ onStart, onStop } = {}) {
  let active = false;
  return async (program, args, home) => {
    assert.equal(args[0], '--user');
    if (program === 'journalctl') {
      assert.deepEqual(args.slice(0, 4), ['--user', '--user-unit=dotcode-hello.service', '--reverse', '--lines=100']);
      return { stdout: args.includes('--after-cursor=s=abc') ? 'Earlier entry\n' : 'Server ready\n-- cursor: s=abc\n' };
    }
    const unit = args.at(-1);
    const target = path.join(home, '.config/systemd/user', unit);
    const contents = await readFile(target, 'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; });
    switch (args[1]) {
      case 'show': return { stdout: `LoadState=${contents ? 'loaded' : 'not-found'}\nFragmentPath=${contents ? target : ''}\nDropInPaths=\nNeedDaemonReload=no\nActiveState=${active ? 'active' : 'inactive'}\n` };
      case 'daemon-reload': break;
      case 'start': {
        assert.match(contents, /# managed-by: dotcode/);
        const line = /^ExecStart=:(.+)$/m.exec(contents)[1];
        const [bin, ...argv] = unitArgv(line);
        const { stdout } = await promisify(execFile)(bin, argv, { env: { ...process.env, API_KEY: 'fixture-key', ACCESS_TOKEN: 'fixture-token', UNDECLARED_SECRET: 'fixture-undeclared' } });
        assert.equal(stdout, `${argv.at(-1)}\n`);
        await onStart?.(bin === '/bin/sh' ? argv[2] : bin);
        active = true;
        break;
      }
      case 'stop': await onStop?.(); active = false; break;
      default: assert.fail(`Unexpected systemctl command: ${args.join(' ')}`);
    }
    return { stdout: '' };
  };
}

async function act(installer, body) {
  return installer.execute((await installer.plan(body)).id);
}

test('a service of a Nix CLI autostarts by default, starts and stops separately, and leaves its CLI installed', async t => {
  const { installer, install } = await fixture(t, { serviceCommand: userManager() });
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  await act(installer, { action: 'create-service', componentId: cli.id, args: ['serve'] });
  const service = (await installer.snapshot()).receipts.find(receipt => receipt.kind === 'service');
  assert.equal(service.status, 'enabled');
  assert.doesNotMatch(await readFile(service.activations.unit.path, 'utf8'), /--tray/);
  const status = () => installer.serviceStatus(service.id, { logs: true });
  assert.equal((await status()).autostart, true);
  assert.equal((await status()).state, 'inactive');
  for (const action of ['disable', 'uninstall']) {
    await assert.rejects(installer.plan({ action, componentId: cli.id }), { code: 'CONFLICT' });
  }
  await act(installer, { action: 'start', componentId: service.id });
  assert.equal((await status()).state, 'active');
  assert.equal((await status()).logs, 'Server ready');
  assert.equal((await status()).nextCursor, 's=abc');
  assert.equal((await installer.serviceStatus(service.id, { logs: true, before: 's=abc' })).logs, 'Earlier entry');
  await assert.rejects(installer.serviceStatus(service.id, { logs: true, before: '--user-unit=*' }), { code: 'INVALID_INPUT' });
  await act(installer, { action: 'autostart', componentId: service.id, autostart: false });
  assert.equal((await status()).autostart, false);
  assert.equal((await status()).state, 'active');
  await act(installer, { action: 'stop', componentId: service.id });
  assert.equal((await status()).state, 'inactive');
  await act(installer, { action: 'autostart', componentId: service.id, autostart: true });
  assert.equal((await status()).autostart, true);
  assert.equal((await status()).state, 'inactive');
  await act(installer, { action: 'disable', componentId: service.id });
  await assert.rejects(readFile(service.activations.unit.path), { code: 'ENOENT' });
  await assert.rejects(installer.plan({ action: 'uninstall', componentId: cli.id }), { code: 'CONFLICT' });
  await act(installer, { action: 'enable', componentId: service.id });
  assert.equal((await status()).autostart, true);
  await act(installer, { action: 'start', componentId: service.id });
  await act(installer, { action: 'uninstall', componentId: service.id });
  assert.deepEqual((await installer.snapshot()).receipts.map(receipt => receipt.id), [cli.id]);
  await assert.rejects(readFile(service.activations.unit.path), { code: 'ENOENT' });
  assert.equal((await promisify(execFile)(cli.activations.cli.path, ['still installed'])).stdout, 'still installed\n');
});

test('new 9router service Recipes persist non-TTY mode without duplicating explicit tray flags', async t => {
  const { installer, install } = await fixture(t, {
    githubUrl: 'https://github.com/decolua/9router', metadata: { version: '0.6.5' }, serviceCommand: userManager(),
  });
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  for (const [args, expected] of [[['--port', '20128'], ['--tray', '--port', '20128']], [['-t'], ['-t']], [['--tray'], ['--tray']]]) {
    await act(installer, { action: 'create-service', componentId: cli.id, args });
    const created = (await installer.snapshot()).receipts.find(receipt => receipt.kind === 'service');
    assert.deepEqual(created.recipe.args, expected);
    const text = await readFile(created.activations.unit.path, 'utf8');
    assert.deepEqual(unitArgv(/^ExecStart=:(.+)$/m.exec(text)[1]).slice(-expected.length), expected);
    await act(installer, { action: 'uninstall', componentId: created.id });
  }
});

test('a reviewed 9router repair updates only a matching managed unit and preserves login and runtime state', async t => {
  const { installer, install, home, directory, calls } = await fixture(t, {
    githubUrl: 'https://github.com/decolua/9router', serviceCommand: userManager(),
    executable: '#!/bin/sh\nfor last do :; done\nprintf "%s\\n" "$last"\n',
  });
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  await act(installer, { action: 'create-service', componentId: cli.id, args: ['--port', '20128'], secretKeys: ['API_KEY'] });
  const created = (await installer.snapshot()).receipts.find(receipt => receipt.kind === 'service');
  const { id: componentId, name } = created;
  const unit = created.activations.unit.path;
  const original = await readFile(unit, 'utf8');
  const legacy = original.replace(' "--tray"', '');
  const receiptPath = path.join(directory, 'receipts.json');
  const saved = JSON.parse(await readFile(receiptPath, 'utf8'));
  const legacyService = saved.receipts.find(item => item.id === componentId);
  legacyService.recipe.args.shift();
  legacyService.command.splice(1, 1);
  await writeFile(receiptPath, JSON.stringify(saved));
  await writeFile(unit, legacy);
  await act(installer, { action: 'autostart', componentId, autostart: false });
  const secret = path.join(home, '.config/dotcode/secrets', name.replace('.service', '.env'));
  await writeFile(secret, 'API_KEY=configured\n');
  await act(installer, { action: 'start', componentId });
  const request = { action: 'repair-service', componentId };
  assert.equal((await installer.serviceStatus(componentId)).repair, '9router-non-tty');
  await assert.rejects(installer.plan(request), { code: 'INVALID_INPUT' });
  const propose = () => installer.plan(request, undefined, 'mcp');
  const plan = await propose();
  assert.match(plan.description, /--tray.*Restart it if running/);
  assert.equal(installer.listPlans()[0].id, plan.id);
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  assert.equal(await readFile(unit, 'utf8'), legacy);
  const external = legacy + '# external edit\n';
  await writeFile(unit, external);
  calls.length = 0;
  await assert.rejects(installer.execute(plan.id, 'mcp'), { code: 'CONFLICT' });
  assert.equal((await installer.serviceStatus(componentId)).repair, undefined);
  assert.equal(await readFile(unit, 'utf8'), external);
  assert.ok(calls.every(([program, args]) => program !== 'systemctl' || args[1] === 'show'));
  await writeFile(unit, legacy);
  calls.length = 0;
  await installer.execute((await propose()).id, 'mcp');
  assert.deepEqual(calls.filter(([program, args]) => program === 'systemctl' && ['start', 'stop'].includes(args[1])).map(([, args]) => args[1]), ['stop', 'start']);
  assert.equal(await readFile(unit, 'utf8'), original);
  assert.equal(await readFile(secret, 'utf8'), 'API_KEY=configured\n');
  const status = await installer.serviceStatus(componentId);
  assert.equal(status.state, 'active');
  assert.equal(status.autostart, false);
  assert.equal(status.repair, undefined);
  assert.deepEqual((await installer.snapshot()).receipts.find(receipt => receipt.id === componentId).recipe.args, ['--tray', '--port', '20128']);
});

test('an active service remains observable through configuration drift and can be unregistered without mutations', async t => {
  const manager = userManager();
  let reloadPending = false;
  const { installer, install, calls, home } = await fixture(t, {
    serviceCommand: async (...args) => {
      const result = await manager(...args);
      if (reloadPending) result.stdout = result.stdout.replace('NeedDaemonReload=no', 'NeedDaemonReload=yes');
      return result;
    },
  });
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  await act(installer, { action: 'create-service', componentId: cli.id, args: ['serve'], secretKeys: ['API_KEY'] });
  const created = (await installer.snapshot()).receipts.find(receipt => receipt.kind === 'service');
  const componentId = created.id;
  const unit = created.activations.unit.path;
  const secret = path.join(home, '.config/dotcode/secrets/dotcode-hello.env');
  const loginLink = path.join(path.dirname(unit), 'default.target.wants', created.name);
  await writeFile(secret, 'API_KEY=configured\n');
  await act(installer, { action: 'start', componentId });
  await assert.rejects(installer.plan({ action: 'unregister-service', componentId }), { code: 'CONFLICT' });
  const stop = await installer.plan({ action: 'stop', componentId });
  reloadPending = true;
  assert.equal((await installer.serviceStatus(componentId)).management, 'conflict');
  await assert.rejects(installer.execute(stop.id), { code: 'CONFLICT' });
  const unregister = await installer.plan({ action: 'unregister-service', componentId });
  reloadPending = false;
  await assert.rejects(installer.execute(unregister.id), { code: 'CONFLICT' });
  const external = (await readFile(unit, 'utf8')) + '# edited outside DotCode\n';
  await writeFile(unit, external);
  calls.length = 0;
  const status = await installer.serviceStatus(componentId, { logs: true });
  assert.equal(status.state, 'active');
  assert.equal(status.management, 'conflict');
  assert.equal(status.logs, 'Server ready');
  const current = (await installer.snapshot()).receipts.find(receipt => receipt.id === componentId);
  assert.equal(current.status, 'conflict');
  assert.equal(current.service.state, 'active');
  for (const action of ['start', 'stop', 'disable', 'autostart', 'uninstall']) {
    await assert.rejects(installer.plan({ action, componentId, autostart: false }), { code: 'CONFLICT' });
  }
  await act(installer, { action: 'unregister-service', componentId });
  assert.deepEqual((await installer.snapshot()).receipts.map(receipt => receipt.id), [cli.id]);
  assert.equal(await readFile(unit, 'utf8'), external);
  assert.equal(await readlink(loginLink), `../${created.name}`);
  assert.equal(await readFile(secret, 'utf8'), 'API_KEY=configured\n');
  assert.ok(calls.filter(([program]) => program === 'systemctl').every(([, args]) => args[1] === 'show'));
});

test('service secrets are private, gate start, and survive reinstall unchanged', async t => {
  const manager = userManager();
  const { installer, install, home, calls, directory } = await fixture(t, {
    executable: '#!/bin/sh\ntest "$API_KEY" = fixture-key && test "$ACCESS_TOKEN" = fixture-token && test -z "${UNDECLARED_SECRET+x}" || exit 1\nprintf "%s\\n" "$@"\n',
    serviceCommand: (program, ...args) => program === 'journalctl' ? { stdout: 'Server leaked fixture-key\n' } : manager(program, ...args),
  });
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  const create = { action: 'create-service', componentId: cli.id, args: ['serve'], secretKeys: ['API_KEY', 'ACCESS_TOKEN'] };
  await assert.rejects(installer.plan({ ...create, secretKeys: ['API_KEY=not-a-name'] }), { code: 'INVALID_INPUT' });
  await act(installer, create);
  const service = (await installer.snapshot()).receipts.find(item => item.kind === 'service');
  const file = path.join(home, '.config/dotcode/secrets/dotcode-hello.env');
  assert.deepEqual(service.recipe.secretKeys, create.secretKeys);
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.equal(await readFile(file, 'utf8'), 'API_KEY=\nACCESS_TOKEN=\n');
  const unit = await readFile(service.activations.unit.path, 'utf8');
  assert.match(unit, /\nEnvironmentFile=.*dotcode-hello\.env\n/);
  const [shell, ...condition] = unitArgv(/^ExecCondition=:(.+)$/m.exec(unit)[1]);
  const loginCheck = env => promisify(execFile)(shell, condition, { env });
  await assert.rejects(loginCheck({ API_KEY: '', ACCESS_TOKEN: 'fixture-token' }), { code: 1 });
  await loginCheck({ API_KEY: 'fixture-key', ACCESS_TOKEN: 'fixture-token' });
  const status = () => installer.serviceStatus(service.id);
  assert.deepEqual((await status()).missingKeys, create.secretKeys);
  assert.equal((await status()).secretFile, file);
  const start = await installer.plan({ action: 'start', componentId: service.id });
  await writeFile(file, 'API_KEY=""\nACCESS_TOKEN=fixture-token\n');
  assert.deepEqual((await status()).missingKeys, ['API_KEY']);
  await assert.rejects(installer.execute(start.id), { code: 'MISSING_SECRETS', message: /API_KEY/ });
  assert.ok(!calls.some(([program, args]) => program === 'systemctl' && args[1] === 'start'));
  const filled = 'API_KEY="fixture-key"\nACCESS_TOKEN=fixture-token\n';
  await writeFile(file, filled);
  assert.deepEqual((await status()).missingKeys, []);
  await act(installer, { action: 'start', componentId: service.id });
  assert.equal((await status()).state, 'active');
  assert.doesNotMatch(await readFile(path.join(directory, 'receipts.json'), 'utf8'), /fixture-(key|token)/);
  assert.doesNotMatch(JSON.stringify(await status()), /fixture-(key|token)/);
  assert.ok(!calls.some(([program]) => program === 'journalctl'));
  await act(installer, { action: 'uninstall', componentId: service.id });
  assert.equal(await readFile(file, 'utf8'), filled);
  await act(installer, create);
  assert.equal(await readFile(file, 'utf8'), filled);

  const other = path.join(path.dirname(file), 'other.env');
  await writeFile(other, 'KEEP=fixture-other\n', { mode: 0o600 });
  const uninstall = await installer.plan({ action: 'uninstall', componentId: service.id });
  assert.deepEqual(uninstall.dataPaths, [file]);
  await assert.rejects(installer.execute(uninstall.id, 'ui', [file, other]), { code: 'INVALID_INPUT' });
  await installer.execute(uninstall.id, 'ui', [file]);
  await assert.rejects(readFile(file), { code: 'ENOENT' });
  assert.equal(await readFile(other, 'utf8'), 'KEEP=fixture-other\n');
});

test('Nix update and rollback stop the service on the old wrapper and start it on the new wrapper', async t => {
  let revision = commit;
  const newer = 'c'.repeat(40);
  const seen = [];
  let wrapper;
  const record = async action => {
    const text = await readFile(wrapper, 'utf8');
    seen.push([action, /store\/nix\/[^/]+\/([a-f0-9]{40})\/bin\/hello/.exec(text)[1]]);
  };
  const { installer, install } = await fixture(t, {
    revision: () => revision,
    outputFor: (args, root) => path.join(root, 'nix-store', args.some(arg => arg.includes(newer)) ? 'hello-2' : 'hello-1'),
    serviceCommand: userManager({ onStart: () => record('start'), onStop: () => record('stop') }),
  });
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  wrapper = cli.activations.cli.path;
  await act(installer, { action: 'create-service', componentId: cli.id, args: ['serve'] });
  const { id } = (await installer.snapshot()).receipts.find(item => item.kind === 'service');
  await act(installer, { action: 'start', componentId: id });
  revision = newer;
  await act(installer, { action: 'update', componentId: cli.id });
  assert.equal((await installer.serviceStatus(id)).state, 'active');
  await act(installer, { action: 'rollback', componentId: cli.id });
  assert.equal((await installer.serviceStatus(id)).state, 'active');
  assert.deepEqual(seen, [['start', commit], ['stop', commit], ['start', newer], ['stop', newer], ['start', commit]]);
});

test('service setup refuses duplicate monitored ports and preserves a competing unit', async t => {
  let second = false;
  const { installer, install, home } = await fixture(t, { serviceCommand: userManager(), metadataFor: () => ({ mainProgram: second ? 'other' : 'hello' }) });
  await install();
  second = true;
  await install('nixpkgs');
  const [cli, otherCli] = (await installer.snapshot()).receipts;
  const server = createServer().listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const { port } = server.address();
  const body = { action: 'create-service', componentId: cli.id, args: ['serve'], port };
  const plan = await installer.plan(body);
  const file = path.join(home, '.config/systemd/user/dotcode-hello.service');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, '# managed-by: dotcode\n[Service]\nExecStart=/bin/false\n');
  await assert.rejects(installer.execute(plan.id), { code: 'CONFLICT' });
  await assert.rejects(installer.plan(body), { code: 'CONFLICT' });
  assert.match(await readFile(file, 'utf8'), /ExecStart=\/bin\/false/);
  await rm(file);
  await act(installer, body);
  await assert.rejects(installer.plan({ ...body, componentId: otherCli.id }), { code: 'CONFLICT', message: new RegExp(`TCP ${port} is already configured`) });
  const { id } = (await installer.snapshot()).receipts.find(item => item.kind === 'service');
  await assert.rejects(act(installer, { action: 'start', componentId: id }), { code: 'CONFLICT', message: new RegExp(`TCP port ${port} is already listening`) });
  const status = await installer.serviceStatus(id);
  assert.equal(status.listening, true);
  assert.equal(status.port, port);
  assert.equal(status.state, 'inactive');
});

test('Cancelling a Nix probe waits for a SIGTERM-resistant child to exit', { timeout: 5000 }, async t => {
  const { installer, root } = await fixture(t, { run: undefined, skill: true });
  const pidFile = path.join(root, 'pid');
  await writeFile(path.join(root, 'nix'), `#!${process.execPath}
const { renameSync, writeFileSync } = require('node:fs');
process.on('SIGTERM', () => {});
setTimeout(() => process.exit(), 4000);
writeFileSync(${JSON.stringify(pidFile + '.tmp')}, String(process.pid));
renameSync(${JSON.stringify(pidFile + '.tmp')}, ${JSON.stringify(pidFile)});
`, { mode: 0o755 });
  const originalPath = process.env.PATH;
  process.env.PATH = `${root}${path.delimiter}${originalPath}`;
  t.after(() => { process.env.PATH = originalPath; });
  const controller = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => ms === 5000 ? controller.signal : timeout(ms));
  const ready = Promise.withResolvers();
  const watcher = watch(root, (_event, name) => { if (name === 'pid') ready.resolve(); });
  t.after(() => watcher.close());
  const pending = installer.refreshDetection({ githubUrl, detection: {
    source: 'github-detector', commit, checkedAt: new Date().toISOString(), badges: ['Skill'], skillPaths: [''],
  } });
  await ready.promise;
  const pid = Number(await readFile(pidFile, 'utf8'));
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ESRCH') throw error; } });
  controller.abort(new DOMException('Timed out', 'TimeoutError'));
  await pending;
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
});

test('Detector ranks repository flakes before matching nixpkgs packages and explains both on NixOS', async t => {
  const { installer, directory } = await fixture(t);
  const { candidates } = await installer.detect({ githubUrl });
  assert.deepEqual(candidates.map(candidate => [candidate.kind, candidate.recipe.backend, candidate.recipe.source.type]), [
    ['cli', 'nix', 'flake'], ['cli', 'nix', 'nixpkgs'],
  ]);
  assert.match(candidates[0].reason, /flake.*NixOS/i);
  assert.match(candidates[1].reason, /nixpkgs.*NixOS/i);
  assert.equal(candidates[1].recipe.source.attribute, 'hello');
  await assert.rejects(readdir(directory), { code: 'ENOENT' });
  const withoutFlake = await fixture(t, { flake: false });
  assert.deepEqual((await withoutFlake.installer.detect({ githubUrl })).candidates.map(candidate => candidate.recipe.source.type), ['nixpkgs']);
});

test('Detector matches package source URLs and rejects unrelated packages with the same name', async t => {
  const related = await fixture(t, { flake: false, metadata: { homepage: 'https://hello.example', sourceUrl: githubUrl + '/archive/v1.tar.gz' } });
  assert.equal((await related.installer.detect({ githubUrl })).candidates.length, 1);
  const unrelated = await fixture(t, { flake: false, metadata: { homepage: githubUrl + '-other' } });
  assert.deepEqual((await unrelated.installer.detect({ githubUrl })).candidates, []);
});

test('Detect and Plan accept a default flake CLI without meta.mainProgram', async t => {
  const { installer } = await fixture(t, { metadata: { mainProgram: null } });
  const { candidates } = await installer.detect({ githubUrl });
  assert.deepEqual(candidates.map(({ recipe }) => recipe.source.type), ['flake']);
  const plan = await installer.plan({ action: 'install', githubUrl, recipe: candidates[0].recipe });
  assert.equal(plan.version, commit);
});

test('flake candidates remain installable when nixpkgs search or a package evaluation fails', async t => {
  for (const options of [{ searchError: true }, { metadataError: true }]) {
    const { installer, install } = await fixture(t, options);
    const { candidates, warnings } = await installer.detect({ githubUrl });
    assert.deepEqual(candidates.map(candidate => candidate.recipe.source.type), ['flake']);
    assert.match(warnings[0], /nixpkgs|package evaluation/);
    await install();
    assert.equal((await installer.snapshot()).receipts[0].status, 'enabled');
  }
});

test('install pins a flake commit, roots its output in Store and creates a working owned wrapper and Receipt', async t => {
  const { installer, install, directory, home, calls, output } = await fixture(t);
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.kind, 'cli');
  assert.equal(receipt.recipe.backend, 'nix');
  assert.equal(receipt.version, commit);
  assert.equal(receipt.status, 'enabled');
  assert.ok(receipt.storePath.startsWith(path.join(directory, 'store/nix') + path.sep));
  assert.equal(await readlink(receipt.storePath), output);
  const wrapper = receipt.activations.cli.path;
  assert.equal(wrapper, path.join(home, '.local/bin/hello'));
  assert.match(await readFile(wrapper, 'utf8'), /^#!\/bin\/sh\n# managed-by: dotcode\n/m);
  const result = await promisify(execFile)(wrapper, ['one argument', '*', "it's safe"]);
  assert.equal(result.stdout, "one argument\n*\nit's safe\n");
  assert.equal(receipt.needsPath, false);
  const build = calls.find(([program, args]) => program === 'nix' && args[0] === 'build')[1];
  assert.ok(build.includes(`github:example/hello/${commit}#^out`));
  assert.equal(build[build.indexOf('--out-link') + 1], receipt.storePath);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'receipts.json'), 'utf8')).receipts[0].version, commit);
});

test('duplicate PATH executables are reported and a CLI ahead of the wrapper blocks Plan and Execute', async t => {
  const { home, installer, calls } = await fixture(t, { pathEntries: home => [path.join(home, 'first'), path.join(home, '.dotcode/bin'), path.join(home, 'second')] });
  const first = path.join(home, 'first');
  const second = path.join(home, 'second');
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  const request = { action: 'install', githubUrl, recipe };
  await mkdir(first, { recursive: true });
  await mkdir(second);
  const before = path.join(first, 'hello');
  const after = path.join(second, 'hello');
  await writeFile(after, '#!/bin/sh\n# second\n', { mode: 0o755 });
  const plan = await installer.plan(request);
  await writeFile(before, '#!/bin/sh\n# first\n', { mode: 0o755 });

  const { items, warnings } = await installer.unmanaged();
  assert.deepEqual(items.map(item => item.path), [before, after]);
  assert.ok(warnings.some(warning => warning.includes('hello') && warning.includes(before) && warning.includes(after)));
  for (const action of [() => installer.plan(request), () => installer.execute(plan.id)]) {
    await assert.rejects(action, error => error.code === 'CONFLICT' && error.message.includes(before) && /Unmanaged.*PATH.*blocks/.test(error.message));
  }
  assert.equal(calls.some(([, args]) => args[0] === 'build'), false);
  assert.deepEqual((await installer.snapshot()).receipts, []);
  assert.equal(await readFile(before, 'utf8'), '#!/bin/sh\n# first\n');
});

test('a failed Nix update leaves the working wrapper and Receipt in place', async t => {
  let revision = commit;
  const { installer, install } = await fixture(t, {
    revision: () => revision,
    outputFor: (args, root) => path.join(root, 'nix-store', args.some(arg => arg.includes('c'.repeat(40))) ? 'broken' : 'hello-1.0'),
    afterBuild: async ({ output }) => {
      if (output.endsWith('/broken')) await rm(path.join(output, 'bin/hello'));
    },
  });
  await install();
  const [original] = (await installer.snapshot()).receipts;
  const wrapper = original.activations.cli.path;
  const before = await readFile(wrapper, 'utf8');
  revision = 'c'.repeat(40);
  const plan = await installer.plan({ action: 'update', componentId: original.id });
  assert.equal(plan.version, revision);
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_SOURCE' });
  assert.equal(await readFile(wrapper, 'utf8'), before);
  assert.deepEqual((await installer.snapshot()).receipts, [original]);
  assert.deepEqual(await readdir(path.dirname(original.storePath)), [commit]);
});

test('Nix update keeps one rollback version and rollback switches the wrapper without a build', async t => {
  let revision = commit;
  const { installer, install, calls } = await fixture(t, {
    revision: () => revision,
    outputFor: (_, root) => path.join(root, 'nix-store', revision),
  });
  await install();
  const [original] = (await installer.snapshot()).receipts;
  const apply = async action => installer.execute((await installer.plan({ action, componentId: original.id })).id);
  revision = 'b'.repeat(40);
  await apply('update');
  const [second] = (await installer.snapshot()).receipts;
  assert.equal(second.previous.version, commit);
  const alias = path.join(path.dirname(original.activations.cli.path), 'hello-old');
  await symlink(path.join(original.storePath, 'bin/hello'), alias);
  revision = 'c'.repeat(40);
  await apply('update');
  const [third] = (await installer.snapshot()).receipts;
  assert.equal(third.previous.version, second.version);
  assert.deepEqual((await readdir(path.dirname(third.storePath))).sort(), [commit, second.version, third.version]);
  assert.equal((await promisify(execFile)(alias, ['still working'])).stdout, 'still working\n');
  await rm(alias);
  await installer.retryCleanup();
  assert.deepEqual((await readdir(path.dirname(third.storePath))).sort(), [second.version, third.version]);
  assert.ok((await readFile(third.activations.cli.path, 'utf8')).includes(third.storePath.replaceAll("'", "'\\''")));
  calls.length = 0;
  await apply('rollback');
  const [restored] = (await installer.snapshot()).receipts;
  assert.equal(restored.version, second.version);
  assert.ok((await readFile(restored.activations.cli.path, 'utf8')).includes(second.storePath.replaceAll("'", "'\\''")));
  assert.deepEqual(calls, []);
  assert.deepEqual((await readdir(path.dirname(restored.storePath))).sort(), [second.version, third.version]);
  await apply('uninstall');
  assert.deepEqual(await readdir(path.dirname(third.storePath)), []);
});

test('CLI enable and disable only change the wrapper; uninstall removes the out-link and Receipt', async t => {
  const { installer, install, calls, directory, output } = await fixture(t);
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  const wrapper = receipt.activations.cli.path;
  const commands = calls.length;
  const action = async action => installer.execute((await installer.plan({ action, componentId: receipt.id })).id);
  await action('disable');
  assert.equal((await installer.snapshot()).receipts[0].status, 'disabled');
  await assert.rejects(readFile(wrapper), { code: 'ENOENT' });
  assert.equal(await readlink(receipt.storePath), output);
  await action('enable');
  assert.equal((await installer.snapshot()).receipts[0].status, 'enabled');
  assert.match(await readFile(wrapper, 'utf8'), /managed-by: dotcode/);
  assert.equal(calls.length, commands);
  await action('uninstall');
  assert.deepEqual((await installer.snapshot()).receipts, []);
  for (const target of [wrapper, receipt.storePath, path.join(directory, 'receipts.json')]) await assert.rejects(readFile(target), { code: 'ENOENT' });
  assert.match(await readFile(path.join(output, 'bin/hello'), 'utf8'), /printf/);
});

test('fallback wrapper directory and PATH guidance survive restart without moving existing Activations', async t => {
  const { installer, install, directory, home } = await fixture(t, { searchPath: '/usr/bin' });
  await install();
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.activations.cli.path, path.join(home, '.dotcode/bin/hello'));
  assert.equal(receipt.needsPath, true);
  const restarted = createInstaller({ directory, home, searchPath: `${path.join(home, '.local/bin')}:${path.join(home, '.dotcode/bin')}` });
  const [current] = (await restarted.snapshot()).receipts;
  assert.equal(current.activations.cli.path, receipt.activations.cli.path);
  assert.equal(current.needsPath, false);
  await restarted.execute((await restarted.plan({ action: 'disable', componentId: receipt.id })).id);
  await restarted.execute((await restarted.plan({ action: 'enable', componentId: receipt.id })).id);
  assert.match(await readFile(receipt.activations.cli.path, 'utf8'), /managed-by: dotcode/);
});

test('a shared Receipt file keeps the Store and Activation rules for each Kind', async t => {
  const { installer, install, directory, home } = await fixture(t, { skill: true });
  const request = { action: 'install', githubUrl };
  const implicit = await installer.plan(request);
  const explicit = await installer.plan({ ...request, recipe: { backend: 'files' } });
  assert.equal(explicit.componentId, implicit.componentId);
  await assert.rejects(installer.plan({ ...request, recipe: { backend: 'unknown' } }), { code: 'INVALID_INPUT', message: 'Unsupported Backend.' });
  await installer.execute(explicit.id);
  await install();

  const restarted = createInstaller({ directory, home });
  const { receipts: [skill, cli] } = await restarted.snapshot();
  assert.deepEqual([skill.kind, cli.kind], ['skill', 'cli']);
  assert.deepEqual([skill.status, cli.status], ['enabled', 'enabled']);
  assert.notEqual(skill.id, cli.id);
  await restarted.execute((await restarted.plan({ action: 'disable', componentId: skill.id, agent: 'codex' })).id);
  await assert.rejects(readlink(skill.activations.codex.path), { code: 'ENOENT' });
  assert.equal(await readlink(skill.activations.claude.path), skill.storePath);
  assert.match(await readFile(cli.activations.cli.path, 'utf8'), /managed-by: dotcode/);

  const receiptFile = path.join(directory, 'receipts.json');
  const saved = JSON.parse(await readFile(receiptFile, 'utf8'));
  for (const [index, field, value] of [
    [0, 'storePath', cli.storePath],
    [1, 'storePath', skill.storePath],
    [0, 'activations', { ...skill.activations, claude: cli.activations.cli }],
    [1, 'activations', { cli: skill.activations.claude }],
  ]) {
    const corrupt = structuredClone(saved);
    corrupt.receipts[index][field] = value;
    const raw = JSON.stringify(corrupt);
    await writeFile(receiptFile, raw);
    await assert.rejects(restarted.snapshot(), /Invalid stored Receipt/);
    await assert.rejects(restarted.plan({ action: 'uninstall', componentId: saved.receipts[index].id }), /Invalid stored Receipt/);
    assert.equal(await readFile(receiptFile, 'utf8'), raw);
  }
});

test('an MCP Plan installs a detected Nix CLI only after approval and rejects mixed or foreign Recipes', async t => {
  const { installer, home, calls } = await fixture(t, { flake: false });
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  for (const body of [
    { action: 'install', githubUrl, recipe, subpath: '' },
    { action: 'install', githubUrl, recipe: { ...recipe, backend: 'files' } },
    { action: 'install', githubUrl: 'https://github.com/example/other', recipe },
    { action: 'uninstall', recipe },
  ]) await assert.rejects(installer.plan(body, undefined, 'mcp'), { code: 'INVALID_INPUT' });
  const plan = await installer.plan({ action: 'install', githubUrl, recipe }, undefined, 'mcp');
  assert.equal(plan.description, `Install CLI hello from nixpkgs#hello as ${path.join(home, '.local/bin/hello')}.`);
  assert.equal(plan.version, nixpkgsRevision);
  assert.ok(!calls.some(([, args]) => args[0] === 'build'));
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  await installer.execute(plan.id, 'mcp');
  assert.equal((await installer.snapshot()).receipts[0].status, 'enabled');
});

test('nixpkgs install pins its revision and all external commands stay within the Nix and GitHub boundaries', async t => {
  const { installer, install, calls } = await fixture(t, { flake: false });
  await install('nixpkgs');
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.version, nixpkgsRevision);
  assert.equal(receipt.recipe.source.type, 'nixpkgs');
  const builds = calls.filter(([, args]) => args[0] === 'build');
  assert.equal(builds.length, 1);
  assert.ok(builds[0][1].includes(`github:NixOS/nixpkgs/${nixpkgsRevision}#hello^out`));
  for (const [program, args] of calls) {
    assert.ok(['nix', 'gh'].includes(program));
    assert.ok(!args.some(arg => /sudo|configuration\.nix|home-manager|nix-store|--add-root|profile/.test(arg)));
  }
});

test('nixpkgs Plan falls back to a valid pname for a bin output with malformed mainProgram', async t => {
  const { installer, home, calls } = await fixture(t, {
    flake: false,
    outputName: 'bin',
    metadata: { mainProgram: 'bin/hello' },
  });
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  const plan = await installer.plan({ action: 'install', githubUrl, recipe });
  assert.equal(plan.description, 'install hello');
  assert.equal(plan.status, 'pending');
  assert.ok(!calls.some(([, args]) => args[0] === 'build'));
  await installer.execute(plan.id);
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.status, 'enabled');
  assert.equal(receipt.recipe.binary, 'hello');
  assert.equal(receipt.activations.cli.path, path.join(home, '.local/bin/hello'));
});

test('Detector excludes nixpkgs packages with no valid executable name in metadata', async t => {
  const { installer } = await fixture(t, {
    flake: false,
    outputName: 'bin',
    metadata: { mainProgram: 'bin/hello', pname: '../hello' },
  });
  assert.deepEqual((await installer.detect({ githubUrl })).candidates, []);
});

test('packages with a separate bin output build and remove exactly that output link', async t => {
  for (const [type, reference] of [['flake', `github:example/hello/${commit}#`], ['nixpkgs', `github:NixOS/nixpkgs/${nixpkgsRevision}#hello`]]) {
    const { installer, install, calls, directory, output } = await fixture(t, { outputName: 'bin', metadata: { mainProgram: null } });
    await install(type);
    const [receipt] = (await installer.snapshot()).receipts;
    assert.equal(await readlink(receipt.storePath), output);
    const build = calls.find(([, args]) => args[0] === 'build')[1];
    assert.ok(build.includes(`${reference}^bin`));
    await installer.execute((await installer.plan({ action: 'uninstall', componentId: receipt.id })).id);
    assert.deepEqual(await readdir(path.join(directory, 'store/nix', receipt.id)), []);
  }
});

test('occupied wrapper names and symlinked parent folders are conflicts before writes or builds', async t => {
  for (const replacement of ['file', 'directory', 'symlink', 'parent']) {
    const { installer, home, root, directory, calls } = await fixture(t);
    const bin = path.join(home, '.local/bin');
    await mkdir(replacement === 'parent' ? path.dirname(bin) : bin, { recursive: true });
    const target = path.join(bin, 'hello');
    if (replacement === 'file') await writeFile(target, 'user file');
    if (replacement === 'directory') await mkdir(target);
    if (replacement === 'symlink') await symlink(path.join(root, 'missing'), target);
    if (replacement === 'parent') await symlink(root, bin);
    const { candidates } = await installer.detect({ githubUrl });
    await assert.rejects(installer.plan({ action: 'install', githubUrl, recipe: candidates[0].recipe }), { code: 'CONFLICT' });
    assert.ok(!calls.some(([, args]) => args[0] === 'build'));
    await assert.rejects(readdir(directory), { code: 'ENOENT' });
    if (replacement === 'file') assert.equal(await readFile(target, 'utf8'), 'user file');
  }
});

test('replaced wrappers and out-links block mutations while preserving Receipts and foreign paths', async t => {
  for (const replacement of ['file', 'directory', 'symlink', 'out-link']) {
    const { installer, install, directory, root, output } = await fixture(t);
    await install();
    const [receipt] = (await installer.snapshot()).receipts;
    const before = await readFile(path.join(directory, 'receipts.json'), 'utf8');
    const target = replacement === 'out-link' ? receipt.storePath : receipt.activations.cli.path;
    await rm(target);
    if (replacement === 'file') await writeFile(target, '#!/bin/sh\n# managed-by: dotcode\n# someone else\n');
    else if (replacement === 'directory') { await mkdir(target); await writeFile(path.join(target, 'keep'), 'user data'); }
    else await symlink(root, target);
    for (const action of ['enable', 'disable', 'uninstall']) await assert.rejects(installer.plan({ action, componentId: receipt.id }), { code: 'CONFLICT' });
    assert.equal((await installer.snapshot()).receipts[0].status, 'conflict');
    assert.equal(await readFile(path.join(directory, 'receipts.json'), 'utf8'), before);
    assert.match(await readFile(path.join(output, 'bin/hello'), 'utf8'), /printf/);
    if (replacement === 'directory') assert.equal(await readFile(path.join(target, 'keep'), 'utf8'), 'user data');
  }
});

test('wrapper conflicts introduced after planning consume the plan and do not start a build', async t => {
  const { installer, home, directory, calls } = await fixture(t);
  const { candidates } = await installer.detect({ githubUrl });
  const plan = await installer.plan({ action: 'install', githubUrl, recipe: candidates[0].recipe });
  await mkdir(path.join(home, '.local/bin'), { recursive: true });
  await writeFile(path.join(home, '.local/bin/hello'), 'late user file');
  await assert.rejects(installer.execute(plan.id), { code: 'CONFLICT' });
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  assert.ok(!calls.some(([, args]) => args[0] === 'build'));
  await assert.rejects(readdir(directory), { code: 'ENOENT' });
});

test('failed builds, missing binaries and conflicts during build leave no Receipt, wrapper or out-link', async t => {
  for (const failure of ['build', 'binary', 'wrapper']) {
    const { installer, install, home, directory } = await fixture(t, {
      afterBuild: async ({ output, home }) => {
        if (failure === 'build') throw new Error('build failed');
        if (failure === 'binary') await rm(path.join(output, 'bin/hello'));
        if (failure === 'wrapper') { await mkdir(path.join(home, '.local/bin'), { recursive: true }); await writeFile(path.join(home, '.local/bin/hello'), 'user file'); }
      },
    });
    await assert.rejects(install());
    assert.deepEqual((await installer.snapshot()).receipts, []);
    await assert.rejects(readFile(path.join(directory, 'receipts.json')), { code: 'ENOENT' });
    const components = await readdir(path.join(directory, 'store/nix'));
    for (const id of components) assert.deepEqual(await readdir(path.join(directory, 'store/nix', id)), []);
    if (failure === 'wrapper') assert.equal(await readFile(path.join(home, '.local/bin/hello'), 'utf8'), 'user file');
    else await assert.rejects(readFile(path.join(home, '.local/bin/hello')), { code: 'ENOENT' });
  }
});

test('failed builds preserve a foreign symlink substituted for the expected out-link', async t => {
  let target;
  const { installer, install, home } = await fixture(t, {
    afterBuild: async ({ outLink, home }) => {
      target = outLink;
      await rm(outLink);
      await symlink(home, outLink);
      throw new Error('build failed');
    },
  });
  await assert.rejects(install(), { code: 'CONFLICT' });
  assert.equal(await readlink(target), home);
  assert.deepEqual((await installer.snapshot()).receipts, []);
});

test('local models can be attached by approval and referenced files cannot be deleted', async t => {
  const { installer, install, home } = await fixture(t, { serviceCommand: userManager() });
  const models = path.join(home, 'LOCAL-AI-MODELS');
  await mkdir(models, { recursive: true });
  const model = path.join(models, 'example-Q4_K_M.gguf');
  await writeFile(model, 'weights');
  const projector = path.join(models, 'mmproj-example-F16.gguf');
  await writeFile(projector, 'projector');
  await writeFile(path.join(models, 'mmproj-other.gguf'), 'another projector');
  await writeFile(path.join(models, 'plain-Q8_0.gguf'), 'other weights');
  const listed = await installer.listModels();
  assert.equal(listed.models.length, 2);
  assert.equal(listed.models[0].path, model);
  assert.equal(listed.models[0].size, 7);
  assert.equal(listed.models[0].quant, 'Q4_K_M');
  assert.equal(listed.models[0].mmproj.path, projector);
  assert.equal(listed.models[1].mmproj, null);
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  const manual = path.join(models, 'plain-Q8_0.gguf');
  await act(installer, { action: 'create-service', componentId: cli.id, args: ['serve', `--reference=${manual}`] });
  const service = (await installer.snapshot()).receipts.find(item => item.kind === 'service');
  await assert.rejects(installer.plan({ action: 'delete-model', modelPath: manual }), { code: 'CONFLICT' });
  const attach = { action: 'attach-model', componentId: service.id, modelPath: model };
  const alternate = path.join(models, 'mmproj-example-F32.gguf');
  await writeFile(alternate, 'alternate projector');
  await assert.rejects(installer.plan(attach), { code: 'CONFLICT', message: /multiple.*mmproj/i });
  await rm(alternate);
  const proposal = await installer.plan(attach);
  assert.match(proposal.description, /example-Q4_K_M/);
  assert.match(proposal.description, /mmproj-example-F16/);
  assert.deepEqual((await installer.snapshot()).receipts.find(item => item.id === service.id), service);
  await installer.execute(proposal.id);
  const attached = (await installer.snapshot()).receipts.find(item => item.kind === 'service');
  assert.deepEqual(attached.command.slice(1), ['serve', `--reference=${manual}`, '--model', model, '--mmproj', projector]);
  assert.equal(await readFile(model, 'utf8'), 'weights');
  await writeFile(path.join(models, 'mmproj-example-Q4_K_M.gguf'), 'new exact match');
  await assert.rejects(installer.plan({ action: 'delete-model', modelPath: model }), { code: 'CONFLICT' });
  await assert.rejects(installer.plan({ action: 'delete-model', modelPath: projector }), { code: 'CONFLICT' });
  await act(installer, { action: 'uninstall', componentId: service.id });
  const deletion = await installer.plan({ action: 'delete-model', modelPath: model });
  await writeFile(model, 'changed weights');
  await assert.rejects(installer.execute(deletion.id), { code: 'CONFLICT' });
  await act(installer, { action: 'delete-model', modelPath: model });
  await assert.rejects(stat(model), { code: 'ENOENT' });
});


test('model attachment preserves running and disabled service states and rejects changed files', async t => {
  const { installer, install, home } = await fixture(t, { serviceCommand: userManager(), executable: '#!/bin/sh\nfor arg do last=$arg; done\nprintf "%s\\n" "$last"\n' });
  const dir = path.join(home, 'LOCAL-AI-MODELS');
  await mkdir(dir, { recursive: true });
  const model = path.join(dir, 'model-Q8_0.gguf');
  await writeFile(model, 'first');
  await install();
  const [cli] = (await installer.snapshot()).receipts;
  await act(installer, { action: 'create-service', componentId: cli.id, args: ['serve'] });
  const service = (await installer.snapshot()).receipts.find(item => item.kind === 'service');
  await act(installer, { action: 'start', componentId: service.id });
  const stale = await installer.plan({ action: 'attach-model', componentId: service.id, modelPath: model });
  await writeFile(model, 'second');
  await assert.rejects(installer.execute(stale.id), { code: 'CONFLICT' });
  await act(installer, { action: 'attach-model', componentId: service.id, modelPath: model });
  assert.equal((await installer.serviceStatus(service.id)).state, 'active');
  await act(installer, { action: 'disable', componentId: service.id });
  await act(installer, { action: 'attach-model', componentId: service.id, modelPath: model });
  assert.equal((await installer.serviceStatus(service.id)).enabled, false);
});
