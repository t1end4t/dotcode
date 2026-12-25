import { appImageRecipe, createGithub, detectorSource, githubKey, referenceBadge, releaseAssetUrl, releaseCommand, releaseRecipe } from './github.mjs';
import { assetDigest, miseEnv, miseRecipe, nixpkgs, validBinary } from './mise.mjs';
import { elfInterpreter, linuxInterpreter, variantLabel } from './release.mjs';
import { appImageCompanion, appImageOffset, companionScripts, hasExecutableMember, isPng, readAppImageIcon, shellQuote } from './appimage.mjs';
import { createAgentMcp } from './agent-mcp.mjs';
import { createCodexPlugin } from './codex-plugin.mjs';
import { maxSubagentBytes, subagentExtensions, subagentFormat, subagentName, subagentRecipe } from './subagent.mjs';
import { createClaudePlugin, fileIdentity, localPluginPath, marketplaceManifest, pinnedPlugin, pluginAgentLabel, pluginCheckout, pluginManifest, pluginRecipe, validPluginCandidate, validPluginName } from './plugin.mjs';
import { createService, listeningTcpPorts, validExistingUnit, validSecretKeys, validServiceArgs, validServicePort } from './service.mjs';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, rmdir, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

export class InstallerError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const conflict = target => { throw new InstallerError('CONFLICT', `Path is not owned by this Component: ${target}`); };
const optionalStat = target => lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
const installKinds = new Map([['files', 'skill'], ['nix', 'cli'], ['mise', 'cli'], ['appimage', 'desktop-app'], ['mcp', 'mcp'], ['plugin', 'plugin']]);
const mcpRecipe = ({ source, version, binary, requirements }) => ({ backend: 'mcp', source, version, binary, requirements });
const versionActions = ['update', 'rollback', 'pin', 'unpin'];
const runningService = state => ['active', 'activating', 'reloading', 'refreshing'].includes(state);
const supportsVersions = receipt => receipt.kind === 'skill' || ['nix', 'mise', 'appimage', 'plugin'].includes(receipt.recipe.backend);
const recipeIdentity = recipe => {
  if (recipe.backend === 'plugin') {
    const { version, ...identity } = recipe;
    return identity;
  }
  if (!['mise', 'appimage'].includes(recipe.backend)) return recipe;
  const { backend, binary, variant, source: { githubUrl, ref, subpath, type, package: name } } = recipe;
  return { backend, binary, variant: backend === 'appimage' || type === 'github' ? variant ?? 'cpu' : variant, githubUrl, ref, subpath, type, name };
};
const isSubagentRecipe = recipe => recipe?.backend === 'files' && recipe.kind === 'subagent';
const versionRecord = ({ previous, pinnedVersion, retired, ...receipt }) => receipt;
const activationKeys = (receipt, kind) => receipt.kind === 'desktop-app' && receipt.activations?.companion
  ? [...kind.activationKeys, 'companion'] : kind.activationKeys;

function source(value) {
  if (!value || typeof value.githubUrl !== 'string' || !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/?$/.test(value.githubUrl)) throw new InstallerError('INVALID_INPUT', 'Use a GitHub repository URL.');
  const githubUrl = githubKey(value.githubUrl);
  if (['.', '..', ''].includes(githubUrl.split('/').at(-1))) throw new InstallerError('INVALID_INPUT', 'Invalid repository name.');
  const subpath = value.subpath ?? '';
  if (typeof subpath !== 'string' || subpath.length > 1000 || (subpath && !subpath.split('/').every(part => /^[\w.-]+$/.test(part) && !['.', '..', '.git'].includes(part)))) throw new InstallerError('INVALID_INPUT', 'Use a relative source path without traversal.');
  const ref = value.ref ?? 'HEAD';
  if (typeof ref !== 'string' || !ref || ref.length > 200 || /[\0\r\n]/.test(ref)) throw new InstallerError('INVALID_INPUT', 'Invalid Git ref.');
  return { githubUrl, subpath, ref };
}

const exec = promisify(execFile);
const runCommand = async (file, args, options) => {
  const pending = exec(file, args, options);
  const child = pending.child;
  let timer;
  const terminate = () => { timer = setTimeout(() => child.kill('SIGKILL'), 250); };
  options.signal?.addEventListener('abort', terminate, { once: true });
  try { return await pending; }
  finally {
    if (options.signal?.aborted && child.exitCode === null && child.signalCode === null) {
      if (!timer) terminate();
      await new Promise(resolve => child.once('close', resolve));
    }
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', terminate);
  }
};

export function createInstaller({ directory, home = homedir(), run = runCommand, fetchRemote = globalThis.fetch, now = Date.now, searchPath = process.env.PATH ?? '', env = process.env, nixRoots = ['/nix/store'], loadInstallations = async () => [], readMachine, getGithubToken } = {}) {
  home = path.resolve(home);
  directory = path.resolve(directory ?? process.env.DOTCODE_HOME ?? path.join(home, '.dotcode'));
  const contains = (root, target) => target === root || target.startsWith(root + path.sep);
  const appDirectory = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
  if (directory === home || directory === path.parse(directory).root || [appDirectory, path.join(home, 'nix-dev/nixos-conf')].some(root => contains(root, directory) || contains(directory, root))) throw new Error('Installer data must be separate from source, home and NixOS configuration.');
  const receiptFile = path.join(directory, 'receipts.json');
  const plans = new Map();
  let executing = false;
  const componentId = (value, identity) => createHash('sha256').update(`${value.githubUrl}\n${identity}`).digest('hex').slice(0, 24);
  const storeVersionPath = (store, id, version, outputName = 'out') => path.join(directory, store, id, version + (outputName === 'out' ? '' : `-${outputName}`));
  const validName = validBinary;

  async function checkParents(target) {
    let cursor = path.parse(target).root;
    for (const part of path.dirname(target).slice(cursor.length).split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, part);
      const info = await optionalStat(cursor);
      if (info && !info.isDirectory()) conflict(cursor);
    }
  }

  function availableId(receipts, id) {
    if (receipts.some(receipt => receipt.id === id)) throw new InstallerError('CONFLICT', 'Component is already installed.');
    return id;
  }

  function validReceiptIdentity(receipt, expectedId, ids) {
    return receipt.id === expectedId && !ids.has(receipt.id) && /^[\da-f]{40}$/.test(receipt.version) && validName(receipt.name);
  }

  function validVersionHistory(receipt, kind, value) {
    const { previous, retired, pinnedVersion } = receipt;
    if (!supportsVersions(receipt)) return previous === undefined && retired === undefined && pinnedVersion === undefined;
    if (pinnedVersion !== undefined && pinnedVersion !== receipt.version || retired !== undefined && !Array.isArray(retired)) return false;
    const versions = new Set([receipt.version]);
    const pluginPaths = new Set([receipt.activations.plugin?.path]);
    for (const old of [...(previous === undefined ? [] : [previous]), ...(retired ?? [])]) {
      if (!old || old.id !== receipt.id || old.kind !== receipt.kind || old.name !== receipt.name || versions.has(old.version) ||
          (old.kind === 'skill' && !/^\d+:\d+:\d+$/.test(old.storeIdentity)) ||
          !kind.validReceipt(old, value, new Set()) || !isDeepStrictEqual(recipeIdentity(old.recipe), recipeIdentity(receipt.recipe)) ||
          old.previous !== undefined || old.retired !== undefined || old.pinnedVersion !== undefined ||
          (receipt.kind === 'plugin' ? old.activations.plugin.enabled || pluginPaths.has(old.activations.plugin.path)
            : kind.activationKeys.some(key => old.activations?.[key]?.path !== receipt.activations[key].path)) ||
          (old.activations.companion && receipt.activations.companion && old.activations.companion.path !== receipt.activations.companion.path)) return false;
      versions.add(old.version);
      if (receipt.kind === 'plugin') pluginPaths.add(old.activations.plugin.path);
    }
    return true;
  }

  async function state() {
    await checkParents(receiptFile);
    const info = await optionalStat(receiptFile);
    if (info && !info.isFile()) conflict(receiptFile);
    const raw = info ? await readFile(receiptFile, 'utf8') : null;
    const value = raw === null ? { receipts: [] } : JSON.parse(raw);
    if (!value || !Array.isArray(value.receipts)) throw new Error('Invalid Receipt file. Restore it before continuing.');
    const ids = new Set();
    for (const receipt of value.receipts) {
      const value = source(receipt?.recipe?.source);
      const kind = kinds.get(receipt.kind);
      if (!kind || !kind.validReceipt(receipt, value, ids) || !validVersionHistory(receipt, kind, value)) throw new Error('Invalid stored Receipt. File unchanged.');
      ids.add(receipt.id);
    }
    const unitPaths = new Set();
    for (const receipt of value.receipts.filter(item => item.kind === 'service')) {
      const target = receipt.activations.unit.path;
      if (unitPaths.has(target)) throw new Error('Duplicate service Receipt. File unchanged.');
      unitPaths.add(target);
      if (receipt.recipe.backend === 'systemd-existing') continue;
      const cli = value.receipts.find(item => item.kind === 'cli' && item.id === receipt.recipe.cliId);
      if (!cli || !isDeepStrictEqual(receipt, serviceReceipt(cli, receipt.recipe, receipt.installedAt))) {
        throw new Error('Invalid stored service Receipt. File unchanged.');
      }
    }
    return { raw, receipts: value.receipts };
  }

  async function save(receipts) {
    await checkParents(receiptFile);
    const info = await optionalStat(receiptFile);
    if (info && !info.isFile()) conflict(receiptFile);
    if (!receipts.length) {
      if (info) await unlink(receiptFile);
      return;
    }
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporary = `${receiptFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify({ receipts }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      await rename(temporary, receiptFile);
    } finally { await rm(temporary, { force: true }); }
  }

  async function activations(receipt, kind, installingReceipts) {
    if (kind.inspectActivation) return kind.inspectActivation(receipt, installingReceipts);
    const result = {};
    for (const agent of activationKeys(receipt, kind)) {
      const target = receipt.activations[agent].path;
      await checkParents(target);
      const info = await optionalStat(target);
      if (installingReceipts?.some(item => activationKeys(item, kinds.get(item.kind)).some(key => item.activations[key].path === target))) conflict(target);
      if (info && installingReceipts) {
        const label = fromNix(await resolved(target)) ? 'Nix-managed' : 'Unmanaged';
        throw new InstallerError('CONFLICT', `${label} ${receipt.kind} ${receipt.name} at ${target} blocks this install. Resolve the conflict yourself first; DotCode will not change it.`);
      }
      if (info && !await kind.ownsActivation(receipt, target, info)) conflict(target);
      result[agent] = { path: target, enabled: Boolean(info) };
    }
    return result;
  }

  async function snapshot() {
    const saved = await state();
    return { receipts: await Promise.all(saved.receipts.map(async receipt => {
      const kind = kinds.get(receipt.kind);
      if (receipt.kind === 'service') {
        const status = await readServiceStatus(receipt);
        const { fingerprint: _fingerprint, ...recipe } = receipt.recipe;
        return { ...receipt, recipe, service: status, activations: { unit: { path: receipt.activations.unit.path, enabled: Boolean(status.enabled) } },
          status: status.error ? 'conflict' : status.enabled ? 'enabled' : 'disabled', error: status.error };
      }
      // A Receipt records history; lstat establishes current Activation ownership.
      try {
        await checkStore(receipt, kind);
        const current = await activations(receipt, kind);
        const publicActivations = receipt.kind === 'plugin'
          ? { plugin: { ...receipt.activations.plugin, enabled: current.plugin.enabled } } : current;
        if (receipt.kind === 'desktop-app' && current.companion?.enabled && !await appImageCommand(receipt)) current.companion.enabled = false;
        return { ...receipt, ...kind.snapshotFields?.(receipt), activations: publicActivations, status: activationKeys(receipt, kind).some(agent => current[agent].enabled) ? 'enabled' : 'disabled' };
      } catch (error) { return { ...receipt, activations: Object.fromEntries(activationKeys(receipt, kind).map(agent => [agent, { ...receipt.activations[agent], enabled: false }])), status: 'conflict', error: error.message }; }
    })) };
  }

  async function matchesInstallation(item, target, receipt) {
    if ((item.kind && item.kind !== receipt.kind) || (item.componentId && item.componentId !== receipt.id)) return false;
    if (!path.isAbsolute(target) || githubKey(item.githubUrl) !== githubKey(receipt.recipe.source.githubUrl)) return false;
    const store = target === receipt.storePath;
    const kind = kinds.get(receipt.kind);
    if (!store && !activationKeys(receipt, kind).some(key => receipt.activations[key].path === target)) return false;
    try {
      await checkParents(target);
      const info = await optionalStat(target);
      return Boolean(info && await (store ? kind.ownsStore : kind.ownsActivation)(receipt, target, info));
    } catch { return false; }
  }

  const installationPath = item => typeof item.location === 'string' ? item.location : '';
  const resolved = target => realpath(target).catch(() => null);
  const fromNix = target => target && nixRoots.some(root => contains(root, target));
  const pathDirectories = [...new Set(searchPath.split(path.delimiter).filter(entry => path.isAbsolute(entry)).map(entry => path.resolve(entry)))];
  const isExecutable = info => info?.isFile() && (info.mode & 0o111);
  async function executable(name) {
    for (const folder of pathDirectories) {
      const target = path.join(folder, name);
      if (isExecutable(await stat(target).catch(() => null))) return target;
    }
  }
  const agentMcp = createAgentMcp({ home, env, checkParents, optionalStat, fromNix, executable, run,
    fail: (code, message) => { throw new InstallerError(code, message); } });
  const pluginOptions = { home, env, checkParents, optionalStat, fromNix, run, conflict,
    fail: (code, message) => { throw new InstallerError(code, message); } };
  const claudePlugin = createClaudePlugin(pluginOptions);
  const codexPlugin = createCodexPlugin(pluginOptions);
  const pluginAgent = agent => agent === 'codex' ? codexPlugin : claudePlugin;
  async function isUnmanagedInstallation(item, receipts) {
    if (!item?.installed || typeof item.githubUrl !== 'string') return false;
    const location = installationPath(item);
    const target = path.isAbsolute(location) ? path.resolve(location) : location;
    if (path.isAbsolute(target)) {
      const present = await stat(target).catch(error => {
        if (['ENOENT', 'ENOTDIR'].includes(error.code)) return null;
        throw error;
      });
      if (!present) return false;
    }
    if (path.isAbsolute(target) && (fromNix(target) || fromNix(await resolved(target)))) {
      // The old DotCode workspace had its own Nix profiles, but did not create Receipts.
      const workspace = await resolved(path.join(directory, 'workspace'));
      if (!workspace || workspace === directory || !contains(directory, workspace) ||
        !/^[\w-]+\/profile$/.test(path.relative(path.join(workspace, 'apps'), target))) return false;
    }
    for (const receipt of receipts) if (await matchesInstallation(item, target, receipt)) return false;
    return true;
  }

  async function inventory(installations) {
    const { receipts } = await state();
    const visible = await Promise.all(installations.map(item => !item?.installed || isUnmanagedInstallation(item, receipts)));
    return installations.filter((_, index) => visible[index]);
  }

  async function checkUnmanagedInstall(value, kind, receipts, id) {
    for (const item of await loadInstallations()) {
      if (typeof item?.githubUrl !== 'string' || githubKey(item.githubUrl) !== githubKey(value.githubUrl) ||
        (item.kind && item.kind !== kind) || (item.componentId && item.componentId !== id)) continue;
      // Stale or location-less records are shown, but only something still on disk blocks an install.
      if (!path.isAbsolute(installationPath(item)) || !await lstat(item.location).catch(() => null)) continue;
      if (await isUnmanagedInstallation(item, receipts)) {
        const target = installationPath(item);
        const name = typeof item.name === 'string' ? item.name : value.githubUrl.split('/').at(-1);
        throw new InstallerError('CONFLICT', `Unmanaged ${name} blocks this install${target ? ` at ${target}` : ''}. Resolve the existing installation yourself first; DotCode will not change it.`);
      }
    }
  }

  const pluginVersions = (receipts, agent) => receipts.filter(item => item.kind === 'plugin' && item.agent === agent)
    .flatMap(item => [item, item.previous, ...(item.retired ?? [])].filter(Boolean));

  // Read-only: Unmanaged items are shown, never adopted, changed or removed.
  async function unmanaged(installations) {
    installations ??= await loadInstallations();
    const { receipts } = await state();
    const owned = new Set();
    const items = [];
    const warnings = [];
    const entries = async folder => (await readdir(folder).catch(() => [])).filter(name => !name.startsWith('.')).map(name => path.join(folder, name));
    const canonicalPath = async target => {
      const parent = await resolved(path.dirname(target));
      return parent && path.join(parent, path.basename(target));
    };
    for (const receipt of receipts) {
      const kind = kinds.get(receipt.kind);
      for (const agent of activationKeys(receipt, kind)) {
        const target = receipt.activations[agent].path;
        try {
          const info = await optionalStat(target);
          if (info && await kind.ownsActivation(receipt, target, info)) owned.add(await canonicalPath(target));
        } catch {}
      }
    }
    const found = async target => {
      const real = await resolved(target);
      if (!real || fromNix(real) || owned.has(await canonicalPath(target))) return null;
      return stat(real).catch(() => null);
    };
    const readConfig = async target => {
      const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK).catch(() => null);
      if (!handle) return '';
      try { return (await handle.stat()).isFile() ? await handle.readFile('utf8') : ''; }
      finally { await handle.close(); }
    };
    // Aliased PATH entries (merged /usr: /bin -> /usr/bin) are one directory, not duplicates.
    const scanned = new Set();
    for (const bin of pathDirectories) {
      const real = await resolved(bin) ?? bin;
      if (scanned.has(real)) continue;
      scanned.add(real);
      if (await found(bin)) for (const target of await entries(bin)) {
        if (isExecutable(await found(target))) items.push({ kind: 'cli', name: path.basename(target), path: target });
      }
    }
    for (const [agent, folder] of [['codex', '.agents/skills'], ['codex', '.codex/skills'], ['claude', '.claude/skills']]) {
      for (const target of await entries(path.join(home, folder))) if ((await found(target))?.isDirectory()) items.push({ kind: 'skill', name: path.basename(target), agent, path: target });
    }
    for (const [agent, folder, extension] of [['claude', '.claude/agents', '.md'], ['codex', '.codex/agents', '.toml']]) {
      for (const target of await entries(path.join(home, folder))) if (target.endsWith(extension) && (await found(target))?.isFile()) items.push({ kind: 'subagent', name: path.basename(target, extension), agent, path: target });
    }
    const claudePlugins = claudePlugin.installedFile;
    try {
      const managed = new Map();
      for (const receipt of pluginVersions(receipts, 'claude')) {
        try {
          await checkStore(receipt, plugin);
          const { plugin: activation } = await claudePlugin.inspect(receipt);
          managed.set(receipt.activations.plugin.pluginId, activation.registration);
        } catch { /* A conflicting registration is Unmanaged. */ }
      }
      const config = await readConfig(claudePlugins);
      for (const [name, registrations] of Object.entries(JSON.parse(config || '{}').plugins ?? {})) {
        for (const entry of Array.isArray(registrations) ? registrations : [registrations]) {
          if (managed.has(name) && isDeepStrictEqual(entry, managed.get(name))) continue;
          const target = entry?.installPath;
          if (typeof target === 'string' && path.isAbsolute(target) && !fromNix(target) && !fromNix(await resolved(target))) {
            items.push({ kind: 'plugin', name, agent: 'claude', path: target });
          }
        }
      }
    } catch { warnings.push(`Could not read ${claudePlugins}.`); }
    // Codex config controls enablement; a version directory in its cache records installation.
    const codexManaged = new Set();
    for (const receipt of pluginVersions(receipts, 'codex')) {
      try {
        await checkStore(receipt, plugin);
        await codexPlugin.inspect(receipt);
        codexManaged.add(receipt.activations.plugin.path);
      } catch { /* A conflicting cache is Unmanaged. */ }
    }
    const codexCache = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'plugins/cache');
    for (const market of await entries(codexCache)) {
      if (!/^[\w-]+$/.test(path.basename(market)) || !(await found(market))?.isDirectory()) continue;
      for (const plugin of await entries(market)) {
        if (codexManaged.has(plugin) || !validPluginName(path.basename(plugin)) || !(await found(plugin))?.isDirectory()) continue;
        for (const version of await entries(plugin)) {
          if (!/^[\w.+-]+$/.test(path.basename(version)) || !(await optionalStat(version))?.isDirectory() || !(await found(version))?.isDirectory()) continue;
          items.push({ kind: 'plugin', name: `${path.basename(plugin)}@${path.basename(market)}`, agent: 'codex', path: plugin });
          break;
        }
      }
    }
    for (const target of await entries(path.join(home, '.config/systemd/user'))) {
      if (!/\.(?:service|socket|timer|target|path|mount|automount|slice|scope|swap|device)$/.test(target) || !(await found(target))?.isFile()) continue;
      // ponytail: ports from direct declarations, not environment files, drop-ins or arbitrary command arguments.
      const unit = (await readConfig(target)).split(/\r?\n/).filter(line => /^\s*(?:ExecStart|Environment|ListenStream)\s*=/.test(line)).join('\n');
      const ports = [...new Set([...unit.matchAll(/(?:--port[= \t]+|\bPORT=|^\s*ListenStream\s*=\s*(?:[^\s]+:)?)["']?(\d{1,5})\b/gm)].map(match => Number(match[1])).filter(port => port > 0 && port <= 65535))];
      items.push({ kind: 'service', name: path.basename(target), path: target, ports });
    }
    for (const item of installations) {
      if (typeof item?.name === 'string' && await isUnmanagedInstallation(item, receipts)) items.push({ kind: 'app', name: item.name, path: installationPath(item) });
    }
    const order = ['cli', 'skill', 'subagent', 'plugin', 'service', 'app'];
    items.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind) || a.name.localeCompare(b.name) || (a.agent ?? '').localeCompare(b.agent ?? '') || a.path.localeCompare(b.path));
    for (const item of items) if (receipts.some(receipt => receipt.kind === item.kind && receipt.name === item.name)) warnings.push(`Unmanaged ${item.kind} ${item.name} at ${item.path} has the same name as a DotCode Component.`);
    for (const [name, copies] of Map.groupBy(items.filter(item => item.kind === 'cli'), item => item.name)) {
      if (copies.length > 1) warnings.push(`Unmanaged CLI ${name} occurs in multiple PATH entries: ${copies.map(item => item.path).join(', ')}.`);
    }
    const ports = Map.groupBy(items.flatMap(item => (item.ports ?? []).map(port => [port, item.name])), ([port]) => port);
    if (ports.size) {
      const listening = await listeningTcpPorts().catch(() => new Set());
      for (const [port, users] of ports) {
        const names = users.map(([, name]) => name).join(', ');
        if (users.length > 1) warnings.push(`Port ${port} is declared by ${names}.`);
        if (listening.has(port)) warnings.push(`Port ${port} is already listening. Check whether ${names} can use it.`);
      }
    }
    return { items, warnings };
  }

  const freshDetection = detection => detection?.source === detectorSource && !detection.error && /^[\da-f]{40}$/.test(detection.commit)
    && now() - Date.parse(detection.checkedAt) >= 0 && now() - Date.parse(detection.checkedAt) <= 24 * 60 * 60 * 1000;
  const requirePinnedDetection = detection => {
    if (!freshDetection(detection)) throw new InstallerError('CONFLICT', 'Detector result expired. Start a new Install chat turn.');
  };

  const planLifetime = { ui: 15 * 60_000, mcp: 60 * 60_000 };
  function planRecord(id) {
    const record = plans.get(id);
    if (record?.public.status === 'pending' && record.public.expiresAt <= now()) record.public.status = 'expired';
    return record;
  }
  function planStatus(id) {
    const record = planRecord(id);
    if (!record) throw new InstallerError('NOT_FOUND', 'Plan not found.');
    return structuredClone(record.public);
  }
  function listPlans() {
    return [...plans.keys()].map(planStatus).filter(plan => plan.status === 'pending' && plan.source === 'mcp');
  }
  function reject(id) {
    const record = planRecord(id);
    if (record?.public.source !== 'mcp' || record.public.status !== 'pending') throw new InstallerError('INVALID_PLAN', 'Plan is not pending.');
    record.public.status = 'rejected';
    return planStatus(id);
  }

  async function plan(body, detection, origin = 'ui', pinDetection = false, signal) {
    signal?.throwIfAborted();
    if (!body || !['install', 'enable', 'disable', 'uninstall', 'repair', ...versionActions, ...serviceActions, 'delete-model', 'adopt-service', 'unregister-service'].includes(body.action)) throw new InstallerError('INVALID_INPUT', 'Invalid installer action.');
    const { action, githubUrl, subpath, subpaths, recipe, ref, agent } = body;
    if (action === 'delete-model') return planDeleteModel(body, origin);
    if (action === 'adopt-service') return planAdoption(body, origin, signal);
    const installing = action === 'install';
    if (body.sideBySide !== undefined && (typeof body.sideBySide !== 'boolean' || !installing || !['mise', 'nix'].includes(recipe?.backend))) {
      throw new InstallerError('INVALID_INPUT', 'Side-by-side mode requires a CLI install Recipe.');
    }
    let selections = [body];
    if (origin === 'mcp' && installing) {
      const paths = subpaths ?? (subpath === undefined ? [] : [subpath]);
      // ponytail: bound one approval to 20 skills and one other Recipe; expand when more are needed.
      if (!installing || (subpaths !== undefined && (subpath !== undefined || !Array.isArray(subpaths) || !subpaths.length)) ||
          paths.length > 20 || paths.some(path => typeof path !== 'string') || new Set(paths).size !== paths.length ||
          (recipe === undefined ? !paths.length : !isSubagentRecipe(recipe) && !['mise', 'nix', 'appimage', 'mcp', 'plugin'].includes(recipe?.backend) || subpath !== undefined)) {
        throw new InstallerError('INVALID_INPUT', 'Choose distinct skill directories and/or a detected CLI, AppImage, MCP, subagent or plugin Recipe for an install Plan.');
      }
      if (pinDetection) {
        requirePinnedDetection(detection);
        if (paths.some(path => !detection.skillPaths.includes(path))) {
          throw new InstallerError('INVALID_INPUT', 'Select skill directories from the current Detector result.');
        }
      }
      selections = paths.map(subpath => ({ githubUrl, ref, subpath }));
      if (recipe !== undefined) selections.push({ githubUrl, ref, recipe, agent });
    } else if (subpaths !== undefined) {
      throw new InstallerError('INVALID_INPUT', 'Multiple skills require an MCP install Plan.');
    }
    const saved = await state();
    const entries = [];
    const targets = new Set();
    for (const selection of selections) {
      signal?.throwIfAborted();
      let receipt, kind, activationKey, current;
      if (action === 'create-service' || !installing && action !== 'repair' && saved.receipts.some(item => item.id === body.componentId && item.kind === 'service')) {
        entries.push(await planService(body, saved.receipts, origin));
        continue;
      }
      if (action === 'unregister-service' || serviceActions.includes(action) || origin === 'mcp' && !installing && action !== 'repair') throw new InstallerError('INVALID_INPUT', 'Choose a service or a CLI to run as a service.');
      if (installing) {
        const value = source(selection);
        kind = kinds.get(isSubagentRecipe(selection.recipe) ? 'subagent' : installKinds.get(selection.recipe ? selection.recipe.backend : 'files'));
        if (!kind) throw new InstallerError('INVALID_INPUT', 'Unsupported Backend.');
        if (pinDetection && value.ref !== 'HEAD') throw new InstallerError('INVALID_INPUT', 'Use the selected Card’s detected commit.');
        receipt = await kind.planInstall({ value, recipe: selection.recipe, agent: selection.agent, detection, receipts: saved.receipts, pinDetection, signal });
        if (body.sideBySide === true && receipt.kind === 'cli') {
          receipt.sideBySide = true;
          receipt.activations.cli.path = sideBySidePath(receipt);
        }
        for (const { path: target } of Object.values(receipt.activations)) {
          if (targets.has(target)) throw new InstallerError('CONFLICT', `Selected Components share an Activation path: ${target}`);
          targets.add(target);
        }
        current = await checkInstall(receipt, kind, saved.receipts);
      } else {
        receipt = saved.receipts.find(receipt => receipt.id === body.componentId);
        if (!receipt) throw new InstallerError('INVALID_INPUT', 'Choose an installed Component.');
        if (action === 'repair' && receipt.kind !== 'desktop-app') throw new InstallerError('INVALID_INPUT', 'Choose an installed AppImage desktop app.');
        kind = kinds.get(receipt.kind);
        checkCliDependents(receipt, saved.receipts, action);
        if (action === 'enable' || action === 'disable' || action === 'repair') {
          activationKey = kind.activationKey(body.agent, receipt);
          if (!activationKey) throw new InstallerError('INVALID_INPUT', 'Choose an agent.');
        }
        current = await activations(receipt, kind);
        await checkStore(receipt, kind);
      }
      const versionPlan = versionActions.includes(action) ? await planVersion(receipt, kind, action, signal) : undefined;
      entries.push({ receipt, activationKey, current, ...versionPlan });
    }
    signal?.throwIfAborted();
    const components = entries.map(({ receipt, candidate, autostart, updated }) => ({ componentId: receipt.id, version: candidate?.version ?? receipt.version,
      ...(receipt.recipe.variant && { variant: { name: receipt.recipe.variant, asset: receipt.recipe.source.asset } }),
      description: installing && receipt.sideBySide ? `${describeInstall(receipt)} Use the separate launcher at ${receipt.activations.cli.path}. The existing CLI, PATH order and running services stay unchanged.`
        : receipt.kind === 'service' ? describeService(action, receipt, autostart, updated)
        : action === 'repair' ? `Rebuild the menu launcher for ${receipt.name} ${receipt.version} at ${receipt.activations.launcher.path}.${describeAppImageCommand(receipt)} Reuse the installed AppImage without downloading it.`
        : candidate?.kind === 'desktop-app' && plannedCompanionPath(receipt) ? `${action} ${receipt.name}.${describeAppImageCommand(receipt)}`
          : installing && (receipt.recipe.variant || origin === 'mcp' || ['desktop-app', 'mcp', 'subagent', 'plugin'].includes(receipt.kind)) ? describeInstall(receipt) : `${action} ${receipt.name}` }));
    return recordPlan(origin, { action,
      ...(components.length === 1 ? components[0] : { components, description: components.map(component => component.description).join(' ') }),
      ...(entries[0].candidate && { componentName: entries[0].receipt.name, currentVersion: entries[0].receipt.version }),
      ...(entries[0].removedFiles && { removedFiles: entries[0].removedFiles }),
      ...(entries[0].dataFile && { dataPaths: [entries[0].dataFile.path] }),
    }, { entries, raw: saved.raw });
  }

  function planLibraryAdd(card, saveCard) {
    return recordPlan('mcp', { action: 'add-to-library',
      description: `Add ${card.repo} (${card.githubUrl}) to the Library. No software will be installed or changed.`,
    }, { saveCard: () => saveCard(card) });
  }

  async function planTerminal(command, cwd = home, signal) {
    if (typeof command !== 'string' || !command.trim() || command.length > 8192 || /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/u.test(command) ||
        typeof cwd !== 'string' || !path.isAbsolute(cwd) || !validServiceArgs([cwd])) {
      throw new InstallerError('INVALID_INPUT', 'Supply a command of up to 8,192 characters and an absolute working directory.');
    }
    const target = await realpath(cwd);
    const root = await realpath(home);
    const identity = await stat(target);
    if (!contains(root, target) || !identity.isDirectory() || !validServiceArgs([target])) throw new InstallerError('INVALID_INPUT', 'Choose a working directory inside your home directory.');
    signal?.throwIfAborted();
    return recordPlan('mcp', { action: 'terminal', command, cwd: target,
      description: 'Run this shell command as your local account. It is not sandboxed and can change files, services, or contact the network.' }, { terminal: { dev: identity.dev, ino: identity.ino } });
  }

  async function runTerminal({ public: { command, cwd }, terminal: { dev, ino } }) {
    const identity = await stat(cwd).catch(() => null);
    if (identity?.dev !== dev || identity.ino !== ino || await realpath(cwd) !== cwd) throw new InstallerError('CONFLICT', 'The working directory changed. Create a new Plan.');
    const terminalEnv = Object.fromEntries(['PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']
      .filter(key => env[key] !== undefined).map(key => [key, env[key]]));
    const output = ({ stdout = '', stderr = '' }) => ({ stdout: String(stdout).slice(-8000), stderr: String(stderr).slice(-8000) });
    try {
      const result = await run('/bin/sh', ['-c', `exec </dev/null\n${command}`], { cwd, env: { ...terminalEnv, HOME: home }, timeout: 120_000, maxBuffer: 256 * 1024 });
      return { ok: true, ...output(result) };
    } catch (error) {
      // Show output locally. Never forward shell errors or output to the model through plan_status.
      return { ok: false, ...output(error), message: typeof error.code === 'number' ? `Command exited with status ${error.code}.` : 'Command did not complete. It may have timed out or exceeded the output limit.' };
    }
  }

  function recordPlan(origin, details, record) {
    const id = randomUUID();
    const proposal = { id, link: `/#plan-${id}`, source: origin, status: 'pending', ...details, expiresAt: now() + planLifetime[origin] };
    // ponytail: keep recent statuses in memory; add persistence only if Plans must survive restarts.
    for (const [key, record] of plans) {
      if (record.public.status !== 'running' && record.public.expiresAt + planLifetime.mcp < now()) plans.delete(key);
    }
    plans.set(id, { public: proposal, ...record });
    return planStatus(id);
  }

  function describeInstall(receipt) {
    const { githubUrl, subpath, type, attribute, package: packageName, asset, digest } = receipt.recipe.source;
    const variant = receipt.recipe.variant ? `${variantLabel(receipt.recipe.variant)}: ${asset}` : asset;
    if (receipt.kind === 'desktop-app') {
      return `Install AppImage ${receipt.name} ${receipt.version} (${variant}) from ${githubUrl} and add a menu launcher.${describeAppImageCommand(receipt)}${digest ? '' : ' No source digest; the download will be unverified.'}`;
    }
    if (receipt.kind === 'plugin') {
      return `Install plugin ${receipt.name} from ${githubUrl} (${subpath || 'repository root'}, ${receipt.version}) for ${pluginAgentLabel(receipt.agent)} at user scope via ${receipt.activations.plugin.marketplace}. Bundled components stay together.`;
    }
    if (receipt.kind === 'subagent') {
      const agent = receipt.agent === 'codex' ? 'Codex' : 'Claude Code';
      return `Install subagent ${receipt.name} from ${githubUrl} (${subpath}, ${receipt.version}) for ${agent} at ${receipt.activations.subagent.path}.`;
    }
    if (receipt.kind === 'mcp') {
      const agent = receipt.agent === 'codex' ? 'Codex' : 'Claude Code';
      return `Register ${receipt.name} (${mcpInvocation(receipt).join(' ')}) for ${agent} at ${receipt.activations.mcp.path} using ${receipt.recipe.requirements.join(', ')} via Nix. Source: ${githubUrl}.`;
    }
    if (receipt.recipe.backend === 'mise') {
      const { requirements } = receipt.recipe;
      const launcher = receipt.runtime ? ' Use nix-alien via Nix if the installed executable needs a loader the host does not provide.' : '';
      return `Install ${receipt.name} ${receipt.version}${receipt.prerelease ? ' (prerelease)' : ''} via DotCode’s separate mise (${type}:${packageName}) from ${githubUrl}${variant ? ` (${variant})` : ''}${requirements.length ? ` (${requirements.join(', ')} via Nix)` : ''}.${launcher}`;
    }
    if (receipt.kind === 'cli') return `Install CLI ${receipt.name} from ${type === 'flake' ? `the ${githubUrl} flake` : `nixpkgs#${attribute}`} as ${receipt.activations.cli.path}.`;
    return `Install ${receipt.name} from ${githubUrl} (${subpath || 'repository root'}) for Codex and Claude.`;
  }

  async function checkInstall(receipt, kind, receipts) {
    if (!receipt.sideBySide) await checkUnmanagedInstall(receipt.recipe.source, receipt.kind, receipts, receipt.id);
    const current = await activations(receipt, kind, receipts);
    if (receipt.kind === 'cli' && !receipt.sideBySide) await checkCliShadow(receipt.activations.cli.path, receipts);
    await checkStore(receipt, kind, true);
    return current;
  }

  async function checkStore(receipt, kind, installing = false) {
    await checkParents(receipt.storePath);
    const info = await optionalStat(receipt.storePath);
    if (installing ? info : !info || !await kind.ownsStore(receipt, receipt.storePath, info)) conflict(receipt.storePath);
    return info;
  }

  async function removeStore(receipt, kind, target = receipt.storePath) {
    await checkParents(target);
    const info = await optionalStat(target);
    if (!info) return;
    if (!await kind.ownsStore(receipt, target, info)) conflict(target);
    await kind.removeStore(target, receipt);
  }

  async function createActivation(receipt, kind, target, current, key) {
    await checkParents(target);
    await mkdir(path.dirname(target), { recursive: true });
    await kind.createActivation(receipt, target, current, key);
  }

  async function deleteActivation(receipt, kind, target, current) {
    if (kind.deleteActivation) return kind.deleteActivation(receipt, target, current);
    await unlink(target);
  }

  async function execute(id, origin = 'ui', approvedRemovals) {
    if (executing) throw new InstallerError('BUSY', 'Another installer action is running.');
    const approved = planRecord(id);
    if (approved?.public.source !== origin || approved.public.status !== 'pending') throw new InstallerError('INVALID_PLAN', 'Plan expired or already used, or requires a different approval.');
    const { action, removedFiles, dataPaths } = approved.public;
    if (removedFiles?.length && !isDeepStrictEqual(removedFiles, approvedRemovals)) throw new InstallerError('APPROVAL_REQUIRED', 'Approve the listed file removals to continue.');
    const removeData = action === 'uninstall' && approvedRemovals !== undefined && !isDeepStrictEqual(approvedRemovals, []);
    if (removeData && (!dataPaths?.length || !isDeepStrictEqual(dataPaths, approvedRemovals))) {
      throw new InstallerError('INVALID_INPUT', 'Choose only data paths listed in the uninstall Plan.');
    }
    approved.public.status = 'running';
    executing = true;
    try {
      const progress = action === 'update' ? value => { approved.public.progress = value; } : undefined;
      const result = await (approved.terminal ? runTerminal(approved) : approved.saveCard ? approved.saveCard() : applyPlan(approved, removeData, progress));
      approved.public.status = result.ok === false ? 'failed' : 'done';
      return result;
    } catch (error) {
      approved.public.status = 'failed';
      throw error;
    } finally { executing = false; }
  }

  async function applyPlan(approved, removeData, progress) {
    const { entries, public: { action } } = approved;
    const saved = await state();
    if (saved.raw !== approved.raw) throw new InstallerError('CONFLICT', 'Receipts changed. Create a new plan.');
    if (action === 'delete-model') return deleteModel(entries[0], saved.receipts);
    const { receipt } = entries[0];
    if (action === 'adopt-service') {
      if ((await service.inspect(receipt)).state !== 'active') fail('CONFLICT', 'The service is no longer running. Review its current state first.');
      await save([...saved.receipts, receipt]);
      return { ok: true };
    }
    if (action === 'unregister-service') {
      await service.checkUnregister(receipt);
      await save(saved.receipts.filter(item => item.id !== receipt.id));
      return { ok: true };
    }
    if (receipt.kind === 'service') return applyService(entries[0], action, saved.receipts, removeData);
    for (const { receipt, current } of entries) {
      const kind = kinds.get(receipt.kind);
      const latest = action === 'install' ? await checkInstall(receipt, kind, saved.receipts) : await activations(receipt, kind);
      if (!isDeepStrictEqual(latest, current)) throw new InstallerError('CONFLICT', 'Activations changed. Create a new plan.');
    }
    if (action === 'install') {
      await installComponents(entries, saved);
      return { ok: true, installed: entries.map(({ receipt }) => {
        const { name, version, kind, recipe, activations } = receipt;
        const cli = kind === 'cli' ? { backend: recipe.backend, path: activations.cli.path } : undefined;
        return { name, version, ...(cli && { cli }) };
      }) };
    }
    if (action === 'update' || action === 'rollback') return changeVersion(entries[0], saved, progress);
    await manageComponent(entries[0], action, saved);
    return { ok: true };
  }

  async function planVersion(receipt, kind, action, signal) {
    if (!supportsVersions(receipt)) throw new InstallerError('INVALID_INPUT', 'Version management is available for skills, CLIs, AppImages, and plugins.');
    if (receipt.pinnedVersion && action === 'update') throw new InstallerError('PINNED', 'Unpin this Component before updating.');
    if (action === 'rollback') {
      if (!receipt.previous) throw new InstallerError('INVALID_INPUT', 'No rollback version is available.');
      await verifyVersion(receipt.previous, kind);
      return { candidate: receipt.previous, ...(receipt.kind === 'skill' && {
        removedFiles: await removedSkillFiles(receipt, await skillFiles(receipt.previous.storePath)),
      }) };
    }
    if (action !== 'update') return;
    const selected = receipt.recipe.source;
    const skillSource = receipt.kind === 'skill' ? await github.detect(selected.githubUrl, { ref: selected.ref, signal, skillsOnly: true }) : undefined;
    if (skillSource) requireSkill(selected, skillSource.detection);
    const latestReceipt = kind.latestReceipt ?? cliBackends.get(receipt.recipe.backend)?.latestReceipt;
    const refreshed = await latestReceipt?.(receipt, signal);
    const version = refreshed?.version ?? skillSource?.detection.commit ?? (selected.type === 'nixpkgs' ? await nixpkgsVersion(signal)
      : (await github.repository(selected.githubUrl, selected.ref)).version);
    if (version === receipt.version) return;
    const retained = [receipt.previous, ...(receipt.retired ?? [])].find(old => old?.version === version);
    if (retained && refreshed?.recipe.source.asset && !isDeepStrictEqual(retained.recipe, refreshed.recipe)) {
      throw new InstallerError('INVALID_SOURCE', 'Published asset metadata changed for a retained version.');
    }
    const candidate = retained ?? refreshed ?? (skillSource
      ? { ...versionRecord(receipt), version, storePath: skillStorePath(receipt.id, version), storeIdentity: undefined, installedAt: new Date(now()).toISOString() }
      : await nix.versionReceipt(receipt, selected, version, signal));
    if (candidate.name !== receipt.name) throw new InstallerError('CONFLICT', 'The new version changes the CLI name.');
    if (receipt.kind === 'plugin') {
      if (retained) await verifyVersion(candidate, kind);
      else await activations(candidate, kind, []);
    } else if (!retained) {
      candidate.activations = receipt.kind === 'desktop-app' ? { launcher: receipt.activations.launcher } : receipt.activations;
      if (receipt.sideBySide) candidate.sideBySide = true;
    }
    await checkStore(candidate, kind, !retained);
    if (!skillSource) return { candidate };
    const prefix = selected.subpath ? `${selected.subpath}/` : '';
    const nextFiles = retained ? await skillFiles(retained.storePath) : skillSource.tree
      .filter(entry => entry.path.startsWith(prefix) && entry.type === 'blob' && !entry.path.split('/').includes('.git'))
      .map(entry => entry.path.slice(prefix.length));
    return { candidate, removedFiles: await removedSkillFiles(receipt, nextFiles) };
  }

  async function skillFiles(root) {
    const files = [];
    const walk = async relative => {
      const folder = path.join(root, relative);
      if (!(await optionalStat(folder))?.isDirectory()) conflict(folder);
      for (const entry of await readdir(folder, { withFileTypes: true })) {
        const name = path.join(relative, entry.name);
        if (entry.isDirectory()) await walk(name);
        else files.push(name);
      }
    };
    await walk('');
    return files;
  }

  async function removedSkillFiles(receipt, nextFiles) {
    const remaining = new Set(nextFiles);
    return (await skillFiles(receipt.storePath)).filter(name => !remaining.has(name)).sort();
  }

  async function verifyVersion(receipt, kind) {
    if (receipt.kind === 'skill') {
      await checkStore(receipt, kind);
      await verifySkill(receipt.storePath);
    } else if (receipt.kind === 'plugin') {
      await checkStore(receipt, kind);
      if ((await activations(receipt, kind)).plugin.enabled) conflict(receipt.activations.plugin.path);
    } else if (kind.verifyStore) await kind.verifyStore(receipt);
    else await cliBackends.get(receipt.recipe.backend).verifyStore(receipt);
  }

  async function switchPluginVersion(receipt, candidate, current, saved, existing) {
    const adapter = pluginAgent(receipt.agent);
    const enabled = current.plugin.enabled;
    let registered = existing, switching = false;
    try {
      if (!existing) {
        await adapter.install(candidate, current, false);
        registered = true;
      }
      await verifyVersion(candidate, plugin);
      await checkStore(receipt, plugin);
      const latest = (await adapter.inspect(receipt)).plugin;
      // Publishing the new Codex registration changes the shared config stamp.
      const approved = existing ? current.plugin : { ...current.plugin, ...('configStamp' in latest && { configStamp: latest.configStamp }) };
      if (!isDeepStrictEqual(latest, approved) || (await state()).raw !== saved.raw) {
        fail('CONFLICT', 'Activations or Receipts changed. Create a new plan.');
      }
      switching = true;
      await adapter.setEnabled(candidate, enabled);
      await adapter.setEnabled(receipt, false);
      candidate.activations = { plugin: { ...candidate.activations.plugin, enabled } };
      candidate.previous.activations = { plugin: { ...receipt.activations.plugin, enabled: false } };
      await save(saved.receipts.map(item => item.id === receipt.id ? candidate : item));
    } catch (error) {
      if (error.code === 'RECOVERY_FAILED') throw error;
      try {
        if (switching) await adapter.setEnabled(receipt, enabled);
        if (registered) {
          if (existing && switching) await adapter.setEnabled(candidate, false);
          if (!existing) await adapter.uninstall(candidate, undefined, { retiring: true });
        }
      } catch (recovery) {
        fail('RECOVERY_FAILED', `${error.message} Could not restore plugin registrations: ${recovery.message}. Both Store versions were kept.`);
      }
      throw error;
    }
  }

  async function replaceActivation(from, to, kind, target, key) {
    const temporary = `${target}.dotcode-${randomUUID()}`;
    await createActivation(to, kind, temporary, undefined, key);
    try {
      const info = await optionalStat(target);
      if (!info || !await kind.ownsActivation(from, target, info)) conflict(target);
      await rename(temporary, target);
    } finally { await rm(temporary, { force: true }); }
  }

  async function switchVersion(receipt, candidate, kind, current, saved, removedFiles) {
    const currentStore = await checkStore(receipt, kind);
    await checkStore(candidate, kind);
    // Legacy skills lack Store identity; record the checked directory before retaining it.
    if (receipt.kind === 'skill') candidate.previous.storeIdentity = skillStoreIdentity(currentStore);
    const latest = await activations(receipt, kind);
    if (!isDeepStrictEqual(latest, current) || (await state()).raw !== saved.raw) {
      throw new InstallerError('CONFLICT', 'Activations or Receipts changed. Create a new plan.');
    }
    if (removedFiles && !isDeepStrictEqual(await removedSkillFiles(receipt, await skillFiles(candidate.storePath)), removedFiles)) {
      throw new InstallerError('FILES_CHANGED', 'The list of files to remove changed. Review a new Plan before continuing.');
    }
    const nextActivations = { ...current };
    const undo = [];
    try {
      if (receipt.kind === 'desktop-app') {
        const command = await prepareAppImageCompanion(candidate, receipt);
        if (!command) delete nextActivations.companion;
        else if (!current.companion) {
          await checkAppImageCommand(command.path, saved.receipts);
          await createActivation(candidate, kind, command.path, undefined, 'companion');
          undo.push(() => removeAppImageCommand(candidate, command.path));
          nextActivations.companion = { ...command, enabled: true };
        }
        candidate.activations = nextActivations;
      }
      for (const [key, { path: target, enabled }] of Object.entries(current)) if (enabled) {
        if (!(key in nextActivations)) {
          await removeAppImageCommand(receipt, target);
          undo.push(() => createActivation(receipt, kind, target, undefined, key));
        } else {
          await replaceActivation(receipt, candidate, kind, target, key);
          undo.push(() => replaceActivation(candidate, receipt, kind, target, key));
        }
      }
      await save(saved.receipts.map(item => {
        if (item.id === receipt.id) return { ...candidate, activations: nextActivations };
        if (item.kind === 'service' && item.recipe.cliId === receipt.id) {
          return serviceReceipt(candidate, item.recipe, item.installedAt);
        }
        return item;
      }));
    } catch (error) {
      for (const restore of undo.reverse()) {
        try { await restore(); }
        catch (recovery) {
          throw new InstallerError('RECOVERY_FAILED', `Could not restore Activations: ${recovery.message}. Both Store versions were kept.`);
        }
      }
      throw error;
    }
  }

  async function changeVersion({ receipt, candidate, current, removedFiles }, saved, progress) {
    if (!candidate) return { ok: true, message: 'Already up to date.' };
    const kind = kinds.get(receipt.kind);
    const stored = [receipt.previous, ...(receipt.retired ?? [])].filter(Boolean);
    const existing = stored.some(old => old.version === candidate.version);
    progress?.({ stage: existing ? 'verifying' : 'preparing' });
    if (existing) await verifyVersion(candidate, kind);
    else {
      await checkStore(candidate, kind, true);
      await kind.installStore(candidate, progress);
    }
    progress?.({ stage: 'switching' });
    const retired = stored.filter(old => old.version !== candidate.version);
    const previous = versionRecord(receipt);
    const next = { ...candidate, previous, ...(retired.length && { retired }),
      ...(receipt.pinnedVersion && { pinnedVersion: candidate.version }) };
    const stopped = [];
    const restart = async () => {
      const failures = [];
      for (const dependent of stopped) try { await service.start(dependent); }
      catch (error) { failures.push(`Could not restart ${dependent.name}: ${error.message}`); }
      return failures;
    };
    try {
      for (const dependent of serviceDependents(receipt, saved.receipts)) {
        const { state } = await service.inspect(dependent);
        if (runningService(state)) {
          stopped.push(dependent);
          await service.stop(dependent);
        }
      }
      if (receipt.kind === 'plugin') await switchPluginVersion(receipt, next, current, saved, existing);
      else await switchVersion(receipt, next, kind, current, saved, removedFiles);
    } catch (error) {
      if (error.code !== 'RECOVERY_FAILED') {
        const failures = await restart();
        if (!existing) await removeStore(candidate, kind);
        if (failures.length) fail('RECOVERY_FAILED', `${error.message} ${failures.join(' ')}`);
      }
      throw error;
    }
    progress?.({ stage: 'finishing' });
    const warnings = await restart();
    if (retired.length) warnings.push(...await collectRetired(receipt.id).catch(error => [`Version switched, but cleanup could not finish: ${error.message}`]));
    return { ok: true, warnings };
  }

  async function collectRetired(componentId) {
    const saved = await state();
    const activePaths = new Set(saved.receipts.flatMap(item => [item.storePath, item.previous?.storePath]));
    const warnings = [];
    let changed = false;
    for (const receipt of saved.receipts) {
      if (!receipt.retired?.length || (componentId && receipt.id !== componentId)) continue;
      const kind = kinds.get(receipt.kind);
      const retained = [];
      for (const old of receipt.retired) {
        try {
          if (!activePaths.has(old.storePath) && !await versionInUse(old)) {
            if (old.kind === 'plugin') await uninstallRetainedPlugin(old, { retiring: true });
            await removeStore(old, kind);
            changed = true;
            continue;
          }
        } catch { /* Keep the record for a later retry. */ }
        retained.push(old);
        warnings.push(`Kept ${old.version}: still in use or could not be safely removed.`);
      }
      receipt.retired = retained.length ? retained : undefined;
    }
    if (changed) await save(saved.receipts);
    return warnings;
  }

  async function uninstallRetainedPlugin(receipt, options) {
    const adapter = pluginAgent(receipt.agent);
    const current = await adapter.inspectRetained(receipt, options);
    if (!current) return;
    if (!options?.retiring) await checkStore(receipt, plugin);
    return adapter.uninstall(receipt, current, options);
  }

  async function retryCleanup() {
    if (executing) return;
    executing = true;
    try { await collectRetired(); }
    finally { executing = false; }
  }

  async function versionInUse(receipt, removing = {}) {
    const roots = [receipt.storePath, receipt.outputPath, receipt.kind === 'desktop-app' && appImageIntegration(receipt)].filter(Boolean);
    const matches = target => roots.some(root => contains(root, target.replace(/ \(deleted\)$/, '')));
    const ignored = new Set(Object.values(removing).filter(activation => activation.enabled).map(activation => activation.path));
    // ponytail: find references in the supported Activation directories, not arbitrary paths in home.
    for (const folder of new Set(Object.values(receipt.activations).map(({ path: target }) => path.dirname(target)))) {
      await checkParents(path.join(folder, '_'));
      for (const name of await readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
        const target = path.join(folder, name);
        if (!ignored.has(target) && matches(await resolved(target) ?? '')) return true;
      }
    }
    // A running CLI or skill script may still use its version after Activation switches.
    if (process.platform === 'linux') for (const pid of await readdir('/proc')) if (/^\d+$/.test(pid)) {
      for (const key of ['exe', 'cwd']) {
        if (matches(await readlink(`/proc/${pid}/${key}`).catch(() => ''))) return true;
      }
      const args = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '');
      if (args.split('\0').some(matches)) return true;
    }
    return false;
  }

  async function manageComponent({ receipt: planned, activationKey, current }, action, { receipts, raw }) {
    const receipt = receipts.find(item => item.id === planned.id);
    const kind = kinds.get(receipt.kind);
    await checkStore(receipt, kind);
    if (action === 'pin' || action === 'unpin') {
      await save(receipts.map(item => item.id === receipt.id ? { ...receipt, pinnedVersion: action === 'pin' ? receipt.version : undefined } : item));
      return;
    }
    if (action === 'uninstall') {
      const versions = [receipt, receipt.previous, ...(receipt.retired ?? [])].filter(Boolean);
      const quarantined = [];
      const removed = [];
      let restoreActivation;
      try {
        if (receipt.kind === 'plugin' && versions.length > 1) {
          const restores = [];
          restoreActivation = async () => {
            for (const restore of restores.reverse()) await restore();
          };
          for (const version of versions.slice(1)) {
            const restore = await uninstallRetainedPlugin(version);
            if (restore) restores.push(restore);
          }
          // Removing retained registrations can change the Codex config stamp.
          restores.push(await kind.uninstallActivation(receipt));
        } else if (kind.uninstallActivation) restoreActivation = await kind.uninstallActivation(receipt, current);
        for (const version of versions) {
          await checkParents(version.storePath);
          if (version !== receipt && !await optionalStat(version.storePath)) continue;
          await checkStore(version, kind);
          if (version.kind === 'desktop-app') await appImageIntegrationFiles(version);
          if (supportsVersions(receipt) && await versionInUse(version, current)) throw new InstallerError('CONFLICT', 'A Store version is still in use.');
          const target = `${version.storePath}.remove-${randomUUID()}`;
          await rename(version.storePath, target);
          quarantined.push({ version, target });
        }
        for (const agent of activationKeys(receipt, kind)) if (!kind.uninstallActivation && current[agent].enabled) {
          await deleteActivation(receipt, kind, current[agent].path);
          removed.push(current[agent].path);
        }
        await save(receipts.filter(item => item.id !== receipt.id));
      } catch (error) {
        for (const { version, target } of quarantined.reverse()) await rename(target, version.storePath);
        for (const target of removed) await createActivation(receipt, kind, target);
        if (restoreActivation) await restoreActivation();
        // Claude can restore inside a failed uninstall before returning a callback.
        if ((restoreActivation || receipt.kind === 'plugin') &&
            !isDeepStrictEqual(JSON.parse(raw).receipts, receipts)) await save(receipts);
        throw error;
      }
      for (const { version, target } of quarantined) await removeStore(version, kind, target);
      return;
    }
    if (action === 'repair') return repairAppImage(receipt, current, { receipts, raw });
    const target = current[activationKey].path;
    const enabled = action === 'enable';
    if (enabled === current[activationKey].enabled) return;
    if (receipt.kind === 'desktop-app' && enabled) {
      if (activationKey === 'companion') {
        await checkAppImageCommand(target, receipts.filter(item => item.id !== receipt.id));
        if (!await appImageCommand(receipt)) fail('INVALID_SOURCE', 'Use Repair to restore the companion CLI files first.');
      } else await prepareAppImageIntegration(receipt);
    }
    if (enabled) await createActivation(receipt, kind, target, current);
    else await deleteActivation(receipt, kind, target, current);
    try {
      receipt.activations = { ...receipt.activations, [activationKey]: { ...receipt.activations[activationKey], enabled } };
      await save(receipts.map(item => item.id === receipt.id ? receipt : item));
    } catch (error) {
      if (enabled) await deleteActivation(receipt, kind, target);
      else await createActivation(receipt, kind, target);
      throw error;
    }
  }

  async function installComponents(entries, saved) {
    const installed = [];
    try {
      for (const { receipt, current } of entries) {
        const kind = kinds.get(receipt.kind);
        await checkStore(receipt, kind, true);
        await kind.installStore(receipt);
        const created = [];
        installed.push({ receipt, kind, created });
        if (receipt.kind === 'desktop-app') {
          const command = await prepareAppImageCompanion(receipt);
          if (command) {
            await checkAppImageCommand(command.path, [...saved.receipts, ...entries.filter(item => item.receipt !== receipt).map(item => item.receipt)]);
            receipt.activations.companion = command;
          }
        }
        await activations(receipt, kind, saved.receipts);
        for (const agent of activationKeys(receipt, kind)) {
          const target = receipt.activations[agent].path;
          await (kind.installActivation ? kind.installActivation(receipt, current) : createActivation(receipt, kind, target));
          created.push(target);
          receipt.activations[agent].enabled = true;
        }
      }
      const { raw } = await state();
      if (raw !== saved.raw) throw new InstallerError('CONFLICT', 'Receipts changed. Create a new plan.');
      await save([...saved.receipts, ...entries.map(({ receipt }) => receipt)]);
    } catch (error) {
      for (const { receipt, kind, created } of installed.reverse()) {
        if (error.code === 'RECOVERY_FAILED' && receipt.kind === 'plugin' && !created.length) continue;
        for (const target of created) {
          if (kind.uninstallActivation) await kind.uninstallActivation(receipt);
          else if (kind.deleteActivation) await deleteActivation(receipt, kind, target);
          else {
            const info = await optionalStat(target);
            if (info && await kind.ownsActivation(receipt, target, info)) await unlink(target);
          }
        }
        await removeStore(receipt, kind);
      }
      throw error;
    }
  }

  const agentNames = ['codex', 'claude'];
  const skillId = value => componentId(value, value.subpath);
  const skillStoreIdentity = fileIdentity;
  const skillStorePath = (id, version, outputName) => storeVersionPath('store/skills', id, version, outputName);
  const skillActivationPath = (agent, name) => path.join(home, agent === 'codex' ? '.agents' : '.claude', 'skills', name);

  async function detectSkill(value, detection, pinDetection) {
    if (value.ref === 'HEAD' && (pinDetection || freshDetection(detection))) {
      if (!detection.skillPaths.includes(value.subpath)) throw new InstallerError('NOT_SKILL', 'No SKILL.md or skill.md in that directory.');
      return detection.commit;
    }
    const { detection: current } = await github.detect(value.githubUrl, { ref: value.ref, skillsOnly: true });
    requireSkill(value, current);
    return current.commit;
  }

  function requireSkill(value, detection) {
    if (!detection.skillPaths.includes(value.subpath)) throw new InstallerError('NOT_SKILL', 'No standalone SKILL.md or skill.md in that directory.');
  }

  async function verifySkill(target) {
    await checkTree(target);
    if (!(await Promise.all(['SKILL.md', 'skill.md'].map(name => optionalStat(path.join(target, name))))).some(info => info?.isFile())) throw new InstallerError('INVALID_SOURCE', 'Checkout has no skill marker.');
  }

  async function checkTree(target, label = 'Skill contents') {
    const info = await lstat(target);
    // ponytail: add validated internal symlinks when needed.
    if (!info.isDirectory() && !info.isFile()) throw new InstallerError('INVALID_SOURCE', `${label} must be regular files and directories.`);
    if (info.isDirectory()) for (const name of await readdir(target)) if (name !== '.git') await checkTree(path.join(target, name), label);
  }

  async function withCheckout(receipt, useCheckout) {
    const stagingRoot = path.join(directory, 'staging');
    await checkParents(path.join(stagingRoot, 'checkout'));
    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    const temporary = await mkdtemp(path.join(stagingRoot, `${receipt.kind}-`));
    const checkoutDirectory = path.join(temporary, 'checkout');
    await mkdir(checkoutDirectory);
    const git = args => run('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: checkoutDirectory, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120000, maxBuffer: 1024 * 1024 });
    try {
      await git(['init']);
      await git(['remote', 'add', 'origin', receipt.recipe.source.githubUrl + '.git']);
      await git(['fetch', '--depth=1', '--filter=blob:none', 'origin', receipt.version]);
      if (receipt.recipe.source.subpath && receipt.kind !== 'plugin') await git(['sparse-checkout', 'set', '--no-cone', '/' + receipt.recipe.source.subpath + (receipt.kind === 'skill' ? '/' : '')]);
      await git(['checkout', '--detach', 'FETCH_HEAD']);
      if ((await git(['rev-parse', 'HEAD'])).stdout.trim() !== receipt.version) throw new Error('Checkout does not match the pinned commit.');
      await useCheckout(checkoutDirectory, temporary);
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }

  async function checkoutSkill(receipt) {
    await withCheckout(receipt, async (checkoutDirectory, temporary) => {
      const skillDirectory = path.join(checkoutDirectory, receipt.recipe.source.subpath);
      await checkParents(path.join(skillDirectory, 'SKILL.md'));
      await verifySkill(skillDirectory);
      await checkParents(receipt.storePath);
      if (await optionalStat(receipt.storePath)) conflict(receipt.storePath);
      await mkdir(path.dirname(receipt.storePath), { recursive: true, mode: 0o700 });
      const payload = path.join(temporary, 'payload');
      await cp(skillDirectory, payload, { recursive: true, errorOnExist: true, force: false, filter: target => path.basename(target) !== '.git' });
      await checkStore(receipt, skill, true);
      receipt.storeIdentity = skillStoreIdentity(await lstat(payload));
      await rename(payload, receipt.storePath);
    });
  }

  const skill = {
    backend: 'files',
    activationKeys: agentNames,
    activationKey: agent => agentNames.includes(agent) ? agent : undefined,
    validReceipt(receipt, value, ids) {
      const validActivation = agentNames.every(agent => receipt.activations?.[agent]?.path === skillActivationPath(agent, receipt.name));
      return receipt.recipe.backend === skill.backend && validReceiptIdentity(receipt, skillId(value), ids)
        && (receipt.storeIdentity === undefined || (typeof receipt.storeIdentity === 'string' && /^\d+:\d+:\d+$/.test(receipt.storeIdentity)))
        && receipt.storePath === skillStorePath(receipt.id, receipt.version) && validActivation;
    },
    async planInstall({ value, detection, receipts, pinDetection }) {
      const id = availableId(receipts, skillId(value));
      const name = value.subpath.split('/').at(-1) || value.githubUrl.split('/').at(-1);
      if (!/^[\w.-]{1,100}$/.test(name)) throw new InstallerError('INVALID_INPUT', 'Skill directory name is too long.');
      const version = await detectSkill(value, detection, pinDetection);
      const activations = Object.fromEntries(agentNames.map(agent => [agent, { path: skillActivationPath(agent, name) }]));
      return { id, name, kind: 'skill', recipe: { backend: skill.backend, source: value }, version, storePath: skillStorePath(id, version), installedAt: new Date(now()).toISOString(), activations };
    },
    installStore: checkoutSkill,
    ownsStore: (receipt, _target, info) => info.isDirectory() &&
      (receipt.storeIdentity === undefined || receipt.storeIdentity === skillStoreIdentity(info)),
    removeStore: target => rm(target, { recursive: true }),
    createActivation: (receipt, target) => symlink(receipt.storePath, target),
    ownsActivation: async (receipt, target, info) => info.isSymbolicLink() && path.resolve(path.dirname(target), await readlink(target)) === receipt.storePath,
  };

  const subagentId = value => componentId(value, `subagent\n${value.subpath}`);
  const subagentStorePath = (id, version, agent) => storeVersionPath('store/subagents', id, version) + subagentExtensions[agent];
  const subagentActivationPath = (agent, name) => path.join(home, `.${agent}`, 'agents', name + subagentExtensions[agent]);
  const subagentDigest = bytes => createHash('sha256').update(bytes).digest('hex');
  const subagent = {
    activationKeys: ['subagent'],
    activationKey: (agent, receipt) => agent === undefined || agent === receipt.agent ? 'subagent' : undefined,
    validReceipt(receipt, value, ids) {
      const { agent, name, version, recipe, id } = receipt;
      return isSubagentRecipe(recipe) && subagentFormat(value.subpath) === agent && agentNames.includes(agent) &&
        validReceiptIdentity(receipt, subagentId(value), ids) && !name.startsWith('.') &&
        isDeepStrictEqual(recipe, subagentRecipe(value, version, { agent, name, subpath: value.subpath })) &&
        /^[\da-f]{64}$/.test(receipt.storeDigest) && receipt.storePath === subagentStorePath(id, version, agent) &&
        receipt.activations?.subagent?.path === subagentActivationPath(agent, name);
    },
    async planInstall({ value, recipe, agent, receipts, detection, pinDetection, signal }) {
      const invalid = () => new InstallerError('INVALID_INPUT', 'Choose a detected subagent Recipe without overriding its native agent.');
      if (agent !== undefined || value.subpath || !subagentFormat(recipe.source?.subpath)) throw invalid();
      if (pinDetection) requirePinnedDetection(detection);
      const selected = value.ref === 'HEAD' && freshDetection(detection) && detection.subagents
        ? detection.subagents.map(entry => subagentRecipe(value, detection.commit, entry))
        : (await detect(value, pinDetection ? detection : undefined, signal)).candidates.filter(candidate => candidate.kind === 'subagent').map(candidate => candidate.recipe);
      if (!selected.some(candidate => isDeepStrictEqual(candidate, recipe))) throw invalid();
      const { source, name, version } = recipe;
      const id = availableId(receipts, subagentId(source));
      return { id, name, kind: 'subagent', agent: recipe.agent, recipe, version, storePath: subagentStorePath(id, version, recipe.agent),
        installedAt: new Date(now()).toISOString(), activations: { subagent: { path: subagentActivationPath(recipe.agent, name) } } };
    },
    async installStore(receipt) {
      await withCheckout(receipt, async checkoutDirectory => {
        const target = path.join(checkoutDirectory, receipt.recipe.source.subpath);
        await checkParents(target);
        const info = await optionalStat(target);
        if (!info?.isFile() || info.size > maxSubagentBytes) throw new InstallerError('INVALID_SOURCE', 'Checkout has no regular subagent file.');
        const bytes = await readFile(target);
        if (subagentName(receipt.agent, bytes.toString('utf8')) !== receipt.name) {
          throw new InstallerError('INVALID_SOURCE', 'Checkout does not match the selected subagent.');
        }
        await checkStore(receipt, subagent, true);
        await mkdir(path.dirname(receipt.storePath), { recursive: true, mode: 0o700 });
        receipt.storeDigest = subagentDigest(bytes);
        await writeFile(receipt.storePath, bytes, { flag: 'wx', mode: 0o400 });
      });
    },
    ownsStore: async (receipt, target, info) => info.isFile() && info.size <= maxSubagentBytes &&
      subagentDigest(await readFile(target)) === receipt.storeDigest,
    removeStore: target => unlink(target),
    createActivation: skill.createActivation,
    ownsActivation: skill.ownsActivation,
    async deleteActivation(receipt, target) {
      await checkParents(target);
      const info = await optionalStat(target);
      if (!info || !await subagent.ownsActivation(receipt, target, info)) conflict(target);
      await unlink(target);
    },
  };

  const pluginId = (value, { name, marketplacePath, agent }) => componentId(value, `${agent ? agent + '\n' : ''}plugin\n${marketplacePath ?? '-'}\n${value.subpath}\n${name}`);
  const pluginStorePath = (id, version) => storeVersionPath('store/plugins', id, version);
  const plugin = {
    activationKeys: ['plugin'],
    activationKey: (agent, receipt) => agent === undefined || agent === receipt.agent ? 'plugin' : undefined,
    validReceipt(receipt, value, ids) {
      const { recipe, name, id, version, storePath, storeIdentity, agent, pluginRegistration, pluginCacheIdentity } = receipt;
      const entry = { name, subpath: value.subpath, marketplacePath: recipe.marketplacePath, agent: recipe.agent };
      const { enabled, ...activation } = receipt.activations?.plugin ?? {};
      const adapter = pluginAgent(agent);
      return agent === (recipe.agent ?? 'claude') && validPluginCandidate(entry) && validReceiptIdentity(receipt, pluginId(value, entry), ids) &&
        isDeepStrictEqual(recipe, pluginRecipe(value, version, entry)) && storePath === pluginStorePath(id, version) &&
        /^\d+:\d+:\d+$/.test(storeIdentity) && /^\d+:\d+:\d+$/.test(pluginCacheIdentity) && typeof enabled === 'boolean' &&
        isDeepStrictEqual(activation, adapter.activation(name, id, version)) && adapter.validRegistration(pluginRegistration, activation.path);
    },
    async planInstall({ value, recipe, agent, receipts, detection, pinDetection, signal }) {
      const invalid = () => new InstallerError('INVALID_INPUT', 'Choose a detected plugin Recipe without overriding its agent or pin.');
      if (agent !== undefined || value.subpath || !validPluginCandidate({ ...recipe, subpath: recipe.source?.subpath })) throw invalid();
      const candidates = (await detect(value, pinDetection ? detection : undefined, signal)).candidates;
      if (!candidates.some(candidate => candidate.kind === 'plugin' && isDeepStrictEqual(candidate.recipe, recipe))) throw invalid();
      return plugin.versionReceipt(availableId(receipts, pluginId(recipe.source, recipe)), recipe);
    },
    versionReceipt(id, recipe) {
      const { name, version, agent = 'claude' } = recipe;
      return { id, name, version, kind: 'plugin', agent, recipe, storePath: pluginStorePath(id, version),
        installedAt: new Date(now()).toISOString(), activations: { plugin: pluginAgent(agent).activation(name, id, version) } };
    },
    async latestReceipt(receipt, signal) {
      const { source: selected } = receipt.recipe;
      const { detection } = await github.detect(selected.githubUrl, { ref: selected.ref, signal });
      const recipe = { ...receipt.recipe, version: detection.commit };
      if (!detection.plugins?.some(entry => isDeepStrictEqual(pluginRecipe(selected, detection.commit, entry), recipe))) {
        fail('INVALID_SOURCE', 'The selected plugin was not found at the new revision.');
      }
      return plugin.versionReceipt(receipt.id, recipe);
    },
    async installStore(receipt) {
      await withCheckout(receipt, async (checkout, temporary) => {
        const { name, source: { subpath }, marketplacePath } = receipt.recipe;
        const selected = path.join(checkout, subpath);
        const { agent } = receipt;
        const invalid = () => new InstallerError('INVALID_SOURCE', `Checkout does not match the selected ${pluginAgentLabel(agent)} plugin.`);
        async function manifest(root, file) {
          const target = path.join(root, file);
          await checkParents(target);
          const info = await optionalStat(target);
          if (!info) return undefined;
          if (!info.isFile() || info.size > 128 * 1024) throw invalid();
          try {
            const value = JSON.parse(await readFile(target, 'utf8'));
            if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
            return value;
          } catch { throw invalid(); }
        }
        const definition = await manifest(selected, pluginManifest(agent));
        let entry = { name };
        if (marketplacePath !== undefined) {
          const catalog = await manifest(path.join(checkout, marketplacePath), marketplaceManifest(agent));
          const entries = Array.isArray(catalog?.plugins) ? catalog.plugins.filter(item => item?.name === name) : [];
          const local = localPluginPath(catalog, entries[0]?.source, agent);
          if (entries.length !== 1 || local === undefined || path.join(checkout, marketplacePath, local) !== selected) throw invalid();
          entry = entries[0];
        } else if (definition?.name !== name) throw invalid();
        if (!pinnedPlugin(agent, definition, entry)) throw invalid();
        // ponytail: accept only regular checkout content; validate internal links and submodules when needed.
        await checkTree(checkout, 'Plugin checkout');
        const payload = path.join(temporary, 'marketplace');
        const catalogPath = path.join(payload, marketplaceManifest(agent));
        await mkdir(path.dirname(catalogPath), { recursive: true, mode: 0o700 });
        await rename(checkout, path.join(payload, pluginCheckout));
        // A private, single-entry marketplace prevents install/remove from acting on sibling plugins.
        const local = `./${path.join(pluginCheckout, subpath)}`;
        const market = { name: receipt.activations.plugin.marketplace, owner: { name: 'DotCode' }, plugins: [{ ...entry, source: agent === 'codex' ? { source: 'local', path: local } : local }] };
        await writeFile(catalogPath, JSON.stringify(market), { flag: 'wx', mode: 0o600 });
        await checkStore(receipt, plugin, true);
        await mkdir(path.dirname(receipt.storePath), { recursive: true, mode: 0o700 });
        receipt.storeIdentity = skillStoreIdentity(await lstat(payload));
        await rename(payload, receipt.storePath);
      });
    },
    ownsStore: (receipt, target, info) => info.isDirectory() && receipt.storeIdentity === skillStoreIdentity(info),
    removeStore: skill.removeStore,
    inspectActivation: (receipt, installing) => pluginAgent(receipt.agent).inspect(receipt, installing),
    installActivation: (receipt, current) => pluginAgent(receipt.agent).install(receipt, current),
    createActivation: (receipt, _target, current) => pluginAgent(receipt.agent).setEnabled(receipt, true, current),
    deleteActivation: (receipt, _target, current) => pluginAgent(receipt.agent).setEnabled(receipt, false, current),
    uninstallActivation: (receipt, current) => pluginAgent(receipt.agent).uninstall(receipt, current),
    ownsActivation: () => false, // Configuration records, not the cache directory, establish ownership.
  };

  const cliId = value => componentId(value, `cli\n${value.type}\n${value.attribute}`);
  const cliStorePath = (id, version, outputName) => storeVersionPath('store/nix', id, version, outputName);
  const onPath = target => pathDirectories.includes(target);
  async function checkCliShadow(command, receipts) {
    const name = path.basename(command);
    const wrapperDir = path.dirname(command);
    const wrapperRealDir = await resolved(wrapperDir);
    if (!onPath(wrapperDir) && !wrapperRealDir) return;
    const earlier = [];
    for (const bin of pathDirectories) {
      if (bin === wrapperDir || wrapperRealDir && await resolved(bin) === wrapperRealDir) {
        for (const dir of earlier) {
          const target = path.join(dir, name);
          if (!isExecutable(await stat(target).catch(() => null))) continue;
          const managed = fromNix(await resolved(target)) || receipts.some(item => [item.activations.cli?.path, item.activations.companion?.path].includes(target));
          const label = managed ? 'CLI' : 'Unmanaged CLI';
          throw new InstallerError('CONFLICT', `${label} ${name} at ${target} is earlier on PATH and blocks this Activation. Move ${wrapperDir} ahead on PATH or resolve the conflict yourself; DotCode will not change it.`);
        }
        return;
      }
      earlier.push(bin);
    }
  }
  const cliDirectory = () => path.join(home, onPath(path.join(home, '.local/bin')) ? '.local/bin' : '.dotcode/bin');
  const sideBySidePath = receipt => path.join(directory, 'bin', receipt.id, receipt.name);
  const requirementsDir = receipt => path.join(receipt.storePath, 'requirements');
  const binaryPath = receipt => path.join(receipt.storePath, 'bin', receipt.name);
  const nixAlien = 'github:thiagokokada/nix-alien/a9d3619774b7508f5d52baa09a4449a61b72c8bc#nix-alien';
  const alienBin = receipt => path.join(requirementsDir(receipt), 'nix-alien/bin/nix-alien');
  const wrapper = receipt => {
    const requirements = receipt.recipe.requirements?.map(name => path.join(requirementsDir(receipt), name, 'bin')) ?? [];
    const scopedPath = requirements.length ? `export PATH=${shellQuote(requirements.join(':'))}\${PATH:+:$PATH}\n` : '';
    const loader = receipt.runtime === 'nix-ld'
      ? 'export NIX_LD="${NIX_LD:-/run/current-system/sw/share/nix-ld/lib/ld.so}"\nexport NIX_LD_LIBRARY_PATH="${NIX_LD_LIBRARY_PATH:-/run/current-system/sw/share/nix-ld/lib}"\n' : '';
    const command = receipt.runtime === 'nix-alien' ? [alienBin(receipt), binaryPath(receipt), '--'] : [binaryPath(receipt)];
    return `#!/bin/sh\n# managed-by: dotcode\n# component: ${receipt.id}\n${scopedPath}${loader}exec ${command.map(shellQuote).join(' ')} "$@"\n`;
  };

  const nixJSON = async (args, signal) => {
    signal?.throwIfAborted();
    const { stdout } = await run('nix', args, { signal, timeout: 120000, maxBuffer: 4 * 1024 * 1024 });
    signal?.throwIfAborted();
    return JSON.parse(stdout);
  };
  const hasNixCliSignal = metadata => validName(metadata.mainProgram) || metadata.outputName === 'bin';
  const nixpkgsCliName = ({ mainProgram, outputName, pname }) => {
    if (validName(mainProgram)) return mainProgram;
    if (outputName === 'bin' && validName(pname)) return pname;
  };
  const nixCliFields = 'mainProgram = p.meta.mainProgram or null; pname = p.pname or null; outputName = (p.bin or p).outputName or "out";';
  const nixPackage = (reference, flake, signal) => nixJSON(['eval', '--json', reference, '--apply',
    `p: assert (p.type or null) == "derivation"; { ${nixCliFields} outputPath = (p.bin or p).outPath; }`,
    ...(flake ? ['--no-accept-flake-config', '--no-write-lock-file', '--option', 'pure-eval', 'true', '--option', 'allow-import-from-derivation', 'false'] : []),
  ], signal);
  const github = createGithub({ fetchRemote, now, getGithubToken, readMachine, probeFlakeCli: async (repo, commit, signal) => {
    const reference = `github:${repo}/${commit}`;
    let metadata;
    try { metadata = await nixPackage(`${reference}#`, true, signal); }
    catch (error) {
      if (error.stderr?.includes(`error: flake '${reference}' does not provide attribute 'packages.`)) return false;
      throw error;
    }
    if (typeof metadata?.outputPath !== 'string' || !path.isAbsolute(metadata.outputPath)) throw new Error('Nix returned an invalid output path.');
    // ponytail: keep ambiguous default packages as candidates; verify the binary after an approved build.
    return hasNixCliSignal(metadata) ? true : 'candidate';
  } });
  const validAttribute = value => typeof value === 'string' && /^[a-zA-Z_][\w-]*(\.[a-zA-Z_][\w-]*)*$/.test(value);

  function nixSource(value) {
    const normalized = source(value);
    if (normalized.subpath || !['flake', 'nixpkgs'].includes(value.type) || (value.type === 'flake' ? value.attribute !== '' : !validAttribute(value.attribute))) throw new InstallerError('INVALID_INPUT', 'Choose a detected Nix Recipe.');
    return { ...normalized, type: value.type, attribute: value.attribute };
  }

  const installable = receipt => `${receipt.recipe.source.type === 'flake' ? 'github:' + receipt.recipe.source.githubUrl.slice('https://github.com/'.length) : 'github:NixOS/nixpkgs'}/${receipt.version}#${receipt.recipe.source.attribute}`;

  async function detect(body, cardDetection, signal) {
    signal?.throwIfAborted();
    const value = source(body);
    if (cardDetection) requirePinnedDetection(cardDetection);
    const commit = cardDetection?.commit;
    const { detection: { badges, commit: version, error, skillPaths, subagents = [], plugins = [] }, recipes, mcpExecutables, appImages, warnings,
      releaseCandidates, excludedAssets, machine } = await github.detect(value.githubUrl, {
      ref: commit ?? value.ref,
      // Inspect the pinned tree and release, not a newer HEAD or a different latest release.
      appImage: cardDetection?.badges.includes('AppImage'),
      releaseTag: cardDetection?.releaseTag,
      recipeRef: value.ref,
      includeRecipes: !value.subpath,
      signal,
    });
    if (commit && version !== commit) throw new InstallerError('CONFLICT', 'Detector revision did not match the Card. Refresh detection and try again.');
    const releaseEvidence = recipe => {
      const { confidence, prerelease } = releaseCandidates.get(recipe);
      return { confidence, prerelease, reason: `${variantLabel(recipe.variant)} ${prerelease ? 'prerelease' : 'release'} asset ${recipe.source.asset}. ${confidence === 'confident'
        ? 'Filename matches the host architecture.' : 'No architecture label; compatibility is not confirmed.'}` };
    };
    const candidates = value.subpath ? [] : recipes.map(recipe => ({ kind: 'cli', recipe, ...(releaseCandidates.has(recipe)
      ? releaseEvidence(recipe) : { reason: `Compatible ${recipe.source.type} Recipe; prefer mise over Nix for this CLI.` }) }));
    for (const entry of subagents) if (!value.subpath || value.subpath === entry.subpath) {
      candidates.push({ kind: 'subagent', recipe: subagentRecipe(value, version, entry),
        reason: `Native ${entry.agent === 'claude' ? 'Claude Code Markdown' : 'Codex TOML'} subagent at ${entry.subpath}.` });
    }
    for (const entry of plugins) if (!value.subpath || value.subpath === entry.subpath) {
      candidates.push({ kind: 'plugin', recipe: pluginRecipe(value, version, entry),
        reason: `${pluginAgentLabel(entry.agent)} plugin at ${entry.subpath || 'repository root'}; install as one Component from the pinned commit.` });
    }
    if (!value.subpath) for (const recipe of mcpExecutables) candidates.push({ kind: 'mcp', recipe: mcpRecipe(recipe),
      reason: `MCP signals and a published executable; register a version-pinned ${recipe.source.type === 'npm' ? 'npx' : 'uvx'} wrapper for the selected agent.` });
    if (!value.subpath) for (const recipe of appImages) {
      const evidence = releaseEvidence(recipe);
      candidates.push({ kind: 'desktop-app', recipe, ...evidence, reason: `${evidence.reason} Launch with appimage-run on NixOS.${recipe.source.digest ? '' : ' No source digest.'}` });
    }
    const result = { candidates, version, warnings, ...(skillPaths.length && { skillPaths }), ...(machine && { machine, excludedAssets }) };
    if (!error && referenceBadge(badges)) return result;
    const candidate = (type, attribute, reason) => ({ kind: 'cli', recipe: { backend: 'nix', source: { ...value, type, attribute } }, reason });
    // ponytail: flake detection offers the default package; enumerate variants when selection is supported.
    if (!value.subpath && badges.includes('Nix flake')) {
      candidates.push(candidate('flake', '', 'Repository flake takes priority on NixOS.'));
    }
    for await (const attribute of nixpkgsMatches(value.githubUrl, warnings, signal)) {
      candidates.push(candidate('nixpkgs', attribute, 'Matching nixpkgs package is preferred after the repository flake on NixOS.'));
    }
    signal?.throwIfAborted();
    return result;
  }

  async function* nixpkgsMatches(githubUrl, warnings, signal) {
    let packages;
    try {
      packages = await nixJSON(['search', '--json', 'nixpkgs', '(' + githubUrl.split('/').at(-1).replaceAll('.', '[._-]') + ')'], signal);
      if (!packages || typeof packages !== 'object' || Array.isArray(packages)) throw new Error('Nix returned an invalid search result.');
    } catch (error) {
      if (!error.stderr?.includes('no results for the given search term')) warnings.push(`Could not search nixpkgs: ${error.message}`);
      return;
    }
    for (const key of Object.keys(packages)) {
      const attribute = key.replace(/^legacyPackages\.[^.]+\./, '');
      if (!validAttribute(attribute)) continue;
      let meta;
      try {
        meta = await nixJSON(['eval', '--json', `nixpkgs#${attribute}`, '--apply',
          `p: assert (p.type or null) == "derivation"; { ${nixCliFields} homepage = p.meta.homepage or null; changelog = p.meta.changelog or null; sourceUrl = p.src.url or null; }`], signal);
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('Nix returned invalid package metadata.');
      } catch (error) {
        warnings.push(`Could not inspect nixpkgs ${attribute}: ${error.message}`);
        if (signal?.aborted) return;
        continue;
      }
      // ponytail: require a CLI metadata signal; confirm the executable only after an approved build.
      if (!nixpkgsCliName(meta)) continue;
      const urls = [meta.homepage, meta.changelog, meta.sourceUrl].flat();
      if (urls.some(url => typeof url === 'string' && (githubKey(url) === githubUrl || url.toLowerCase().startsWith(githubUrl + '/')))) yield attribute;
    }
  }

  async function withNixpkgsCli(card, parentSignal) {
    parentSignal?.throwIfAborted();
    const detection = card.detection;
    if (!freshDetection(detection) || detection.nixpkgsCli !== undefined || !detection.skillPaths.length ||
        detection.badges.some(badge => ['CLI', 'Nix flake', 'npm CLI', 'AppImage'].includes(badge))) return card;
    const warnings = [];
    // ponytail: give optional CLI discovery one short budget; retry through Card refresh if it expires.
    const budget = AbortSignal.timeout(5000);
    const signal = parentSignal ? AbortSignal.any([budget, parentSignal]) : budget;
    for await (const _ of nixpkgsMatches(githubKey(card.githubUrl), warnings, signal)) {
      parentSignal?.throwIfAborted();
      return { ...card, detection: { ...detection, nixpkgsCli: true } };
    }
    parentSignal?.throwIfAborted();
    return warnings.length ? card : { ...card, detection: { ...detection, nixpkgsCli: false } };
  }

  async function nixpkgsVersion(signal) {
    const version = (await nixJSON(['flake', 'metadata', '--json', 'nixpkgs'], signal)).locked?.rev;
    if (!/^[\da-f]{40}$/.test(version)) throw new InstallerError('SOURCE_ERROR', 'Nix returned an invalid revision.');
    return version;
  }

  async function verifyNix(receipt) {
    await checkStore(receipt, cli);
    if (!isExecutable(await stat(binaryPath(receipt)).catch(error => {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      return null;
    }))) throw new InstallerError('INVALID_SOURCE', 'Nix output does not contain the executable CLI.');
  }

  async function buildNix(receipt) {
    await mkdir(path.dirname(receipt.storePath), { recursive: true, mode: 0o700 });
    try {
      await run('nix', ['build', `${installable(receipt)}^${receipt.outputName}`, '--out-link', cliStorePath(receipt.id, receipt.version)], { timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 });
      await verifyNix(receipt);
    } catch (error) {
      await removeStore(receipt, cli);
      throw error;
    }
  }

  const miseId = recipe => componentId(recipe.source, `cli\nmise\n${recipe.source.type}\n${recipe.source.package}\n${recipe.binary}`);
  const miseStorePath = (id, version) => storeVersionPath('store/mise', id, version);
  const storeMarker = receipt => `${receipt.id}\n${receipt.version}\n`;
  async function ownsMarkedStore(receipt, target, info) {
    if (!info.isDirectory()) return false;
    const marker = path.join(target, '.dotcode');
    return (await optionalStat(marker))?.isFile() && await readFile(marker, 'utf8') === storeMarker(receipt);
  }
  async function miseBin(options) {
    const output = (await run('nix', ['build', `${nixpkgs}#mise`, '--no-link', '--print-out-paths'], options)).stdout.trim();
    if (!path.isAbsolute(output) || !fromNix(output)) throw new Error('Nix returned an invalid mise output.');
    return path.join(output, 'bin/mise');
  }

  const mise = {
    validReceipt(receipt, value, ids) {
      const { recipe, version, id } = receipt;
      const { type, package: name, asset, digest } = recipe.source;
      const normalized = miseRecipe(value, type, name, recipe.version, recipe.binary, { asset, digest, variant: recipe.variant });
      const legacyCargo = normalized?.source.type === 'cargo' && isDeepStrictEqual(recipe, { ...normalized, requirements: ['cargo', 'rustc', 'gcc'] });
      return normalized && !value.subpath && (isDeepStrictEqual(recipe, normalized) || legacyCargo) && version === normalized.version
        && (receipt.runtime === undefined || !!normalized.variant && ['nix-ld', 'nix-alien'].includes(receipt.runtime))
        && receipt.name === normalized.binary && id === miseId(normalized) && !ids.has(id) && receipt.storePath === miseStorePath(id, version);
    },
    async planInstall({ value, recipe, receipts, detection, pinDetection, signal }) {
      const { candidates, machine } = await detect(value, pinDetection ? detection : undefined, signal);
      const candidate = candidates.find(candidate => isDeepStrictEqual(candidate.recipe, recipe));
      if (!candidate) throw new InstallerError('INVALID_INPUT', 'Choose a detected mise Recipe for this Card.');
      const { recipe: selected, prerelease } = candidate;
      const id = availableId(receipts, miseId(selected));
      return mise.versionReceipt(id, selected, prerelease, machine);
    },
    async latestReceipt(receipt, signal) {
      const { recipe: installed, name } = receipt;
      const value = source(installed.source);
      const { type, package: packageName } = installed.source;
      if (type === 'github') {
        const { release, compatible, machine } = await github.latestRelease(value.githubUrl, signal);
        if (!release || release.tag_name === receipt.version) return receipt;
        const command = installed.source.asset ? releaseCommand(installed.source.asset, receipt.version, packageName) : name;
        const selected = matchingReleaseAsset(compatible, installed, entry => !entry.appImage &&
          releaseCommand(entry.asset.name, release.tag_name, packageName) === command);
        const recipe = releaseRecipe(value, release.tag_name, selected, { repo: packageName, binary: name });
        if (!recipe) throw new InstallerError('INVALID_SOURCE', 'The latest release has invalid CLI asset metadata.');
        return mise.versionReceipt(receipt.id, recipe, release.prerelease, machine);
      }
      if (!['npm', 'pipx', 'cargo'].includes(type)) throw new InstallerError('INVALID_INPUT', 'This mise source does not support updates.');
      // Keep discovery isolated from user config and do not install Components or root Requirements while checking.
      const cwd = path.join(directory, 'mise', 'home');
      for (const part of ['home', 'data', 'config', 'cache', 'state']) await checkParents(path.join(directory, 'mise', part, '_'));
      const options = { timeout: 60_000, maxBuffer: 1024 * 1024, signal };
      const bin = await miseBin(options);
      await mkdir(cwd, { recursive: true, mode: 0o700 });
      const requirements = [];
      for (const name of installed.requirements) {
        const target = await resolved(path.join(requirementsDir(receipt), name));
        if (!fromNix(target)) throw new InstallerError('INVALID_SOURCE', `Stored mise version is missing its ${name} Requirement.`);
        requirements.push(target);
      }
      const { stdout } = await run(bin, ['--no-config', 'latest', `${type}:${packageName}`],
        { ...options, cwd, env: miseEnv(directory, cwd, requirements, env) });
      const version = stdout.trim();
      if (version === receipt.version) return receipt;
      const recipe = miseRecipe(value, type, packageName, version, name);
      if (!recipe) throw new InstallerError('INVALID_SOURCE', 'mise returned an invalid version.');
      const published = await github.publishedExecutables(recipe, signal);
      if (!(published === true || published instanceof Set && published.has(name))) {
        throw new InstallerError('INVALID_SOURCE', 'The latest registry version does not match the installed CLI and its repository.');
      }
      return mise.versionReceipt(receipt.id, recipe);
    },
    versionReceipt(id, selected, prerelease, machine) {
      const { version, binary: name } = selected;
      return { id, name, kind: 'cli', recipe: selected, version, storePath: miseStorePath(id, version),
        ...(prerelease && { prerelease }), ...(selected.variant && machine?.nixos && { runtime: machine.nixLd ? 'nix-ld' : 'nix-alien' }),
        installedAt: new Date(now()).toISOString(), activations: { cli: { path: path.join(cliDirectory(), name) } } };
    },
    async installStore(receipt) {
      const { storePath, recipe, version } = receipt;
      const miseDirectory = path.join(directory, 'mise');
      // Check all installer-owned parents before invoking external tools.
      for (const name of ['data', 'config', 'cache', 'state', 'cache/npm', 'cache/uv', 'cache/cargo', 'home']) {
        const target = path.join(miseDirectory, name);
        await checkParents(path.join(target, '_'));
        await mkdir(target, { recursive: true, mode: 0o700 });
      }
      await mkdir(path.dirname(storePath), { recursive: true, mode: 0o700 });
      await mkdir(storePath, { mode: 0o700 });
      try {
        await writeFile(path.join(storePath, '.dotcode'), storeMarker(receipt), { flag: 'wx', mode: 0o600 });
        const options = { timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 };
        const build = (name, args) => run('nix', ['build', `${nixpkgs}#${name}`, ...args], options);
        const bin = await miseBin(options);
        await mkdir(requirementsDir(receipt));
        const paths = [];
        for (const name of recipe.requirements) {
          const target = path.join(requirementsDir(receipt), name);
          await build(name, ['--out-link', target]);
          if (!fromNix(await resolved(target))) throw new Error(`Nix returned an invalid ${name} Requirement.`);
          paths.push(target);
        }
        const cwd = path.join(miseDirectory, 'home');
        const { type, package: name } = recipe.source;
        const tool = path.join(storePath, 'tool');
        const scopedEnv = miseEnv(directory, cwd, paths, env);
        if (type === 'pipx') scopedEnv.UV_PYTHON = path.join(requirementsDir(receipt), 'python3/bin/python3');
        // Keep GitHub provenance checks, but give mise the exact approved URL and tag.
        const { asset, digest } = recipe.source;
        const pin = asset ? `[platforms_linux_${process.arch}_url=${releaseAssetUrl(recipe)},version_prefix=""${receipt.prerelease ? ',prerelease=true' : ''}${digest ? `,checksum=${digest}` : ''}]` : '';
        await run(bin, ['--no-config', 'install-into', `${type}:${name}${pin}@${version}`, tool],
          { ...options, cwd, env: scopedEnv });
        const executable = async target => {
          const binary = await resolved(target);
          return binary && contains(tool, binary) && isExecutable(await stat(binary)) ? binary : null;
        };
        let binary;
        if (type !== 'github') binary = await executable(path.join(tool, 'bin', receipt.name));
        else if ((await optionalStat(tool))?.isDirectory()) {
          // Include nested release layouts; never follow directory symlinks or guess between executables.
          const matches = new Set();
          const find = async directory => {
            for (const entry of await readdir(directory, { withFileTypes: true })) {
              const file = path.join(directory, entry.name);
              if (entry.isDirectory()) await find(file);
              else if (entry.name === receipt.name) {
                const match = await executable(file);
                if (match) matches.add(match);
              }
            }
          };
          await find(tool);
          if (matches.size === 1) [binary] = matches;
        }
        if (!binary) throw new InstallerError('INVALID_SOURCE', 'mise output must contain exactly one selected executable CLI.');
        if (receipt.runtime) {
          const interpreter = await elfInterpreter(binary);
          if (!interpreter || interpreter.startsWith('/nix/store/')) delete receipt.runtime;
          else if (receipt.runtime !== 'nix-ld' || interpreter !== linuxInterpreter(process.arch)) {
            receipt.runtime = 'nix-alien';
            // Nix's out-link roots the pinned Requirement for the lifetime of this Store entry.
            await run('nix', ['build', nixAlien, '--out-link', path.join(requirementsDir(receipt), 'nix-alien')], options);
            if (!fromNix(await resolved(alienBin(receipt))) || !isExecutable(await stat(alienBin(receipt)).catch(() => null))) {
              throw new InstallerError('INVALID_SOURCE', 'Nix did not provide an executable nix-alien Requirement.');
            }
          }
        }
        await mkdir(path.dirname(binaryPath(receipt)));
        await symlink(path.relative(path.dirname(binaryPath(receipt)), binary), binaryPath(receipt));
      } catch (error) {
        await removeStore(receipt, cli);
        throw error;
      }
    },
    async verifyStore(receipt) {
      await checkStore(receipt, cli);
      const binary = await resolved(binaryPath(receipt));
      if (!binary || !contains(path.join(receipt.storePath, 'tool'), binary) || !isExecutable(await stat(binary).catch(() => null))) {
        throw new InstallerError('INVALID_SOURCE', 'Stored mise version does not contain the selected executable CLI.');
      }
      for (const name of [...receipt.recipe.requirements, ...(receipt.runtime === 'nix-alien' ? ['nix-alien'] : [])]) {
        const target = path.join(requirementsDir(receipt), name);
        if (!fromNix(await resolved(target))) throw new InstallerError('INVALID_SOURCE', `Stored mise version is missing its ${name} Requirement.`);
      }
      if (receipt.runtime === 'nix-alien' && !isExecutable(await stat(alienBin(receipt)).catch(() => null))) {
        throw new InstallerError('INVALID_SOURCE', 'Stored mise version is missing its executable nix-alien Requirement.');
      }
    },
    ownsStore: ownsMarkedStore,
    removeStore: target => rm(target, { recursive: true }),
  };
  const nix = {
    validReceipt(receipt, _value, ids) {
      const recipeSource = nixSource(receipt.recipe.source);
      return receipt.recipe.binary === receipt.name && receipt.recipe.requirements === undefined
        && validName(receipt.outputName) && typeof receipt.outputPath === 'string' && path.isAbsolute(receipt.outputPath)
        && validReceiptIdentity(receipt, cliId(recipeSource), ids)
        && receipt.storePath === cliStorePath(receipt.id, receipt.version, receipt.outputName);
    },
    async planInstall({ value, recipe, receipts, detection, pinDetection, signal }) {
      const selected = nixSource(recipe.source);
      if (JSON.stringify(source(selected)) !== JSON.stringify(value)) throw new InstallerError('INVALID_INPUT', 'Recipe must belong to the selected Card.');
      const { candidates, version: repoVersion, warnings } = await detect(value, pinDetection ? detection : undefined, signal);
      if (!candidates.some(candidate => JSON.stringify(candidate.recipe.source) === JSON.stringify(selected))) {
        if (warnings.length) throw new InstallerError('SOURCE_ERROR', warnings.join('\n'));
        throw new InstallerError('INVALID_INPUT', 'Choose a detected Nix Recipe.');
      }
      const id = availableId(receipts, cliId(selected));
      const version = selected.type === 'flake' ? repoVersion : await nixpkgsVersion(signal);
      return nix.versionReceipt({ id }, selected, version, signal);
    },
    async versionReceipt({ id }, selected, version, signal) {
      const receipt = { id, kind: 'cli', recipe: { backend: 'nix', source: selected }, version, installedAt: new Date(now()).toISOString() };
      const metadata = await nixPackage(installable(receipt), selected.type === 'flake', signal);
      const name = selected.type === 'nixpkgs'
        ? nixpkgsCliName(metadata)
        : metadata.mainProgram ?? metadata.pname ?? value.githubUrl.split('/').at(-1);
      if (!validName(name)) throw new InstallerError('INVALID_SOURCE', 'Nix package has an invalid CLI name.');
      receipt.name = name;
      receipt.outputName = metadata.outputName ?? 'out';
      if (!validName(receipt.outputName)) throw new InstallerError('INVALID_SOURCE', 'Nix package has an invalid output name.');
      receipt.outputPath = metadata.outputPath;
      if (typeof receipt.outputPath !== 'string' || !path.isAbsolute(receipt.outputPath)) throw new InstallerError('INVALID_SOURCE', 'Nix returned an invalid output path.');
      receipt.storePath = cliStorePath(id, version, receipt.outputName);
      receipt.recipe.binary = name;
      receipt.activations = { cli: { path: path.join(cliDirectory(), name) } };
      return receipt;
    },
    installStore: buildNix,
    verifyStore: verifyNix,
    ownsStore: async (receipt, target, info) => info.isSymbolicLink() && await readlink(target) === receipt.outputPath,
    removeStore: unlink,
  };
  const cliBackends = new Map([['mise', mise], ['nix', nix]]);
  const cli = {
    activationKeys: ['cli'],
    activationKey: () => 'cli',
    validReceipt(receipt, value, ids) {
      if (!cliBackends.get(receipt.recipe.backend)?.validReceipt(receipt, value, ids)) return false;
      const target = receipt.activations?.cli?.path;
      return receipt.sideBySide === true ? target === sideBySidePath(receipt) : receipt.sideBySide === undefined &&
        [path.join(home, '.local/bin', receipt.name), path.join(home, '.dotcode/bin', receipt.name)].includes(target);
    },
    planInstall: input => cliBackends.get(input.recipe.backend).planInstall(input),
    installStore: receipt => cliBackends.get(receipt.recipe.backend).installStore(receipt),
    ownsStore: (receipt, target, info) => cliBackends.get(receipt.recipe.backend).ownsStore(receipt, target, info),
    removeStore: (target, receipt) => cliBackends.get(receipt.recipe.backend).removeStore(target),
    createActivation: (receipt, target) => writeFile(target, wrapper(receipt), { flag: 'wx', mode: 0o755 }),
    ownsActivation: async (receipt, target, info) => info.isFile() && await readFile(target, 'utf8') === wrapper(receipt),
    snapshotFields: receipt => ({ needsPath: !receipt.sideBySide && !onPath(path.dirname(receipt.activations.cli.path)) }),
  };

  const appImageId = value => componentId(value, 'desktop-app\nappimage');
  // A release tag is display data, not a filesystem segment.
  const appImageStore = (id, version) => storeVersionPath('store/appimages', id, createHash('sha256').update(version).digest('hex'));
  const launcherPath = (name, id) => path.join(home, '.local/share/applications', `dotcode-${name}-${id}.desktop`);
  const imagePath = receipt => path.join(receipt.storePath, 'app.AppImage');
  const appImageRequirement = receipt => path.join(requirementsDir(receipt), 'appimage-run');
  const runtimePath = receipt => path.join(appImageRequirement(receipt), 'bin/appimage-run');
  async function removeAppImageStore(target) {
    const requirements = path.join(target, 'requirements');
    for (const file of [path.join(requirements, 'appimage-run'), ...['app.AppImage', 'icon.png', '.dotcode'].map(name => path.join(target, name))]) {
      await checkParents(file);
      await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    await rmdir(requirements).catch(error => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(target);
  }
  // Desktop Entry escaping applies to the whole Exec value, before Exec argument parsing.
  const desktopArg = value => '"' + value.replace(/[\\`"$]/g, '\\$&').replaceAll('\\', '\\\\').replaceAll('%', '%%') + '"';
  const appImageIntegration = receipt => path.join(directory, 'activations/appimages', receipt.id, path.basename(receipt.storePath));
  const legacyAppImageIcon = receipt => path.join(receipt.storePath, 'icon.png');
  const managedIconName = /^icon-([a-f0-9]{64})\.png$/;
  const iconHash = bytes => createHash('sha256').update(bytes).digest('hex');
  const launcher = (receipt, icon) => `[Desktop Entry]\nType=Application\nName=${receipt.name}\nExec=${desktopArg(runtimePath(receipt))} ${desktopArg(imagePath(receipt))}\n${icon ? `Icon=${icon.replaceAll('\\', '\\\\')}\n` : ''}X-DotCode-Component=${receipt.id}\n`;

  async function appImageReader(receipt) {
    const image = imagePath(receipt);
    const offset = await appImageOffset(image);
    if (offset === undefined) return;
    // Use the same pinned nixpkgs as appimage-run. No profile or host PATH change.
    const { stdout: output } = await run('nix', ['build', `${nixpkgs}#squashfsTools`, '--no-link', '--print-out-paths'], {
      timeout: 120_000, maxBuffer: 1024 * 1024,
    }).catch(() => ({}));
    if (!output) return;
    const tool = path.join(output.trim(), 'bin/unsquashfs');
    if (!fromNix(await resolved(tool)) || !isExecutable(await stat(tool).catch(() => null))) return;
    const query = async (member, selection, encoding) => {
      const { stdout } = await run(tool, ['-processors', '1', '-offset', String(offset), ...selection, image, member], {
        encoding, env: { ...env, LC_ALL: 'C', TZ: 'UTC' }, timeout: 5000, maxBuffer: 2 * 1024 * 1024,
      }).catch(() => ({}));
      return stdout;
    };
    return {
      read: member => query(member, ['-cat'], 'buffer'),
      list: (pattern, depth) => query(pattern, ['-l', '-max-depth', String(depth)], 'utf8'),
      executable: async member => hasExecutableMember(await query(member, ['-lln', '-no-wild', '-max-depth', String(member.split('/').length)], 'utf8') ?? '', member),
    };
  }

  const companionSpec = receipt => appImageCompanion(receipt.recipe.source.githubUrl);
  const companionWrapper = receipt => path.join(appImageIntegration(receipt), 'companion-cli');
  const companionEntry = receipt => path.join(appImageIntegration(receipt), 'companion-entry');
  const scripts = receipt => companionScripts(companionSpec(receipt), imagePath(receipt), runtimePath(receipt), companionEntry(receipt));

  // Integration files are reproducible from the pinned image, not part of the Store.
  async function appImageIntegrationFiles(receipt) {
    const folder = appImageIntegration(receipt);
    await checkParents(path.join(folder, '_'));
    const spec = companionSpec(receipt);
    const expected = spec && scripts(receipt);
    const files = expected ? [
      { key: 'wrapper', target: companionWrapper(receipt), content: expected.wrapper },
      { key: 'entry', target: companionEntry(receipt), content: expected.entry },
    ] : [];
    for (const name of await readdir(folder).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
      const target = path.join(folder, name);
      const digest = managedIconName.exec(name)?.[1];
      if (digest) files.push({ key: 'icon', target, digest });
      else if (!files.some(file => file.target === target)) conflict(target);
    }
    for (const file of files) {
      const info = await optionalStat(file.target);
      if (!info) continue;
      if (file.key === 'icon') {
        if (!info.isFile() || info.size > 2 * 1024 * 1024) conflict(file.target);
        const bytes = await readFile(file.target);
        if (!isPng(bytes) || iconHash(bytes) !== file.digest) conflict(file.target);
      } else if (!isExecutable(info) || info.size !== Buffer.byteLength(file.content) || await readFile(file.target, 'utf8') !== file.content) conflict(file.target);
      file.present = true;
    }
    return files;
  }

  async function removeAppImageIntegration(receipt) {
    const files = await appImageIntegrationFiles(receipt);
    for (const file of files) if (file.present) await unlink(file.target);
    await rmdir(appImageIntegration(receipt)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }

  async function prepareAppImageIntegration(receipt) {
    const files = await appImageIntegrationFiles(receipt);
    const icon = files.find(file => file.key === 'icon');
    const missingScripts = files.filter(file => file.key !== 'icon' && !file.present);
    const needIcon = !icon?.present && !(await optionalStat(legacyAppImageIcon(receipt)))?.isFile();
    if (!needIcon && !missingScripts.length) return;
    const archive = await appImageReader(receipt);
    const bytes = archive && needIcon && await readAppImageIcon(archive, receipt.name);
    const spec = companionSpec(receipt);
    const addScripts = archive && missingScripts.length && await archive.executable(spec.member);
    if (!bytes && !addScripts) return;
    const folder = appImageIntegration(receipt);
    await checkParents(path.join(folder, '_'));
    await mkdir(folder, { recursive: true, mode: 0o700 });
    if (bytes) await writeFile(path.join(folder, `icon-${iconHash(bytes)}.png`), bytes, { flag: 'wx', mode: 0o644 });
    if (addScripts) for (const file of missingScripts) {
      await writeFile(file.target, file.content, { flag: 'wx', mode: 0o700 });
    }
  }

  function plannedCompanionPath(receipt) {
    const spec = companionSpec(receipt);
    if (!spec) return;
    return [receipt, receipt.previous, ...(receipt.retired ?? [])].find(version => version?.activations.companion)?.activations.companion.path
      ?? path.join(cliDirectory(), spec.name);
  }

  function describeAppImageCommand(receipt) {
    const target = plannedCompanionPath(receipt);
    return target ? ` Integrate the bundled ${path.basename(target)} at ${target} if present.` : '';
  }

  async function appImageCommand(receipt, current = receipt) {
    if (!companionSpec(receipt)) return;
    const scripts = (await appImageIntegrationFiles(receipt)).filter(file => file.key !== 'icon');
    if (scripts.every(file => file.present)) return { path: plannedCompanionPath(current) };
  }

  async function checkAppImageCommand(target, receipts) {
    await checkParents(target);
    if (await optionalStat(target) || receipts.some(item => activationKeys(item, kinds.get(item.kind)).some(key => item.activations[key].path === target))) conflict(target);
    await checkCliShadow(target, receipts);
  }

  async function removeAppImageCommand(receipt, target) {
    await checkParents(target);
    const info = await optionalStat(target);
    if (!info || !await appImage.ownsActivation(receipt, target, info)) conflict(target);
    await unlink(target);
  }

  async function prepareAppImageCompanion(receipt, current = receipt) {
    await prepareAppImageIntegration(receipt);
    return appImageCommand(receipt, current);
  }

  async function repairAppImage(receipt, current, saved) {
    await appImage.verifyStore(receipt);
    const command = await prepareAppImageCompanion(receipt);
    if (receipt.activations.companion && !command) fail('INVALID_SOURCE', 'Could not restore the bundled companion CLI. Check that the pinned extractor is available and retry Repair.');
    if (command && !current.companion?.enabled) await checkAppImageCommand(command.path, saved.receipts.filter(item => item.id !== receipt.id));
    const target = current.launcher.path;
    const repaired = { ...receipt, activations: { launcher: { ...current.launcher, enabled: true }, ...(command && { companion: { ...command, enabled: true } }) } };
    const previousEntry = current.launcher.enabled ? await readFile(target, 'utf8') : undefined;
    let createdCommand = false, wroteLauncher = false;
    try {
      if (command && !current.companion?.enabled) {
        await createActivation(repaired, appImage, command.path);
        createdCommand = true;
      }
      if (current.launcher.enabled) await replaceActivation(receipt, repaired, appImage, target);
      else await createActivation(repaired, appImage, target);
      wroteLauncher = true;
      await save(saved.receipts.map(item => item.id === receipt.id ? repaired : item));
    } catch (error) {
      if (createdCommand) await removeAppImageCommand(repaired, command.path);
      if (wroteLauncher) {
        const info = await optionalStat(target);
        if (!info || !await appImage.ownsActivation(repaired, target, info)) conflict(target);
        if (previousEntry === undefined) await unlink(target);
        else await writeFile(target, previousEntry);
      }
      throw error;
    }
  }

  async function downloadAppImage(recipe, target, progress) {
    const total = recipe.source.size;
    progress?.({ stage: 'downloading', bytes: 0, total });
    const signal = AbortSignal.timeout(10 * 60_000);
    let url = releaseAssetUrl(recipe);
    for (let redirects = 0; redirects <= 3; redirects++) {
      const response = await fetchRemote(url, { redirect: 'manual', signal });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await response.body?.cancel();
        const location = response.headers.get('location');
        const next = location && URL.parse(location, url);
        if (!next || !['https://release-assets.githubusercontent.com', 'https://objects.githubusercontent.com', 'https://github-releases.githubusercontent.com'].includes(next.origin) || next.username || next.password) {
          throw new InstallerError('SOURCE_ERROR', 'AppImage download redirected outside the GitHub asset CDN.');
        }
        url = next.href;
        continue;
      }
      if (response.status !== 200 || !response.body) {
        await response.body?.cancel();
        throw new InstallerError('SOURCE_ERROR', `AppImage download failed (HTTP ${response.status}).`);
      }
      const hash = createHash('sha256');
      let size = 0;
      const file = await open(target, 'wx', 0o600);
      try {
        await pipeline(response.body, async function* (chunks) {
          for await (const chunk of chunks) {
            size += chunk.byteLength;
            if (size > total) throw new InstallerError('INVALID_SOURCE', 'AppImage download size does not match the release asset.');
            progress?.({ stage: 'downloading', bytes: size, total });
            hash.update(chunk);
            yield chunk;
          }
        }, file.createWriteStream(), { signal });
      } finally { await file.close(); }
      if (size !== recipe.source.size) throw new InstallerError('INVALID_SOURCE', 'AppImage download size does not match the release asset.');
      return 'sha256:' + hash.digest('hex');
    }
    throw new InstallerError('SOURCE_ERROR', 'Too many AppImage download redirects.');
  }

  function matchingReleaseAsset(compatible, recipe, matchesKind) {
    const matching = compatible.filter(asset => asset.variant === (recipe.variant ?? 'cpu') && matchesKind(asset));
    const exact = matching.find(({ asset }) => asset.name === recipe.source.asset);
    if (exact) return exact;
    const confident = matching.filter(asset => asset.confidence === 'confident');
    const best = confident.length ? confident : matching;
    if (best.length === 1) return best[0];
    throw new InstallerError('SOURCE_ERROR', best.length ? 'The latest release has multiple matching assets.' : 'The latest release has no matching asset.');
  }

  const appImage = {
    activationKeys: ['launcher'],
    activationKey: (key, receipt) => key === undefined || key === 'launcher' ? 'launcher' : key === 'companion' && receipt.activations.companion ? key : undefined,
    validReceipt(receipt, value, ids) {
      const { id, name, recipe, version, digest, unverified } = receipt;
      const normalized = appImageRecipe(value, version, recipe.source.asset, recipe.source.size, recipe.source.digest, recipe.variant);
      const spec = companionSpec(receipt);
      const command = receipt.activations?.companion;
      if (command !== undefined && (!spec || ![path.join(home, '.local/bin', spec.name), path.join(home, '.dotcode/bin', spec.name)].includes(command?.path))) return false;
      return normalized && isDeepStrictEqual(recipe, normalized) && assetDigest(digest)
        && unverified === !recipe.source.digest && (unverified || digest === recipe.source.digest)
        && id === appImageId(value) && !ids.has(id) && validName(name) && name === value.githubUrl.split('/').at(-1)
        && receipt.storePath === appImageStore(id, version) && receipt.activations?.launcher?.path === launcherPath(name, id);
    },
    async planInstall({ value, recipe, receipts, detection, pinDetection, signal }) {
      const { candidates } = await detect(value, pinDetection ? detection : undefined, signal);
      const selected = candidates.find(candidate => candidate.kind === 'desktop-app' && isDeepStrictEqual(candidate.recipe, recipe))?.recipe;
      if (!selected) throw new InstallerError('INVALID_INPUT', 'Choose a detected AppImage Recipe for this Card.');
      const id = availableId(receipts, appImageId(value));
      return appImage.versionReceipt(id, selected);
    },
    async latestReceipt(receipt, signal) {
      const value = source(receipt.recipe.source);
      const { release, compatible } = await github.latestRelease(value.githubUrl, signal);
      if (!release || release.tag_name === receipt.version) return receipt;
      const selected = matchingReleaseAsset(compatible, receipt.recipe, entry => entry.appImage);
      const recipe = releaseRecipe(value, release.tag_name, selected);
      if (!recipe) throw new InstallerError('INVALID_SOURCE', 'The latest release has invalid AppImage metadata.');
      return appImage.versionReceipt(receipt.id, recipe);
    },
    versionReceipt(id, selected) {
      const name = selected.source.githubUrl.split('/').at(-1);
      const { version } = selected;
      const storePath = appImageStore(id, version);
      if (!validName(name) || /[\x00-\x1f\x7f]/.test(storePath)) throw new InstallerError('INVALID_INPUT', 'Invalid AppImage name or Store path.');
      return { id, name, kind: 'desktop-app', recipe: selected, version, storePath, installedAt: new Date(now()).toISOString(),
        activations: { launcher: { path: launcherPath(name, id) } } };
    },
    async installStore(receipt, progress) {
      const { storePath, recipe } = receipt;
      await mkdir(path.dirname(storePath), { recursive: true, mode: 0o700 });
      await mkdir(storePath, { mode: 0o700 });
      try {
        const digest = await downloadAppImage(recipe, imagePath(receipt), progress);
        if (recipe.source.digest && digest !== recipe.source.digest) throw new InstallerError('INVALID_SOURCE', 'AppImage digest does not match the release asset.');
        progress?.({ stage: 'requirements' });
        await mkdir(requirementsDir(receipt));
        await run('nix', ['build', `${nixpkgs}#appimage-run`, '--out-link', appImageRequirement(receipt)], { timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 });
        if (!fromNix(await resolved(appImageRequirement(receipt))) || !isExecutable(await stat(runtimePath(receipt)).catch(() => null))) {
          throw new InstallerError('INVALID_SOURCE', 'Nix did not provide an executable appimage-run Requirement.');
        }
        await writeFile(path.join(storePath, '.dotcode'), storeMarker(receipt), { flag: 'wx', mode: 0o600 });
        Object.assign(receipt, { digest, unverified: !recipe.source.digest });
      } catch (error) {
        await removeAppImageStore(storePath);
        throw error;
      }
    },
    async verifyStore(receipt) {
      await checkStore(receipt, appImage);
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(imagePath(receipt), { flags: constants.O_RDONLY | constants.O_NOFOLLOW })) hash.update(chunk);
      if (`sha256:${hash.digest('hex')}` !== receipt.digest || !isExecutable(await stat(runtimePath(receipt)).catch(() => null))) {
        throw new InstallerError('INVALID_SOURCE', 'Stored AppImage digest or appimage-run Requirement did not verify.');
      }
    },
    async ownsStore(receipt, target, info) {
      if (!await ownsMarkedStore(receipt, target, info)) return false;
      const requirements = path.join(target, 'requirements');
      const link = path.join(requirements, 'appimage-run');
      const icon = await optionalStat(path.join(target, 'icon.png'));
      return (!icon || icon.isFile()) && (await readdir(target)).length === (icon ? 4 : 3)
        && (await optionalStat(path.join(target, 'app.AppImage')))?.isFile()
        && (await optionalStat(requirements))?.isDirectory() && (await readdir(requirements)).length === 1
        && (await optionalStat(link))?.isSymbolicLink() && fromNix(await resolved(link));
    },
    async removeStore(target, receipt) {
      await removeAppImageIntegration(receipt);
      await removeAppImageStore(target);
    },
    async createActivation(receipt, target, _current, key) {
      if (key === 'companion' || target === receipt.activations.companion?.path) return symlink(companionWrapper(receipt), target);
      const icon = (await appImageIntegrationFiles(receipt)).find(file => file.key === 'icon');
      const iconPath = icon?.present ? icon.target : (await optionalStat(legacyAppImageIcon(receipt)))?.isFile() ? legacyAppImageIcon(receipt) : undefined;
      await writeFile(target, launcher(receipt, iconPath), { flag: 'wx', mode: 0o644 });
    },
    async ownsActivation(receipt, target, info) {
      if (target === receipt.activations.companion?.path) return info.isSymbolicLink() && await readlink(target) === companionWrapper(receipt);
      if (!info.isFile()) return false;
      const entry = await readFile(target, 'utf8');
      if ([undefined, legacyAppImageIcon(receipt)].some(icon => entry === launcher(receipt, icon))) return true;
      const name = /^Icon=.*\/(icon-[a-f0-9]{64}\.png)$/m.exec(entry)?.[1];
      return Boolean(name && entry === launcher(receipt, path.join(appImageIntegration(receipt), name)));
    },
    snapshotFields: receipt => receipt.activations.companion && { needsPath: !onPath(path.dirname(receipt.activations.companion.path)) },
  };

  const mcpId = (recipe, agent) => componentId(recipe.source, `mcp\n${agent}\n${recipe.source.type}\n${recipe.source.package}\n${recipe.binary}`);
  const mcpStorePath = (id, version) => storeVersionPath('store/mcp', id, version);
  const mcpTarget = receipt => ({ agent: receipt.agent, target: receipt.activations.mcp.path,
    key: `dotcode-${receipt.id}`, command: binaryPath(receipt) });
  const requirementBinary = (receipt, requirement, binary) => path.join(requirementsDir(receipt), requirement, 'bin', binary);
  function mcpInvocation({ recipe: { source, version, binary } }) {
    return source.type === 'npm' ? ['npx', '--yes', `--package=${source.package}@${version}`, '--', binary]
      : ['uvx', '--no-config', '--no-build', '--no-python-downloads', '--from', `${source.package}==${version}`, binary];
  }
  function mcpWrapper(receipt) {
    const [runner, ...args] = mcpInvocation(receipt);
    const requirements = receipt.recipe.requirements.map(name => path.join(requirementsDir(receipt), name, 'bin')).join(':');
    const command = requirementBinary(receipt, runner === 'npx' ? 'nodejs' : 'uv', runner);
    if (runner === 'uvx') args.splice(0, 0, '--python', requirementBinary(receipt, 'python3', 'python3'));
    // Run npm outside the agent's project so project .npmrc and local tools do not shadow the pin.
    const npm = runner === 'npx' ? `cd ${shellQuote(receipt.storePath)} || exit 1\nexport npm_config_registry=https://registry.npmjs.org npm_config_prefix=${shellQuote(receipt.storePath)}\nexport npm_config_userconfig=/dev/null npm_config_globalconfig=${shellQuote(path.join(receipt.storePath, '.npm-global-config'))}\n` : '';
    return `#!/bin/sh\n# managed-by: dotcode\n# component: ${receipt.id}\nexport PATH=${shellQuote(requirements)}\${PATH:+:$PATH}\n${npm}exec ${[command, ...args].map(shellQuote).join(' ')}\n`;
  }
  const mcp = {
    activationKeys: ['mcp'],
    activationKey: () => 'mcp',
    validReceipt(receipt, value, ids) {
      const { id, name, recipe, agent, version } = receipt;
      const normalized = ['npm', 'pipx'].includes(recipe.source.type) && miseRecipe(value, recipe.source.type, recipe.source.package, version, name);
      return normalized && !value.subpath && isDeepStrictEqual(mcpRecipe(normalized), recipe) && agentNames.includes(agent) &&
        id === mcpId(recipe, agent) && !ids.has(id) && receipt.storePath === mcpStorePath(id, version) &&
        receipt.activations?.mcp?.path === agentMcp.configPath(agent);
    },
    async planInstall({ value, recipe, agent, receipts, detection, pinDetection, signal }) {
      if (!agentNames.includes(agent)) throw new InstallerError('INVALID_INPUT', 'Choose Codex or Claude Code for the MCP server.');
      const { candidates } = await detect(value, pinDetection ? detection : undefined, signal);
      const selected = candidates.find(candidate => candidate.kind === 'mcp' && isDeepStrictEqual(candidate.recipe, recipe))?.recipe;
      if (!selected) throw new InstallerError('INVALID_INPUT', 'Choose a detected, version-pinned MCP Recipe for this Card.');
      const { version, binary: name } = selected;
      const id = availableId(receipts, mcpId(selected, agent));
      const storePath = mcpStorePath(id, version);
      const target = agentMcp.configPath(agent);
      if (/[:\x00-\x1f\x7f]/.test(storePath) || contains(directory, target) || contains(appDirectory, target) ||
          contains(path.join(home, 'nix-dev/nixos-conf'), target)) conflict(target);
      return { id, name, agent, kind: 'mcp', recipe: selected, version, storePath, installedAt: new Date(now()).toISOString(),
        activations: { mcp: { path: target } } };
    },
    async installStore(receipt) {
      const { storePath, recipe } = receipt;
      await mkdir(path.dirname(storePath), { recursive: true, mode: 0o700 });
      await mkdir(storePath, { mode: 0o700 });
      try {
        await mkdir(requirementsDir(receipt));
        const binaries = { nodejs: ['node', 'npx'], uv: ['uvx'], python3: ['python3'] };
        for (const name of recipe.requirements) {
          const link = path.join(requirementsDir(receipt), name);
          await run('nix', ['build', `${nixpkgs}#${name}`, '--out-link', link], { timeout: 10 * 60_000, maxBuffer: 4 * 1024 * 1024 });
          for (const binary of binaries[name]) {
            const target = requirementBinary(receipt, name, binary);
            if (!(await optionalStat(link))?.isSymbolicLink() || !fromNix(await resolved(target)) || !isExecutable(await stat(target).catch(() => null))) {
              throw new InstallerError('INVALID_SOURCE', `Nix did not provide an executable ${binary} Requirement.`);
            }
          }
        }
        await mkdir(path.dirname(binaryPath(receipt)));
        await writeFile(binaryPath(receipt), mcpWrapper(receipt), { flag: 'wx', mode: 0o755 });
        await writeFile(path.join(storePath, '.dotcode'), storeMarker(receipt), { flag: 'wx', mode: 0o600 });
      } catch (error) { await rm(storePath, { recursive: true, force: true }); throw error; }
    },
    async ownsStore(receipt, target, info) {
      if (!await ownsMarkedStore(receipt, target, info)) return false;
      const bin = path.join(target, 'bin');
      const requirements = path.join(target, 'requirements');
      if ((await readdir(target)).length !== 3 || !(await optionalStat(bin))?.isDirectory() || !(await optionalStat(requirements))?.isDirectory() ||
        (await readdir(bin)).length !== 1 || (await readdir(requirements)).length !== receipt.recipe.requirements.length) return false;
      const wrapper = path.join(bin, receipt.name);
      if (!isExecutable(await optionalStat(wrapper)) || await readFile(wrapper, 'utf8') !== mcpWrapper(receipt)) return false;
      for (const name of receipt.recipe.requirements) {
        const link = path.join(requirements, name);
        if (!(await optionalStat(link))?.isSymbolicLink() || !fromNix(await resolved(link))) return false;
      }
      return true;
    },
    removeStore: target => rm(target, { recursive: true }),
    async inspectActivation(receipt, installing) {
      const activation = mcpTarget(receipt);
      const { enabled } = await agentMcp.inspect(activation, Boolean(installing));
      return { mcp: { path: activation.target, enabled } };
    },
    createActivation: receipt => agentMcp.set(mcpTarget(receipt), true),
    deleteActivation: receipt => agentMcp.set(mcpTarget(receipt), false),
    ownsActivation: async () => false, // A whole config file is never an owned path.
  };

  const modelsRoot = path.resolve(env.DOTCODE_MODELS || path.join(home, 'LOCAL-AI-MODELS'));
  const isProjector = name => /^mmproj-/i.test(name);
  const quantSuffix = /[-_.]((?:I?Q\d+(?:_[A-Z0-9]+)*|BF16|F16|F32))(?=\.gguf$)/i;
  const pairingKey = file => file.replace(quantSuffix, '').toLowerCase();
  async function listModels() {
    const models = [];
    await checkParents(path.join(modelsRoot, '_'));
    async function walk(dir) {
      const entries = await readdir(dir, { withFileTypes: true }).catch(error => { if (error.code === 'ENOENT') return []; throw error; });
      const weights = [], projectors = [];
      for (const entry of entries) {
        const target = path.join(dir, entry.name);
        if (entry.isDirectory()) await walk(target);
        else if (entry.isFile() && /\.gguf$/i.test(entry.name)) {
          const info = await optionalStat(target);
          if (info?.isFile()) (isProjector(entry.name) ? projectors : weights).push({ path: target, name: entry.name, size: info.size });
        }
      }
      // ponytail: require an unambiguous filename match; add a picker if needed.
      for (const item of weights) {
        const exact = projectors.find(other => other.name.slice(7) === item.name);
        const pairs = projectors.filter(other => pairingKey(other.name.slice(7)) === pairingKey(item.name));
        models.push({ ...item, quant: item.name.match(quantSuffix)?.[1] ?? null, mmproj: exact ?? (pairs.length === 1 ? pairs[0] : null),
          ...(!exact && pairs.length > 1 && { mmprojConflict: true }) });
      }
    }
    await walk(modelsRoot);
    return { models: models.sort((a, b) => a.path.localeCompare(b.path)) };
  }
  const validModelPath = target => validServiceArgs([target]) && path.isAbsolute(target) && path.normalize(target) === target && /\.gguf$/i.test(target);
  async function modelFile(target) {
    if (!validModelPath(target) || !contains(modelsRoot, target)) fail('INVALID_INPUT', 'Choose a local GGUF model.');
    await checkParents(target);
    const info = await optionalStat(target);
    if (!info?.isFile()) fail('INVALID_INPUT', 'Choose an existing regular GGUF model.');
    return { dev: info.dev, ino: info.ino, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
  }
  function checkModelReferences(target, receipts) {
    // ponytail: protect literal service arguments; dependencies hidden in CLI config are not discoverable.
    const references = arg => {
      const file = arg.startsWith('-') && arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : arg;
      return path.isAbsolute(file) && path.normalize(file) === target;
    };
    if (receipts.some(({ kind, recipe }) => kind === 'service' && (recipe.modelPath === target || recipe.mmprojPath === target || recipe.args.some(references)))) {
      fail('CONFLICT', 'Model file is referenced by a service.');
    }
  }
  async function planDeleteModel(body, origin) {
    const saved = await state();
    const identity = await modelFile(body.modelPath);
    checkModelReferences(body.modelPath, saved.receipts);
    const id = randomUUID();
    const proposal = { id, link: `/#plan-${id}`, source: origin, status: 'pending', action: 'delete-model', description: `Delete model file ${body.modelPath}.`, expiresAt: now() + planLifetime[origin] };
    plans.set(id, { public: proposal, entries: [{ modelPath: body.modelPath, identity }], raw: saved.raw });
    return planStatus(id);
  }
  async function deleteModel(entry, receipts) {
    checkModelReferences(entry.modelPath, receipts);
    if (!isDeepStrictEqual(await modelFile(entry.modelPath), entry.identity)) fail('CONFLICT', 'Model changed. Create a new plan.');
    await unlink(entry.modelPath);
    return { ok: true };
  }

  const serviceActions = ['create-service', 'start', 'stop', 'autostart', 'attach-model', 'repair-service'];
  const fail = (code, message) => { throw new InstallerError(code, message); };
  const service = createService({ home, run, optionalStat, checkParents, conflict, fail });
  const serviceDependents = (cli, receipts) => receipts.filter(item => item.kind === 'service' && item.recipe.cliId === cli.id);
  function checkCliDependents(receipt, receipts, action) {
    if (receipt.kind !== 'cli' || !['disable', 'uninstall'].includes(action)) return;
    const dependents = serviceDependents(receipt, receipts);
    if (dependents.length) fail('CONFLICT', `Remove ${dependents.map(item => item.name).join(', ')} before you ${action} CLI ${receipt.name}.`);
  }

  const is9router = recipe => recipe.source.githubUrl === 'https://github.com/decolua/9router';
  const hasTrayFlag = args => args.includes('--tray') || args.includes('-t');
  const needsServiceRepair = receipt => receipt.recipe.backend === 'systemd' && is9router(receipt.recipe) &&
    !hasTrayFlag(receipt.recipe.args) && !receipt.recipe.args.includes('--skip-update') && validServiceArgs(['--tray', ...receipt.recipe.args]);

  async function readServiceStatus(receipt, logs = false, before) {
    const status = await service.status(receipt, logs, before);
    return status.management === 'ready' && needsServiceRepair(receipt) ? { ...status, repair: '9router-non-tty' } : status;
  }

  function serviceReceipt(cli, { args, port, secretKeys, modelPath, mmprojPath }, installedAt = new Date(now()).toISOString()) {
    const { source } = cli.recipe;
    const name = service.unitName(cli);
    // ponytail: llama.cpp flags; add per-runtime arguments when supporting another runtime.
    return { id: componentId(source, `service\n${cli.id}`), kind: 'service', name, version: '1', installedAt,
      recipe: { backend: 'systemd', source, cliId: cli.id, args, ...(port !== undefined && { port }), ...(secretKeys !== undefined && { secretKeys: [...secretKeys] }),
        ...(modelPath !== undefined && { modelPath }), ...(mmprojPath !== undefined && { mmprojPath }) },
      command: [cli.activations.cli.path, ...args, ...(modelPath ? ['--model', modelPath] : []), ...(mmprojPath ? ['--mmproj', mmprojPath] : [])],
      activations: { unit: { path: service.unitPath(cli) } } };
  }

  function adoptedReceipt(unit, githubUrl, fingerprint, installedAt = new Date(now()).toISOString()) {
    const value = source({ githubUrl });
    return { id: componentId({ githubUrl: '' }, `existing-service\n${unit}`), kind: 'service', name: unit, version: '1', installedAt,
      recipe: { backend: 'systemd-existing', source: value, fingerprint }, activations: { unit: { path: service.existingPath(unit) } } };
  }

  async function planAdoption({ unit, githubUrl }, origin, signal) {
    const saved = await state();
    const { state: activeState, fingerprint } = await service.existingStatus(unit);
    if (activeState !== 'active' || !fingerprint) fail('CONFLICT', 'Choose an active user service with an unchanged, user-owned unit and no drop-ins.');
    const receipt = adoptedReceipt(unit, githubUrl, fingerprint);
    if (saved.receipts.some(item => item.kind === 'service' && item.name === unit)) fail('CONFLICT', 'This unit is already registered in DotCode.');
    signal?.throwIfAborted();
    return recordPlan(origin, { action: 'adopt-service', componentId: receipt.id,
      description: `Register the running ${unit} under ${receipt.recipe.source.githubUrl}. Keep the current process, unit file, arguments and environment unchanged. DotCode can start or stop the unit after registration.`,
    }, { entries: [{ receipt }], raw: saved.raw });
  }

  async function checkServiceCli(receipt, receipts) {
    const dependency = receipts.find(item => item.id === receipt.recipe.cliId);
    await checkStore(dependency, cli);
    if (!(await activations(dependency, cli)).cli.enabled) fail('CONFLICT', `Enable CLI ${dependency.name} before using its service.`);
  }

  async function planService({ action, componentId, args, port, autostart, secretKeys, modelPath }, receipts, origin) {
    let receipt = receipts.find(item => item.id === componentId);
    const existing = receipt?.recipe.backend === 'systemd-existing';
    if (action === 'unregister-service') {
      await service.checkUnregister(receipt);
      return { receipt };
    }
    if (existing) {
      if (!['start', 'stop'].includes(action)) fail('INVALID_INPUT', 'DotCode can only start, stop or unregister an adopted service.');
      return { receipt, current: await service.inspect(receipt) };
    }
    const creating = action === 'create-service';
    if (creating) {
      if (receipt?.kind !== 'cli') fail('INVALID_INPUT', 'Choose an installed CLI.');
      if (!validServiceArgs(args) || !validServiceArgs([receipt.activations.cli.path]) || !validServicePort(port)) {
        fail('INVALID_INPUT', 'Use literal CLI arguments and an optional TCP port from 1 to 65535.');
      }
      if (!validSecretKeys(secretKeys)) fail('INVALID_INPUT', 'Supply distinct environment variable names only, not secret values.');
      // 9router 0.6.5 exits from its interactive menu without a TTY. Persist the
      // flag only in new Recipes, so old Receipts still verify against disk.
      if (is9router(receipt.recipe) && !hasTrayFlag(args)) {
        args = ['--tray', ...args];
        if (!validServiceArgs(args)) fail('INVALID_INPUT', 'Leave room for the required 9router --tray argument.');
      }
      receipt = serviceReceipt(receipt, { args, port, secretKeys: secretKeys ?? [] });
      availableId(receipts, receipt.id);
      if (receipts.some(item => item.kind === 'service' && item.name === receipt.name)) conflict(receipt.activations.unit.path);
      const samePort = port !== undefined && receipts.find(item => item.kind === 'service' && item.recipe.port === port);
      if (samePort) fail('CONFLICT', `TCP ${port} is already configured for ${samePort.name}.`);
    } else if (!['enable', 'disable', 'uninstall', 'start', 'stop', 'autostart', 'attach-model', 'repair-service'].includes(action) ||
        action === 'autostart' && typeof autostart !== 'boolean') fail('INVALID_INPUT', 'Choose a valid service operation.');
    if (creating || ['enable', 'start', 'autostart'].includes(action)) await checkServiceCli(receipt, receipts);
    const current = await service.inspect(receipt, creating);
    if (['start', 'autostart'].includes(action) && !current.enabled) fail('CONFLICT', 'Enable the service unit first.');
    let updated, modelFiles;
    if (action === 'repair-service') {
      if (origin !== 'mcp' || !needsServiceRepair(receipt)) fail('INVALID_INPUT', 'Propose a supported DotCode service repair in Assistant.');
      const cli = receipts.find(item => item.id === receipt.recipe.cliId);
      updated = serviceReceipt(cli, { ...receipt.recipe, args: ['--tray', ...receipt.recipe.args] }, receipt.installedAt);
    } else if (action === 'attach-model') {
      const identity = await modelFile(modelPath);
      const model = (await listModels()).models.find(item => item.path === modelPath);
      if (!model) fail('INVALID_INPUT', 'Choose a model from the inventory.');
      if (model.mmprojConflict) fail('CONFLICT', 'Multiple mmproj files match this Model. Keep one match or use an exact filename match before attaching.');
      const mmprojPath = model.mmproj?.path;
      modelFiles = [{ path: modelPath, identity }];
      if (mmprojPath) modelFiles.push({ path: mmprojPath, identity: await modelFile(mmprojPath) });
      const cli = receipts.find(item => item.id === receipt.recipe.cliId);
      updated = serviceReceipt(cli, { ...receipt.recipe, modelPath, mmprojPath }, receipt.installedAt);
    }
    const file = action === 'uninstall' && origin === 'ui' && service.secretFile(receipt);
    const info = file && await service.secretInfo(file).catch(() => null); // An unsafe file is never offered for deletion.
    const dataFile = info ? { path: file, dev: info.dev, ino: info.ino, ctimeMs: info.ctimeMs } : undefined;
    return { receipt, current, autostart, dataFile, updated, modelFiles };
  }

  function describeService(action, receipt, autostart, updated) {
    if (action === 'repair-service') return `Add --tray to ${receipt.name} so 9router can run without a terminal. Restart it if running; otherwise leave it stopped. Keep login autostart and data unchanged.`;
    if (action === 'attach-model') return `Attach Model ${updated.recipe.modelPath} to ${receipt.name}. The CLI must support llama.cpp-style Model flags. Command: ${JSON.stringify(updated.command)}. The service is stopped and restarted if running.`;
    if (action === 'create-service') return `Create ${receipt.name} with login autostart. Command: ${JSON.stringify(receipt.command)}.${receipt.recipe.port ? ` Declared TCP port: ${receipt.recipe.port}.` : ''}`;
    if (action === 'autostart') return `Turn login autostart ${autostart ? 'on' : 'off'} for ${receipt.name}.`;
    if (action === 'uninstall') return `Stop and remove ${receipt.name}. Keep its CLI installed and preserve data by default.`;
    if (action === 'unregister-service') return `Unregister ${receipt.name} from DotCode. Forget only its Receipt. Leave its process, unit, autostart, CLI and data unchanged.`;
    if (action === 'enable') return `Create the unit for ${receipt.name} with login autostart.`;
    if (action === 'disable') return `Stop ${receipt.name} and remove its unit and login autostart.`;
    return `${action === 'start' ? 'Start' : 'Stop'} ${receipt.name}.`;
  }

  async function applyService({ receipt, current, autostart, dataFile, updated, modelFiles }, action, receipts, removeData) {
    const creating = action === 'create-service';
    const latest = await service.inspect(receipt, creating);
    if (latest.enabled !== current.enabled || latest.autostart !== current.autostart) fail('CONFLICT', 'Service Activation changed. Create a new plan.');
    if (receipt.recipe.backend === 'systemd-existing') {
      if (latest.state !== current.state) fail('CONFLICT', 'Service state changed. Create a new plan.');
      if (action === 'start') await service.start(receipt);
      else if (action === 'stop') await service.stop(receipt);
      else fail('INVALID_INPUT', 'Unsupported action for an adopted service.');
      return { ok: true };
    }
    if (creating || ['enable', 'start', 'autostart'].includes(action)) await checkServiceCli(receipt, receipts);
    if (updated) {
      if (latest.state !== current.state) fail('CONFLICT', 'Service state changed. Create a new plan.');
      for (const file of modelFiles ?? []) {
        if (!isDeepStrictEqual(await modelFile(file.path), file.identity)) fail('CONFLICT', 'Model changed. Create a new plan.');
      }
      if (latest.enabled) await checkServiceCli(receipt, receipts);
      if (latest.enabled) await service.disable(receipt, latest);
      try {
        if (latest.enabled) await service.enable(updated, latest.autostart, { createSecrets: false });
        if (runningService(latest.state)) await service.start(updated);
        await save(receipts.map(item => item.id === receipt.id ? updated : item));
      } catch (error) {
        if (latest.enabled) {
          const currentUpdated = await service.inspect(updated);
          if (currentUpdated.enabled) await service.disable(updated, currentUpdated);
          await service.enable(receipt, latest.autostart, { createSecrets: false });
          if (runningService(latest.state)) await service.start(receipt);
        }
        throw error;
      }
    } else if (creating || action === 'enable' && !latest.enabled) {
      await service.enable(receipt);
      if (creating) try { await save([...receipts, receipt]); }
      catch (error) { await service.disable(receipt, await service.inspect(receipt)); throw error; }
    } else if (action === 'disable' || action === 'uninstall') {
      if (latest.enabled) await service.disable(receipt, latest);
      if (action === 'uninstall') {
        try { await save(receipts.filter(item => item.id !== receipt.id)); }
        catch (error) {
          if (latest.enabled) await service.enable(receipt, latest.autostart, { createSecrets: false });
          if (runningService(latest.state)) await service.start(receipt);
          throw error;
        }
        if (removeData) try {
          const info = await service.secretInfo(dataFile.path);
          if (info && info.dev === dataFile.dev && info.ino === dataFile.ino && info.ctimeMs === dataFile.ctimeMs) await unlink(dataFile.path);
          else if (info) return { ok: true, warnings: [`Service removed. Data changed and was kept: ${dataFile.path}`] };
        } catch {
          return { ok: true, warnings: [`Service removed. Could not safely delete ${dataFile.path}.`] };
        }
      }
    } else if (action === 'start') await service.start(receipt);
    else if (action === 'stop') await service.stop(receipt);
    else if (action === 'autostart') await service.setAutostart(receipt, autostart);
    return { ok: true };
  }

  async function serviceStatus(id, { logs = false, before } = {}) {
    if (before !== undefined && (!logs || typeof before !== 'string' || !/^[a-zA-Z0-9;=]{1,512}$/.test(before))) {
      fail('INVALID_INPUT', 'Invalid journal cursor. Refresh the logs and try again.');
    }
    const { receipts } = await state();
    const matches = receipts.filter(item => item.kind === 'service');
    if (id === undefined) return { services: await Promise.all(matches.map(item => readServiceStatus(item))) };
    const receipt = matches.find(item => item.id === id);
    if (!receipt) fail('NOT_FOUND', 'Installed service not found.');
    return readServiceStatus(receipt, logs, before);
  }

  const kinds = new Map([['skill', skill], ['subagent', subagent], ['plugin', plugin], ['cli', cli], ['desktop-app', appImage], ['mcp', mcp], ['service', {
    activationKeys: ['unit'], ownsActivation: service.ownsActivation,
    validReceipt(receipt, _value, ids) {
      if (receipt.recipe.backend === 'systemd-existing') {
        const { source, fingerprint } = receipt.recipe;
        return !ids.has(receipt.id) && validExistingUnit(receipt.name) && typeof fingerprint === 'string' && /^[\da-f]{64}$/.test(fingerprint) &&
          typeof receipt.installedAt === 'string' && isDeepStrictEqual(receipt, adoptedReceipt(receipt.name, source.githubUrl, fingerprint, receipt.installedAt));
      }
      const { args, port, secretKeys, modelPath, mmprojPath } = receipt.recipe;
      return !ids.has(receipt.id) && validServiceArgs(args) && validServicePort(port) && validSecretKeys(secretKeys) &&
        (modelPath === undefined || validModelPath(modelPath) && !isProjector(path.basename(modelPath))) &&
        (mmprojPath === undefined || modelPath !== undefined && validModelPath(mmprojPath) && isProjector(path.basename(mmprojPath)) && path.dirname(mmprojPath) === path.dirname(modelPath)) &&
        Array.isArray(receipt.command) && validServiceArgs(receipt.command.slice(0, 1)) && typeof receipt.installedAt === 'string';
    },
  }]]);
  return { listModels, snapshot, plan, planLibraryAdd, planTerminal, planStatus, listPlans, reject, execute, retryCleanup, serviceStatus, unmanaged, inventory, info: github.info, detect,
    existingServiceStatus: async unit => {
      const { state, unitFileState, fingerprint } = await service.existingStatus(unit);
      return { unit, state, unitFileState, canAdopt: state === 'active' && Boolean(fingerprint) };
    },
    search: async query => {
      const { results, warning } = await github.search(query);
      return { results: await Promise.all(results.map(card => withNixpkgsCli(card))), warning };
    },
    inspect: async (githubUrl, signal) => withNixpkgsCli(await github.inspect(githubUrl, signal), signal),
    refreshDetection: async (card, { requireFresh = false, force = false, signal } = {}) => {
      if (!force && freshDetection(card.detection)) return withNixpkgsCli(card, signal);
      const { detection, latestReleaseAt } = await github.detect(card.githubUrl, { signal });
      if (detection.error) {
        if (requireFresh) throw new InstallerError('SOURCE_ERROR', detection.error);
        return card;
      }
      return withNixpkgsCli({ ...card, detection, ...(latestReleaseAt !== undefined && { latestReleaseAt }) }, signal);
    },
  };
}
