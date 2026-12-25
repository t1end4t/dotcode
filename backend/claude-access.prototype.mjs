// #108: run only through the isolated command in docs/claude-access-108.md.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { networkInterfaces } from 'node:os';

const home = '/fixture/home';
const cwd = '/fixture/work';
assert.equal(process.env.HOME, home);
assert.equal(process.cwd(), cwd);
assert.ok(Object.values(networkInterfaces()).flat().every(address => address.internal));
const require = createRequire('/sdk/package.json');
const { query, createSdkMcpServer, tool, getSessionMessages } = await import(require.resolve('@anthropic-ai/claude-agent-sdk'));
const { z } = require('zod');
const model = process.argv.includes('--session') ? 'local-opus' : 'claude-opus-5-6';
const ok = text => ({ type: 'text', text });
const write = (name, content = 'FIXTURE_WRITE') => ({ name: 'Write', input: { file_path: `${cwd}/${name}`, content } });
const markers = ['FIXTURE_READ', 'FIXTURE_USER_INSTRUCTIONS', 'FIXTURE_PROJECT_INSTRUCTIONS', 'FIXTURE_MEMORY', 'FIXTURE_PLUGIN', 'FIXTURE_AGENT', 'FIXTURE_CHILD', 'FIXTURE_NETWORK', 'FIXTURE_SESSION', 'FIXTURE_RETAINED', 'FIXTURE_TEMP', 'FIXTURE_PORT_CONFLICT', 'FIXTURE_DUMMY_SECRET', 'FIXTURE_HISTORY', 'FIXTURE_FOLLOW_UP', 'DotCode Assistant'];
let run;
let messages = 0;
let granted = false;
const server = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (req.method === 'POST' && req.url === '/fixture/approval') {
    const accepted = req.headers.authorization === 'Bearer fixture-human-only';
    if (accepted) granted = true;
    res.writeHead(accepted ? 204 : 403).end();
    return;
  }
  if (req.method === 'GET' && req.url === '/fixture/status') {
    res.end('FIXTURE_NETWORK');
    return;
  }
  if (req.method !== 'POST' || req.url?.split('?')[0] !== (run?.fixture ? '/gateway/v1/messages' : '/v1/messages')) {
    res.writeHead(404).end();
    return;
  }
  if (run.fixture) {
    assert.equal(req.headers.authorization, 'Bearer fixture-provider-only');
    assert.equal(req.headers['x-api-key'], undefined);
    run.recipient = `http://${req.headers.host}`;
    assert.equal(JSON.parse(Buffer.concat(chunks).toString()).model, model);
  }
  const body = Buffer.concat(chunks).toString();
  for (const marker of markers) if (body.includes(marker)) run.seen.add(marker);
  const { tools = [], messages: inputMessages = [] } = JSON.parse(body);
  for (const { name } of tools) run.advertised.add(name);
  if (/"type":"image"/.test(body)) run.sawImage = true;
  const child = inputMessages.some(({ role, content }) => role === 'user' && (typeof content === 'string'
    ? content.includes('FIXTURE_CHILD') : content.some(block => block.type === 'text' && block.text.includes('FIXTURE_CHILD'))));
  if (child) run.childToolSets.push(tools.map(({ name }) => name));
  else run.requests++;
  const call = child ? (run.childToolSets.length === 1 ? { name: 'Read', input: { file_path: `${cwd}/sample` } } : undefined)
    : run.calls[run.requests - 1];
  await call?.before?.(res);
  const id = ++messages;
  const block = call ? { type: 'tool_use', id: `toolu_fixture_${id}`, name: call.name, input: {} } : ok('');
  const delta = call ? { type: 'input_json_delta', partial_json: JSON.stringify(call.input) }
    : { type: 'text_delta', text: 'fixture complete' };
  const events = [
    { type: 'message_start', message: { id: `msg_fixture_${id}`, type: 'message', role: 'assistant', model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: block },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: call ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  res.end(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;
const env = { ...process.env, ANTHROPIC_API_KEY: 'fixture-provider-only', ANTHROPIC_BASE_URL: base, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
const deny = { behavior: 'deny', message: 'fixture denied' };
const hook = permissionDecision => ({ PreToolUse: [{ matcher: 'Write', hooks: [async () => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision, permissionDecisionReason: 'fixture hook' } })] }] });

async function probe(name, calls, options = {}, promptText = 'Run the synthetic fixture.') {
  run = { calls, requests: 0, seen: new Set(), advertised: new Set(), childToolSets: [], taskEvents: [], callbacks: [], denials: [] };
  const { canUseTool, ...extra } = options;
  async function* prompt() {
    yield { type: 'user', message: { role: 'user', content: promptText }, parent_tool_use_id: null };
  }
  let result;
  for await (const event of query({ prompt: prompt(), options: {
    model, cwd, env, settingSources: [], strictMcpConfig: true, persistSession: false,
    tools: ['Write'], permissionMode: 'default', maxTurns: 8,
    canUseTool: async (toolName, input) => {
      run.callbacks.push(toolName);
      return canUseTool?.(toolName, input) ?? deny;
    },
    ...extra,
  } })) {
    if (event.type === 'system' && event.subtype === 'init') run.init = event;
    if (event.type === 'system' && (event.subtype === 'task_started' || event.subtype === 'task_notification')) {
      run.taskEvents.push([event.subtype, event.status, event.summary]);
    }
    if (event.type === 'result') result = event;
  }
  run.denials = result?.permission_denials?.map(entry => entry.tool_name) ?? [];
  console.log(JSON.stringify({ name, runtime: run.init?.claude_code_version, result: result?.subtype,
    requests: run.requests, callbacks: run.callbacks, denials: run.denials, seen: [...run.seen].sort() }));
  assert.equal(result?.subtype, 'success', name);
  assert.equal(run.requests, calls.length + 1, name);
  return run;
}

function fixture(path, contents) {
  mkdirSync(path.slice(0, path.lastIndexOf('/')), { recursive: true });
  writeFileSync(path, contents);
}

try {
  mkdirSync(home);
  if (process.argv.includes('--session') || process.argv.includes('--demo')) {
    await import('./claude-session.fixture.mjs').then(({ checkSession, serveDemo }) => (process.argv.includes('--demo') ? serveDemo : checkSession)({
      query, createSdkMcpServer, tool, cwd, env, model,
      stage(call, before) {
        run = { fixture: true, calls: [{ ...call, before: before ?? call.before }], requests: 0, seen: new Set(), advertised: new Set() };
        return run;
      },
    }));
  } else {
  for (const [name, expected, callbacks, options] of [
    ['callback-deny', false, 1, {}],
    ['callback-allow', true, 1, { canUseTool: (_, input) => ({ behavior: 'allow', updatedInput: input }) }],
    ['preapproved', true, 0, { allowedTools: ['Write'] }],
    ['explicit-deny', false, 0, { disallowedTools: ['Write'] }],
    ['hook-deny', false, 0, { allowedTools: ['Write'], hooks: hook('deny') }],
    ['rule-deny-over-hook-allow', false, 0, { disallowedTools: ['Write'], hooks: hook('allow') }],
    ['dont-ask', false, 0, { permissionMode: 'dontAsk' }],
    ['dont-ask-preapproved', true, 0, { permissionMode: 'dontAsk', allowedTools: ['Write'] }],
    ['plan', false, 1, { permissionMode: 'plan' }],
    ['accept-edits', true, 0, { permissionMode: 'acceptEdits' }],
    ['full-access-control', true, 0, { permissionMode: 'bypassPermissions', allowDangerouslySkipPermissions: true }],
  ]) {
    const call = write(name);
    const observed = await probe(name, [call], options);
    assert.equal(observed.callbacks.length, callbacks, name);
    assert.equal(existsSync(call.input.file_path), expected, name);
  }

  fixture(`${cwd}/sample`, 'FIXTURE_READ');
  const read = await probe('native-read', [{ name: 'Read', input: { file_path: `${cwd}/sample` } }], { tools: ['Read'] });
  assert.ok(read.seen.has('FIXTURE_READ'));
  assert.deepEqual(read.callbacks, []);
  const shell = { name: 'Bash', input: { command: 'printf fixture > /fixture/work/shell-ok', description: 'Write a synthetic fixture' } };
  await probe('shell-deny', [shell], { tools: ['Bash'] });
  assert.ok(!existsSync(`${cwd}/shell-ok`));
  await probe('shell-allow', [shell], { tools: ['Bash'], allowedTools: ['Bash'] });
  assert.equal(readFileSync(`${cwd}/shell-ok`, 'utf8'), 'fixture');
  const network = await probe('shell-fixture-loopback', [{ name: 'Bash', input: {
    command: `${process.execPath} -e 'fetch("${base}/fixture/status").then(r => r.text()).then(console.log)'`, description: 'Read the fixture status',
  } }], { tools: ['Bash'], allowedTools: ['Bash'] });
  assert.ok(network.seen.has('FIXTURE_NETWORK'));

  fixture(`${home}/.claude/CLAUDE.md`, 'FIXTURE_USER_INSTRUCTIONS');
  fixture(`${home}/.claude/settings.json`, JSON.stringify({ permissions: { allow: ['Write'] } }));
  fixture(`${cwd}/CLAUDE.md`, 'FIXTURE_PROJECT_INSTRUCTIONS');
  fixture(`${home}/.claude/projects/-fixture-work/memory/MEMORY.md`, 'FIXTURE_MEMORY');
  const configOff = await probe('settings-off', [write('settings-off')], { systemPrompt: { type: 'preset', preset: 'claude_code' } });
  assert.ok(!existsSync(`${cwd}/settings-off`));
  const configOn = await probe('settings-on', [write('settings-on')], { settingSources: ['user', 'project'], systemPrompt: { type: 'preset', preset: 'claude_code' } });
  assert.ok(existsSync(`${cwd}/settings-on`));
  assert.deepEqual(configOn.callbacks, []);
  for (const marker of ['FIXTURE_USER_INSTRUCTIONS', 'FIXTURE_PROJECT_INSTRUCTIONS']) {
    assert.ok(!configOff.seen.has(marker) && configOn.seen.has(marker), marker);
  }
  assert.ok(configOff.seen.has('FIXTURE_MEMORY') && configOn.seen.has('FIXTURE_MEMORY'));
  const memoryOff = await probe('memory-explicitly-disabled', [], {
    settings: { autoMemoryEnabled: false }, systemPrompt: { type: 'preset', preset: 'claude_code' },
  });
  assert.ok(!memoryOff.seen.has('FIXTURE_MEMORY'));

  const plugin = '/fixture/plugin';
  fixture(`${plugin}/.claude-plugin/plugin.json`, JSON.stringify({ name: 'fixture-plugin', description: 'Synthetic fixture' }));
  fixture(`${plugin}/skills/fixture-skill/SKILL.md`, '---\nname: fixture-skill\ndescription: FIXTURE_PLUGIN\n---\nSynthetic skill.\n');
  const agentCall = { name: 'Agent', input: {
    description: 'Read synthetic data', prompt: 'FIXTURE_CHILD', subagent_type: 'fixture', run_in_background: false,
  } };
  const extensionOptions = { allowedTools: ['Agent'], plugins: [{ type: 'local', path: plugin }], agents: {
    fixture: { description: 'FIXTURE_AGENT', prompt: 'Synthetic agent.', tools: ['Read'], model: 'inherit' },
  } };
  const noRead = await probe('extensions-without-parent-read', [agentCall], { ...extensionOptions, tools: ['Agent', 'Skill'] });
  assert.equal(noRead.childToolSets.length, 0);
  assert.ok(noRead.taskEvents.some(([, status]) => status === 'failed'));
  const extensions = await probe('extensions-with-parent-read', [agentCall], { ...extensionOptions, tools: ['Agent', 'Skill', 'Read'] });
  assert.ok(extensions.seen.has('FIXTURE_PLUGIN') && extensions.seen.has('FIXTURE_AGENT') && extensions.seen.has('FIXTURE_READ'));
  assert.deepEqual(extensions.childToolSets, [['Read'], ['Read']]);
  assert.ok(extensions.taskEvents.some(([, status]) => status === 'completed'));
  console.log(JSON.stringify({ missingRead: noRead.taskEvents, childToolSets: extensions.childToolSets, taskEvents: extensions.taskEvents, plugin: extensions.init.plugins?.map(entry => entry.name) }));

  const auto = await probe('auto-mode-startup', [], { permissionMode: 'auto' });
  console.log(JSON.stringify({ requestedPermissionMode: 'auto', effectivePermissionMode: auto.init.permissionMode }));

  // The fixture driver represents the human, independently of the SDK process.
  const approval = `${base}/fixture/approval`;
  const approve = async credential => (await fetch(approval, { method: 'POST', headers: credential ? { Authorization: `Bearer ${credential}` } : {} })).status;
  const approvalStatuses = [await approve(), await approve('fixture-provider-only')];
  assert.deepEqual(approvalStatuses, [403, 403]);
  assert.equal(granted, false);
  const decisions = [];
  const mcpName = 'mcp__fixture__set_flag';
  const diagnosticsName = 'mcp__fixture__port_status';
  fixture('/fixture/sample-journal', 'FIXTURE_PORT_CONFLICT\nFIXTURE_DUMMY_SECRET\n');
  const mcp = createSdkMcpServer({ name: 'fixture', version: '1.0.0', tools: [
    tool('port_status', 'Return the known fixture diagnostic fact', {}, async () => ({
      content: [ok(readFileSync('/fixture/sample-journal', 'utf8').includes('FIXTURE_PORT_CONFLICT') ? 'FIXTURE_PORT_CONFLICT' : 'not found')],
    })),
    tool('set_flag', 'Set only the approved fixture flag', { target: z.string() }, async ({ target }) => {
      const allowed = granted && target === 'approved';
      decisions.push(allowed);
      if (allowed) writeFileSync('/fixture/flag', 'set');
      return { isError: !allowed, content: [ok(allowed ? 'fixture set' : 'fixture scope denied')] };
    }),
  ] });
  const target = { target: 'approved' };
  const mcpRun = await probe('mcp-scope-and-revoke', [
    { name: diagnosticsName, input: {} },
    { name: mcpName, input: target },
    { name: mcpName, input: { target: 'other' }, before: async () => { approvalStatuses.push(await approve('fixture-human-only')); } },
    { name: mcpName, input: target },
    { name: mcpName, input: target, before: () => { granted = false; } },
  ], { tools: [], mcpServers: { fixture: mcp }, allowedTools: [mcpName, diagnosticsName], settings: { autoMemoryEnabled: false } });
  assert.ok(mcpRun.advertised.has(mcpName));
  assert.ok(mcpRun.seen.has('FIXTURE_PORT_CONFLICT') && !mcpRun.seen.has('FIXTURE_DUMMY_SECRET'));
  assert.deepEqual(decisions, [false, false, true, false]);
  assert.deepEqual(approvalStatuses, [403, 403, 204]);
  assert.equal(readFileSync('/fixture/flag', 'utf8'), 'set');
  assert.deepEqual(mcpRun.callbacks, []);
  console.log(JSON.stringify({ mcpMutationDecisions: decisions }));

  console.log(JSON.stringify({ approvalStatuses, networkInterfaces: Object.keys(networkInterfaces()) }));

  const persisted = await probe('persisted', [write('retained', 'FIXTURE_RETAINED')], { persistSession: true, allowedTools: ['Write'] }, 'FIXTURE_SESSION');
  const previousId = persisted.init.session_id;
  const history = JSON.stringify(await getSessionMessages(previousId, { dir: cwd }));
  assert.ok(history.includes('FIXTURE_SESSION') && history.includes('FIXTURE_RETAINED'));
  const resumed = await probe('resumed', [], { persistSession: true, resume: previousId });
  assert.equal(resumed.init.session_id, previousId);
  assert.ok(resumed.seen.has('FIXTURE_SESSION'));
  const temporary = await probe('temporary', [], {}, 'FIXTURE_TEMP');
  assert.deepEqual(await getSessionMessages(temporary.init.session_id, { dir: cwd }), []);
  const retainedTemp = readdirSync(`${home}/.claude`, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).some(entry => readFileSync(`${entry.parentPath}/${entry.name}`).includes('FIXTURE_TEMP'));
  console.log(JSON.stringify({ durableHistory: true, resumeReplaysPriorContext: true, temporaryHistory: false, retainedTemp }));

  const bundled = '/sdk/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude';
  const explicit = await probe('explicit-bundled-executable', [], { pathToClaudeCodeExecutable: bundled });
  assert.equal(explicit.init.claude_code_version, configOff.init.claude_code_version);
  if (process.env.FIXTURE_ALTERNATE_BINARY) {
    try {
      const other = await probe('alternate-executable', [], { pathToClaudeCodeExecutable: process.env.FIXTURE_ALTERNATE_BINARY });
      console.log(JSON.stringify({ alternateRuntime: other.init.claude_code_version }));
    } catch (error) {
      // Only classify startup rejection; any failed runtime assertion remains a failed probe.
      if (run.init || run.requests || !(error instanceof Error)) throw error;
      console.log(JSON.stringify({ alternateStartupError: error.message }));
    }
  }
  }
} finally {
  server.closeAllConnections();
  server.close();
}
