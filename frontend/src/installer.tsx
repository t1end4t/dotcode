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
export type CliReceipt = ReceiptFields & {
  kind: 'cli';
  recipe:
    | { backend: 'nix'; binary: string; source: Source & { type: 'flake' | 'nixpkgs'; attribute: string } }
    | { backend: 'mise'; binary: string; version: string; requirements: string[]; source: Source & { type: 'npm' | 'pipx' | 'cargo' | 'go' | 'github'; package: string } };
  activations: { cli: Activation };
  needsPath?: boolean;
};

export type DesktopAppReceipt = ReceiptFields & {
  kind: 'desktop-app';
  recipe: { backend: 'appimage'; version: string; source: Source & { asset: string; size: number; digest?: string } };
  digest: string;
  unverified: boolean;
  activations: { launcher: Activation };
};
export type Receipt = SkillReceipt | CliReceipt | DesktopAppReceipt;
export type InstallKind = Receipt['kind'];

export const displayVersion = (version: string) => /^[a-f\d]{40}$/.test(version) ? version.slice(0, 12) : version;

// ponytail: summarize the first CLI in the Card header; show each CLI's details in its own row.
export function primaryReceipt(receipts: Receipt[] = []) {
  return receipts.find(receipt => receipt.kind === 'cli') ?? receipts[0];
}

export function mergeInstallerReceipts(items: ManageableItem[], receipts: Receipt[]): ManageableItem[] {
  const key = (url: string) => url.replace(/\/$/, '').replace(/\.git$/i, '').toLowerCase();
  return items.map(item => {
    const installedComponents = receipts.filter(receipt => key(receipt.recipe.source.githubUrl) === key(item.githubUrl));
    const primary = primaryReceipt(installedComponents);
    return { ...item, installedComponents, ...(primary && { installed: true, currentVersion: displayVersion(primary.version), hasUpdate: false, updateStatus: undefined }) };
  });
}

export function installationState(item: ManageableItem) {
  if (!item.installed) return 'available';
  const receipts = item.installedComponents ?? [];
  if (!receipts.length) return 'unmanaged';
  const primary = primaryReceipt(receipts);
  if (primary && primary.kind !== 'skill') return primary.status;
  if (receipts.some(receipt => receipt.status === 'conflict')) return 'conflict';
  return receipts.some(receipt => receipt.status === 'enabled') ? 'enabled' : 'disabled';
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

export function InstallerControls({ item, onChanged, onInstall, installDisabled }: { item: ManageableItem; onChanged: () => Promise<void>; onInstall: (kind?: InstallKind) => void; installDisabled?: boolean }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const receipts = item.installedComponents ?? [];
  const hasCli = receipts.some(receipt => receipt.kind === 'cli');
  const hasDesktopApp = receipts.some(receipt => receipt.kind === 'desktop-app');
  // Card evidence is advisory; the installer verifies the selected Recipe again before planning.
  const detection = item.detection;
  const usable = detection?.source === 'github-detector' && !detection.error;
  const mayHaveCli = usable && (detection.nixpkgsCli === true || detection.badges.some(badge => ['CLI', 'Nix flake', 'npm CLI'].includes(badge)));
  const mayHaveDesktopApp = usable && detection.badges.includes('AppImage');
  const hasRemainingSkill = detection?.skillPaths.some(subpath =>
    !receipts.some(receipt => receipt.kind === 'skill' && receipt.recipe.source.subpath === subpath));
  const installButton = (label: string, kind?: InstallKind) => <button type="button" disabled={working || installDisabled}
    className="rt-button rt-primary" onClick={() => onInstall(kind)}>{label}</button>;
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
    {receipts.map(receipt => receipt.kind === 'cli' ? <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">CLI {receipt.name} · {receipt.recipe.backend === 'mise' ? `mise (${receipt.recipe.source.type}:${receipt.recipe.source.package})` : receipt.recipe.source.type === 'flake' ? 'repository flake' : `nixpkgs#${receipt.recipe.source.attribute}`} · {displayVersion(receipt.version)} · {receipt.status}</span>
      <code className="text-xs">{receipt.activations.cli.path}</code>
      {/* One wrapper per CLI: the switch adds or removes DotCode's own wrapper; the Store version stays. */}
      <button type="button" role="switch" aria-label={`Enable ${receipt.name} on PATH`} aria-checked={receipt.activations.cli.enabled}
        disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: receipt.activations.cli.enabled ? 'disable' : 'enable', componentId: receipt.id })}>
        PATH: {receipt.activations.cli.enabled ? 'On' : 'Off'}
      </button>
      <button type="button" disabled={working} className="rt-button" onClick={() => void apply({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.needsPath && <p className="text-xs">Add {receipt.activations.cli.path.slice(0, receipt.activations.cli.path.lastIndexOf('/'))} to PATH to run {receipt.name}.</p>}
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div> : receipt.kind === 'desktop-app' ? <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">AppImage {receipt.name} · {receipt.version} · {receipt.status}</span>
      {receipt.unverified && <span className="text-xs" title="The release did not provide a digest">Unverified</span>}
      <code className="text-xs">{receipt.activations.launcher.path}</code>
      <button type="button" role="switch" aria-label={`Enable ${receipt.name} in the application menu`} aria-checked={receipt.activations.launcher.enabled}
        disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: receipt.activations.launcher.enabled ? 'disable' : 'enable', componentId: receipt.id })}>
        Launcher: {receipt.activations.launcher.enabled ? 'On' : 'Off'}
      </button>
      <button type="button" disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div> : <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">{receipt.name}</span>
      {(['codex', 'claude'] as const).map(agent => {
        const activation = receipt.activations[agent];
        const label = agent === 'codex' ? 'Codex' : 'Claude';
        return <button key={agent} type="button" role="switch"
          aria-label={`Enable ${receipt.name} for ${label}`} aria-checked={activation.enabled}
          disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: activation.enabled ? 'disable' : 'enable', componentId: receipt.id, agent })}>
          {label}: {activation.enabled ? 'On' : 'Off'}
        </button>;
      })}
      <button type="button" aria-label={`Uninstall ${receipt.name}`} disabled={working || receipt.status === 'conflict'} className="rt-button" onClick={() => void apply({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div>)}
    {/* Without a Receipt, an existing installation remains display-only. */}
    {item.installed && !receipts.length
      ? <span className="text-xs" title="Installed without DotCode. Manage it with the tool that installed it.">Unmanaged · display only</span>
      : !receipts.length ? installButton('Install') : <>
        {!hasCli && mayHaveCli && installButton('Install CLI', 'cli')}
        {!hasDesktopApp && mayHaveDesktopApp && installButton('Install desktop app', 'desktop-app')}
        {hasRemainingSkill && installButton('Install skill', 'skill')}
      </>}
    {error && <p role="alert" className="text-xs text-(--ctp-red)">{error}</p>}
  </div>;
}
