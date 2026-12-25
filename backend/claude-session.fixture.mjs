import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import express from 'express';
import { attachApi } from './api.mjs';

export async function checkSession({ query, createSdkMcpServer, tool, cwd, env, model, stage }) {
  const evidence = 'FIXTURE_PORT_CONFLICT';
  const journal = `${cwd}/journal`;
  await writeFile(journal, `${evidence}\nFIXTURE_DUMMY_SECRET\n`);
  await writeFile(`${cwd}/CLAUDE.md`, 'FIXTURE_PROJECT_INSTRUCTIONS');
  const profile = { agent: 'Claude Code', model, effort: 'medium', recipient: new URL(env.ANTHROPIC_BASE_URL).origin,
    billing: 'Mock provider (no billing)', configuration: 'Isolated fixture only' };
  const diagnose = async ({ message, signal, onActivity }) => {
    const name = 'mcp__fixture__port_status';
    const mcp = createSdkMcpServer({ name: 'fixture', tools: [tool('port_status', 'Inspect the fixture journal', {}, async () => {
      signal.throwIfAborted();
      const output = (await readFile(journal, { encoding: 'utf8', signal })).split('\n').includes(evidence) ? evidence : 'Not found';
      onActivity({ id: 0, title: 'Inspect fixture journal', output, state: 'done' });
      return { content: [{ type: 'text', text: output }] };
    })] });
    const abortController = new AbortController();
    const abort = () => abortController.abort();
    signal.addEventListener('abort', abort, { once: true });
    async function* prompt() {
      yield { type: 'user', message: { role: 'user', content: message }, parent_tool_use_id: null };
    }
    try {
      signal.throwIfAborted();
      for await (const event of query({ prompt: prompt(), options: {
        cwd, env, model, effort: profile.effort, abortController, settingSources: [], strictMcpConfig: true,
        persistSession: false, settings: { autoMemoryEnabled: false }, tools: [], allowedTools: [name],
        mcpServers: { fixture: mcp }, permissionMode: 'dontAsk', maxTurns: 3,
      } })) {
        if (event.type === 'system' && event.subtype === 'init' &&
            (event.model !== model || event.permissionMode !== 'dontAsk' || event.apiKeySource !== 'ANTHROPIC_API_KEY')) {
          throw new Error('The SDK did not select the fixture profile.');
        }
        if (event.type === 'result' && event.subtype === 'success' && !event.is_error) return { reply: event.result };
      }
      throw new Error('Fixture turn did not complete.');
    } finally {
      signal.removeEventListener('abort', abort);
    }
  };
  const app = express();
  const dispose = attachApi(app, { directory: '/fixture/dotcode', claudeFixture: { profile, diagnose } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/ai/session`;
  const post = (suffix, body) => fetch(url + suffix, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(body) });
  const get = async () => (await fetch(url)).json();
  const start = async () => {
    const response = await post('', { agent: 'Claude Code', message: 'Diagnose the fixture port conflict.' });
    assert.equal(response.status, 202);
    return response.json();
  };
  const until = async matches => {
    for (let i = 0; i < 200; i++) {
      const { session } = await get();
      if (matches(session)) return session;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.fail('Expected Session state did not arrive.');
  };
  let release = () => {};
  try {
    assert.deepEqual((await get()).claudeFixture, profile);
    assert.equal((await post('', { agent: 'Claude Code', message: 'Diagnose', mode: 'ask' })).status, 400);
    assert.equal((await post('', { message: 'No agent substitution' })).status, 503);
    const running = stage({ name: 'mcp__fixture__port_status', input: {} });
    const { id } = await start();
    const completed = await until(session => session?.state === 'Unresolved');
    assert.equal(completed.id, id);
    assert.equal(completed.reply, 'fixture complete');
    assert.equal(completed.activity[0].output, evidence);
    assert.deepEqual(completed.settings, profile);
    assert.equal(running.recipient, completed.settings.recipient);
    assert.ok(running.seen.has(evidence));
    assert.ok(!running.seen.has('FIXTURE_DUMMY_SECRET'));
    assert.ok(!running.seen.has('FIXTURE_PROJECT_INSTRUCTIONS'));
    assert.deepEqual([...running.advertised].filter(name => name !== 'DeferredToolPlaceholder'), ['mcp__fixture__port_status']);
    const paused = new Promise(resolve => { release = resolve; });
    let disconnected;
    const stopped = stage({ name: 'mcp__fixture__port_status', input: {}, before: response => {
      disconnected = once(response, 'close');
      return paused;
    } });
    const second = await start(); // The start connection closes; GET attaches through a new connection.
    const reconnected = await until(session => session?.id === second.id && stopped.requests === 1);
    assert.equal(reconnected.state, 'Investigating');
    assert.equal((await post(`/${second.id}/stop`)).status, 200);
    await disconnected;
    release();
    assert.equal((await get()).session.state, 'Stopped');
    assert.equal((await get()).session.id, second.id);
    assert.equal(stopped.requests, 1);
  } finally {
    release();
    await dispose();
    await new Promise(resolve => server.close(resolve));
  }
  console.log('Claude Session fixture passed');
}
