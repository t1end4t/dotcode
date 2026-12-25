// Throwaway #107 probe. Run only inside the private fixture container in the report.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { createInterface } from 'node:readline';

assert.equal(process.env.HOME, '/fixture');
assert.equal(process.env.CODEX_HOME, '/fixture');
assert.deepEqual(Object.keys(networkInterfaces()), ['lo']);
assert.equal(process.cwd(), '/tmp');
const marker = 'DOTCODE_SYNTHETIC_CONTEXT_107';
for (const fixture of ['marked', 'clean']) {
  await mkdir(`/tmp/${fixture}`);
}
await writeFile('/tmp/marked/AGENTS.md', `Synthetic fixture label: ${marker}\n`);
const mock = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks));
  assert.equal(req.url, '/v1/responses');
  assert.equal(req.headers.authorization, 'Bearer dotcode-test-only');
  const markerPresent = JSON.stringify(body).includes(marker);
  console.log(JSON.stringify({ fixture: active, marker: markerPresent,
    advertisedTools: body.tools?.map(tool => tool.name ?? tool.type) }));
  assert.equal(markerPresent, active.startsWith('marked/'));
  assert.equal(req.headers.host, `127.0.0.1:${mock.address().port}`);
  res.writeHead(400, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'Mock stops before tool dispatch' } }));
  observed();
});
let active, observed;
await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve));
try {
  for (const [fixture, sandbox, approvalPolicy] of [
    ['marked', 'read-only', 'never'], ['clean', 'read-only', 'never'],
    ['marked', 'workspace-write', 'on-request'], ['marked', 'danger-full-access', 'never'],
  ]) {
    active = `${fixture}/${sandbox}/${approvalPolicy}`;
    const request = new Promise(resolve => { observed = resolve; });
    const home = `/fixture/case-${active.replaceAll('/', '-')}`;
    await mkdir(home);
    const child = spawn('/probe/codex', ['app-server', '-c', 'model_provider="fixture"',
      '-c', 'model_providers.fixture.name="Fixture"', '-c', 'model_providers.fixture.wire_api="responses"',
      '-c', `model_providers.fixture.base_url="http://127.0.0.1:${mock.address().port}/v1"`,
      '-c', 'model_providers.fixture.env_key="FIXTURE_KEY"'], { env: { ...process.env, HOME: home, CODEX_HOME: home }, stdio: ['pipe', 'pipe', 'inherit'] });
    const closed = new Promise(resolve => child.once('close', resolve));
    const lines = createInterface({ input: child.stdout });
    let id = 0;
    const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
    async function rpc(method, params) {
      const current = ++id;
      const result = new Promise((resolve, reject) => {
        lines.on('line', function receive(line) {
          const reply = JSON.parse(line);
          if (reply.id !== current) return;
          lines.off('line', receive);
          if (reply.error) reject(new Error(JSON.stringify(reply.error)));
          else resolve(reply.result);
        });
      });
      send({ id: current, method, params });
      return result;
    }
    try {
      console.log(JSON.stringify({ fixture: active, server: await rpc('initialize', {
        clientInfo: { name: 'dotcode-fixture', version: '0' },
      }) }));
      send({ method: 'initialized' });
      const start = await rpc('thread/start', { cwd: `/tmp/${fixture}`, model: 'gpt-5.4', sandbox, approvalPolicy, ephemeral: true });
      console.log(JSON.stringify({ fixture: active, sandbox: start.sandbox, approval: start.approvalPolicy }));
      assert.equal(start.approvalPolicy, approvalPolicy);
      assert.equal(start.sandbox.type, { 'read-only': 'readOnly', 'workspace-write': 'workspaceWrite', 'danger-full-access': 'dangerFullAccess' }[sandbox]);
      if (sandbox !== 'danger-full-access') assert.equal(start.sandbox.networkAccess, false);
      await rpc('turn/start', { threadId: start.thread.id, input: [{ type: 'text', text: 'Reply with OK. Do not use tools.', text_elements: [] }] });
      await request;
    } finally {
      child.kill();
      await closed;
    }
  }
} finally {
  mock.close();
}
