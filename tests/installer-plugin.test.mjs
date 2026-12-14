import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rename, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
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
  let latest = commit;
  const revisions = new Map([[commit, files]]);
  const checkouts = new Map();
  const installer = createInstaller({ home, directory, env: {}, searchPath: '', async run(program, args, options) {
    if (program === 'git') {
      if (args.includes('fetch')) checkouts.set(options.cwd, args.at(-1));
      if (args.includes('checkout')) for (const [file, contents] of Object.entries(revisions.get(checkouts.get(options.cwd)))) {
        const target = path.join(options.cwd, file);
        await mkdir(path.dirname(target), { recursive: true });
        await writeFile(target, contents);
      }
    }
    const result = await run(program, args, options);
    if (program === 'git' && args.includes('rev-parse')) return { stdout: checkouts.get(options.cwd) + '\n' };
    return result;
  }, async fetchRemote(url) {
    const { pathname, searchParams } = new URL(url);
    if (pathname.includes('/commits/')) return Response.json({ sha: pathname.endsWith('/HEAD') ? latest : pathname.split('/').at(-1) });
    if (pathname.includes('/git/trees/')) return Response.json({ tree: Object.keys(revisions.get(pathname.split('/').at(-1))).map(path => ({ path, type: 'blob', mode: '100644' })) });
    if (pathname.includes('/contents/')) {
      return Response.json({ content: Buffer.from(revisions.get(searchParams.get('ref'))[pathname.split('/contents/')[1]]).toString('base64') });
    }
    if (pathname.endsWith('/releases/latest')) return new Response(null, { status: 404 });
    return Response.json({ full_name: 'example/plugins', topics: [] });
  } });
  return { installer, home, directory, publish(version, contents = files) { revisions.set(version, contents); latest = version; } };
}

test('Detector offers whole Claude plugins and keeps skills outside them', async t => {
  for (const [files, expected, skills] of [
    [{ '.claude-plugin/plugin.json': '{"name":"one"}', 'skills/hello/SKILL.md': skill, 'agents/reviewer.md': agent }, [['one', '']], []],
    [marketFiles, [['first', 'plugins/first'], ['second', 'plugins/second'], ['no-claude-manifest', 'plugins/not-claude']], ['standalone']],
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

const codexMarketFiles = {
  '.agents/plugins/marketplace.json': JSON.stringify({ name: 'example-market', plugins: [
    { name: 'first', source: { source: 'local', path: './plugins/first' } },
    { name: 'second', source: { source: 'local', path: './plugins/second' } },
    { name: 'external', source: { source: 'git', path: './plugins/first' } },
  ] }),
  'plugins/first/.codex-plugin/plugin.json': '{"name":"first"}',
  'plugins/first/skills/hello/SKILL.md': skill,
  'plugins/second/.codex-plugin/plugin.json': '{"name":"second"}',
  'standalone/SKILL.md': skill,
};

test('Detector offers pinned Codex plugins from repositories and marketplaces without splitting bundled skills', async t => {
  for (const [files, selected, skills] of [
    [{ '.codex-plugin/plugin.json': '{"name":"first"}', 'skills/hello/SKILL.md': skill }, [['first', '', undefined]], []],
    [codexMarketFiles, [['first', 'plugins/first', ''], ['second', 'plugins/second', '']], ['standalone']],
  ]) {
    const { installer } = await fixture(t, files);
    const { detection } = await installer.inspect(githubUrl);
    assert.ok(detection.badges.includes('Plugin'));
    assert.deepEqual(detection.skillPaths, skills);
    const { candidates } = await installer.detect({ githubUrl }, detection);
    assert.deepEqual(candidates.map(({ kind, recipe }) => [kind, recipe.agent, recipe.version, recipe.name, recipe.source.subpath, recipe.marketplacePath]),
      selected.map(([name, subpath, market]) => ['plugin', 'codex', commit, name, subpath, market]));
  }
});

async function codexFixture(t) {
  const original = '# keep this comment\nmodel = "example"\n\n[marketplaces.user]\nsource_type = "local"\nsource = "/other/market"\n\n[plugins."other@user"]\nenabled = true # leave alone\n';
  let config, duringInstall;
  const calls = [];
  const values = await fixture(t, codexMarketFiles, async (program, args, { env }) => {
    if (program === 'git') return { stdout: '' };
    assert.equal(program, 'codex');
    assert.equal(args[0], 'plugin');
    assert.notEqual(env.CODEX_HOME, path.dirname(config));
    calls.push(args.slice(1, 3));
    const staged = path.join(env.CODEX_HOME, 'config.toml');
    let result;
    if (args[1] === 'marketplace' && args[2] === 'add') {
      const source = args[3];
      const catalog = JSON.parse(await readFile(path.join(source, '.agents/plugins/marketplace.json'), 'utf8'));
      assert.deepEqual(catalog.plugins.map(item => item.name), ['first']);
      assert.equal(await readFile(path.join(source, catalog.plugins[0].source.path, 'skills/hello/SKILL.md'), 'utf8'), skill);
      const marketplace = catalog.name;
      await writeFile(staged, `\n[marketplaces.${marketplace}]\nsource_type = "local"\nsource = ${JSON.stringify(source)}\n`, { flag: 'a' });
      result = { marketplaceName: marketplace, installedRoot: source, alreadyAdded: false };
    } else if (args[1] === 'add') {
      const pluginId = args[2];
      const [name, marketplace] = pluginId.split('@');
      assert.equal(name, 'first');
      assert.match(await readFile(staged, 'utf8'), new RegExp(`\\[marketplaces\\.${marketplace}\\]`));
      const cachePath = path.join(env.CODEX_HOME, 'plugins/cache', marketplace, 'first/local');
      await mkdir(cachePath, { recursive: true });
      await writeFile(staged, `\n[plugins."${pluginId}"]\nenabled = true\n`, { flag: 'a' });
      result = { marketplaceName: marketplace, pluginId, version: 'local', installedPath: cachePath };
      await duringInstall?.(result);
    } else if (args[1] === 'remove') {
      const pluginId = args[2];
      assert.match(pluginId, /^first@dotcode-/);
      result = { pluginId };
    } else if (args[1] === 'marketplace' && args[2] === 'remove') {
      const marketplace = args[3];
      assert.match(marketplace, /^dotcode-/);
      result = { marketplaceName: marketplace, installedRoot: null };
    } else assert.fail(`Unexpected command: ${args.join(' ')}`);
    return { stdout: JSON.stringify(result) };
  });
  config = path.join(values.home, '.codex/config.toml');
  await mkdir(path.dirname(config), { recursive: true });
  await writeFile(config, original);
  return { ...values, original, config, calls, onInstall(callback) { duringInstall = callback; } };
}

test('Codex plugin Plans own the CLI registration and change only its enabled value', async t => {
  const { installer, original, config, calls, onInstall } = await codexFixture(t);
  const { detection } = await installer.inspect(githubUrl);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl }, detection);
  const install = () => installer.plan({ action: 'install', githubUrl, recipe }, detection, 'mcp', true);
  const invalid = original + '\n[unclosed';
  await writeFile(config, invalid);
  await assert.rejects(install(), { code: 'CONFLICT' });
  assert.equal(await readFile(config, 'utf8'), invalid);
  const managed = `${config}.home-manager`;
  await rename(config, managed);
  await symlink(managed, config);
  await assert.rejects(install(), { code: 'CONFLICT' });
  assert.equal(await readFile(managed, 'utf8'), invalid);
  await rm(config);
  await writeFile(config, original);
  const changed = original + '# changed during CLI install\n';
  onInstall(() => writeFile(config, changed));
  await assert.rejects(installer.execute((await install()).id, 'mcp'), { code: 'CONFLICT' });
  assert.equal(await readFile(config, 'utf8'), changed);
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  onInstall(undefined);
  calls.length = 0;
  const plan = await install();
  assert.match(plan.description, /first.*Codex/);
  assert.deepEqual(calls, []);
  await installer.execute(plan.id, 'mcp');
  const [receipt] = (await installer.snapshot()).receipts;
  assert.equal(receipt.agent, 'codex');
  assert.equal(receipt.status, 'enabled');
  const { pluginId } = receipt.activations.plugin;
  assert.equal(pluginId, calls[1][1]);
  assert.ok(!(await installer.unmanaged()).items.some(item => item.name === pluginId));
  const change = action => installer.plan({ action, componentId: receipt.id });
  const stale = await change('disable');
  const raw = await readFile(config, 'utf8');
  const edited = raw.replace(`[plugins."${pluginId}"]`, ` [ "plugins" . '${pluginId}' ] # keep the header comment`)
    .replace(/enabled = true\n$/, '"enabled"\t = true  # keep this too\n') + '# end comment\n';
  assert.notEqual(raw, edited);
  await writeFile(config, edited);
  await assert.rejects(installer.execute(stale.id), { code: 'CONFLICT' });
  assert.equal(await readFile(config, 'utf8'), edited);
  await installer.execute((await change('disable')).id);
  assert.equal(await readFile(config, 'utf8'), edited.replace('= true  # keep this too', '= false  # keep this too'));
  assert.equal((await installer.snapshot()).receipts[0].status, 'disabled');
  await installer.execute((await change('enable')).id);
  assert.equal(await readFile(config, 'utf8'), edited);
  await installer.execute((await change('uninstall')).id);
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  assert.ok((await readFile(config, 'utf8')).startsWith(original));
  assert.deepEqual(calls, [['marketplace', 'add'], ['add', pluginId], ['remove', pluginId], ['marketplace', 'remove']]);
});

test('Codex rejects an unverified update without changing the active Receipt or user config', async t => {
  const { installer, publish, config, original, onInstall, calls } = await codexFixture(t);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const before = await installer.snapshot();
  const [first] = before.receipts;
  const raw = await readFile(config, 'utf8');
  const nextVersion = 'b'.repeat(40);
  publish(nextVersion);
  const change = async action => installer.execute((await installer.plan({ action, componentId: first.id })).id);
  onInstall(result => { result.installedPath = '/wrong/cache'; });
  await assert.rejects(change('update'), { code: 'CONFLICT' });
  assert.deepEqual(await installer.snapshot(), before);
  assert.equal(await readFile(config, 'utf8'), raw);
  onInstall(undefined);
  await change('update');
  const [next] = (await installer.snapshot()).receipts;
  assert.equal(next.version, nextVersion);
  assert.equal(next.previous.version, commit);
  assert.equal(next.status, 'enabled');
  const enabled = async id => (await readFile(config, 'utf8')).split(`[plugins."${id}"]\n`)[1]?.split('\n')[0];
  assert.equal(await enabled(first.activations.plugin.pluginId), 'enabled = false');
  assert.equal(await enabled(next.activations.plugin.pluginId), 'enabled = true');
  calls.length = 0;
  await change('rollback');
  assert.equal((await installer.snapshot()).receipts[0].version, commit);
  assert.equal(await enabled(first.activations.plugin.pluginId), 'enabled = true');
  assert.equal(await enabled(next.activations.plugin.pluginId), 'enabled = false');
  assert.deepEqual(calls, []);
  await change('uninstall');
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  assert.equal((await readFile(config, 'utf8')).trimEnd(), original.trimEnd());
});

async function pluginFixture(t, files = marketFiles) {
  const calls = [];
  const unrelated = 'first@user-market';
  const other = { scope: 'user', installPath: '/other/plugin', installedAt: 'before' };
  const settings = { enabledPlugins: { [unrelated]: true }, extraKnownMarketplaces: { 'user-market': { source: { source: 'github', repo: 'other/plugins' } } } };
  const known = { 'user-market': { source: settings.extraKnownMarketplaces['user-market'].source, installLocation: '/other/market' } };
  const installed = { version: 2, plugins: { [unrelated]: [other] } };
  let config, afterPluginCommand, beforePluginCommand;
  const persist = async () => {
    await mkdir(path.join(config, 'plugins'), { recursive: true });
    await Promise.all([['settings.json', settings], ['plugins/known_marketplaces.json', known], ['plugins/installed_plugins.json', installed]]
      .map(([file, value]) => writeFile(path.join(config, file), JSON.stringify(value))));
  };
  const values = await fixture(t, files, async (program, args, { cwd, env }) => {
    if (program === 'git') {
      calls.push(args);
    } else if (program === 'claude') {
      assert.equal(env.CLAUDE_CONFIG_DIR, config);
      assert.equal(args[0], 'plugin');
      assert.ok(args.includes('--scope'));
      assert.equal(args[args.indexOf('--scope') + 1], 'user');
      calls.push(args);
      const target = args.at(-1);
      await beforePluginCommand?.(args, target);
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
          await rm(installed.plugins[target][0].installPath, { recursive: true });
          delete installed.plugins[target];
          delete settings.enabledPlugins[target];
        } else if (['enable', 'disable'].includes(args[1])) settings.enabledPlugins[target] = args[1] === 'enable';
        else assert.fail(`Unexpected Claude command: ${args.join(' ')}`);
      }
      await persist();
      await afterPluginCommand?.(args[1], target);
    }
    return { stdout: '' };
  });
  config = path.join(values.home, '.claude');
  await persist();
  return { ...values, calls, settings, known, installed, unrelated, other, persist,
    onCommand(callback) { afterPluginCommand = callback; }, beforeCommand(callback) { beforePluginCommand = callback; } };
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

test('Claude restores the active plugin when switching fails after changing enablement', async t => {
  const { installer, publish, settings, known, installed, onCommand } = await pluginFixture(t);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const before = await installer.snapshot();
  const [first] = before.receipts;
  const pluginState = () => structuredClone({ settings, known, installed });
  const original = pluginState();
  publish('b'.repeat(40));
  const update = async () => installer.execute((await installer.plan({ action: 'update', componentId: first.id })).id);
  onCommand((command, id) => {
    if (command === 'install' && id !== first.activations.plugin.pluginId) throw new Error('Install failed after registration');
  });
  await assert.rejects(update(), { code: 'SOURCE_ERROR' });
  assert.deepEqual(pluginState(), original);
  assert.deepEqual(await installer.snapshot(), before);
  onCommand((command, id) => {
    if (command === 'disable' && id === first.activations.plugin.pluginId) throw new Error('Disable failed after switching');
  });
  await assert.rejects(update(), { code: 'SOURCE_ERROR' });
  assert.deepEqual(pluginState(), original);
  assert.deepEqual(await installer.snapshot(), before);
  onCommand(undefined);
  await update();
  assert.equal((await installer.snapshot()).receipts[0].version, 'b'.repeat(40));
});

test('a partial Claude uninstall preserves the active and rollback registrations', async t => {
  const { installer, publish, beforeCommand } = await pluginFixture(t);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [first] = (await installer.snapshot()).receipts;
  const change = async action => installer.execute((await installer.plan({ action, componentId: first.id })).id);
  publish('b'.repeat(40));
  await change('update');
  const [next] = (await installer.snapshot()).receipts;
  beforeCommand((args, target) => {
    if (args[1] === 'marketplace' && args[2] === 'remove' && target === next.activations.plugin.marketplace) {
      throw new Error('Marketplace removal failed after plugin uninstall');
    }
  });
  await assert.rejects(change('uninstall'), { code: 'SOURCE_ERROR' });
  const [unchanged] = (await installer.snapshot()).receipts;
  assert.equal(unchanged.version, next.version);
  assert.equal(unchanged.status, 'enabled');
  beforeCommand(undefined);
  await change('rollback');
  const [restored] = (await installer.snapshot()).receipts;
  assert.equal(restored.version, commit);
  assert.equal(restored.status, 'enabled');
});

test('Claude plugin update verifies the new registration before switching and can roll back offline', async t => {
  const { installer, publish, calls, settings, known, installed, unrelated, other, beforeCommand } = await pluginFixture(t);
  const { candidates: [{ recipe }] } = await installer.detect({ githubUrl });
  await installer.execute((await installer.plan({ action: 'install', githubUrl, recipe })).id);
  const [first] = (await installer.snapshot()).receipts;
  const firstId = first.activations.plugin.pluginId;
  const plan = action => installer.plan({ action, componentId: first.id });
  const update = async () => installer.execute((await plan('update')).id);
  const second = 'b'.repeat(40);
  publish(second);
  calls.length = 0;
  const proposal = await plan('update');
  assert.equal(proposal.currentVersion, commit);
  assert.equal(proposal.version, second);
  assert.deepEqual(calls, []);
  await installer.execute(proposal.id);
  const [next] = (await installer.snapshot()).receipts;
  const nextId = next.activations.plugin.pluginId;
  assert.equal(next.version, second);
  assert.equal(next.previous.version, commit);
  assert.equal(next.status, 'enabled');
  assert.notEqual(nextId, firstId);
  assert.equal(settings.enabledPlugins[firstId], false);
  assert.equal(settings.enabledPlugins[nextId], true);
  assert.ok(calls.findIndex(args => args[1] === 'install' && args.at(-1) === nextId) <
    calls.findIndex(args => args[1] === 'disable' && args.at(-1) === firstId));
  assert.deepEqual((await installer.unmanaged()).items.filter(item => item.kind === 'plugin').map(item => item.name), [unrelated]);
  calls.length = 0;
  await installer.execute((await plan('rollback')).id);
  const [restored] = (await installer.snapshot()).receipts;
  assert.equal(restored.version, commit);
  assert.equal(restored.previous.version, second);
  assert.equal(restored.activations.plugin.pluginId, firstId);
  assert.equal(settings.enabledPlugins[firstId], true);
  assert.equal(settings.enabledPlugins[nextId], false);
  assert.ok(calls.every(args => !args.includes('fetch') && !args.includes('install')));

  await installer.execute((await plan('disable')).id);
  publish('c'.repeat(40));
  beforeCommand((args, target) => {
    if (args[1] === 'marketplace' && args[2] === 'remove' && target === next.activations.plugin.marketplace) {
      throw new Error('Marketplace removal failed after retirement');
    }
  });
  assert.ok((await update()).warnings.length);
  const [latest] = (await installer.snapshot()).receipts;
  assert.equal(latest.status, 'disabled');
  assert.equal(latest.previous.version, commit);
  assert.equal(latest.retired[0].version, second);
  assert.ok(!installed.plugins[nextId]);
  assert.ok(known[next.activations.plugin.marketplace]);
  beforeCommand(undefined);
  await installer.retryCleanup();
  assert.equal((await installer.snapshot()).receipts[0].retired, undefined);
  assert.ok(!known[next.activations.plugin.marketplace]);
  await assert.rejects(readFile(path.join(next.storePath, '.claude-plugin/marketplace.json')), { code: 'ENOENT' });
  await installer.execute((await plan('uninstall')).id);
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  assert.deepEqual(installed.plugins, { [unrelated]: [other] });
  assert.deepEqual(Object.keys(known), ['user-market']);
  assert.deepEqual(settings.enabledPlugins, { [unrelated]: true });
});
