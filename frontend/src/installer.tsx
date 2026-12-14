import React, { useEffect, useState } from 'react';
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
type ReleaseVariant = 'cpu' | 'cuda' | 'rocm' | 'vulkan';
const variantLabels = { cpu: 'CPU', cuda: 'CUDA', rocm: 'ROCm', vulkan: 'Vulkan' };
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
    | { backend: 'mise'; binary: string; version: string; requirements: string[]; variant?: ReleaseVariant; source: Source & { type: 'npm' | 'pipx' | 'cargo' | 'go' | 'github'; package: string; asset?: string } };
  activations: { cli: Activation };
  needsPath?: boolean;
};

export type DesktopAppReceipt = ReceiptFields & {
  kind: 'desktop-app';
  recipe: { backend: 'appimage'; version: string; variant?: ReleaseVariant; source: Source & { asset: string; size: number; digest?: string } };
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
type SubagentReceipt = ReceiptFields & {
  kind: 'subagent';
  agent: 'codex' | 'claude';
  recipe: { backend: 'files'; source: Source };
  activations: { subagent: Activation };
};
type PluginReceipt = ReceiptFields & {
  kind: 'plugin';
  agent: 'claude' | 'codex';
  recipe: { backend: 'plugin'; source: Source; marketplacePath?: string; agent?: 'codex' };
  activations: { plugin: Activation };
};
type ServiceStatus = { state: string; enabled?: boolean; autostart?: boolean; port?: number; listening?: boolean; error?: string;
  secretFile?: string; missingKeys?: string[]; secretError?: string };
type ServiceReceipt = Omit<ReceiptFields, 'storePath'> & {
  kind: 'service';
  recipe: { backend: 'systemd'; source: Source; cliId: string; modelPath?: string };
  activations: { unit: Activation };
  service: ServiceStatus;
};
export type Receipt = SkillReceipt | CliReceipt | DesktopAppReceipt | McpReceipt | SubagentReceipt | PluginReceipt | ServiceReceipt;
export type InstallKind = Exclude<Receipt['kind'], 'service'>;

export const displayVersion = (version: string) => /^[a-f\d]{40}$/.test(version) ? version.slice(0, 12) : version;

// ponytail: summarize the first CLI in the Card header; show each CLI's details in its own row.
export function primaryReceipt(receipts: Receipt[] = []) {
  return receipts.find(receipt => receipt.kind === 'cli') ?? receipts.find(receipt => receipt.kind !== 'service');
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
type UninstallPlan = { id: string; action: 'uninstall'; description: string; dataPaths: string[] };
type ModelPlan = { id: string; action: 'attach-model' | 'delete-model'; description?: string; modelPath?: string; componentId?: string };
type InstallerResult = { approval?: UpdatePlan | UninstallPlan | ModelPlan; message?: string; warnings?: string[] };

async function postInstaller(route: string, value: Record<string, unknown>) {
  const response = await fetch(`/api/installer/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Installer request failed.'), { code: data.code });
  return data;
}

export async function executeInstallerAction(body: Record<string, unknown>): Promise<InstallerResult> {
  const plan = await postInstaller('plan', body);
  if (body.action === 'attach-model' || body.action === 'delete-model') return { approval: { ...plan, action: body.action, modelPath: body.modelPath, componentId: body.componentId } };
  if (body.action === 'update') return plan.componentName ? { approval: plan } : { message: 'Already up to date.' };
  if (body.action === 'rollback' && plan.removedFiles?.length || body.action === 'uninstall' && plan.dataPaths?.length) return { approval: plan };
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

function UninstallApproval({ plan, disabled, onApprove, onCancel }: { plan: UninstallPlan; disabled: boolean; onApprove: (paths: string[]) => void; onCancel: () => void }) {
  return <form className="update-approval" aria-label="Review service removal" onSubmit={event => {
    event.preventDefault();
    onApprove(new FormData(event.currentTarget).getAll('dataPaths').map(String));
  }}>
    <strong>Remove service</strong>
    <p>{plan.description}</p>
    {plan.dataPaths.map(file => <label className="block break-all" key={file}>
      <input className="mr-2" type="checkbox" name="dataPaths" value={file} disabled={disabled} />Delete <code>{file}</code>
    </label>)}
    <div className="flex flex-wrap gap-2">
      <button type="submit" disabled={disabled} className="rt-button">Remove service</button>
      <button type="button" disabled={disabled} className="rt-button" onClick={onCancel}>Cancel</button>
    </div>
  </form>;
}

function NewService({ cli, locked, act }: { cli: CliReceipt; locked: boolean; act: (body: Record<string, unknown>) => Promise<void> }) {
  return <details className="w-full text-xs">
    <summary className="cursor-pointer">Run {cli.name} as a service</summary>
    <form className="mt-2 flex flex-col items-start gap-2" onSubmit={event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget);
      const args = String(fields.get('args') ?? '').split(/\r?\n/).filter(line => line.length);
      const port = String(fields.get('port') ?? '');
      const secretKeys = String(fields.get('secretKeys') ?? '').split(/\s+/).filter(Boolean);
      void act({ action: 'create-service', componentId: cli.id, args, ...(port && { port: Number(port) }), ...(secretKeys.length && { secretKeys }) });
    }}>
      <label className="w-full">CLI arguments (one per line, no shell or secrets)
        <textarea className="block w-full rounded border border-(--ctp-surface2) bg-(--ctp-base) p-2" name="args" rows={3} disabled={locked} />
      </label>
      <label>TCP port to monitor (optional)
        <input className="ml-2 rounded border border-(--ctp-surface2) bg-(--ctp-base) p-1" type="number" min={1} max={65535} name="port" disabled={locked} />
      </label>
      <label className="w-full">Required secret key names (optional, one per line)
        <textarea className="block w-full rounded border border-(--ctp-surface2) bg-(--ctp-base) p-2" name="secretKeys" rows={2} disabled={locked} />
        <span>Names only. Enter values in the local file after creation.</span>
      </label>
      <p>Configure the listener in the CLI arguments. Login autostart is on by default; creating the unit does not start it now.</p>
      <button type="submit" className="rt-button rt-primary" disabled={locked}>Create service</button>
    </form>
  </details>;
}

function ServiceControls({ receipt, locked, act }: { receipt: ServiceReceipt; locked: boolean; act: (body: Record<string, unknown>) => Promise<void> }) {
  const [details, setDetails] = useState<ServiceStatus>();
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    if (locked) return;
    const controller = new AbortController();
    const url = `/api/installer/services/${receipt.id}`;
    const load = async () => {
      try {
        const response = await fetch(url, { signal: controller.signal });
        const data = await response.json();
        if (controller.signal.aborted) return;
        if (!response.ok) throw new Error(data.error || 'Could not read service status.');
        setDetails(data);
        setReadError('');
      } catch (error) {
        if (!controller.signal.aborted) setReadError(error instanceof Error ? error.message : 'Could not read service status.');
      }
    };
    void load();
    // ponytail: poll visible services; add streaming only if live journal output is needed.
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 10000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [receipt.id, locked, refresh]);
  const info = details ?? receipt.service;
  const enabled = info.enabled ?? receipt.activations.unit.enabled;
  const running = ['active', 'activating', 'reloading', 'refreshing'].includes(info.state);
  const error = info.error;
  const change = (action: string, fields = {}) => {
    void act({ action, componentId: receipt.id, ...fields }).then(() => setRefresh(value => value + 1));
  };
  return <section className="service-controls" aria-label={`Service ${receipt.name}`}>
    <div className="service-meta">
      <strong>{receipt.name}</strong><span>{info.state}</span>
      {info.port !== undefined && <span>TCP {info.port} · {info.listening === undefined ? 'unknown' : info.listening ? 'listening' : 'not listening'}</span>}
    </div>
    <div className="flex flex-wrap gap-2">
      <button type="button" role="switch" aria-label={`Enable ${receipt.name}`} aria-checked={enabled} disabled={locked || Boolean(error)}
        className="rt-button" onClick={() => change(enabled ? 'disable' : 'enable')}>Unit: {enabled ? 'On' : 'Off'}</button>
      <button type="button" role="switch" aria-label={`Autostart ${receipt.name} on login`} aria-checked={Boolean(info.autostart)} disabled={locked || !enabled || Boolean(error)}
        className="rt-button" onClick={() => change('autostart', { autostart: !info.autostart })}>Login autostart: {info.autostart ? 'On' : 'Off'}</button>
      <button type="button" disabled={locked || !enabled || Boolean(error) || info.state === 'deactivating' ||
        !running && Boolean(info.secretError || info.missingKeys?.length)} className="rt-button"
        onClick={() => change(running ? 'stop' : 'start')}>{running ? 'Stop' : 'Start'}</button>
      <button type="button" disabled={locked || Boolean(error)} className="rt-button" onClick={() => change('uninstall')}>Remove service</button>
    </div>
    {info.secretFile && <p className="break-all text-xs">Secrets file: <code>{info.secretFile}</code></p>}
    {Boolean(info.missingKeys?.length) && <p role="status" className="break-words text-xs">Fill in before starting: <code>{info.missingKeys?.join(', ')}</code></p>}
    {(readError || error || info.secretError) && <p role="alert" className="text-xs text-(--ctp-red)">{readError || error || info.secretError}</p>}
    <details className="text-xs">
      <summary className="cursor-pointer">View recent logs locally</summary>
      <p>Service logs may contain secrets, so DotCode does not load them.</p>
      <code className="break-all">journalctl --user -u {receipt.name} -n 50</code>
    </details>
  </section>;
}

export type Model = { path: string; name: string; size: number; quant: string | null; mmproj: { path: string; name: string; size: number } | null; mmprojConflict?: boolean };

export function ModelList({ models, services, locked, onAction }: { models: Model[]; services: ServiceReceipt[]; locked: boolean; onAction: (body: Record<string, unknown>) => void }) {
  return models.length ? <ul aria-label="Models">{models.map(model => {
    const attached = services.filter(service => service.recipe.modelPath === model.path);
    return <li key={model.path} className="mb-3 break-all">
      <strong>{model.name}</strong> · {model.size.toLocaleString()} bytes{model.quant && ` · ${model.quant}`}{model.mmproj && ` · mmproj: ${model.mmproj.name} (${model.mmproj.size.toLocaleString()} bytes)`}<br /><code>{model.path}</code>
      {attached.length > 0 && <p>Attached to {attached.map(service => service.name).join(', ')}. Replace the Model or remove the service before deleting.</p>}
      {model.mmprojConflict && <p>Multiple mmproj files match. Keep one match or use an exact filename match before attaching.</p>}
      <div className="flex flex-wrap gap-2 mt-2">
        {services.filter(service => !attached.includes(service) && service.status !== 'conflict').map(service => <button key={service.id} type="button" className="rt-button" disabled={locked || model.mmprojConflict} onClick={() => onAction({ action: 'attach-model', componentId: service.id, modelPath: model.path })}>{service.recipe.modelPath ? 'Replace Model for' : 'Attach to'} {service.name}</button>)}
        <button type="button" className="rt-button" disabled={locked || attached.length > 0} onClick={() => onAction({ action: 'delete-model', modelPath: model.path })}>Delete {model.name}</button>
      </div>
    </li>;
  })}</ul> : <p>No models found.</p>;
}

export function Models({ items, onChanged }: { items: ManageableItem[]; onChanged: () => Promise<void> }) {
  const [models, setModels] = useState<Model[]>();
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const [approval, setApproval] = useState<ModelPlan>();
  const [refresh, setRefresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/installer/models', { signal: controller.signal }).then(async response => {
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load models.');
      if (!controller.signal.aborted) { setModels(data.models); setError(''); }
    }).catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load models.'); });
    return () => controller.abort();
  }, [refresh]);
  const services = items.flatMap(item => (item.installedComponents ?? []).filter((receipt): receipt is ServiceReceipt => receipt.kind === 'service'));
  const action = async (body: Record<string, unknown>) => {
    setWorking(true); setError('');
    try {
      const result = await executeInstallerAction(body);
      if (result.approval && (result.approval.action === 'attach-model' || result.approval.action === 'delete-model')) setApproval(result.approval);
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Installer request failed.'); }
    finally { setWorking(false); }
  };
  const approve = async () => {
    if (!approval) return;
    setWorking(true); setError('');
    try { await postInstaller('execute', { planId: approval.id }); setApproval(undefined); setRefresh(value => value + 1); await onChanged(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Installer request failed.'); }
    finally { setWorking(false); }
  };
  return <>
    <div className="library-heading"><div><h1 id="models-heading">Models</h1>
      <p>Attach to services that accept llama.cpp’s <code>--model</code> and <code>--mmproj</code> flags.</p></div>
      <button type="button" className="button" disabled={working || Boolean(approval)} onClick={() => setRefresh(value => value + 1)}>Refresh Models</button>
    </div>
    <section className="unmanaged-inventory skill-controls" aria-labelledby="models-heading">
    {error && <p role="alert" className="library-error">{error}</p>}
    {models ? <ModelList models={models} services={services} locked={working || Boolean(approval)} onAction={body => void action(body)} /> : !error && <p role="status">Loading models…</p>}
    {approval && <section className="update-approval" aria-label="Review model action">
      <strong>{approval.action === 'delete-model' ? 'Delete model' : 'Attach model'}</strong>
      {approval.description && <p>{approval.description}</p>}<p><code className="break-all">{approval.modelPath}</code></p>
      {approval.componentId && <p>Service: {services.find(service => service.id === approval.componentId)?.name ?? approval.componentId}</p>}
      <div className="flex flex-wrap gap-2"><button type="button" className="rt-button rt-primary" disabled={working} onClick={() => void approve()}>Approve {approval.action === 'delete-model' ? 'deletion' : 'attachment'}</button>
      <button type="button" className="rt-button" disabled={working} onClick={() => setApproval(undefined)}>Cancel</button></div>
    </section>}
    </section>
  </>;
}

export function InstallerControls({ item, onChanged, onInstall, installDisabled, serviceView = false }: { item: ManageableItem; onChanged: () => Promise<void>; onInstall?: (kind?: InstallKind) => void; installDisabled?: boolean; serviceView?: boolean }) {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [approval, setApproval] = useState<UpdatePlan | UninstallPlan>();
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
  const hasRemainingSubagent = usable && detection.subagents?.some(({ subpath }) =>
    !receipts.some(receipt => receipt.kind === 'subagent' && receipt.recipe.source.subpath === subpath));
  const hasRemainingPlugin = usable && detection.plugins?.some(({ name, subpath, marketplacePath, agent }) =>
    !receipts.some(receipt => receipt.kind === 'plugin' && receipt.agent === (agent ?? 'claude') && receipt.name === name && receipt.recipe.source.subpath === subpath && receipt.recipe.marketplacePath === marketplacePath));
  const hasRemainingSkill = detection?.skillPaths.some(subpath =>
    !receipts.some(receipt => receipt.kind === 'skill' && receipt.recipe.source.subpath === subpath));
  const installButton = (label: string, kind?: InstallKind) => <button type="button" disabled={working || Boolean(approval) || installDisabled}
    className="rt-button rt-primary" onClick={() => onInstall?.(kind)}>{label}</button>;
  const apply = async (operation: () => Promise<InstallerResult>) => {
    if (working) return;
    setWorking(true);
    setError('');
    setNotice('');
    setApproval(undefined);
    try {
      const result = await operation();
      if (result.approval && ('componentName' in result.approval || 'dataPaths' in result.approval)) setApproval(result.approval);
      else if (!result.message) await onChanged();
      setNotice([result.message, ...result.warnings ?? []].filter(Boolean).join(' '));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Installer request failed.');
    } finally { setWorking(false); }
  };
  const act = (body: Record<string, unknown>) => apply(() => executeInstallerAction(body));
  const locked = working || Boolean(approval);
  const versionControls = (receipt: SkillReceipt | CliReceipt | DesktopAppReceipt | PluginReceipt) => {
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
    {receipts.map(receipt => {
      if (receipt.kind === 'service') return serviceView ? <ServiceControls key={receipt.id} receipt={receipt} locked={locked} act={act} /> : null;
      if (serviceView) return null;
      const hasService = receipt.kind === 'cli' && receipts.some(item => item.kind === 'service' && item.recipe.cliId === receipt.id);
      const variantText = 'variant' in receipt.recipe && receipt.recipe.variant
        ? ` · ${variantLabels[receipt.recipe.variant]} (${receipt.recipe.source.asset})` : '';
      return receipt.kind === 'cli' ? <div key={receipt.id} className="flex flex-wrap items-center gap-2">
      <span className="text-xs">CLI {receipt.name} · {receipt.recipe.backend === 'mise' ? `mise (${receipt.recipe.source.type}:${receipt.recipe.source.package})` : receipt.recipe.source.type === 'flake' ? 'repository flake' : `nixpkgs#${receipt.recipe.source.attribute}`} · {displayVersion(receipt.version)}{variantText} · {receipt.status}</span>
      <code className="text-xs">{receipt.activations.cli.path}</code>
      {/* One wrapper per CLI: the switch adds or removes DotCode's own wrapper; the Store version stays. */}
      <button type="button" role="switch" aria-label={`Enable ${receipt.name} on PATH`} aria-checked={receipt.activations.cli.enabled}
        disabled={locked || receipt.status === 'conflict' || (hasService && receipt.activations.cli.enabled)} className="rt-button" onClick={() => act({ action: receipt.activations.cli.enabled ? 'disable' : 'enable', componentId: receipt.id })}>
        PATH: {receipt.activations.cli.enabled ? 'On' : 'Off'}
      </button>
      {versionControls(receipt)}
      <button type="button" disabled={locked || hasService} className="rt-button" onClick={() => act({ action: 'uninstall', componentId: receipt.id })}>Uninstall</button>
      {hasService ? <p className="w-full text-xs">Manage the service in <a className="workspace-link" href="#services">Services</a>. Remove it before disabling or uninstalling this CLI.</p>
        : <NewService cli={receipt} locked={locked || receipt.status !== 'enabled'} act={act} />}
      {receipt.needsPath && <p className="text-xs">Add {receipt.activations.cli.path.slice(0, receipt.activations.cli.path.lastIndexOf('/'))} to PATH to run {receipt.name}.</p>}
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div> : receipt.kind !== 'skill' ? (() => {
      const activation = receipt.kind === 'desktop-app' ? receipt.activations.launcher
        : receipt.kind === 'subagent' ? receipt.activations.subagent : receipt.kind === 'plugin' ? receipt.activations.plugin : receipt.activations.mcp;
      const kindLabel = { 'desktop-app': 'AppImage', subagent: 'Subagent', plugin: 'Plugin', mcp: 'MCP' }[receipt.kind];
      const label = receipt.kind === 'desktop-app' ? 'Launcher' : receipt.agent === 'codex' ? 'Codex' : 'Claude Code';
      const context = receipt.kind === 'desktop-app' ? 'in the application menu' : `for ${label}`;
      return <div key={receipt.id} className="flex flex-wrap items-center gap-2">
        <span className="text-xs">{kindLabel} {receipt.name} · {displayVersion(receipt.version)}{variantText} · {receipt.status}</span>
        {receipt.kind === 'desktop-app' && receipt.unverified && <span className="text-xs" title="The release did not provide a digest">Unverified</span>}
        <code className="text-xs">{activation.path}</code>
        <button type="button" role="switch" aria-label={`Enable ${receipt.name} ${context}`} aria-checked={activation.enabled}
          disabled={locked || receipt.status === 'conflict'} className="rt-button" onClick={() => act({ action: activation.enabled ? 'disable' : 'enable', componentId: receipt.id })}>
          {label}: {activation.enabled ? 'On' : 'Off'}
        </button>
        {(receipt.kind === 'desktop-app' || receipt.kind === 'plugin') && versionControls(receipt)}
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
    </div>;
    })}
    {/* Without a Receipt, an existing installation remains display-only. */}
    {!serviceView && (item.installed && !receipts.length
      ? <span className="text-xs" title="Installed without DotCode. Manage it with the tool that installed it.">Unmanaged · display only</span>
      : !receipts.length ? installButton('Install') : <>
        {!hasCli && mayHaveCli && installButton('Install CLI', 'cli')}
        {!hasDesktopApp && mayHaveDesktopApp && installButton('Install desktop app', 'desktop-app')}
        {mayHaveMcp && installButton('Install MCP server', 'mcp')}
        {hasRemainingSubagent && installButton('Install subagent', 'subagent')}
        {hasRemainingPlugin && installButton('Install plugin', 'plugin')}
        {hasRemainingSkill && installButton('Install skill', 'skill')}
      </>)}
    {approval && (approval.action === 'uninstall'
      ? <UninstallApproval plan={approval} disabled={working} onCancel={() => setApproval(undefined)}
          onApprove={paths => void apply(() => postInstaller('execute', { planId: approval.id, approvedRemovals: paths }))} />
      : <UpdateApproval plan={approval} disabled={working} onCancel={() => setApproval(undefined)}
          onApprove={() => void apply(() => postInstaller('execute', { planId: approval.id, approvedRemovals: approval.removedFiles }))} />)}
    {notice && <p role="status" className="text-xs">{notice}</p>}
    {error && <p role="alert" className="text-xs text-(--ctp-red)">{error}</p>}
  </div>;
}
