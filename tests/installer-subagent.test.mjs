import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readlink, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { once } from 'node:events';
import express from 'express';
import { attachApi } from '../backend/api.mjs';
import { createInstaller } from '../backend/installer.mjs';

const githubUrl = 'https://github.com/example/agents';
const commit = 'a'.repeat(40);
const claude = '---\nname: reviewer\ndescription: Review a change\n---\nRead the diff.\n';
const codex = 'name = "reviewer"\ndescription = "Review a change"\ndeveloper_instructions = "Read the diff."\n';
const files = {
  '.claude/agents/reviewer.md': claude,
  '.codex/agents/reviewer.toml': codex,
  'agents/notes.md': '# Documentation',
  'agents/settings.toml': '[agent]\ndeveloper_instructions = "Not a top-level field"\n',
  '.codex/agents/wrong.md': claude,
  '.claude/agents/wrong.toml': codex,
  '.claude-plugin/marketplace.json': '{"plugins":[{"name":"sample","source":"./plugins/sample"}]}',
  'plugins/sample/agents/internal.md': claude,
  'plugins/other/.codex-plugin/plugin.json': '{}',
  'plugins/other/agents/internal.toml': codex,
  'agents/missing-description.toml': 'name = "incomplete"\ndeveloper_instructions = "Not loadable by Codex"\n',
  'review-tools/triage.md': '---\nname: triage\ndescription: Triage issues\n---\nRead the issue.\n',
};

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'dotcode-subagents-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, 'home');
  const directory = path.join(root, 'data');
  const calls = [];
  const installerOptions = { home, searchPath: '', env: {},
    async run(program, args, { cwd }) {
      if (program === 'git') {
        calls.push(args);
        if (args.includes('checkout')) for (const [file, contents] of Object.entries(files)) {
          const target = path.join(cwd, file);
          await mkdir(path.dirname(target), { recursive: true });
          await writeFile(target, contents);
        }
      }
      if (args.includes('rev-parse')) return { stdout: commit + '\n' };
      return { stdout: '' };
    },
    async fetchRemote(url) {
      const pathname = new URL(url).pathname;
      if (pathname.includes('/commits/')) return Response.json({ sha: commit });
      if (pathname.endsWith(`/git/trees/${commit}`)) return Response.json({ tree: Object.keys(files).map(path => ({ path, type: 'blob', mode: '100644' })) });
      if (pathname.includes('/contents/')) {
        assert.equal(new URL(url).searchParams.get('ref'), commit);
        const file = pathname.split('/contents/')[1];
        return Response.json({ content: Buffer.from(files[file]).toString('base64') });
      }
      if (pathname.endsWith('/releases/latest')) return new Response(null, { status: 404 });
      return Response.json({ full_name: 'example/agents', topics: [] });
    },
  };
  return { home, directory, installer: createInstaller({ directory, ...installerOptions }), installerOptions, calls };
}

test('the Detector offers each standalone subagent for its native agent only', async t => {
  const { installer } = await fixture(t);
  const card = await installer.inspect(githubUrl);
  assert.ok(card.detection.badges.includes('Subagent'));
  const { candidates } = await installer.detect({ githubUrl }, card.detection);
  assert.deepEqual(candidates.filter(candidate => candidate.kind === 'subagent').map(({ recipe }) => [recipe.source.subpath, recipe.agent, recipe.version]), [
    ['.claude/agents/reviewer.md', 'claude', commit],
    ['.codex/agents/reviewer.toml', 'codex', commit],
    ['review-tools/triage.md', 'claude', commit],
  ]);
});

test('receipts manage only the selected native file at its pinned commit', async t => {
  const { installer, home, calls } = await fixture(t);
  const card = await installer.inspect(githubUrl);
  const { candidates } = await installer.detect({ githubUrl }, card.detection);
  const recipes = candidates.filter(candidate => candidate.kind === 'subagent').map(candidate => candidate.recipe);
  const install = (recipe, fields = {}) => installer.plan({ action: 'install', githubUrl, recipe, ...fields }, card.detection, 'mcp', true);
  await assert.rejects(install({ ...recipes[0], agent: 'codex' }), { code: 'INVALID_INPUT' });
  await assert.rejects(install({ ...recipes[0], version: 'b'.repeat(40) }), { code: 'INVALID_INPUT' });
  await assert.rejects(install(recipes[0], { agent: 'codex' }), { code: 'INVALID_INPUT' });
  const plans = [await install(recipes[0])];
  assert.equal(calls.length, 0);
  assert.match(plans[0].description, /Claude Code.*\.claude\/agents\/reviewer\.md/);
  await installer.execute(plans[0].id, 'mcp');
  const claudePath = path.join(home, '.claude/agents/reviewer.md');
  const codexPath = path.join(home, '.codex/agents/reviewer.toml');
  await assert.rejects(readFile(codexPath), { code: 'ENOENT' });
  await mkdir(path.dirname(codexPath), { recursive: true });
  await writeFile(codexPath, 'user file');
  await assert.rejects(install(recipes[1]), { code: 'CONFLICT' });
  assert.equal(await readFile(codexPath, 'utf8'), 'user file');
  await unlink(codexPath);
  await installer.execute((await install(recipes[1])).id, 'mcp');
  assert.deepEqual(calls.filter(args => args.includes('fetch')).map(args => args.at(-1)), [commit, commit]);
  const receipts = (await installer.snapshot()).receipts;
  assert.deepEqual(receipts.map(receipt => [receipt.kind, receipt.agent, receipt.version]), [
    ['subagent', 'claude', commit], ['subagent', 'codex', commit],
  ]);
  for (const [index, target, contents] of [[0, claudePath, claude], [1, codexPath, codex]]) {
    assert.equal(await readlink(target), receipts[index].storePath);
    assert.equal(await readFile(target, 'utf8'), contents);
  }
  assert.deepEqual((await installer.unmanaged()).items.filter(item => item.kind === 'subagent'), []);
  const [receipt] = receipts;
  const manage = (action, fields) => installer.plan({ action, componentId: receipt.id, ...fields });
  await assert.rejects(manage('disable', { agent: 'codex' }), { code: 'INVALID_INPUT' });
  await installer.execute((await manage('disable')).id);
  await assert.rejects(readFile(claudePath), { code: 'ENOENT' });
  assert.equal(await readFile(receipt.storePath, 'utf8'), claude);
  assert.equal(await readFile(codexPath, 'utf8'), codex);
  await installer.execute((await manage('enable')).id);
  const removal = await manage('uninstall');
  await unlink(claudePath);
  await writeFile(claudePath, 'user replacement');
  await assert.rejects(installer.execute(removal.id), { code: 'CONFLICT' });
  await assert.rejects(manage('disable'), { code: 'CONFLICT' });
  assert.equal(await readFile(claudePath, 'utf8'), 'user replacement');
  assert.equal((await installer.snapshot()).receipts[0].status, 'conflict');
  await unlink(claudePath);
  await installer.execute((await manage('uninstall')).id);
  assert.deepEqual((await installer.snapshot()).receipts.map(receipt => receipt.agent), ['codex']);
  await assert.rejects(readFile(receipt.storePath), { code: 'ENOENT' });
  assert.equal(await readFile(codexPath, 'utf8'), codex);
});

test('a saved Card lets MCP propose a subagent without installing until approval', async t => {
  const { home, directory, installer, installerOptions } = await fixture(t);
  const app = express();
  attachApi(app, { directory, installerOptions });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (route, body, headers = {}) => fetch(base + route, { method: 'POST',
    headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const added = await post('/api/catalog/cards', { githubUrl });
  const { item: card, error } = await added.json();
  assert.ok(added.ok, error);
  assert.equal(card.detection.subagents.length, 3);
  const pairing = (await readFile(path.join(directory, 'assistant-token'), 'utf8')).trim();
  const token = (await readFile(path.join(directory, 'mcp-token'), 'utf8')).trim();
  const call = async (name, args) => {
    const response = await post('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      { authorization: `Bearer ${token}`, accept: 'application/json, text/event-stream' });
    const { result } = await response.json();
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const { candidates } = await call('detect', { githubUrl });
  const { recipe } = candidates.find(candidate => candidate.kind === 'subagent' && candidate.recipe.agent === 'claude');
  const plan = await call('plan', { action: 'install', githubUrl, recipe });
  assert.equal(plan.status, 'pending');
  assert.ok(card.detection.badges.includes('Subagent'));
  assert.deepEqual(await installer.snapshot(), { receipts: [] });
  const approved = await post('/api/installer/approve', { planId: plan.planId }, { authorization: `Bearer ${pairing}` });
  assert.ok(approved.ok, await approved.text());
  assert.equal(await readFile(path.join(home, '.claude/agents/reviewer.md'), 'utf8'), claude);
});
