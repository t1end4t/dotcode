import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { watch } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/hello';
const commit = 'a'.repeat(40);
const nixpkgsRevision = 'b'.repeat(40);

async function fixture(t, options = {}) {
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
      return { stdout: JSON.stringify({ homepage: githubUrl, mainProgram: 'hello', pname: 'hello', outputName: options.outputName ?? 'out', outputPath: output, ...options.metadata }) };
    }
    if (args[0] === 'build') {
      await mkdir(path.join(output, 'bin'), { recursive: true });
      await writeFile(path.join(output, 'bin/hello'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o755 });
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
    const { candidates } = await installer.detect({ githubUrl });
    const recipe = candidates.find(candidate => candidate.recipe.source.type === type).recipe;
    return installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  };
  return { root, home, directory, output: initialOutput, calls, installer, install };
}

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
