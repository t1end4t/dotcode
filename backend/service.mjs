import { mkdir, readFile, readlink, symlink, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

const unitName = cli => `dotcode-${cli.name}.service`;
export const validServiceArgs = args => Array.isArray(args) && args.length <= 64 && args.every(arg =>
  typeof arg === 'string' && arg.length <= 4096 && !/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(arg));
export const validServicePort = port => port === undefined || Number.isInteger(port) && port >= 1 && port <= 65535;

// Quote individual argv elements for systemd, not a shell. The ':' prefix disables $ expansion.
const quote = value => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%')}"`;
const unitText = receipt => `# managed-by: dotcode\n# component: ${receipt.id}\n[Unit]\nDescription=DotCode ${receipt.name}\n\n[Service]\nExecStart=:${receipt.command.map(quote).join(' ')}\n\n[Install]\nWantedBy=default.target\n`;

// ponytail: declared TCP port only; the CLI arguments still configure the server's actual listener.
export async function listeningTcpPorts() {
  const tables = await Promise.all(['/proc/net/tcp', '/proc/net/tcp6'].map(file => readFile(file, 'utf8').catch(error => {
    if (file.endsWith('tcp6') && error.code === 'ENOENT') return '';
    throw error;
  })));
  return new Set(tables.flatMap(table => [...table.matchAll(/^\s*\d+:\s+[\dA-F]+:([\dA-F]{4})\s+\S+\s+0A\b/gmi)].map(match => parseInt(match[1], 16))));
}

export function createService({ home, run, optionalStat, checkParents, conflict, fail }) {
  const unitPath = cli => path.join(home, '.config/systemd/user', unitName(cli));
  const target = receipt => receipt.activations.unit.path;
  const loginLink = receipt => path.join(path.dirname(target(receipt)), 'default.target.wants', receipt.name);
  const ctl = async (action, ...args) => {
    try { return (await run('systemctl', ['--user', action, ...args], { timeout: 30_000 })).stdout; }
    catch { fail('SERVICE_ERROR', `systemctl --user ${action} failed. Check the user systemd manager and service journal.`); }
  };
  const reload = () => ctl('daemon-reload');
  const ownsActivation = async (receipt, file, info) => info.isFile() && info.size === Buffer.byteLength(unitText(receipt)) &&
    await readFile(file, 'utf8') === unitText(receipt);

  async function activation(receipt, installing = false) {
    const file = target(receipt), link = loginLink(receipt);
    await checkParents(link);
    const info = await optionalStat(file), linkInfo = await optionalStat(link);
    if (info && (installing || !await ownsActivation(receipt, file, info))) conflict(file);
    if (linkInfo && (!info || !linkInfo.isSymbolicLink() || await readlink(link) !== `../${receipt.name}`)) conflict(link);
    return { enabled: Boolean(info), autostart: Boolean(linkInfo) };
  }

  async function inspect(receipt, installing) {
    const current = await activation(receipt, installing);
    const stdout = await ctl('show', '--property=LoadState,FragmentPath,DropInPaths,ActiveState', '--', receipt.name);
    const { LoadState, FragmentPath, DropInPaths, ActiveState } = Object.fromEntries(stdout.trimEnd().split('\n').map(line => line.split(/=(.*)/s, 2)));
    if (current.enabled ? LoadState !== 'loaded' || FragmentPath !== target(receipt) || DropInPaths :
      LoadState !== 'not-found' || ActiveState !== 'inactive') {
      fail('CONFLICT', `Unit ${receipt.name} conflicts with ${FragmentPath || DropInPaths || LoadState || 'an unavailable user unit'}. DotCode will not change it.`);
    }
    return { ...current, state: ActiveState };
  }

  async function setAutostart(receipt, enabled) {
    const current = await activation(receipt);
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

  async function enable(receipt, autostart = true) {
    await inspect(receipt, true);
    const file = target(receipt);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, unitText(receipt), { flag: 'wx' });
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
    try {
      if (current.autostart) await setAutostart(receipt, false);
      await activation(receipt);
      await unlink(target(receipt));
      await reload();
    } catch (error) {
      if (!(await optionalStat(target(receipt)))) {
        await writeFile(target(receipt), unitText(receipt), { flag: 'wx' });
        await reload();
      }
      if (current.autostart) await setAutostart(receipt, true);
      if (current.state === 'active' || current.state === 'activating') await start(receipt);
      throw error;
    }
  }

  async function status(receipt, logs) {
    const result = { componentId: receipt.id, unit: receipt.name, port: receipt.recipe.port };
    try { Object.assign(result, await inspect(receipt)); }
    catch (error) { return { ...result, state: 'unknown', error: error.message }; }
    if (result.port !== undefined) result.listening = (await listeningTcpPorts()).has(result.port);
    if (logs) try {
      const { stdout } = await run('journalctl', ['--user', `--user-unit=${receipt.name}`, '--lines=50', '--no-pager', '--quiet', '--output=cat'], { timeout: 5000, maxBuffer: 1024 * 1024 });
      result.logs = stdout ? stdout.replace(/\n$/, '').split('\n').slice(-50) : [];
    } catch { result.logsError = 'Could not read the user service journal.'; }
    return result;
  }

  return { unitName, unitPath, ownsActivation, activation, inspect, enable, disable, setAutostart, start, stop, status };
}
