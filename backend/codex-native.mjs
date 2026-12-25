import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

// Use the command the user already runs, including package-manager shims.
export async function findInstalledAgent(name, searchPath = process.env.PATH ?? '') {
  for (const directory of searchPath.split(path.delimiter)) {
    // npm prepends dependency shims; only use the user's independently installed CLI.
    if (!path.isAbsolute(directory) || path.normalize(directory).split(path.sep).includes('node_modules')) continue;
    const command = path.join(directory, name);
    try {
      if (!(await stat(command)).isFile()) continue;
      await access(command, constants.X_OK);
      return command;
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES'].includes(error.code)) throw error;
    }
  }
}

export const findInstalledCodex = searchPath => findInstalledAgent('codex', searchPath);

export async function nativeCodex(binary, env = process.env) {
  if (!path.isAbsolute(binary)) throw new Error('Use an absolute Codex executable path.');
  const cwd = await mkdtemp(path.join(tmpdir(), 'dotcode-codex-check-'));
  const opts = { cwd, env, timeout: 5000, maxBuffer: 64 * 1024 };
  let version;
  try {
    const { stdout } = await exec(binary, ['--version'], opts);
    version = /^codex-cli ([\w.+-]+)$/.exec(stdout.trim())?.[1];
    if (!version) throw new Error('Unrecognized Codex version.');
    await exec(binary, ['app-server', '--help'], opts);
  } finally { await rm(cwd, { recursive: true, force: true }); }
  const ownProcessGroup = process.platform !== 'win32';
  // Native dock turns keep Codex's own tools; isolated diagnostic turns switch them off.
  const launch = ({ cwd, native }) => spawn(binary, ['app-server', '--listen', 'stdio://', ...(native ? [] : [
    '-c', 'features.hooks=false', '-c', 'features.plugins=false', '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false'])],
  { cwd, env, detached: ownProcessGroup, stdio: ['pipe', 'pipe', 'pipe'] });
  return Object.assign(launch, { ownProcessGroup, profile: { version, access: 'Native Codex configuration' } });
}
