import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { findInstalledAgent } from './codex-native.mjs';
import { claudeInstructions } from './chat.mjs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual, promisify } from 'node:util';

const exec = promisify(execFile);
const effortLevels = ['low', 'medium', 'high', 'xhigh', 'max'];

const validModel = model => typeof model === 'string' && /^[a-zA-Z0-9][\w.:/-]{0,127}$/.test(model);

// Take a connection as a unit. Never pair a shell credential with a different settings-file URL.
async function connection() {
  const directory = process.env.CLAUDE_CONFIG_DIR || path.join(homedir(), '.claude');
  if (!path.isAbsolute(directory)) return;
  let settings = {};
  try { settings = JSON.parse(await readFile(path.join(directory, 'settings.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const saved = settings.env ?? {};
  const keys = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'];
  const shell = keys.some(key => process.env[key] !== undefined);
  const source = shell ? process.env : saved;
  if (shell && keys.some(key => saved[key] !== undefined && saved[key] !== source[key])) return;
  if (settings.apiKeyHelper || [saved, process.env].some(env => Object.keys(env).some(key =>
    /^(CLAUDE_CODE_USE_|CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_(PROFILE|CUSTOM_HEADERS|FEDERATION_RULE_ID))/.test(key) && env[key]))) return;
  const { ANTHROPIC_BASE_URL: base, ANTHROPIC_API_KEY: key, ANTHROPIC_AUTH_TOKEN: token } = source;
  if (!!key === !!token || typeof (key || token) !== 'string' || !/^\S+$/.test(key || token) || /^sk-ant-oat/.test(key || token)) return;
  if (base !== undefined && typeof base !== 'string') return;
  const url = new URL(base ?? 'https://api.anthropic.com');
  const direct = url.origin === 'https://api.anthropic.com';
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      (direct && (!key || url.pathname !== '/'))) return;
  const configured = name => process.env[name] ?? saved[name];
  const env = { ANTHROPIC_BASE_URL: url.href.replace(/\/$/, ''), ...(key ? { ANTHROPIC_API_KEY: key } : { ANTHROPIC_AUTH_TOKEN: token }) };
  // Only connection and model settings cross into Claude, not hooks, projects or permissions.
  const aliases = {};
  for (const name of new Set([...Object.keys(saved), ...Object.keys(process.env), 'ANTHROPIC_MODEL'])) {
    if (name !== 'ANTHROPIC_MODEL' && !/^ANTHROPIC_DEFAULT_[A-Z0-9_]+_MODEL$/.test(name)) continue;
    const value = configured(name) ?? (name === 'ANTHROPIC_MODEL' ? settings.model : undefined);
    if (!value) continue;
    if (!validModel(value)) return;
    aliases[name] = value;
  }
  const effort = configured('CLAUDE_CODE_EFFORT_LEVEL') ?? settings.effortLevel;
  if (effort && !effortLevels.includes(effort)) return;
  if (effort) env.CLAUDE_CODE_EFFORT_LEVEL = effort;
  const catalog = local && /^\/(v1\/?)?$/.test(url.pathname) ? `${url.origin}/v1/models` : undefined;
  return { env: { ...env, ...aliases }, direct, catalog, recipient: url.origin,
    billing: direct ? 'Anthropic API' : 'Gateway · upstream account and billing unknown',
    configuration: shell ? 'Claude Code environment' : 'Claude Code user settings' };
}

// Turns keep the user's home and session bus so approved commands (systemctl --user) work.
// Claude's own configuration stays in a disposable directory; model discovery gets no session at all.
function launchEnv(env, scratch, native = false) {
  const session = native ? Object.fromEntries(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'LANG']
    .filter(name => process.env[name]).map(name => [name, process.env[name]])) : {};
  return { ...env, ...session, HOME: native ? homedir() : scratch, CLAUDE_CONFIG_DIR: path.join(scratch, '.claude'),
    PATH: process.env.PATH, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
}

// Control messages only. No user prompt, account lookup or model turn.
async function discover(binary, { env, direct }) {
  const cwd = await mkdtemp(path.join(tmpdir(), 'dotcode-claude-check-'));
  try {
    const result = exec(binary, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
      '--bare', '--setting-sources', '', '--strict-mcp-config', '--tools', '', '--no-session-persistence', '--permission-mode', 'dontAsk'],
    { cwd, env: launchEnv(env, cwd), timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 1024 * 1024 });
    result.child.stdin.on('error', () => {});
    result.child.stdin.end(['list_models', 'get_settings', 'initialize'].map(subtype =>
      JSON.stringify({ type: 'control_request', request_id: subtype, request: { subtype } }) + '\n').join(''));
    const replies = new Map();
    for (const line of (await result).stdout.trim().split('\n')) {
      const { type, response } = JSON.parse(line);
      if (type === 'control_response' && response?.subtype === 'success') replies.set(response.request_id, response.response);
    }
    const init = replies.get('initialize');
    const version = init?.claude_code_version;
    const applied = replies.get('get_settings')?.applied;
    if (!/^\d+\.\d+\.\d+$/.test(version) || !applied) throw new Error('Missing Claude startup settings.');
    const resolve = value => typeof value === 'string' ? value.replace(/\[1m\]$/i, '') : '';
    const model = resolve(applied.model);
    const choices = new Map();
    for (const row of replies.get('list_models').models) {
      const id = resolve(row.resolvedModel ?? row.value);
      if (row.disabled || !validModel(id) || row.value === 'default') continue;
      // The CLI also advertises stock models when a gateway maps only some families.
      if (!direct && !(env[`ANTHROPIC_DEFAULT_${row.value.toUpperCase()}_MODEL`] === id ||
          (env.ANTHROPIC_MODEL && model === id))) continue;
      choices.set(id, row.supportsEffort && Array.isArray(row.supportedEffortLevels)
        ? row.supportedEffortLevels.filter(value => effortLevels.includes(value)) : []);
    }
    return { version, nativeTools: init.hook_on_failure_supported === true, model, effort: effortLevels.includes(applied.effort) ? applied.effort : null, choices };
  } finally { await rm(cwd, { recursive: true, force: true }); }
}

export async function nativeClaude() {
  const selected = await connection().catch(() => null);
  if (!selected) return { reason: 'No eligible Claude Code connection. Check your API or gateway settings and restart DotCode. Subscription login is not supported.' };
  const { env, catalog, recipient, billing, configuration } = selected;
  let binary, sdk, discovery, zod;
  try {
    const command = process.env.DOTCODE_CLAUDE_BINARY || await findInstalledAgent('claude');
    if (!command || !path.isAbsolute(command)) return { reason: 'Install Claude Code on the server PATH and restart DotCode.' };
    binary = await realpath(command);
    sdk = await import('@anthropic-ai/claude-agent-sdk');
    discovery = await discover(binary, selected);
    if (!discovery.nativeTools) return { reason: 'Update Claude Code to use it in DotCode, then restart DotCode.' };
    zod = (await import('zod')).z;
  } catch { return { reason: 'Claude Code could not list models. Check the installed CLI and Agent SDK, then restart DotCode.' }; }
  const { choices, version, model, effort } = discovery;
  if (catalog) {
    try {
      const response = await fetch(catalog, { redirect: 'error', signal: AbortSignal.timeout(2000) });
      if (!response.ok) throw new Error();
      const { data } = await response.json();
      if (!Array.isArray(data)) throw new Error();
      const listed = new Set(data.map(entry => entry?.id));
      for (const id of choices.keys()) if (!listed.has(id)) choices.delete(id);
    } catch { return { reason: 'Could not list local gateway models. Check the gateway and restart DotCode.' }; }
  }
  if (!choices.size) return { reason: 'No configured Claude models available. Check your aliases and restart DotCode.' };
  return {
    profile: { id: randomUUID(), agent: 'Claude Code', recipient, billing, configuration, version,
      models: [...choices.keys()], efforts: Object.fromEntries(choices), model: choices.has(model) ? model : '', effort },
    current: async () => isDeepStrictEqual(selected, await connection().catch(() => null)),
    run: args => runClaude(sdk, zod, binary, env, version, args),
  };
}

const lines = (prefix, text) => String(text ?? '').split('\n').map(line => prefix + line).join('\n');
// Readable change for review and the step: removed lines, then added lines.
const fileDiff = (name, input) => `${name === 'Write' ? 'write' : 'update'} ${input.file_path}\n` + (name === 'Write' ? lines('+', input.content)
  : `${lines('-', input.old_string)}\n${lines('+', input.new_string)}`);
// Filtered output: the tail a person needs, never the provider credential that approved commands inherit.
const filtered = (response, secrets) => {
  const text = typeof response === 'string' ? response : [response?.stdout, response?.stderr].filter(Boolean).join('\n') ||
    (Array.isArray(response?.filenames) ? response.filenames.join('\n') : response?.file?.content ?? (typeof response?.content === 'string' ? response.content : ''));
  return secrets.reduce((output, secret) => output.replaceAll(secret, '[redacted]'), text).slice(-4000);
};

// Never inherit native allow rules. Gate even tools the CLI normally runs without canUseTool.
function gatedTools(mode, signal, onApproval, onActivity, secrets) {
  const tools = ['Read', 'Glob', 'Grep'];
  if (mode === 'ask') tools.push('Edit', 'Write', 'Bash');
  const steps = new Map();
  let nextStep = 100;
  const before = async ({ tool_name: name, tool_input: input, tool_use_id: id, cwd }) => {
    const deny = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Not approved.' } };
    // DotCode tools need no prompt (changes go through Plans); every native tool asks once per call.
    if (!signal.aborted && name.startsWith('mcp__dotcode__')) return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
    if (signal.aborted || !tools.includes(name) || !input || input.run_in_background || steps.has(id)) return deny;
    const kind = name === 'Bash' ? 'command' : ['Edit', 'Write'].includes(name) ? 'file' : ['Glob', 'Grep'].includes(name) ? 'search' : 'read';
    const details = kind === 'file' ? fileDiff(name, input) : JSON.stringify(input, null, 2);
    if (details.length > 32000) return deny;
    const title = kind === 'command' ? input.command : kind === 'search' ? `${input.pattern}${input.path ? ` in ${input.path}` : ''}` : input.file_path ?? name;
    const step = { id: nextStep++, kind, title: String(title).slice(0, 500),
      ...(typeof input.description === 'string' && { note: input.description.slice(0, 300) }), ...(kind === 'file' && { diff: details }) };
    steps.set(id, step);
    onActivity({ ...step, state: 'running' });
    const decision = await onApproval({ kind: kind === 'search' ? 'read' : kind, cwd, once: true, reason: `${name} · Native tool results go directly to your provider.`,
      ...(kind === 'file' ? { diff: details } : { command: kind === 'command' ? input.command : details }) });
    if (signal.aborted || decision !== 'accept') {
      onActivity({ ...step, state: 'declined' });
      steps.delete(id);
      return deny;
    }
    step.approved = true;
    onActivity({ ...step, state: 'running' });
    return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
  };
  const after = async ({ tool_use_id: id, hook_event_name: event, tool_response: response, error }) => {
    const step = steps.get(id);
    // Edits already show their diff; every other step shows its output.
    const failed = event !== 'PostToolUse';
    const output = step && (failed || step.kind !== 'file') && filtered(failed ? error : response, secrets);
    if (step) onActivity({ ...step, state: event === 'PostToolUse' ? 'done' : 'failed', ...(output && { output }) });
    return {};
  };
  return { tools, hooks: {
    PreToolUse: [{ hooks: [before], onFailure: 'block', timeout: 1800 }],
    PostToolUse: [{ hooks: [after] }], PostToolUseFailure: [{ hooks: [after] }],
  } };
}

// One Claude turn with the same input as a Codex dock turn: DotCode context, history and images.
async function runClaude({ query, createSdkMcpServer, tool }, z, binary, env, version,
  { input, images = [], model, effort, signal, onActivity, operations, mode, folder, onApproval, next }) {
  const scratch = await mkdtemp(path.join(tmpdir(), 'dotcode-claude-'));
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  signal.addEventListener('abort', abort, { once: true });
  const inputs = [];
  let wake = () => {};
  try {
    signal.throwIfAborted();
    let nextId = 0;
    const tools = operations.map(({ name, description, inputSchema, call }) =>
      tool(name, description, z.fromJSONSchema(inputSchema).shape, async args => {
        const step = { id: nextId++, tool: name };
        onActivity({ ...step, state: 'running' });
        try {
          const text = JSON.stringify(await call(args));
          signal.throwIfAborted();
          onActivity({ ...step, state: 'done' });
          return { content: [{ type: 'text', text }] };
        } catch {
          onActivity({ ...step, state: 'failed' });
          return { isError: true, content: [{ type: 'text', text: 'DotCode could not complete this operation.' }] };
        }
      }));
    const content = [{ type: 'text', text: input }, ...images.map(url => {
      const [, media_type, data] = /^data:(image\/[a-z]+);base64,(.*)$/.exec(url);
      return { type: 'image', source: { type: 'base64', media_type, data } };
    })];
    // Follow-ups wait for the current reply; `next` hands over one queued message at a time, then ends input.
    async function* prompt() {
      yield { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null };
      while (true) {
        while (!inputs.length) await new Promise(resolve => { wake = resolve; });
        const text = inputs.shift();
        if (text === undefined) return;
        yield { type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null };
      }
    }
    let first;
    let initialized = false;
    for await (const event of query({ prompt: prompt(), options: {
      cwd: folder, pathToClaudeCodeExecutable: binary, env: launchEnv(env, scratch, true), model, effort, abortController,
      systemPrompt: { type: 'preset', preset: 'claude_code', append: claudeInstructions },
      settingSources: [], settingsDelivery: 'initialize', settings: { autoMemoryEnabled: false },
      strictMcpConfig: true, persistSession: false, permissionMode: 'dontAsk',
      allowedTools: operations.map(({ name }) => `mcp__dotcode__${name}`),
      mcpServers: { dotcode: createSdkMcpServer({ name: 'dotcode', tools }) },
      ...gatedTools(mode, signal, onApproval, onActivity, [env.ANTHROPIC_API_KEY, env.ANTHROPIC_AUTH_TOKEN].filter(Boolean)),
    } })) {
      signal.throwIfAborted();
      if (event.type === 'system' && event.subtype === 'init') {
        if (event.model !== model || event.permissionMode !== 'dontAsk' || event.claude_code_version !== version ||
            event.apiKeySource !== (env.ANTHROPIC_API_KEY ? 'ANTHROPIC_API_KEY' : 'none')) throw new Error('Claude connection mismatch.');
        initialized = true;
      }
      if (!initialized || event.type !== 'result') continue;
      if (event.subtype !== 'success' || event.is_error || !event.result.trim()) break;
      first ??= event.result;
      const following = next?.(event.result);
      inputs.push(following);
      wake();
      if (following === undefined) return { reply: first, choices: [] };
    }
    throw new Error('Claude did not complete the turn.');
  } finally {
    inputs.push(undefined); // End input on every exit so the prompt generator never waits forever.
    wake();
    signal.removeEventListener('abort', abort);
    await rm(scratch, { recursive: true, force: true });
  }
}
