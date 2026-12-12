import { parse as parseToml } from 'smol-toml';
import { parse as parseYaml } from 'yaml';
import { validBinary } from './mise.mjs';

export const maxSubagentBytes = 64 * 1024;
export const maxSubagentCandidates = 100;
export const subagentExtensions = { claude: '.md', codex: '.toml' };

export function subagentFormat(file) {
  if (typeof file !== 'string' || file.length > 1000) return;
  const parts = file.split('/');
  if (parts.some(part => !/^[\w.-]+$/.test(part) || ['.', '..', '.git'].includes(part))) return;
  const name = parts.pop();
  // ponytail: probe conventional agents directories; expand discovery if repositories ship agents elsewhere.
  if (!parts.includes('agents') || !name || name.startsWith('.') || /^skill\.md$/i.test(name)) return;
  if (name.endsWith('.md') && !parts.includes('.codex')) return 'claude';
  if (name.endsWith('.toml') && !parts.includes('.claude')) return 'codex';
}

export function subagentName(agent, text) {
  if (Buffer.byteLength(text) > maxSubagentBytes) return;
  try {
    const frontmatter = agent === 'claude' && /^﻿?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
    const data = agent === 'codex' ? parseToml(text) : frontmatter?.index === 0 ? parseYaml(frontmatter[1]) : null;
    if (validBinary(data?.name) && !data.name.startsWith('.') && typeof data.description === 'string' && data.description.trim() &&
        (agent === 'claude' || typeof data.developer_instructions === 'string' && data.developer_instructions.trim())) return data.name;
  } catch { /* Invalid metadata is not an installable subagent. */ }
}

export const subagentRecipe = (source, version, { agent, name, subpath }) => ({
  backend: 'files', kind: 'subagent', source: { ...source, subpath }, version, agent, name,
});
