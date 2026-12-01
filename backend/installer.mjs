import { createGithub, githubKey, referenceBadge } from './github.mjs';
import { miseEnv, miseRecipe, nixpkgs, validBinary } from './mise.mjs';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, readlink, realpath, rename, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, promisify } from 'node:util';

export class InstallerError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const conflict = target => { throw new InstallerError('CONFLICT', `Path is not owned by this Component: ${target}`); };
const optionalStat = target => lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
// ponytail: keep the defaults for existing requests; add an explicit Kind when a Backend is shared.
const legacyInstallKinds = new Map([['files', 'skill'], ['nix', 'cli'], ['mise', 'cli']]);

function source(value) {
  if (!value || typeof value.githubUrl !== 'string' || !/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/?$/.test(value.githubUrl)) throw new InstallerError('INVALID_INPUT', 'Use a GitHub repository URL.');
  const githubUrl = githubKey(value.githubUrl);
  if (['.', '..', ''].includes(githubUrl.split('/').at(-1))) throw new InstallerError('INVALID_INPUT', 'Invalid repository name.');
  const subpath = value.subpath ?? '';
  if (typeof subpath !== 'string' || subpath.length > 1000 || (subpath && !subpath.split('/').every(part => /^[\w.-]+$/.test(part) && !['.', '..', '.git'].includes(part)))) throw new InstallerError('INVALID_INPUT', 'Use a relative skill directory without traversal.');
  const ref = value.ref ?? 'HEAD';
  if (typeof ref !== 'string' || !ref || ref.length > 200 || /[\0\r\n]/.test(ref)) throw new InstallerError('INVALID_INPUT', 'Invalid Git ref.');
  return { githubUrl, subpath, ref };
}

export function createInstaller({ directory, home = homedir(), run = promisify(execFile), fetchRemote = globalThis.fetch, now = Date.now, searchPath = process.env.PATH ?? '', env = process.env, nixRoots = ['/nix/store'], loadInstallations = async () => [] } = {}) {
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
      if (!kind || !kind.validReceipt(receipt, value, ids)) throw new Error('Invalid stored Receipt. File unchanged.');
      ids.add(receipt.id);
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
    const result = {};
    for (const agent of kind.activationKeys) {
      const target = receipt.activations[agent].path;
      await checkParents(target);
      const info = await optionalStat(target);
      if (info && installingReceipts) {
        if (!installingReceipts.some(item => kinds.get(item.kind).activationKeys.some(key => item.activations[key].path === target))) {
          const label = fromNix(await resolved(target)) ? 'Nix-managed' : 'Unmanaged';
          throw new InstallerError('CONFLICT', `${label} ${receipt.kind} ${receipt.name} at ${target} blocks this install. Resolve the conflict yourself first; DotCode will not change it.`);
        }
        conflict(target);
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
      // A Receipt records history; lstat establishes current Activation ownership.
      try {
        await checkStore(receipt, kind);
        const current = await activations(receipt, kind);
        return { ...receipt, ...kind.snapshotFields?.(receipt), activations: current, status: kind.activationKeys.some(agent => current[agent].enabled) ? 'enabled' : 'disabled' };
      } catch (error) { return { ...receipt, activations: Object.fromEntries(kind.activationKeys.map(agent => [agent, { path: receipt.activations[agent].path, enabled: false }])), status: 'conflict', error: error.message }; }
    })) };
  }

  async function matchesInstallation(item, target, receipt) {
    if ((item.kind && item.kind !== receipt.kind) || (item.componentId && item.componentId !== receipt.id)) return false;
    if (!path.isAbsolute(target) || githubKey(item.githubUrl) !== githubKey(receipt.recipe.source.githubUrl)) return false;
    const store = target === receipt.storePath;
    const kind = kinds.get(receipt.kind);
    if (!store && !kind.activationKeys.some(key => receipt.activations[key].path === target)) return false;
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
  async function isUnmanagedInstallation(item, receipts) {
    if (!item?.installed || typeof item.githubUrl !== 'string') return false;
    const location = installationPath(item);
    const target = path.isAbsolute(location) ? path.resolve(location) : location;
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
      for (const agent of kind.activationKeys) {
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
    const claudePlugins = path.join(home, '.claude/plugins/installed_plugins.json');
    try {
      const config = await readConfig(claudePlugins);
      for (const [name, registrations] of Object.entries(JSON.parse(config || '{}').plugins ?? {})) {
        for (const entry of Array.isArray(registrations) ? registrations : [registrations]) {
          const target = entry?.installPath;
          if (typeof target === 'string' && path.isAbsolute(target) && !fromNix(target) && !fromNix(await resolved(target))) {
            items.push({ kind: 'plugin', name, agent: 'claude', path: target });
          }
        }
      }
    } catch { warnings.push(`Could not read ${claudePlugins}.`); }
    // Codex config controls enablement; a version directory in its cache records installation.
    const codexCache = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'plugins/cache');
    for (const market of await entries(codexCache)) {
      if (!/^[\w-]+$/.test(path.basename(market)) || !(await found(market))?.isDirectory()) continue;
      for (const plugin of await entries(market)) {
        if (!/^[\w-]+(?:\.[\w-]+)*$/.test(path.basename(plugin)) || !(await found(plugin))?.isDirectory()) continue;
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
      const tables = await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map(file => readFile(file, 'utf8').catch(() => '')));
      const listening = new Set(tables.flatMap(table => [...table.matchAll(/^\s*\d+:\s+[\dA-F]+:([\dA-F]{4})\s+\S+\s+0A\b/gmi)].map(match => parseInt(match[1], 16))));
      for (const [port, users] of ports) {
        const names = users.map(([, name]) => name).join(', ');
        if (users.length > 1) warnings.push(`Port ${port} is declared by ${names}.`);
        if (listening.has(port)) warnings.push(`Port ${port} is already listening. Check whether ${names} can use it.`);
      }
    }
    return { items, warnings };
  }

  const freshDetection = detection => detection && !detection.error && now() - Date.parse(detection.checkedAt) >= 0 && now() - Date.parse(detection.checkedAt) <= 24 * 60 * 60 * 1000;

  const planLifetime = { ui: 15 * 60_000, mcp: 60 * 60_000 };
  function planRecord(id) {
    const record = plans.get(id);
    if (record?.public.status === 'pending' && record.public.expiresAt <= now()) record.public.status = 'expired';
    return record;
  }
  function planStatus(id) {
    const record = planRecord(id);
    if (!record) throw new InstallerError('NOT_FOUND', 'Plan not found.');
    return { ...record.public };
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

  async function plan(body, detection, origin = 'ui') {
    if (!body || !['install', 'enable', 'disable', 'uninstall'].includes(body.action)) throw new InstallerError('INVALID_INPUT', 'Invalid installer action.');
    if (origin === 'mcp' && (body.action !== 'install' || (body.recipe ? !['mise', 'nix'].includes(body.recipe.backend) : typeof body.subpath !== 'string'))) {
      throw new InstallerError('INVALID_INPUT', 'Choose a detected Recipe or skill directory for an install Plan.');
    }
    const saved = await state();
    let receipt, kind, activationKey;
    if (body.action === 'install') {
      const value = source(body);
      const backend = body.recipe ? body.recipe.backend : 'files';
      kind = kinds.get(legacyInstallKinds.get(backend));
      if (!kind) throw new InstallerError('INVALID_INPUT', 'Unsupported Backend.');
      receipt = await kind.planInstall({ value, recipe: body.recipe, detection, receipts: saved.receipts, origin });
      await checkUnmanagedInstall(value, receipt.kind, saved.receipts, receipt.id);
    } else {
      receipt = saved.receipts.find(receipt => receipt.id === body.componentId);
      if (receipt) {
        kind = kinds.get(receipt.kind);
        if (body.action !== 'uninstall') activationKey = kind.activationKey(body.agent);
      }
      if (!receipt || (body.action !== 'uninstall' && !activationKey)) throw new InstallerError('INVALID_INPUT', 'Choose an installed Component and agent.');
    }
    const current = await activations(receipt, kind, body.action === 'install' ? saved.receipts : undefined);
    if (body.action === 'install' && receipt.kind === 'cli') await checkCliShadow(receipt, saved.receipts);
    await checkStore(receipt, kind, body.action === 'install');
    const id = randomUUID();
    const { githubUrl, subpath } = receipt.recipe.source;
    const cliPackage = receipt.recipe.source.package;
    const description = origin !== 'mcp' ? `${body.action} ${receipt.name}` : receipt.kind === 'cli'
      ? `Install ${receipt.name} ${receipt.version} via ${receipt.recipe.backend}${cliPackage ? ` (${receipt.recipe.source.type}:${cliPackage})` : ''} from ${githubUrl}${receipt.recipe.requirements?.length ? ` (${receipt.recipe.requirements.join(', ')} via Nix)` : ''}.`
      : `Install ${receipt.name} from ${githubUrl} (${subpath || 'repository root'}) for Codex and Claude.`;
    const proposal = { id, link: `/#plan-${id}`, source: origin, status: 'pending', action: body.action, description,
      componentId: receipt.id, version: receipt.version, expiresAt: now() + planLifetime[origin] };
    // ponytail: keep recent statuses in memory; add persistence only if Plans must survive restarts.
    for (const [key, record] of plans) {
      if (record.public.status !== 'running' && record.public.expiresAt + planLifetime.mcp < now()) plans.delete(key);
    }
    plans.set(id, { public: proposal, receipt, activationKey, raw: saved.raw, current });
    return { ...proposal };
  }

  async function checkStore(receipt, kind, installing = false) {
    await checkParents(receipt.storePath);
    const info = await optionalStat(receipt.storePath);
    if (installing ? info : !info || !await kind.ownsStore(receipt, receipt.storePath, info)) conflict(receipt.storePath);
  }

  async function removeStore(receipt, kind, target = receipt.storePath) {
    await checkParents(target);
    const info = await optionalStat(target);
    if (!info) return;
    if (!await kind.ownsStore(receipt, target, info)) conflict(target);
    await kind.removeStore(target, receipt);
  }

  async function createActivation(receipt, kind, target) {
    await checkParents(target);
    await mkdir(path.dirname(target), { recursive: true });
    await kind.createActivation(receipt, target);
  }

  async function execute(id, origin = 'ui') {
    if (executing) throw new InstallerError('BUSY', 'Another installer action is running.');
    const approved = planRecord(id);
    if (approved?.public.source !== origin || approved.public.status !== 'pending') throw new InstallerError('INVALID_PLAN', 'Plan expired or already used, or requires a different approval.');
    approved.public.status = 'running';
    executing = true;
    try {
      const result = await applyPlan(approved);
      approved.public.status = 'done';
      return result;
    } catch (error) {
      approved.public.status = 'failed';
      throw error;
    } finally { executing = false; }
  }

  async function applyPlan(approved) {
    const { receipt, activationKey } = approved;
    const kind = kinds.get(receipt.kind);
    const created = [];
    let installed = false;
    try {
      const saved = await state();
      if (saved.raw !== approved.raw) throw new InstallerError('CONFLICT', 'Receipts changed. Create a new plan.');
      const current = await activations(receipt, kind, approved.public.action === 'install' ? saved.receipts : undefined);
      if (JSON.stringify(current) !== JSON.stringify(approved.current)) throw new InstallerError('CONFLICT', 'Activations changed. Create a new plan.');
      if (approved.public.action !== 'install') {
        await checkStore(receipt, kind);
        if (approved.public.action === 'uninstall') {
          const quarantine = receipt.storePath + '.remove-' + randomUUID();
          await rename(receipt.storePath, quarantine);
          const removed = [];
          try {
            for (const agent of kind.activationKeys) if (current[agent].enabled) {
              await unlink(current[agent].path);
              removed.push(current[agent].path);
            }
            await save(saved.receipts.filter(item => item.id !== receipt.id));
          } catch (error) {
            await rename(quarantine, receipt.storePath);
            for (const target of removed) await createActivation(receipt, kind, target);
            throw error;
          }
          await removeStore(receipt, kind, quarantine);
          return { ok: true };
        }
        const target = current[activationKey].path;
        const enabled = approved.public.action === 'enable';
        if (enabled !== current[activationKey].enabled) {
          if (enabled) {
            await createActivation(receipt, kind, target);
          } else await unlink(target);
          try {
            receipt.activations = { ...current, [activationKey]: { path: target, enabled } };
            await save(saved.receipts.map(item => item.id === receipt.id ? receipt : item));
          } catch (error) {
            if (enabled) await unlink(target);
            else await createActivation(receipt, kind, target);
            throw error;
          }
        }
        return { ok: true };
      }
      await checkUnmanagedInstall(receipt.recipe.source, receipt.kind, saved.receipts, receipt.id);
      if (receipt.kind === 'cli') await checkCliShadow(receipt, saved.receipts);
      await checkStore(receipt, kind, true);
      await kind.installStore(receipt);
      installed = true;
      await activations(receipt, kind, saved.receipts);
      for (const agent of kind.activationKeys) {
        const target = receipt.activations[agent].path;
        await createActivation(receipt, kind, target);
        created.push(target);
        receipt.activations[agent].enabled = true;
      }
      await save([...saved.receipts, receipt]);
      return { ok: true };
    } catch (error) {
      for (const target of created) {
        const info = await optionalStat(target);
        if (info && await kind.ownsActivation(receipt, target, info)) await unlink(target);
      }
      if (installed) await removeStore(receipt, kind);
      throw error;
    }
  }

  const agentNames = ['codex', 'claude'];
  const skillId = value => componentId(value, value.subpath);
  const skillStorePath = (id, version, outputName) => storeVersionPath('store/skills', id, version, outputName);
  const skillActivationPath = (agent, name) => path.join(home, agent === 'codex' ? '.agents' : '.claude', 'skills', name);

  async function detectSkill(value, detection) {
    if (value.ref === 'HEAD' && freshDetection(detection)) {
      if (!detection.skillPaths.includes(value.subpath)) throw new InstallerError('NOT_SKILL', 'No SKILL.md or skill.md in that directory.');
      return detection.commit;
    }
    const { version, tree } = await github.repository(value.githubUrl, value.ref);
    const marker = value.subpath ? `${value.subpath}/` : '';
    if (!tree.some(entry => [marker + 'SKILL.md', marker + 'skill.md'].includes(entry.path) && entry.type === 'blob' && ['100644', '100755'].includes(entry.mode))) throw new InstallerError('NOT_SKILL', 'No SKILL.md or skill.md in that directory.');
    return version;
  }

  async function checkTree(target) {
    const info = await lstat(target);
    // ponytail: skills contain regular files and directories; add validated internal symlinks when needed.
    if (!info.isDirectory() && !info.isFile()) throw new InstallerError('INVALID_SOURCE', 'Skill contents must be regular files and directories.');
    if (info.isDirectory()) for (const name of await readdir(target)) if (name !== '.git') await checkTree(path.join(target, name));
  }

  async function checkout(receipt) {
    const stagingRoot = path.join(directory, 'staging');
    await checkParents(path.join(stagingRoot, 'checkout'));
    await mkdir(stagingRoot, { recursive: true, mode: 0o700 });
    const temporary = await mkdtemp(path.join(stagingRoot, 'skill-'));
    const checkoutDirectory = path.join(temporary, 'checkout');
    await mkdir(checkoutDirectory);
    const git = args => run('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: checkoutDirectory, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout: 120000, maxBuffer: 1024 * 1024 });
    try {
      await git(['init']);
      await git(['remote', 'add', 'origin', receipt.recipe.source.githubUrl + '.git']);
      await git(['fetch', '--depth=1', '--filter=blob:none', 'origin', receipt.version]);
      if (receipt.recipe.source.subpath) await git(['sparse-checkout', 'set', '--no-cone', '/' + receipt.recipe.source.subpath + '/']);
      await git(['checkout', '--detach', 'FETCH_HEAD']);
      if ((await git(['rev-parse', 'HEAD'])).stdout.trim() !== receipt.version) throw new Error('Checkout does not match the pinned commit.');
      const skillDirectory = path.join(checkoutDirectory, receipt.recipe.source.subpath);
      await checkParents(path.join(skillDirectory, 'SKILL.md'));
      await checkTree(skillDirectory);
      if (!(await Promise.all(['SKILL.md', 'skill.md'].map(name => optionalStat(path.join(skillDirectory, name))))).some(info => info?.isFile())) throw new Error('Checkout has no skill marker.');
      await checkParents(receipt.storePath);
      if (await optionalStat(receipt.storePath)) conflict(receipt.storePath);
      await mkdir(path.dirname(receipt.storePath), { recursive: true, mode: 0o700 });
      const payload = path.join(temporary, 'payload');
      await cp(skillDirectory, payload, { recursive: true, errorOnExist: true, force: false, filter: target => path.basename(target) !== '.git' });
      await checkStore(receipt, skill, true);
      await rename(payload, receipt.storePath);
    } finally { await rm(temporary, { recursive: true, force: true }); }
  }

  const skill = {
    backend: 'files',
    activationKeys: agentNames,
    activationKey: agent => agentNames.includes(agent) ? agent : undefined,
    validReceipt(receipt, value, ids) {
      const validActivation = agentNames.every(agent => receipt.activations?.[agent]?.path === skillActivationPath(agent, receipt.name));
      return receipt.recipe.backend === skill.backend && validReceiptIdentity(receipt, skillId(value), ids)
        && receipt.storePath === skillStorePath(receipt.id, receipt.version, receipt.outputName) && validActivation;
    },
    async planInstall({ value, detection, receipts }) {
      const id = availableId(receipts, skillId(value));
      const name = value.subpath.split('/').at(-1) || value.githubUrl.split('/').at(-1);
      if (!/^[\w.-]{1,100}$/.test(name)) throw new InstallerError('INVALID_INPUT', 'Skill directory name is too long.');
      const version = await detectSkill(value, detection);
      const activations = Object.fromEntries(agentNames.map(agent => [agent, { path: skillActivationPath(agent, name) }]));
      return { id, name, kind: 'skill', recipe: { backend: skill.backend, source: value }, version, storePath: skillStorePath(id, version), installedAt: new Date(now()).toISOString(), activations };
    },
    installStore: checkout,
    ownsStore: (_receipt, _target, info) => info.isDirectory(),
    removeStore: target => rm(target, { recursive: true }),
    createActivation: (receipt, target) => symlink(receipt.storePath, target),
    ownsActivation: async (receipt, target, info) => info.isSymbolicLink() && path.resolve(path.dirname(target), await readlink(target)) === receipt.storePath,
  };

  const cliId = value => componentId(value, `cli\n${value.type}\n${value.attribute}`);
  const cliStorePath = (id, version, outputName) => storeVersionPath('store/nix', id, version, outputName);
  const onPath = target => pathDirectories.includes(target);
  async function checkCliShadow(receipt, receipts) {
    const wrapperDir = path.dirname(receipt.activations.cli.path);
    const wrapperRealDir = await resolved(wrapperDir);
    if (!onPath(wrapperDir) && !wrapperRealDir) return;
    const earlier = [];
    for (const bin of pathDirectories) {
      if (bin === wrapperDir || wrapperRealDir && await resolved(bin) === wrapperRealDir) {
        for (const dir of earlier) {
          const target = path.join(dir, receipt.name);
          if (!isExecutable(await stat(target).catch(() => null))) continue;
          const managed = fromNix(await resolved(target)) || receipts.some(item => item.kind === 'cli' && item.activations.cli.path === target);
          const label = managed ? 'CLI' : 'Unmanaged CLI';
          throw new InstallerError('CONFLICT', `${label} ${receipt.name} at ${target} is earlier on PATH and blocks this install. Move ${wrapperDir} ahead on PATH or resolve the conflict yourself; DotCode will not change it.`);
        }
        return;
      }
      earlier.push(bin);
    }
  }
  const cliDirectory = () => path.join(home, onPath(path.join(home, '.local/bin')) ? '.local/bin' : '.dotcode/bin');
  const shellQuote = value => "'" + value.replaceAll("'", "'\\''") + "'";
  const requirementsDir = receipt => path.join(receipt.storePath, 'requirements');
  const binaryPath = receipt => path.join(receipt.storePath, 'bin', receipt.name);
  const wrapper = receipt => {
    const requirements = receipt.recipe.requirements?.map(name => path.join(requirementsDir(receipt), name, 'bin')) ?? [];
    const scopedPath = requirements.length ? `export PATH=${shellQuote(requirements.join(':'))}\${PATH:+:$PATH}\n` : '';
    return `#!/bin/sh\n# managed-by: dotcode\n# component: ${receipt.id}\n${scopedPath}exec ${shellQuote(binaryPath(receipt))} "$@"\n`;
  };

  const nixJSON = async args => JSON.parse((await run('nix', args, { timeout: 120000, maxBuffer: 4 * 1024 * 1024 })).stdout);
  const nixPackage = (reference, flake) => nixJSON(['eval', '--json', reference, '--apply',
    'p: assert (p.type or null) == "derivation"; { mainProgram = p.meta.mainProgram or null; pname = p.pname or null; outputName = (p.bin or p).outputName or "out"; outputPath = (p.bin or p).outPath; }',
    ...(flake ? ['--no-accept-flake-config', '--no-write-lock-file', '--option', 'pure-eval', 'true', '--option', 'allow-import-from-derivation', 'false'] : []),
  ]);
  const github = createGithub({ fetchRemote, run, now, env, probeFlakeCli: async (repo, commit) => {
    const reference = `github:${repo}/${commit}`;
    let metadata;
    try { metadata = await nixPackage(`${reference}#`, true); }
    catch (error) {
      if (error.stderr?.includes(`error: flake '${reference}' does not provide attribute 'packages.`)) return false;
      throw error;
    }
    if (typeof metadata?.outputPath !== 'string' || !path.isAbsolute(metadata.outputPath)) throw new Error('Nix returned an invalid output path.');
    // ponytail: keep ambiguous default packages as candidates; verify the binary after an approved build.
    return validName(metadata.mainProgram) || metadata.outputName === 'bin' ? true : 'candidate';
  } });
  const validAttribute = value => typeof value === 'string' && /^[a-zA-Z_][\w-]*(\.[a-zA-Z_][\w-]*)*$/.test(value);

  function nixSource(value) {
    const normalized = source(value);
    if (normalized.subpath || !['flake', 'nixpkgs'].includes(value.type) || (value.type === 'flake' ? value.attribute !== '' : !validAttribute(value.attribute))) throw new InstallerError('INVALID_INPUT', 'Choose a detected Nix Recipe.');
    return { ...normalized, type: value.type, attribute: value.attribute };
  }

  const installable = receipt => `${receipt.recipe.source.type === 'flake' ? 'github:' + receipt.recipe.source.githubUrl.slice('https://github.com/'.length) : 'github:NixOS/nixpkgs'}/${receipt.version}#${receipt.recipe.source.attribute}`;

  async function detect(body, expectedCommit) {
    const value = source(body);
    const { detection: { badges, commit: version, error }, recipes, warnings } = await github.detect(value.githubUrl, undefined, value.ref, !value.subpath);
    if (expectedCommit && version !== expectedCommit) throw new InstallerError('CONFLICT', 'Detector result changed. Start a new Install chat turn.');
    const candidates = value.subpath ? [] : recipes.map(recipe => ({ kind: 'cli', recipe, reason: `Compatible ${recipe.source.type} Recipe; prefer mise over Nix for this CLI.` }));
    if (!error && referenceBadge(badges)) return { candidates, version, warnings };
    const candidate = (type, attribute, reason) => ({ kind: 'cli', recipe: { backend: 'nix', source: { ...value, type, attribute } }, reason });
    // ponytail: flake detection offers the default package; enumerate variants when selection is supported.
    if (!value.subpath && badges.includes('Nix flake')) {
      candidates.push(candidate('flake', '', 'Repository flake takes priority on NixOS.'));
    }
    let packages = {};
    try { packages = await nixJSON(['search', '--json', 'nixpkgs', '(' + value.githubUrl.split('/').at(-1).replaceAll('.', '[._-]') + ')']); }
    catch (error) { warnings.push(`Could not search nixpkgs: ${error.message}`); }
    for (const key of Object.keys(packages)) {
      const attribute = key.replace(/^legacyPackages\.[^.]+\./, '');
      if (!validAttribute(attribute)) continue;
      let meta;
      try { meta = await nixJSON(['eval', '--json', `nixpkgs#${attribute}`, '--apply', 'p: { homepage = p.meta.homepage or null; changelog = p.meta.changelog or null; sourceUrl = p.src.url or null; }']); }
      catch (error) { warnings.push(`Could not inspect nixpkgs ${attribute}: ${error.message}`); continue; }
      const urls = [meta.homepage, meta.changelog, meta.sourceUrl].flat();
      if (urls.some(url => typeof url === 'string' && (githubKey(url) === value.githubUrl || url.toLowerCase().startsWith(value.githubUrl + '/')))) {
        candidates.push(candidate('nixpkgs', attribute, 'Matching nixpkgs package is preferred after the repository flake on NixOS.'));
      }
    }
    return { candidates, version, warnings };
  }

  async function buildNix(receipt) {
    await mkdir(path.dirname(receipt.storePath), { recursive: true, mode: 0o700 });
    try {
      await run('nix', ['build', `${installable(receipt)}^${receipt.outputName}`, '--out-link', cliStorePath(receipt.id, receipt.version)], { timeout: 10 * 60 * 1000, maxBuffer: 4 * 1024 * 1024 });
      await checkStore(receipt, cli);
      const binary = await stat(path.join(receipt.storePath, 'bin', receipt.name));
      if (!binary.isFile() || !(binary.mode & 0o111)) throw new InstallerError('INVALID_SOURCE', 'Nix output does not contain the executable CLI.');
    } catch (error) {
      await removeStore(receipt, cli);
      throw error;
    }
  }

  const miseId = recipe => componentId(recipe.source, `cli\nmise\n${recipe.source.type}\n${recipe.source.package}\n${recipe.binary}`);
  const miseStorePath = (id, version) => storeVersionPath('store/mise', id, version);
  const storeMarker = receipt => `${receipt.id}\n${receipt.version}\n`;
  const mise = {
    validReceipt(receipt, value, ids) {
      const { recipe, version, id } = receipt;
      const normalized = miseRecipe(value, recipe.source.type, recipe.source.package, recipe.version, recipe.binary);
      const legacyCargo = normalized?.source.type === 'cargo' && isDeepStrictEqual(recipe, { ...normalized, requirements: ['cargo', 'rustc', 'gcc'] });
      return normalized && !value.subpath && (isDeepStrictEqual(recipe, normalized) || legacyCargo) && version === normalized.version
        && receipt.name === normalized.binary && id === miseId(normalized) && !ids.has(id) && receipt.storePath === miseStorePath(id, version);
    },
    async planInstall({ value, recipe, receipts, detection, origin }) {
      const { candidates } = await detect(value, origin === 'mcp' ? detection?.commit : undefined);
      const selected = candidates.find(candidate => isDeepStrictEqual(candidate.recipe, recipe))?.recipe;
      if (!selected) throw new InstallerError('INVALID_INPUT', 'Choose a detected mise Recipe for this Card.');
      const id = availableId(receipts, miseId(selected));
      const { version, binary: name } = selected;
      return { id, name, kind: 'cli', recipe: selected, version, storePath: miseStorePath(id, version),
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
        const miseOutput = (await build('mise', ['--no-link', '--print-out-paths'])).stdout.trim();
        if (!path.isAbsolute(miseOutput) || !fromNix(miseOutput)) throw new Error('Nix returned an invalid mise output.');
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
        await run(path.join(miseOutput, 'bin/mise'), ['--no-config', 'install-into', `${type}:${name}@${version}`, tool],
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
        await mkdir(path.dirname(binaryPath(receipt)));
        await symlink(path.relative(path.dirname(binaryPath(receipt)), binary), binaryPath(receipt));
      } catch (error) {
        await removeStore(receipt, cli);
        throw error;
      }
    },
    async ownsStore(receipt, target, info) {
      if (!info.isDirectory()) return false;
      const marker = path.join(target, '.dotcode');
      return (await optionalStat(marker))?.isFile() && await readFile(marker, 'utf8') === storeMarker(receipt);
    },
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
    async planInstall({ value, recipe, receipts, detection, origin }) {
      const selected = nixSource(recipe.source);
      if (JSON.stringify(source(selected)) !== JSON.stringify(value)) throw new InstallerError('INVALID_INPUT', 'Recipe must belong to the selected Card.');
      const { candidates, version: repoVersion, warnings } = await detect(value, origin === 'mcp' ? detection?.commit : undefined);
      if (!candidates.some(candidate => JSON.stringify(candidate.recipe.source) === JSON.stringify(selected))) {
        if (warnings.length) throw new InstallerError('SOURCE_ERROR', warnings.join('\n'));
        throw new InstallerError('INVALID_INPUT', 'Choose a detected Nix Recipe.');
      }
      const id = availableId(receipts, cliId(selected));
      const version = selected.type === 'flake' ? repoVersion : (await nixJSON(['flake', 'metadata', '--json', 'nixpkgs'])).locked?.rev;
      if (!/^[\da-f]{40}$/.test(version)) throw new InstallerError('SOURCE_ERROR', 'Nix returned an invalid revision.');
      const receipt = { id, kind: 'cli', recipe: { backend: 'nix', source: selected }, version, storePath: cliStorePath(id, version), installedAt: new Date(now()).toISOString() };
      const metadata = await nixPackage(installable(receipt), selected.type === 'flake');
      const name = metadata.mainProgram ?? metadata.pname ?? value.githubUrl.split('/').at(-1);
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
    ownsStore: async (receipt, target, info) => info.isSymbolicLink() && await readlink(target) === receipt.outputPath,
    removeStore: unlink,
  };
  const cliBackends = new Map([['mise', mise], ['nix', nix]]);
  const cli = {
    activationKeys: ['cli'],
    activationKey: () => 'cli',
    validReceipt(receipt, value, ids) {
      return [path.join(home, '.local/bin', receipt.name), path.join(home, '.dotcode/bin', receipt.name)].includes(receipt.activations?.cli?.path)
        && cliBackends.get(receipt.recipe.backend)?.validReceipt(receipt, value, ids);
    },
    planInstall: input => cliBackends.get(input.recipe.backend).planInstall(input),
    installStore: receipt => cliBackends.get(receipt.recipe.backend).installStore(receipt),
    ownsStore: (receipt, target, info) => cliBackends.get(receipt.recipe.backend).ownsStore(receipt, target, info),
    removeStore: (target, receipt) => cliBackends.get(receipt.recipe.backend).removeStore(target),
    createActivation: (receipt, target) => writeFile(target, wrapper(receipt), { flag: 'wx', mode: 0o755 }),
    ownsActivation: async (receipt, target, info) => info.isFile() && await readFile(target, 'utf8') === wrapper(receipt),
    snapshotFields: receipt => ({ needsPath: !onPath(path.dirname(receipt.activations.cli.path)) }),
  };

  const kinds = new Map([['skill', skill], ['cli', cli]]);
  return { snapshot, plan, planStatus, listPlans, reject, execute, unmanaged, inventory, search: github.search, inspect: github.inspect, info: github.info, detect,
    refreshDetection: async (card, { requireFresh = false, force = false } = {}) => {
      if (!force && freshDetection(card.detection)) return card;
      const { detection, latestReleaseAt } = await github.detect(card.githubUrl);
      if (detection.error) {
        if (requireFresh) throw new InstallerError('SOURCE_ERROR', detection.error);
        return card;
      }
      return { ...card, detection, ...(latestReleaseAt !== undefined && { latestReleaseAt }) };
    },
  };
}
