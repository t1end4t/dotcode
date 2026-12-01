import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/hello';

async function fixture(t, type = 'npm') {
  const manifest = {
    npm: ['package.json', 'cli.js', JSON.stringify({ name: 'hello', version: '1.2.3', bin: 'cli.js' })],
    pipx: ['pyproject.toml', 'hello.py', '[project]\nname = "hello"\nversion = "1.2.3"\n\n[project.scripts]\nhello = "hello:main"\n'],
    cargo: ['Cargo.toml', 'src/main.rs', '[package]\nname = "hello"\nversion = "1.2.3"\n'],
    go: ['go.mod', 'main.go', 'module github.com/example/hello\n\ngo 1.26\n'],
    github: [],
  }[type];
  const version = ['go', 'github'].includes(type) ? 'v1.2.3' : '1.2.3';
  const packageName = type === 'go' ? 'github.com/example/hello' : type === 'github' ? 'example/hello' : 'hello';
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
    assert.deepEqual(args.slice(0, 3), ['--no-config', 'install-into', `${type}:${packageName}@${version}`]);
    const target = args.at(-1);
    const bin = type === 'github' ? target : path.join(target, 'bin');
    await mkdir(bin, { recursive: true });
    const script = type === 'npm' ? '#!/usr/bin/env node\nconsole.log(process.argv[2]);\n' : '#!/bin/sh\nprintf "%s\\n" "$1"\n';
    await writeFile(path.join(bin, 'hello'), script, { mode: 0o755 });
    return { stdout: '' };
  };
  const fetchRemote = async url => {
    if (url.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
    if (url.includes('/git/trees/')) return Response.json({ tree: manifest.slice(0, 2).map(path => ({ path, type: 'blob', mode: '100644' })) });
    if (url.includes('/contents/')) return Response.json({ content: Buffer.from(manifest[2]).toString('base64') });
    if (url.includes('proxy.golang.org')) return Response.json({ Version: version });
    if (url.endsWith('/releases/latest')) return ['go', 'github'].includes(type) ? Response.json({ tag_name: version, assets: type === 'github' ? [{ name: 'hello-linux-' + (process.arch === 'arm64' ? 'aarch64' : 'x86_64') + '-musl.tar.gz' }] : [] }) : new Response(null, { status: 404 });
    return Response.json({ topics: [] });
  };
  const options = { directory, home, searchPath: '', run, fetchRemote, nixRoots: [toolchain], env: { GITHUB_TOKEN: 'fixture-secret' } };
  return { directory, calls, options, version, installer: createInstaller(options) };
}

for (const type of ['npm', 'pipx', 'cargo', 'go', 'github']) test(`${type} Recipe installs only after approval and its wrapper runs with Component Requirements`, async t => {
  const { directory, calls, options, version, installer } = await fixture(t, type);
  const { candidates: [candidate] } = await installer.detect({ githubUrl });
  assert.equal(candidate?.recipe.backend, 'mise');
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
  assert.doesNotMatch(await readFile(wrapper, 'utf8'), /shims/);
  for (const action of ['disable', 'enable', 'uninstall']) {
    await restarted.execute((await restarted.plan({ action, componentId: receipt.id })).id);
  }
  assert.deepEqual((await restarted.snapshot()).receipts, []);
  for (const target of [wrapper, receipt.storePath]) await assert.rejects(stat(target), { code: 'ENOENT' });
});
