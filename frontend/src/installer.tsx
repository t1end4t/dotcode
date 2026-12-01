import React, { useState } from 'react';
import type { ManageableItem } from './data/items';

type ReceiptFields = {
  id: string;
  name: string;
  version: string;
  storePath: string;
  status: 'enabled' | 'disabled' | 'conflict';
  error?: string;
};
type Source = { githubUrl: string; subpath: string; ref: string };
type Activation = { path: string; enabled: boolean };
export type SkillReceipt = ReceiptFields & {
  kind: 'skill';
  recipe: { backend: 'files'; source: Source };
  activations: Record<'codex' | 'claude', Activation>;
};
export type Receipt = SkillReceipt | ReceiptFields & {
  kind: 'cli';
  recipe: { backend: 'mise' | 'nix'; source: Source };
  activations: { cli: Activation };
  needsPath?: boolean;
};

export function mergeInstallerReceipts(items: ManageableItem[], receipts: Receipt[]): ManageableItem[] {
  const key = (url: string) => url.replace(/\/$/, '').replace(/\.git$/, '').toLowerCase();
  return items.map(item => {
    const receiptsForCard = receipts.filter(receipt => key(receipt.recipe.source.githubUrl) === key(item.githubUrl));
    const first = receiptsForCard[0];
    return { ...item, receipts: receiptsForCard, ...(first ? { installed: true, currentVersion: first.recipe.backend === 'mise' ? first.version : first.version.slice(0, 12), hasUpdate: false, updateStatus: undefined } : {}) };
  });
}

export function installationStatus(item: ManageableItem) {
  if (!item.installed) return 'Not installed';
  if (!item.receipts?.length) return 'Installed · Unmanaged';
  if (item.receipts.some(receipt => receipt.status === 'conflict')) return 'Installed · Conflict';
  return item.receipts.some(receipt => receipt.status === 'enabled') ? 'Installed · Enabled' : 'Installed · Disabled';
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
  const receipts = item.receipts ?? [];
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
    {receipts.length ? receipts.map(receipt => <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">{receipt.name}</span>
      {receipts.length > 1 && receipt.recipe.backend === 'mise' && <code className="text-xs">{receipt.version}</code>}
      {Object.entries(receipt.activations).map(([agent, activation]) => {
        const label = agent === 'cli' ? 'PATH' : agent === 'codex' ? 'Codex' : 'Claude';
        return <button key={agent} type="button" role="switch"
          aria-label={`Enable ${receipt.name}${agent === 'cli' ? '' : ` for ${label}`}`} aria-checked={activation.enabled}
          disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: activation.enabled ? 'disable' : 'enable', componentId: receipt.id, agent })}>
          {label}: {activation.enabled ? 'On' : 'Off'}
        </button>;
      })}
      {receipt.kind === 'cli' && receipt.needsPath && <p className="text-xs">Add <code>{receipt.activations.cli.path.split('/').slice(0, -1).join('/')}</code> to PATH to run this CLI by name.</p>}
      <button type="button" disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div>) : item.installed
      // No Receipt: DotCode never runs old lifecycle scripts, so there is nothing to act on.
      ? <span className="text-xs" title="Installed without DotCode. Manage it with the tool that installed it.">Unmanaged · display only</span>
      : <button type="button" disabled={installDisabled} className="rt-button rt-primary" onClick={onInstall}>Install</button>}
    {error && <p role="alert" className="text-xs text-(--ctp-red)">{error}</p>}
  </div>;
}
