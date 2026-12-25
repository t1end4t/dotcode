import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

function startServer(t, directory, env) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'backend/server.ts'], {
    cwd: new URL('..', import.meta.url),
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ANTHROPIC_|CLAUDE_)/.test(key))),
      CLAUDE_CONFIG_DIR: directory, DOTCODE_CLAUDE_BINARY: path.resolve('node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude'), PORT: '0', HOST: undefined, DOTCODE_HOME: directory, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = once(child, 'close');
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  t.after(async () => {
    child.kill('SIGKILL');
    await closed;
    await rm(directory, { recursive: true, force: true });
  });
  return async pattern => {
    const deadline = Date.now() + 8000;
    while (!pattern.test(output) && Date.now() < deadline && child.exitCode === null) await setTimeout(50);
    assert.match(output, pattern);
    return output;
  };
}

test('development serves the connected UI and Assistant API on the same loopback origin', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-dev-'));
  const urlPattern = /DotCode: (http:\/\/127\.0\.0\.1:[1-9]\d*)/;
  const waitFor = startServer(t, directory, { NODE_ENV: 'development', BROWSER: 'none', DOTCODE_CODEX_BINARY: '/nonexistent/dotcode-test-codex' });
  const url = (await waitFor(urlPattern)).match(urlPattern)[1];
  const html = await fetch(url);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /src="\/src\/main\.tsx"/);
  const main = await fetch(`${url}/src/main.tsx`);
  assert.equal(main.status, 200);
  assert.match(await main.text(), /"MODE":\s*"development"/);
  const chat = await fetch(`${url}/api/ai/chat`, {
    method: 'POST', headers: { origin: url, 'content-type': 'application/json' }, body: '{}',
  });
  assert.equal(chat.status, 404);
  assert.match((await chat.json()).error, /Unknown API endpoint/);
  assert.equal((await (await fetch(`${url}/api/ai/session`)).json()).available, false);
  await assert.rejects(fetch(url.replace('127.0.0.1', '127.0.0.2')), error => error.cause?.code === 'ECONNREFUSED');
});

test('the Assistant offers the Claude Code router without Codex or a DotCode credential', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-claude-'));
  const config = path.join(directory, 'settings.json');
  await writeFile(config, JSON.stringify({ effortLevel: 'low', env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:12345/gateway',
    ANTHROPIC_AUTH_TOKEN: 'test-only-secret', ANTHROPIC_DEFAULT_OPUS_MODEL: 'local-opus' } }));
  const waitFor = startServer(t, directory, { NODE_ENV: 'production', DOTCODE_CODEX_BINARY: '/nonexistent' });
  const pattern = /DotCode: (http:\/\/127\.0\.0\.1:[1-9]\d*)/;
  const url = (await waitFor(pattern)).match(pattern)[1] + '/api/ai/session';
  const status = await (await fetch(url)).json();
  assert.equal(status.claude?.recipient, 'http://127.0.0.1:12345');
  assert.equal(status.claude.model, 'local-opus');
  assert.match(status.claude.version, /^\d+\.\d+\.\d+$/);
  assert.equal(status.claude.effort, 'low');
  assert.ok(status.claude.efforts['local-opus'].includes('high'));
  assert.doesNotMatch(JSON.stringify(status), /test-only-secret/);
  const body = { agent: 'Claude Code', mode: 'read', model: 'local-opus', message: 'Do not dispatch' };
  const post = data => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  assert.equal((await post(body)).status, 409);
  assert.equal((await post({ ...body, profileId: status.claude.id, model: 'other' })).status, 400);
  assert.equal((await post({ ...body, profileId: status.claude.id, effort: 'unsupported' })).status, 400);
  await writeFile(config, '{}');
  assert.equal((await post({ ...body, profileId: status.claude.id })).status, 409);
  assert.equal((await (await fetch(url)).json()).session, null);
});

test('Claude snapshots only its own configured aliases still listed by the gateway at startup', async t => {
  let combos = ['combo-old', 'combo-kept'];
  let requests = 0;
  const gateway = createServer((req, res) => {
    requests++;
    assert.equal(req.url, '/v1/models');
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers['x-api-key'], undefined);
    res.end(JSON.stringify({ data: [...combos.map(id => ({ id, owned_by: 'combo' })), { id: 'combo-codex', owned_by: 'combo' }, { id: 'unrelated', owned_by: 'other' }] }));
  });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  const boot = async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-combos-'));
    const waitFor = startServer(t, directory, { NODE_ENV: 'production', DOTCODE_CODEX_BINARY: '/nonexistent',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${gateway.address().port}/v1`, ANTHROPIC_AUTH_TOKEN: 'fixture-only',
      ANTHROPIC_DEFAULT_OPUS_MODEL: 'combo-old', ANTHROPIC_DEFAULT_SONNET_MODEL: 'combo-kept',
      ANTHROPIC_DEFAULT_HAIKU_MODEL: 'my-new-combo' });
    const pattern = /DotCode: (http:\/\/127\.0\.0\.1:[1-9]\d*)/;
    return (await waitFor(pattern)).match(pattern)[1] + '/api/ai/session';
  };
  const status = async url => (await (await fetch(url)).json()).claude;
  const first = await boot();
  assert.deepEqual((await status(first)).models, combos);
  combos = ['combo-kept', 'my-new-combo'];
  assert.deepEqual((await status(first)).models, ['combo-old', 'combo-kept']);
  const second = await boot();
  const profile = await status(second);
  assert.deepEqual(profile.models, combos);
  assert.equal(profile.model, '');
  for (const model of ['combo-old', 'combo-codex']) {
    const rejected = await fetch(second, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agent: 'Claude Code', mode: 'read', message: 'Do not dispatch', profileId: profile.id, model }) });
    assert.equal(rejected.status, 400);
  }
  assert.equal(requests, 2);
});

test('the development browser opens the local app without a pairing URL', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-browser-'));
  const browser = path.join(directory, 'browser.js');
  await writeFile(browser, `console.log('BROWSER_OPEN:' + process.argv.at(-1));`);
  const waitFor = startServer(t, directory, { NODE_ENV: 'development', BROWSER: browser });
  const launchPattern = /BROWSER_OPEN:(http:\/\/127\.0\.0\.1:[1-9]\d*)\n/;
  await waitFor(launchPattern);
});

test('explicit HOST exposes the listener but writes still require a loopback peer', { timeout: 15000 }, async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'dotcode-host-'));
  const waitFor = startServer(t, directory, { NODE_ENV: 'production', HOST: '0.0.0.0', APP_URL: 'http://example.test' });
  const output = await waitFor(/DotCode: http:\/\/127\.0\.0\.1:[1-9]\d*/);
  const port = Number(output.match(/DotCode: http:\/\/127\.0\.0\.1:(\d+)/)[1]);
  const local = `http://127.0.0.2:${port}`;
  const peer = Object.values(networkInterfaces()).flat().find(address => address.family === 'IPv4' && !address.internal);
  await t.test('a non-loopback socket cannot write with local headers', { skip: !peer && 'No non-loopback IPv4 interface' }, async () => {
    const status = await new Promise((resolve, reject) => {
      const req = request({ host: peer.address, port, path: '/api/catalog', method: 'PUT', headers: {
        host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-forwarded-for': '127.0.0.1', 'content-type': 'application/json',
      } }, res => {
        res.resume();
        resolve(res.statusCode);
      });
      req.on('error', reject);
      req.end('{"items":[]}');
    });
    assert.equal(status, 403);
  });
  assert.equal((await fetch(`${local}/api/catalog`, {
    method: 'PUT', headers: { 'content-type': 'application/json', origin: local }, body: '{"items":[]}',
  })).status, 200);
});
