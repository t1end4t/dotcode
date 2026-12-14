import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer as createTcpServer } from 'node:net';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Codex } from '@openai/codex-sdk';
import express from 'express';
import { attachApi } from '../backend/api.mjs';
import { answerChat } from '../backend/chat.mjs';
import { attachMcp } from '../backend/mcp.mjs';

const githubUrl = 'https://github.com/example/tool';

async function serve(t, createCodex, host = '127.0.0.1', installerOptions = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-chat-'));
  const app = express();
  attachApi(app, { directory, createCodex, installerOptions: { env: {}, fetchRemote: async url => {
    const { pathname } = new URL(url);
    if (pathname === '/repos/example/tool') return Response.json({ full_name: 'example/tool' });
    if (pathname === '/repos/example/tool/readme') return Response.json({ content: Buffer.from('# Tool\nChecks YAML syntax.').toString('base64') });
    return new Response('{}', { status: 404 });
  }, ...installerOptions } });
  const server = app.listen(0, host);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const origin = `http://${host}:${server.address().port}`;
  // An unpaired request waits for the server to create its tokens.
  assert.equal((await fetch(`${origin}/api/ai/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const tokenFile = path.join(directory, 'assistant-token');
  const assistantToken = async () => (await readFile(tokenFile, 'utf8')).trim();
  const externalToken = async () => (await readFile(path.join(directory, 'mcp-token'), 'utf8')).trim();
  const post = async (body, headers = {}) => fetch(`${origin}/api/ai/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${await assistantToken()}`, ...headers }, body: JSON.stringify(body),
  });
  return { origin, post, directory, tokenFile, assistantToken, externalToken };
}

test('chat requires the owner-only pairing token before starting Codex', async t => {
  let starts = 0;
  let scoped;
  const { origin, post, tokenFile, assistantToken, externalToken } = await serve(t, ({ env }) => {
    starts++;
    scoped = env.DOTCODE_MCP_TOKEN;
    return { startThread: () => ({ run: async () => ({ finalResponse: 'Ready.' }) }) };
  });
  const body = { message: 'Check pairing' };
  const anonymous = await fetch(`${origin}/api/ai/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.headers.get('cache-control'), 'no-store');
  assert.equal((await stat(tokenFile)).mode & 0o777, 0o600);
  const paired = await assistantToken();
  assert.match(paired, /^[\w-]{43}$/);
  for (const token of ['invalid', await externalToken()]) {
    assert.equal((await post(body, { authorization: `Bearer ${token}` })).status, 401);
  }
  assert.equal(starts, 0);
  const response = await post(body);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'Ready.' });
  assert.equal(starts, 1);
  assert.notEqual(scoped, paired);
  assert.notEqual(scoped, await externalToken());
  assert.equal((await post(body, { authorization: `Bearer ${scoped}` })).status, 401);
  assert.equal(starts, 1);
  const mcp = token => fetch(`${origin}/mcp`, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal((await mcp(paired)).status, 401);
  const { result } = await (await mcp(await externalToken())).json();
  assert.ok(result.tools.some(tool => tool.name === 'list_unmanaged'));
});

test('ordinary chat lists the same Models as the UI and proposes attachment without changing the service', async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-service-chat-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const output = path.join(home, 'nix-store/tool');
  const modelDirectory = path.join(home, 'models');
  const model = { path: path.join(modelDirectory, 'vision-Q4_K_M.gguf'), name: 'vision-Q4_K_M.gguf', size: 7, quant: 'Q4_K_M',
    mmproj: { path: path.join(modelDirectory, 'mmproj-vision-F16.gguf'), name: 'mmproj-vision-F16.gguf', size: 9 } };
  await mkdir(modelDirectory);
  await writeFile(model.path, 'weights');
  await writeFile(model.mmproj.path, 'projector');
  let service, proposal, starts = 0;
  const send = (route, body, token) => fetch(`${origin}/api/installer/${route}`, { method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
  const { origin, directory, post, assistantToken } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async input => {
    const workspace = JSON.parse(input).workspace;
    assert.deepEqual(workspace, [
      { kind: 'service', item: { componentId: service.id, unit: service.name, state: 'inactive', autostart: true } },
      { kind: 'model', item: model },
    ]);
    const token = env.DOTCODE_MCP_TOKEN;
    const { url, enabled_tools } = config.mcp_servers.dotcode;
    assert.ok(enabled_tools.includes('service_status') && enabled_tools.includes('list_models') && enabled_tools.includes('plan'));
    const call = async (name, args) => (await (await fetch(url, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json());
    const value = result => JSON.parse(result.result.content[0].text);
    const models = value(await call('list_models', {}));
    assert.deepEqual(models, { models: [model] });
    assert.deepEqual(await (await fetch(`${origin}/api/installer/models`)).json(), models);
    const status = value(await call('service_status', { componentId: service.id }));
    assert.equal(status.state, 'inactive');
    assert.equal(status.autostart, true);
    assert.ok(!('logs' in status));
    assert.equal(value(await call('plan', { action: 'install', githubUrl, subpath: '' })).code, 'INVALID_INPUT');
    proposal = value(await call('plan', { action: 'attach-model', componentId: service.id, modelPath: model.path }));
    assert.equal(proposal.status, 'pending');
    assert.equal((await call('approve', { planId: proposal.planId })).error.code, -32602);
    assert.equal((await send('approve', { planId: proposal.planId }, token)).status, 401);
    assert.equal((await send('execute', { planId: proposal.planId })).status, 400);
    assert.equal(starts, 0);
    return { finalResponse: 'Review the service Plan.' };
  } }) }), '127.0.0.1', {
    home, env: { DOTCODE_MODELS: modelDirectory }, nixRoots: [path.dirname(output)],
    fetchRemote: async url => Response.json(url.includes('/commits/') ? { sha: 'e'.repeat(40) } :
      { tree: [{ path: 'flake.nix', type: 'blob', mode: '100644' }] }),
    run: async (program, args) => {
      if (program === 'gh') return { stdout: '' };
      if (program === 'nix') {
        if (args[0] === 'search') return { stdout: '{}' };
        if (args[0] === 'eval') return { stdout: JSON.stringify({ mainProgram: 'tool', outputName: 'out', outputPath: output }) };
        assert.equal(args[0], 'build');
        await mkdir(path.join(output, 'bin'), { recursive: true });
        await writeFile(path.join(output, 'bin/tool'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        await symlink(output, args[args.indexOf('--out-link') + 1]);
        return { stdout: '' };
      }
      assert.equal(program, 'systemctl', 'chat must not read service logs');
      if (args[1] === 'start') starts++;
      if (args[1] !== 'show') return { stdout: '' };
      const file = path.join(home, '.config/systemd/user', args.at(-1));
      const exists = await stat(file).then(() => true, () => false);
      return { stdout: `LoadState=${exists ? 'loaded' : 'not-found'}\nFragmentPath=${exists ? file : ''}\nDropInPaths=\nActiveState=${starts ? 'active' : 'inactive'}\n` };
    },
  });
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([{ id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl,
    category: 'CLI', categoryLabel: 'CLI', primaryLanguage: '', description: '', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '' }]));
  const act = async body => {
    const plan = await (await send('plan', body)).json();
    assert.ok(plan.id, JSON.stringify(plan));
    const result = await send('execute', { planId: plan.id });
    assert.equal(result.status, 200, await result.text());
  };
  const { candidates } = await (await send('detect', { githubUrl })).json();
  await act({ action: 'install', githubUrl, recipe: candidates[0].recipe });
  const receipts = async () => (await (await fetch(`${origin}/api/installer`)).json()).receipts;
  const [cli] = await receipts();
  await act({ action: 'create-service', componentId: cli.id, args: [] });
  service = (await receipts()).find(item => item.kind === 'service');
  const { services } = await (await fetch(`${origin}/api/installer/services`)).json();
  assert.deepEqual(services.map(status => [status.componentId, status.state]), [[service.id, 'inactive']]);
  const message = 'Attach the vision Model to the service.';
  assert.equal((await post({ message, workspace: [{ kind: 'model', id: '/not-in-inventory.gguf' }] })).status, 404);
  const response = await post({ message, workspace: [{ kind: 'service', id: service.id, label: 'Do not trust the supplied label' },
    { kind: 'model', id: model.path }, { kind: 'model', id: model.path }] });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).plans[0].id, proposal.planId);
  const currentService = async () => (await receipts()).find(item => item.id === service.id);
  assert.deepEqual(await currentService(), service);
  assert.equal((await send('approve', { planId: proposal.planId }, await assistantToken())).status, 200);
  assert.deepEqual((await currentService()).command.slice(1), ['--model', model.path, '--mmproj', model.mmproj.path]);
  assert.equal(starts, 0);
});

test('Card Install hands fresh server-owned context to Codex and only proposes a skill Plan', async t => {
  let clock = Date.parse('2026-11-21T12:00:00Z');
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Skills', categoryLabel: 'Skills',
    description: 'A test skill', primaryLanguage: 'Markdown', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: 'A saved note',
    detection: { source: 'github-detector', checkedAt: new Date(clock).toISOString(), commit: 'a'.repeat(40), badges: ['Skill'], skillPaths: ['old-tool'] } };
  const latest = 'b'.repeat(40);
  const fetches = [];
  let proposal, staleBearer, approval;
  const rpc = async (url, token, method, params) => (await fetch(url, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })).json();
  const { directory, origin, post, externalToken, assistantToken } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async input => {
    const prompt = JSON.parse(input);
    assert.deepEqual(prompt.card, await savedCard());
    assert.equal(prompt.card.id, card.id);
    assert.ok(config.developer_instructions.includes('plan'));
    assert.match(config.developer_instructions, /without.*question|go straight/i);
    if (!fetches.length) {
      assert.deepEqual(prompt.card, card);
      return { finalResponse: 'Choose a skill.' };
    }
    assert.equal(prompt.card.detection.commit, latest);
    assert.deepEqual(prompt.card.detection.skillPaths, ['skills/tool']);
    const { url, enabled_tools } = config.mcp_servers.dotcode;
    const token = staleBearer = env.DOTCODE_MCP_TOKEN;
    const call = async (name, args) => rpc(url, token, 'tools/call', { name, arguments: args });
    const { result: { tools } } = await rpc(url, token, 'tools/list');
    assert.deepEqual(tools.map(tool => tool.name), enabled_tools);
    assert.equal(tools.find(tool => tool.name === 'plan').annotations.readOnlyHint, false);
    for (const name of ['approve', 'execute', 'reject']) assert.equal((await call(name, {})).error.code, -32602);
    for (const [url, subpath] of [['https://github.com/example/other', 'skills/tool'], [githubUrl, 'old-tool']]) {
      const result = await call('plan', { action: 'install', githubUrl: url, subpath });
      assert.equal(result.result.isError, true);
      assert.equal(JSON.parse(result.result.content[0].text).code, 'INVALID_INPUT');
    }
    const plan = await call('plan', { action: 'install', githubUrl, subpath: 'skills/tool' });
    assert.ok(!plan.result.isError, plan.result.content[0].text);
    proposal = JSON.parse(plan.result.content[0].text);
    assert.equal(proposal.status, 'pending');
    assert.equal(proposal.version, latest);
    assert.equal(proposal.link, `${origin}/#plan-${proposal.planId}`);
    approval = await send('/api/installer/approve', { planId: proposal.planId }, token);
    const status = await call('plan_status', { planId: proposal.planId });
    assert.deepEqual(JSON.parse(status.result.content[0].text), proposal);
    return { finalResponse: 'Plan ready for approval.' };
  } }) }), '127.0.0.1', {
    home: '/unused', now: () => clock,
    run: async (program, args) => {
      if (program === 'nix' && args[0] === 'search') throw new Error('Nix discovery unavailable');
      assert.equal(program, 'gh', 'Planning must not check out or install the skill');
      return { stdout: '' };
    },
    fetchRemote: async url => {
      fetches.push(url);
      if (url.includes('/commits/')) return Response.json({ sha: latest });
      if (url.includes('/git/trees/')) return Response.json({ tree: [{ path: 'skills/tool/SKILL.md', type: 'blob', mode: '100644' }] });
      if (url.endsWith('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json({ full_name: card.repo });
    },
  });
  const send = (route, body, token) => fetch(origin + route, { method: 'POST', headers: {
    'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }),
  }, body: JSON.stringify(body) });
  const savedCard = async () => (await (await fetch(origin + '/api/catalog')).json()).items[0];
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
  const install = () => post({ message: 'Prepare an install Plan.', installCardId: card.id, card: { ...card, customNotes: 'Not server owned' } });
  assert.equal((await post({ message: 'Prepare an install Plan.', installCardId: 'not-in-library' })).status, 404);
  assert.equal((await install()).status, 200);
  assert.deepEqual(fetches, []);
  clock += 24 * 60 * 60 * 1000 + 1;
  const response = await install();
  assert.equal(response.status, 200);
  assert.equal(approval.status, 401);
  assert.equal((await response.json()).plans[0].id, proposal.planId);
  assert.equal((await savedCard()).detection.commit, latest);
  assert.equal(fetches.filter(url => url.includes('/commits/')).length, 1);
  assert.equal((await send('/api/installer/execute', { planId: proposal.planId })).status, 400);
  assert.equal((await fetch(origin + '/mcp', { method: 'POST', headers: { authorization: `Bearer ${staleBearer}` } })).status, 401);
  assert.equal((await (await fetch(origin + '/api/installer/plans')).json()).plans[0].id, proposal.planId);
  assert.equal((await send('/api/installer/reject', { planId: proposal.planId }, await assistantToken())).status, 200);
  const status = await rpc(origin + '/mcp', await externalToken(), 'tools/call', { name: 'plan_status', arguments: { planId: proposal.planId } });
  assert.equal(JSON.parse(status.result.content[0].text).status, 'rejected');
  assert.equal((await send('/api/installer/approve', { planId: proposal.planId }, await assistantToken())).status, 400);
  assert.deepEqual(await (await fetch(origin + '/api/installer')).json(), { receipts: [] });
  await assert.rejects(stat(path.join(directory, 'store')), { code: 'ENOENT' });
});

test('Card Install still proposes a skill Plan when optional nixpkgs discovery times out', async t => {
  const clock = Date.parse('2026-11-21T12:00:00Z');
  const commit = 'a'.repeat(40);
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Skills', categoryLabel: 'Skills',
    description: '', primaryLanguage: '', tags: [], defaultInstallCommand: '', customNotes: '', customCommand: '',
    detection: { source: 'github-detector', checkedAt: new Date(clock).toISOString(), commit, badges: ['Skill'], skillPaths: [''] } };
  const clientSignal = AbortSignal.timeout(2000);
  const chat = new AbortController(), lookup = new AbortController();
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (ms === 120000) return chat.signal;
    assert.equal(ms, 5000, 'The optional lookup must leave time for chat to answer');
    return lookup.signal;
  });
  const calls = [];
  const { directory, origin, assistantToken } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async input => {
    assert.deepEqual(JSON.parse(input).card.detection, card.detection, 'A timeout is not a negative nixpkgs match');
    const { result } = await (await fetch(config.mcp_servers.dotcode.url, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plan', arguments: { action: 'install', githubUrl, subpath: '' } } }),
    })).json();
    assert.ok(!result.isError, result.content[0].text);
    return { finalResponse: 'Skill Plan ready.' };
  } }) }), '127.0.0.1', {
    now: () => clock,
    run: async (program, args, { signal }) => {
      calls.push([program, args[0], signal]);
      if (args[0] === 'search') return { stdout: JSON.stringify({ tool: {}, tool2: {} }) };
      // An unbounded lookup exhausts the chat deadline; a bounded one only exhausts its own budget.
      (signal ? lookup : chat).abort(new DOMException('Timed out', 'TimeoutError'));
      (signal ?? chat.signal).throwIfAborted();
    },
  });
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
  const response = await fetch(`${origin}/api/ai/chat`, { method: 'POST', signal: clientSignal,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await assistantToken()}` },
    body: JSON.stringify({ message: 'Install Tool as a skill.', installCardId: card.id }),
  });
  assert.equal(response.status, 200);
  const { reply, plans } = await response.json();
  assert.equal(reply, 'Skill Plan ready.');
  assert.deepEqual(plans.map(({ status, version }) => ({ status, version })), [{ status: 'pending', version: commit }]);
  const lookupSignal = calls[0][2];
  assert.deepEqual(calls, [['nix', 'search', lookupSignal], ['nix', 'eval', lookupSignal]], 'Search and eval share one budget; skip the second eval');
  assert.equal(lookupSignal.reason, lookup.signal.reason);
});

test('Card Install returns 504 and cancels Card preparation while flake evaluation is still pending', async t => {
  const chat = new AbortController();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => ms === 120000 ? chat.signal : timeout(ms));
  const commit = 'a'.repeat(40);
  const evaluation = Promise.withResolvers();
  const finishEvaluation = () => evaluation.resolve({ stdout: JSON.stringify({ mainProgram: 'tool', outputPath: '/nix/store/tool' }) });
  t.after(finishEvaluation);
  let evalSignal;
  const { directory, origin, assistantToken } = await serve(t, () => assert.fail('Do not start Codex after the deadline'), '127.0.0.1', {
    env: { GITHUB_TOKEN: 'fixture' },
    run: (program, args, { signal }) => {
      assert.equal(program, 'nix');
      assert.deepEqual(args.slice(0, 3), ['eval', '--json', `github:example/tool/${commit}#`]);
      evalSignal = signal;
      setImmediate(() => chat.abort(new DOMException('Timed out', 'TimeoutError')));
      // Keep the lookup pending even after cancellation, as a child process can take time to stop.
      return evaluation.promise;
    },
    fetchRemote: async url => {
      if (url.includes('/commits/')) return Response.json({ sha: commit });
      if (url.includes('/git/trees/')) return Response.json({ tree: [{ path: 'flake.nix', type: 'blob', mode: '100644' }] });
      if (url.endsWith('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json({});
    },
  });
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Skills', categoryLabel: 'Skills',
    description: '', primaryLanguage: '', tags: [], defaultInstallCommand: '', customNotes: '', customCommand: '' };
  const catalog = path.join(directory, 'catalog.json');
  await writeFile(catalog, JSON.stringify([card]));
  const body = { message: 'Install Tool.', installCardId: card.id };
  const response = await fetch(`${origin}/api/ai/chat`, { method: 'POST', signal: timeout(2000),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await assistantToken()}` }, body: JSON.stringify(body),
  });
  assert.equal(response.status, 504);
  assert.match((await response.json()).error, /Preparing the Card for Install took too long/);
  assert.equal(evalSignal?.aborted, true);
  const busy = await fetch(`${origin}/api/installer`);
  assert.equal(busy.status, 409, 'Keep the installer lock until preparation unwinds');
  finishEvaluation();
  assert.equal((await fetch(`${origin}/api/installer`)).status, 200, 'Release the installer lock after cancellation');
  assert.deepEqual(JSON.parse(await readFile(catalog, 'utf8')), [card], 'Do not save the late Detector result');
});

for (const tool of ['detect', 'plan']) {
  test(`Card Install cancels scoped CLI ${tool} on deadline without publishing a Plan`, { timeout: 5000 }, async t => {
    const chat = new AbortController();
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, 'timeout', ms => ms === 120000 ? chat.signal : timeout(ms));
    const clock = Date.parse('2026-11-21T12:00:00Z');
    const commit = 'a'.repeat(40);
    const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Tools', categoryLabel: 'Tools',
      description: '', primaryLanguage: '', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '',
      detection: { source: 'github-detector', checkedAt: new Date(clock).toISOString(), commit, badges: ['Nix flake'], skillPaths: [] } };
    const metadata = { stdout: JSON.stringify({ mainProgram: 'tool', outputName: 'out', outputPath: '/nix/store/tool' }) };
    const evaluation = Promise.withResolvers();
    const finish = () => evaluation.resolve(metadata);
    t.after(finish);
    let call, evalSignal;
    let evals = 0;
    const { directory, origin, post } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: (_input, { signal }) => {
      const recipe = { backend: 'nix', source: { githubUrl, type: 'flake', attribute: '', ref: 'HEAD', subpath: '' } };
      call = fetch(config.mcp_servers.dotcode.url, { method: 'POST', signal: timeout(2000),
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: tool, arguments: tool === 'plan' ? { action: 'install', githubUrl, recipe } : { githubUrl },
        } }),
      });
      call.catch(() => {});
      // The SDK stops waiting on abort; the already accepted MCP request can still be unwinding.
      return once(signal, 'abort').then(() => signal.throwIfAborted());
    } }) }), '127.0.0.1', {
      now: () => clock, env: { GITHUB_TOKEN: 'fixture' }, home: '/unused', searchPath: '',
      run: async (program, args, { signal }) => {
        assert.equal(program, 'nix');
        if (args[0] === 'search') return { stdout: '{}' };
        assert.equal(args[0], 'eval');
        if (++evals === 1 && tool === 'plan') return metadata; // Detector revalidates the selected Recipe.
        evalSignal = signal;
        setImmediate(() => chat.abort(new DOMException('Timed out', 'TimeoutError')));
        return evaluation.promise; // Even a runner that returns data after expiry must not publish it.
      },
      fetchRemote: async url => {
        if (url.includes('/commits/')) return Response.json({ sha: commit });
        if (url.includes('/git/trees/')) return Response.json({ tree: [{ path: 'flake.nix', type: 'blob', mode: '100644' }] });
        return Response.json({});
      },
    });
    await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
    assert.equal((await post({ message: 'Install Tool.', installCardId: card.id })).status, 504);
    assert.equal((await fetch(`${origin}/api/installer`)).status, 409, 'Hold the lock until evaluation unwinds');
    finish();
    const { result } = await (await call).json();
    const plans = await fetch(`${origin}/api/installer/plans`);
    assert.equal(plans.status, 200, 'Release the installer lock after cancellation');
    assert.deepEqual((await plans.json()).plans, [], 'Do not publish a Plan from an expired turn');
    assert.equal(evalSignal?.reason, chat.signal.reason);
    assert.equal(result.isError, true);
  });
}

test('Card Install of a Nix CLI plans the detected Recipe over MCP and approval adds the Receipt to the Card', async t => {
  const clock = Date.parse('2026-11-21T12:00:00Z');
  const commit = 'c'.repeat(40);
  const nextCommit = 'd'.repeat(40);
  let head = commit;
  const commitRefs = [];
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-chat-nix-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const output = path.join(root, 'nix-store/tool-1.0');
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Developer tools', categoryLabel: 'Developer tools',
    description: 'A CLI', primaryLanguage: 'Rust', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '',
    detection: { source: 'github-detector', checkedAt: new Date(clock).toISOString(), commit, badges: ['Nix flake'], skillPaths: [] } };
  let proposal;
  const { directory, origin, post, assistantToken } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async () => {
    assert.match(config.developer_instructions, /run detect.*Nix flake/);
    const { url } = config.mcp_servers.dotcode;
    const call = async (name, args) => {
      const { result } = await (await fetch(url, { method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const { candidates: [{ recipe }], version } = await call('detect', { githubUrl });
    assert.equal(version, commit);
    head = nextCommit; // HEAD moves after the Assistant receives its Detector evidence.
    proposal = await call('plan', { action: 'install', githubUrl, recipe });
    assert.equal(proposal.version, version);
    return { finalResponse: 'Plan ready for approval.' };
  } }) }), '127.0.0.1', {
    home, now: () => clock, searchPath: path.join(home, '.local/bin'),
    run: async (program, args) => {
      if (program === 'gh') return { stdout: '' };
      assert.equal(program, 'nix');
      if (args[0] === 'search') return { stdout: '{}' };
      if (args[0] === 'eval') return { stdout: JSON.stringify({ mainProgram: 'tool', pname: 'tool', outputName: 'out', outputPath: output }) };
      assert.equal(args[0], 'build');
      await mkdir(path.join(output, 'bin'), { recursive: true });
      await writeFile(path.join(output, 'bin/tool'), '#!/bin/sh\n', { mode: 0o755 });
      await symlink(output, args[args.indexOf('--out-link') + 1]);
      return { stdout: '' };
    },
    fetchRemote: async url => {
      if (url.includes('/commits/')) {
        const ref = new URL(url).pathname.split('/').at(-1);
        commitRefs.push(ref);
        return Response.json({ sha: ref === 'HEAD' ? head : ref });
      }
      if (url.includes('/git/trees/')) return Response.json({ tree: [{ path: 'flake.nix', type: 'blob', mode: '100644' }] });
      if (url.endsWith('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json({ full_name: card.repo });
    },
  });
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
  const response = await post({ message: 'Install Tool.', installCardId: card.id });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).plans[0].id, proposal.planId);
  assert.equal(proposal.description, `Install CLI tool from the ${githubUrl} flake as ${path.join(home, '.local/bin/tool')}.`);
  assert.ok(commitRefs.length > 0 && commitRefs.every(ref => ref === commit), 'Scoped detection and planning must not resolve HEAD again');
  assert.deepEqual(await (await fetch(origin + '/api/installer')).json(), { receipts: [] });
  const approval = await fetch(origin + '/api/installer/approve', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${await assistantToken()}` }, body: JSON.stringify({ planId: proposal.planId }) });
  assert.equal(approval.status, 200);
  const { receipts: [receipt] } = await (await fetch(origin + '/api/installer')).json();
  assert.deepEqual([receipt.kind, receipt.name, receipt.version, receipt.status], ['cli', 'tool', commit, 'enabled']);
  assert.match(await readFile(receipt.activations.cli.path, 'utf8'), /managed-by: dotcode/);
});

test('Card Install refreshes imported and older unverified detection before planning', async t => {
  const clock = Date.parse('2026-11-21T12:00:00Z');
  const previous = 'a'.repeat(40), current = 'b'.repeat(40);
  const fixture = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Tools', categoryLabel: 'Tools',
    description: '', primaryLanguage: '', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: 'Keep this note',
    detection: { checkedAt: new Date(clock).toISOString(), commit: previous, badges: ['AppImage', 'Nix flake'], skillPaths: [] } };
  const refs = [];
  let releaseChecks = 0;
  const { directory, origin, post } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async input => {
    const card = JSON.parse(input).card;
    assert.equal(card.customNotes, fixture.customNotes);
    assert.equal(card.detection.commit, current);
    assert.deepEqual(card.detection.badges, ['Nix flake']);
    const { url } = config.mcp_servers.dotcode;
    const call = async (name, args) => {
      const { result } = await (await fetch(url, { method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const { candidates: [{ recipe }] } = await call('detect', { githubUrl });
    await call('plan', { action: 'install', githubUrl, recipe });
    return { finalResponse: 'Plan ready.' };
  } }) }), '127.0.0.1', {
    home: '/unused', searchPath: '', now: () => clock,
    run: async (program, args) => ({ stdout: program === 'gh' ? '' : args[0] === 'search' ? '{}' :
      JSON.stringify({ mainProgram: 'tool', outputName: 'out', outputPath: '/nix/store/tool' }) }),
    fetchRemote: async url => {
      const { pathname } = new URL(url);
      if (pathname.includes('/commits/')) {
        const ref = pathname.split('/').at(-1);
        refs.push(ref);
        return Response.json({ sha: ref === 'HEAD' ? current : ref });
      }
      if (pathname.includes('/git/trees/')) return Response.json({ tree: [{ path: 'flake.nix', type: 'blob', mode: '100644' }] });
      if (pathname.endsWith('/releases/latest')) { releaseChecks++; return new Response(null, { status: 404 }); }
      return Response.json({ full_name: fixture.repo });
    },
  });
  const imported = await fetch(origin + '/api/catalog', { method: 'PUT',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ items: [{ ...fixture, detection: { ...fixture.detection, source: 'github-detector' } }] }) });
  assert.equal(imported.status, 200);
  assert.equal((await (await fetch(origin + '/api/catalog')).json()).items[0].detection, undefined);
  const start = () => post({ message: 'Install Tool.', installCardId: fixture.id });
  for (const legacy of [false, true]) {
    if (legacy) await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([fixture]));
    refs.length = 0;
    releaseChecks = 0;
    const response = await start();
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.plans[0].version, current);
    assert.deepEqual(refs, ['HEAD', current, current]);
    assert.equal(releaseChecks, 1);
    const { items: [saved] } = await (await fetch(origin + '/api/catalog')).json();
    assert.equal(saved.detection.commit, current);
    assert.deepEqual(saved.detection.badges, ['Nix flake']);
  }
});

test('an in-flight Card Install cannot plan after the Library refreshes its Detector evidence', async t => {
  const oldCommit = 'a'.repeat(40), newCommit = 'b'.repeat(40);
  let head = oldCommit, replay;
  const send = (url, body, token) => fetch(url, { method: 'POST', headers: {
    'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }),
  }, body: JSON.stringify(body) });
  const { origin, post } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async input => {
    assert.equal(JSON.parse(input).card.detection.commit, oldCommit);
    const { url } = config.mcp_servers.dotcode;
    const call = async (name, args) => (await (await send(url, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args },
    }, env.DOTCODE_MCP_TOKEN)).json()).result;
    const detected = await call('detect', { githubUrl });
    assert.ok(!detected.isError, detected.content[0].text);
    const { candidates: [{ recipe }], version } = JSON.parse(detected.content[0].text);
    assert.equal(version, oldCommit);
    head = newCommit;
    const { results: [{ detection }] } = await (await fetch(`${origin}/api/installer/search?q=example/tool`)).json();
    const refreshed = await send(origin + '/api/catalog/cards', { githubUrl, refreshDetection: detection });
    assert.equal(refreshed.status, 200);
    assert.equal((await refreshed.json()).item.detection.commit, newCommit);
    replay = await call('plan', { action: 'install', githubUrl, recipe });
    return { finalResponse: 'Install turn finished.' };
  } }) }), '127.0.0.1', {
    home: '/unused', searchPath: '',
    run: async (program, args) => ({ stdout: program === 'gh' ? '' : args[0] === 'search' ? '{}' :
      JSON.stringify({ mainProgram: 'tool', outputName: 'out', outputPath: '/nix/store/tool' }) }),
    fetchRemote: async url => {
      const { pathname } = new URL(url);
      if (pathname.includes('/commits/')) {
        const ref = pathname.split('/').at(-1);
        return Response.json({ sha: ref === 'HEAD' ? head : ref });
      }
      if (pathname.includes('/git/trees/')) return Response.json({ tree: [{ path: 'flake.nix', type: 'blob', mode: '100644' }] });
      if (pathname.endsWith('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json({ full_name: 'example/tool' });
    },
  });
  const added = await send(origin + '/api/catalog/cards', { githubUrl });
  assert.equal(added.status, 201);
  const { item: card } = await added.json();
  const response = await post({ message: 'Install Tool.', installCardId: card.id });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(replay.isError, true);
  assert.equal(JSON.parse(replay.content[0].text).code, 'CONFLICT');
  assert.deepEqual(result.plans, []);
  assert.deepEqual(await (await fetch(origin + '/api/installer/plans')).json(), { plans: [] });
});

test('Card Install offers an AppImage and a matching nixpkgs CLI without confusing their Recipes', async t => {
  const commit = 'c'.repeat(40), nixpkgsCommit = 'e'.repeat(40);
  const requests = [];
  let detected;
  let kind = 'cli';
  const { origin, post } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async () => {
    const { url } = config.mcp_servers.dotcode;
    const call = async (name, args) => {
      const { result } = await (await fetch(url, { method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    detected = await call('detect', { githubUrl });
    await call('plan', { action: 'install', githubUrl, recipe: detected.candidates.find(candidate => candidate.kind === kind).recipe });
    return { finalResponse: 'Plan ready for approval.' };
  } }) }), '127.0.0.1', {
    home: '/unused', searchPath: '',
    run: async (program, args) => {
      if (program === 'gh') return { stdout: '' };
      assert.equal(program, 'nix');
      if (args[0] === 'search') return { stdout: JSON.stringify({ 'legacyPackages.x86_64-linux.tool': {} }) };
      if (args[0] === 'flake') return { stdout: JSON.stringify({ locked: { rev: nixpkgsCommit } }) };
      assert.equal(args[0], 'eval', 'Planning must not build or install');
      return { stdout: JSON.stringify({ homepage: githubUrl, mainProgram: 'tool', outputName: 'out', outputPath: '/nix/store/tool' }) };
    },
    fetchRemote: async url => {
      const { pathname } = new URL(url);
      requests.push(pathname);
      if (pathname.includes('/commits/')) return Response.json({ sha: commit });
      if (pathname.includes('/git/trees/')) return Response.json({ tree: [{ path: 'package.json', type: 'blob', mode: '100644' }] });
      if (pathname.endsWith('/package.json')) return Response.json({ content: Buffer.from(JSON.stringify({ name: 'tool', exports: './index.js' })).toString('base64') });
      if (pathname.endsWith('/releases/latest') || pathname.endsWith('/releases/tags/v1.0.0')) return Response.json({ tag_name: 'v1.0.0', assets: [{ name: 'tool.AppImage', size: 3 }] });
      return Response.json({ full_name: 'example/tool', name: 'Tool' });
    },
  });
  const added = await fetch(origin + '/api/catalog/cards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ githubUrl }) });
  assert.equal(added.status, 201);
  const { item: card } = await added.json();
  assert.deepEqual(card.detection.badges, ['AppImage']);
  requests.length = 0;
  const response = await post({ message: 'Install the Tool CLI from nixpkgs.', installCardId: card.id });
  const result = await response.json();
  assert.equal(detected?.version, commit);
  assert.deepEqual(detected.candidates.map(candidate => candidate.kind), ['desktop-app', 'cli']);
  assert.equal(response.status, 200, JSON.stringify(result));
  const [plan] = result.plans;
  assert.equal(plan.status, 'pending');
  assert.equal(plan.version, nixpkgsCommit);
  assert.match(plan.description, /nixpkgs#tool/);
  assert.deepEqual(requests.filter(url => url.includes('/commits/')), Array(2).fill(`/repos/example/tool/commits/${commit}`));
  assert.deepEqual(requests.filter(url => url.includes('/releases/')), Array(2).fill('/repos/example/tool/releases/tags/v1.0.0'));

  kind = 'desktop-app';
  const desktop = await post({ message: 'Install the Tool AppImage.', installCardId: card.id });
  const desktopResult = await desktop.json();
  assert.equal(desktop.status, 200, JSON.stringify(desktopResult));
  assert.match(desktopResult.plans[0].description, /AppImage.*unverified/);
  assert.ok(!requests.some(url => url.includes('/releases/download/')));
  assert.deepEqual(await (await fetch(origin + '/api/installer')).json(), { receipts: [] });
});

async function launcherRepairFixture(t) {
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-launcher-chat-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const runtime = path.join(home, 'nix-store/appimage-run');
  const requests = [];
  const { origin, post, assistantToken } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async () => {
    const call = async (name, args) => (await (await fetch(config.mcp_servers.dotcode.url, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;
    const { receipts } = JSON.parse((await call('list_components', {})).content[0].text);
    const app = receipts.find(item => item.kind === 'desktop-app');
    const result = await call('plan', { action: 'repair', componentId: app.id });
    if (result.isError) return { finalResponse: JSON.parse(result.content[0].text).message };
    return { finalResponse: 'Review the launcher repair Plan.' };
  } }) }), '127.0.0.1', {
    home, searchPath: '', nixRoots: [path.dirname(runtime)],
    fetchRemote: async url => {
      const { pathname } = new URL(url);
      requests.push(pathname);
      if (pathname.includes('/commits/')) return Response.json({ sha: 'a'.repeat(40) });
      if (pathname.includes('/git/trees/')) return Response.json({ tree: [] });
      if (pathname.includes('/releases/download/')) return new Response('abc');
      if (pathname.includes('/releases/')) return Response.json({ tag_name: 'v1.0.0', assets: [{ name: 'tool.AppImage', size: 3 }] });
      return Response.json({ full_name: 'example/tool', name: 'Tool' });
    },
    run: async (program, args) => {
      if (program === 'gh' || args[0] === 'search') return { stdout: '{}' };
      assert.equal(program, 'nix');
      assert.equal(args[0], 'build');
      requests.push('build appimage-run');
      await mkdir(path.join(runtime, 'bin'), { recursive: true });
      await writeFile(path.join(runtime, 'bin/appimage-run'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      await symlink(runtime, args[args.indexOf('--out-link') + 1]);
      return { stdout: '' };
    },
  });
  const send = (route, body, token) => fetch(`${origin}/api/${route}`, { method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });
  const act = async body => {
    const plan = await (await send('installer/plan', body)).json();
    assert.ok(plan.id, JSON.stringify(plan));
    const response = await send('installer/execute', { planId: plan.id });
    assert.equal(response.status, 200, await response.text());
  };
  const receipts = async () => (await (await fetch(`${origin}/api/installer`)).json()).receipts;
  assert.equal((await send('catalog/cards', { githubUrl })).status, 201);
  const { candidates } = await (await send('installer/detect', { githubUrl })).json();
  await act({ action: 'install', githubUrl, recipe: candidates.find(item => item.kind === 'desktop-app').recipe });
  const [receipt] = await receipts();
  return { post, send, assistantToken, act, receipts, receipt, requests };
}

test('chat approval repairs a missing AppImage launcher in place and uninstall removes it', async t => {
  const { post, send, assistantToken, act, receipts, receipt, requests } = await launcherRepairFixture(t);
  const { launcher } = receipt.activations;
  const entry = await readFile(launcher.path, 'utf8');
  await rm(launcher.path);
  assert.equal((await receipts())[0].status, 'disabled');
  requests.length = 0;

  const chat = await post({ message: 'Repair the missing Tool launcher.' });
  const result = await chat.json();
  assert.equal(chat.status, 200, JSON.stringify(result));
  assert.equal(result.plans?.length, 1, JSON.stringify(result));
  const [plan] = result.plans;
  assert.equal(plan.componentId, receipt.id);
  assert.match(plan.description, /launcher/i);
  assert.equal(plan.status, 'pending');
  await assert.rejects(stat(launcher.path), { code: 'ENOENT' });
  assert.equal((await send('installer/execute', { planId: plan.id })).status, 400);
  const approved = await send('installer/approve', { planId: plan.id }, await assistantToken());
  assert.equal(approved.status, 200, await approved.text());
  assert.deepEqual(await receipts(), [receipt]);
  assert.equal(await readFile(launcher.path, 'utf8'), entry);
  assert.equal(await readFile(path.join(receipt.storePath, 'app.AppImage'), 'utf8'), 'abc');
  assert.deepEqual(requests, []);

  await act({ action: 'uninstall', componentId: receipt.id });
  await assert.rejects(stat(launcher.path), { code: 'ENOENT' });
  assert.deepEqual(await receipts(), []);
});

test('launcher repair reports conflicts at proposal and approval without changing the user’s launcher', async t => {
  const { post, send, assistantToken, receipts, receipt, requests } = await launcherRepairFixture(t);
  const { path: launcher } = receipt.activations.launcher;
  const userEntry = '[Desktop Entry]\nType=Application\nName=User launcher\nExec=/bin/true\n';
  await writeFile(launcher, userEntry);
  requests.length = 0;
  const ask = async () => {
    const response = await post({ message: 'Repair the missing Tool launcher.' });
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    return result;
  };
  const blocked = await ask();
  assert.match(blocked.reply, /Path is not owned/);
  assert.ok(blocked.reply.includes(launcher));
  assert.equal(blocked.plans, undefined);
  assert.equal(await readFile(launcher, 'utf8'), userEntry);

  await rm(launcher);
  const { plans: [plan] } = await ask();
  await writeFile(launcher, userEntry, { flag: 'wx' });
  const approval = await send('installer/approve', { planId: plan.id }, await assistantToken());
  assert.equal(approval.status, 409);
  const conflict = await approval.json();
  assert.equal(conflict.code, 'CONFLICT');
  assert.ok(conflict.error.includes(launcher));
  assert.equal(await readFile(launcher, 'utf8'), userEntry);
  assert.equal((await receipts())[0].status, 'conflict');
  assert.deepEqual(requests, []);
});

test('Card chat can propose a pinned MCP registration for the chosen agent without installing it', async t => {
  const pkg = { name: 'tool', version: '1.2.3', bin: 'server.js', repository: githubUrl, dist: { tarball: 'https://registry.npmjs.org/tool/-/tool-1.2.3.tgz' } };
  const { origin, post } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async () => {
    const call = async (name, args) => {
      const { result } = await (await fetch(config.mcp_servers.dotcode.url, { method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json();
      return result;
    };
    const detected = await call('detect', { githubUrl });
    const { candidates } = JSON.parse(detected.content[0].text);
    const recipe = candidates.find(candidate => candidate.kind === 'mcp').recipe;
    const plan = { action: 'install', githubUrl, recipe };
    assert.equal(JSON.parse((await call('plan', plan)).content[0].text).code, 'INVALID_INPUT');
    const result = await call('plan', { ...plan, agent: 'codex' });
    assert.ok(!result.isError, result.content[0].text);
    return { finalResponse: 'Plan ready for approval.' };
  } }) }), '127.0.0.1', {
    home: '/unused', searchPath: '', env: { GITHUB_TOKEN: 'test-token' },
    run: async (program, args) => {
      assert.deepEqual([program, args[0]], ['nix', 'search'], 'Planning does not invoke builds or agent writes');
      return { stdout: '{}' };
    },
    fetchRemote: async url => {
      const { hostname, pathname } = new URL(url);
      if (hostname === 'registry.npmjs.org') return Response.json(pkg);
      if (pathname.includes('/commits/')) return Response.json({ sha: 'c'.repeat(40) });
      if (pathname.includes('/git/trees/')) return Response.json({ tree: ['package.json', 'server.js'].map(path => ({ path, type: 'blob', mode: '100644' })) });
      if (pathname.endsWith('/package.json')) return Response.json({ content: Buffer.from(JSON.stringify(pkg)).toString('base64') });
      if (pathname.endsWith('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json({ full_name: 'example/tool', name: 'Tool', topics: ['mcp-server'] });
    },
  });
  const added = await fetch(origin + '/api/catalog/cards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ githubUrl }) });
  assert.equal(added.status, 201);
  const { item: card } = await added.json();
  const response = await post({ message: 'Install the Tool MCP server for Codex.', installCardId: card.id });
  const result = await response.json();
  assert.equal(response.status, 200, JSON.stringify(result));
  assert.equal(result.plans[0]?.status, 'pending');
  assert.match(result.plans[0]?.description, /tool@1\.2\.3.*Codex.*nodejs/);
  assert.deepEqual(await (await fetch(origin + '/api/installer')).json(), { receipts: [] });
});

test('Install guidance makes the user’s selected CLI Recipe override Detector rank', async () => {
  await answerChat({ message: 'Use nixpkgs', githubUrl, card: { githubUrl }, history: [
    { role: 'assistant', text: 'Use the repository flake or nixpkgs?' },
  ], mcpUrl: 'http://127.0.0.1/mcp', token: 'fixture-token', tools: ['detect', 'plan'], createCodex: ({ config }) => ({
    startThread: () => ({ run: async () => {
      assert.match(config.developer_instructions, /Use the candidate the user chose, even if it is lower-ranked\./);
      assert.match(config.developer_instructions, /Use the top-ranked candidate only as a default/);
      return { finalResponse: 'Plan ready for approval.' };
    } }),
  }) });
});

test('an unclear Install asks with choices, and the answer finalizes a Plan in the same Card context', async t => {
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Skills', categoryLabel: 'Skills',
    description: '', primaryLanguage: 'Markdown', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '',
    detection: { source: 'github-detector', checkedAt: new Date().toISOString(), commit: 'a'.repeat(40), badges: ['Skill'], skillPaths: ['skills/review', 'skills/lint'] } };
  const choices = [{ label: 'Review', description: 'Reviews diffs before merge.' }, { label: 'Lint', description: 'Fixes style on save.' }];
  const turns = [];
  const { directory, post } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async (input, { outputSchema }) => {
    const prompt = JSON.parse(input);
    turns.push(prompt);
    assert.deepEqual(prompt.card, card, 'every turn carries the same Card');
    assert.match(config.developer_instructions, /multiple.*not.*reason to ask|not ask.*only because/i);
    assert.deepEqual(outputSchema.required, ['reply', 'choices']);
    if (turns.length === 1) return { finalResponse: JSON.stringify({ reply: 'Which skill do you need?', choices }) };
    const { url, enabled_tools } = config.mcp_servers.dotcode;
    assert.ok(enabled_tools.includes('plan') && !enabled_tools.some(name => /approve|install|execute/.test(name)));
    const { result } = await (await fetch(url, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plan', arguments: { action: 'install', githubUrl, subpath: 'skills/review' } } }),
    })).json();
    assert.ok(!result.isError, result.content[0].text);
    return { finalResponse: JSON.stringify({ reply: 'Plan ready for your approval.', choices: [] }) };
  } }) }), '127.0.0.1', { run: async () => { throw new Error('Answering must not install'); } });
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
  const asked = await post({ message: 'Install Tool.', installCardId: card.id });
  assert.equal(asked.status, 200);
  assert.deepEqual(await asked.json(), { reply: 'Which skill do you need?', choices, plans: [] });
  for (const answer of ['Review', 'the one that reviews diffs']) {
    const response = await post({ message: answer, installCardId: card.id, history: [
      { role: 'user', text: 'Install Tool.' }, { role: 'assistant', text: 'Which skill do you need?' }] });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.reply, 'Plan ready for your approval.');
    assert.equal(body.choices, undefined);
    assert.equal(body.plans.length, 1);
    assert.equal(body.plans[0].status, 'pending');
  }
  assert.equal(turns[1].message, 'Review');
  assert.equal(turns[1].history.at(-1).text, 'Which skill do you need?');
  await assert.rejects(stat(path.join(directory, 'store')), { code: 'ENOENT' });
});

test('a two-skill Card lets chat propose one or both skills in one Plan without Nix', async t => {
  const demo = await mkdtemp(path.join(tmpdir(), 'dotcode-two-skills-'));
  t.after(() => rm(demo, { recursive: true, force: true }));
  const command = promisify(execFile);
  const git = args => command('git', args, { cwd: demo });
  const skillPaths = ['skills/review', 'skills/lint'];
  await git(['init']);
  for (const subpath of skillPaths) {
    await mkdir(path.join(demo, subpath), { recursive: true });
    await writeFile(path.join(demo, subpath, 'SKILL.md'), `# ${subpath}\n`);
  }
  await git(['add', '.']);
  await git(['-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-m', 'Two demo skills']);
  const commit = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Skills', categoryLabel: 'Skills',
    description: '', primaryLanguage: 'Markdown', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '',
    detection: { source: 'github-detector', checkedAt: new Date().toISOString(), commit, badges: ['Skill'], skillPaths, nixpkgsCli: false } };
  const choices = [{ label: 'Review only', description: 'Install Review.' }, { label: 'Lint only', description: 'Install Lint.' },
    { label: 'Both skills', description: 'Install Review and Lint.' }];
  let failLintCheckout = false;
  const { directory, origin, post, assistantToken } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async input => {
    const { message } = JSON.parse(input);
    if (message === 'Install Tool.') return { finalResponse: JSON.stringify({ reply: 'Which skills?', choices }) };
    const selections = { 'Review only': ['skills/review'], 'Both skills': skillPaths,
      'Duplicate review': ['skills/review', 'skills/review'], 'Unknown skill': ['skills/review', 'skills/missing'] };
    const { result } = await (await fetch(config.mcp_servers.dotcode.url, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'plan', arguments: {
        action: 'install', githubUrl, subpaths: selections[message],
      } } }),
    })).json();
    return { finalResponse: result.isError ? result.content[0].text : 'Plan ready for approval.' };
  } }) }), '127.0.0.1', {
    home: path.join(demo, 'user-home'),
    run: (program, args, options) => {
      assert.equal(program, 'git', 'Skill planning and installation do not need Nix');
      if (failLintCheckout && args.includes('/skills/lint/')) throw new Error('Lint checkout failed');
      return command(program, args.includes('remote') ? [...args.slice(0, -1), demo] : args, options);
    },
  });
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
  const chat = async message => {
    const response = await post({ message, installCardId: card.id });
    assert.equal(response.status, 200);
    return response.json();
  };
  const installer = `${origin}/api/installer`;
  const send = async (route, body, status = 200) => {
    const response = await fetch(`${installer}/${route}`, { method: 'POST', headers: {
      'content-type': 'application/json', authorization: `Bearer ${await assistantToken()}`,
    }, body: JSON.stringify(body) });
    assert.equal(response.status, status, await response.clone().text());
    return response.json();
  };
  const receipts = async () => (await (await fetch(installer)).json()).receipts;
  assert.deepEqual(await chat('Install Tool.'), { reply: 'Which skills?', choices, plans: [] });
  const single = await chat('Review only');
  assert.equal(single.plans.length, 1, single.reply);
  assert.match(single.plans[0].description, /skills\/review/);
  assert.doesNotMatch(single.plans[0].description, /\blint\b/);
  await send('approve', { planId: single.plans[0].id });
  const onlyReview = await receipts();
  assert.deepEqual(onlyReview.map(receipt => receipt.name), ['review']);
  await send('execute', { planId: (await send('plan', { action: 'uninstall', componentId: onlyReview[0].id })).id });
  for (const answer of ['Duplicate review', 'Unknown skill']) {
    const rejected = await chat(answer);
    assert.match(rejected.reply, /INVALID_INPUT/);
    assert.deepEqual(rejected.plans, []);
  }
  const both = await chat('Both skills');
  assert.equal(both.plans.length, 1, both.reply);
  assert.match(both.plans[0].description, /skills\/review/);
  assert.match(both.plans[0].description, /skills\/lint/);
  assert.deepEqual(await receipts(), []);
  failLintCheckout = true;
  assert.match((await send('approve', { planId: both.plans[0].id }, 400)).error, /Lint checkout failed/);
  assert.deepEqual(await receipts(), []);
  await assert.rejects(stat(path.join(demo, 'user-home/.agents/skills/review')), { code: 'ENOENT' });
  failLintCheckout = false;
  // Retrying the same selection also proves no Store path or Activation was left behind.
  const retry = await chat('Both skills');
  assert.equal(retry.plans.length, 1, retry.reply);
  await send('approve', { planId: retry.plans[0].id });
  const installed = await receipts();
  assert.deepEqual(installed.map(receipt => receipt.name).sort(), ['lint', 'review']);
  const review = installed.find(receipt => receipt.name === 'review');
  const lint = installed.find(receipt => receipt.name === 'lint');
  assert.notEqual(review.id, lint.id);
  assert.notEqual(review.storePath, lint.storePath);
  for (const receipt of installed) {
    assert.equal(receipt.version, commit);
    assert.equal(receipt.status, 'enabled');
    assert.equal(await readFile(path.join(receipt.activations.codex.path, 'SKILL.md'), 'utf8'), `# skills/${receipt.name}\n`);
  }
  const manageReview = async (action, agent) => {
    const plan = await send('plan', { action, componentId: review.id, agent });
    await send('execute', { planId: plan.id });
    const current = await receipts();
    assert.deepEqual(current.find(receipt => receipt.id === lint.id), lint);
    return current.find(receipt => receipt.id === review.id);
  };
  const disabled = await manageReview('disable', 'codex');
  assert.equal(disabled.activations.codex.enabled, false);
  assert.equal(disabled.activations.claude.enabled, true);
  assert.equal((await manageReview('enable', 'codex')).activations.codex.enabled, true);
  assert.equal(await manageReview('uninstall'), undefined);
  assert.deepEqual(await receipts(), [lint]);
  assert.deepEqual((await (await fetch(origin + '/api/catalog')).json()).items, [card]);
});

test('an external MCP Plan saves the refreshed Detector result and links to the running UI', async t => {
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Skills', categoryLabel: 'Skills',
    description: '', primaryLanguage: 'Markdown', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '',
    detection: { checkedAt: '2020-01-01T00:00:00.000Z', commit: 'a'.repeat(40), badges: ['Skill'], skillPaths: ['old-tool'] } };
  const latest = 'b'.repeat(40);
  const { directory, origin, externalToken } = await serve(t, undefined, '127.0.0.1', {
    home: '/unused', run: async () => ({ stdout: '' }),
    fetchRemote: async url => {
      if (url.includes('/commits/')) return Response.json({ sha: latest });
      if (url.includes('/git/trees/')) return Response.json({ tree: [{ path: 'skills/tool/SKILL.md', type: 'blob', mode: '100644' }] });
      if (url.endsWith('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json({ full_name: card.repo });
    },
  });
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
  const call = async (name, args) => {
    const { result } = await (await fetch(origin + '/mcp', { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${await externalToken()}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })).json();
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const proposal = await call('plan', { action: 'install', githubUrl, subpath: 'skills/tool' });
  assert.equal(proposal.link, `${origin}/#plan-${proposal.planId}`);
  assert.equal((await call('plan_status', { planId: proposal.planId })).link, proposal.link);
  const [saved] = (await (await fetch(origin + '/api/catalog')).json()).items;
  assert.equal(saved.detection.commit, latest);
  assert.deepEqual(saved.detection.skillPaths, ['skills/tool']);
});

test('Card Install proposes the requested compatible release variant without asking or approving', async t => {
  const commit = 'b'.repeat(40);
  let head = commit;
  let pinned = commit;
  const releaseRequests = [];
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Developer tools', categoryLabel: 'Developer tools',
    description: '', primaryLanguage: 'JavaScript', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '',
    detection: { checkedAt: new Date().toISOString(), commit: 'a'.repeat(40), badges: ['npm CLI', 'Nix flake'], skillPaths: [] } };
  let proposal, builds = 0;
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-cli-home-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const output = path.join(home, 'nix-output');
  await mkdir(output);
  const { directory, origin, post, assistantToken } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async input => {
    assert.equal(JSON.parse(input).card.detection.commit, commit);
    head = 'c'.repeat(40); // Subsequent detection must use the Card's evidence, not the new HEAD.
    assert.match(config.developer_instructions, /prefer mise/i);
    assert.match(config.developer_instructions, /variants of the same Component/i);
    assert.match(config.developer_instructions, /default to the compatible CPU variant/i);
    assert.match(config.developer_instructions, /do not default to a prerelease/i);
    assert.match(config.developer_instructions, /ask only if.*user preference/i);
    const call = async (name, args) => {
      const { result } = await (await fetch(config.mcp_servers.dotcode.url, { method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${env.DOTCODE_MCP_TOKEN}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      })).json();
      return { ...result, value: JSON.parse(result.content[0].text) };
    };
    const { value: { candidates, excludedAssets } } = await call('detect', { githubUrl });
    assert.deepEqual(candidates.map(({ recipe }) => [recipe.backend, recipe.source.type, recipe.variant]),
      [['mise', 'npm', undefined], ['mise', 'github', 'cpu'], ['mise', 'github', 'vulkan'], ['nix', 'nixpkgs', undefined]]);
    assert.match(excludedAssets[0].reason, /ROCm/);
    assert.equal(candidates[2].recipe.version, 'v1.2.3');
    const request = { action: 'install', githubUrl, recipe: candidates[2].recipe };
    assert.ok((await call('plan', { ...request, recipe: { ...request.recipe, version: '9.9.9' } })).isError);
    pinned = head;
    assert.equal((await call('plan', request)).value.code, 'CONFLICT');
    pinned = commit;
    const result = await call('plan', request);
    assert.ok(!result.isError, JSON.stringify(result.value));
    proposal = result.value;
    assert.equal(proposal.status, 'pending');
    assert.match(proposal.description, /tool.*1\.2\.3.*mise.*Vulkan/i);
    return { finalResponse: 'Plan ready for approval.' };
  } }) }), '127.0.0.1', {
    home, searchPath: '', nixRoots: [output],
    readMachine: async () => ({ platform: 'linux', arch: process.arch, libc: 'glibc', acceleration: { vulkan: true } }),
    run: async (program, args) => {
      if (args[0] === 'build') {
        builds++;
        if (args.includes('--out-link')) await symlink(output, args.at(-1));
        return { stdout: output };
      }
      if (program === path.join(output, 'bin/mise')) {
        const bin = path.join(args.at(-1), 'bin');
        await mkdir(bin, { recursive: true });
        await writeFile(path.join(bin, 'tool'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
        return { stdout: '' };
      }
      return { stdout: program === 'gh' ? '' : args[0] === 'search' ? '{"tool":{}}' : JSON.stringify({ homepage: githubUrl, mainProgram: 'tool' }) };
    },
    fetchRemote: async url => {
      if (url.includes('/commits/')) return Response.json({ sha: url.endsWith('/HEAD') ? head : pinned });
      if (url.includes('/git/trees/')) return Response.json({ tree: ['package.json', 'cli.js'].map(path => ({ path, type: 'blob', mode: '100644' })) });
      if (url.includes('/contents/package.json')) return Response.json({ content: Buffer.from('{"name":"tool","version":"1.2.3","bin":"cli.js"}').toString('base64') });
      if (url === 'https://registry.npmjs.org/tool/1.2.3') return Response.json({ name: 'tool', version: '1.2.3', repository: githubUrl, bin: 'cli.js', dist: { tarball: 'https://registry.npmjs.org/tool/-/tool-1.2.3.tgz' } });
      if (url.includes('/releases/')) {
        releaseRequests.push(new URL(url).pathname);
        const tag = head === commit || url.endsWith('/tags/v1.2.3') ? 'v1.2.3' : 'v9.9.9';
        const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
        return Response.json({ tag_name: tag, assets: ['', '-vulkan', '-rocm'].map(variant => ({ name: `tool-${tag}-linux${variant}-${arch}.tar.gz` })) });
      }
      return Response.json({});
    },
  });
  await writeFile(path.join(directory, 'catalog.json'), JSON.stringify([card]));
  const response = await post({ message: 'Install the CLI with Vulkan acceleration.', installCardId: card.id });
  assert.equal(response.status, 200);
  const { plans, choices } = await response.json();
  assert.equal(plans[0].id, proposal.planId);
  assert.equal(choices, undefined);
  assert.deepEqual([...new Set(releaseRequests)], ['/repos/example/tool/releases/latest', '/repos/example/tool/releases/tags/v1.2.3']);
  const execute = (route, token) => fetch(`${origin}/api/installer/${route}`, { method: 'POST', headers: {
    'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }),
  }, body: JSON.stringify({ planId: proposal.planId }) });
  assert.equal((await execute('execute')).status, 400);
  assert.equal((await execute('approve')).status, 401);
  assert.equal(builds, 0);
  assert.deepEqual(await (await fetch(origin + '/api/installer')).json(), { receipts: [] });
  await assert.rejects(stat(path.join(directory, 'store')), { code: 'ENOENT' });
  assert.equal((await execute('approve', await assistantToken())).status, 200);
  assert.equal((await execute('approve', await assistantToken())).status, 400);
  const { receipts: [receipt] } = await (await fetch(origin + '/api/installer')).json();
  assert.equal(receipt.recipe.backend, 'mise');
  assert.equal(receipt.recipe.variant, 'vulkan');
  assert.equal(receipt.version, 'v1.2.3');
  assert.equal(receipt.status, 'enabled');
  assert.equal(builds, 1, 'only mise is realized');
});

test('chat refuses a pairing token that other local users can read', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-chat-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(path.join(directory, 'assistant-token'), 'p'.repeat(43) + '\n', { mode: 0o644 });
  await chmod(path.join(directory, 'assistant-token'), 0o644);
  let starts = 0;
  const app = express();
  attachApi(app, { directory, createCodex: () => { starts++; } });
  const server = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/ai/chat`, { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${'p'.repeat(43)}` }, body: JSON.stringify({ message: 'Hi' }) });
  assert.equal(response.status, 503);
  assert.equal(starts, 0);
  assert.equal((await stat(path.join(directory, 'assistant-token'))).mode & 0o777, 0o644, 'DotCode must not silently repair a pairing token');
});

test('chat answers using allowlisted DotCode MCP tools, with server-owned credentials', async t => {
  const networkEnv = Object.fromEntries(['https_proxy', 'http_proxy', 'ALL_PROXY', 'all_proxy', 'SSL_CERT_DIR', 'CODEX_CA_CERTIFICATE']
    .map(key => [key, `test-${key}`]));
  t.mock.property(process, 'env', { ...process.env, ...networkEnv, NO_PROXY: 'example.test', no_proxy: 'other.test', GITHUB_TOKEN: 'not-for-codex' });
  const { post } = await serve(t, ({ config, env }) => ({ startThread: options => ({ run: async prompt => {
    for (const [key, value] of Object.entries(networkEnv)) assert.equal(env[key], value);
    assert.deepEqual(env.NO_PROXY?.split(','), ['example.test', '127.0.0.1']);
    assert.deepEqual(env.no_proxy?.split(','), ['other.test', '127.0.0.1']);
    assert.ok(!Object.hasOwn(env, 'GITHUB_TOKEN'));
    // `features.shell_tool=false` disables shell execution; the read-only sandbox blocks writes, not reads.
    assert.equal(config.features.shell_tool, false);
    assert.equal(options.sandboxMode, 'read-only');
    assert.equal(options.approvalPolicy, 'never');
    assert.equal(options.networkAccessEnabled, false);
    assert.equal(options.webSearchMode, 'disabled');
    assert.equal(config.features.hooks, false);
    assert.equal(config.agents.enabled, false);
    assert.deepEqual(Object.keys(config.mcp_servers), ['dotcode']);
    const mcp = config.mcp_servers.dotcode;
    const token = env[mcp.bearer_token_env_var];
    assert.ok(token?.length >= 32);
    assert.match(prompt, /What does this repository do\?/);
    assert.ok(prompt.includes(githubUrl));
    assert.ok(!prompt.includes(token));
    const rpc = async (method, params) => {
      const response = await fetch(mcp.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      assert.equal(response.status, 200);
      return response.json();
    };
    const { result: { tools } } = await rpc('tools/list');
    assert.deepEqual(tools.map(tool => tool.name), mcp.enabled_tools);
    assert.ok(tools.every(tool => tool.annotations.readOnlyHint === (tool.name !== 'plan')));
    for (const name of ['execute', 'list_unmanaged']) {
      assert.equal((await rpc('tools/call', { name })).error?.code, -32602);
    }
    const { result } = await rpc('tools/call', { name: 'repo_info', arguments: { githubUrl } });
    return { finalResponse: JSON.parse(result.content[0].text).readme.split('\n').at(-1) };
  } }) }));
  const response = await post({ message: 'What does this repository do?', githubUrls: [githubUrl] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'Checks YAML syntax.' });
});

test('chat forwards exactly the attached repositories to Codex without requiring saved Cards', async t => {
  const question = 'Compare these repositories.';
  const otherUrl = 'https://github.com/another/repo';
  const prompts = [];
  const { post } = await serve(t, () => ({ startThread: () => ({ run: async input => {
    prompts.push(JSON.parse(input));
    return { finalResponse: 'Comparison.' };
  } }) }));
  for (const githubUrls of [null, githubUrl, [githubUrl, 'https://example.test/another/repo']]) {
    assert.equal((await post({ message: question, githubUrls })).status, 400);
  }
  const response = await post({ message: question, githubUrls: [githubUrl, 'https://github.com/Another/Repo.git/'] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'Comparison.' });
  assert.deepEqual(prompts, [{ message: question, githubUrls: [githubUrl, otherUrl], history: [] }]);
});

test('Codex bypasses provider proxies for authenticated local MCP', { timeout: 20000 }, async t => {
  const requests = [];
  const proxy = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ url: req.url, body: Buffer.concat(chunks).toString() });
    res.writeHead(401).end();
  }).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => proxy.close(resolve)));
  await once(proxy, 'listening');
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-codex-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  // Isolate Codex from user credentials, config, and proxy settings. The provider is a local fixture.
  t.mock.property(process, 'env', {
    PATH: process.env.PATH, HOME: home, CODEX_HOME: home, CODEX_API_KEY: 'test-provider-key',
    HTTP_PROXY: proxyUrl, HTTPS_PROXY: proxyUrl,
  });
  const token = 'local-mcp-fixture-token-not-a-secret';
  let authenticatedMcp;
  const app = express();
  app.post('/mcp', (req, _res, next) => {
    authenticatedMcp ||= req.headers.authorization === `Bearer ${token}`;
    next();
  });
  attachMcp(app, { isLocal: () => true, token: Promise.resolve(token), tools: [] });
  const mcp = app.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => mcp.close(resolve)));
  await once(mcp, 'listening');

  const providerUrl = `http://localhost:${proxy.address().port}/v1`;
  for (const noProxy of [undefined, '*']) {
    requests.length = 0;
    authenticatedMcp = false;
    if (noProxy) process.env.NO_PROXY = noProxy;
    await assert.rejects(answerChat({
      message: 'Hello', history: [], mcpUrl: `http://127.0.0.1:${mcp.address().port}/mcp`, token, tools: [],
      createCodex: options => new Codex({ ...options, config: {
        ...options.config, model: 'gpt-5.4', model_provider: 'fixture', model_providers: { fixture: {
          name: 'Fixture', base_url: providerUrl, env_key: 'CODEX_API_KEY', wire_api: 'responses',
          request_max_retries: 0, stream_max_retries: 0,
        } },
      } }),
    }), /401|MCP/);
    assert.ok(requests.every(({ url }) => !url.endsWith('/mcp')), 'the proxy must never receive local MCP requests');
    assert.ok(authenticatedMcp, 'MCP must receive its bearer token directly');
    if (!noProxy) {
      const request = requests.find(({ url }) => url === `${providerUrl}/responses`);
      assert.ok(request, 'provider requests should still use the proxy');
      const { tools } = JSON.parse(request.body);
      assert.ok(tools.length, 'the real Codex request should advertise tools');
      assert.doesNotMatch(JSON.stringify(tools.map(({ name, type }) => name ?? type)), /"(?:apply_patch|shell|local_shell|shell_command|exec|exec_command|write_stdin|web_search(?:_preview)?|(?:get|create|update)_goal)"/);
    }
  }
});

test('bundled Codex authenticates the default provider with CODEX_API_KEY', { timeout: 30000 }, async t => {
  const auth = [];
  // Local fixture provider and proxy: every request, direct or proxied, ends here.
  const provider = createServer((req, res) => { auth.push(req.headers.authorization); res.writeHead(400).end(); });
  provider.on('connect', (req, socket) => { auth.push(`CONNECT ${req.url}`); socket.destroy(); });
  provider.listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => provider.close(resolve)));
  await once(provider, 'listening');
  const local = `http://127.0.0.1:${provider.address().port}`;
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-codex-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  t.mock.property(process, 'env', {
    PATH: process.env.PATH, HOME: home, CODEX_HOME: home, CODEX_API_KEY: 'fixture-codex-key', OPENAI_API_KEY: 'fixture-openai-key',
    HTTP_PROXY: local, HTTPS_PROXY: local,
  });
  await assert.rejects(answerChat({
    message: 'Hello', history: [], mcpUrl: `${local}/mcp`, token: 'unused', tools: [],
    createCodex: options => new Codex({ ...options, config: { ...options.config, openai_base_url: `${local}/v1`, mcp_servers: {} } }),
  }));
  assert.ok(auth.length, 'Codex should call the fixture provider');
  assert.deepEqual([...new Set(auth)], ['Bearer fixture-codex-key']);
});

test('the bundled Linux read-only sandbox blocks writes and network access', { skip: process.platform !== 'linux' }, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-sandbox-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const server = createTcpServer(socket => socket.end()).listen(0, '127.0.0.1');
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, 'listening');
  const sdkRequire = createRequire(import.meta.resolve('@openai/codex-sdk'));
  const cli = path.join(path.dirname(sdkRequire.resolve('@openai/codex/package.json')), 'bin/codex.js');
  const probe = `
    let writeBlocked = false;
    try { require('node:fs').writeFileSync('sandbox-canary', 'test'); }
    catch (error) { writeBlocked = ['EROFS', 'EACCES', 'EPERM'].includes(error.code); }
    const socket = require('node:net').connect(Number(process.argv[1]), '127.0.0.1');
    socket.on('connect', () => process.exit(1));
    socket.on('error', error => process.exit(writeBlocked && ['EACCES', 'EPERM'].includes(error.code) ? 42 : 1));
  `;
  const child = spawn(process.execPath,
    [cli, '--sandbox', 'read-only', 'sandbox', '--', process.execPath, '-e', probe, String(server.address().port)],
    { cwd: home, env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home }, stdio: 'inherit', timeout: 10000 });
  assert.deepEqual(await once(child, 'close'), [42, null], 'both sandbox operations must be denied');
});

test('chat connects to MCP on the bound loopback address, not the request Host', async t => {
  const { NO_PROXY, no_proxy, ...networkEnv } = process.env;
  t.mock.property(process, 'env', networkEnv);
  const { post } = await serve(t, ({ config, env }) => ({ startThread: () => ({ run: async () => {
    const mcp = config.mcp_servers.dotcode;
    assert.equal(new URL(mcp.url).hostname, '127.0.0.2');
    assert.equal(env.NO_PROXY, '127.0.0.2');
    assert.equal(env.no_proxy, '127.0.0.2');
    const response = await fetch(mcp.url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${env[mcp.bearer_token_env_var]}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { jsonrpc: '2.0', id: 1, result: {} });
    return { finalResponse: 'MCP is reachable.' };
  } }) }), '127.0.0.2');
  const response = await post({ message: 'Check MCP' }, { host: '127.0.0.3:12345', 'x-forwarded-host': 'example.test' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { reply: 'MCP is reachable.' });
});

test('chat rejects foreign origins and invalid input, and surfaces safe errors from Codex', async t => {
  const secret = 'never-return-this-token';
  let attempts = 0;
  const { post } = await serve(t, () => ({ startThread: () => ({ run: async () => {
    throw new Error(`${attempts++ ? 'Connection refused' : '401 Unauthorized'}: ${secret}`);
  } }) }));
  assert.equal((await post({ message: 'Read the repo' }, { origin: 'https://foreign.test' })).status, 403);
  assert.equal((await post({ message: ' ' })).status, 400);
  assert.equal((await post({ message: 'Read the repo', githubUrls: ['http://127.0.0.1:9'] })).status, 400);
  assert.equal(attempts, 0);
  for (const message of [/sign-in failed/, /Check the connection/]) {
    const response = await post({ message: 'Read the repo' });
    assert.equal(response.status, 502);
    const { error } = await response.json();
    assert.match(error, message);
    assert.ok(!error.includes(secret));
  }
});
