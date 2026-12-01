import React, { useState } from 'react';
import type { ManageableItem } from './data/items';

export type SkillReceipt = {
  id: string;
  name: string;
  kind: 'skill';
  recipe: { backend: 'files'; source: { githubUrl: string; subpath: string; ref: string } };
  version: string;
  storePath: string;
  status: 'enabled' | 'disabled' | 'conflict';
  error?: string;
  activations: Record<'codex' | 'claude', { path: string; enabled: boolean }>;
};

export type CliReceipt = Omit<SkillReceipt, 'kind' | 'recipe' | 'activations'> & {
  kind: 'cli';
  recipe: { backend: 'nix'; binary: string; source: { githubUrl: string; subpath: string; ref: string; type: 'flake' | 'nixpkgs'; attribute: string } };
  activations: { cli: { path: string; enabled: boolean } };
  needsPath?: boolean;
};

export type Receipt = SkillReceipt | CliReceipt;

export function mergeInstallerReceipts(items: ManageableItem[], receipts: Receipt[]): ManageableItem[] {
  const key = (url: string) => url.replace(/\/$/, '').replace(/\.git$/, '').toLowerCase();
  return items.map(item => {
    const installedComponents = receipts.filter(receipt => key(receipt.recipe.source.githubUrl) === key(item.githubUrl));
    return { ...item, installedComponents, ...(installedComponents.length ? { installed: true, currentVersion: installedComponents[0].version.slice(0, 12), hasUpdate: false, updateStatus: undefined } : {}) };
  });
}

export function installationStatus(item: ManageableItem) {
  if (!item.installed) return 'Not installed';
  if (!item.installedComponents?.length) return 'Installed · Unmanaged';
  if (item.installedComponents.some(receipt => receipt.status === 'conflict')) return 'Installed · Conflict';
  return item.installedComponents.some(receipt => receipt.status === 'enabled') ? 'Installed · Enabled' : 'Installed · Disabled';
}

export async function executeInstallerAction(body: Record<string, unknown>) {
  const post = async (route: string, value: Record<string, unknown>) => {
    const response = await fetch(`/api/installer/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
    const data = await response.json();
    if (!response.ok) throw Object.assign(new Error(data.error || 'Installer request failed.'), { code: data.code });
    return data;
  };
  const plan = await post('plan', body);
  return post('execute', { planId: plan.id });
}

export function InstallerControls({ item, onChanged, onInstall, installDisabled }: { item: ManageableItem; onChanged: () => Promise<void>; onInstall: () => void; installDisabled?: boolean }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const receipts = item.installedComponents ?? [];
  const apply = async (body: Record<string, unknown>) => {
    if (working) return;
    setWorking(true);
    setError('');
    try {
      await executeInstallerAction(body);
      await onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Installer request failed.');
    } finally { setWorking(false); }
  };
  return <div className="skill-controls flex flex-col gap-2" onClick={event => event.stopPropagation()} aria-busy={working}>
    {receipts.length ? receipts.map(receipt => receipt.kind === 'cli' ? <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">CLI {receipt.name} · {receipt.recipe.source.type === 'flake' ? 'repository flake' : `nixpkgs#${receipt.recipe.source.attribute}`}</span>
      <code className="text-xs">{receipt.activations.cli.path}</code>
      {/* One wrapper per CLI: the switch adds or removes DotCode's own wrapper; the Nix out-link stays. */}
      <button type="button" role="switch" aria-label={`Enable ${receipt.name} on PATH`} aria-checked={receipt.activations.cli.enabled}
        disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: receipt.activations.cli.enabled ? 'disable' : 'enable', componentId: receipt.id })}>
        PATH: {receipt.activations.cli.enabled ? 'On' : 'Off'}
      </button>
      <button type="button" disabled={working} className="rt-button" onClick={() => void apply({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.needsPath && <p className="text-xs">Add {receipt.activations.cli.path.slice(0, receipt.activations.cli.path.lastIndexOf('/'))} to PATH to run {receipt.name}.</p>}
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div> : <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">{receipt.name}</span>
      {(['codex', 'claude'] as const).map(agent => <button key={agent} type="button" role="switch"
        aria-label={`Enable ${receipt.name} for ${agent === 'codex' ? 'Codex' : 'Claude'}`} aria-checked={receipt.activations[agent].enabled}
        disabled={working} className="rt-button" onClick={() => void apply({ action: receipt.activations[agent].enabled ? 'disable' : 'enable', componentId: receipt.id, agent })}>
        {agent === 'codex' ? 'Codex' : 'Claude'}: {receipt.activations[agent].enabled ? 'On' : 'Off'}
      </button>)}
      <button type="button" disabled={working} className="rt-button" onClick={() => void apply({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div>) : item.installed
      // No Receipt: DotCode never runs old lifecycle scripts, so there is nothing to act on.
      ? <span className="text-xs" title="Installed without DotCode. Manage it with the tool that installed it.">Unmanaged · display only</span>
      : <button type="button" disabled={installDisabled} className="rt-button rt-primary" onClick={onInstall}>Install</button>}
    {error && <p role="alert" className="text-xs text-(--ctp-red)">{error}</p>}
  </div>;
}
