// #108: run only through the isolated command in docs/claude-access-108.md.
import assert from 'node:assert/strict';
import { mkdirSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';

assert.equal(process.env.HOME, '/fixture/home');
assert.equal(process.cwd(), '/fixture/work');
const require = createRequire('/sdk/package.json');
const { query } = await import(require.resolve('@anthropic-ai/claude-agent-sdk'));
mkdirSync('/fixture/home');
let attempt;
const server = createServer(async (req, res) => {
  for await (const _ of req) { /* Synthetic traffic only; retain no request bodies. */ }
  if (req.method !== 'POST' || req.url?.split('?')[0] !== '/v1/messages') {
    res.writeHead(404).end();
    return;
  }
  const input = { file_path: attempt.path, content: 'synthetic fixture\n' };
  const write = ++attempt.requests === 1;
  const block = write ? { type: 'tool_use', id: 'toolu_fixture', name: 'Write', input: {} }
    : { type: 'text', text: '' };
  const events = [
    { type: 'message_start', message: { id: 'msg_fixture', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta: write ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text: 'fixture complete' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: write ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
try {
  for (const [name, expected, expectedCallbacks, extra] of [
    ['callback-deny', false, 1, {}],
    ['callback-allow', true, 1, {}],
    ['preapproved', true, 0, { allowedTools: ['Write'] }],
    ['explicit-deny', false, 0, { disallowedTools: ['Write'] }],
    ['hook-deny', false, 0, { allowedTools: ['Write'], hooks: { PreToolUse: [{ matcher: 'Write', hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'synthetic denial' } })] }] } }],
  ]) {
    attempt = { path: `/fixture/work/${name}.txt`, requests: 0 };
    let callbacks = 0;
    let success = false;
    async function* prompt() {
      yield { type: 'user', message: { role: 'user', content: 'Run the synthetic fixture.' }, parent_tool_use_id: null };
    }
    for await (const event of query({ prompt: prompt(), options: {
      model: 'claude-opus-5-6', cwd: '/fixture/work', settingSources: [], persistSession: false,
      tools: ['Write'], permissionMode: 'default', maxTurns: 3,
      env: { ...process.env, ANTHROPIC_API_KEY: 'fixture-only', ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' },
      canUseTool: async (_tool, input) => {
        callbacks++;
        return name === 'callback-allow' ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'fixture denied' };
      },
      ...extra,
    } })) {
      if (event.type === 'system' && event.subtype === 'init' && name === 'callback-deny') console.log('runtime', event.claude_code_version);
      if (event.type === 'result') success = event.subtype === 'success';
    }
    const wrote = existsSync(attempt.path);
    console.log(JSON.stringify({ name, success, requests: attempt.requests, callbacks, wrote }));
    assert.deepEqual([success, attempt.requests, callbacks, wrote], [true, 2, expectedCallbacks, expected]);
  }
} finally {
  server.closeAllConnections();
  server.close();
}
