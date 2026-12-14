import { constants } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const maxPluginCandidates = 100;
export const pluginManifest = agent => `.${agent}-plugin/plugin.json`;
export const marketplaceManifest = agent => agent === 'codex' ? '.agents/plugins/marketplace.json' : '.claude-plugin/marketplace.json';
export const pluginAgentLabel = agent => agent === 'codex' ? 'Codex' : 'Claude Code';
export const pluginCheckout = 'checkout';
export const fileIdentity = info => `${info.dev}:${info.ino}:${info.birthtimeMs.toFixed(0)}`;
export const validPluginName = name => typeof name === 'string' && /^[a-z\d][\w.-]{0,99}$/i.test(name) && !name.includes('..');
export const validPluginPath = value => typeof value === 'string' && value.length <= 1000 &&
  (value === '' || value.split('/').every(part => /^[\w.-]+$/.test(part) && !['.', '..', '.git'].includes(part)));

export function localPluginPath(manifest, source, agent) {
  if (agent === 'codex' && source?.source === 'local') source = source.path;
  if (typeof source !== 'string') return;
  if (source === '.' || source === './') return '';
  const pluginRoot = manifest.metadata?.pluginRoot;
  if (!source.startsWith('./') && (source.includes('/') || typeof pluginRoot !== 'string')) return;
  const root = typeof pluginRoot === 'string' ? pluginRoot.replace(/^\.\//, '').replace(/\/$/, '') : '';
  if (!source.startsWith('./') && (pluginRoot.startsWith('/') || !validPluginPath(root))) return;
  const subpath = source.startsWith('./') ? source.slice(2).replace(/\/$/, '') : root ? `${root}/${source}` : source;
  if (validPluginPath(subpath)) return subpath;
}

const hasPluginDependencies = manifest => manifest?.dependencies !== undefined &&
  (!Array.isArray(manifest.dependencies) || manifest.dependencies.length > 0);

export const pinnedPlugin = (agent, definition, entry) => Boolean(definition &&
  (agent === 'codex' && definition.name === undefined || validPluginName(definition.name)) &&
  !hasPluginDependencies(entry) && !hasPluginDependencies(definition));

export const validPluginCandidate = entry => entry && (entry.agent === undefined || entry.agent === 'codex') && validPluginName(entry.name) && validPluginPath(entry.subpath) &&
  (entry.marketplacePath === undefined || validPluginPath(entry.marketplacePath) &&
    (!entry.marketplacePath || entry.subpath === entry.marketplacePath || entry.subpath.startsWith(entry.marketplacePath + '/')));

export const pluginRecipe = (source, version, { name, subpath, marketplacePath, agent }) => ({
  backend: 'plugin', source: { ...source, subpath }, version, name,
  ...(agent && { agent }),
  ...(marketplacePath !== undefined && { marketplacePath }),
});

export function createClaudePlugin({ home, env, checkParents, optionalStat, fromNix, run, conflict, fail }) {
  const config = env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
  const settingsFile = path.join(config, 'settings.json');
  const knownFile = path.join(config, 'plugins/known_marketplaces.json');
  const installedFile = path.join(config, 'plugins/installed_plugins.json');
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const entry = (map, key) => Object.hasOwn(map ?? {}, key) ? map[key] : undefined;

  async function safeFile(target) {
    if (!path.isAbsolute(config)) fail('INVALID_INPUT', 'Use an absolute Claude configuration directory.');
    if (fromNix(target)) conflict(target);
    await checkParents(target);
    const info = await optionalStat(target);
    if (info && (!info.isFile() || info.nlink !== 1 || !(info.mode & 0o222))) conflict(target);
    return info;
  }

  async function readConfig(target) {
    const info = await safeFile(target);
    if (!info) return {};
    const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const actual = await handle.stat();
      if (actual.ino !== info.ino || actual.dev !== info.dev) conflict(target);
      const value = JSON.parse(await handle.readFile('utf8'));
      if (!object(value)) conflict(target);
      return value;
    } catch { conflict(target); }
    finally { await handle.close(); }
  }

  const activation = (name, id, version) => {
    const marketplace = `dotcode-${id}-${version.slice(0, 12)}`;
    return { marketplace, pluginId: `${name}@${marketplace}`, path: path.join(config, 'plugins/cache', marketplace, name) };
  };
  const marketSource = receipt => ({ source: 'directory', path: receipt.storePath });
  const validRegistration = (record, target) => record?.scope === 'user' && typeof record.installPath === 'string' && record.installPath === path.normalize(record.installPath) &&
    path.dirname(record.installPath) === target && /^[\w.+-]+$/.test(path.basename(record.installPath)) &&
    !['.', '..'].includes(path.basename(record.installPath)) && typeof record.installedAt === 'string' && record.installedAt.length > 0;

  async function inspectState(receipt) {
    const { path: target, marketplace, pluginId } = receipt.activations.plugin;
    const [settings, known, installed] = await Promise.all([readConfig(settingsFile), readConfig(knownFile), readConfig(installedFile)]);
    for (const [file, map] of [[settingsFile, settings.extraKnownMarketplaces], [settingsFile, settings.enabledPlugins], [installedFile, installed.plugins]]) {
      if (map !== undefined && !object(map)) conflict(file);
    }
    const declarations = entry(settings.extraKnownMarketplaces, marketplace);
    const market = entry(known, marketplace);
    const sibling = id => id !== pluginId && id.endsWith(`@${marketplace}`);
    if (Object.keys(installed.plugins ?? {}).some(sibling) || Object.keys(settings.enabledPlugins ?? {}).some(sibling)) conflict(knownFile);
    const records = entry(installed.plugins, pluginId);
    const enabled = entry(settings.enabledPlugins, pluginId);
    if (market !== undefined || declarations !== undefined) {
      const source = marketSource(receipt);
      if (!isDeepStrictEqual(declarations?.source, source) || !isDeepStrictEqual(market?.source, source) || market.installLocation !== receipt.storePath) conflict(knownFile);
    }
    if (records !== undefined && (!Array.isArray(records) || records.length !== 1 || !validRegistration(records[0], target))) conflict(installedFile);
    if (enabled !== undefined && typeof enabled !== 'boolean') conflict(settingsFile);
    const registration = records?.[0];
    let cacheIdentity;
    if (registration) {
      await checkParents(registration.installPath);
      const cache = await optionalStat(registration.installPath);
      if (!cache?.isDirectory() || fromNix(registration.installPath)) conflict(registration.installPath);
      cacheIdentity = fileIdentity(cache);
    }
    return { market, declarations, registration, cacheIdentity, enabled };
  }

  async function inspect(receipt, installing) {
    const { path: target } = receipt.activations.plugin;
    const current = await inspectState(receipt);
    if (installing ? Object.values(current).some(value => value !== undefined) :
      !current.market || !isDeepStrictEqual(current.registration, receipt.pluginRegistration) || current.cacheIdentity !== receipt.pluginCacheIdentity ||
      typeof current.enabled !== 'boolean') conflict(target);
    return { plugin: { path: target, ...current, enabled: installing ? false : current.enabled } };
  }

  async function command(args) {
    // Run outside the checkout: plugin metadata is input, not project-level CLI settings.
    const cwd = await mkdtemp(path.join(tmpdir(), 'dotcode-claude-'));
    try {
      await safeFile(path.join(config, '.claude.json'));
      await run('claude', ['plugin', ...args.slice(0, -1), '--scope', 'user', args.at(-1)], { cwd, timeout: 60000, maxBuffer: 1024 * 1024, env: {
        PATH: env.PATH ?? process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: config,
        DISABLE_TELEMETRY: '1', DISABLE_NONESSENTIAL_MODEL_CALLS: '1',
      } });
    } catch (error) {
      if (error.code === 'CONFLICT') throw error;
      fail('SOURCE_ERROR', error.code === 'ENOENT' ? 'Claude Code CLI was not found on PATH.' : `Claude Code could not ${args.join(' ')} the selected plugin or marketplace.`);
    } finally { await rm(cwd, { recursive: true, force: true }); }
  }

  async function register(receipt) {
    await command(['install', receipt.activations.plugin.pluginId]);
    const current = await inspectState(receipt);
    if (!current.market || !current.registration || current.enabled !== true) conflict(receipt.activations.plugin.path);
    receipt.pluginRegistration = current.registration;
    receipt.pluginCacheIdentity = current.cacheIdentity;
  }

  async function install(receipt, _expected, enabled = true) {
    const { pluginId, marketplace, path: target } = receipt.activations.plugin;
    await inspect(receipt, true);
    let installing = false;
    try {
      await command(['marketplace', 'add', receipt.storePath]);
      const market = await inspectState(receipt);
      if (!market.market || market.registration || market.enabled !== undefined) conflict(target);
      installing = true;
      // ponytail: Claude installs enabled and has no disabled-install flag. Keep the old version
      // untouched until this registration is verified and disabled; isolate publication if needed.
      await register(receipt);
      await setEnabled(receipt, enabled);
    } catch (error) {
      try {
        const current = await inspectState(receipt);
        if (current.market && !current.registration && current.enabled === undefined) await command(['marketplace', 'remove', marketplace]);
        else if (installing && current.registration) {
          receipt.pluginRegistration = current.registration;
          receipt.pluginCacheIdentity = current.cacheIdentity;
          await uninstall(receipt, undefined, { retiring: true });
        }
        await inspect(receipt, true);
      } catch (recovery) {
        fail('RECOVERY_FAILED', `${error.message} Could not safely remove the incomplete plugin registration: ${recovery.message}. The Store was kept.`);
      }
      throw error;
    }
  }

  async function setEnabled(receipt, enabled) {
    const { plugin } = await inspect(receipt);
    if (plugin.enabled === enabled) return;
    await command([enabled ? 'enable' : 'disable', receipt.activations.plugin.pluginId]);
    if ((await inspect(receipt)).plugin.enabled !== enabled) conflict(plugin.path);
  }

  async function inspectRetained(receipt, { retiring = false } = {}) {
    const current = await inspectState(receipt);
    if (!current.registration && current.enabled === undefined) {
      if (!current.market) return;
      if (retiring) return { marketplaceOnly: true };
    }
    if (current.enabled !== false) conflict(receipt.activations.plugin.path);
    return inspect(receipt);
  }

  async function uninstall(receipt, expected, { retiring = false } = {}) {
    const { pluginId, marketplace, path: target } = receipt.activations.plugin;
    if (retiring && expected?.marketplaceOnly) {
      if (!(await inspectRetained(receipt, { retiring }))?.marketplaceOnly) conflict(target);
      await command(['marketplace', 'remove', marketplace]);
      await inspect(receipt, true);
      return;
    }
    const { plugin } = await inspect(receipt);
    const restore = async () => {
      const current = await inspectState(receipt);
      if (current.registration) await setEnabled(receipt, plugin.enabled);
      else if (current.enabled !== undefined) conflict(target);
      else if (!current.market) await install(receipt, undefined, plugin.enabled);
      else {
        await register(receipt);
        await setEnabled(receipt, plugin.enabled);
      }
    };
    try {
      await command(['uninstall', '--keep-data', pluginId]);
      const current = await inspectState(receipt);
      if (!current.market || current.registration || current.enabled !== undefined) conflict(target);
      await command(['marketplace', 'remove', marketplace]);
      await inspect(receipt, true);
    } catch (error) {
      if (!retiring) {
        try { await restore(); }
        catch (recovery) { fail('RECOVERY_FAILED', `${error.message} Could not restore the plugin: ${recovery.message}. The Store was kept.`); }
      }
      throw error;
    }
    return restore;
  }

  return { activation, install, installedFile, inspect, inspectRetained, setEnabled, uninstall, validRegistration };
}
