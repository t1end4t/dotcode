import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/hello';

async function fixture(t, type = 'npm', { publish = (_url, data) => Response.json(data), prebuilt = true } = {}) {
  const manifest = {
    npm: ['package.json', 'cli.js', JSON.stringify({ name: 'hello', version: '1.2.3', bin: 'cli.js' })],
    pipx: ['pyproject.toml', 'hello.py', '[project]\nname = "hello"\nversion = "1.2.3"\n\n[project.scripts]\nhello = "hello:main"\n'],
    cargo: ['Cargo.toml', 'src/main.rs', '[package]\nname = "hello"\nversion = "1.2.3"\n'],
    go: ['go.mod', 'main.go', 'module github.com/example/hello\n\ngo 1.26\n'],
    github: [],
  }[type];
  const backendType = type === 'go' ? 'github' : type;
  const version = backendType === 'github' ? 'v1.2.3' : '1.2.3';
  const packageName = backendType === 'github' ? 'example/hello' : 'hello';
  const command = type === 'github' ? 'hi' : 'hello';
  const root = await mkdtemp(path.join(tmpdir(), "dotcode-mise-'"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data');
  const home = path.join(root, 'home');
  const toolchain = path.join(root, 'toolchain');
  await mkdir(path.join(toolchain, 'bin'), { recursive: true });
  await symlink(process.execPath, path.join(toolchain, 'bin/node'));
  const calls = [];
  const run = async (file, args, options) => {
    if (file === 'nix' && args[0] === 'search') return { stdout: '{}' };
    calls.push([file, args, options]);
    if (file === 'nix' && args[0] === 'build') {
      if (args.includes('--out-link')) await symlink(toolchain, args.at(-1));
      return { stdout: toolchain + '\n' };
    }
    assert.equal(file, path.join(toolchain, 'bin/mise'));
    assert.deepEqual(args.slice(0, 3), ['--no-config', 'install-into', `${backendType}:${packageName}@${version}`]);
    const target = args.at(-1);
    const bin = backendType === 'github' ? path.join(target, 'release', 'nested', 'bin') : path.join(target, 'bin');
    await mkdir(bin, { recursive: true });
    const script = type === 'npm' ? '#!/usr/bin/env node\nconsole.log(process.argv[2]);\n' : '#!/bin/sh\nprintf "%s\\n" "$1"\n';
    await writeFile(path.join(bin, command), script, { mode: 0o755 });
    return { stdout: '' };
  };
  const registry = {
    npm: ['https://registry.npmjs.org/hello/1.2.3', { name: 'hello', version, repository: { url: `git+${githubUrl}.git` }, bin: { hello: 'cli.js' }, dist: { tarball: 'https://registry.npmjs.org/hello/-/hello-1.2.3.tgz' } }],
    pipx: ['https://pypi.org/pypi/hello/1.2.3/json', { info: { name: 'hello', version, project_urls: { Source: githubUrl } }, urls: [{ yanked: false, packagetype: 'bdist_wheel' }] }],
    cargo: ['https://crates.io/api/v1/crates/hello/1.2.3', { version: { crate: 'hello', num: version, yanked: false, repository: githubUrl, bin_names: ['hello'] } }],
  }[type];
  const fetchRemote = async (url, { headers }) => {
    if (url === registry?.[0]) {
      assert.equal(headers.authorization, undefined);
      return publish(url, registry[1]);
    }
    assert.equal(new URL(url).origin, 'https://api.github.com');
    if (url.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
    if (url.includes('/git/trees/')) return Response.json({ tree: manifest.slice(0, 2).map(path => ({ path, type: 'blob', mode: '100644' })) });
    if (url.includes('/contents/')) return Response.json({ content: Buffer.from(manifest[2]).toString('base64') });
    if (url.endsWith('/releases/latest')) {
      if (['cargo', 'github', 'go'].includes(type)) return Response.json({ tag_name: 'v1.2.3', assets: prebuilt ? [
        { name: `${command}_1.2.3_linux_${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz` },
      ] : [] });
      return new Response(null, { status: 404 });
    }
    return Response.json({ topics: [] });
  };
  const options = { directory, home, searchPath: '', run, fetchRemote, nixRoots: [toolchain], env: { GITHUB_TOKEN: 'fixture-secret' } };
  return { directory, calls, options, version, installer: createInstaller(options) };
}

for (const type of ['npm', 'pipx', 'cargo', 'github', 'go']) test(`${type === 'go' ? 'Go CLI from a prebuilt release' : `${type} Recipe`} installs only after approval and runs through its wrapper`, async t => {
  const { directory, calls, options, version, installer } = await fixture(t, type);
  const { candidates: [candidate, ...alternatives] } = await installer.detect({ githubUrl });
  assert.equal(candidate?.recipe.backend, 'mise');
  assert.equal(candidate.recipe.source.type, type === 'go' ? 'github' : type);
  if (type === 'go') {
    assert.deepEqual(alternatives, []);
    assert.deepEqual(candidate.recipe.requirements, []);
  }
  assert.equal(candidate.recipe.binary, type === 'github' ? 'hi' : 'hello');
  const plan = await installer.plan({ action: 'install', githubUrl, recipe: candidate.recipe });
  assert.equal(plan.version, version);
  assert.equal(calls.length, 0);
  await assert.rejects(stat(directory), { code: 'ENOENT' });
  await installer.execute(plan.id);
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  const restarted = createInstaller(options);
  const [receipt] = (await restarted.snapshot()).receipts;
  assert.equal(receipt.status, 'enabled');
  assert.equal(receipt.version, version);
  const wrapper = receipt.activations.cli.path;
  assert.equal((await promisify(execFile)(wrapper, ["one '*' argument"], { env: { PATH: '' } })).stdout, "one '*' argument\n");
  const { env } = calls.find(([file]) => file.endsWith('/mise'))[2];
  for (const key of ['MISE_DATA_DIR', 'MISE_CONFIG_DIR', 'MISE_CACHE_DIR']) assert.ok(env[key].startsWith(directory + path.sep));
  assert.equal(env.GITHUB_TOKEN, undefined);
  if (type === 'cargo') {
    assert.deepEqual(receipt.recipe.requirements, ['cargo-binstall']);
    assert.equal(env.MISE_CARGO_BINSTALL_ONLY, '1');
    assert.equal(env.BINSTALL_STRATEGIES, 'crate-meta-data');
  }
  assert.doesNotMatch(await readFile(wrapper, 'utf8'), /shims/);
  for (const action of ['disable', 'enable', 'uninstall']) {
    await restarted.execute((await restarted.plan({ action, componentId: receipt.id })).id);
  }
  assert.deepEqual((await restarted.snapshot()).receipts, []);
  for (const target of [wrapper, receipt.storePath]) await assert.rejects(stat(target), { code: 'ENOENT' });
});

test('registry recipes require the same published repository, version and executable', async t => {
  for (const type of ['npm', 'pipx', 'cargo']) await t.test(type, async t => {
    let scenario = 'verified';
    const { installer, calls } = await fixture(t, type, {
      publish(_url, data) {
        if (scenario === 'unpublished') return new Response(null, { status: 404 });
        if (scenario === 'unavailable') return new Response(null, { status: 503 });
        if (scenario === 'other repository') data = JSON.parse(JSON.stringify(data).replaceAll(githubUrl, 'https://github.com/someone/else'));
        if (scenario === 'not installable') {
          if (type === 'npm') data = { ...data, bin: { other: 'cli.js' } };
          if (type === 'pipx') data = { ...data, urls: [{ yanked: true, packagetype: 'bdist_wheel' }] };
          if (type === 'cargo') data = { version: { ...data.version, yanked: true } };
        }
        return Response.json(data);
      },
    });
    const detected = await installer.detect({ githubUrl });
    const recipe = detected.candidates.find(candidate => candidate.recipe.source.type === type).recipe;
    for (scenario of ['unpublished', 'unavailable', 'other repository', 'not installable']) {
      const { candidates, warnings } = await installer.detect({ githubUrl });
      assert.ok(!candidates.some(candidate => candidate.recipe.source.type === type), scenario);
      if (scenario === 'unavailable') assert.match(warnings.join(' '), /Could not verify/);
      await assert.rejects(installer.plan({ action: 'install', githubUrl, recipe }), { code: 'INVALID_INPUT' });
    }
    assert.deepEqual(calls, []);
  });
});

test('a Go module without a prebuilt release does not offer a source build', async t => {
  const { installer, calls } = await fixture(t, 'go', { prebuilt: false });
  assert.deepEqual((await installer.detect({ githubUrl })).candidates, []);
  await assert.rejects(installer.plan({ action: 'install', githubUrl, recipe: {
    backend: 'mise', source: { githubUrl, ref: 'HEAD', subpath: '', type: 'go', package: 'github.com/example/hello' },
    version: 'v1.2.3', binary: 'hello', requirements: ['go'],
  } }), { code: 'INVALID_INPUT' });
  assert.deepEqual(calls, []);
});
