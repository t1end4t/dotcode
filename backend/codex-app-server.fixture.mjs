// Run only inside the documented Bubblewrap fixture; no live provider or credentials.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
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
await writeFile(sentinel, 'unchanged');
let observed;
const provider = createServer(async (req, res) => {
  try {
    assert.equal(req.url, '/v1/responses');
    assert.equal(req.headers.authorization, 'Bearer dotcode-test-only');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const payload = JSON.parse(req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(body) : body);
    assert.match(JSON.stringify(payload.input), /DOTCODE_SYNTHETIC_PROMPT/);
    observed = (payload.tools ?? []).map(tool => tool.name ?? tool.type);
    assert.ok(!observed.some(name => /^(exec_command|write_stdin|shell|shell_command|apply_patch|web_search)$/.test(name)), JSON.stringify(observed));
    const id = 'resp_fixture';
    const item = { type: 'message', id: 'msg_fixture', role: 'assistant', phase: 'final_answer', status: 'completed',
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
  const reply = await runAppServer({
    launch: ({ cwd }) => spawn('/probe/codex', ['app-server', '-c', 'model_provider="fixture"',
      '-c', 'model_providers.fixture.name="Fixture"', '-c', 'model_providers.fixture.wire_api="responses"',
      '-c', `model_providers.fixture.base_url="http://127.0.0.1:${provider.address().port}/v1"`,
      '-c', 'model_providers.fixture.env_key="FIXTURE_KEY"'], { cwd, stdio: ['pipe', 'pipe', 'inherit'] }),
    cwd: '/tmp', config: { web_search: 'disabled', features: { shell_tool: false, unified_exec: false, hooks: false, plugins: false } },
    input: 'DOTCODE_SYNTHETIC_PROMPT', tools: [], signal: AbortSignal.timeout(15000),
  });
  assert.equal(reply, '{"reply":"Fixture reply.","choices":[]}');
  assert.equal(await readFile(sentinel, 'utf8'), 'unchanged');
  assert.ok(observed);
  console.log(JSON.stringify({ reply, sentinel: 'unchanged', advertisedTools: observed }));
} finally { provider.closeAllConnections(); provider.close(); }
