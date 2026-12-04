import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, mkdir, mkdtemp, open, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { applyEdits, createScanner, modify, parseTree, SyntaxKind } from 'jsonc-parser';
import { parse as parseToml } from 'smol-toml';

const jsonObject = node => node?.type === 'object';
const jsonProperty = (node, key) => {
  const matches = node?.children?.filter(property => property.children?.[0]?.value === key) ?? [];
  if (matches.length > 1) throw new Error('Duplicate JSON key');
  return matches[0];
};
const tomlBlock = (key, command) => `\n[mcp_servers.${key}]\ncommand = ${JSON.stringify(command)}\n`;
const toml = raw => parseToml(raw, { integersAsBigInt: 'always' });
const stdio = command => ({ type: 'stdio', command, args: [] });
const expectedEntry = (agent, command) => agent === 'claude' ? stdio(command) : Object.assign(Object.create(null), { command });

function jsonServers(raw) {
  const errors = [];
  const tree = parseTree(raw, errors);
  const servers = jsonProperty(tree, 'mcpServers')?.children[1];
  if (errors.length || !jsonObject(tree) || servers && !jsonObject(servers)) throw new Error('Invalid JSON config');
  return servers;
}

function jsonEntry(raw, key) {
  const node = jsonProperty(jsonServers(raw), key)?.children[1];
  if (!node) return;
  const value = JSON.parse(raw.slice(node.offset, node.offset + node.length));
  // Do not let JSON.parse hide duplicate fields in a claimed entry.
  if (jsonObject(node) && Object.keys(value).length !== node.children.length) throw new Error('Duplicate JSON key');
  return value;
}

function removeJsonEntry(raw, key) {
  const servers = jsonServers(raw);
  const property = jsonProperty(servers, key);
  const properties = servers.children;
  const end = property.offset + property.length;
  const index = properties.indexOf(property);
  const scanner = createScanner(raw, true);
  const edits = [{ offset: property.offset, length: property.length, content: '' }];
  if (properties.length > 1) {
    const before = index === properties.length - 1;
    const previous = properties[index - 1];
    scanner.setPosition(before ? previous.offset + previous.length : end);
    if (scanner.scan() !== SyntaxKind.CommaToken) throw new Error('Cannot identify separator');
    const comma = scanner.getTokenOffset();
    // The inserted entry is compact and adjacent to its comma. Keep any later user comments.
    if (before && /^,[ \t]*$/.test(raw.slice(comma, property.offset))) {
      edits[0] = { offset: comma, length: end - comma, content: '' };
    } else edits.push({ offset: comma, length: 1, content: '' });
  }
  return applyEdits(raw, edits);
}

function entry(agent, raw, key) {
  if (agent === 'claude') return jsonEntry(raw, key);
  const servers = toml(raw).mcp_servers;
  if (servers !== undefined && (!servers || typeof servers !== 'object' || Array.isArray(servers))) throw new Error('Invalid MCP table');
  return servers && Object.hasOwn(servers, key) ? servers[key] : undefined;
}

function patch(agent, raw, key, command, enabled, registration = expectedEntry(agent, command)) {
  if (agent === 'claude') {
    const next = enabled ? applyEdits(raw, modify(raw, ['mcpServers', key], registration, {})) : removeJsonEntry(raw, key);
    if (!isDeepStrictEqual(jsonEntry(next, key), enabled ? registration : undefined)) throw new Error('Invalid JSON edit');
    return next;
  }
  const block = tomlBlock(key, registration.command);
  const expected = toml(raw);
  if (enabled) (expected.mcp_servers ??= Object.create(null))[key] = registration;
  else {
    delete expected.mcp_servers[key];
    if (!Object.keys(expected.mcp_servers).length) delete expected.mcp_servers;
  }
  const valid = text => {
    try {
      const parsed = toml(text);
      if (!enabled && parsed.mcp_servers && !Object.keys(parsed.mcp_servers).length) delete parsed.mcp_servers;
      return isDeepStrictEqual(parsed, expected);
    } catch { return false; }
  };
  if (enabled) {
    const next = raw + block;
    if (valid(next)) return next;
  } else {
    // Only remove DotCode's exact table. Verify that text in multiline strings and all other data survive.
    for (let at = raw.indexOf(block); at !== -1; at = raw.indexOf(block, at + 1)) {
      const next = raw.slice(0, at) + raw.slice(at + block.length);
      if (valid(next)) return next;
      if (valid(next.slice(0, at) + '\n' + next.slice(at))) return next.slice(0, at) + '\n' + next.slice(at);
    }
  }
  throw new Error('Cannot edit this MCP table without affecting other configuration');
}

export function createAgentMcp({ home, env, checkParents, optionalStat, fromNix, executable, run, fail }) {
  const configPath = agent => {
    const override = agent === 'codex' ? env.CODEX_HOME : env.CLAUDE_CONFIG_DIR;
    const folder = override || (agent === 'codex' ? path.join(home, '.codex') : home);
    if (!path.isAbsolute(folder)) fail('INVALID_INPUT', 'Use an absolute agent configuration directory.');
    return path.join(folder, agent === 'codex' ? 'config.toml' : '.claude.json');
  };
  const targetError = target => fail('CONFLICT', `Cannot safely edit ${target}. DotCode does not change symlinks or Nix/Home Manager-managed configuration.`);

  async function read(target, agent) {
    if (fromNix(target)) targetError(target);
    try { await checkParents(target); } catch { targetError(target); }
    const info = await optionalStat(target);
    if (!info) return { raw: agent === 'claude' ? '{}' : '', info: null };
    if (!info.isFile() || info.nlink !== 1 || !(info.mode & 0o222)) targetError(target);
    const handle = await open(target, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const actual = await handle.stat();
      if (!actual.isFile() || actual.ino !== info.ino || actual.dev !== info.dev) targetError(target);
      const bytes = await handle.readFile();
      const raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      return { raw, info };
    } finally { await handle.close(); }
  }

  const configError = target => fail('CONFLICT', `Could not safely edit MCP entries in ${target}. The config is invalid or uses an unsupported layout.`);
  async function inspect({ agent, target, key, command }, installing = false) {
    const saved = await read(target, agent);
    let current, next;
    try {
      current = entry(agent, saved.raw, key);
      if (current === undefined) next = patch(agent, saved.raw, key, command, true);
      else if (isDeepStrictEqual(current, expectedEntry(agent, command))) next = patch(agent, saved.raw, key, command, false);
    } catch { configError(target); }
    if (next === undefined || installing && current !== undefined) fail('CONFLICT', `MCP entry ${key} in ${target} is not owned by this Component.`);
    return { ...saved, next, enabled: current !== undefined };
  }

  async function agentEdit(agent, key, command, enabled) {
    const cli = await executable(agent);
    if (!cli) return;
    // Let the official CLI edit an isolated config. Never let it rewrite the user's other entries,
    // migrate global state, expose unrelated secrets, or drop TOML comments.
    const temporary = await mkdtemp(path.join(tmpdir(), 'dotcode-agent-'));
    const staged = path.join(temporary, agent === 'codex' ? 'config.toml' : '.claude.json');
    const base = agent === 'codex' ? '' : '{}';
    try {
      await writeFile(staged, enabled ? base : patch(agent, base, key, command, true), { mode: 0o600 });
      const args = agent === 'codex' ? enabled ? ['add', key, '--', command] : ['remove', key]
        : enabled ? ['add-json', '--scope', 'user', key, JSON.stringify(stdio(command))] : ['remove', '--scope', 'user', key];
      await run(cli, ['mcp', ...args], { timeout: 30000, maxBuffer: 1024 * 1024, cwd: temporary, env: {
        PATH: env.PATH ?? process.env.PATH, HOME: temporary, XDG_CONFIG_HOME: temporary,
        CODEX_HOME: temporary, CLAUDE_CONFIG_DIR: temporary, DISABLE_TELEMETRY: '1', DISABLE_NONESSENTIAL_MODEL_CALLS: '1',
      } });
      const result = entry(agent, (await read(staged, agent)).raw, key);
      if (!isDeepStrictEqual(result, enabled ? expectedEntry(agent, command) : undefined)) throw new Error('Unexpected CLI result');
      return result;
    } catch { fail('SOURCE_ERROR', `The ${agent} CLI could not ${enabled ? 'add' : 'remove'} the MCP entry. Agent configuration was left unchanged.`); }
    finally { await rm(temporary, { recursive: true, force: true }); }
  }

  async function set(activation, enabled) {
    const { agent, target, key, command } = activation;
    const before = await inspect(activation);
    if (before.enabled === enabled) {
      if (!enabled) return;
      fail('CONFLICT', `MCP entry ${key} already exists in ${target}.`);
    }
    const registration = await agentEdit(agent, key, command, enabled);
    const next = registration ? patch(agent, before.raw, key, command, true, registration) : before.next;
    await checkParents(target);
    await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
    const temporary = path.join(path.dirname(target), `.dotcode-${randomUUID()}.tmp`);
    const mode = before.info ? before.info.mode & 0o777 : 0o600;
    try {
      const handle = await open(temporary, 'wx', mode);
      try { await handle.writeFile(next); await handle.chmod(mode); }
      finally { await handle.close(); }
      const latest = await read(target, agent);
      if (before.raw !== latest.raw || before.info?.ino !== latest.info?.ino || before.info?.dev !== latest.info?.dev || before.info?.mode !== latest.info?.mode) {
        fail('CONFLICT', `Agent config changed at ${target}. Create a new Plan.`);
      }
      if (before.info) await rename(temporary, target);
      else await link(temporary, target);
    } finally { await rm(temporary, { force: true }); }
  }
  return { configPath, inspect, set };
}
