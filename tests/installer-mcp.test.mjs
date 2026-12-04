import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/demo-mcp';
const version = '1.2.3';
const configText = '# Keep this comment\nmodel = "example" # keep inline\n\n[mcp_servers.mine]\ncommand = "/bin/true" # mine\n';

async function fixture(t, { agent = 'codex', runner = 'npx', cli } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-mcp-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const directory = path.join(root, 'data');
  const nixRoot = path.join(root, 'nix-store');
  const toolchain = path.join(nixRoot, 'toolchain');
  const bin = path.join(root, 'bin');
  const config = path.join(home, agent === 'codex' ? '.codex/config.toml' : '.claude.json');
  await mkdir(path.dirname(config), { recursive: true });
  await mkdir(path.join(toolchain, 'bin'), { recursive: true });
  await mkdir(bin);
  const original = agent === 'codex' ? configText : '{\n  "mcpServers": {"mine": {"type":"stdio","command":"/bin/true"}},\n  "keep": 9007199254740993\n}\n';
  await writeFile(config, original, { mode: 0o640 });
  const npmConfigCheck = runner === 'npx' ? '[ "$npm_config_userconfig" != "$npm_config_globalconfig" ] || exit 42\n' : '';
  await writeFile(path.join(toolchain, 'bin', runner), `#!/bin/sh\n${npmConfigCheck}printf "%s\\n" "$@"\n`, { mode: 0o755 });
  for (const name of ['python3', 'node']) await writeFile(path.join(toolchain, 'bin', name), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  if (cli) await writeFile(path.join(bin, agent), '', { mode: 0o755 });
  const calls = [];
  const run = async (file, args, options) => {
    if (file === 'nix' && args[0] === 'search') return { stdout: '{}' };
    calls.push([file, args]);
    if (file === 'nix' && args[0] === 'build') await symlink(toolchain, args.at(-1));
    else {
      assert.equal(file, path.join(bin, agent));
      assert.ok(cli);
      await cli(args, options);
    }
    return { stdout: '' };
  };
  const npm = runner === 'npx';
  const manifest = npm ? 'package.json' : 'pyproject.toml';
  const metadata = { name: 'demo-mcp', version, bin: 'server.js', repository: githubUrl, dist: { tarball: 'https://registry.npmjs.org/demo-mcp/-/demo-mcp-1.2.3.tgz' } };
  const fetchRemote = async url => {
    if (url === `https://registry.npmjs.org/demo-mcp/${version}`) return Response.json(metadata);
    if (url === `https://pypi.org/pypi/demo-mcp/${version}/json`) return Response.json({ info: { name: 'demo-mcp', version, project_urls: { Source: githubUrl } }, urls: [{ yanked: false, packagetype: 'bdist_wheel' }] });
    if (url.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
    if (url.includes('/git/trees/')) return Response.json({ tree: [manifest, 'server.js'].map(path => ({ path, type: 'blob', mode: '100644' })) });
    if (url.includes(`/contents/${manifest}`)) {
      const text = npm ? JSON.stringify(metadata) : '[project]\nname = "demo-mcp"\nversion = "1.2.3"\n[project.scripts]\ndemo-mcp = "demo:main"\n';
      return Response.json({ content: Buffer.from(text).toString('base64') });
    }
    if (url.endsWith('/releases/latest')) return new Response(null, { status: 404 });
    return Response.json({ topics: ['mcp-server'] });
  };
  const options = { directory, home, nixRoots: [nixRoot], searchPath: bin, run, fetchRemote, env: { GITHUB_TOKEN: 'test-token' } };
  const installer = createInstaller(options);
  const { candidates } = await installer.detect({ githubUrl });
  const recipe = candidates.find(candidate => candidate.kind === 'mcp')?.recipe;
  assert.ok(recipe, 'a published MCP executable has an MCP Recipe');
  const plan = (changes = {}) => installer.plan({ action: 'install', githubUrl, agent, recipe, ...changes });
  return { options, installer, config, original, calls, plan, recipe };
}

test('a pinned npm MCP Plan installs a scoped Requirement and writes a Receipt only after approval', async t => {
  const { options, installer, config, original, calls, plan } = await fixture(t);
  const proposal = await plan();
  assert.match(proposal.description, /demo-mcp@1\.2\.3.*Codex.*nodejs/);
  assert.deepEqual(calls, []);
  assert.equal(await readFile(config, 'utf8'), original);
  assert.deepEqual((await installer.snapshot()).receipts, []);
  await installer.execute(proposal.id);
  const restarted = createInstaller(options);
  const [receipt] = (await restarted.snapshot()).receipts;
  assert.equal(receipt.status, 'enabled');
  assert.equal(receipt.kind, 'mcp');
  assert.equal(receipt.version, version);
  assert.deepEqual(receipt.recipe.requirements, ['nodejs']);
  assert.equal(receipt.activations.mcp.path, config);
  assert.equal(calls.length, 1);
  assert.match(calls[0][1][1], /#nodejs$/);
  const afterInstall = await readFile(config, 'utf8');
  assert.ok(afterInstall.startsWith(original));
  const wrapper = JSON.parse(afterInstall.match(/^command = (".*demo-mcp")$/m)[1]);
  assert.ok(path.isAbsolute(wrapper));
  assert.equal((await promisify(execFile)(wrapper, [], { env: { PATH: '' } })).stdout,
    '--yes\n--package=demo-mcp@1.2.3\n--\ndemo-mcp\n');
  for (const action of ['disable', 'enable', 'uninstall']) {
    await restarted.execute((await restarted.plan({ action, componentId: receipt.id })).id);
    assert.equal((await restarted.snapshot()).receipts[0]?.status, { disable: 'disabled', enable: 'enabled' }[action]);
    assert.equal(await readFile(config, 'utf8'), action === 'enable' ? afterInstall : original);
  }
  await assert.rejects(stat(wrapper), { code: 'ENOENT' });
});

test('a uvx Recipe uses the official user-scoped Claude CLI without rewriting unrelated JSON', async t => {
  const { installer, config, original, calls, plan } = await fixture(t, { agent: 'claude', runner: 'uvx', cli: async (args, { env }) => {
    const file = path.join(env.CLAUDE_CONFIG_DIR, '.claude.json');
    const data = JSON.parse(await readFile(file, 'utf8'));
    const [group, verb, scope, user, key, json] = args;
    assert.deepEqual([group, scope, user], ['mcp', '--scope', 'user']);
    data.mcpServers ??= {};
    if (verb === 'add-json') data.mcpServers[key] = JSON.parse(json);
    else if (verb === 'remove') delete data.mcpServers[key];
    else assert.fail(verb);
    // The real CLI can add initialization fields and reserialize its global config.
    await writeFile(file, JSON.stringify({ ...data, firstStartVersion: 'test' }));
  } });
  const proposal = await plan();
  assert.match(proposal.description, /uvx .*demo-mcp==1\.2\.3.*Claude Code/);
  assert.equal(calls.length, 0);
  await installer.execute(proposal.id);
  const [receipt] = (await installer.snapshot()).receipts;
  assert.deepEqual(receipt.recipe.requirements, ['python3', 'uv']);
  assert.equal(receipt.status, 'enabled');
  const configContents = await readFile(config, 'utf8');
  assert.match(configContents, /"keep": 9007199254740993/);
  const { mcpServers, firstStartVersion } = JSON.parse(configContents);
  assert.equal(firstStartVersion, undefined);
  const wrapper = mcpServers[`dotcode-${receipt.id}`].command;
  assert.match((await promisify(execFile)(wrapper, [], { env: { PATH: '' } })).stdout,
    /^--python\n\/[^\n]+\/python3\/bin\/python3\n--no-config\n--no-build\n--no-python-downloads\n--from\ndemo-mcp==1\.2\.3\ndemo-mcp\n$/);
  // A comment added next to an unrelated entry after install must survive removal too.
  const withComment = original.replace('"/bin/true"}', '"/bin/true"} /* keep mine */');
  await writeFile(config, configContents.replace('"/bin/true"}', '"/bin/true"} /* keep mine */'));
  for (const action of ['disable', 'enable', 'uninstall']) await installer.execute((await installer.plan({ action, componentId: receipt.id })).id);
  assert.equal(await readFile(config, 'utf8'), withComment);
  assert.equal((await stat(config)).mode & 0o777, 0o640);
  assert.deepEqual(calls.map(([, args]) => args[0] === 'mcp' ? args[1] : args[1].split('#').at(-1)), ['python3', 'uv', 'add-json', 'remove', 'add-json', 'remove']);
});

test('MCP ownership is rechecked on approval and externally edited entries are never removed', async t => {
  const { config, original, installer, plan, calls, recipe } = await fixture(t);
  await assert.rejects(plan({ recipe: { ...recipe, version: 'latest' } }), { code: 'INVALID_INPUT' });
  const proposal = await plan();
  const foreign = original + `\n[mcp_servers.dotcode-${proposal.componentId}]\ncommand = "/bin/false"\n`;
  await writeFile(config, foreign);
  await assert.rejects(installer.execute(proposal.id), { code: 'CONFLICT' });
  await assert.rejects(plan(), { code: 'CONFLICT' });
  assert.deepEqual(calls, []);
  assert.equal(await readFile(config, 'utf8'), foreign);
  await writeFile(config, original);
  await installer.execute((await plan()).id);
  const removal = await installer.plan({ action: 'uninstall', componentId: proposal.componentId });
  const edited = (await readFile(config, 'utf8')) + 'enabled = false\n';
  await writeFile(config, edited);
  await assert.rejects(installer.execute(removal.id), { code: 'CONFLICT' });
  assert.equal((await installer.snapshot()).receipts[0].status, 'conflict');
  assert.equal(await readFile(config, 'utf8'), edited);
});

test('MCP Plans refuse Home Manager config files, symlinked directories and read-only config', async t => {
  const { config, original, installer, options, plan, calls } = await fixture(t);
  const nixRoot = options.nixRoots[0];
  const managed = path.join(nixRoot, 'managed-config.toml');
  await writeFile(managed, original);
  const proposal = await plan();
  await rm(config);
  await symlink(managed, config);
  await assert.rejects(installer.execute(proposal.id), { code: 'CONFLICT', message: /Nix\/Home Manager/ });
  await assert.rejects(plan(), { code: 'CONFLICT' });
  await rm(config);
  await rm(path.dirname(config), { recursive: true });
  await symlink(nixRoot, path.dirname(config));
  await assert.rejects(plan(), { code: 'CONFLICT' });
  await rm(path.dirname(config));
  await mkdir(path.dirname(config));
  await writeFile(config, original, { mode: 0o444 });
  await assert.rejects(plan(), { code: 'CONFLICT' });
  assert.equal(await readFile(managed, 'utf8'), original);
  assert.equal(await readFile(config, 'utf8'), original);
  assert.deepEqual(calls, []);
});
