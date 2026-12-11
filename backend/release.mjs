import { execFile } from 'node:child_process';
import { open, readFile, realpath } from 'node:fs/promises';
import { promisify } from 'node:util';

export const archiveName = /\.(?:tar\.(?:gz|xz|bz2|zst)|tgz|zip)$/i;
export const releaseAssetName = name => typeof name === 'string' && /^[\w.-]{1,240}$/.test(name) && archiveName.test(name);
const tokens = pattern => new RegExp(`(?:^|[-_.])(${pattern})(?=[-_.]|$)`, 'i');
const platforms = {
  win32: tokens('win(?:dows)?(?:32|64)?|mingw(?:32|64)?|msvc'),
  darwin: tokens('darwin|macos|osx|apple'),
  android: tokens('android'), freebsd: tokens('freebsd'), openbsd: tokens('openbsd'), netbsd: tokens('netbsd'),
  linux: tokens('linux|ubuntu|debian|fedora|alpine|rhel|centos'),
};
const arches = {
  x64: tokens('x86[-_]64|amd64|x64'), arm64: tokens('aarch64(?!_be)|arm64'),
  ia32: tokens('i[3-6]86|x86(?![-_]64)|ia32|win32'), arm: tokens('armhf|armel|armv[5-8]l?|arm(?!64)'),
  ppc64: tokens('ppc64le|ppc64'), riscv64: tokens('riscv64'), s390x: tokens('s390x'),
  unsupported: tokens('aarch64_be'),
};
const accelerators = {
  cuda: tokens('cuda(?:[._-]?\\d+(?:\\.\\d+)?)?|cu\\d{3}'),
  rocm: tokens('rocm|hip'), vulkan: tokens('vulkan'),
  unsupported: tokens('metal|opencl|openvino|sycl|kompute|snapdragon|jetpack\\d*|mlx|zdnn|cann|musa|webgpu|cpu-gpu|gpu'),
};
const isa = tokens('x86[-_]64[-_]v[234]|avx512f?|avx2|avx');
const labels = { cuda: 'CUDA', rocm: 'ROCm', vulkan: 'Vulkan', cpu: 'CPU' };
export const validVariant = value => typeof value === 'string' && Object.hasOwn(labels, value);
export const variantLabel = value => labels[value];
const matchKeys = (patterns, name) => Object.keys(patterns).filter(key => patterns[key].test(name));
const versionParts = version => version.split('.').map(Number);
const versionFits = (need, have) => {
  const [major, minor = 0] = versionParts(need), [hostMajor, hostMinor = 0] = versionParts(have);
  return hostMajor > major || hostMajor === major && hostMinor >= minor;
};

// ponytail: infer conventional labels, not arbitrary publisher naming or binary requirements.
export function assessReleaseAsset(name, machine, appImage) {
  const os = matchKeys(platforms, name), arch = matchKeys(arches, name);
  if (machine.platform !== 'linux' || os.some(key => key !== 'linux') || !appImage && !os.length) {
    return { reason: `OS does not match Linux (${os.join(', ') || 'no Linux label'}).` };
  }
  if (!['x64', 'arm64'].includes(machine.arch) || arch.some(key => key !== machine.arch) || !appImage && !arch.length) {
    return { reason: `Architecture does not match ${machine.arch} (${arch.join(', ') || 'no architecture label'}).` };
  }
  if (/^(?:cudart|(?:cuda|rocm)[-_.](?:runtime|libs))[-_.]/i.test(name)) return { reason: 'Companion runtime archive, not a standalone tool.' };
  const libc = tokens('musl(?:eabi(?:hf)?)?|alpine').test(name) ? 'musl' : tokens('gnu(?:eabi(?:hf)?)?|glibc').test(name) ? 'glibc' : undefined;
  if (libc && !tokens('static').test(name) && machine.libc !== libc) return { reason: `Requires ${libc} libc; host libc is ${machine.libc}.` };
  const flags = [...name.matchAll(new RegExp(isa, 'gi'))].map(([, value]) => value.toLowerCase().replaceAll('_', '-').replace('avx512f', 'avx512'));
  if (flags.some(flag => !machine.cpu?.includes(flag))) return { reason: `CPU requirements not verified: ${flags.join(', ')}.` };
  const variants = matchKeys(accelerators, name);
  const [variant = 'cpu'] = variants;
  if (variants.length > 1 || variant === 'unsupported') return { reason: 'Hardware acceleration requirements are not supported by the Detector.' };
  const capability = machine.acceleration[variant];
  if (variant !== 'cpu' && !capability) return { reason: `${labels[variant]} support was not detected.` };
  const cuda = variant === 'cuda' ? accelerators.cuda.exec(name)?.[1] : undefined;
  const compact = cuda?.match(/^cu(\d\d)(\d)$/i);
  const required = compact ? `${compact[1]}.${compact[2]}` : cuda?.match(/^cuda[._-]?(\d+(?:\.\d+)?)/i)?.[1];
  if (required && (typeof capability !== 'string' || !versionFits(required, capability))) {
    return { reason: `Requires CUDA ${required}; the host driver reports CUDA ${capability}.` };
  }
  return { variant, confidence: arch.length ? 'confident' : 'not confident' };
}

// Inspect PT_INTERP without launching the untrusted executable (including through ldd).
// ponytail: only native little-endian ELF64 is supported by the Linux release installer.
export async function elfInterpreter(target) {
  const file = await open(target, 'r');
  try {
    const header = Buffer.alloc(64);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    if (header.readUInt32BE(0) !== 0x7f454c46) return;
    const invalid = () => new Error('Release executable has an unsupported ELF header.');
    if (bytesRead !== 64 || header[4] !== 2 || header[5] !== 1 || header[6] !== 1) throw invalid();
    const offset = Number(header.readBigUInt64LE(32));
    const entrySize = header.readUInt16LE(54), entries = header.readUInt16LE(56);
    const { size } = await file.stat();
    if (!Number.isSafeInteger(offset) || (entries && entrySize !== 56) || offset + entries * entrySize > size) throw invalid();
    const table = Buffer.alloc(entries * entrySize);
    if ((await file.read(table, 0, table.length, offset)).bytesRead !== table.length) throw invalid();
    for (let entry = 0; entry < table.length; entry += entrySize) {
      if (table.readUInt32LE(entry) !== 3) continue;
      const start = Number(table.readBigUInt64LE(entry + 8)), length = Number(table.readBigUInt64LE(entry + 32));
      if (!Number.isSafeInteger(start) || length < 2 || length > 4096 || start + length > size) throw invalid();
      const value = Buffer.alloc(length);
      if ((await file.read(value, 0, length, start)).bytesRead !== length || value.indexOf(0) !== length - 1) throw invalid();
      return value.subarray(0, -1).toString('utf8');
    }
  } finally { await file.close(); }
}

export const linuxInterpreter = arch => ({ x64: '/lib64/ld-linux-x86-64.so.2', arm64: '/lib/ld-linux-aarch64.so.1' })[arch];
const exec = promisify(execFile);
const probe = async (file, args, signal) => {
  try { return (await exec(file, args, { timeout: 2000, maxBuffer: 1024 * 1024, signal })).stdout; }
  catch { signal?.throwIfAborted(); return ''; }
};
export async function readReleaseMachine(assets, signal) {
  const { arch, platform } = process;
  const machine = { platform, arch, libc: process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl', acceleration: {} };
  if (platform !== 'linux') return machine;
  const needs = regex => assets.some(asset => regex.test(asset));
  const [os, loader, cpu, cuda, rocm, vulkan] = await Promise.all([
    readFile('/etc/os-release', 'utf8').catch(() => ''),
    realpath(linuxInterpreter(arch) ?? '/dev/null').catch(() => ''),
    needs(isa) ? readFile('/proc/cpuinfo', 'utf8').catch(() => '') : '',
    needs(accelerators.cuda) ? probe('nvidia-smi', [], signal) : '',
    needs(accelerators.rocm) ? probe('rocminfo', [], signal) : '',
    needs(accelerators.vulkan) ? probe('vulkaninfo', ['--summary'], signal) : '',
  ]);
  const cpuFlags = [...cpu.matchAll(/^flags\s*:\s*(.*)$/gm)].map(([, flags]) => new Set(flags.split(/\s+/)));
  const has = (...flags) => cpuFlags.length && cpuFlags.every(core => flags.every(flag => core.has(flag)));
  const v2 = has('cx16', 'lahf_lm', 'popcnt', 'pni', 'ssse3', 'sse4_1', 'sse4_2');
  const v3 = v2 && has('avx', 'avx2', 'bmi1', 'bmi2', 'f16c', 'fma', 'abm', 'movbe', 'xsave');
  return { ...machine, nixos: /^ID="?nixos"?$/m.test(os), nixLd: /\/[^/]*-nix-ld-[^/]+\/(?:bin|libexec)\/nix-ld$/.test(loader),
    cpu: [has('avx') && 'avx', has('avx2') && 'avx2', has('avx512f') && 'avx512',
      v2 && 'x86-64-v2', v3 && 'x86-64-v3', v3 && has('avx512f', 'avx512bw', 'avx512cd', 'avx512dq', 'avx512vl') && 'x86-64-v4'].filter(Boolean),
    acceleration: { cuda: /CUDA Version:\s*(\d+\.\d+)/.exec(cuda)?.[1], rocm: /^\s*Name:\s*gfx[\da-f]+\b/m.test(rocm),
      vulkan: /deviceType\s*=\s*PHYSICAL_DEVICE_TYPE_(?:DISCRETE|INTEGRATED|VIRTUAL)_GPU/.test(vulkan) } };
}
