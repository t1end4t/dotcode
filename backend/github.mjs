import { posix } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { assetDigest, miseRecipe, validBinary } from './mise.mjs';
import { archiveName, assessReleaseAsset, readReleaseMachine, releaseAssetName, validVariant } from './release.mjs';
import { maxSubagentBytes, maxSubagentCandidates, subagentFormat, subagentName } from './subagent.mjs';
import { localPluginPath, maxPluginCandidates, pinnedPlugin, validPluginCandidate, validPluginName, validPluginPath } from './plugin.mjs';

// ponytail: recognize literal fields in conventional root manifests; use a TOML parser for workspace/dynamic fields.
const section = (text, name) => text.split(/^\s*\[/m).find(part => part.startsWith(`${name}]`))?.split('\n').slice(1).join('\n') ?? '';
const field = (text, name) => new RegExp(`^${name}\\s*=\\s*['"]([^'"\\r\\n]+)['"]\\s*(?:#.*)?$`, 'm').exec(text)?.[1];
const commands = text => [...text.matchAll(/^[ \t]*['"]?([\w.+-]+)['"]?[ \t]*=[ \t]*['"][^'"\r\n]+['"]/gm)].map(match => match[1]);

const invalid = () => Object.assign(new Error('Use a GitHub repository URL such as https://github.com/owner/repo.'), { code: 'INVALID_INPUT' });
const nonempty = value => typeof value === 'string' && Boolean(value.trim());
const hasExport = value => nonempty(value) || Boolean(value && typeof value === 'object' && Object.values(value).some(hasExport));
const repoTopics = metadata => Array.isArray(metadata?.topics) ? metadata.topics.filter(topic => typeof topic === 'string').slice(0, 50) : [];
const base64Text = content => Buffer.from(content, 'base64').toString('utf8');
const repoSummary = (repo, metadata) => ({ repo, githubUrl: `https://github.com/${repo}`, description: typeof metadata?.description === 'string' ? metadata.description : '', stars: metadata?.stargazers_count ?? 0 });
const releaseDate = release => release === undefined ? undefined : release?.published_at ?? null;
const releaseTagValid = tag => typeof tag === 'string' && tag.length > 0 && tag.length <= 200 && !['.', '..'].includes(tag) && !/[\s\x00-\x1f\x7f]/.test(tag);
const assetNameValid = name => typeof name === 'string' && /^[\w.+-]{1,200}\.appimage$/i.test(name);
export function appImageRecipe(source, version, asset, size, digest, variant) {
  if (source.subpath || !releaseTagValid(version) || !assetNameValid(asset) || !Number.isSafeInteger(size) || size < 1 ||
      (digest !== undefined && !assetDigest(digest)) || (variant !== undefined && !validVariant(variant))) return null;
  return { backend: 'appimage', source: { ...source, asset, size, ...(digest !== undefined && { digest: digest.toLowerCase() }) }, version,
    ...(variant !== undefined && { variant }) };
}

export function releaseRecipe(source, version, { asset, variant, appImage }, cli) {
  const digest = asset.digest ?? undefined;
  return appImage ? appImageRecipe(source, version, asset.name, asset.size, digest, variant)
    : miseRecipe(source, 'github', cli.repo, version, cli.binary, { asset: asset.name, variant, digest });
}

export const releaseAssetUrl = ({ source, version }) => `${source.githubUrl}/releases/download/${encodeURIComponent(version)}/${encodeURIComponent(source.asset)}`;

const releaseAssets = release => !release?.draft && Array.isArray(release?.assets) ? release.assets.filter(asset =>
  releaseAssetName(asset?.name) || assetNameValid(asset?.name)) : [];

async function assessRelease(repo, release, readMachine, signal) {
  const assets = releaseAssets(release);
  if (!assets.length) return { compatible: [], excludedAssets: [] };
  const names = new Set(assets.map(asset => asset.name));
  const machine = await readMachine([...names], signal);
  const compatible = [], excludedAssets = [];
  for (const asset of assets) {
    const appImage = assetNameValid(asset.name);
    const assessment = assessReleaseAsset(asset.name, machine, appImage);
    // ponytail: one archive per Recipe; omit known multi-archive installs until their Requirements can be pinned together.
    const reason = repo === 'ollama/ollama' && /^ollama-linux-.*-rocm\./i.test(asset.name)
      ? 'Ollama ROCm add-on archive; it must be installed alongside the base archive.'
      : assessment.reason ?? (assessment.variant === 'cuda' && names.has(`cudart-${asset.name}`)
        ? 'Requires a separate CUDA runtime archive, which this Recipe cannot install.' : undefined);
    if (reason) excludedAssets.push({ asset: asset.name, reason });
    else compatible.push({ asset, appImage, ...assessment });
  }
  compatible.sort((a, b) => Number(b.confidence === 'confident') - Number(a.confidence === 'confident') ||
    Number(b.variant === 'cpu') - Number(a.variant === 'cpu') || a.asset.name.localeCompare(b.asset.name));
  return { compatible, excludedAssets, machine };
}
const releaseLabel = 'the latest GitHub release';
const isRateLimit = status => status === 403 || status === 429;
const rateLimitWarning = 'GitHub rate limit or access restriction. Wait and retry, or add a token in Settings.';
const npmBinPath = file => posix.join('/', file.replace(/[\\:]/g, '/')).slice(1);
const npmBins = pkg => typeof pkg?.bin === 'string' && typeof pkg.name === 'string' ? [[pkg.name.split('/').at(-1), pkg.bin]]
  : pkg?.bin && typeof pkg.bin === 'object' && !Array.isArray(pkg.bin) ? Object.entries(pkg.bin) : [];
const registryRepo = url => {
  try { return githubRepo(url.replace(/^git\+/i, '').replace(/^git:\/\//i, 'https://').replace(/^github:/i, 'https://github.com/')); }
  catch { return null; }
};
const pythonName = name => name?.toLowerCase().replace(/[-_.]+/g, '-');
// ponytail: infer the archive stem, then confirm the executable after approval. llama.cpp archives contain llama-cli.
export const releaseCommand = (asset, tag, repo) => {
  const stem = asset.replace(archiveName, '');
  const tagIndex = stem.indexOf(tag);
  const hint = tagIndex > 0 && /[-_.]/.test(stem[tagIndex - 1]) ? stem.slice(0, tagIndex - 1)
    : stem.split(/[-_.](?:[vb]?\d+(?:\.\d+){0,2}|linux|ubuntu|debian|fedora|alpine|rhel|centos|x86_64|amd64|x64|aarch64|arm64)(?:[-_.]|$)/i)[0];
  return repo.endsWith('/llama.cpp') && hint === 'llama' ? 'llama-cli' : hint;
};

async function registryRelease(fetchRemote, { source: { type, package: name }, version }, repo, signal, verifyCommit) {
  const packageKey = encodeURIComponent(name), versionKey = encodeURIComponent(version);
  const endpoint = {
    npm: `https://registry.npmjs.org/${packageKey}/${versionKey}`,
    pipx: `https://pypi.org/pypi/${packageKey}/${versionKey}/json`,
    cargo: `https://crates.io/api/v1/crates/${packageKey}/${versionKey}`,
  }[type];
  // Registry evidence describes a published version. It is not a provenance attestation.
  const budget = AbortSignal.timeout(10000);
  const response = await fetchRemote(endpoint, { headers: { accept: 'application/json', 'user-agent': 'DotCode' }, redirect: 'error', signal: signal ? AbortSignal.any([signal, budget]) : budget });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Registry request failed (HTTP ${response.status}).`);
  const data = await response.json();
  if (type === 'npm') {
    const url = typeof data?.repository === 'string' ? data.repository : data?.repository?.url;
    if (data?.name !== name || data.version !== version || !data.dist?.tarball) return null;
    // An explicitly different repository is never accepted. Some publishers omit this field.
    if (url ? registryRepo(url) !== repo : !/^sha512-[A-Za-z\d+/=]+$/.test(data.dist.integrity) || !/^[a-f\d]{40}$/.test(data.gitHead) || !await verifyCommit?.(data.gitHead)) return null;
    return new Set(npmBins(data).filter(([, file]) => nonempty(file)).map(([binary]) => binary));
  }
  if (type === 'cargo') {
    const published = data?.version;
    return published?.crate === name && published.num === version && published.yanked === false && registryRepo(published.repository) === repo
      ? Array.isArray(published.bin_names) ? new Set(published.bin_names) : true : null;
  }
  const info = data?.info;
  const urls = [info?.home_page, ...Object.values(info?.project_urls ?? {})];
  return typeof info?.name === 'string' && pythonName(info.name) === pythonName(name) && info.version === version &&
    urls.some(url => registryRepo(url) === repo) && Array.isArray(data.urls) && data.urls.some(file => file?.yanked === false && file.packagetype === 'bdist_wheel');
}
// ponytail: a standalone Hook repo holds only hook files, support scripts, docs and metadata; widen when real hook repos carry more.
const hookRepoFile = /^(?:(?:hooks|\.?githooks|\.claude|\.codex|scripts|docs|\.github)\/.+|[^/]+\.md|(?:LICENSE|COPYING)[^/]*|\.[^/]+|package(?:-lock)?\.json|flake\.(?:nix|lock))$/i;
// ponytail: recognize conventional single-package layouts; use a TOML parser for custom packaging layouts.
const cargoLibrary = (paths, manifest) => /^\s*\[\s*package\s*\]/m.test(manifest) && !/(?:\[\s*\[\s*|^\s*)["']?bin["']?\s*(?:\]|=)/m.test(manifest) &&
  !paths.has('src/main.rs') && ![...paths].some(file => /^(?:src\/bin\/|.+\/Cargo\.toml$)/.test(file));
const pythonLibrary = (paths, manifest) => {
  const project = manifest.match(/^\s*\[\s*project\s*\][^\S\n]*\n([^[]*)/m)?.[1];
  const name = project?.match(/^\s*name\s*=\s*["']([\w.-]+)["']/m)?.[1].toLowerCase().replace(/[.-]/g, '_');
  return name && !/\b(?:scripts|entry[-_]points)\b/.test(manifest) && !paths.has('setup.py') && !paths.has('setup.cfg') &&
    ![...paths].some(file => /\/(?:__main__\.py|pyproject\.toml)$/.test(file)) &&
    [name, `src/${name}`].some(base => paths.has(`${base}/__init__.py`) || paths.has(`${base}.py`));
};
const gitHook = /^(?:hooks|\.?githooks)\/([^/]+)$/;
const gitHookNames = new Set('applypatch-msg pre-applypatch post-applypatch pre-commit pre-merge-commit prepare-commit-msg commit-msg post-commit pre-rebase post-checkout post-merge pre-push pre-receive update proc-receive post-receive post-update reference-transaction push-to-checkout pre-auto-gc post-rewrite sendemail-validate fsmonitor-watchman p4-changelist p4-prepare-changelist p4-post-changelist p4-pre-submit post-index-change'.split(' '));
const hookFields = new Map([['command', 'command'], ['prompt', 'prompt'], ['agent', 'prompt'], ['http', 'url']]);
const hasHook = (manifest, codex) => Object.values(manifest?.hooks ?? {}).some(groups => Array.isArray(groups) && groups.some(group =>
  Array.isArray(group?.hooks) && group.hooks.some(handler => {
    const field = hookFields.get(handler?.type);
    return field && (!codex || handler.type === 'command') && nonempty(handler[field]);
  })));
export const referenceBadge = badges => badges?.length === 1 && ['Hook', 'Library'].includes(badges[0]) ? badges[0] : undefined;
// Older catalog entries mixed browser imports with Detector results. Refresh entries without this marker before using them.
export const detectorSource = 'github-detector';

export const githubKey = url => url.replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase();

export function githubRepo(value) {
  if (typeof value !== 'string' || !/^https:\/\/github\.com\/[a-z\d-]{1,39}\/[\w.-]{1,100}\/?$/i.test(value)) throw invalid();
  const repo = githubKey(value).slice('https://github.com/'.length);
  if (['.', '..', ''].includes(repo.split('/')[1])) throw invalid();
  return repo;
}

export function createGithub({ fetchRemote = globalThis.fetch, now = Date.now, getGithubToken = async () => '', probeFlakeCli, readMachine = readReleaseMachine } = {}) {
  const token = async signal => {
    signal?.throwIfAborted();
    const credential = await getGithubToken();
    signal?.throwIfAborted();
    return credential;
  };
  async function request(endpoint, credential, optional = false, signal) {
    signal?.throwIfAborted();
    try {
      const url = new URL(endpoint, 'https://api.github.com');
      if (url.origin !== 'https://api.github.com') throw invalid();
      const fetchOnce = () => {
        signal?.throwIfAborted();
        const budget = AbortSignal.timeout(15000);
        return fetchRemote(url.href, {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'DotCode', ...(credential ? { authorization: `Bearer ${credential}` } : {}) },
          redirect: 'error', signal: signal ? AbortSignal.any([signal, budget]) : budget,
        });
      };
      let response = await fetchOnce();
      if (response.status === 504) {
        await response.body?.cancel();
        await delay(250, undefined, { signal });
        response = await fetchOnce();
      }
      signal?.throwIfAborted();
      if (optional && response.status === 404) return null;
      if (!response.ok) throw Object.assign(new Error(isRateLimit(response.status)
        ? rateLimitWarning
        : response.status === 401 ? 'GitHub token was rejected. Replace or remove it in Settings.'
        : response.status === 404 ? 'GitHub repository was not found or is inaccessible.'
        : `GitHub request failed (HTTP ${response.status}).`), { code: 'SOURCE_ERROR', status: response.status });
      return await response.json();
    } catch (error) {
      signal?.throwIfAborted();
      if (error.code === 'SOURCE_ERROR' || error.code === 'INVALID_INPUT') throw error;
      throw Object.assign(new Error('Could not read GitHub. Check your connection and retry.'), { code: 'SOURCE_ERROR' });
    }
  }
  async function repository(repo, credential, ref, signal) {
    const revision = await request(`/repos/${repo}/commits/${encodeURIComponent(ref)}`, credential, false, signal);
    if (!/^[\da-f]{40}$/.test(revision?.sha)) throw new Error('GitHub returned an invalid commit.');
    const tree = await request(`/repos/${repo}/git/trees/${revision.sha}?recursive=1`, credential, false, signal);
    if (!Array.isArray(tree?.tree) || tree.truncated) throw new Error('Cannot detect from an incomplete GitHub tree.');
    return { version: revision.sha, tree: tree.tree };
  }
  async function findRelease(repo, credential, releasePath, signal, probe = promise => promise) {
    let release = releasePath ? await probe(request(`/repos/${repo}/releases/${releasePath}`, credential, true, signal), releaseLabel) : null;
    // ponytail: llama.cpp publishes binaries as build-tag prereleases; its stable tag is a pointer.
    // Keep stable-only detection for other repositories until they need a release-channel policy.
    const llama = repo === 'ggml-org/llama.cpp' || repo === 'ggerganov/llama.cpp';
    if (llama && releasePath === 'latest' && release !== undefined && !releaseAssets(release).length) {
      const recent = await probe(request(`/repos/${repo}/releases?per_page=5`, credential, false, signal), 'recent llama.cpp builds');
      if (Array.isArray(recent)) release = recent.find(build => /^b\d+$/.test(build?.tag_name) && releaseAssets(build).length) ?? release;
    }
    return release?.prerelease && (!llama || !/^b\d+$/.test(release.tag_name)) ? null : release;
  }
  async function verifiedPublication(recipe, repo, credential, signal, head = 'HEAD') {
    return registryRelease(fetchRemote, recipe, repo, signal, async commit => {
      if (commit === head) return true;
      const comparison = await request(`/repos/${repo}/compare/${commit}...${encodeURIComponent(head)}`, credential, true, signal);
      return ['ahead', 'identical'].includes(comparison?.status) && comparison?.merge_base_commit?.sha === commit;
    });
  }

  async function detectRepo(repo, credential, { topics, ref = 'HEAD', onRateLimit, appImage = false, signal, includeRecipes = false, releaseTag, recipeRef = ref, skillsOnly = false } = {}) {
    const warnings = [];
    let rateLimited = false;
    const probe = (promise, label) => promise.catch(error => {
      signal?.throwIfAborted();
      const warning = `Could not verify ${label}.`;
      if (!warnings.includes(warning)) warnings.push(warning);
      if (isRateLimit(error.status)) {
        rateLimited = true;
        if (!warnings.includes(rateLimitWarning)) warnings.push(rateLimitWarning);
        onRateLimit?.();
      }
    });
    const releasePath = releaseTag ? `tags/${encodeURIComponent(releaseTag)}` : ref === 'HEAD' ? 'latest' : null;
    const [{ version, tree }, publishedRelease, detectedTopics] = await Promise.all([
      repository(repo, credential, ref, signal),
      !skillsOnly ? findRelease(repo, credential, releasePath, signal, probe) : null,
      topics ?? (skillsOnly ? [] : probe(request(`/repos/${repo}`, credential, false, signal).then(repoTopics), 'GitHub repository topics')),
    ]);
    signal?.throwIfAborted();
    const release = releaseTag && publishedRelease?.tag_name !== releaseTag ? null : publishedRelease;
    const files = tree.filter(entry => entry.type === 'blob' && ['100644', '100755'].includes(entry.mode));
    const paths = new Set(files.map(entry => entry.path));
    const text = async file => {
      const data = await request(`/repos/${repo}/contents/${file}?ref=${version}`, credential, false, signal);
      if (typeof data?.content !== 'string') throw new Error(`GitHub returned an invalid ${file}.`);
      return base64Text(data.content);
    };
    const manifest = async file => {
      const contents = await text(file);
      try {
        const value = JSON.parse(contents);
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
        return value;
      }
      catch { throw new Error(`GitHub returned an invalid ${file}.`); }
    };
    const badges = [], plugins = [], pluginWarnings = [];
    const pluginRoots = new Set();
    const listedRoots = new Set();
    const markets = [], manifests = new Map();
    for (const { path: file, size } of files) {
      const marker = /^(.*\/)?\.(claude|codex)-plugin\/plugin\.json$/.exec(file);
      const market = /^(.*\/)?(?:\.(claude)-plugin\/marketplace|\.agents\/plugins\/marketplace)\.json$/.exec(file);
      if (marker) {
        const root = marker[1] ?? '', agent = marker[2];
        pluginRoots.add(root);
        manifests.set(agent + ':' + root, { file, size, root, agent });
      } else if (market) markets.push({ file, size, root: market[1] ?? '', agent: market[2] ?? 'codex' });
    }
    // ponytail: bound manifest reads; skip unverified marketplace subtrees rather than split their plugins.
    const readPluginManifest = ({ file, size }) => probe(Promise.resolve().then(() => {
      if (size > 128 * 1024) throw new Error('Plugin manifest too large.');
      return manifest(file.split('/').map(encodeURIComponent).join('/'));
    }), file);
    const definitions = new Map();
    async function pluginDefinition(agent, root) {
      const key = agent + ':' + root;
      if (!manifests.has(key)) return null;
      if (!definitions.has(key)) definitions.set(key, definitions.size < maxPluginCandidates && !rateLimited
        ? await readPluginManifest(manifests.get(key)) : undefined);
      return definitions.get(key);
    }
    for (const [index, market] of markets.entries()) {
      const { root, agent } = market;
      const catalog = index < maxPluginCandidates && !rateLimited ? await readPluginManifest(market) : undefined;
      if (!Array.isArray(catalog?.plugins)) {
        pluginRoots.add(root);
        continue;
      }
      const counts = Map.groupBy(catalog.plugins, item => item?.name);
      for (const item of catalog.plugins) {
        const local = localPluginPath(catalog, item?.source, agent);
        const label = agent === 'codex' ? 'Codex' : 'Claude';
        if (local === undefined) {
          if (validPluginName(item?.name)) pluginWarnings.push(`Skipped ${label} plugin ${item.name}: the source is not local to this pinned checkout.`);
          continue;
        }
        const prefix = local ? `${root}${local}/` : root;
        pluginRoots.add(prefix);
        listedRoots.add(agent + ':' + prefix);
        const entry = { name: item.name, subpath: prefix.replace(/\/$/, ''), marketplacePath: root.replace(/\/$/, ''), ...(agent === 'codex' && { agent }) };
        if (skillsOnly || !validPluginCandidate(entry) || counts.get(item.name).length !== 1 || plugins.length >= maxPluginCandidates) continue;
        const definition = await pluginDefinition(agent, prefix);
        if (!pinnedPlugin(agent, definition, item)) {
          pluginWarnings.push(`Skipped ${label} plugin ${item.name}: its manifest or dependencies cannot be pinned safely.`);
          continue;
        }
        plugins.push(entry);
      }
    }
    for (const { root, agent } of skillsOnly ? [] : manifests.values()) {
      if (listedRoots.has(agent + ':' + root) || !validPluginPath(root.replace(/\/$/, '')) || plugins.length >= maxPluginCandidates) continue;
      const definition = await pluginDefinition(agent, root);
      const entry = { name: definition?.name, subpath: root.replace(/\/$/, ''), ...(agent === 'codex' && { agent }) };
      if (validPluginCandidate(entry) && pinnedPlugin(agent, definition)) plugins.push(entry);
    }
    if (plugins.length) badges.push('Plugin');
    const insidePlugin = file => [...pluginRoots].some(root => file.startsWith(root));
    const skillPaths = [...paths].filter(file => /(^|\/)(SKILL|skill)\.md$/.test(file) && !insidePlugin(file)).map(file => file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '');
    if (skillsOnly) return { detection: { commit: version, skillPaths }, tree };
    if (skillPaths.length) badges.push('Skill');
    const standalone = files.flatMap(({ path: file, size }) => {
      const agent = subagentFormat(file);
      return agent && !(size > maxSubagentBytes) && !insidePlugin(file) ? [{ subpath: file, agent }] : [];
    });
    const subagents = [];
    // ponytail: prioritize conventional directories and bound per-repo requests; batch blobs if larger collections need coverage.
    const conventional = entry => /(?:^|\/)agents\//.test(entry.subpath);
    standalone.sort((a, b) => Number(conventional(b)) - Number(conventional(a)));
    for (let offset = 0; !rateLimited && offset < Math.min(standalone.length, maxSubagentCandidates); offset += 5) {
      const batch = await Promise.all(standalone.slice(offset, offset + 5).map(async entry => {
        const contents = await probe(text(entry.subpath.split('/').map(encodeURIComponent).join('/')), 'all subagent definitions');
        const name = contents && subagentName(entry.agent, contents);
        return name ? { ...entry, name } : null;
      }));
      subagents.push(...batch.filter(Boolean));
    }
    if (subagents.length) badges.push('Subagent');
    const flakeCli = paths.has('flake.nix') && await probe(probeFlakeCli(repo, version, signal), 'a default package in the repository flake');
    if (flakeCli === true) badges.push('Nix flake');
    if (appImage || (Array.isArray(release?.assets) && release.assets.some(asset => /\.appimage$/i.test(asset?.name)))) badges.push('AppImage');
    if (detectedTopics?.some(topic => ['mcp', 'mcp-server', 'model-context-protocol'].includes(topic))) badges.push('MCP');
    const webApp = paths.has('index.html') || paths.has('public/index.html');
    const plugin = pluginRoots.has('') || markets.some(({ root }) => root === '');
    let recipes = [];
    const source = { githubUrl: `https://github.com/${repo}`, ref: recipeRef, subpath: '' };
    const offer = (type, name, version, binary) => {
      const recipe = miseRecipe(source, type, name, version, binary);
      if (recipe) recipes.push(recipe);
    };
    let library = false, npmApp = false;
    const pkg = paths.has('package.json') ? await probe(manifest('package.json'), 'package.json') : null;
    if (pkg) {
      const bins = pkg.bin && typeof pkg.bin === 'object' && !Array.isArray(pkg.bin) ? Object.values(pkg.bin) : [pkg.bin];
      const binDirectory = typeof pkg.directories?.bin === 'string' ? npmBinPath(pkg.directories.bin).replace(/\/+$/, '') : '';
      const binPaths = new Set(bins.filter(nonempty).map(npmBinPath).filter(Boolean));
      const builds = ['build', 'prepare', 'prepack'].some(script => nonempty(pkg.scripts?.[script]));
      const runnable = file => file && (files.some(entry => entry.path === file && entry.size !== 0) ||
        (builds || /^(lib|dist|build|out)\//.test(file)) && !tree.some(entry => entry.path === file));
      if ([...binPaths].some(runnable) || binDirectory && files.some(entry => entry.size !== 0 && entry.path.startsWith(`${binDirectory}/`))) {
        badges.push('npm CLI');
        if (!pkg.private) for (const [command, target] of npmBins(pkg)) {
          if (nonempty(target) && runnable(npmBinPath(target))) offer('npm', pkg.name, pkg.version, command);
        }
      }
      npmApp = nonempty(pkg.scripts?.start) || paths.has('server.js') || webApp && nonempty(pkg.scripts?.dev);
      library = !npmApp && nonempty(pkg.name) && !pkg.private && !pkg.workspaces &&
        ([pkg.main, pkg.module, pkg.types, pkg.typings].some(nonempty) || hasExport(pkg.exports) || paths.has('index.js'));
      // A local entry can be a Node app entry or the entry of a public library.
      npmApp ||= !library && (paths.has('index.js') || nonempty(pkg.main) && paths.has(posix.normalize(pkg.main)));
      if (pkg.dependencies?.['@modelcontextprotocol/sdk'] && !badges.includes('MCP')) badges.push('MCP');
    }
    // ponytail: support a dedicated cli/ package, not arbitrary workspace discovery.
    if (!recipes.some(recipe => recipe.source.type === 'npm') && paths.has('cli/package.json')) {
      const cli = await probe(manifest('cli/package.json'), 'cli/package.json');
      if (cli && !cli.private) for (const [binary, target] of npmBins(cli)) {
        if (nonempty(target) && paths.has(`cli/${npmBinPath(target)}`)) offer('npm', cli.name, cli.version, binary);
      }
      if (recipes.some(recipe => recipe.source.type === 'npm')) badges.push('npm CLI');
    }
    const { compatible, excludedAssets, machine } = await assessRelease(repo, release, readMachine, signal);
    const releaseNames = new Set(compatible.filter(({ appImage }) => !appImage)
      .map(({ asset }) => releaseCommand(asset.name, release.tag_name, repo)).filter(validBinary));
    let [releaseBinary] = releaseNames;
    const cargo = paths.has('Cargo.toml') ? await probe(text('Cargo.toml'), 'Cargo.toml') : '';
    if (cargo) {
      const project = section(cargo, 'package');
      const name = field(project, 'name');
      const packageVersion = field(project, 'version');
      const binaries = new Set([...cargo.matchAll(/^\s*\[\[bin\]\][^\S\n]*\n([^[]*)/gm)].map(match => field(match[1], 'name')).filter(validBinary));
      if (paths.has('src/main.rs') && validBinary(name)) binaries.add(name);
      if (binaries.size && !badges.includes('npm CLI')) badges.push('CLI');
      // A crate-named archive may contain a differently named command, e.g. ripgrep/rg.
      if (releaseBinary === name && binaries.size === 1) [releaseBinary] = binaries;
      // Only offer prebuilt Cargo installs with evidence of a release for this crate version.
      const releaseTag = release?.tag_name;
      if (typeof releaseTag === 'string' && releaseTag.replace(/^v/, '') === packageVersion) {
        for (const binary of binaries) if (releaseNames.has(binary) || releaseBinary === binary) offer('cargo', name, packageVersion, binary);
      }
    }
    const python = paths.has('pyproject.toml') ? await probe(text('pyproject.toml'), 'pyproject.toml') : '';
    if (python) {
      const project = section(python, 'project');
      for (const binary of commands(section(python, 'project.scripts'))) offer('pipx', field(project, 'name'), field(project, 'version'), binary);
    }
    // mise's Go backend compiles source. Use the GitHub backend for prebuilt release assets instead.
    const releaseCandidates = new Map();
    for (const candidate of compatible) {
      const { asset, confidence, appImage } = candidate;
      const binary = releaseNames.size === 1 ? releaseBinary : releaseCommand(asset.name, release.tag_name, repo);
      const recipe = releaseRecipe(source, release.tag_name, candidate, { repo, binary });
      if (!recipe) {
        excludedAssets.push({ asset: asset.name, reason: 'Missing or unsupported release metadata.' });
        continue;
      }
      releaseCandidates.set(recipe, { confidence, prerelease: release.prerelease === true });
      if (!appImage) recipes.push(recipe);
    }
    if (!badges.includes('CLI') && !badges.includes('npm CLI') && recipes.some(recipe => recipe.source.type !== 'npm')) badges.push('CLI');
    if (includeRecipes) {
      const lookups = new Map();
      recipes = (await Promise.all(recipes.map(async recipe => {
        const { source: { type, package: name }, version: packageVersion, binary } = recipe;
        if (!['npm', 'pipx', 'cargo'].includes(type)) return recipe;
        const key = `${type}:${name}@${packageVersion}`;
        if (!lookups.has(key)) lookups.set(key, verifiedPublication(recipe, repo, credential, signal, version).catch(() => {
          signal?.throwIfAborted();
          warnings.push(`Could not verify ${key} on its public registry.`);
        }));
        const published = await lookups.get(key);
        return published === true || published instanceof Set && published.has(binary) ? recipe : null;
      }))).filter(Boolean);
    }
    if (!badges.length && release !== undefined) {
      if (!plugin && !npmApp && paths.has('Cargo.toml')) {
        library = paths.has('src/lib.rs') && cargoLibrary(paths, cargo ?? '');
      }
      if (!plugin && !npmApp && !paths.has('Cargo.toml') && paths.has('pyproject.toml')) {
        library = Boolean(pythonLibrary(paths, python ?? ''));
      }
      let hook = false;
      if (flakeCli !== 'candidate' && pkg !== undefined && !plugin && !library && !npmApp && [...paths].every(file => hookRepoFile.test(file))) {
        hook = files.some(({ path, mode }) => mode === '100755' && gitHookNames.has(gitHook.exec(path)?.[1]));
        for (const file of ['.codex/hooks.json', '.claude/settings.json', 'hooks/hooks.json']) {
          if (!hook && paths.has(file)) hook = hasHook(await probe(manifest(file), file), file.startsWith('.codex/'));
        }
      }
      if (hook) badges.push('Hook');
      else if (library && !plugin) badges.push('Library');
    }
    if (flakeCli === 'candidate' && !badges.includes('Library')) badges.push('Nix flake');
    signal?.throwIfAborted();
    const error = warnings.join(' ');
    return { detection: { source: detectorSource, checkedAt: new Date(now()).toISOString(), commit: version, badges: badges.length ? badges : ['Unknown'], skillPaths,
      ...(subagents.length && { subagents }), ...(plugins.length && { plugins }), ...(releaseTagValid(release?.tag_name) && { releaseTag: release.tag_name }), ...(error && { error }) },
    recipes, mcpExecutables: !plugin && badges.includes('MCP') ? recipes.filter(recipe => ['npm', 'pipx'].includes(recipe.source.type)) : [],
    appImages: [...releaseCandidates.keys()].filter(recipe => recipe.backend === 'appimage'), releaseCandidates, excludedAssets, machine,
    latestReleaseAt: releaseDate(release), warnings: [...warnings, ...new Set(pluginWarnings)].slice(0, maxPluginCandidates) };
  }
  async function inspectRepo(repo, credential, onRateLimit, signal) {
    const metadata = await request(`/repos/${repo}`, credential, false, signal);
    return card(metadata, credential, onRateLimit, signal);
  }
  async function card(metadata, credential, onRateLimit, signal) {
    const repo = githubRepo(`https://github.com/${metadata?.full_name}`);
    const topics = repoTopics(metadata);
    let result;
    try {
      const { detection, latestReleaseAt } = await detectRepo(repo, credential, { topics, onRateLimit, signal });
      result = { detection, latestReleaseAt };
    }
    catch (error) {
      signal?.throwIfAborted();
      if ([401, 403, 429].includes(error.status)) throw error;
      const release = await request(`/repos/${repo}/releases/latest`, credential, true, signal).catch(error => {
        signal?.throwIfAborted();
        if (isRateLimit(error.status)) onRateLimit?.();
      });
      result = { detection: { checkedAt: new Date(now()).toISOString(), commit: null, badges: ['Unknown'], skillPaths: [], error: error.message }, latestReleaseAt: releaseDate(release) };
    }
    const badges = result.detection.badges;
    const category = badges.includes('Skill') ? 'Skills' : badges.includes('MCP') ? 'MCP servers' : badges.includes('AppImage') ? 'Desktop apps' : badges.some(badge => ['CLI', 'npm CLI', 'Nix flake'].includes(badge)) ? 'Developer tools' : badges.includes('Hook') ? 'Hooks' : badges.includes('Library') ? 'Libraries' : topics[0] || 'Other';
    return {
      id: repo.replace('/', '--'), name: repo.split('/')[1], ...repoSummary(repo, metadata),
      category, categoryLabel: category, tags: topics, primaryLanguage: metadata.language || 'Unknown',
      ...(/^https:\/\/avatars\.githubusercontent\.com\//.test(metadata.owner?.avatar_url) && { iconUrl: metadata.owner.avatar_url }),
      defaultInstallCommand: '', customNotes: '', customCommand: '', ...result,
    };
  }
  return {
    repository: async (githubUrl, ref) => repository(githubRepo(githubUrl), await token(), ref),
    detect: async (githubUrl, options) => detectRepo(githubRepo(githubUrl), await token(options?.signal), options),
    publishedExecutables: async (recipe, signal) => verifiedPublication(recipe, githubRepo(recipe.source.githubUrl), await token(signal), signal),
    latestRelease: async (githubUrl, signal) => {
      const repo = githubRepo(githubUrl);
      const credential = await token(signal);
      let release;
      try { release = await findRelease(repo, credential, 'latest', signal); }
      catch (error) {
        if (error.status !== 504) throw error;
        // ponytail: an official tag is useful during an outage but cannot authorize a download.
        // Do not scrape release pages for asset metadata; retry the API on the next check.
        let tag;
        try {
          const budget = AbortSignal.timeout(5000);
          const response = await fetchRemote(`https://github.com/${repo}/releases/latest`, {
            headers: { 'user-agent': 'DotCode' }, redirect: 'manual', signal: signal ? AbortSignal.any([signal, budget]) : budget,
          });
          const location = response.headers.get('location');
          if ([301, 302, 303, 307, 308].includes(response.status) && location) {
            const url = new URL(location, 'https://github.com');
            const prefix = `/${repo}/releases/tag/`;
            if (url.origin === 'https://github.com' && url.pathname.startsWith(prefix)) {
              const value = decodeURIComponent(url.pathname.slice(prefix.length));
              if (releaseTagValid(value)) tag = value;
            }
          }
          await response.body?.cancel();
        } catch { signal?.throwIfAborted(); }
        signal?.throwIfAborted();
        error.message = tag ? `GitHub lists ${tag}, but DotCode could not verify its download (HTTP 504). No update was prepared. Try again later.`
          : 'GitHub Releases timed out (HTTP 504) after retrying. No update was prepared. Try again later.';
        throw error;
      }
      return { release, ...await assessRelease(repo, release, readMachine, signal) };
    },
    inspect: async (githubUrl, signal) => inspectRepo(githubRepo(githubUrl), await token(signal), undefined, signal),
    info: async githubUrl => {
      const repo = githubRepo(githubUrl);
      const credential = await token();
      const [metadata, readme] = await Promise.all([request(`/repos/${repo}`, credential), request(`/repos/${repo}/readme`, credential, true)]);
      const text = typeof readme?.content === 'string' ? base64Text(readme.content) : null;
      return {
        repo: { ...repoSummary(repo, metadata), topics: repoTopics(metadata), primaryLanguage: metadata?.language ?? null, license: metadata?.license?.spdx_id ?? null, homepage: metadata?.homepage || null, archived: Boolean(metadata?.archived), pushedAt: metadata?.pushed_at ?? null },
        // ponytail: README capped at 100k characters; page it when agents need longer docs.
        readme: text === null ? null : text.slice(0, 100000),
      };
    },
    search: async query => {
      if (typeof query !== 'string' || !query.trim() || query.length > 256) throw Object.assign(new Error('Enter a search keyword or GitHub repository URL (up to 256 characters).'), { code: 'INVALID_INPUT' });
      query = query.trim();
      const shorthand = /^[a-z\d-]{1,39}\/[\w.-]{1,100}\/?$/i.test(query);
      const isUrl = /^[a-z][a-z\d+.-]*:\/|^https?:|^(?:www\.)?github\.|^git@|^\/\//i.test(query);
      const repo = shorthand ? githubRepo(`https://github.com/${query}`) : isUrl ? githubRepo(query) : null;
      const credential = await token();
      const warnings = new Set();
      if (!credential) warnings.add('No GitHub token found. Search and detection use limited anonymous requests. Add a token in Settings for higher limits.');
      const onRateLimit = () => warnings.add(rateLimitWarning);
      let results;
      if (repo) results = [await inspectRepo(repo, credential, onRateLimit)];
      else {
        const response = await request(`/search/repositories?q=${encodeURIComponent(query)}&per_page=5`, credential);
        if (!Array.isArray(response?.items)) throw new Error('GitHub returned invalid search results.');
        results = await Promise.all(response.items.slice(0, 5).map(metadata => card(metadata, credential, onRateLimit)));
      }
      return { results, warning: [...warnings].join(' ') };
    },
  };
}
