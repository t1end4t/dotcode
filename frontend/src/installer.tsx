import React, { useState } from 'react';
import type { ManageableItem } from './data/items';

type ReceiptFields = {
  id: string;
  name: string;
  version: string;
  storePath: string;
  status: 'enabled' | 'disabled' | 'conflict';
  previous?: { version: string };
  pinnedVersion?: string;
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
type McpReceipt = ReceiptFields & {
  kind: 'mcp';
  agent: 'codex' | 'claude';
  recipe: { backend: 'mcp'; source: Source };
  activations: { mcp: Activation };
};
export type Receipt = SkillReceipt | CliReceipt | DesktopAppReceipt | McpReceipt;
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

type UpdatePlan = { id: string; action?: 'update' | 'rollback'; componentName: string; currentVersion: string; version: string; removedFiles?: string[] };
type InstallerResult = { approval?: UpdatePlan; message?: string; warnings?: string[] };

async function postInstaller(route: string, value: Record<string, unknown>) {
  const response = await fetch(`/api/installer/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Installer request failed.'), { code: data.code });
  return data;
}

export async function executeInstallerAction(body: Record<string, unknown>): Promise<InstallerResult> {
  const plan = await postInstaller('plan', body);
  if (body.action === 'update') return plan.componentName ? { approval: plan } : { message: 'Already up to date.' };
  if (body.action === 'rollback' && plan.removedFiles?.length) return { approval: plan };
  return postInstaller('execute', { planId: plan.id });
}

export function UpdateApproval({ plan, disabled, onApprove, onCancel }: { plan: UpdatePlan; disabled: boolean; onApprove: () => void; onCancel: () => void }) {
  const rollback = plan.action === 'rollback';
  return <section className="update-approval" aria-label={`Review ${rollback ? 'rollback' : 'update'} for ${plan.componentName}`}>
    <strong>{rollback ? 'Roll back' : 'Update'} {plan.componentName}</strong>
    <p><code>{displayVersion(plan.currentVersion)}</code> to <code>{displayVersion(plan.version)}</code></p>
    {Boolean(plan.removedFiles?.length) && <>
      <p>Files that will no longer be available in the active skill:</p>
      <ul aria-label="Files to remove">{plan.removedFiles?.map(file => <li key={file}><code>{file}</code></li>)}</ul>
    </>}
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={disabled} className="rt-button rt-primary" onClick={onApprove}>Approve {rollback ? 'rollback' : 'update'}</button>
      <button type="button" disabled={disabled} className="rt-button" onClick={onCancel}>Cancel</button>
    </div>
  </section>;
}

export function InstallerControls({ item, onChanged, onInstall, installDisabled }: { item: ManageableItem; onChanged: () => Promise<void>; onInstall: (kind?: InstallKind) => void; installDisabled?: boolean }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [approval, setApproval] = useState<UpdatePlan>();
  const receipts = item.installedComponents ?? [];
  const hasCli = receipts.some(receipt => receipt.kind === 'cli');
  const hasDesktopApp = receipts.some(receipt => receipt.kind === 'desktop-app');
  // Card evidence is advisory; the installer verifies the selected Recipe again before planning.
  const detection = item.detection;
  const usable = detection?.source === 'github-detector' && !detection.error;
  const mayHaveCli = usable && (detection.nixpkgsCli === true || detection.badges.some(badge => ['CLI', 'Nix flake', 'npm CLI'].includes(badge)));
  const mayHaveDesktopApp = usable && detection.badges.includes('AppImage');
  const mayHaveMcp = usable && detection.badges.includes('MCP') && ['codex', 'claude'].some(agent =>
    !receipts.some(receipt => receipt.kind === 'mcp' && receipt.agent === agent));
  const hasRemainingSkill = detection?.skillPaths.some(subpath =>
    !receipts.some(receipt => receipt.kind === 'skill' && receipt.recipe.source.subpath === subpath));
  const installButton = (label: string, kind?: InstallKind) => <button type="button" disabled={working || Boolean(approval) || installDisabled}
    className="rt-button rt-primary" onClick={() => onInstall(kind)}>{label}</button>;
  const apply = async (operation: () => Promise<InstallerResult>) => {
    if (working) return;
    setWorking(true);
    setError('');
    setNotice('');
    setApproval(undefined);
    try {
      const result = await operation();
      if (result.approval) setApproval(result.approval);
      else if (!result.message) await onChanged();
      setNotice([result.message, ...result.warnings ?? []].filter(Boolean).join(' '));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Installer request failed.');
    } finally { setWorking(false); }
  };
  const act = (body: Record<string, unknown>) => void apply(() => executeInstallerAction(body));
  const locked = working || Boolean(approval);
  const versionControls = (receipt: Receipt) => {
    if (receipt.recipe.backend !== 'files' && receipt.recipe.backend !== 'nix') return null;
    const disabled = locked || receipt.status === 'conflict';
    const pinned = Boolean(receipt.pinnedVersion);
    const change = (action: string) => act({ action, componentId: receipt.id });
    return <>
      {pinned && <span className="text-xs">Pinned</span>}
      <button type="button" className="rt-button" disabled={disabled || pinned}
        aria-label={`Check for updates for ${receipt.name}`} onClick={() => change('update')}>Check for updates</button>
      {receipt.previous && <button type="button" className="rt-button" disabled={disabled}
        aria-label={`Roll back ${receipt.name} to ${displayVersion(receipt.previous.version)}`} onClick={() => change('rollback')}>Rollback</button>}
      <button type="button" className="rt-button" disabled={disabled}
        aria-label={`${pinned ? 'Unpin' : 'Pin'} ${receipt.name}`} onClick={() => change(pinned ? 'unpin' : 'pin')}>{pinned ? 'Unpin' : 'Pin'}</button>
    </>;
  };
  return <div className="skill-controls flex flex-col gap-2" onClick={event => event.stopPropagation()} aria-busy={working}>
    {receipts.map(receipt => receipt.kind === 'cli' ? <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">CLI {receipt.name} · {receipt.recipe.backend === 'mise' ? `mise (${receipt.recipe.source.type}:${receipt.recipe.source.package})` : receipt.recipe.source.type === 'flake' ? 'repository flake' : `nixpkgs#${receipt.recipe.source.attribute}`} · {displayVersion(receipt.version)} · {receipt.status}</span>
      <code className="text-xs">{receipt.activations.cli.path}</code>
      {/* One wrapper per CLI: the switch adds or removes DotCode's own wrapper; the Store version stays. */}
      <button type="button" role="switch" aria-label={`Enable ${receipt.name} on PATH`} aria-checked={receipt.activations.cli.enabled}
        disabled={locked || receipt.status === 'conflict'} className="rt-button" onClick={() => act({ action: receipt.activations.cli.enabled ? 'disable' : 'enable', componentId: receipt.id })}>
        PATH: {receipt.activations.cli.enabled ? 'On' : 'Off'}
      </button>
      {versionControls(receipt)}
      <button type="button" disabled={locked} className="rt-button" onClick={() => act({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.needsPath && <p className="text-xs">Add {receipt.activations.cli.path.slice(0, receipt.activations.cli.path.lastIndexOf('/'))} to PATH to run {receipt.name}.</p>}
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div> : receipt.kind !== 'skill' ? (() => {
      const activation = receipt.kind === 'desktop-app' ? receipt.activations.launcher : receipt.activations.mcp;
      const label = receipt.kind === 'desktop-app' ? 'Launcher' : receipt.agent === 'codex' ? 'Codex' : 'Claude Code';
      const context = receipt.kind === 'desktop-app' ? 'in the application menu' : `for ${label}`;
      return <div key={receipt.id} className="flex flex-wrap items-center gap-2">
        <span className="text-xs">{receipt.kind === 'desktop-app' ? 'AppImage' : 'MCP'} {receipt.name} · {receipt.version} · {receipt.status}</span>
        {receipt.kind === 'desktop-app' && receipt.unverified && <span className="text-xs" title="The release did not provide a digest">Unverified</span>}
        <code className="text-xs">{activation.path}</code>
        <button type="button" role="switch" aria-label={`Enable ${receipt.name} ${context}`} aria-checked={activation.enabled}
          disabled={locked || receipt.status === 'conflict'} className="rt-button" onClick={() => act({ action: activation.enabled ? 'disable' : 'enable', componentId: receipt.id })}>
          {label}: {activation.enabled ? 'On' : 'Off'}
        </button>
        <button type="button" disabled={locked || receipt.status === 'conflict'} className="rt-button" onClick={() => act({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
        {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
      </div>;
    })() : <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">{receipt.name} · {displayVersion(receipt.version)}</span>
      {(['codex', 'claude'] as const).map(agent => {
        const activation = receipt.activations[agent];
        const label = agent === 'codex' ? 'Codex' : 'Claude';
        return <button key={agent} type="button" role="switch"
          aria-label={`Enable ${receipt.name} for ${label}`} aria-checked={activation.enabled}
          disabled={locked || receipt.status === 'conflict'} className="rt-button" onClick={() => act({ action: activation.enabled ? 'disable' : 'enable', componentId: receipt.id, agent })}>
          {label}: {activation.enabled ? 'On' : 'Off'}
        </button>;
      })}
      {versionControls(receipt)}
      <button type="button" aria-label={`Uninstall ${receipt.name}`} disabled={locked || receipt.status === 'conflict'} className="rt-button" onClick={() => act({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div>)}
    {/* Without a Receipt, an existing installation remains display-only. */}
    {item.installed && !receipts.length
      ? <span className="text-xs" title="Installed without DotCode. Manage it with the tool that installed it.">Unmanaged · display only</span>
      : !receipts.length ? installButton('Install') : <>
        {!hasCli && mayHaveCli && installButton('Install CLI', 'cli')}
        {!hasDesktopApp && mayHaveDesktopApp && installButton('Install desktop app', 'desktop-app')}
        {mayHaveMcp && installButton('Install MCP server', 'mcp')}
        {hasRemainingSkill && installButton('Install skill', 'skill')}
      </>}
    {approval && <UpdateApproval plan={approval} disabled={working} onCancel={() => setApproval(undefined)}
      onApprove={() => void apply(() => postInstaller('execute', { planId: approval.id, approvedRemovals: approval.removedFiles }))} />}
    {notice && <p role="status" className="text-xs">{notice}</p>}
    {error && <p role="alert" className="text-xs text-(--ctp-red)">{error}</p>}
  </div>;
}
