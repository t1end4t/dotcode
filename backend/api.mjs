import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import express from 'express';
import { createInstaller, InstallerError } from './installer.mjs';
import { detectorSource, githubKey as catalogKey, githubRepo } from './github.mjs';
import { maxSubagentCandidates, subagentFormat } from './subagent.mjs';
import { maxPluginCandidates, validPluginCandidate } from './plugin.mjs';
import { validBinary } from './mise.mjs';
import { attachMcp, fileBearer, newBearer } from './mcp.mjs';
import { answerChat } from './chat.mjs';
import { listAppServerModels } from './codex-app-server.mjs';

const maxImageBytes = 5 * 1024 ** 2;
const maxTurnImageBytes = 2 * maxImageBytes;
const maxTurnImages = 4;
function validChatImages(images) {
  if (!Array.isArray(images) || images.length > maxTurnImages) return false;
  let total = 0;
  for (const url of images) {
    if (typeof url !== 'string') return false;
    const type = /^data:image\/(png|jpeg|webp);base64,/.exec(url);
    if (!type) return false;
    const encoded = url.slice(type[0].length);
    if (encoded.length > Math.ceil(maxImageBytes / 3) * 4) return false;
    const data = Buffer.from(encoded, 'base64');
    total += data.length;
    if (data.length > maxImageBytes || total > maxTurnImageBytes || data.toString('base64') !== encoded) return false;
    if (type[1] === 'png' && !data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) ||
        type[1] === 'jpeg' && !data.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex')) ||
        type[1] === 'webp' && (data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WEBP')) return false;
  }
  return true;
}

const textFields = ['name', 'githubUrl', 'action', 'location', 'method', 'configurationNotes', 'version'];
const catalogFields = ['id', 'name', 'repo', 'githubUrl', 'category', 'categoryLabel', 'description', 'primaryLanguage', 'defaultInstallCommand', 'customNotes', 'customCommand'];
function validateCatalog(items, { imported = false } = {}) {
  if (!Array.isArray(items) || items.length > 200 || !items.every(item => item &&
      catalogFields.every(field => typeof item[field] === 'string' && item[field].length <= 16000) && item.id.trim() && item.name.trim() &&
      item.category.trim() && item.category.length <= 80 && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(item.githubUrl) &&
      Array.isArray(item.tags) && item.tags.length <= 50 && item.tags.every(tag => typeof tag === 'string' && tag.length <= 100) &&
      (item.kind === undefined || ['cli', 'desktop-app', 'skill', 'mcp', 'subagent', 'plugin'].includes(item.kind)) &&
      (item.iconUrl === undefined || typeof item.iconUrl === 'string' && item.iconUrl.length <= 2048 && /^https:\/\/(?:avatars|raw)\.githubusercontent\.com\//.test(item.iconUrl)) &&
      (item.stars === undefined || Number.isSafeInteger(item.stars) && item.stars >= 0) &&
      (item.latestReleaseAt == null || typeof item.latestReleaseAt === 'string' && Number.isFinite(Date.parse(item.latestReleaseAt))) &&
      (imported || item.detection === undefined || item.detection &&
        typeof item.detection.checkedAt === 'string' && Number.isFinite(Date.parse(item.detection.checkedAt)) &&
        (item.detection.error === undefined || typeof item.detection.error === 'string' && item.detection.error.length > 0 && item.detection.error.length <= 1000) &&
        (/^[a-f\d]{40}$/.test(item.detection.commit) || item.detection.commit === null && item.detection.error && item.detection.skillPaths?.length === 0) &&
        (item.detection.nixpkgsCli === undefined || item.detection.source === detectorSource && !item.detection.error && typeof item.detection.nixpkgsCli === 'boolean') &&
        (item.detection.releaseTag === undefined || item.detection.source === detectorSource && typeof item.detection.releaseTag === 'string' &&
          item.detection.releaseTag.length > 0 && item.detection.releaseTag.length <= 200 && !['.', '..'].includes(item.detection.releaseTag)) &&
        Array.isArray(item.detection.badges) && item.detection.badges.length <= 10 && item.detection.badges.every(badge => ['Skill', 'MCP', 'CLI', 'Nix flake', 'npm CLI', 'AppImage', 'Subagent', 'Plugin', 'Hook', 'Library', 'Unknown'].includes(badge)) &&
        (item.detection.plugins === undefined || item.detection.source === detectorSource &&
          Array.isArray(item.detection.plugins) && item.detection.plugins.length <= maxPluginCandidates && item.detection.plugins.every(validPluginCandidate)) &&
        (item.detection.subagents === undefined || item.detection.source === detectorSource &&
          Array.isArray(item.detection.subagents) && item.detection.subagents.length <= maxSubagentCandidates &&
          item.detection.subagents.every(entry => entry && ['claude', 'codex'].includes(entry.agent) &&
            subagentFormat(entry.subpath) === entry.agent && validBinary(entry.name) && !entry.name.startsWith('.'))) &&
        Array.isArray(item.detection.skillPaths) && item.detection.skillPaths.length <= 10000 && item.detection.skillPaths.every(value => typeof value === 'string' && value.length <= 1000 && !value.includes('\\') && !value.startsWith('/') && !value.split('/').some(part => ['.', '..'].includes(part)))) ) ||
      new Set(items.map(item => item.id)).size !== items.length ||
      new Set(items.map(item => catalogKey(item.githubUrl))).size !== items.length) throw new Error('Invalid catalog. File unchanged.');
  return items.map(item => ({ ...Object.fromEntries([...catalogFields, 'stars', 'latestReleaseAt', 'kind', 'iconUrl'].filter(field => item[field] !== undefined).map(field => [field, item[field]])), tags: item.tags,
    ...(!imported && item.detection && { detection: {
      ...(item.detection.source === detectorSource && { source: detectorSource }),
      checkedAt: item.detection.checkedAt, commit: item.detection.commit, badges: item.detection.badges, skillPaths: item.detection.skillPaths,
      ...(item.detection.subagents && { subagents: item.detection.subagents.map(({ subpath, agent, name }) => ({ subpath, agent, name })) }),
      ...(item.detection.plugins && { plugins: item.detection.plugins.map(({ subpath, name, marketplacePath, agent }) => ({ subpath, name, ...(agent && { agent }), ...(marketplacePath !== undefined && { marketplacePath }) })) }),
      ...(item.detection.releaseTag && { releaseTag: item.detection.releaseTag }),
      ...(item.detection.nixpkgsCli !== undefined && { nixpkgsCli: item.detection.nixpkgsCli }), ...(item.detection.error && { error: item.detection.error }),
    } }),
  }));
}

function contains(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

async function canonicalPath(target) {
  try { return await realpath(target); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const info = await lstat(target).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (info?.isSymbolicLink()) throw new Error('Desktop path contains a dangling symlink.');
    return path.join(await canonicalPath(path.dirname(target)), path.basename(target));
  }
}

// ponytail: catalog-matched Nix v3 profiles only; add adapters when other installation methods need discovery.
async function discoverInstallations(directory, installations) {
  let catalog;
  try { catalog = validateCatalog(JSON.parse(await readFile(path.join(directory, 'catalog.json'), 'utf8'))); }
  catch { return installations; }
  const observed = [...installations];
  const workspace = await realpath(path.join(directory, 'workspace')).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
  if (!workspace || workspace === directory || !contains(directory, workspace)) return installations;
  for (const item of catalog) {
    if (!/^[\w-]+$/.test(item.id)) continue;
    const location = path.join(workspace, 'apps', item.id, 'profile');
    const key = catalogKey(item.githubUrl);
    const previousIndex = observed.findIndex(record => typeof record?.githubUrl === 'string' && catalogKey(record.githubUrl) === key &&
      typeof record.location === 'string' && (record.location === location || (/nix/i.test(record.method) && contains(location, record.location))));
    const previous = observed[previousIndex];
    let manifest;
    try {
      if (!contains(workspace, await realpath(path.dirname(location)))) continue;
      manifest = JSON.parse(await readFile(path.join(location, 'manifest.json'), 'utf8'));
      if (manifest.version !== 3 || !manifest.elements || typeof manifest.elements !== 'object' || Array.isArray(manifest.elements)) continue;
    } catch (error) {
      if (error.code === 'ENOENT' && previous) observed[previousIndex] = { ...previous, installed: false };
      continue;
    }
    const storePaths = Object.values(manifest.elements).filter(entry => entry?.active === true && Array.isArray(entry.storePaths))
      .flatMap(entry => entry.storePaths).filter(target => typeof target === 'string' && path.isAbsolute(target));
    let root;
    const binaries = await readdir(path.join(location, 'bin')).catch(() => []);
    for (const name of binaries) {
      try {
        const target = await realpath(path.join(location, 'bin', name));
        const info = await stat(target);
        if (!info.isFile() || !(info.mode & 0o111)) continue;
        for (const storePath of storePaths) {
          if (await realpath(path.join(storePath, 'bin', name)).catch(() => null) === target) {
            root = storePath;
            break;
          }
        }
        if (root) break;
      } catch {}
    }
    if (!root) {
      if (previous) observed[previousIndex] = { ...previous, installed: false };
      continue;
    }
    const discovered = {
      ...Object.fromEntries(textFields.map(field => [field, ''])), ...previous,
      name: item.name, githubUrl: item.githubUrl.replace(/\/$/, ''), installed: true,
      location, method: 'Nix profile (disk discovery)',
      version: path.basename(root).match(/^[^-]+-.+-(\d[^/]*)$/)?.[1] ?? '',
      configurationNotes: `Active profile manifest and executable checked on disk. Not a runtime health check. Unmanaged: no Receipt, display only.`,
      verifiedAt: new Date().toISOString(),
    };
    if (previous) observed[previousIndex] = discovered;
    else observed.push(discovered);
  }
  return observed;
}
function loopbackAddress(address) {
  const ip = address?.replace(/^::ffff:/, '');
  return ip === '::1' || ip?.startsWith('127.') ? ip : undefined;
}

// Use the accepted socket's loopback address, never a client-supplied Host.
function localOrigin(req) {
  const ip = loopbackAddress(req.socket.localAddress);
  return ip && `http://${ip === '::1' ? '[::1]' : ip}:${req.socket.localPort}`;
}

function isLocalRequest(req) {
  if (!loopbackAddress(req.socket.remoteAddress)) return false;
  const { host, origin, 'sec-fetch-site': fetchSite } = req.headers;
  if (req.headersDistinct.host?.length !== 1 || !/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d{1,5})?$/i.test(host)) return false;
  try {
    const expectedOrigin = new URL(`http://${host}`).origin;
    return fetchSite !== 'cross-site' && (origin === undefined || origin === expectedOrigin);
  } catch { return false; }
}

export function attachApi(app, {
  directory = process.env.DOTCODE_HOME || path.join(homedir(), '.dotcode'),
  fetchRelease = globalThis.fetch,
  installerOptions = {},
  launchAppServer = /** @type {Awaited<ReturnType<typeof import('./codex-native.mjs').nativeCodex>>} */ (undefined),
  claudeRuntime = /** @type {Awaited<ReturnType<typeof import('./claude-native.mjs').nativeClaude>>} */ (undefined),
  sessionUnavailable = 'No verified Codex app-server launcher is configured.',
} = {}) {
  directory = path.resolve(directory);
  const appDirectory = fileURLToPath(new URL('..', import.meta.url));
  const protectedDirectories = [appDirectory, path.join(homedir(), 'nix-dev', 'nixos-conf')];
  const checkDirectory = target => {
    if (protectedDirectories.some(protectedPath => contains(protectedPath, target) || contains(target, protectedPath))) {
      throw new Error('DOTCODE_HOME must be separate from the DotCode source and NixOS configuration.');
    }
  };
  checkDirectory(directory);
  let busy = false;
  let initializingCatalog = false;
  const statePath = path.join(directory, 'inventory.json');
  const catalogPath = path.join(directory, 'catalog.json');
  const loadCatalog = async signal => {
    try { return validateCatalog(JSON.parse(await readFile(catalogPath, { encoding: 'utf8', signal }))); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const workspace = path.join(directory, 'workspace');
  const prepare = async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    checkDirectory(await realpath(directory));
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const root = await realpath(directory);
    const target = await realpath(workspace);
    if (root === target || !contains(root, target)) throw new Error('Managed workspace must stay inside DOTCODE_HOME.');
    checkDirectory(await realpath(workspace));
  };
  const load = async () => {
    try {
      checkDirectory(await realpath(directory));
      const state = JSON.parse(await readFile(statePath, 'utf8'));
      if (!state || !Array.isArray(state.installations) || !Array.isArray(state.runs)) throw new Error('Invalid inventory file. Restore it before continuing.');
      return { ...state, categories: state.categories ?? [] };
    } catch (error) {
      if (error.code === 'ENOENT') return { installations: [], runs: [], categories: [] };
      throw error;
    }
  };
  const loadInstallations = async () => {
    const state = await load();
    // Old lifecycle scripts are never offered: installs without a Receipt are display-only.
    const installations = (await discoverInstallations(directory, state.installations)).map(({ installCommand, updateCommand, uninstallCommand, verificationCommand, ...item }) => item);
    return { ...state, installations };
  };
  const githubTokenPath = path.join(directory, 'github-token.json');
  const validGithubToken = value => typeof value === 'string' && /^[a-zA-Z0-9_]{1,255}$/.test(value);
  const getGithubToken = async () => {
    try {
      checkDirectory(await realpath(directory));
      const file = await open(githubTokenPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await file.stat();
        if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600 || info.nlink !== 1 || info.size > 512) throw new Error();
        const token = JSON.parse(await file.readFile('utf8'));
        if (!validGithubToken(token)) throw new Error();
        return token;
      } finally { await file.close(); }
    } catch (error) {
      if (error.code === 'ENOENT') return '';
      throw new Error('Could not read the saved GitHub token. Replace or remove it in Settings.');
    }
  };
  const installer = createInstaller({ ...installerOptions, directory, getGithubToken, loadInstallations: async () => (await loadInstallations()).installations });
  const save = async (state, file = statePath, signal) => {
    await prepare();
    signal?.throwIfAborted();
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(state, null, 2), { mode: 0o600, signal });
      signal?.throwIfAborted();
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
  };
  const prepared = prepare();
  const token = prepared.then(() => fileBearer(path.join(directory, 'mcp-token')));
  token.catch(error => console.error(`DotCode MCP disabled: ${error.message}`));
  const githubUrlSchema = { type: 'string', description: 'GitHub repository URL, e.g. https://github.com/owner/repo' };
  const whenIdle = call => (...args) => {
    if (busy || initializingCatalog) throw new InstallerError('BUSY', 'Another task is running. Wait for it to finish.');
    return call(...args);
  };
  // Holds the busy lock like POST /api/installer/detect so UI tasks and other MCP calls wait.
  const exclusive = call => whenIdle(async (...args) => {
    busy = true;
    try { return await call(...args); }
    finally { busy = false; }
  });
  const installerFailure = (res, error) => res.status(['CONFLICT', 'BUSY', 'FILES_CHANGED'].includes(error.code) ? 409 : error.code === 'NOT_FOUND' ? 404 : 400)
    .json({ error: error.message, code: error.code });
  // Callers hold the busy lock. Re-read at approval so a proposal cannot overwrite later Library edits.
  const saveNewCard = async (candidate, items) => {
    items ??= await loadCatalog() ?? [];
    const existing = items.find(item => catalogKey(item.githubUrl) === catalogKey(candidate.githubUrl));
    if (existing) return { item: existing, added: false };
    const updated = validateCatalog([...items, candidate]);
    await save(updated, catalogPath);
    return { item: updated.at(-1), added: true };
  };
  // Callers hold the busy lock; `cards` is the Library that `card` was read from.
  const refreshCard = async (cards, card, { signal, force } = {}) => {
    const refreshed = await installer.refreshDetection(card, { requireFresh: true, signal, force });
    signal?.throwIfAborted();
    if (refreshed !== card) await save(validateCatalog(cards.map(entry => entry === card ? refreshed : entry)), catalogPath, signal);
    return refreshed;
  };
  const cardContext = exclusive(async (id, signal) => {
    const cards = await loadCatalog(signal) ?? [];
    signal.throwIfAborted();
    const card = cards.find(card => card.id === id);
    if (!card) throw new InstallerError('NOT_FOUND', 'Choose a Card from the Library.');
    // Refresh mise-capable Cards and older AppImage evidence that lacks a release tag.
    const force = card.detection?.badges.some(badge => badge === 'CLI' || badge === 'npm CLI' || badge === 'AppImage' && !card.detection.releaseTag);
    return refreshCard(cards, card, { signal, force });
  });
  // The busy lock keeps Library writes out while a scoped tool uses the current Card.
  const currentScopedCard = (cards, captured) => {
    const current = cards.find(card => card.id === captured.id && catalogKey(card.githubUrl) === catalogKey(captured.githubUrl));
    if (!current || !isDeepStrictEqual(current.detection, captured.detection)) {
      throw new InstallerError('CONFLICT', 'Detector result changed. Start a new Install chat turn.');
    }
    return current;
  };
  const scopedDetection = async (scope, cards, card) => {
    if (scope.card?.id === card.id) return currentScopedCard(cards, scope.card);
    const captured = scope.detectedCards.get(card.id);
    if (captured) {
      currentScopedCard(cards, captured.card);
      return captured.prepared;
    }
    const prepared = await installer.refreshDetection(card, { requireFresh: true, signal: scope.signal,
      force: !card.detection?.badges.some(badge => ['CLI', 'npm CLI', 'Nix flake', 'AppImage'].includes(badge)) });
    scope.detectedCards.set(card.id, { card, prepared });
    return prepared;
  };
  // MCP clients open the link outside the DotCode page, so it needs the server origin.
  const mcpPlan = ({ id, link, ...plan }, req) => ({ planId: id, ...plan, link: (localOrigin(req) || '') + link });
  // Opt in by name on both sides of MCP so the Assistant bearer cannot reach other tools.
  let diagnostic;
  const readTools = ['search', 'repo_info', 'detect', 'list_components', 'list_models', 'list_unmanaged', 'service_status', 'existing_service_status'];
  const serviceActions = ['create-service', 'start', 'stop', 'enable', 'disable', 'autostart', 'uninstall', 'attach-model', 'repair-service'];
  const operations = [
    { name: 'search', description: 'Search GitHub repositories (or inspect one URL / owner/repo) with Detector badges, like DotCode Search.',
      inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
      call: ({ query }) => installer.search(query) },
    { name: 'repo_info', description: 'Read GitHub metadata and README for a repository, plus its Library Card if the user added one.',
      inputSchema: { type: 'object', properties: { githubUrl: githubUrlSchema }, required: ['githubUrl'] },
      call: async ({ githubUrl }) => {
        const info = await installer.info(githubUrl);
        const card = (await loadCatalog() ?? []).find(card => catalogKey(card.githubUrl) === catalogKey(githubUrl)) ?? null;
        return { ...info, card };
      } },
    { name: 'detect', description: 'Return skill directories, ranked candidate Recipes, host compatibility facts and reasons for excluded release assets. Does not install anything.',
      inputSchema: { type: 'object', properties: { githubUrl: githubUrlSchema, ref: { type: 'string' } }, required: ['githubUrl'] },
      call: exclusive(async ({ githubUrl, ref }, scope) => {
        if (scope && (ref === undefined || ref === 'HEAD')) {
          const key = `https://github.com/${githubRepo(githubUrl)}`;
          const cards = await loadCatalog(scope.signal) ?? [];
          const card = cards.find(item => catalogKey(item.githubUrl) === key);
          if (card) {
            const prepared = await scopedDetection(scope, cards, card);
            return installer.detect({ githubUrl, ref }, prepared.detection, scope.signal);
          }
        }
        return installer.detect({ githubUrl, ref }, undefined, scope?.signal);
      }) },
    { name: 'list_components', description: 'List installed Components from their Receipts with current Activation status.',
      inputSchema: { type: 'object', properties: {} },
      call: whenIdle(() => installer.snapshot()) },
    { name: 'list_models', description: 'List local GGUF Models with size, quantization and paired mmproj files.',
      inputSchema: { type: 'object', properties: {} },
      call: whenIdle(() => installer.listModels()) },
    { name: 'list_unmanaged', description: 'List Unmanaged CLIs, skills, subagents, plugins, user units and older apps with name and port conflict warnings. Display only.',
      inputSchema: { type: 'object', properties: {} },
      call: whenIdle(() => installer.unmanaged()) },
    { name: 'service_status', description: 'Read observed user service state, management conflicts, known repair eligibility, declared TCP port, listener, login autostart and missing secret key names. Omit componentId to list services. Does not read logs or return secret values.',
      inputSchema: { type: 'object', properties: { componentId: { type: 'string' } } },
      call: whenIdle(({ componentId }) => installer.serviceStatus(componentId)) },
    { name: 'existing_service_status', description: 'Check the actual systemd state and adoption eligibility of a named user .service unit. Does not expose arguments, environment or logs.',
      inputSchema: { type: 'object', additionalProperties: false, properties: { unit: { type: 'string' } }, required: ['unit'] },
      call: whenIdle(({ unit }) => installer.existingServiceStatus(unit)) },
    { name: 'plan', readOnlyHint: false, description: 'Propose adding a repository, installing Components, repairing a launcher, or managing a service. Use repair-service with the service Receipt ID when service_status reports a known repair. Adoption registers an existing active user unit without restarting or editing it. The user approves the Plan; this tool never executes it.',
      inputSchema: { type: 'object', additionalProperties: false, properties: {
        action: { type: 'string', enum: ['add-to-library', 'install', 'repair', 'adopt-service', 'unregister-service', ...serviceActions] }, githubUrl: githubUrlSchema,
        unit: { type: 'string', description: 'Exact existing user service name for adopt-service. Also provide the existing Library Card GitHub URL.' },
        componentId: { type: 'string', description: 'Desktop app Receipt ID for repair, CLI Receipt ID for create-service, or service Receipt ID for other service operations.' },
        args: { type: 'array', items: { type: 'string' }, description: 'Literal arguments, one per array item, for create-service. No shell; omit the CLI binary itself.' },
        port: { type: 'integer', minimum: 1, maximum: 65535, description: 'Optional TCP port for create-service. The CLI arguments must still configure the listener.' },
        secretKeys: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', pattern: '^[A-Za-z_][A-Za-z0-9_]{0,127}$' },
          description: 'Optional required environment variable names for create-service. Never pass values.' },
        autostart: { type: 'boolean', description: 'Required for the autostart action; enable or disable login autostart.' },
        modelPath: { type: 'string', description: 'Model path returned by list_models for attach-model. The service must accept llama.cpp-style --model and --mmproj flags.' },
        subpath: { type: 'string', description: 'Legacy single-skill selection. Omit if using subpaths or recipe.' },
        subpaths: { type: 'array', minItems: 1, maxItems: 20, uniqueItems: true, items: { type: 'string' },
          description: 'Selected skill directories from Detector skillPaths. Use an empty string entry for a root skill.' },
        recipe: { type: 'object', description: 'Optional CLI, AppImage, MCP, subagent or plugin Recipe exactly as returned in detect candidates[].recipe. May be used with subpaths for standalone skills. Do not supply a separate agent for a subagent or plugin Recipe.' },
        agent: { type: 'string', enum: ['codex', 'claude'], description: 'Required for an MCP Recipe. The coding agent whose user config will be changed.' },
        sideBySide: { type: 'boolean', description: 'For a CLI install: use a private DotCode launcher and keep the existing installation, PATH and services unchanged.' },
      }, required: ['action'] },
      call: exclusive(async (args, scope, req) => {
        const { action, githubUrl, recipe } = args;
        if (action === 'adopt-service') {
          if (Object.keys(args).some(key => !['action', 'unit', 'githubUrl'].includes(key))) throw new InstallerError('INVALID_INPUT', 'Supply the exact user unit name and the Library repository URL.');
          const key = `https://github.com/${githubRepo(githubUrl)}`;
          const card = (await loadCatalog(scope?.signal) ?? []).find(card => catalogKey(card.githubUrl) === key);
          if (!card) throw new InstallerError('INVALID_INPUT', 'Add the repository to the Library first.');
          const proposal = await installer.plan({ ...args, githubUrl: card.githubUrl }, undefined, 'mcp', false, scope?.signal);
          scope?.planIds.add(proposal.id);
          return mcpPlan(proposal, req);
        }
        if (action === 'repair' || action === 'unregister-service' || serviceActions.includes(action)) {
          const fields = ['action', 'componentId', ...(action === 'create-service' ? ['args', 'port', 'secretKeys'] : action === 'autostart' ? ['autostart'] : action === 'attach-model' ? ['modelPath'] : [])];
          if (Object.keys(args).some(key => !fields.includes(key))) throw new InstallerError('INVALID_INPUT', 'Only supply fields for the selected operation.');
          const proposal = await installer.plan(args, undefined, 'mcp', false, scope?.signal);
          scope?.planIds.add(proposal.id);
          return mcpPlan(proposal, req);
        }
        if (action === 'add-to-library') {
          if (Object.keys(args).some(key => !['action', 'githubUrl'].includes(key))) throw new InstallerError('INVALID_INPUT', 'Only supply the GitHub repository URL.');
          const key = `https://github.com/${githubRepo(githubUrl)}`;
          const cards = await loadCatalog(scope?.signal) ?? [];
          if (cards.some(card => catalogKey(card.githubUrl) === key)) return { status: 'already-in-library', githubUrl: key };
          const candidate = await installer.inspect(key, scope?.signal);
          scope?.signal.throwIfAborted();
          const existing = cards.find(card => catalogKey(card.githubUrl) === catalogKey(candidate.githubUrl));
          if (existing) return { status: 'already-in-library', githubUrl: existing.githubUrl };
          const proposal = installer.planLibraryAdd(validateCatalog([...cards, candidate]).at(-1), saveNewCard);
          scope?.planIds.add(proposal.id);
          return mcpPlan(proposal, req);
        }
        if (action !== 'install' || Object.keys(args).some(key => !['action', 'githubUrl', 'subpath', 'subpaths', 'recipe', 'agent', 'sideBySide'].includes(key))) {
          throw new InstallerError('INVALID_INPUT', 'Select detected Components for an install Plan.');
        }
        const key = `https://github.com/${githubRepo(githubUrl)}`;
        const cards = await loadCatalog(scope?.signal) ?? [];
        const card = cards.find(card => catalogKey(card.githubUrl) === key);
        if (!card) throw new InstallerError('INVALID_INPUT', 'Add and approve this repository in the Library before proposing an install.');
        // Ordinary chat may propose the same install without writing Detector evidence to the Library.
        const detected = scope ? await scopedDetection(scope, cards, card) : await refreshCard(cards, card, { force: recipe?.backend === 'mise' });
        const proposal = await installer.plan({ ...args, githubUrl: card.githubUrl }, detected.detection, 'mcp', true, scope?.signal);
        scope?.planIds.add(proposal.id);
        return mcpPlan(proposal, req);
      }) },
    { name: 'plan_status', description: 'Look up a proposed Plan by its ID. Does not approve or execute it.',
      inputSchema: { type: 'object', properties: { planId: { type: 'string' } }, required: ['planId'] },
      call: ({ planId }, scope, req) => {
        if (scope && !scope.planIds.has(planId)) throw new InstallerError('NOT_FOUND', 'Plan not found in this chat turn.');
        return mcpPlan(installer.planStatus(planId), req);
      } },
  ];
  attachMcp(app, { isLocal: isLocalRequest, token, assistant: () => diagnostic?.scope, tools: operations });
  app.use('/api', (req, res, next) => {
    if (!isLocalRequest(req)) return res.status(403).json({ error: 'Local, same-origin requests only.' });
    if (req.method !== 'GET' && !req.is('application/json')) return res.status(415).json({ error: 'JSON required.' });
    next();
  });
  // The UI trusts local clients, not requests carrying an MCP credential. Keep Plan decisions explicit.
  const localUi = (req, res, next) => {
    res.setHeader('cache-control', 'no-store');
    if (req.headers.authorization !== undefined || (req.headers['sec-fetch-site'] !== undefined && req.headers['sec-fetch-site'] !== 'same-origin')) {
      return res.status(403).json({ error: 'Use the local DotCode UI for this action.' });
    }
    next();
  };
  // ponytail: one active turn at a time; conversations live in the browser.
  const sessionApi = '/api/ai/session';
  const modelId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(value);
  const effortId = value => typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value);
  const sessionFolder = async cwd => {
    if (cwd !== undefined && (typeof cwd !== 'string' || cwd.length > 4096)) throw new Error();
    const requested = !cwd || cwd === '~' ? homedir() : cwd.startsWith('~/') ? path.join(homedir(), cwd.slice(2)) : cwd;
    if (!path.isAbsolute(requested)) throw new Error();
    const folder = await realpath(requested);
    if (!(await stat(folder)).isDirectory()) throw new Error();
    return folder;
  };
  // ponytail: one-minute cache per folder; folders can carry their own Codex configuration.
  let modelCatalog;
  const codexModels = cwd => {
    if (modelCatalog?.cwd === cwd && Date.now() - modelCatalog.at < 60_000) return modelCatalog.list;
    const list = listAppServerModels({ launch: launchAppServer, cwd, signal: AbortSignal.timeout(15000) })
      .then(({ models, model, effort }) => {
        const configured = modelId(model) ? model : null;
        const rows = [];
        for (const entry of models) {
          const id = entry?.model ?? entry?.id;
          if (!modelId(id) || entry.hidden === true) continue;
          const isDefault = configured ? id === configured : entry.isDefault === true;
          const efforts = [...new Set((Array.isArray(entry.supportedReasoningEfforts) ? entry.supportedReasoningEfforts : [])
            .map(option => option?.reasoningEffort).filter(effortId))].slice(0, 12);
          const defaultEffort = isDefault && effortId(effort) ? effort : entry.defaultReasoningEffort;
          rows.push({ model: id, name: typeof entry.displayName === 'string' && entry.displayName.trim() ? entry.displayName.trim().slice(0, 100) : id,
            isDefault, defaultEffort: effortId(defaultEffort) ? defaultEffort : null, efforts });
        }
        if (configured && !rows.some(row => row.isDefault) && !models.some(row => (row?.model ?? row?.id) === configured)) {
          rows.unshift({ model: configured, name: configured, isDefault: true, defaultEffort: effortId(effort) ? effort : null, efforts: [] });
        }
        return rows;
      });
    modelCatalog = { cwd, at: Date.now(), list };
    list.catch(() => { if (modelCatalog?.list === list) modelCatalog = undefined; });
    return list;
  };
  app.get('/api/ai/models', localUi, async (req, res) => {
    if (!launchAppServer) return res.status(503).json({ error: sessionUnavailable });
    let folder;
    try { folder = await sessionFolder(req.query.cwd); }
    catch { return res.status(400).json({ error: 'Choose an existing folder for this session.' }); }
    try { res.json({ models: await codexModels(folder) }); }
    catch { res.status(502).json({ error: 'Codex could not list models. Check your Codex configuration.' }); }
  });
  const publicSession = ({ id, state, goal, cwd, activity, plan, approval, settings, reply, error, choices, plans, turnId, followUps }) =>
    ({ id, state, goal, cwd, activity: activity.filter(Boolean), plan, approval, settings, reply, error, choices, plans, turnId, followUps });
  app.get(sessionApi, localUi, (_req, res) => res.json({ available: Boolean(launchAppServer || claudeRuntime?.profile),
    claude: claudeRuntime?.profile, claudeReason: claudeRuntime?.reason,
    ...(launchAppServer?.profile && { profile: launchAppServer.profile }),
    ...(!launchAppServer && { reason: sessionUnavailable }),
    session: diagnostic ? publicSession(diagnostic) : null }));
  app.post(sessionApi, localUi, express.json({ limit: Math.ceil(maxTurnImageBytes / 3) * 4 + 128 * 1024 }), async (req, res) => {
    const agent = req.body?.agent;
    if (agent !== undefined && agent !== 'Claude Code') return res.status(400).json({ error: 'Unknown Session agent.' });
    const claude = agent && claudeRuntime?.profile ? claudeRuntime : undefined;
    if (agent && !claude) return res.status(503).json({ error: 'No verified Claude Code profile is configured.' });
    if (!agent && !launchAppServer) return res.status(503).json({ error: sessionUnavailable });
    if (!localOrigin(req)) return res.status(403).json({ error: 'The Assistant requires a loopback connection.' });
    const { message, mode, model, effort, turnId, cwd, githubUrls = [], history = [], workspace = [], installCardId, images = [] } = req.body ?? {};
    // Plain diagnostic requests still have no workspace access. Only the dock opts into tools.
    const allowed = [...(mode === undefined ? ['message'] : ['message', 'mode', 'model', 'effort', 'turnId', 'cwd', 'githubUrls', 'history', 'workspace', 'installCardId', 'images']),
      ...(agent ? ['agent', 'profileId'] : [])];
    if (![undefined, 'read', 'ask'].includes(mode) || Object.keys(req.body ?? {}).some(key => !allowed.includes(key)) ||
        (model !== undefined && !modelId(model)) || (effort !== undefined && !effortId(effort)) || (turnId !== undefined && (typeof turnId !== 'string' || !/^[\w-]{1,100}$/.test(turnId)))) {
      return res.status(400).json({ error: 'Invalid Session settings.' });
    }
    if (claude) {
      if (req.body.profileId !== claude.profile.id || !await claude.current()) {
        return res.status(409).json({ error: 'Claude Code connection changed. Restart DotCode and review the profile before sending.' });
      }
      if (!claude.profile.models.includes(model)) return res.status(400).json({ error: 'Choose a configured Claude Code model.' });
      if (effort && !claude.profile.efforts[model].includes(effort)) return res.status(400).json({ error: 'Claude Code does not offer this effort for this model.' });
      if (!mode) return res.status(400).json({ error: 'Choose Read only or Ask before changes for Claude Code.' });
    }
    if (!validChatImages(images)) {
      return res.status(400).json({ error: 'Attach up to 4 PNG, JPEG or WebP images (5 MiB each, 10 MiB total).' });
    }
    if (typeof message !== 'string' || (!message.trim() && !images.length) || message.length > 4000 || !Array.isArray(history) || history.length > 8 ||
        history.some(entry => !['user', 'assistant'].includes(entry?.role) || typeof entry.text !== 'string' || entry.text.length > 4000)) {
      return res.status(400).json({ error: 'Enter a message of up to 4,000 characters.' });
    }
    if (installCardId !== undefined && (typeof installCardId !== 'string' || !installCardId)) {
      return res.status(400).json({ error: 'Choose a Card from the Library.' });
    }
    if (!Array.isArray(workspace) || workspace.length > 8 || (installCardId !== undefined && workspace.length > 0) ||
        workspace.some(item => !['service', 'model', 'unmanaged'].includes(item?.kind) || typeof item.id !== 'string' || !item.id.trim() || item.id.length > 8192)) {
      return res.status(400).json({ error: 'Choose up to eight workspace references outside Card Install.' });
    }
    if (!Array.isArray(githubUrls) || githubUrls.length > 8 || (installCardId !== undefined && (githubUrls.length || mode !== 'ask'))) return res.status(400).json({ error: 'Choose up to eight repositories, or use Ask before changes for Install.' });
    let repos;
    try { repos = [...new Set(githubUrls.map(url => `https://github.com/${githubRepo(url)}`))]; }
    catch (error) { return res.status(400).json({ error: error.message }); }
    const goal = message.trim() || 'Please describe the attached images.';
    // The dock always runs Codex in a real folder; default to home until the user picks one.
    let folder;
    if (mode) {
      try { folder = await sessionFolder(cwd); }
      catch { return res.status(400).json({ error: 'Choose an existing folder for this session.' }); }
    }
    // Unlisted models stay allowed: providers and routers may accept aliases Codex does not advertise.
    if (effort && !claude) {
      const models = await codexModels(folder).catch(() => null);
      const listed = models?.find(entry => model ? entry.model === model : entry.isDefault);
      const efforts = listed ? listed.efforts : models?.flatMap(entry => entry.efforts);
      if (efforts?.length && !efforts.includes(effort)) return res.status(400).json({ error: `Codex does not offer ${effort} effort for this model.` });
    }
    if (diagnostic?.work) return res.status(409).json({ error: 'A goal is still winding down or in progress.' });
    const controller = new AbortController();
    // ponytail: 30-minute ceiling per turn, including time spent waiting for approval.
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(mode ? 30 * 60_000 : 120000)]);
    const names = mode === 'ask' ? [...readTools, 'plan', 'plan_status'] : mode === 'read' ? readTools : [];
    const scope = { token: newBearer(), tools: names, detectedCards: new Map(), planIds: new Set(), signal };
    const claudeEffort = claude && (effort ?? (claude.profile.efforts[model].includes(claude.profile.effort) ? claude.profile.effort : undefined));
    const run = diagnostic = { id: randomUUID(), turnId, controller, scope, state: 'Investigating', goal, cwd: folder, activity: [], plan: [], settings: claude ? { ...claude.profile, model, effort: claudeEffort } : { agent: 'Codex', model: null, effort: null },
      ...(claude && { followUps: [], accepting: true }) };
    // After each Claude reply: record it, then hand over the next queued message or close the queue.
    const next = reply => {
      const answered = run.followUps.findLast(entry => entry.state === 'sent');
      // Visible while the queue continues; the final reply below is the same text.
      if (answered) answered.reply = reply.slice(0, 16000);
      else run.reply = reply.slice(0, 16000);
      const following = signal.aborted ? undefined : run.followUps.find(entry => entry.state === 'queued');
      if (!following) { run.accepting = false; return; }
      following.state = 'sent';
      return following.text;
    };
    const revoke = () => { run.scope = undefined; };
    const listener = addAbortListener(signal, revoke);
    run.work = (async () => {
      try {
        const card = installCardId ? await cardContext(installCardId, signal) : undefined;
        scope.card = card;
        const resolvedWorkspace = [];
        if (workspace.length) {
          const [services, models, unmanaged] = await whenIdle(() => Promise.all([
            workspace.some(item => item.kind === 'service') ? installer.serviceStatus().then(result => result.services) : [],
            workspace.some(item => item.kind === 'model') ? installer.listModels().then(result => result.models) : [],
            workspace.some(item => item.kind === 'unmanaged') ? installer.unmanaged().then(result => result.items) : [],
          ]))();
          const seen = new Set();
          for (const { kind, id } of workspace) {
            const key = `${kind}:${id}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const match = kind === 'service' ? services.find(item => item.componentId === id)
              : kind === 'model' ? models.find(item => item.path === id)
              : unmanaged.find(item => JSON.stringify([item.kind, item.agent ?? '', item.name, item.path]) === id);
            if (!match) throw new InstallerError('NOT_FOUND', 'An attached workspace item is no longer available. Remove it and attach it again.');
            resolvedWorkspace.push({ kind, item: kind === 'service' ? { componentId: match.componentId, unit: match.unit, state: match.state,
              port: match.port, listening: match.listening, autostart: match.autostart } : match });
          }
        }
        signal.throwIfAborted();
        const context = mode && { message: goal, githubUrls: card ? [card.githubUrl] : repos,
          card: card && { id: card.id, repo: card.repo, githubUrl: card.githubUrl, detection: card.detection },
          workspace: resolvedWorkspace.length ? resolvedWorkspace : undefined, history: history.map(({ role, text }) => ({ role, text })) };
        // Reuse MCP operations in process. Never hand the native CLI a DotCode credential.
        const operationsForTurn = operations.filter(op => names.includes(op.name)).map(({ name, description, inputSchema, call }) => ({
          name, description, inputSchema, call: args => call(args, scope, req),
        }));
        // Each approval request pauses the turn until the UI answers through /approval; parallel requests wait their turn.
        let approvals = Promise.resolve();
        const onApproval = request => {
          const asked = approvals.then(() => ask(request));
          approvals = asked.catch(() => {});
          return asked;
        };
        const ask = request => new Promise(resolve => {
          if (signal.aborted) return resolve('decline');
          const approvalId = randomUUID();
          run.approval = { id: approvalId, ...request };
          run.state = 'Approval needed';
          const settle = decision => {
            if (run.approval?.id !== approvalId) return;
            run.approval = undefined;
            if (run.state === 'Approval needed') run.state = 'Investigating';
            abort[Symbol.dispose]();
            resolve(decision);
          };
          const abort = addAbortListener(signal, () => settle('decline'));
          run.decide = settle;
        });
        // DotCode tool steps use IDs 0–99, Claude native steps 100–199.
        const onActivity = step => { if (!signal.aborted && step.id < 200) run.activity[step.id] = step; };
        const { reply, choices } = claude
          ? await claude.run({ input: JSON.stringify(context), images, model, effort: claudeEffort, mode, folder, onApproval, signal, onActivity,
            operations: operationsForTurn, next })
          : await answerChat({ message: goal, images, context, model, effort, token: scope.token, tools: names,
            cwd: folder, approvalPolicy: mode === 'ask' ? 'on-request' : 'never', onApproval,
            onPlan: plan => { if (!signal.aborted) run.plan = plan; },
            operations: operationsForTurn, signal, launchAppServer,
            onSettings: settings => { if (!signal.aborted) run.settings = settings; },
            onActivity });
        signal.throwIfAborted();
        run.reply = reply.slice(0, 16000);
        run.choices = choices;
        // A model reply is not independent evidence that the goal was verified.
        run.state = 'Unresolved';
      } catch (error) {
        if (controller.signal.aborted) return;
        run.state = 'Unresolved';
        run.error = signal.aborted ? 'The turn timed out.' : error instanceof InstallerError ? error.message : `${agent ?? 'Codex'} could not complete this turn. Check the model and provider settings.`;
      } finally {
        run.accepting = false;
        if (scope.planIds.size) run.plans = installer.listPlans().filter(plan => scope.planIds.has(plan.id));
        revoke();
        listener[Symbol.dispose]();
        run.work = undefined;
      }
    })();
    return res.status(202).json(publicSession(run));
  });
  app.post(`${sessionApi}/:id/approval`, localUi, express.json({ limit: '2kb' }), (req, res) => {
    const { approvalId, decision } = req.body ?? {};
    if (!diagnostic?.approval || diagnostic.id !== req.params.id || diagnostic.approval.id !== approvalId) return res.status(404).json({ error: 'This approval is no longer pending.' });
    if (!['accept', 'acceptForSession', 'decline'].includes(decision) || (diagnostic.approval.once && decision === 'acceptForSession')) return res.status(400).json({ error: 'Choose accept or decline.' });
    diagnostic.decide(decision);
    return res.json(publicSession(diagnostic));
  });
  // ponytail: Claude only, up to 8 queued messages per goal. Codex mid-run input belongs to #114.
  app.post(`${sessionApi}/:id/messages`, localUi, express.json({ limit: '32kb' }), (req, res) => {
    const text = req.body?.text;
    if (!diagnostic || diagnostic.id !== req.params.id) return res.status(404).json({ error: 'No such Session.' });
    if (!localOrigin(req)) return res.status(403).json({ error: 'The Assistant requires a loopback connection.' });
    if (typeof text !== 'string' || !text.trim() || text.length > 4000 || Object.keys(req.body).length !== 1) {
      return res.status(400).json({ error: 'Enter a message of up to 4,000 characters.' });
    }
    if (!diagnostic.accepting) return res.status(409).json({ error: 'This goal no longer takes messages. Send it as a new message.' });
    if (diagnostic.followUps.length >= 8) return res.status(409).json({ error: 'Up to 8 messages can wait in one goal. Send this after the reply.' });
    diagnostic.followUps.push({ text: text.trim(), state: 'queued' });
    return res.json(publicSession(diagnostic));
  });
  app.post(`${sessionApi}/:id/stop`, localUi, (req, res) => {
    if (!diagnostic || diagnostic.id !== req.params.id) return res.status(404).json({ error: 'No such Session.' });
    if (['Investigating', 'Approval needed'].includes(diagnostic.state)) {
      diagnostic.state = 'Stopped';
      diagnostic.scope = undefined;
      diagnostic.accepting = false;
      diagnostic.controller.abort();
    }
    return res.json(publicSession(diagnostic));
  });
  app.use(sessionApi, (error, _req, res, _next) => res.status(error.type === 'entity.too.large' ? 413 : 400)
    .json({ error: 'Invalid Session request.' }));
  const githubSettings = '/api/settings/github-token';
  app.use(githubSettings, localUi, express.json({ limit: '2kb' }));
  app.get(githubSettings, async (_req, res) => {
    try { res.json({ configured: Boolean(await getGithubToken()) }); }
    catch { res.json({ configured: true, unreadable: true }); }
  });
  app.put(githubSettings, async (req, res) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : null;
    if (!validGithubToken(token)) return res.status(400).json({ error: 'Enter a GitHub personal access token without spaces.' });
    try { await save(token, githubTokenPath); res.json({ configured: true }); }
    catch { res.status(500).json({ error: 'Could not save the GitHub token. Check DOTCODE_HOME permissions.' }); }
  });
  app.delete(githubSettings, async (_req, res) => {
    try { await prepare(); await rm(githubTokenPath, { force: true }); res.json({ configured: false }); }
    catch { res.status(500).json({ error: 'Could not remove the GitHub token. Check DOTCODE_HOME permissions.' }); }
  });
  app.use(githubSettings, (error, _req, res, _next) => res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'Invalid GitHub token request.' }));
  app.use('/api', express.json({ limit: '512kb' }));
  // ponytail: keep only the latest search batch; superseded refreshes require a new Search.
  let searchCards = [];
  let searchGeneration = 0;
  app.get('/api/installer/search', async (req, res) => {
    const generation = ++searchGeneration;
    res.setHeader('cache-control', 'no-store');
    try {
      const result = await installer.search(req.query.q);
      if (res.destroyed) return;
      if (generation === searchGeneration) searchCards = result.results;
      res.json(result);
    }
    catch (error) { if (!res.destroyed) installerFailure(res, error); }
  });
  // Poll while the execute request holds the installer lock. Never expose MCP Plans here.
  app.get('/api/installer/plans/:id', localUi, (req, res) => {
    try {
      const { source, action, status, progress } = installer.planStatus(req.params.id);
      if (source !== 'ui' || action !== 'update') throw new InstallerError('NOT_FOUND', 'Update Plan not found.');
      res.json({ status, progress });
    } catch (error) { installerFailure(res, error); }
  });
  app.use('/api/installer', (_req, res, next) => {
    if (busy || initializingCatalog) return res.status(409).json({ error: 'Another task is running. Wait for it to finish.', code: 'BUSY' });
    res.setHeader('cache-control', 'no-store');
    next();
  });
  app.get('/api/installer', async (_req, res) => {
    try { res.json(await installer.snapshot()); }
    catch (error) { installerFailure(res, error); }
  });
  app.get('/api/installer/models', async (_req, res) => {
    try { res.json(await installer.listModels()); }
    catch (error) { installerFailure(res, error); }
  });
  app.get('/api/installer/services', async (_req, res) => {
    try { res.json(await installer.serviceStatus()); }
    catch (error) { installerFailure(res, error); }
  });
  app.get('/api/installer/services/:id', localUi, async (req, res) => {
    try { res.json(await installer.serviceStatus(req.params.id, { logs: req.query.logs === '1', before: req.query.before })); }
    catch (error) { installerFailure(res, error); }
  });
  app.get('/api/installer/unmanaged', async (_req, res) => {
    try { res.json(await installer.unmanaged()); }
    catch (error) { installerFailure(res, error); }
  });
  app.post('/api/installer/detect', async (req, res) => {
    busy = true;
    try { res.json(await installer.detect(req.body)); }
    catch (error) { installerFailure(res, error); }
    finally { busy = false; }
  });
  app.post('/api/installer/plan', async (req, res) => {
    busy = true;
    try {
      let body = req.body;
      let detection;
      if (['adopt-service', 'repair-service'].includes(req.body?.action)) throw new InstallerError('INVALID_INPUT', 'Propose this service change in Assistant and approve the Plan in DotCode.');
      if (req.body?.action === 'install') {
        const cards = await loadCatalog() ?? [];
        const card = cards.find(card => typeof req.body.githubUrl === 'string' && catalogKey(card.githubUrl) === catalogKey(req.body.githubUrl));
        if (!card) throw new Error('Choose a Card from the Library.');
        if ((body.ref ?? 'HEAD') === 'HEAD') {
          const refreshed = await installer.refreshDetection(card);
          if (refreshed !== card) await save(validateCatalog(cards.map(entry => entry === card ? refreshed : entry)), catalogPath);
          detection = refreshed.detection;
          if ((!body.recipe || body.recipe.backend === 'files' && body.recipe.kind !== 'subagent') && body.subpath === undefined && detection?.source === detectorSource && detection.skillPaths.length === 1) {
            body = { ...body, subpath: detection.skillPaths[0] };
          }
        }
      }
      res.json(await installer.plan(body, detection));
    } catch (error) { installerFailure(res, error); }
    finally { busy = false; }
  });
  app.get('/api/installer/plans', (_req, res) => res.json({ plans: installer.listPlans() }));
  const planDecision = decide => async (req, res) => {
    if (typeof req.body?.planId !== 'string') return res.status(400).json({ error: 'A plan ID is required.' });
    try { res.json(await decide(req.body.planId, req.body.approvedRemovals)); }
    catch (error) { installerFailure(res, error); }
  };
  app.post('/api/installer/execute', planDecision(exclusive((id, approvedRemovals) => installer.execute(id, 'ui', approvedRemovals))));
  app.post('/api/installer/approve', localUi, planDecision(exclusive(id => installer.execute(id, 'mcp'))));
  app.post('/api/installer/reject', localUi, planDecision(whenIdle(installer.reject)));

  app.get('/api/inventory', async (_req, res) => {
    try {
      const state = await loadInstallations();
      res.json({ ...state, installations: await installer.inventory(state.installations) });
    } catch (error) { res.status(500).json({ error: error.message }); }
  });

  app.get('/api/updates', async (req, res) => {
    const githubUrl = req.query.githubUrl;
    if (typeof githubUrl !== 'string' || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/?$/.test(githubUrl)) {
      return res.status(400).json({ error: 'A valid GitHub repository URL is required.' });
    }
    try {
      const state = await load();
      let catalog = [];
      try { catalog = validateCatalog(JSON.parse(await readFile(catalogPath, 'utf8'))); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const key = catalogKey(githubUrl);
      if (![...catalog, ...state.installations].some(item => typeof item?.githubUrl === 'string' && catalogKey(item.githubUrl) === key)) {
        return res.status(404).json({ error: 'Repository is not in the catalog or inventory.' });
      }
      const repo = new URL(key).pathname.slice(1);
      const credential = await getGithubToken();
      const response = await fetchRelease(`https://api.github.com/repos/${repo}/releases/latest`, {
        headers: { accept: 'application/vnd.github+json', 'user-agent': 'DotCode', ...(credential && { authorization: `Bearer ${credential}` }) },
        redirect: 'error', signal: AbortSignal.timeout(10000),
      }).catch(() => { throw new Error('Could not read GitHub. Check your connection and retry.'); });
      if (response.status === 401) throw new Error('GitHub token was rejected. Replace or remove it in Settings.');
      if (response.status === 404) return res.json({ githubUrl, checkedAt: new Date().toISOString(), error: 'No public stable release found.' });
      if (!response.ok) throw new Error(response.status === 403 || response.status === 429
        ? 'GitHub rate limit or access restriction. Try again later.' : `GitHub release check failed (HTTP ${response.status}).`);
      const release = await response.json();
      if (typeof release.tag_name !== 'string' || !release.tag_name.trim() || release.tag_name.length > 200 || release.draft || release.prerelease) {
        throw new Error('GitHub returned an invalid stable release.');
      }
      res.setHeader('cache-control', 'no-store');
      res.json({ githubUrl, latestVersion: release.tag_name, releaseNotes: typeof release.body === 'string' ? release.body.slice(0, 16000) : '', checkedAt: new Date().toISOString() });
    } catch (error) { res.status(502).json({ error: error.message }); }
  });

  app.get('/api/catalog', async (_req, res) => {
    try { await prepare(); res.json({ items: validateCatalog(JSON.parse(await readFile(catalogPath, 'utf8'))) }); }
    catch (error) { error.code === 'ENOENT' ? res.json({ items: null }) : res.status(500).json({ error: `Invalid catalog file: ${error.message}` }); }
  });

  app.post('/api/catalog/cards', async (req, res) => {
    if (busy || initializingCatalog) return res.status(409).json({ error: 'Another task is running. Wait for it to finish.', code: 'BUSY' });
    res.setHeader('cache-control', 'no-store');
    busy = true;
    try {
      const repo = githubRepo(req.body?.githubUrl);
      const refresh = req.body.refreshDetection;
      if (refresh !== undefined && (!refresh || typeof refresh !== 'object' || Array.isArray(refresh) || refresh.error)) {
        throw new Error('Invalid detection refresh request.');
      }
      const items = await loadCatalog() ?? [];
      const existing = items.find(item => githubRepo(item.githubUrl) === repo);
      const found = searchCards.find(card => card.repo === repo);
      if (refresh) {
        if (!existing) return res.status(404).json({ error: 'Choose a Card from the Library.', code: 'NOT_FOUND' });
        if (isDeepStrictEqual(existing.detection, refresh)) return res.json({ item: existing });
        const detection = found?.detection;
        if (!isDeepStrictEqual(detection, refresh) || (existing.detection?.source === detectorSource &&
          Date.parse(existing.detection.checkedAt) > Date.parse(detection.checkedAt))) {
          return res.status(409).json({ error: 'This detection result is out of date. Search again before refreshing the Card.', code: 'CONFLICT' });
        }
        const updated = validateCatalog(items.map(item => item === existing ? { ...item, detection } : item));
        await save(updated, catalogPath);
        return res.json({ item: updated.find(item => item.id === existing.id) });
      }
      if (existing) return res.json({ item: existing });
      const candidate = found ?? await installer.inspect(`https://github.com/${repo}`);
      const { item, added } = await saveNewCard(candidate, items);
      res.status(added ? 201 : 200).json({ item });
    } catch (error) { installerFailure(res, error); }
    finally { busy = false; }
  });

  app.delete('/api/catalog/cards', async (req, res) => {
    const { id } = req.body ?? {};
    if (typeof id !== 'string' || !id.trim() || id.length > 16000) return res.status(400).json({ error: 'Choose a Card from the Library.' });
    try {
      await exclusive(async () => {
        const items = await loadCatalog() ?? [];
        const remaining = items.filter(item => item.id !== id);
        if (remaining.length !== items.length) await save(remaining, catalogPath);
      })();
      res.status(204).end();
    } catch (error) { installerFailure(res, error); }
  });

  app.put('/api/catalog', async (req, res) => {
    let items;
    // Browser imports carry Card metadata, never Detector evidence.
    try { items = validateCatalog(req.body?.items, { imported: true }); }
    catch (error) { return res.status(400).json({ error: error.message }); }
    if (busy || initializingCatalog) return res.status(409).json({ error: 'Another task is running. Retry after it finishes.' });
    initializingCatalog = true;
    try {
      if (await loadCatalog() !== null) return res.status(409).json({ error: 'Catalog already initialized. Use chat to change cards.' });
      await save(items, catalogPath); res.json({ ok: true, items });
    }
    catch (error) { res.status(500).json({ error: error.message }); }
    finally { initializingCatalog = false; }
  });
  const cleanup = exclusive(installer.retryCleanup);
  const cleanupTimer = setInterval(() => {
    if (!busy && !initializingCatalog) void cleanup().catch(error => console.error(`Store cleanup failed: ${error.message}`));
  }, 60_000).unref();
  return async () => {
    clearInterval(cleanupTimer);
    diagnostic?.controller.abort();
    await diagnostic?.work;
  };
}
