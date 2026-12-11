import path from 'node:path';
import { releaseAssetName, validVariant } from './release.mjs';

// Pin mise and the Requirements together. Nix roots for Requirements live with each Component.
export const nixpkgs = 'github:NixOS/nixpkgs/b25309931cfda5f0b8805f462a29897eeae50168';
const requirements = { npm: ['nodejs'], pipx: ['python3', 'uv'], cargo: ['cargo-binstall'], go: ['go'], github: [] };
const versionPattern = /^v?\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/;
const packagePatterns = {
  npm: /^(?:@[a-z\d][\w.-]*\/)?[a-z\d][\w.-]*$/,
  pipx: /^[a-z\d][\w.-]*$/i,
  cargo: /^[a-z\d][\w-]*$/i,
  go: /^github\.com\/[\w-]+(?:\/[a-z\d][\w.-]*)+$/i,
  github: /^[\w-]+\/[\w.-]+$/,
};
export const validBinary = value => typeof value === 'string' && /^[\w.+-]{1,100}$/.test(value) && !['.', '..'].includes(value);

export const assetDigest = digest => typeof digest === 'string' && /^sha256:[\da-f]{64}$/i.test(digest);
export function miseRecipe(source, type, name, version, binary, { asset, variant, digest } = {}) {
  if (!Object.hasOwn(packagePatterns, type) || typeof name !== 'string' || name.length > 200 || !packagePatterns[type].test(name) ||
      typeof version !== 'string' || version.length > 100 || !validBinary(binary)) return null;
  if (asset !== undefined) {
    if (type !== 'github' || !releaseAssetName(asset) || !validVariant(variant) || !/^[a-z\d][\w.+-]*\d[\w.+-]*$/i.test(version) ||
        (digest !== undefined && !assetDigest(digest))) return null;
    return { backend: 'mise', source: { ...source, type, package: name, asset, ...(digest !== undefined && { digest: digest.toLowerCase() }) },
      version, binary, requirements: [], variant };
  }
  if (!versionPattern.test(version)) return null;
  return { backend: 'mise', source: { ...source, type, package: name }, version, binary, requirements: requirements[type] };
}

export function miseEnv(directory, cwd, requirementPaths, env) {
  const dirs = ['DATA', 'CONFIG', 'CACHE', 'STATE'].map(key => [`MISE_${key}_DIR`, path.join(directory, 'mise', key.toLowerCase())]);
  return { ...Object.fromEntries(dirs),
    ...Object.fromEntries(['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'NO_PROXY', 'no_proxy', 'ALL_PROXY', 'all_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR']
      .filter(key => env[key] !== undefined).map(key => [key, env[key]])),
    HOME: cwd, PATH: [...requirementPaths.map(target => path.join(target, 'bin')), '/run/current-system/sw/bin', '/usr/bin', '/bin'].join(':'),
    MISE_AUTO_INSTALL: '0', MISE_EXEC_AUTO_INSTALL: '0', MISE_YES: '1', MISE_NPM_PACKAGE_MANAGER: 'npm',
    MISE_CARGO_BINSTALL: '1', MISE_CARGO_BINSTALL_ONLY: '1', BINSTALL_STRATEGIES: 'crate-meta-data',
    MISE_GITHUB_GH_CLI_TOKENS: '0', UV_PYTHON_DOWNLOADS: 'never', UV_NO_CONFIG: 'true', UV_NO_BUILD: 'true',
    UV_CACHE_DIR: path.join(directory, 'mise/cache/uv'), CARGO_HOME: path.join(directory, 'mise/cache/cargo'),
    npm_config_registry: 'https://registry.npmjs.org', npm_config_cache: path.join(directory, 'mise/cache/npm'), npm_config_ignore_scripts: 'true',
  };
}
