import { createHash, randomUUID } from 'node:crypto';
import { constants, lstatSync, renameSync } from 'node:fs';
import { link, mkdir, mkdtemp, open, readdir, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import { fileIdentity } from './plugin.mjs';

const toml = raw => parse(raw, { integersAsBigInt: 'always' });
const table = value => value && Object.getPrototypeOf(value) === null;
const validVersion = value => typeof value === 'string' && /^[\w+-][\w.+-]{0,99}$/.test(value);
const marketEntry = source => ({ source_type: 'local', source });
const marketHeader = market => `[marketplaces.${market}]`;
const pluginHeader = id => `[plugins.${JSON.stringify(id)}]`;
const marketBlock = (market, source) => `${marketHeader(market)}\nsource_type = "local"\nsource = ${JSON.stringify(source)}\n`;
const pluginBlock = (id, enabled) => `${pluginHeader(id)}\nenabled = ${enabled}\n`;
const blocks = (market, id, source, enabled) => `${marketBlock(market, source)}\n${pluginBlock(id, enabled)}`;

// ponytail: edit standard TOML tables; refuse inline tables or dotted assignments rather than reserialize config.
function editTable(raw, key, name, edit, valid) {
  const headers = [...raw.matchAll(/^[\t ]*\[[^\r\n]*\][\t ]*(?:#[^\r\n]*)?(?:\r?\n|$)/gm)];
  for (const [index, header] of headers.entries()) {
    const start = header.index, body = start + header[0].length;
    try {
      const parsed = toml(header[0]);
      if (!parsed[key] || !Object.hasOwn(parsed[key], name)) continue;
      const end = headers[index + 1]?.index ?? raw.length;
      for (const change of edit(header[0], raw.slice(body, end))) {
        const next = raw.slice(0, start) + change + raw.slice(end);
        // A header lookalike in a multiline string must never be edited.
        if (valid(toml(next))) return next;
      }
    } catch { /* Try the next matching header. */ }
  }
}

export function createCodexPlugin({ home, env, checkParents, optionalStat, fromNix, run, conflict, fail }) {
  const directory = env.CODEX_HOME || path.join(home, '.codex');
  const config = path.join(directory, 'config.toml');
  const cache = path.join(directory, 'plugins/cache');
  const unsafe = () => fail('CONFLICT', `Cannot safely edit ${config}. The config is invalid, changed, uses an unsupported layout, or is managed outside DotCode.`);

  async function readConfig() {
    if (!path.isAbsolute(directory) || path.resolve(directory) !== directory || fromNix(config)) unsafe();
    await checkParents(config);
    const info = await optionalStat(config);
    if (info && (!info.isFile() || info.nlink !== 1 || !(info.mode & 0o222) || info.size > 1024 * 1024)) unsafe();
    try {
      let raw = '';
      if (info) {
        const handle = await open(config, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
        try {
          const actual = await handle.stat();
          if (fileIdentity(actual) !== fileIdentity(info) || actual.ctimeMs !== info.ctimeMs) unsafe();
          raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await handle.readFile());
          if ((await handle.stat()).ctimeMs !== actual.ctimeMs) unsafe();
        } finally { await handle.close(); }
      }
      const parsed = toml(raw);
      for (const entries of [parsed.marketplaces, parsed.plugins]) {
        if (entries !== undefined && (!table(entries) || Object.values(entries).some(entry => !table(entry)))) unsafe();
      }
      return { raw, parsed, info, stamp: info && `${fileIdentity(info)}:${info.mode}:${info.ctimeMs}:${createHash('sha256').update(raw).digest('hex')}` };
    } catch { unsafe(); }
  }

  async function publish(before, next) {
    await checkParents(config);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = path.join(directory, `.dotcode-${randomUUID()}.tmp`);
    try {
      const mode = before.info ? before.info.mode & 0o777 : 0o600;
      const handle = await open(temporary, 'wx', mode);
      try { await handle.writeFile(next); await handle.chmod(mode); }
      finally { await handle.close(); }
      if ((await readConfig()).stamp !== before.stamp) unsafe();
      if (before.info) {
        // No shared compare-and-swap with Codex; avoid yielding between the final identity check and rename.
        let latest;
        try { latest = lstatSync(config); } catch { unsafe(); }
        if (fileIdentity(latest) !== fileIdentity(before.info) || latest.ctimeMs !== before.info.ctimeMs) unsafe();
        renameSync(temporary, config);
      } else await link(temporary, config).catch(error => { if (error.code === 'EEXIST') unsafe(); throw error; });
    } finally { await rm(temporary, { force: true }); }
  }

  const activation = (name, id, version) => {
    const marketplace = `dotcode-${id}-${version.slice(0, 12)}`;
    return { marketplace, pluginId: `${name}@${marketplace}`, path: path.join(cache, marketplace, name) };
  };

  async function inspectState(receipt, { installing = false, allowMissing = false } = {}) {
    const { path: target, marketplace, pluginId } = receipt.activations.plugin;
    const saved = await readConfig();
    const { plugins, marketplaces } = saved.parsed;
    const registration = marketplaces?.[marketplace];
    const entry = plugins?.[pluginId];
    const market = path.dirname(target);
    await checkParents(market);
    const marketInfo = await optionalStat(market);
    if (fromNix(market) || Object.keys(plugins ?? {}).some(id => id !== pluginId && id.endsWith(`@${marketplace}`))) conflict(market);
    if (installing) {
      if (marketInfo || entry || registration) conflict(market);
    } else {
      if (allowMissing && !marketInfo && !entry && !registration) return { saved, entry };
      const installed = path.join(target, receipt.pluginRegistration);
      await checkParents(installed);
      const info = await optionalStat(installed);
      if (!registration || !isDeepStrictEqual({ ...registration }, marketEntry(receipt.storePath)) || typeof entry?.enabled !== 'boolean' ||
          !info?.isDirectory() || fileIdentity(info) !== receipt.pluginCacheIdentity ||
          !isDeepStrictEqual(await readdir(market), [receipt.name]) || !isDeepStrictEqual(await readdir(target), [receipt.pluginRegistration])) conflict(target);
    }
    return { saved, entry };
  }

  async function inspect(receipt, installing) {
    const { saved, entry } = await inspectState(receipt, { installing });
    return { plugin: { path: receipt.activations.plugin.path, enabled: entry?.enabled ?? false, configStamp: saved.stamp } };
  }

  async function command(staging, args) {
    try {
      const { stdout } = await run('codex', ['plugin', ...args, '--json'], { cwd: staging, timeout: 60000, maxBuffer: 1024 * 1024, env: {
        PATH: env.PATH ?? process.env.PATH, HOME: staging, XDG_CONFIG_HOME: staging, CODEX_HOME: staging,
      } });
      return JSON.parse(stdout);
    } catch (error) {
      fail('SOURCE_ERROR', error.code === 'ENOENT' ? 'Codex CLI was not found on PATH.' : `Codex could not ${args.slice(0, 2).join(' ')} the selected plugin or marketplace.`);
    }
  }

  function checkApproval(expected, saved) {
    if (expected && expected.plugin.configStamp !== saved.stamp) unsafe();
  }

  async function install(receipt, expected, enabled = true) {
    const { marketplace, pluginId, path: target } = receipt.activations.plugin;
    const { saved } = await inspectState(receipt, { installing: true });
    checkApproval(expected, saved);
    // Put the isolated home on the cache filesystem so publication does not copy partially.
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(path.join(directory, '.dotcode-plugin-'));
    const market = path.dirname(target);
    let moved = false;
    try {
      const added = await command(staging, ['marketplace', 'add', receipt.storePath]);
      if (added.marketplaceName !== marketplace || added.installedRoot !== receipt.storePath || added.alreadyAdded !== false) conflict(market);
      const installed = await command(staging, ['add', pluginId]);
      const version = installed.version;
      const registration = await readFile(path.join(staging, 'config.toml'), 'utf8');
      if (installed.pluginId !== pluginId || !validVersion(version) || !isDeepStrictEqual(toml(registration), toml(blocks(marketplace, pluginId, receipt.storePath, true)))) conflict(target);
      const stagedMarket = path.join(staging, 'plugins/cache', marketplace);
      const stagedVersion = path.join(stagedMarket, receipt.name, version);
      await checkParents(stagedVersion);
      const info = await optionalStat(stagedVersion);
      if (installed.installedPath !== stagedVersion || !info?.isDirectory() ||
          !isDeepStrictEqual(await readdir(stagedMarket), [receipt.name]) || !isDeepStrictEqual(await readdir(path.dirname(stagedVersion)), [version])) conflict(target);
      const latest = await inspectState(receipt, { installing: true });
      if (latest.saved.stamp !== saved.stamp) unsafe();
      // Create the marketplace directory exclusively so we never replace an Unmanaged cache.
      await mkdir(cache, { recursive: true, mode: 0o700 });
      await mkdir(market, { mode: 0o700 }).catch(error => { if (error.code === 'EEXIST') conflict(market); throw error; });
      try {
        await rename(path.join(stagedMarket, receipt.name), target);
        moved = true;
        const next = saved.raw + (saved.raw ? '\n\n' : '') + blocks(marketplace, pluginId, receipt.storePath, enabled);
        const parsed = toml(next);
        if (parsed.plugins?.[pluginId]?.enabled !== enabled || !isDeepStrictEqual({ ...parsed.marketplaces?.[marketplace] }, marketEntry(receipt.storePath))) unsafe();
        await publish(saved, next);
      } catch (error) {
        if (moved) await rename(target, path.join(stagedMarket, receipt.name));
        await rmdir(market);
        throw error;
      }
      receipt.pluginRegistration = version;
      receipt.pluginCacheIdentity = fileIdentity(info);
    } finally { await rm(staging, { recursive: true, force: true }); }
  }

  async function setEnabled(receipt, enabled, expected) {
    const { saved, entry } = await inspectState(receipt);
    checkApproval(expected, saved);
    if (entry.enabled === enabled) return;
    entry.enabled = enabled;
    // Validate the whole document: a lookalike in a comment, string, or another plugin cannot pass.
    let attempts = 0;
    for (const match of saved.raw.matchAll(/(?:^|[^\w-])((?:enabled|"enabled"|'enabled')[\t ]*=[\t ]*)(true|false)\b/gm)) {
      // ponytail: cap reparses; use a source-preserving TOML parser for unusually large configs.
      if (++attempts > 100) break;
      const at = match.index + match[0].length - match[2].length;
      const next = saved.raw.slice(0, at) + enabled + saved.raw.slice(at + match[2].length);
      try { if (!isDeepStrictEqual(toml(next), saved.parsed)) continue; } catch { continue; }
      await publish(saved, next);
      return;
    }
    unsafe();
  }

  async function inspectRetained(receipt) {
    const { saved, entry } = await inspectState(receipt, { allowMissing: true });
    if (!entry) return;
    if (entry.enabled !== false) conflict(receipt.activations.plugin.path);
    return { plugin: { configStamp: saved.stamp } };
  }

  async function uninstall(receipt, expected) {
    const { pluginId, marketplace, path: target } = receipt.activations.plugin;
    const { saved, entry } = await inspectState(receipt);
    checkApproval(expected, saved);
    if (Object.keys(entry).length !== 1) unsafe();
    const enabled = entry.enabled;
    const remove = (raw, key, name, field) => {
      delete saved.parsed[key][name];
      return editTable(raw, key, name, (header, body) => [header.replace(/^[^\r\n]*?(#[^\r\n]*)?[\t ]*\r?\n/, '$1\n') +
        body.replace(field, (_line, comment) => comment ? `${comment}\n` : '')], parsed => {
        for (const config of [parsed, saved.parsed]) {
          if (config[key] && !Object.keys(config[key]).length) delete config[key];
        }
        return isDeepStrictEqual(parsed, saved.parsed);
      });
    };
    const withoutPlugin = remove(saved.raw, 'plugins', pluginId,
      /^[\t ]*(?:enabled|"enabled"|'enabled')[\t ]*=[\t ]*(?:true|false)[\t ]*(#[^\r\n]*)?(?:\r?\n|$)/gm);
    const next = withoutPlugin === undefined ? undefined : remove(withoutPlugin, 'marketplaces', marketplace,
      /^[\t ]*(?:source_type|source)[\t ]*=[\t ]*"(?:[^"\\\r\n]|\\.)*"[\t ]*(#[^\r\n]*)?(?:\r?\n|$)/gm);
    if (next === undefined) unsafe();
    const staging = await mkdtemp(path.join(tmpdir(), 'dotcode-codex-'));
    try {
      await writeFile(path.join(staging, 'config.toml'), blocks(marketplace, pluginId, receipt.storePath, enabled), { mode: 0o600 });
      const removed = await command(staging, ['remove', pluginId]);
      if (removed.pluginId !== pluginId) conflict(target);
      const market = await command(staging, ['marketplace', 'remove', marketplace]);
      if (market.marketplaceName !== marketplace || market.installedRoot !== null) conflict(target);
      const latest = await inspectState(receipt);
      if (latest.saved.stamp !== saved.stamp) unsafe();
      const cachedMarket = path.dirname(target);
      const quarantine = `${cachedMarket}.remove-${randomUUID()}`;
      await rename(cachedMarket, quarantine);
      try { await publish(saved, next); }
      catch (error) { await rename(quarantine, cachedMarket); throw error; }
      await rm(quarantine, { recursive: true, force: true });
    } finally { await rm(staging, { recursive: true, force: true }); }
    return async () => {
      await install(receipt);
      await setEnabled(receipt, enabled);
    };
  }

  return { activation, inspect, inspectRetained, install, setEnabled, uninstall, validRegistration: validVersion };
}
