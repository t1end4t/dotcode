import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { attachApi } from '../backend/api.mjs';

const attachAgent = attachApi;

const url = 'https://github.com/example/tool';

test('all HTTP write routes require a local Host, same Origin if present, and JSON', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-write-'));
  const app = express();
  attachApi(app, { directory });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => server.once('listening', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  for (const headers of [{ authorization: 'Bearer fixture' }, { 'sec-fetch-site': 'same-site' }, { origin: 'http://example.test' }]) {
    for (const route of ['services/missing?logs=1', 'plans/missing']) {
      const result = await fetch(`${base}/api/installer/${route}`, { headers });
      assert.equal(result.status, 403);
      assert.equal(result.headers.get('cache-control'), headers.origin ? null : 'no-store');
    }
  }

  const write = (method, route, headers = {}, body = '{"items":[]}') => new Promise((resolve, reject) => {
    const req = request(base + route, { method, headers: { 'content-type': 'application/json', ...headers } }, res => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end(body);
  });
  for (const [method, route] of [
    ['PUT', '/api/catalog'], ['POST', '/api/catalog/cards'], ['DELETE', '/api/catalog/cards'], ['POST', '/api/installer/detect'],
    ['POST', '/api/installer/plan'], ['POST', '/api/installer/execute'],
  ]) {
    for (const headers of [
      { host: 'example.test', 'x-forwarded-host': `127.0.0.1:${port}` },
      { host: `127.0.0.1:${port}/path` },
      { origin: 'http://127.0.0.1' }, { origin: `https://127.0.0.1:${port}` },
      { origin: `http://localhost:${port}` }, { origin: `${base}/path` },
      { origin: 'null' }, { origin: '' }, { origin: base, 'sec-fetch-site': 'cross-site' },
    ]) {
      assert.equal(await write(method, route, headers), 403, `${method} ${route}: ${JSON.stringify(headers)}`);
    }
    assert.equal(await write(method, route, { 'content-type': 'text/plain' }), 415, `${method} ${route}`);
  }
  assert.equal(await write('PUT', '/api/catalog', { host: 'example.test' }, '{'), 403);
  assert.deepEqual(await (await fetch(`${base}/api/catalog`)).json(), { items: null });
  assert.equal(await write('PUT', '/api/catalog', { origin: base }), 200);
  assert.deepEqual(await (await fetch(`${base}/api/catalog`)).json(), { items: [] });
});

test('GitHub settings save a write-only token for API calls until explicitly removed', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-github-settings-'));
  const requests = [];
  const app = express();
  attachApi(app, { directory, installerOptions: {
    env: { GITHUB_TOKEN: 'ignored_environment', GH_TOKEN: 'ignored_cli_environment' },
    run: async () => assert.fail('Must not read credentials from gh'),
    fetchRemote: async (url, options) => {
      assert.equal(new URL(url).origin, 'https://api.github.com');
      assert.equal(options.redirect, 'error');
      requests.push(options.headers.authorization);
      return Response.json({ items: [] });
    },
  } });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const endpoint = `${base}/api/settings/github-token`;
  const secret = 'github_pat_fixture_only';
  const change = (method, token, headers = {}) => fetch(endpoint, { method,
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ token }) });
  const search = () => fetch(`${base}/api/installer/search?q=test`);
  assert.deepEqual(await (await fetch(endpoint)).json(), { configured: false });
  assert.match((await (await search()).json()).warning, /anonymous/);
  assert.equal((await change('PUT', secret, { origin: 'http://example.test' })).status, 403);
  assert.equal((await change('PUT', secret, { authorization: 'Bearer test-mcp-credential' })).status, 403);
  assert.equal((await change('PUT', 'invalid token')).status, 400);
  const saved = await change('PUT', ` ${secret} `, { origin: base });
  assert.equal(saved.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await saved.json(), { configured: true });
  const file = path.join(directory, 'github-token.json');
  assert.equal((await lstat(file)).mode & 0o777, 0o600);
  assert.equal(JSON.parse(await readFile(file, 'utf8')), secret);
  assert.deepEqual(await (await fetch(endpoint)).json(), { configured: true });
  assert.deepEqual(await (await search()).json(), { results: [], warning: '' });
  assert.equal((await change('PUT', 'bad replacement')).status, 400);
  assert.equal(JSON.parse(await readFile(file, 'utf8')), secret);
  assert.deepEqual(await (await change('DELETE')).json(), { configured: false });
  await assert.rejects(lstat(file), { code: 'ENOENT' });
  assert.equal((await search()).status, 200);
  assert.deepEqual(requests, [undefined, `Bearer ${secret}`, undefined]);
});

test('catalog persists as validated JSON outside app source', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-catalog-'));
  const app = express().use(express.json());
  attachAgent(app, { directory });
  assert.throws(() => attachAgent(express(), { directory: path.resolve('.') }), /separate/);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.deepEqual(await (await fetch(`${base}/api/catalog`)).json(), { items: null });
    const item = { id: 'tool', name: 'Tool', repo: 'example/tool', githubUrl: url, category: 'CLI', categoryLabel: 'CLI', description: '', tags: [], primaryLanguage: '', defaultInstallCommand: '', customNotes: '', customCommand: '', installed: true };
    assert.equal((await fetch(`${base}/api/catalog`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [item] }) })).status, 200);
    const { installed, ...saved } = item;
    assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'catalog.json'), 'utf8')), [saved]);
    assert.equal((await fetch(`${base}/api/catalog`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ ...item, githubUrl: 'https://evil.example' }] }) })).status, 400);
    assert.deepEqual(await (await fetch(`${base}/api/catalog`)).json(), { items: [saved] });
    const sibling = { ...saved, id: 'other', repo: 'example/other', githubUrl: 'https://github.com/example/other' };
    await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([saved, sibling]));
    const inventory = JSON.stringify({ installations: [{ githubUrl: url, installed: true }], runs: [] });
    await writeFile(path.join(directory, 'inventory.json'), inventory);
    const remove = id => fetch(`${base}/api/catalog/cards`, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }) });
    assert.equal((await remove('')).status, 400);
    assert.equal((await remove(saved.id)).status, 204);
    assert.equal((await remove(saved.id)).status, 204);
    assert.deepEqual(await (await fetch(`${base}/api/catalog`)).json(), { items: [sibling] });
    assert.equal(await readFile(path.join(directory, 'inventory.json'), 'utf8'), inventory);
    await writeFile(path.join(directory, 'catalog.json'), 'broken JSON');
    assert.equal((await fetch(`${base}/api/catalog`)).status, 500);
    assert.equal(await readFile(path.join(directory, 'catalog.json'), 'utf8'), 'broken JSON');
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test('update checks fetch only cataloged GitHub repositories', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-updates-'));
  const requests = [];
  let upstreamStatus = 200;
  let release = { tag_name: 'v1.3.0', body: 'Notes', draft: false, prerelease: false };
  const app = express().use(express.json());
  attachAgent(app, { directory, fetchRelease: async (target, options) => {
    requests.push({ target, options });
    return Response.json(release, { status: upstreamStatus });
  } });
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const item = { id: 'tool', name: 'Tool', repo: 'example/tool', githubUrl: url, category: 'CLI', categoryLabel: 'CLI', description: '', tags: [], primaryLanguage: '', defaultInstallCommand: '', customNotes: '', customCommand: '' };
    await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([item]));
    const result = await (await fetch(`${base}/api/updates?githubUrl=${encodeURIComponent(url)}`)).json();
    assert.equal(result.latestVersion, 'v1.3.0');
    assert.equal(requests[0].target, 'https://api.github.com/repos/example/tool/releases/latest');
    assert.equal(requests[0].options.redirect, 'error');
    assert.equal((await fetch(`${base}/api/updates?githubUrl=${encodeURIComponent('https://github.com/example/other')}`)).status, 404);
    assert.equal((await fetch(`${base}/api/updates?githubUrl=${encodeURIComponent('https://evil.example/a/b')}`)).status, 400);
    assert.equal(requests.length, 1);
    upstreamStatus = 404;
    const missing = await (await fetch(`${base}/api/updates?githubUrl=${encodeURIComponent(url)}`)).json();
    assert.match(missing.error, /No public stable release/);
    assert.equal(missing.latestVersion, undefined);
    upstreamStatus = 429;
    const limited = await fetch(`${base}/api/updates?githubUrl=${encodeURIComponent(url)}`);
    assert.equal(limited.status, 502);
    assert.match((await limited.json()).error, /rate limit/);
    upstreamStatus = 200;
    release = { ...release, prerelease: true };
    assert.equal((await fetch(`${base}/api/updates?githubUrl=${encodeURIComponent(url)}`)).status, 502);
    assert.deepEqual(JSON.parse(await readFile(path.join(directory, 'catalog.json'), 'utf8')), [item]);
    await assert.rejects(readFile(path.join(directory, 'inventory.json')), { code: 'ENOENT' });
  } finally {
    server.close();
    await rm(directory, { recursive: true, force: true });
  }
});


test('inventory shows old installs without a Receipt as display-only and never exposes lifecycle scripts', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-legacy-'));
  const directory = path.join(root, 'data');
  const app = express();
  const home = path.join(root, 'home');
  const commit = 'a'.repeat(40);
  const commands = [];
  const nixStore = path.join(root, 'nix-store');
  attachApi(app, { directory, installerOptions: { home, searchPath: '', env: {}, nixRoots: [nixStore],
    fetchRemote: async url => Response.json(url.includes('/commits/') ? { sha: commit }
      : url.includes('/git/trees/') ? { tree: [{ path: 'SKILL.md', type: 'blob', mode: '100644' }] } : {}),
    run: async (program, args, { cwd }) => {
      if (program === 'gh') return { stdout: '' };
      if (program === 'nix' && args[0] === 'search') return { stdout: '{}' };
      commands.push(program);
      if (args.includes('checkout')) await writeFile(path.join(cwd, 'SKILL.md'), '# Tool');
      return { stdout: args.includes('rev-parse') ? commit : '' };
    },
  } });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  });
  await new Promise(resolve => server.once('listening', resolve));
  const legacy = { name: 'Tool', githubUrl: url, installed: true, version: '1.0', verificationCommand: 'bash verify.sh', uninstallCommand: 'bash uninstall.sh', installCommand: 'x', updateCommand: 'y' };
  const inventory = path.join(directory, 'inventory.json');
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (action, body) => fetch(`${base}/api/installer/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const item = { id: 'tool', name: 'Tool', repo: 'example/tool', githubUrl: url, category: 'CLI', categoryLabel: 'CLI', description: '', tags: [], primaryLanguage: '', defaultInstallCommand: '', customNotes: '', customCommand: '',
    detection: { commit, checkedAt: new Date().toISOString(), badges: ['Skill'], skillPaths: [''] },
  };
  assert.equal((await fetch(`${base}/api/catalog`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [item] }) })).status, 200);
  const scanItems = async () => {
    const response = await fetch(`${base}/api/installer/unmanaged`);
    assert.equal(response.status, 200);
    return (await response.json()).items;
  };
  const nixPackage = path.join(nixStore, 'abc-tool-1.0');
  const nixProfile = path.join(nixStore, 'abc-profile');
  await mkdir(path.join(nixPackage, 'bin'), { recursive: true });
  await writeFile(path.join(nixPackage, 'bin/tool'), '', { mode: 0o755 });
  await mkdir(nixProfile);
  await writeFile(path.join(nixProfile, 'manifest.json'), JSON.stringify({ version: 3, elements: { tool: { active: true, storePaths: [nixPackage] } } }));
  await symlink(path.join(nixPackage, 'bin'), path.join(nixProfile, 'bin'));
  const nixLocation = path.join(root, 'nix-profile');
  await symlink(nixProfile, nixLocation);
  await writeFile(inventory, JSON.stringify({ installations: [{ ...legacy, location: nixLocation }], runs: [] }));
  const getInstallations = async () => (await (await fetch(`${base}/api/inventory`)).json()).installations;
  assert.deepEqual(await scanItems(), []);
  assert.deepEqual(await getInstallations(), []);

  const request = { action: 'install', githubUrl: 'https://github.com/Example/Tool.GIT/' };
  const before = await post('plan', request);
  assert.equal(before.status, 200);
  const { id: planId } = await before.json();
  const saveInstallations = installations => writeFile(inventory, JSON.stringify({ installations, runs: [] }));
  await saveInstallations([legacy]);
  assert.deepEqual(await getInstallations(), [{ name: 'Tool', githubUrl: url, installed: true, version: '1.0' }]);
  assert.deepEqual(await scanItems(), [{ kind: 'app', name: 'Tool', path: '' }]);
  const profile = path.join(directory, 'workspace/apps/tool/profile');
  await mkdir(path.dirname(profile), { recursive: true });
  await symlink(nixProfile, profile);
  assert.deepEqual(await scanItems(), [{ kind: 'app', name: 'Tool', path: '' }, { kind: 'app', name: 'Tool', path: profile }]);
  assert.ok((await getInstallations()).some(item => item.location === profile));
  for (const conflict of [await post('plan', request), await post('execute', { planId })]) {
    assert.equal(conflict.status, 409);
    const error = await conflict.json();
    assert.equal(error.code, 'CONFLICT');
    assert.match(error.error, /Unmanaged Tool blocks this install/);
  }
  assert.equal((await (await post('execute', { planId })).json()).code, 'INVALID_PLAN');
  assert.deepEqual(commands, []);
  assert.deepEqual((await (await fetch(`${base}/api/installer`)).json()).receipts, []);
  assert.deepEqual(JSON.parse(await readFile(inventory, 'utf8')).installations, [legacy], 'the stored record is left alone');

  await rm(profile);
  const desktop = { ...legacy, kind: 'desktop-app', name: 'Old Tool desktop app', location: path.join(root, 'old-app') };
  await mkdir(desktop.location);
  await saveInstallations([desktop]);
  const skill = await post('plan', request);
  assert.equal(skill.status, 200);
  assert.equal((await post('execute', { planId: (await skill.json()).id })).status, 200);
  const [receipt] = (await (await fetch(`${base}/api/installer`)).json()).receipts;
  await saveInstallations([desktop, { ...legacy, kind: 'skill', location: receipt.activations.claude.path }]);
  assert.deepEqual(await scanItems(), [{ kind: 'app', name: desktop.name, path: desktop.location }]);
  assert.deepEqual((await getInstallations()).map(item => item.location), [desktop.location]);
});
