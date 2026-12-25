import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/hello';

async function fixture(t, type = 'npm', { publish = (_url, data) => Response.json(data), prebuilt = true, assets, releaseTag, interpreter, nested = false, machine = { platform: 'linux', arch: process.arch, libc: 'glibc', acceleration: {} } } = {}) {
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
  const archive = `${command}_1.2.3_linux_${process.arch === 'arm64' ? 'arm64' : 'amd64'}.tar.gz`;
  const root = await mkdtemp(path.join(tmpdir(), "dotcode-mise-'"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = path.join(root, 'data');
  const home = path.join(root, 'home');
  const toolchain = path.join(root, 'toolchain');
  await mkdir(path.join(toolchain, 'bin'), { recursive: true });
  await symlink(process.execPath, path.join(toolchain, 'bin/node'));
  const calls = [];
  let publishedVersion = releaseTag ?? version;
  let publishedAsset = assets?.[1] ?? archive;
  let installedVersion = publishedVersion;
  let update = false, broken = false;
  const run = async (file, args, options) => {
    if (file === 'nix' && args[0] === 'search') return { stdout: '{}' };
    calls.push([file, args, options]);
    if (file === 'nix' && args[0] === 'build') {
      if (args.includes('--out-link')) await symlink(toolchain, args.at(-1));
      if (args[1].endsWith('#nix-alien')) await writeFile(path.join(toolchain, 'bin/nix-alien'),
        '#!/bin/sh\n[ "$2" = -- ] || exit 1\nshift 2\nprintf "nix-alien: %s\\n" "$1"\n', { mode: 0o755 });
      return { stdout: toolchain + '\n' };
    }
    assert.equal(file, path.join(toolchain, 'bin/mise'));
    if (args[1] === 'latest') {
      assert.deepEqual(args, ['--no-config', 'latest', `${backendType}:${packageName}`]);
      assert.equal(options.env.GITHUB_TOKEN, undefined);
      assert.equal(options.env.PATH.split(':')[0], path.join(toolchain, 'bin'));
      return { stdout: publishedVersion + '\n' };
    }
    const pinned = backendType === 'github' ? `[platforms_linux_${process.arch}_url=${githubUrl}/releases/download/${installedVersion}/${publishedAsset},version_prefix=""]` : '';
    assert.deepEqual(args.slice(0, 3), ['--no-config', 'install-into', `${backendType}:${packageName}${pinned}@${installedVersion}`]);
    if (broken) return { stdout: '' };
    const target = args.at(-1);
    const bin = backendType === 'github' ? path.join(target, 'release', 'nested', 'bin') : path.join(target, 'bin');
    await mkdir(bin, { recursive: true });
    const script = type === 'npm' ? '#!/usr/bin/env node\nconsole.log(process.argv[2]);\n' : '#!/bin/sh\nprintf "%s\\n" "$1"\n';
    let program = script;
    if (interpreter) {
      // Minimal ELF64 header and PT_INTERP; it is inspected but never executed by the test.
      const loader = Buffer.from(interpreter + '\0');
      program = Buffer.alloc(120 + loader.length);
      program.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
      program.writeBigUInt64LE(64n, 32);
      program.writeUInt16LE(64, 52);
      program.writeUInt16LE(56, 54);
      program.writeUInt16LE(1, 56);
      program.writeUInt32LE(3, 64);
      program.writeBigUInt64LE(120n, 72);
      program.writeBigUInt64LE(BigInt(loader.length), 96);
      loader.copy(program, 120);
    }
    await writeFile(path.join(bin, command), program, { mode: 0o755 });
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
    if (update && registry && url === registry[0].replace(version, publishedVersion)) {
      assert.equal(headers.authorization, undefined);
      return publish(url, { ...registry[1], version: publishedVersion });
    }
    if (nested && url.includes('/compare/')) {
      assert.ok(url.endsWith(`${'b'.repeat(40)}...${update ? 'HEAD' : 'a'.repeat(40)}`));
      return Response.json({ status: 'ahead', merge_base_commit: { sha: 'b'.repeat(40) } });
    }
    if (update) {
      assert.equal(url, `https://api.github.com/repos/example/hello/releases/latest`);
      assert.equal(backendType, 'github');
      return Response.json({ tag_name: publishedVersion, assets: [{ name: publishedAsset }] });
    }
    assert.equal(new URL(url).origin, 'https://api.github.com');
    if (url.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
    if (url.includes('/git/trees/')) {
      const paths = nested ? ['package.json', 'cli/package.json', 'cli/cli.js'] : manifest.slice(0, 2);
      return Response.json({ tree: paths.map(path => ({ path, type: 'blob', mode: '100644' })) });
    }
    if (url.includes('/contents/')) {
      const contents = nested && url.includes('/contents/package.json') ? '{"name":"hello-app","private":true}' : manifest[2];
      return Response.json({ content: Buffer.from(contents).toString('base64') });
    }
    if (url.endsWith('/releases/latest')) {
      if (assets) return Response.json({ tag_name: releaseTag ?? 'v1.2.3', assets: assets.map(name => ({ name })) });
      if (['cargo', 'github', 'go'].includes(type)) return Response.json({ tag_name: 'v1.2.3', assets: prebuilt ? [
        { name: archive },
      ] : [] });
      return new Response(null, { status: 404 });
    }
    return Response.json({ topics: [] });
  };
  const options = { directory, home, searchPath: '', run, fetchRemote, readMachine: async () => machine, nixRoots: [toolchain], getGithubToken: async () => 'fixture-secret', env: { GITHUB_TOKEN: 'fixture-secret' } };
  const release = (next, { fail = false } = {}) => {
    update = true;
    publishedAsset = archive.replace('1.2.3', next.replace(/^v/, ''));
    installedVersion = publishedVersion = next;
    broken = fail;
  };
  return { directory, calls, options, version, release, installer: createInstaller(options) };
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
  const outcome = await installer.execute(plan.id);
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  const restarted = createInstaller(options);
  const [receipt] = (await restarted.snapshot()).receipts;
  assert.equal(receipt.status, 'enabled');
  assert.equal(receipt.version, version);
  const wrapper = receipt.activations.cli.path;
  assert.deepEqual(outcome.installed, [{ name: candidate.recipe.binary, version, cli: { backend: 'mise', path: wrapper } }]);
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

test('a published cli/ npm package installs alongside the existing CLI, updates and rolls back using its Receipt', async t => {
  const { options, release } = await fixture(t, 'npm', { nested: true, publish: (_url, data) => {
    delete data.repository;
    return Response.json({ ...data, gitHead: 'b'.repeat(40), dist: { ...data.dist, integrity: 'sha512-fixture=' } });
  } });
  const old = path.join(options.home, 'legacy/bin');
  const localBin = path.join(options.home, '.local/bin');
  await mkdir(old, { recursive: true });
  await mkdir(localBin, { recursive: true });
  await writeFile(path.join(old, 'hello'), '#!/bin/sh\n', { mode: 0o755 });
  const installer = createInstaller({ ...options, searchPath: `${old}:${localBin}` });
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  assert.equal(recipe.source.package, 'hello');
  await assert.rejects(installer.plan({ action: 'install', githubUrl, recipe }), { code: 'CONFLICT' });
  const install = await installer.plan({ action: 'install', githubUrl, recipe, sideBySide: true });
  assert.match(install.description, /existing CLI, PATH order and running services stay unchanged/);
  await installer.execute(install.id);
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.version, '1.2.3');
  assert.equal(receipt.sideBySide, true);
  assert.equal(receipt.needsPath, false);
  assert.ok(receipt.activations.cli.path.startsWith(path.join(options.directory, 'bin') + path.sep));
  release('1.2.4');
  await installer.execute((await installer.plan({ action: 'update', componentId: receipt.id })).id);
  const [updated] = (await installer.snapshot()).receipts;
  assert.equal(updated.version, '1.2.4');
  assert.equal(updated.activations.cli.path, receipt.activations.cli.path);
  await installer.execute((await installer.plan({ action: 'rollback', componentId: receipt.id })).id);
  assert.equal((await installer.snapshot()).receipts[0].version, '1.2.3');
  assert.equal(await readFile(path.join(old, 'hello'), 'utf8'), '#!/bin/sh\n');
});

for (const type of ['npm', 'github']) test(`mise ${type} updates from its own source and rolls back without reinstalling`, async t => {
  const { installer, options, release, calls } = await fixture(t, type);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const current = async () => (await createInstaller(options).snapshot()).receipts[0];
  const first = await current();
  const wrapper = first.activations.cli.path;
  const original = await readFile(wrapper, 'utf8');
  const plan = action => installer.plan({ action, componentId: first.id });
  const apply = async action => installer.execute((await plan(action)).id);
  const tag = major => `${type === 'github' ? 'v' : ''}${major}.0.0`;

  release(tag(2), { fail: true });
  const update = await plan('update');
  assert.equal(update.version, tag(2));
  assert.equal(calls.filter(([, args]) => args[1] === 'install-into').length, 1);
  await assert.rejects(installer.execute(update.id), { code: 'INVALID_SOURCE', message: /executable CLI/ });
  assert.deepEqual(await current(), first);
  assert.equal(await readFile(wrapper, 'utf8'), original);

  release(tag(2));
  await apply('update');
  const second = await current();
  assert.equal(second.version, tag(2));
  if (type === 'github') assert.deepEqual(second.recipe, { ...first.recipe, version: 'v2.0.0',
    source: { ...first.recipe.source, asset: first.recipe.source.asset.replace('1.2.3', '2.0.0') } });
  release(tag(3));
  await apply('update');
  assert.equal((await current()).previous.version, tag(2));
  await assert.rejects(stat(first.storePath), { code: 'ENOENT' });
  if (type === 'npm') assert.ok((await stat(path.join(second.storePath, 'requirements/nodejs'))).isDirectory());

  await apply('pin');
  const beforeRollback = calls.length;
  await assert.rejects(plan('update'), { code: 'PINNED' });
  await apply('rollback');
  assert.equal(calls.length, beforeRollback);
  const rolledBack = await current();
  assert.equal(rolledBack.version, tag(2));
  assert.equal(rolledBack.pinnedVersion, tag(2));
  assert.ok((await readFile(wrapper, 'utf8')).includes(second.storePath.replaceAll("'", "'\\''")));
});

test('a legacy GitHub mise Receipt can update to a pinned asset and roll back', async t => {
  const { installer, directory, release } = await fixture(t, 'github');
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const file = path.join(directory, 'receipts.json');
  const saved = JSON.parse(await readFile(file, 'utf8'));
  const [first] = saved.receipts;
  delete first.recipe.source.asset;
  delete first.recipe.variant;
  await writeFile(file, JSON.stringify(saved));

  const apply = async action => installer.execute((await installer.plan({ action, componentId: first.id })).id);
  release('v2.0.0');
  await apply('update');
  assert.match((await installer.snapshot()).receipts[0].recipe.source.asset, /^hi_2\.0\.0_linux_/);
  await apply('rollback');
  assert.equal((await installer.snapshot()).receipts[0].version, first.version);
});

test('Detector offers CPU and supported GPU builds and explains excluded release assets', async t => {
  const { installer } = await fixture(t, 'github', {
    machine: { platform: 'linux', arch: 'x64', libc: 'glibc', acceleration: { vulkan: true, cuda: '12.8' } },
    releaseTag: 'b4200', assets: [
      'llama-b4200-bin-ubuntu-cuda-13.0-x64.tar.gz', 'llama-b4200-bin-ubuntu-cuda-12.8-x64.tar.gz',
      'llama-b4200-bin-ubuntu-vulkan-x64.tar.gz', 'llama-b4200-bin-ubuntu-x64.tar.gz',
      'llama-b4200-bin-ubuntu-rocm-x64.tar.gz', 'llama-b4200-bin-ubuntu-arm64.tar.gz',
      'llama-b4200-bin-win-x64.zip', 'llama-b4200-bin-linux-amd64-musl.tar.gz',
      'cudart-llama-b4200-bin-ubuntu-cuda-12.7-x64.tar.gz',
    ],
  });
  const { candidates, excludedAssets } = await installer.detect({ githubUrl });
  assert.deepEqual(candidates.map(({ recipe }) => [recipe.version, recipe.binary, recipe.variant, recipe.source.asset]), [
    ['b4200', 'llama', 'cpu', 'llama-b4200-bin-ubuntu-x64.tar.gz'],
    ['b4200', 'llama', 'cuda', 'llama-b4200-bin-ubuntu-cuda-12.8-x64.tar.gz'],
    ['b4200', 'llama', 'vulkan', 'llama-b4200-bin-ubuntu-vulkan-x64.tar.gz'],
  ]);
  const reasons = Object.fromEntries(excludedAssets.map(({ asset, reason }) => [asset, reason]));
  assert.match(reasons['llama-b4200-bin-ubuntu-cuda-13.0-x64.tar.gz'], /CUDA.*12\.8/);
  assert.match(reasons['llama-b4200-bin-ubuntu-rocm-x64.tar.gz'], /ROCm/i);
  assert.match(reasons['llama-b4200-bin-ubuntu-arm64.tar.gz'], /architecture/i);
  assert.match(reasons['llama-b4200-bin-win-x64.zip'], /OS/i);
  assert.match(reasons['llama-b4200-bin-linux-amd64-musl.tar.gz'], /libc/i);
  assert.match(reasons['cudart-llama-b4200-bin-ubuntu-cuda-12.7-x64.tar.gz'], /runtime/i);
});

test('Detector accepts an x86-64 release only when the required CPU level is available', async t => {
  const baseline = 'hi-v1.2.3-linux-x86-64.tar.gz';
  const optimized = 'hi-v1.2.3-linux-x86-64-v3.tar.gz';
  const machine = { platform: 'linux', arch: 'x64', libc: 'glibc', cpu: [], acceleration: {} };
  const { installer } = await fixture(t, 'github', { machine, assets: [baseline, optimized] });

  const { candidates, excludedAssets } = await installer.detect({ githubUrl });
  assert.deepEqual(candidates.map(({ recipe }) => recipe.source.asset), [baseline]);
  assert.equal(excludedAssets.length, 1);
  assert.equal(excludedAssets[0].asset, optimized);
  assert.match(excludedAssets[0].reason, /CPU requirements.*x86-64-v3/);

  machine.cpu.push('x86-64-v3');
  const capable = await installer.detect({ githubUrl });
  assert.deepEqual(new Set(capable.candidates.map(({ recipe }) => recipe.source.asset)), new Set([baseline, optimized]));
  assert.deepEqual(capable.excludedAssets, []);
});

test('Detector does not offer unsupported Ollama add-ons or JetPack builds as standalone tools', async t => {
  const cpu = 'ollama-linux-arm64.tar.zst';
  const rocm = 'ollama-linux-arm64-rocm.tar.zst';
  const jetpack = 'ollama-linux-arm64-jetpack6.tar.zst';
  const { installer } = await fixture(t, 'github', {
    machine: { platform: 'linux', arch: 'arm64', libc: 'glibc', acceleration: { rocm: true } },
    assets: [cpu, rocm, jetpack],
  });
  const { candidates, excludedAssets } = await installer.detect({ githubUrl: 'https://github.com/ollama/ollama' });
  assert.deepEqual(candidates.map(({ recipe }) => recipe.source.asset), [cpu]);
  const reasons = Object.fromEntries(excludedAssets.map(({ asset, reason }) => [asset, reason]));
  assert.match(reasons[rocm], /add-on/i);
  assert.match(reasons[jetpack], /acceleration requirements.*not supported/i);
});

test('Detector excludes a llama.cpp CUDA build that needs a separate runtime archive', async t => {
  const binary = 'llama-b4200-bin-ubuntu-cuda-12.8-x64.tar.gz';
  const companion = `cudart-${binary}`;
  const { installer } = await fixture(t, 'github', {
    machine: { platform: 'linux', arch: 'x64', libc: 'glibc', acceleration: { cuda: '12.8' } },
    releaseTag: 'b4200', assets: [binary, companion],
  });
  const { candidates, excludedAssets } = await installer.detect({ githubUrl: 'https://github.com/ggml-org/llama.cpp' });
  assert.deepEqual(candidates, []);
  assert.match(excludedAssets.find(({ asset }) => asset === binary)?.reason ?? '', /separate CUDA runtime archive/);
});

test('Detector finds tagged llama.cpp binaries when the stable release contains only a nightly pointer', async () => {
  const githubUrl = 'https://github.com/ggml-org/llama.cpp';
  const { detect } = createInstaller({
    readMachine: async () => ({ platform: 'linux', arch: 'x64', libc: 'glibc', acceleration: {} }),
    env: { GITHUB_TOKEN: 'fixture-secret' }, run: async () => ({ stdout: '{}' }),
    fetchRemote: async url => {
      const { pathname, search } = new URL(url);
      if (pathname.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
      if (pathname.includes('/git/trees/')) return Response.json({ tree: [] });
      if (pathname.endsWith('/releases/latest')) return Response.json({ tag_name: 'v1.1.1', assets: [{ name: 'nightly-tag.txt' }] });
      if (pathname.endsWith('/releases') && search === '?per_page=5') return Response.json([
        { tag_name: 'b4201', draft: true, assets: [{ name: 'llama-b4201-bin-ubuntu-x64.tar.gz' }] },
        { tag_name: 'b4200', prerelease: true, assets: [{ name: 'llama-b4200-bin-ubuntu-x64.tar.gz' }] },
      ]);
      return Response.json({});
    },
  });
  const [{ recipe }] = (await detect({ githubUrl })).candidates;
  assert.equal(recipe.version, 'b4200');
  assert.equal(recipe.binary, 'llama-cli');
  assert.equal(recipe.source.asset, 'llama-b4200-bin-ubuntu-x64.tar.gz');
});

test('Plan approval installs the exact selected asset and the Receipt preserves it', async t => {
  const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
  const asset = `hi-b4200-ubuntu-vulkan-${arch}.tar.gz`;
  const { installer, options, calls } = await fixture(t, 'github', {
    machine: { platform: 'linux', arch: process.arch, libc: 'glibc', acceleration: { vulkan: true } },
    releaseTag: 'b4200', assets: [`hi-b4200-ubuntu-${arch}.tar.gz`, asset, `hi-b4200-ubuntu-rocm-${arch}.tar.gz`],
  });
  const { candidates } = await installer.detect({ githubUrl });
  const recipe = candidates.find(({ recipe }) => recipe.variant === 'vulkan').recipe;
  const forged = { ...recipe, source: { ...recipe.source, asset: `hi-b4200-ubuntu-rocm-${arch}.tar.gz` }, variant: 'rocm' };
  await assert.rejects(installer.plan({ action: 'install', githubUrl, recipe: forged }), { code: 'INVALID_INPUT' });
  const plan = await installer.plan({ action: 'install', githubUrl, recipe });
  assert.deepEqual(plan.variant, { name: 'vulkan', asset });
  assert.match(plan.description, /Vulkan.*hi-b4200-ubuntu-vulkan/);
  assert.deepEqual(calls, []);
  await installer.execute(plan.id);
  const [receipt] = (await createInstaller(options).snapshot()).receipts;
  assert.equal(receipt.status, 'enabled');
  assert.equal(receipt.recipe.source.asset, asset);
  assert.equal(receipt.recipe.variant, 'vulkan');
});

test('NixOS wrappers use nix-alien only for release executables that need a foreign loader', async t => {
  const foreign = process.arch === 'arm64' ? '/lib/ld-linux-aarch64.so.1' : '/lib64/ld-linux-x86-64.so.2';
  for (const [label, nixLd, interpreter, needsAlien] of [
    ['foreign ELF without nix-ld', false, foreign, true],
    ['foreign ELF with nix-ld', true, foreign, false],
    ['foreign ELF whose loader is not handled by nix-ld', true, '/opt/toolchain/lib/ld.so', true],
    ['already patched ELF', false, '/nix/store/example-glibc/lib/ld.so', false],
    ['script', false, undefined, false],
  ]) await t.test(label, async t => {
    const { installer, options, calls } = await fixture(t, 'github', {
      interpreter, machine: { platform: 'linux', arch: process.arch, libc: 'glibc', nixos: true, nixLd, acceleration: {} },
    });
    const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
    const plan = await installer.plan({ action: 'install', githubUrl, recipe });
    assert.deepEqual(calls, []);
    await installer.execute(plan.id);
    const restarted = createInstaller(options);
    const [receipt] = (await restarted.snapshot()).receipts;
    assert.equal(receipt.status, 'enabled');
    const wrapper = receipt.activations.cli.path;
    const text = await readFile(wrapper, 'utf8');
    assert.equal(text.includes('/requirements/nix-alien/bin/nix-alien'), needsAlien);
    assert.equal(calls.some(([, args]) => args[1]?.endsWith('#nix-alien')), needsAlien);
    if (needsAlien) {
      assert.equal((await promisify(execFile)(wrapper, ['two words'])).stdout, 'nix-alien: two words\n');
      const requirementLink = path.join(receipt.storePath, 'requirements/nix-alien');
      assert.ok((await stat(requirementLink)).isDirectory());
      await restarted.execute((await restarted.plan({ action: 'uninstall', componentId: receipt.id })).id);
      await assert.rejects(stat(requirementLink), { code: 'ENOENT' });
    } else if (nixLd) assert.match(text, /NIX_LD_LIBRARY_PATH/);
  });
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
