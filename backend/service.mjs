import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, readlink, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const unitName = cli => `dotcode-${cli.name}.service`;
export const validExistingUnit = name => typeof name === 'string' && /^[a-zA-Z0-9_][\w.-]{0,247}\.service$/.test(name);
export const validServiceArgs = args => Array.isArray(args) && args.length <= 64 && args.every(arg =>
  typeof arg === 'string' && arg.length <= 4096 && !/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(arg));
export const validServicePort = port => port === undefined || Number.isInteger(port) && port >= 1 && port <= 65535;
export const validSecretKeys = keys => keys === undefined || Array.isArray(keys) && keys.length <= 64 &&
  new Set(keys).size === keys.length && keys.every(key => typeof key === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key));

// Quote individual argv elements for systemd, not a shell. The ':' prefix disables $ expansion.
const quote = value => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;
const privateFile = info => info.isFile() && info.uid === process.getuid() && (info.mode & 0o7777) === 0o600 && info.nlink === 1;
const maxEnvBytes = 64 * 1024;

// Track presence only. systemd allows multiline quotes, escaped newlines and last assignment wins.
function missingEnvKeys(text, keys) {
  const missing = new Set(keys);
  let i = 0;
  const newline = c => c === '\n' || c === '\r';
  const space = c => c === ' ' || c === '\t' || c === '\v' || c === '\f';
  while (i < text.length) {
    while (space(text[i])) i++;
    const start = i;
    const comment = text[i] === '#' || text[i] === ';';
    while (i < text.length && !newline(text[i]) && (comment || text[i] !== '=')) i++;
    if (text[i] !== '=') { i++; continue; }
    const key = text.slice(start, i++).trimEnd();
    let quoting, bare = false, filled = false;
    while (i < text.length && (quoting || !newline(text[i]))) {
      const c = text[i++];
      if (quoting && c === quoting) quoting = undefined;
      else if (c === '\\' && quoting !== "'") {
        const next = text[i++];
        if (quoting ? next !== '\n' : next !== undefined && !newline(next)) filled = true;
        if (!quoting) bare = true;
      } else if (!quoting && !bare && (c === '"' || c === "'")) quoting = c;
      else if (quoting || !space(c)) { filled = true; if (!quoting) bare = true; }
    }
    if (quoting) throw new Error('Unclosed quote');
    if (filled) missing.delete(key);
    else if (keys.includes(key)) missing.add(key);
    i++;
  }
  return keys.filter(key => missing.has(key));
}

// ponytail: declared TCP port only; the CLI arguments still configure the server's actual listener.
export async function listeningTcpPorts() {
  const tables = await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map(file => readFile(file, 'utf8').catch(error => {
    if (file.endsWith('tcp6') && error.code === 'ENOENT') return '';
    throw error;
  })));
  return new Set(tables.flatMap(table => [...table.matchAll(/^\s*\d+:\s+[\dA-F]+:([\dA-F]{4})\s+\S+\s+0A\b/gmi)].map(match => parseInt(match[1], 16))));
}

export function createService({ home, run, optionalStat, checkParents, conflict, fail }) {
  const existingPath = name => path.join(home, '.config/systemd/user', name);
  const unitPath = cli => existingPath(unitName(cli));
  const secretFile = receipt => receipt.recipe.secretKeys?.length ? path.join(home, '.config/dotcode/secrets', `${receipt.name.slice(0, -'.service'.length)}.env`) : undefined;
  const target = receipt => receipt.activations.unit.path;

  function unitText(receipt) {
    const file = secretFile(receipt);
    const { secretKeys = [] } = receipt.recipe;
    let secrets = '';
    let command = receipt.command;
    if (file) {
      // EnvironmentFile paths are unquoted and can be globs. Refuse paths systemd would interpret.
      if (!validServiceArgs([file]) || /[\\*?\[]/.test(file)) fail('INVALID_INPUT', 'Unsupported path for the service environment file.');
      // Check login starts too. Empty defaults prevent inheriting missing keys from the user manager.
      const check = `test "$(command -p realpath -e -- "$0")" = "$0" && test -f "$0" && ` +
        `test "$(command -p stat -c '%a:%u:%h' -- "$0")" = 600:${process.getuid()}:1 && ` +
        // Read the initial environment without expanding values or depending on shell-managed variables.
        `test "$(command -p grep -zcE '^(${secretKeys.join('|')})=.' /proc/$$/environ)" = ${secretKeys.length}`;
      secrets = `Environment=${secretKeys.map(key => `${key}=`).join(' ')}\nEnvironmentFile=${file.replaceAll('%', '%%')}\n` +
        `ExecCondition=:${['/bin/sh', '-pc', check, file].map(quote).join(' ')}\n`;
    }
    // Older Receipts had no secretKeys field and must still match the unit already on disk.
    if (receipt.recipe.secretKeys !== undefined) {
      // GNU env passes the retained variables without putting their values in argv.
      const allowed = [...new Set(['HOME', 'PATH', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'XDG_RUNTIME_DIR', ...secretKeys])];
      const filter = `BEGIN { RS = "\\0" } match($0,/^[A-Za-z_][A-Za-z_0-9]*=/) { key=substr($0,1,RLENGTH-1); ` +
        `if (key !~ /^(${allowed.join('|')})$/) print "--unset=" key }`;
      const launch = `unset IFS; set -f; drop=$(command -p awk '${filter}' /proc/$$/environ) || exit 1; ` +
        `exec "$(command -p -v env)" $drop -- "$0" "$@"`;
      command = ['/bin/sh', '-pc', launch, ...receipt.command];
    }
    return `# managed-by: dotcode\n# component: ${receipt.id}\n[Unit]\nDescription=DotCode ${receipt.name}\n\n[Service]\n${secrets}ExecStart=:${command.map(quote).join(' ')}\n\n[Install]\nWantedBy=default.target\n`;
  }

  async function secretInfo(file) {
    await checkParents(file);
    const info = await optionalStat(file);
    if (info && !privateFile(info)) fail('UNSAFE_SECRET_FILE', `Use a regular, owner-only file (mode 0600) at ${file}. Links are not accepted.`);
    return info;
  }

  async function ensureSecretFile(receipt) {
    const file = secretFile(receipt);
    if (!file || await secretInfo(file)) return;
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const handle = await open(file, 'wx', 0o600).catch(error => {
      if (error.code !== 'EEXIST') throw error;
      return null;
    });
    if (!handle) { await secretInfo(file); return; }
    try {
      await handle.chmod(0o600);
      await handle.writeFile(receipt.recipe.secretKeys.map(key => `${key}=\n`).join(''));
    } finally { await handle.close(); }
  }

  async function missingKeys(receipt) {
    const file = secretFile(receipt);
    if (!file) return [];
    const { secretKeys } = receipt.recipe;
    if (!await secretInfo(file)) return secretKeys;
    try {
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!privateFile(await handle.stat())) throw new Error('Unsafe file');
        const data = Buffer.alloc(maxEnvBytes + 1);
        const { bytesRead } = await handle.read({ buffer: data });
        if (bytesRead > maxEnvBytes) throw new Error('File too large');
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data.subarray(0, bytesRead));
        if (/[\0﻿]/u.test(text)) throw new Error('Invalid environment file');
        return missingEnvKeys(text, secretKeys);
      } finally { await handle.close(); }
    } catch (error) {
      if (error.code === 'ENOENT') return secretKeys;
      fail('UNSAFE_SECRET_FILE', `Could not read ${file}. Use a regular 0600 file with valid systemd environment assignments (up to 64 KiB).`);
    }
  }
  const loginLink = receipt => path.join(path.dirname(target(receipt)), 'default.target.wants', receipt.name);
  const ctl = async (action, ...args) => {
    try { return (await run('systemctl', ['--user', action, ...args], { timeout: 30_000 })).stdout; }
    catch { fail('SERVICE_ERROR', `systemctl --user ${action} failed. Check the user systemd manager and service journal.`); }
  };
  const reload = () => ctl('daemon-reload');
  async function unitFingerprint(file) {
    const entry = await lstat(file, { bigint: true }).catch(() => null);
    let resolved = file;
    if (entry?.isSymbolicLink()) {
      if (entry.uid !== BigInt(process.getuid())) return;
      resolved = path.resolve(path.dirname(file), await readlink(file));
      // Follow one user-owned link within home, never a link chain or a system/Nix unit.
      if (!resolved.startsWith(home + path.sep)) return;
    }
    await checkParents(file);
    if (resolved !== file) await checkParents(resolved);
    const handle = await open(resolved, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null);
    if (!handle) return;
    try {
      const info = await handle.stat({ bigint: true });
      if (!info.isFile() || info.uid !== BigInt(process.getuid()) || info.nlink !== 1n || (info.mode & 0o022n) || info.size > 65536n) return;
      const buffer = Buffer.alloc(65537);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      const after = await lstat(resolved, { bigint: true }).catch(() => null);
      const link = entry?.isSymbolicLink() ? await lstat(file, { bigint: true }).catch(() => null) : null;
      if (BigInt(bytesRead) !== info.size || after?.dev !== info.dev || after.ino !== info.ino || after.ctimeNs !== info.ctimeNs ||
          (entry?.isSymbolicLink() && (link?.dev !== entry.dev || link.ino !== entry.ino || link.ctimeNs !== entry.ctimeNs))) return;
      return createHash('sha256').update(`${entry?.dev}:${entry?.ino}:${entry?.ctimeNs}:${info.dev}:${info.ino}:${info.ctimeNs}:`).update(buffer.subarray(0, bytesRead)).digest('hex');
    } finally { await handle.close(); }
  }

  async function observe(unit) {
    if (!validExistingUnit(unit)) fail('INVALID_INPUT', 'Choose a systemd user service by its exact unit name.');
    const stdout = await ctl('show', '--property=LoadState,FragmentPath,DropInPaths,ActiveState,UnitFileState,NeedDaemonReload', '--', unit);
    return Object.fromEntries(stdout.split('\n').map(line => line.split(/=(.*)/s, 2)));
  }

  async function existingStatus(unit, observed) {
    const { LoadState, FragmentPath, DropInPaths, ActiveState, UnitFileState, NeedDaemonReload } = observed ?? await observe(unit);
    const file = existingPath(unit);
    // ponytail: one user-owned fragment; drop-ins, templates and aliases need their own verification.
    const fingerprint = LoadState === 'loaded' && FragmentPath === file && DropInPaths === '' && NeedDaemonReload === 'no'
      ? await unitFingerprint(file).catch(() => undefined) : undefined;
    return { unit, state: ActiveState || 'unknown', unitFileState: UnitFileState || 'unknown', fingerprint };
  }

  const ownsActivation = async (receipt, file, info) => receipt.recipe.backend === 'systemd-existing'
    ? await unitFingerprint(file) === receipt.recipe.fingerprint
    : info.isFile() && info.size === Buffer.byteLength(unitText(receipt)) && await readFile(file, 'utf8') === unitText(receipt);

  async function activation(receipt, installing = false) {
    const file = target(receipt), link = loginLink(receipt);
    await checkParents(link);
    const info = await optionalStat(file), linkInfo = await optionalStat(link);
    if (info && (installing || !await ownsActivation(receipt, file, info))) conflict(file);
    if (linkInfo && (!info || !linkInfo.isSymbolicLink() || await readlink(link) !== `../${receipt.name}`)) conflict(link);
    return { enabled: Boolean(info), autostart: Boolean(linkInfo) };
  }

  async function verifyActivation(receipt, observed, installing) {
    if (receipt.recipe.backend === 'systemd-existing') {
      const { unitFileState, fingerprint } = await existingStatus(receipt.name, observed);
      if (fingerprint !== receipt.recipe.fingerprint) fail('CONFLICT', `Existing unit ${receipt.name} changed or is unavailable. Unregister it before adopting it again.`);
      return { enabled: true, autostart: unitFileState === 'enabled' };
    }
    const current = await activation(receipt, installing);
    const { LoadState, FragmentPath, DropInPaths, ActiveState, NeedDaemonReload } = observed;
    if (current.enabled ? LoadState !== 'loaded' || FragmentPath !== target(receipt) || DropInPaths !== '' || NeedDaemonReload !== 'no' :
      LoadState !== 'not-found' || ActiveState !== 'inactive') {
      fail('CONFLICT', `Unit ${receipt.name} has unexpected or pending systemd configuration. DotCode will not change it.`);
    }
    return current;
  }

  async function inspect(receipt, installing) {
    const observed = await observe(receipt.name);
    return { ...await verifyActivation(receipt, observed, installing), state: observed.ActiveState || 'unknown' };
  }

  async function checkUnregister(receipt) {
    if (receipt.recipe.backend === 'systemd-existing') return;
    try { await inspect(receipt); }
    catch (error) { if (error.code === 'CONFLICT') return; throw error; }
    fail('CONFLICT', 'This service is still managed by DotCode. Use Remove to uninstall it.');
  }

  async function setAutostart(receipt, enabled) {
    const current = await inspect(receipt);
    if (!current.enabled) fail('CONFLICT', 'Enable the service unit first.');
    if (current.autostart === enabled) return;
    const link = loginLink(receipt);
    if (enabled) {
      await mkdir(path.dirname(link), { recursive: true });
      await symlink(`../${receipt.name}`, link);
    } else await unlink(link);
    try { await reload(); }
    catch (error) {
      if (enabled) await unlink(link);
      else await symlink(`../${receipt.name}`, link);
      throw error;
    }
  }

  async function enable(receipt, autostart = true, { createSecrets = true } = {}) {
    await inspect(receipt, true);
    const file = target(receipt);
    const text = unitText(receipt);
    if (createSecrets) await ensureSecretFile(receipt);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text, { flag: 'wx' });
    try {
      await reload();
      await inspect(receipt);
      if (autostart) await setAutostart(receipt, true);
    } catch (error) {
      const info = await optionalStat(file);
      if (info && await ownsActivation(receipt, file, info)) await unlink(file);
      await reload();
      throw error;
    }
  }

  async function start(receipt) {
    const current = await inspect(receipt);
    if (!current.enabled) fail('CONFLICT', 'Enable the service unit first.');
    if (current.state === 'active' || current.state === 'activating') return;
    const missing = await missingKeys(receipt);
    if (missing.length) fail('MISSING_SECRETS', `Fill in ${missing.join(', ')} in ${secretFile(receipt)} before starting ${receipt.name}.`);
    const port = receipt.recipe.port;
    if (port !== undefined && (await listeningTcpPorts()).has(port)) fail('CONFLICT', `TCP port ${port} is already listening. Stop the other process before starting ${receipt.name}.`);
    await ctl('start', '--', receipt.name);
  }

  async function stop(receipt) {
    const { enabled, state } = await inspect(receipt);
    if (enabled && state !== 'inactive') await ctl('stop', '--', receipt.name);
  }

  async function disable(receipt, current) {
    await stop(receipt);
    let removed = false, changedAutostart = false;
    try {
      if (current.autostart) {
        await setAutostart(receipt, false);
        changedAutostart = true;
      }
      if (!(await inspect(receipt)).enabled) fail('CONFLICT', 'The unit disappeared during removal. DotCode will not recreate it.');
      await unlink(target(receipt));
      removed = true;
      await reload();
    } catch (error) {
      if (error.code === 'CONFLICT') throw error;
      if (removed && !(await optionalStat(target(receipt)))) {
        await writeFile(target(receipt), unitText(receipt), { flag: 'wx' });
        await reload();
      }
      if (changedAutostart) await setAutostart(receipt, true);
      if (current.state === 'active' || current.state === 'activating') await start(receipt);
      throw error;
    }
  }

  async function status(receipt, logs, before) {
    const result = { componentId: receipt.id, unit: receipt.name, port: receipt.recipe.port, state: 'unknown', management: 'unavailable' };
    try {
      const observed = await observe(receipt.name);
      result.state = observed.ActiveState || 'unknown';
      Object.assign(result, await verifyActivation(receipt, observed), { management: 'ready' });
    } catch (error) {
      result.management = error.code === 'CONFLICT' ? 'conflict' : 'unavailable';
      result.error = error.message;
    }
    if (result.port !== undefined) result.listening = (await listeningTcpPorts()).has(result.port);
    result.secretFile = secretFile(receipt);
    if (result.secretFile) {
      try { result.missingKeys = await missingKeys(receipt); }
      catch (error) { result.secretError = error.message; }
    }
    // On-demand local UI only. Never include journal output in status polling or MCP.
    if (logs && validExistingUnit(receipt.name)) {
      try {
        const { stdout } = await run('journalctl', ['--user', `--user-unit=${receipt.name}`, '--reverse', '--lines=100',
          '--show-cursor', '--full', '--no-pager', '--quiet', '--output=short-iso', ...(before ? [`--after-cursor=${before}`] : [])],
          { timeout: 5000, maxBuffer: 2 * 1024 * 1024 });
        const cursor = /(?:^|\n)-- cursor: ([a-zA-Z0-9;=]+)\s*$/.exec(stdout);
        result.logs = (cursor ? stdout.slice(0, cursor.index) : stdout).replace(/\n$/, '');
        if (cursor && cursor[1] !== before) result.nextCursor = cursor[1];
      } catch { result.logsError = 'Could not read this service’s journal. Check that the user journal is available and try again.'; }
    }
    return result;
  }

  return { unitName, unitPath, existingPath, existingStatus, secretFile, secretInfo, ownsActivation, inspect, checkUnregister, enable, disable, setAutostart, start, stop, status };
}
