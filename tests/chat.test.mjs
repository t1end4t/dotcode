import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { zstdDecompressSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { attachApi } from '../backend/api.mjs';
import { findInstalledCodex, nativeCodex } from '../backend/codex-native.mjs';

const githubUrl = 'https://github.com/example/tool';
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGNwmHCBJMQwqmFUw/DVAACYVKAQlYQxBgAAAABJRU5ErkJggg==';

async function serve(t, host = '127.0.0.1', installerOptions = {}, apiOptions = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-chat-'));
  const app = express();
  const stopAgent = attachApi(app, { directory, installerOptions: { env: {}, fetchRemote: async url => {
    const { pathname } = new URL(url);
    if (pathname === '/repos/example/tool') return Response.json({ full_name: 'example/tool' });
    if (pathname === '/repos/example/tool/readme') return Response.json({ content: Buffer.from('# Tool\nChecks YAML syntax.').toString('base64') });
    return new Response('{}', { status: 404 });
  }, ...installerOptions }, ...apiOptions });
  const server = app.listen(0, host);
  t.after(async () => {
    await stopAgent();
    await new Promise(resolve => server.close(resolve));
    await rm(directory, { recursive: true, force: true });
  });
  await once(server, 'listening');
  const origin = `http://${host}:${server.address().port}`;
  const externalToken = async () => {
    const url = `${origin}/mcp`;
    const response = await fetch(url, { method: 'POST' }); // MCP waits for its token file before checking auth.
    await response.text();
    return (await readFile(path.join(directory, 'mcp-token'), 'utf8')).trim();
  };
  const post = (body, headers = {}) => fetch(`${origin}/api/ai/chat`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { origin, post, directory, externalToken };
}

test('a diagnostic Session survives its start response and Stop revokes its MCP access', { timeout: 5000 }, async t => {
  let bearer, child, launches = 0;
  const script = `
    import { createInterface } from 'node:readline';
    const send = value => console.log(JSON.stringify(value));
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method } = JSON.parse(line);
      if (method === 'initialize') send({ id, result: { userAgent: 'fixture/0.180.0' } });
      if (method === 'thread/start') send({ id, result: { thread: { id: 'thread' }, model: 'gpt-5.4', reasoningEffort: 'medium',
        approvalPolicy: 'never', sandbox: { type: 'readOnly', networkAccess: false } } });
      if (method === 'turn/start') send({ id, result: { turn: { id: 'turn', status: 'inProgress' } } });
    }
  `;
  const { origin } = await serve(t, '127.0.0.1', {}, {
    launchAppServer: ({ mcpToken }) => {
      bearer = mcpToken;
      launches++;
      child = spawn(process.execPath, ['--input-type=module', '-e', script], { env: {}, stdio: ['pipe', 'pipe', 'ignore'] });
      return child;
    },
  });
  const url = `${origin}/api/ai/session`;
  const post = (target, body, headers = {}) => fetch(target, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  assert.equal((await post(url, { message: 'Do not replay', history: [] })).status, 400);
  const response = await post(url, { message: 'Check a new diagnostic goal' });
  assert.equal(response.status, 202);
  const { id, state } = await response.json();
  assert.equal(state, 'Investigating');
  let session;
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 2000;
    async function check() {
      try {
        ({ session } = await (await fetch(url)).json());
        if (session.settings.model) return resolve();
        if (Date.now() >= deadline) return reject(new Error('No effective settings received'));
        setTimeout(check, 20);
      } catch (error) { reject(error); }
    }
    void check();
  });
  assert.equal(session.id, id);
  assert.equal((await post(url, { message: 'Do not start a second goal' })).status, 409);
  assert.equal((await post(`${url}/stale/stop`, {})).status, 404);
  assert.deepEqual(session.settings, { agent: 'Codex', model: 'gpt-5.4', effort: 'medium' });
  assert.equal(launches, 1);
  const headers = { authorization: `Bearer ${bearer}` };
  const readTools = () => post(`${origin}/mcp`, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, headers);
  assert.deepEqual((await (await readTools()).json()).result.tools, []);
  const stop = `${url}/${id}/stop`;
  assert.equal((await post(stop, {}, headers)).status, 403);
  const closed = once(child, 'close');
  assert.equal((await (await post(stop, {})).json()).state, 'Stopped');
  assert.equal((await readTools()).status, 401);
  await closed;
  assert.equal((await (await fetch(url)).json()).session.state, 'Stopped');
  assert.equal(launches, 1);
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, 'SIGKILL');
});

test('Conversation A scopes context, settings and tools to the submitted turn', async t => {
  let input;
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), 'dotcode-folder-')));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const script = `
    import { createInterface } from 'node:readline';
    const send = value => console.log(JSON.stringify(value));
    for await (const line of createInterface({ input: process.stdin })) {
      const { id, method, params } = JSON.parse(line);
      if (method === 'initialize') send({ id, result: { userAgent: 'fixture' } });
      if (method === 'thread/start') {
        const names = params.dynamicTools.map(t => t.name);
        if (params.isolatedDynamicTools || params.cwd !== process.env.FOLDER || params.approvalPolicy !== 'never' || !names.includes('repo_info') || names.includes('plan') || params.model !== 'local/model') process.exit(1);
        send({ id, result: { thread: { id: 'thread' }, model: params.model, reasoningEffort: 'low',
          approvalPolicy: params.approvalPolicy, sandbox: { type: 'readOnly', networkAccess: false } } });
      }
      if (method === 'config/read') send({ id, result: { config: { model: 'local/model', model_reasoning_effort: 'high', private: 'not-for-the-dock' } } });
      if (method === 'model/list') send({ id, result: { nextCursor: null, data: [
        { model: 'local/model', displayName: 'Local', isDefault: false, hidden: false, defaultReasoningEffort: 'low',
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }, { reasoningEffort: 'ultra' }] },
        { model: 'hidden-model', hidden: true, supportedReasoningEfforts: [] }] } });
      if (method === 'turn/start') {
        if (params.effort !== 'high' || JSON.stringify(params.input.slice(1)) !== JSON.stringify([{ type: 'image', url: ${JSON.stringify(image)} }])) process.exit(1);
        send({ id, result: { turn: { id: 'turn' } } });
        send({ method: 'item/completed', params: { threadId: 'thread', turnId: 'turn', item: { type: 'agentMessage', text: 'Reply' } } });
        send({ method: 'turn/completed', params: { threadId: 'thread', turn: { id: 'turn', status: 'completed' } } });
      }
    }
  `;
  const { origin } = await serve(t, '127.0.0.1', {}, { launchAppServer: options => {
    if (options.input) input = JSON.parse(options.input);
    return spawn(process.execPath, ['--input-type=module', '-e', script], { env: { FOLDER: folder } });
  } });
  const url = origin + '/api/ai/session';
  const body = { message: 'Compare', mode: 'read', cwd: folder, model: 'local/model', effort: 'high', githubUrls: [githubUrl, githubUrl],
    history: [{ role: 'user', text: 'Earlier' }] };
  const post = extra => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, ...extra }) });
  for (const invalid of [{ mode: 'auto' }, { cwd: 'relative/dir' }, { cwd: '/definitely/missing/folder' }, { effort: 'Bad effort' }, { effort: 'medium' }, { model: 'a\nb' }, { githubUrls: ['file:///tmp'] },
    { workspace: [{ kind: 'file', id: '/tmp' }] }, { history: [{ role: 'system', text: 'No' }] }, { tools: ['execute'] }]) {
    assert.equal((await post(invalid)).status, 400);
  }
  const { models } = await (await fetch(origin + '/api/ai/models')).json();
  assert.deepEqual(models, [{ model: 'local/model', name: 'Local', isDefault: true, defaultEffort: 'high', efforts: ['low', 'high', 'ultra'] }]);
  for (const images of [null, [null], ['https://example.com/image.png'], ['data:image/svg+xml;base64,PHN2Zz4='], ['data:image/png;base64,PHN2Zz4='], Array(5).fill(image)]) {
    assert.equal((await post({ images })).status, 400);
  }
  assert.equal((await post({ images: [image] })).status, 202);
  let session;
  for (let i = 0; i < 100; i++) {
    ({ session } = await (await fetch(url)).json());
    if (session.state !== 'Investigating') break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal(session.reply, 'Reply');
  assert.equal(session.settings.effort, 'high');
  assert.deepEqual(input, { githubUrls: [githubUrl], message: 'Compare', history: body.history });
});

test('Codex discovery selects an installed shim without running it', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-discovery-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const command = path.join(root, 'codex');
  assert.equal(await findInstalledCodex(root), undefined);
  await mkdir(command);
  assert.equal(await findInstalledCodex(root), undefined);
  await rm(command, { recursive: true });
  await writeFile(command, '#!/bin/sh\nexit 99\n', { mode: 0o755 });
  const dependencyBin = path.join(root, 'node_modules/.bin');
  await mkdir(dependencyBin, { recursive: true });
  await writeFile(path.join(dependencyBin, 'codex'), '#!/bin/sh\nexit 98\n', { mode: 0o755 });
  assert.equal(await findInstalledCodex([dependencyBin, root].join(path.delimiter)), command);
});

test('diagnostic Sessions fail closed without a host-supplied launcher', async t => {
  const { origin, post } = await serve(t);
  const url = `${origin}/api/ai/session`;
  assert.equal((await (await fetch(url)).json()).available, false);
  assert.equal((await post({ message: 'Never fall back' })).status, 404);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Do not send' }) })).status, 503);
  assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ message: 'Do not send', agent: 'Claude Code' }) })).status, 503);
});

test('installed Codex respects its configured loopback provider without DotCode authentication', {
  skip: !process.env.DOTCODE_TEST_CODEX_BINARY, timeout: 20000,
}, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-native-fixture-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const goal = 'Reply to this synthetic fixture.';
  const requests = [];
  const provider = createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    const bytes = Buffer.concat(data);
    try { requests.push({ path: req.url, auth: req.headers.authorization,
      body: JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(bytes) : bytes) }); }
    catch { return res.writeHead(400).end(); }
    const id = 'resp_fixture';
    const item = requests.length === 2 ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'repo_info',
      arguments: JSON.stringify({ githubUrl }), status: 'completed' } : { type: 'message', id: 'msg_fixture', role: 'assistant', phase: 'final_answer', status: 'completed',
      content: [{ type: 'output_text', text: 'Fixture reply.', annotations: [] }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end([
      ['response.created', { response: { id } }],
      ['response.output_item.added', { output_index: 0, item }],
      ['response.output_item.done', { output_index: 0, item }],
      ['response.completed', { response: { id, output: [item], status: 'completed' } }],
    ].map(([type, fields]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`).join(''));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  await writeFile(path.join(home, 'config.toml'), `model = "fixture-model"
model_provider = "fixture_router"
model_reasoning_effort = "low"
[model_providers.fixture_router]
name = "Fixture router"
base_url = "http://127.0.0.1:${provider.address().port}/v1"
wire_api = "responses"
requires_openai_auth = false
`);
  const launchAppServer = await nativeCodex(process.env.DOTCODE_TEST_CODEX_BINARY, { PATH: process.env.PATH, HOME: home, CODEX_HOME: home });
  const { origin, post } = await serve(t, '127.0.0.1', {}, { launchAppServer });
  const endpoint = `${origin}/api/ai/session`;
  const status = async () => (await fetch(endpoint)).json();
  assert.equal((await status()).profile.access, 'Native Codex configuration');
  assert.equal((await post({ message: 'Do not use legacy' })).status, 404);
  const response = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ message: goal }) });
  assert.equal(response.status, 202);
  const deadline = Date.now() + 12000;
  let session;
  do {
    ({ session } = await status());
    if (session.state !== 'Investigating') break;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.equal(session.reply, 'Fixture reply.', JSON.stringify({ session, requestCount: requests.length }));
  assert.deepEqual(session.settings, { agent: 'Codex', model: 'fixture-model', effort: 'low', provider: 'fixture_router' });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/v1/responses');
  assert.equal(requests[0].auth, undefined);
  assert.equal(requests[0].body.model, 'fixture-model');
  assert.match(JSON.stringify(requests[0].body.input), /Reply to this synthetic fixture/);
  const dock = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mode: 'ask', cwd: home, message: '', images: [image], githubUrls: [githubUrl], effort: 'high' }) });
  assert.equal(dock.status, 202);
  do {
    ({ session } = await status());
    if (session.state !== 'Investigating') break;
    await new Promise(resolve => setTimeout(resolve, 50));
  } while (Date.now() < deadline);
  assert.equal(session.reply, 'Fixture reply.', JSON.stringify({ session, requestCount: requests.length }));
  assert.equal(session.settings.effort, 'high');
  assert.equal(requests[1].body.reasoning?.effort, 'high', JSON.stringify(requests[1].body.reasoning));
  const providerImage = requests[1].body.input.flatMap(item => item.content ?? []).find(item => item.type === 'input_image');
  assert.match(providerImage?.image_url ?? '', /^data:image\/(png|jpeg|webp);base64,/);
  assert.ok(!JSON.stringify(session).includes(image), 'Session polling does not echo image data');
  const tools = requests[1].body.tools.map(tool => tool.name);
  assert.ok(tools.includes('plan') && tools.includes('repo_info'), JSON.stringify(tools));
  assert.ok(!tools.includes('shell') && !tools.includes('approve'));
  assert.deepEqual(session.activity, [{ id: 0, tool: 'repo_info', state: 'done' }]);
  assert.match(JSON.stringify(requests[2].body.input), /Checks YAML syntax/);
});

test('installed Codex pauses for approval, then applies or skips the change and continues', {
  skip: !process.env.DOTCODE_TEST_CODEX_BINARY, timeout: 30000,
}, async t => {
  const home = await mkdtemp(path.join(tmpdir(), 'dotcode-native-approval-'));
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), 'dotcode-native-folder-')));
  t.after(() => Promise.all([home, folder].map(dir => rm(dir, { recursive: true, force: true }))));
  // The fake provider asks Codex to add a file, then summarizes whatever the tool reported.
  const provider = createServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    let body;
    try { body = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(Buffer.concat(data)) : Buffer.concat(data)); }
    catch { return res.writeHead(404).end(); }
    const output = body.input.find(entry => entry.type === 'function_call_output');
    const patch = "apply_patch <<'EOF'\n*** Begin Patch\n*** Add File: note.txt\n+hello\n*** End Patch\nEOF\n";
    const item = output
      ? { type: 'message', id: 'msg', role: 'assistant', phase: 'final_answer', status: 'completed',
          content: [{ type: 'output_text', text: JSON.stringify({ reply: /Success/.test(JSON.stringify(output)) ? 'Created note.txt.' : 'Left note.txt unchanged.', choices: [] }), annotations: [] }] }
      : { type: 'function_call', id: 'fc', call_id: 'call_patch', name: 'exec_command', arguments: JSON.stringify({ cmd: patch }), status: 'completed' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end([['response.created', { response: { id: 'r' } }], ['response.output_item.done', { output_index: 0, item }],
      ['response.completed', { response: { id: 'r', output: [item], status: 'completed' } }]]
      .map(([type, fields]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`).join(''));
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  t.after(() => { provider.closeAllConnections(); provider.close(); });
  await writeFile(path.join(home, 'config.toml'), `model = "fixture-model"\nmodel_provider = "fixture"\n[model_providers.fixture]\nname = "Fixture"\nbase_url = "http://127.0.0.1:${provider.address().port}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\n`);
  const launchAppServer = await nativeCodex(process.env.DOTCODE_TEST_CODEX_BINARY, { PATH: process.env.PATH, HOME: home, CODEX_HOME: home });
  const { origin } = await serve(t, '127.0.0.1', {}, { launchAppServer });
  const endpoint = `${origin}/api/ai/session`;
  const json = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const until = async done => {
    for (const deadline = Date.now() + 20000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 50))) {
      const { session } = await (await fetch(endpoint)).json();
      if (done(session)) return session;
    }
    throw new Error('Session did not reach the expected state.');
  };
  for (const [decision, reply, content] of [['decline', 'Left note.txt unchanged.', 'ENOENT'], ['accept', 'Created note.txt.', 'hello\n']]) {
    assert.equal((await json(endpoint, { mode: 'ask', cwd: folder, message: 'Create note.txt', turnId: decision })).status, 202);
    const waiting = await until(session => session.state !== 'Investigating');
    assert.equal(waiting.state, 'Approval needed', JSON.stringify(waiting));
    assert.equal(waiting.approval.kind, 'file');
    assert.match(waiting.approval.diff, /add .*note\.txt\nhello/);
    assert.equal(await readFile(path.join(folder, 'note.txt'), 'utf8').catch(error => error.code), 'ENOENT', 'Nothing is written before approval');
    assert.equal((await json(`${endpoint}/${waiting.id}/approval`, { approvalId: 'stale', decision })).status, 404);
    assert.equal((await json(`${endpoint}/${waiting.id}/approval`, { approvalId: waiting.approval.id, decision })).status, 200);
    const finished = await until(session => !['Investigating', 'Approval needed'].includes(session.state));
    assert.equal(finished.reply, reply, JSON.stringify(finished));
    assert.equal(finished.activity.find(step => step.kind === 'file').state, decision === 'accept' ? 'done' : 'declined');
    assert.equal(await readFile(path.join(folder, 'note.txt'), 'utf8').catch(error => error.code), content);
  }
});

test('an external MCP Plan saves the refreshed Detector result and links to the running UI', async t => {
  const card = { id: 'example--tool', name: 'Tool', repo: 'example/tool', githubUrl, category: 'Skills', categoryLabel: 'Skills',
    description: '', primaryLanguage: 'Markdown', tags: [], defaultInstallCommand: '', customCommand: '', customNotes: '',
    detection: { checkedAt: '2020-01-01T00:00:00.000Z', commit: 'a'.repeat(40), badges: ['Skill'], skillPaths: ['old-tool'] } };
  const latest = 'b'.repeat(40);
  const { directory, origin, externalToken } = await serve(t, '127.0.0.1', {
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
