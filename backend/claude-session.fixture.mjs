import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { once } from 'node:events';
import { access, readFile, writeFile } from 'node:fs/promises';
import express from 'express';
import { nativeClaude } from './claude-native.mjs';
import { attachApi } from './api.mjs';

async function fixture({ cwd, env, model }) {
  await writeFile(`${cwd}/CLAUDE.md`, 'FIXTURE_PROJECT_INSTRUCTIONS');
  await writeFile(`${cwd}/journal`, 'FIXTURE_PORT_CONFLICT\nFIXTURE_DUMMY_SECRET\n');
  process.env.ANTHROPIC_BASE_URL = `${env.ANTHROPIC_BASE_URL}/gateway`;
  process.env.ANTHROPIC_AUTH_TOKEN = 'fixture-provider-only';
  process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = model;
  const runtime = await nativeClaude();
  assert.ok(runtime.profile, runtime.reason);
  return { ...runtime, profile: { ...runtime.profile, demo: true, billing: 'Mock provider (no billing)' } };
}

export async function serveDemo(options) {
  const runtime = await fixture(options);
  const app = express();
  attachApi(app, { directory: "/fixture/dotcode", claudeRuntime: {
    ...runtime,
    run(args) {
      // Long enough to try Stop or queue a follow-up while the step runs.
      options.stage({ name: "mcp__dotcode__service_status", input: {} }, () => new Promise(resolve => setTimeout(resolve, 8000)));
      return runtime.run(args);
    },
  } });
  app.use(express.static("/app/dist"));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  createServer(client => {
    const target = connect(server.address().port, "127.0.0.1");
    client.on("error", () => target.destroy());
    target.on("error", () => client.destroy());
    client.on("close", () => target.destroy());
    target.on("close", () => client.destroy());
    client.pipe(target).pipe(client);
  }).listen("/bridge/demo.sock");
  await new Promise(resolve => server.once("close", resolve));
}

export async function checkSession(options) {
  const claudeRuntime = await fixture(options);
  const { profile } = claudeRuntime;
  const { stage } = options;
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAFklEQVR4nGNwmHCBJMQwqmFUw/DVAACYVKAQlYQxBgAAAABJRU5ErkJggg==';
  const app = express();
  const dispose = attachApi(app, { directory: '/fixture/dotcode', claudeRuntime });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/api/ai/session`;
  const post = (suffix, body) => fetch(url + suffix, { method: 'POST', headers: { 'content-type': 'application/json', connection: 'close' }, body: JSON.stringify(body) });
  const get = async () => (await fetch(url)).json();
  const start = async () => {
    const response = await post('', { agent: 'Claude Code', model: profile.model, profileId: profile.id, mode: 'read', cwd: options.cwd,
      message: 'Diagnose the fixture port conflict.', history: [{ role: 'assistant', text: 'FIXTURE_HISTORY' }], images: [image] });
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
    assert.deepEqual((await get()).claude, profile);
    assert.equal((await post('', { agent: 'Claude Code', message: 'Diagnose', mode: 'ask' })).status, 409);
    assert.equal((await post('', { message: 'No agent substitution' })).status, 503);
    const running = stage({ name: 'mcp__dotcode__service_status', input: {} });
    const { id } = await start();
    const completed = await until(session => session?.state === 'Unresolved');
    assert.equal(completed.id, id);
    assert.equal(completed.reply, 'fixture complete');
    // Like Codex: DotCode tools run without a prompt, and the turn carries history, images and the DotCode role.
    assert.deepEqual(completed.activity[0], { id: 0, tool: 'service_status', state: 'done' });
    assert.doesNotMatch(JSON.stringify(completed), /fixture-provider-only/);
    assert.equal(completed.settings.recipient, profile.recipient);
    assert.equal(running.recipient, completed.settings.recipient);
    assert.ok(running.seen.has('FIXTURE_HISTORY') && running.seen.has('DotCode Assistant') && running.sawImage);
    assert.ok(!running.seen.has('FIXTURE_PROJECT_INSTRUCTIONS'));
    const advertised = [...running.advertised];
    assert.ok(advertised.includes('mcp__dotcode__repo_info') && !advertised.includes('mcp__dotcode__plan'));
    assert.ok(!advertised.includes('Bash') && !advertised.includes('Write'));
    assert.ok(profile.efforts[profile.model].includes('low'));
    const submitNative = (mode, extra = {}) => post('', { agent: 'Claude Code', profileId: profile.id,
      model: profile.model, effort: 'low', cwd: options.cwd, mode, message: 'Work with the fixture file.', ...extra });
    const file = `${options.cwd}/native-note`;
    const write = { name: 'Write', input: { file_path: file, content: 'approved fixture' } };
    for (const decision of ['decline', 'accept']) {
      const observed = stage(write);
      const started = await submitNative('ask');
      assert.equal(started.status, 202);
      const pending = await until(session => session.state !== 'Investigating');
      assert.equal(pending.state, 'Approval needed', JSON.stringify(pending));
      assert.equal(pending.settings.effort, 'low');
      assert.equal(pending.approval.kind, 'file');
      assert.ok(pending.approval.diff.includes('approved fixture'));
      await assert.rejects(access(file), { code: 'ENOENT' });
      const approval = `/${pending.id}/approval`;
      assert.equal((await post(approval, { approvalId: pending.approval.id, decision: 'acceptForSession' })).status, 400);
      assert.equal((await post(approval, { approvalId: pending.approval.id, decision })).status, 200);
      const finished = await until(session => session.state === 'Unresolved');
      assert.equal(finished.reply, 'fixture complete');
      assert.ok(!observed.seen.has('FIXTURE_PROJECT_INSTRUCTIONS'));
      assert.equal(finished.activity[0].state, decision === 'accept' ? 'done' : 'declined');
      assert.match(finished.activity[0].diff, /^\+approved fixture$/m);
      if (decision === 'accept') assert.equal(await readFile(file, 'utf8'), 'approved fixture');
      else await assert.rejects(access(file), { code: 'ENOENT' });
    }
    // Step evidence: the agent's note, the command and its output, without the provider credential.
    stage({ name: 'Bash', input: { command: 'echo FIXTURE_OUT; echo "$ANTHROPIC_AUTH_TOKEN"', description: 'Print the fixture marker' } });
    const ran = await submitNative('ask');
    assert.equal(ran.status, 202);
    const command = await until(session => session.state !== 'Investigating');
    assert.equal(command.approval.kind, 'command');
    assert.equal((await post(`/${command.id}/approval`, { approvalId: command.approval.id, decision: 'accept' })).status, 200);
    const evidence = (await until(session => session.state === 'Unresolved')).activity[0];
    assert.equal(evidence.state, 'done');
    assert.equal(evidence.note, 'Print the fixture marker');
    assert.match(evidence.output, /FIXTURE_OUT\n\[redacted\]/);
    assert.doesNotMatch(JSON.stringify((await get()).session), /fixture-provider-only/);
    const read = stage({ name: 'Read', input: { file_path: file } });
    assert.equal((await submitNative('read')).status, 202);
    const inspect = await until(session => session.state !== 'Investigating');
    assert.equal(inspect.state, 'Approval needed');
    assert.equal(inspect.approval.kind, 'read');
    assert.equal((await post(`/${inspect.id}/approval`, { approvalId: inspect.approval.id, decision: 'accept' })).status, 200);
    assert.equal((await until(session => session.state === 'Unresolved')).reply, 'fixture complete');
    assert.ok(!read.advertised.has('Bash') && !read.advertised.has('Write') && !read.advertised.has('Edit'));
    // A message sent mid-run waits for the current reply, then continues the same Claude conversation.
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    const queued = stage({ name: 'mcp__dotcode__service_status', input: {}, before: () => gate });
    const first = await start();
    await until(session => session?.id === first.id && queued.requests === 1);
    const followUp = text => post(`/${first.id}/messages`, { text });
    assert.equal((await followUp(' ')).status, 400);
    const accepted = await followUp('Also check FIXTURE_FOLLOW_UP.');
    assert.equal(accepted.status, 200);
    assert.deepEqual((await accepted.json()).followUps, [{ text: 'Also check FIXTURE_FOLLOW_UP.', state: 'queued' }]);
    assert.ok(!queued.seen.has('FIXTURE_FOLLOW_UP'));
    resume();
    const answered = await until(session => session.state === 'Unresolved');
    assert.equal(answered.reply, 'fixture complete');
    assert.deepEqual(answered.followUps, [{ text: 'Also check FIXTURE_FOLLOW_UP.', state: 'sent', reply: 'fixture complete' }]);
    assert.equal(queued.requests, 3);
    assert.ok(queued.seen.has('FIXTURE_FOLLOW_UP'));
    assert.equal((await followUp('Too late')).status, 409);
    const paused = new Promise(resolve => { release = resolve; });
    let disconnected;
    const stopped = stage({ name: 'mcp__dotcode__service_status', input: {}, before: response => {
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
