const kinds = ['cli', 'desktop-app', 'skill', 'mcp', 'subagent', 'plugin', 'service'] as const;
type Kind = typeof kinds[number];
export type SetupEntry = { repo: string; components: { kind: Kind; name: string; version?: string }[] };
export const setupFormat = 'dotcode-setup-preview-1';
export const setupFileLimit = 256 * 1024;
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value: unknown): value is string => typeof value === 'string' && /^[\w.@+-]{1,128}$/.test(value) && value !== '.' && value !== '..';

export function readSetup(text: string): SetupEntry[] {
  let data: unknown;
  try { data = JSON.parse(text); } catch { throw new Error('Choose a valid JSON file.'); }
  if (!record(data) || data.format !== setupFormat || !Array.isArray(data.entries) || data.entries.length > 500) {
    throw new Error('Choose a DotCode setup file exported by this preview.');
  }
  const seen = new Set<string>();
  return data.entries.map((entry: unknown) => {
    if (!record(entry) || typeof entry.repo !== 'string' || !/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_][\w.-]{0,99}$/i.test(entry.repo) || /\.git$/i.test(entry.repo) || !Array.isArray(entry.components) || entry.components.length > 40) {
      throw new Error('The file contains an invalid repository or Component list.');
    }
    const key = entry.repo.toLowerCase();
    if (seen.has(key)) throw new Error(`The file lists ${entry.repo} more than once.`);
    seen.add(key);
    const components = entry.components.map((part: unknown) => {
      if (!record(part) || !identifier(part.name) || !kinds.includes(part.kind as Kind) || (part.version !== undefined && !identifier(part.version))) {
        throw new Error(`The file contains an invalid Component for ${entry.repo}.`);
      }
      const { name, version } = part;
      return { kind: part.kind as Kind, name, ...(version === undefined ? {} : { version }) };
    });
    // ponytail: portable references only; never trust or import machine state, commands, or secrets.
    return { repo: entry.repo, components };
  });
}

export function writeSetup(entries: SetupEntry[]) {
  const data = JSON.stringify({ format: setupFormat, entries });
  return JSON.stringify({ format: setupFormat, entries: readSetup(data) }, null, 2) + '\n';
}
