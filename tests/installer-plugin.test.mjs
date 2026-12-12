import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/plugins';
const commit = 'a'.repeat(40);
const skill = '---\nname: hello\ndescription: Say hello\n---\nSay hello.\n';
const agent = '---\nname: reviewer\ndescription: Review changes\n---\nReview changes.\n';
const marketplace = {
  name: 'example-market', owner: { name: 'Example' }, plugins: [
    { name: 'first', source: './plugins/first' },
    { name: 'second', source: './plugins/second' },
    { name: 'external', source: { source: 'github', repo: 'example/elsewhere' } },
    { name: 'no-claude-manifest', source: './plugins/not-claude' },
  ],
};
const marketFiles = {
  '.claude-plugin/marketplace.json': JSON.stringify(marketplace),
  'plugins/first/.claude-plugin/plugin.json': '{"name":"first"}',
  'plugins/first/skills/hello/SKILL.md': skill,
  'plugins/first/agents/reviewer.md': agent,
  'plugins/second/.claude-plugin/plugin.json': '{"name":"second"}',
  'plugins/second/skills/hello/SKILL.md': skill,
  'plugins/not-claude/.codex-plugin/plugin.json': '{"name":"no-claude-manifest"}',
  'standalone/SKILL.md': skill,
  'shared/template.txt': 'Shared repo resource\n',
};

async function fixture(t, files, run = async () => ({ stdout: '{}' })) {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-plugins-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const directory = path.join(root, 'data');
  const installer = createInstaller({ home, directory, env: {}, run, searchPath: '', async fetchRemote(url) {
    const { pathname, searchParams } = new URL(url);
    if (pathname.includes('/commits/')) return Response.json({ sha: commit });
    if (pathname.endsWith(`/git/trees/${commit}`)) return Response.json({ tree: Object.keys(files).map(path => ({ path, type: 'blob', mode: '100644' })) });
    if (pathname.includes('/contents/')) {
      assert.equal(searchParams.get('ref'), commit);
      return Response.json({ content: Buffer.from(files[pathname.split('/contents/')[1]]).toString('base64') });
    }
    if (pathname.endsWith('/releases/latest')) return new Response(null, { status: 404 });
    return Response.json({ full_name: 'example/plugins', topics: [] });
  } });
  return { installer, home, directory };
}

test('Detector offers whole Claude plugins and keeps skills outside them', async t => {
  for (const [files, expected, skills] of [
    [{ '.claude-plugin/plugin.json': '{"name":"one"}', 'skills/hello/SKILL.md': skill, 'agents/reviewer.md': agent }, [['one', '']], []],
    [marketFiles, [['first', 'plugins/first'], ['second', 'plugins/second']], ['standalone']],
  ]) {
    const { installer } = await fixture(t, files);
    const { detection } = await installer.inspect(githubUrl);
    assert.ok(detection.badges.includes('Plugin'));
    assert.deepEqual(detection.skillPaths, skills);
    assert.equal(detection.subagents, undefined);
    const { candidates, warnings } = await installer.detect({ githubUrl }, detection);
    assert.deepEqual(candidates.map(({ kind, recipe }) => [kind, recipe.name, recipe.source.subpath, recipe.version]),
      expected.map(([name, subpath]) => ['plugin', name, subpath, commit]));
    if (files === marketFiles) assert.ok(warnings.some(warning => warning.includes('external')));
  }
});

async function pluginFixture(t, files = marketFiles) {
  const calls = [];
  const unrelated = 'first@user-market';
  const other = { scope: 'user', installPath: '/other/plugin', installedAt: 'before' };
  const settings = { enabledPlugins: { [unrelated]: true }, extraKnownMarketplaces: { 'user-market': { source: { source: 'github', repo: 'other/plugins' } } } };
  const known = { 'user-market': { source: settings.extraKnownMarketplaces['user-market'].source, installLocation: '/other/market' } };
  const installed = { version: 2, plugins: { [unrelated]: [other] } };
  let config;
  const persist = async () => {
    await mkdir(path.join(config, 'plugins'), { recursive: true });
    await Promise.all([['settings.json', settings], ['plugins/known_marketplaces.json', known], ['plugins/installed_plugins.json', installed]]
      .map(([file, value]) => writeFile(path.join(config, file), JSON.stringify(value))));
  };
  const values = await fixture(t, files, async (program, args, { cwd, env }) => {
    if (program === 'git') {
      calls.push(args);
      if (args.includes('checkout')) for (const [file, contents] of Object.entries(files)) {
        const target = path.join(cwd, file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, contents);
      }
      if (args.includes('rev-parse')) return { stdout: commit + '\n' };
    } else if (program === 'claude') {
      assert.equal(env.CLAUDE_CONFIG_DIR, config);
      assert.equal(args[0], 'plugin');
      assert.ok(args.includes('--scope'));
      assert.equal(args[args.indexOf('--scope') + 1], 'user');
      calls.push(args);
      const target = args.at(-1);
      if (args[1] === 'marketplace' && args[2] === 'add') {
        const catalog = JSON.parse(await readFile(path.join(target, '.claude-plugin/marketplace.json'), 'utf8'));
        assert.deepEqual(catalog.plugins.map(plugin => plugin.name), ['first']);
        assert.equal(await readFile(path.join(target, catalog.plugins[0].source, 'skills/hello/SKILL.md'), 'utf8'), skill);
        assert.equal(await readFile(path.join(target, catalog.plugins[0].source, '../../shared/template.txt'), 'utf8'), 'Shared repo resource\n');
        assert.ok(!known[catalog.name]);
        const source = { source: 'directory', path: target };
        known[catalog.name] = { source, installLocation: target };
        settings.extraKnownMarketplaces[catalog.name] = { source };
      } else if (args[1] === 'marketplace' && args[2] === 'remove') {
        assert.notEqual(target, 'user-market');
        assert.ok(!Object.keys(installed.plugins).some(id => id.endsWith(`@${target}`)));
        delete known[target];
        delete settings.extraKnownMarketplaces[target];
      } else {
        const [name, market] = target.split('@');
        assert.ok(known[market]);
        assert.notEqual(market, 'user-market');
        if (args[1] === 'install') {
          const installPath = path.join(config, 'plugins/cache', market, name, '1.0.0');
          await mkdir(installPath, { recursive: true });
          installed.plugins[target] = [{ scope: 'user', installPath, installedAt: 'now' }];
          settings.enabledPlugins[target] = true;
        } else if (args[1] === 'uninstall') {
          assert.ok(args.includes('--keep-data'));
          delete installed.plugins[target];
          delete settings.enabledPlugins[target];
        } else if (['enable', 'disable'].includes(args[1])) settings.enabledPlugins[target] = args[1] === 'enable';
        else assert.fail(`Unexpected Claude command: ${args.join(' ')}`);
      }
      await persist();
    }
    return { stdout: '' };
  });
  config = path.join(values.home, '.claude');
  await persist();
  return { ...values, calls, settings, known, installed, unrelated, other, persist };
}

test('approval installs the pinned plugin; lifecycle targets only its recorded registration', async t => {
  const { installer, calls, settings, known, installed, unrelated, other, persist } = await pluginFixture(t);
  const { detection } = await installer.inspect(githubUrl);
  const { candidates } = await installer.detect({ githubUrl }, detection);
  const { recipe } = candidates.find(({ kind }) => kind === 'plugin');
  await assert.rejects(installer.plan({ action: 'install', githubUrl, subpath: 'plugins/first/skills/hello' }), { code: 'NOT_SKILL' });
  const planInstall = recipe => installer.plan({ action: 'install', githubUrl, recipe }, detection, 'mcp', true);
  await assert.rejects(planInstall({ ...recipe, version: 'b'.repeat(40) }), { code: 'INVALID_INPUT' });
  const plan = await planInstall(recipe);
  assert.equal(calls.filter(args => args[0] === 'plugin' || args.includes('fetch')).length, 0);
  assert.match(plan.description, /first.*Claude Code/);
  await assert.rejects(installer.execute(plan.id), { code: 'INVALID_PLAN' });
  await installer.execute(plan.id, 'mcp');
  assert.deepEqual(calls.filter(args => args.includes('fetch')).map(args => args.at(-1)), [commit]);
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.kind, 'plugin');
  assert.equal(receipt.version, commit);
  assert.equal(receipt.status, 'enabled');
  const { pluginId: id, marketplace: market } = receipt.activations.plugin;
  assert.ok(installed.plugins[id]);
  assert.equal(known[market].installLocation, receipt.storePath);
  assert.deepEqual((await installer.unmanaged()).items.filter(item => item.kind === 'plugin').map(item => item.name), [unrelated]);
  const change = action => installer.plan({ action, componentId: receipt.id });
  await installer.execute((await change('disable')).id);
  assert.equal((await installer.snapshot()).receipts[0].status, 'disabled');
  assert.ok(installed.plugins[id]);
  await installer.execute((await change('enable')).id);
  const staleCache = await change('uninstall');
  const cache = installed.plugins[id][0].installPath;
  await rename(cache, `${cache}-original`);
  await mkdir(cache);
  await assert.rejects(installer.execute(staleCache.id), { code: 'CONFLICT' });
  await rmdir(cache);
  await rename(`${cache}-original`, cache);
  const stale = await change('uninstall');
  known[market].source = { source: 'directory', path: '/replacement' };
  await persist();
  await assert.rejects(installer.execute(stale.id), { code: 'CONFLICT' });
  assert.ok(installed.plugins[id]);
  known[market].source = settings.extraKnownMarketplaces[market].source;
  await persist();
  await installer.execute((await change('disable')).id);
  await installer.execute((await change('uninstall')).id);
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  await assert.rejects(readFile(path.join(receipt.storePath, '.claude-plugin/marketplace.json')), { code: 'ENOENT' });
  assert.deepEqual(installed.plugins, { [unrelated]: [other] });
  assert.deepEqual(Object.keys(known), ['user-market']);
  assert.deepEqual(settings.enabledPlugins, { [unrelated]: true });
});
