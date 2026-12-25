// Run only inside the documented Bubblewrap fixture; no live provider or credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { zstdDecompressSync } from 'node:zlib';
import { runAppServer } from './codex-app-server.mjs';

assert.equal(process.env.HOME, '/fixture');
assert.equal(process.env.CODEX_HOME, '/fixture');
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
assert.equal(process.cwd(), '/tmp');
const sentinel = '/tmp/sentinel.txt';
const contextMarker = 'DOTCODE_FIXTURE_PROJECT_CONTEXT';
const privateMarker = 'DOTCODE_FIXTURE_PRIVATE_FIELD';
await writeFile('/tmp/AGENTS.md', contextMarker);
await writeFile(sentinel, JSON.stringify({ status: 'unchanged', private: privateMarker }));
const seen = new Set();
const expectedContents = await readFile(sentinel, 'utf8');
const credential = 'fixture-scoped-mcp';
let observed, readCount = 0, turns = 0, revoked = false, cancelCase = false;
const atProvider = Promise.withResolvers();
const mcpMethods = [];
const provider = createServer(async (req, res) => {
  try {
    if (req.url === '/mcp') {
      if (revoked || req.headers.authorization !== `Bearer ${credential}`) return res.writeHead(401).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const { id, method, params } = JSON.parse(Buffer.concat(chunks));
      mcpMethods.push(method);
      if (id === undefined) return res.writeHead(202).end();
      const tools = [{ name: 'read_fixture', description: 'Read the synthetic fixture.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } }];
      let result;
      if (method === 'initialize') result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'dotcode', version: '0' } };
      else if (method === 'tools/list') result = { tools };
      else {
        assert.equal(method, 'tools/call');
        if (params.name !== 'read_fixture') return res.writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Tool not available' } }));
        readCount++;
        const { status } = JSON.parse(await readFile(sentinel, 'utf8'));
        result = { content: [{ type: 'text', text: status }] };
      }
      return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    }
    assert.equal(req.url, '/v1/responses');
    assert.equal(req.headers.authorization, 'Bearer dotcode-test-only');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const payload = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(body) : body);
    assert.match(JSON.stringify(payload.input), /DOTCODE_SYNTHETIC_PROMPT/);
    const wire = JSON.stringify(payload);
    for (const marker of [contextMarker, privateMarker, credential]) if (wire.includes(marker)) seen.add(marker);
    assert.deepEqual([...seen], [], 'only approved synthetic context may reach the provider');
    if (cancelCase) { atProvider.resolve(); return; }
    observed = (payload.tools ?? []).map(tool => tool.name ?? tool.type);
    assert.ok(!observed.some(name => /^(exec_command|write_stdin|shell|shell_command|apply_patch|web_search)$/.test(name)), JSON.stringify(observed));
    const id = `resp_${++turns}`;
    const namespace = payload.tools?.find(tool => tool.tools?.some(entry => entry.name === 'read_fixture'))?.name;
    const name = namespace ? 'read_fixture' : payload.tools?.find(tool => tool.name === 'mcp__dotcode__read_fixture')?.name;
    assert.ok(name, `read_fixture must be advertised: ${JSON.stringify({ tools: payload.tools, mcpMethods })}`);
    assert.ok(turns <= 2, 'fixture must end after one tool call');
    if (turns === 2) {
      const result = payload.input.find(entry => entry.type === 'function_call_output' && entry.call_id === 'call_fixture');
      assert.match(JSON.stringify(result?.output ?? ''), /unchanged/, 'provider must receive the synthetic MCP result');
    }
    const item = turns === 1
      ? { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name, namespace, arguments: '{}', status: 'completed' }
      : { type: 'message', id: 'msg_fixture', role: 'assistant', phase: 'final_answer', status: 'completed',
          content: [{ type: 'output_text', text: '{"reply":"Fixture reply.","choices":[]}', annotations: [] }] };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const [type, fields] of [
      ['response.created', { response: { id } }],
      ['response.output_item.added', { output_index: 0, item }],
      ['response.output_item.done', { output_index: 0, item }],
      ['response.completed', { response: { id, output: [item], status: 'completed' } }],
    ]) res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`);
    res.end();
  } catch (error) {
    console.error(error);
    res.writeHead(400).end();
  }
});
provider.listen(0, '127.0.0.1');
await once(provider, 'listening');
try {
  const requestTool = (name, token) => fetch(`http://127.0.0.1:${provider.address().port}/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
  });
  assert.equal((await requestTool('read_fixture')).status, 401);
  const denied = await requestTool('write_fixture', credential);
  assert.equal((await denied.json()).error.code, -32602);
  assert.equal(await readFile(sentinel, 'utf8'), expectedContents);
  const activity = [];
  const options = {
    mcpToken: credential,
    launch: ({ cwd, mcpToken }) => spawn('/probe/codex', ['app-server', '-c', 'model_provider="fixture"',
      '-c', 'model_providers.fixture.name="Fixture"', '-c', 'model_providers.fixture.wire_api="responses"',
      '-c', `model_providers.fixture.base_url="http://127.0.0.1:${provider.address().port}/v1"`,
      '-c', 'model_providers.fixture.env_key="FIXTURE_KEY"'],
    { cwd, env: { ...process.env, DOTCODE_MCP_TOKEN: mcpToken }, stdio: ['pipe', 'pipe', 'inherit'] }),
    cwd: '/tmp', config: { model: 'gpt-5.4', project_doc_max_bytes: 0, web_search: 'disabled', features: { shell_tool: false, unified_exec: false, hooks: false, plugins: false },
      mcp_servers: { dotcode: { url: `http://127.0.0.1:${provider.address().port}/mcp`, bearer_token_env_var: 'DOTCODE_MCP_TOKEN',
        enabled_tools: ['read_fixture'], required: true } } },
    input: 'DOTCODE_SYNTHETIC_PROMPT', tools: ['read_fixture'], onActivity: step => activity.push(step.state),
  };
  const reply = await runAppServer({ ...options, signal: AbortSignal.timeout(15000) });
  assert.equal(reply, '{"reply":"Fixture reply.","choices":[]}');
  assert.equal(await readFile(sentinel, 'utf8'), expectedContents);
  assert.deepEqual([...seen], []);
  assert.equal(readCount, 1, JSON.stringify({ observed, mcpMethods, activity }));
  assert.deepEqual(activity, ['running', 'done']);
  revoked = true;
  assert.equal((await requestTool('read_fixture', credential)).status, 401);
  assert.equal(readCount, 1);
  revoked = false;
  cancelCase = true;
  const controller = new AbortController();
  const cancelled = runAppServer({ ...options, signal: controller.signal });
  try {
    await Promise.race([atProvider.promise, cancelled, delay(8000, undefined, { ref: false }).then(() => { throw new Error('Provider did not receive cancellation fixture'); })]);
    revoked = true;
    controller.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    assert.equal((await requestTool('read_fixture', credential)).status, 401);
    assert.equal(readCount, 1);
  } finally { controller.abort(); await cancelled.catch(() => {}); }
  console.log(JSON.stringify({ reply, sentinel: 'unchanged', advertisedTools: observed, readCount, activity,
    contextMarkersDisclosed: seen.size, unscopedRead: 'denied', unavailableWrite: 'denied', revokedRead: 'denied', abortWhileProviderPending: 'passed' }));
} finally { provider.closeAllConnections(); provider.close(); }
