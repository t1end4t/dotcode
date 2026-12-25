import React, { useEffect, useRef, useState } from 'react';
import { BookOpen, Box, Cpu, HardDrive, Monitor, Pin, PinOff, Play, Plus, Plug, RefreshCw, RotateCcw, Server, Terminal, Trash2, UserRound } from 'lucide-react';
import { AttachReference, ModelMetrics, ModelWorkspace, WorkspaceDialog } from './components/LocalWorkspace';
import { workspaceDrag, type WorkspaceAttachment } from './workspaceAttachment';
import type { ManageableItem } from './data/items';

type Attach = (item: WorkspaceAttachment) => void;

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
  sideBySide?: boolean;
};

export type DesktopAppReceipt = ReceiptFields & {
  kind: 'desktop-app';
  recipe: { backend: 'appimage'; version: string; variant?: ReleaseVariant; source: Source & { asset: string; size: number; digest?: string } };
  digest: string;
  unverified: boolean;
  activations: { launcher: Activation; companion?: Activation };
  needsPath?: boolean;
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
type ServiceStatus = { state: string; management?: 'ready' | 'conflict' | 'unavailable'; repair?: '9router-non-tty'; enabled?: boolean; autostart?: boolean; port?: number; listening?: boolean; error?: string;
  secretFile?: string; missingKeys?: string[]; secretError?: string };
export const serviceRunning = (state: string) => ['active', 'activating', 'reloading', 'refreshing'].includes(state);
export type ServiceReceipt = Omit<ReceiptFields, 'storePath'> & {
  kind: 'service';
  recipe: { backend: 'systemd'; source: Source; cliId: string; args: string[]; secretKeys?: string[]; modelPath?: string }
    | { backend: 'systemd-existing'; source: Source; cliId?: never; args?: never; modelPath?: never };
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
  const receipts = item.installedComponents ?? [];
  if (!item.installed && !receipts.some(receipt => receipt.kind === 'service' && receipt.recipe.backend === 'systemd-existing')) return 'available';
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
const updateStages = {
  checking: 'Checking for updates…', preparing: 'Preparing the new version…', downloading: 'Downloading AppImage…',
  requirements: 'Preparing the AppImage runtime…', verifying: 'Verifying the stored version…',
  switching: 'Switching to the new version…', finishing: 'Finishing the update…', refreshing: 'Refreshing the Card…',
};
type UpdateProgress = { stage: keyof typeof updateStages; bytes?: number; total?: number };

async function postInstaller(route: string, value: Record<string, unknown>) {
  const response = await fetch(`/api/installer/${route}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
  const data = await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || 'Installer request failed.'), { code: data.code });
  return data;
}

function useInstallerRequest(fallbackError = 'Installer request failed.') {
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const run = async (operation: () => Promise<void>) => {
    setWorking(true);
    setError('');
    try { await operation(); }
    catch (failure) { setError(failure instanceof Error ? failure.message : fallbackError); }
    finally { setWorking(false); }
  };
  return { working, error, setError, run };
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

function useServiceStates(receipts: Receipt[]) {
  const [read, setRead] = useState<{ receipts: Receipt[]; states?: Record<string, ServiceStatus>; error?: string }>();
  useEffect(() => {
    if (!receipts.some(receipt => receipt.kind === 'service')) return;
    const controller = new AbortController();
    const load = async () => {
      try {
        const response = await fetch('/api/installer/services', { signal: controller.signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || 'Could not read service status.');
        if (!controller.signal.aborted) setRead({ receipts, states: Object.fromEntries(data.services.map((status: ServiceStatus & { componentId: string }) => [status.componentId, status])) });
      } catch (error) {
        if (!controller.signal.aborted) setRead(previous => ({ receipts, states: previous?.receipts === receipts ? previous.states : undefined, error: error instanceof Error ? error.message : 'Could not read service status.' }));
      }
    };
    void load();
    // ponytail: poll visible service states; use events if state needs to update instantly.
    const timer = window.setInterval(() => { if (!document.hidden) void load(); }, 10000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [receipts]);
  const states = read?.receipts === receipts ? read.states : undefined;
  return { services: receipts.filter(receipt => receipt.kind === 'service').map(receipt => ({ ...receipt, service: states?.[receipt.id] ?? receipt.service })), error: read?.receipts === receipts ? read.error : undefined };
}

export function Services({ receipts, loaded, onChanged, onAttach }: { receipts: Receipt[]; loaded: boolean; onChanged: () => Promise<void>; onAttach: Attach }) {
  const { services, error: readError } = useServiceStates(receipts);
  const clis = receipts.filter(receipt => receipt.kind === 'cli');
  const available = clis.filter(cli => cli.status === 'enabled' && !services.some(service => service.recipe.cliId === cli.id));
  const dialog = useRef<HTMLDialogElement>(null);
  const { working, error, setError, run } = useInstallerRequest('Could not create service.');
  const create = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (working) return;
    const fields = new FormData(event.currentTarget);
    const args = String(fields.get('args')).split(/\r?\n/).filter(Boolean);
    const port = String(fields.get('port'));
    const secretKeys = String(fields.get('secretKeys')).split(/\s+/).filter(Boolean);
    return run(async () => {
      await executeInstallerAction({ action: 'create-service', componentId: fields.get('cli'), args, secretKeys, ...(port && { port: Number(port) }) });
      dialog.current?.close();
      await onChanged();
    });
  };
  return <>
    <div className="library-heading"><div><h1>Services</h1><p>{loaded ? `${services.filter(receipt => serviceRunning(receipt.service.state)).length} running · ${services.length} configured` : 'Manage services created from installed CLIs.'}</p></div><button className="button primary" disabled={!loaded || working} onClick={() => { setError(''); dialog.current?.querySelector('form')?.reset(); dialog.current?.showModal(); }}><Plus size={16} />Create service</button></div>
    {readError && <p role="alert" className="library-error">{readError}</p>}
    {loaded && (services.length ? <section className="card-grid service-grid managed-service-grid" aria-label="Managed services">{services.map(receipt => <ServiceControls key={receipt.id} receipt={receipt} cli={clis.find(cli => cli.id === receipt.recipe.cliId)} onChanged={onChanged} onAttach={onAttach} />)}</section> : <div className="empty workspace-empty"><Server size={22} /><h2>No services configured</h2><p>Create a service from an enabled CLI.</p></div>)}
    <WorkspaceDialog title="Create service" dialogRef={dialog}>
      {available.length ? <form className="workspace-form" onSubmit={event => void create(event)}>
        <label>Enabled CLI<select name="cli" required defaultValue="" disabled={working}><option value="" disabled>Choose a CLI</option>{available.map(cli => <option value={cli.id} key={cli.id}>{cli.name}</option>)}</select></label>
        <label>TCP port to monitor <span>(optional)</span><input type="number" name="port" min={1} max={65535} placeholder="8080" disabled={working} /></label>
        <details className="workspace-disclosure"><summary>Arguments and secret names</summary><label>Arguments <span>(one per line)</span><textarea name="args" rows={3} disabled={working} placeholder="No shell commands or secrets" /></label><label>Required environment variable names <span>(no values)</span><textarea name="secretKeys" rows={2} disabled={working} placeholder="API_KEY" /></label></details>
        <p>Configure the listener in the CLI arguments. Login autostart is on by default; creating the unit does not start it now.</p>
        {error && <p role="alert" className="library-error">{error}</p>}
        <footer><button type="button" className="button" onClick={() => dialog.current?.close()}>Cancel</button><button className="button primary" disabled={working}>Create service</button></footer>
      </form> : <div className="workspace-form"><p>No enabled CLI is available. Enable a CLI in Library or choose one that does not already have a service.</p><footer><a className="button primary" href="#library" onClick={() => dialog.current?.close()}>Go to Library</a></footer></div>}
    </WorkspaceDialog>
  </>;
}

function ServiceControls({ receipt, cli, onChanged, onAttach }: { receipt: ServiceReceipt; cli?: CliReceipt; onChanged: () => Promise<void>; onAttach: Attach }) {
  const { working, error: actionError, run } = useInstallerRequest('Service action failed.');
  const [notice, setNotice] = useState('');
  const [approval, setApproval] = useState<UninstallPlan>();
  const [confirmUnregister, setConfirmUnregister] = useState(false);
  const locked = working || Boolean(approval) || confirmUnregister;
  const dialog = useRef<HTMLDialogElement>(null);
  const [log, setLog] = useState<{ text?: string; next?: string; error?: string; loading?: boolean }>({});
  const logRequest = useRef<AbortController | null>(null);
  useEffect(() => () => logRequest.current?.abort(), [receipt.id]);
  const loadLogs = async (before?: string) => {
    logRequest.current?.abort();
    const controller = logRequest.current = new AbortController();
    setLog(current => ({ ...(before ? current : {}), loading: true, error: undefined }));
    const query = new URLSearchParams({ logs: '1', ...(before && { before }) });
    try {
      const response = await fetch(`/api/installer/services/${encodeURIComponent(receipt.id)}?${query}`, { signal: controller.signal });
      const data = await response.json();
      if (!response.ok || typeof data.logs !== 'string') throw new Error(data.logsError || data.error || 'Could not read service logs.');
      if (!controller.signal.aborted) setLog(current => ({
        text: [before ? current.text : '', data.logs].filter(Boolean).join('\n'), next: data.nextCursor,
      }));
    } catch (error) {
      if (!controller.signal.aborted) setLog(current => ({ ...current, loading: false, error: error instanceof Error ? error.message : 'Could not read service logs.' }));
    }
  };
  const info = receipt.service;
  const adopted = receipt.recipe.backend === 'systemd-existing';
  const enabled = info.enabled ?? receipt.activations.unit.enabled;
  const running = serviceRunning(info.state);
  const failed = info.state === 'failed';
  const blocked = locked || Boolean(info.error);
  const canUnregister = adopted || info.management === 'conflict';
  const attachment: WorkspaceAttachment = { kind: 'service', id: receipt.id, label: receipt.name };
  const apply = (operation: () => Promise<InstallerResult>) => run(async () => {
    setNotice(''); setApproval(undefined);
    const result = await operation();
    if (result.approval && 'dataPaths' in result.approval) setApproval(result.approval);
    else await onChanged();
    setNotice(result.warnings?.join(' ') ?? '');
  });
  const change = (action: string, fields = {}) => void apply(() => executeInstallerAction({ action, componentId: receipt.id, ...fields }));
  const planRemoval = () => void apply(async () => {
    const plan = await postInstaller('plan', { action: 'uninstall', componentId: receipt.id });
    return { approval: { ...plan, dataPaths: plan.dataPaths ?? [] } };
  });
  return <article className="tool-card service-preview-card" aria-label={receipt.name} {...workspaceDrag(attachment)}>
    <header><span className="row-icon"><Server size={18} aria-hidden="true" /></span><h2>{receipt.name}</h2><span className={`status ${failed ? 'conflict' : running ? 'enabled' : 'available'}`}><span className="status-dot" />{failed ? 'Failed' : running ? 'Running' : info.state === 'inactive' ? 'Stopped' : info.state === 'unknown' ? 'Unknown' : info.state}</span></header>
    {info.port !== undefined && <p className="service-port">TCP {info.port}{info.listening !== undefined && (info.listening ? ' · listening' : ' · not listening')}</p>}
    {adopted ? <p className="section-meta">Existing user unit</p> : <pre className="service-command"><code>{[cli?.name ?? 'Unavailable', ...(receipt.recipe.args ?? [])].join(' ')}</code></pre>}
    {adopted ? <p className="section-meta">Login behavior is managed outside DotCode.</p> : !info.error && <div className="service-login"><span>Start at login</span><button type="button" role="switch" aria-label={`Start ${receipt.name} at login`} aria-checked={Boolean(info.autostart)} disabled={blocked || !enabled} className="enable-switch" onClick={() => change('autostart', { autostart: !info.autostart })}><span className="switch-track"><span /></span></button></div>}
    <details className="workspace-disclosure"><summary>Configuration</summary>
      <dl className="workspace-facts">
        {info.port === undefined && <><dt>Monitored port</dt><dd>None</dd></>}
        {receipt.recipe.modelPath && <><dt>Model</dt><dd title={receipt.recipe.modelPath}>{receipt.recipe.modelPath.split('/').at(-1)}</dd></>}
      </dl>
      {info.secretFile && <p className="break-all text-xs">Secrets file: <code>{info.secretFile}</code></p>}
      {adopted ? <p>Configuration stays in <code>{receipt.activations.unit.path}</code>.</p> : info.error ? <p className="section-meta">DotCode could not verify the unit or its login configuration.</p> : <button type="button" role="switch" aria-label={`Enable ${receipt.name}`} aria-checked={enabled} disabled={blocked} className="button" onClick={() => change(enabled ? 'disable' : 'enable')}>Unit: {enabled ? 'On' : 'Off'}</button>}
    </details>
    {Boolean(info.missingKeys?.length) && <p role="status" className="text-xs">Fill in before starting: <code>{info.missingKeys?.join(', ')}</code></p>}
    {info.error && <p role="alert" className="library-error">{info.management === 'conflict' ? 'Configuration conflict: ' : 'Management unavailable: '}{info.error}</p>}
    {(actionError || info.secretError) && <p role="alert" className="library-error">{actionError || info.secretError}</p>}
    {notice && <p role="status" className="text-xs">{notice}</p>}
    {info.repair === '9router-non-tty' && <p role="status" className="library-error">DotCode configured 9router without <code>--tray</code>. 9router 0.6.5 exits in this configuration when systemd starts it without a terminal.</p>}
    {confirmUnregister && <section className="update-approval" aria-label={`Stop tracking ${receipt.name}`}>
      <p>Forget this service in DotCode. Its process, unit, login autostart, CLI and data will stay unchanged.</p>
      <div className="row-actions"><button type="button" className="button" disabled={working || !canUnregister} onClick={() => change('unregister-service')}>Confirm</button>
        <button type="button" className="button" disabled={working} onClick={() => setConfirmUnregister(false)}>Cancel</button></div>
    </section>}
    {approval && <UninstallApproval plan={approval} disabled={working} onCancel={() => setApproval(undefined)} onApprove={paths => void apply(() => postInstaller('execute', { planId: approval.id, approvedRemovals: paths }))} />}
    <footer><AttachReference item={attachment} onAttach={onAttach} /><div className="row-actions">
      {canUnregister ? <button type="button" className="text-button" disabled={locked} onClick={() => setConfirmUnregister(true)}>{adopted ? 'Unregister' : 'Stop tracking'}</button>
        : <button type="button" className="icon-button" aria-label={`Remove ${receipt.name}`} title="Remove service" disabled={blocked} onClick={planRemoval}><Trash2 size={15} aria-hidden="true" /></button>}
      <button className="button" aria-label={`Logs for ${receipt.name}`} onClick={() => { dialog.current?.showModal(); void loadLogs(); }}><Terminal size={14} aria-hidden="true" />Logs</button>
      <button type="button" aria-label={`${running ? 'Stop' : 'Start'} ${receipt.name}`} disabled={blocked || !enabled || info.state === 'deactivating' || !running && Boolean(info.secretError || info.missingKeys?.length)} className={`button${running ? '' : ' primary'}`} onClick={() => change(running ? 'stop' : 'start')}>{running ? 'Stop' : 'Start'}</button>
    </div></footer>
    <WorkspaceDialog wide title={`Logs · ${receipt.name}`} dialogRef={dialog} onClose={() => { logRequest.current?.abort(); setLog({}); }}>
      <div className="workspace-form">
        <div className="service-log-toolbar"><p>Newest first</p><button type="button" className="button" disabled={log.loading} onClick={() => void loadLogs()}><RefreshCw size={14} aria-hidden="true" />Refresh</button></div>
        {log.text ? <pre className="service-journal" tabIndex={0} aria-label="Journal output">{log.text}</pre>
          : log.text === '' && <p role="status">No journal entries for this service.</p>}
        {log.loading && <p role="status">Loading logs…</p>}
        {log.error && <p role="alert">{log.error}</p>}
        {log.next && <footer><button type="button" className="button" disabled={log.loading} onClick={() => void loadLogs(log.next)}>Load older</button></footer>}
      </div>
    </WorkspaceDialog>
  </article>;
}

export type Model = { path: string; name: string; size: number; quant: string | null; mmproj: { path: string; name: string; size: number } | null; mmprojConflict?: boolean };

const modelAttachment = (path: string, name: string): WorkspaceAttachment => ({ kind: 'model', id: path, label: name });
export function modelRuntimeConfig(args: string[] = []) {
  const setting = (flags: string[]) => {
    let value: string | undefined;
    for (const [index, arg] of args.entries()) {
      const [flag, inline] = arg.split('=', 2);
      if (flags.includes(flag)) value = inline ?? args[index + 1];
    }
    return value;
  };
  const context = setting(['-c', '--ctx-size']);
  const offload = setting(['-ngl', '--gpu-layers', '--n-gpu-layers']);
  return {
    context: context && /^\d{1,9}$/.test(context) ? (+context > 0 ? `${Number(context).toLocaleString()} tokens` : 'From model') : 'Runtime default',
    offload: offload && /^(?:auto|all|-1|\d{1,9})$/.test(offload) ? (offload === '-1' ? 'All layers' : /^\d/.test(offload) ? `${Number(offload)} layers` : offload === 'all' ? 'All layers' : 'Auto') : 'Runtime default',
  };
}

const formatModelSize = (bytes: number) => {
  const power = Math.min(4, Math.max(0, bytes > 0 ? Math.floor(Math.log2(bytes) / 10) : 0));
  return `${(bytes / 1024 ** power).toLocaleString(undefined, { maximumFractionDigits: 2 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][power]}`;
};
export function ModelList({ models, services, locked, onAction, onAttach, onTry }: { models: Model[]; services: ServiceReceipt[]; locked: boolean; onAction: (body: Record<string, unknown>) => void; onAttach?: Attach; onTry?: (name: string, quant: string | null) => void }) {
  const largest = models.reduce((max, model) => Math.max(max, model.size), 1);
  return models.length ? <ul aria-label="Models">{models.map(model => {
    const attached = services.filter(service => service.recipe.modelPath === model.path);
    const reference = modelAttachment(model.path, model.name);
    return <li key={model.path} {...workspaceDrag(reference)}><HardDrive size={16} aria-hidden="true" /><div>
      <h3>{model.name}</h3><p>{model.quant && <><code>{model.quant}</code> · </>}GGUF{model.mmproj && ` · mmproj: ${model.mmproj.name} (${formatModelSize(model.mmproj.size)})`}</p>
      <div className="model-storage" tabIndex={0} aria-label={`${model.name}: ${model.size.toLocaleString()} bytes, relative to the largest GGUF file`}>
        <meter aria-hidden="true" min={0} max={largest} value={model.size} /><span>{formatModelSize(model.size)}</span><span className="storage-tooltip" aria-hidden="true">{model.size.toLocaleString()} bytes</span>
      </div>
      {(onAttach || onTry) && <div className="row-actions">{onAttach && <AttachReference item={reference} onAttach={onAttach} />}{onTry && <button type="button" className="text-button" onClick={() => onTry(model.name, model.quant)}>Try model</button>}</div>}
      <details className="workspace-disclosure"><summary>Manage file</summary><p><code>{model.path}</code></p>
        {attached.length > 0 && <p>Attached to {attached.map(service => service.name).join(', ')}. Replace the Model or remove the service before deleting.</p>}
        {model.mmprojConflict && <p>Multiple mmproj files match. Keep one match or use an exact filename match before attaching.</p>}
        <div className="row-actions">
          {services.filter(service => service.recipe.backend === 'systemd' && !attached.includes(service) && !service.service.error).map(service => <button key={service.id} type="button" className="button" disabled={locked || model.mmprojConflict} onClick={() => onAction({ action: 'attach-model', componentId: service.id, modelPath: model.path })}>{service.recipe.modelPath ? 'Replace Model for' : 'Attach to'} {service.name}</button>)}
          <button type="button" className="button" disabled={locked || attached.length > 0} onClick={() => onAction({ action: 'delete-model', modelPath: model.path })}>Delete {model.name}</button>
        </div>
      </details>
    </div></li>;
  })}</ul> : <p>No models found.</p>;
}

export function Models({ receipts, onChanged, onAttach }: { receipts: Receipt[]; onChanged: () => Promise<void>; onAttach: Attach }) {
  const [models, setModels] = useState<Model[]>();
  const { working, error, setError, run } = useInstallerRequest();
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
  const { services, error: serviceError } = useServiceStates(receipts);
  const active = services.filter(service => service.recipe.modelPath && serviceRunning(service.service.state));
  const diskBytes = models?.reduce((sum, model) => sum + model.size, 0);
  const action = (body: Record<string, unknown>) => run(async () => {
    const result = await executeInstallerAction(body);
    if (result.approval && (result.approval.action === 'attach-model' || result.approval.action === 'delete-model')) setApproval(result.approval);
  });
  const approve = () => approval && run(async () => {
    await postInstaller('execute', { planId: approval.id });
    setApproval(undefined);
    setRefresh(value => value + 1);
    await onChanged();
  });
  return <ModelWorkspace onAttach={onAttach} local={{
    runningCount: active.length,
    fileCount: models?.length,
    refresh: <button type="button" className="button" disabled={working || Boolean(approval)} onClick={() => setRefresh(value => value + 1)}>Refresh Models</button>,
    disk: openTrial => <>
    {(error || serviceError) && <p role="alert" className="library-error">{error || serviceError}</p>}
    {approval && <section className="update-approval" aria-label="Review model action">
      <strong>{approval.action === 'delete-model' ? 'Delete model' : 'Attach model'}</strong>
      {approval.description && <p>{approval.description}</p>}<p><code className="break-all">{approval.modelPath}</code></p>
      {approval.componentId && <p>Service: {services.find(service => service.id === approval.componentId)?.name ?? approval.componentId}</p>}
      <div className="flex flex-wrap gap-2"><button type="button" className="rt-button rt-primary" disabled={working} onClick={() => void approve()}>Approve {approval.action === 'delete-model' ? 'deletion' : 'attachment'}</button>
      <button type="button" className="rt-button" disabled={working} onClick={() => setApproval(undefined)}>Cancel</button></div>
    </section>}
    <div className="model-overview" aria-label="Model overview"><ModelMetrics values={[
      { label: 'Running services', value: active.length, note: 'With a model attached' },
      { label: 'GGUF files', value: models?.length ?? '—', note: 'Detected on this machine' },
      { label: 'Model weights', value: diskBytes === undefined ? '—' : formatModelSize(diskBytes), note: 'On disk · excludes companions' },
    ]} /></div>
    <div className="model-workspace live-models">
      <section className="running-models" aria-labelledby="running-models"><h2 id="running-models">Running models</h2>{active.length ? active.map(service => {
        const path = service.recipe.modelPath!;
        const model = models?.find(entry => entry.path === path);
        const reference = modelAttachment(path, model?.name ?? path.split('/').at(-1)!);
        const { context, offload } = modelRuntimeConfig(service.recipe.args ?? []);
        return <article className="running-model" key={service.id} {...workspaceDrag(reference)}>
          <header><span className="row-icon"><Cpu size={20} aria-hidden="true" /></span><div><h3>{reference.label}</h3><p>{service.name}{model?.quant && ` · ${model.quant}`}{service.service.port && ` · TCP ${service.service.port}`}</p></div><span className={`status ${service.service.state === 'active' ? 'enabled' : 'available'}`}><span className="status-dot" />{service.service.state === 'active' ? 'Running' : service.service.state}</span></header>
          <dl className="workspace-facts"><dt>Context configured</dt><dd>{context}</dd><dt>GPU offload configured</dt><dd>{offload}</dd></dl>
          <ModelMetrics values={[
            { label: 'Generation speed', value: '—', note: 'tok/s · Not measured' },
            { label: 'Time to first token', value: '—', note: 'ms · Not measured' },
            { label: 'Peak RAM / VRAM', value: '—', note: 'GiB · Not measured' },
          ]} />
          <footer><AttachReference item={reference} onAttach={onAttach} /><button type="button" className="button primary" onClick={() => openTrial(reference.label, model?.quant)}><Play size={14} />Try model</button></footer>
        </article>;
      }) : <div className="model-idle"><Cpu size={20} aria-hidden="true" /><h3>No models running</h3><p>Attach a GGUF file to a compatible service, then start it.</p><a className="button" href="#services">Open Services</a></div>}</section>
      <section className="model-files" aria-labelledby="model-files"><h2 id="model-files">Files on disk</h2>
        {Boolean(models?.length) && <p className="section-meta">Weight file sizes · compared with the largest file</p>}
        {models ? <ModelList models={models} services={services} locked={working || Boolean(approval)} onAction={body => void action(body)} onAttach={onAttach} onTry={openTrial} /> : !error && <p role="status">Loading models…</p>}
      </section>
    </div>
    </>,
  }} />;
}

export function InstallerControls({ item, onChanged, onInstall, installDisabled }: { item: ManageableItem; onChanged: () => Promise<void>; onInstall?: (kind?: InstallKind) => void; installDisabled?: boolean }) {
  const { working, error, run } = useInstallerRequest();
  const [notice, setNotice] = useState('');
  const [approval, setApproval] = useState<UpdatePlan | UninstallPlan>();
  const [progress, setProgress] = useState<UpdateProgress>();
  const [updatePlanId, setUpdatePlanId] = useState<string>();
  useEffect(() => {
    if (!updatePlanId) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const response = await fetch(`/api/installer/plans/${encodeURIComponent(updatePlanId)}`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        });
        if (response.ok) {
          const { status, progress: next } = await response.json();
          if (status !== 'pending' && status !== 'running') return;
          if (!controller.signal.aborted && next && Object.hasOwn(updateStages, next.stage)) {
            setProgress(current => current && current.stage !== 'refreshing' ? next : current);
          }
        }
      } catch { /* Execution returns the definitive result; polling can recover on the next tick. */ }
      if (!controller.signal.aborted) timer = setTimeout(poll, 500);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [updatePlanId]);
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
  const installButton = (label: string, kind?: InstallKind) => {
    const Icon = kind && { cli: Terminal, 'desktop-app': Monitor, mcp: Plug, subagent: UserRound, plugin: Box, skill: BookOpen }[kind];
    return <button key={kind} type="button" disabled={working || Boolean(approval) || installDisabled} className={`rt-button${kind ? ' component-install' : ' rt-primary'}`}
      aria-label={kind ? `Install ${label}` : undefined} onClick={() => onInstall?.(kind)}>{Icon && <Icon size={15} aria-hidden="true" />}{label}</button>;
  };
  const apply = (operation: () => Promise<InstallerResult>, update?: UpdatePlan | 'check') => {
    if (working) return;
    return run(async () => {
      setNotice('');
      setApproval(undefined);
      if (update) setProgress({ stage: update === 'check' ? 'checking' : 'preparing' });
      try {
        if (update && update !== 'check') setUpdatePlanId(update.id);
        const result = await operation();
        setUpdatePlanId(undefined);
        if (result.approval && ('componentName' in result.approval || 'dataPaths' in result.approval)) setApproval(result.approval);
        else if (!result.message) {
          if (update) setProgress({ stage: 'refreshing' });
          await onChanged();
        }
        const message = result.message ?? (update && update !== 'check' ? `Updated ${update.componentName} to ${displayVersion(update.version)}.` : '');
        setNotice([message, ...result.warnings ?? []].filter(Boolean).join(' '));
      } finally {
        setUpdatePlanId(undefined);
        setProgress(undefined);
      }
    });
  };
  const act = (body: Record<string, unknown>) => apply(() => executeInstallerAction(body), body.action === 'update' ? 'check' : undefined);
  const locked = working || Boolean(approval);
  const receiptActions = (receipt: Exclude<Receipt, ServiceReceipt>, uninstallDisabled: boolean) => {
    const disabled = locked || receipt.status === 'conflict';
    const pinned = Boolean(receipt.pinnedVersion);
    const versioned = receipt.kind !== 'subagent' && receipt.kind !== 'mcp';
    const change = (action: string) => act({ action, componentId: receipt.id });
    return <div className="receipt-actions">
      {versioned && <>
        <button type="button" className="rt-button" disabled={disabled || pinned} title="Check for updates"
          aria-label={`Check for updates for ${receipt.name}`} onClick={() => change('update')}><RefreshCw size={14} aria-hidden="true" />Check updates</button>
        {receipt.previous && <button type="button" className="rt-button receipt-quiet" disabled={disabled}
          aria-label={`Roll back ${receipt.name} to ${displayVersion(receipt.previous.version)}`} onClick={() => change('rollback')}><RotateCcw size={14} aria-hidden="true" />Rollback</button>}
        <button type="button" className="rt-button receipt-quiet" disabled={disabled}
          aria-label={`${pinned ? 'Unpin' : 'Pin'} ${receipt.name}`} title={pinned ? 'Version pinned' : undefined} onClick={() => change(pinned ? 'unpin' : 'pin')}>
          {pinned ? <PinOff size={14} aria-hidden="true" /> : <Pin size={14} aria-hidden="true" />}{pinned ? 'Unpin' : 'Pin'}
        </button>
      </>}
      {receipt.kind === 'desktop-app' && <button type="button" className="rt-button receipt-quiet" disabled={disabled}
        aria-label={`Repair integration for ${receipt.name}`} onClick={() => change('repair')}>Repair</button>}
      <button type="button" className="rt-button receipt-quiet receipt-remove" disabled={uninstallDisabled}
        aria-label={`Uninstall ${receipt.name}`} onClick={() => change('uninstall')}><Trash2 size={14} aria-hidden="true" />Uninstall</button>
    </div>;
  };
  const activationSwitch = (label: string, accessibleLabel: string, activation: Activation, disabled: boolean, change: () => void) =>
    <button type="button" className="enable-switch receipt-switch" role="switch" aria-label={accessibleLabel} aria-checked={activation.enabled} disabled={disabled} onClick={change}>
      {label}<span className="switch-track" aria-hidden="true"><span /></span>
    </button>;
  const additionalInstalls = [
    !hasCli && mayHaveCli && installButton('CLI', 'cli'),
    !hasDesktopApp && mayHaveDesktopApp && installButton('desktop app', 'desktop-app'),
    mayHaveMcp && installButton('MCP server', 'mcp'),
    hasRemainingSubagent && installButton('subagent', 'subagent'),
    hasRemainingPlugin && installButton('plugin', 'plugin'),
    hasRemainingSkill && installButton('skill', 'skill'),
  ].filter(Boolean);
  return <div className="skill-controls" onClick={event => event.stopPropagation()} aria-busy={working && !progress}>
    <div className="receipt-update-status" role="status">
      {progress ? <><p>{updateStages[progress.stage]}</p><progress aria-label={updateStages[progress.stage]}
        value={progress.bytes} max={progress.total} />{progress.total && progress.bytes !== undefined && <small aria-hidden="true">{Math.floor(progress.bytes / progress.total * 100)}%</small>}</> : notice}
    </div>
    {error && <p role="alert" className="text-xs text-(--ctp-red)">{error}</p>}
    {receipts.map(receipt => {
      if (receipt.kind === 'service') return receipt.recipe.backend === 'systemd-existing' ? <p key={receipt.id} className="receipt-controls"><code>{receipt.name}</code> <a className="workspace-link" href="#services">Manage in Services</a></p> : null;
      const hasService = receipt.kind === 'cli' && receipts.some(item => item.kind === 'service' && item.recipe.cliId === receipt.id);
      const variantText = 'variant' in receipt.recipe && receipt.recipe.variant
        ? ` · ${variantLabels[receipt.recipe.variant]} (${receipt.recipe.source.asset})` : '';
      return receipt.kind === 'cli' ? <div key={receipt.id} className="receipt-controls">
      <span>CLI {receipt.name} · {receipt.recipe.backend === 'mise' ? `mise (${receipt.recipe.source.type}:${receipt.recipe.source.package})` : receipt.recipe.source.type === 'flake' ? 'repository flake' : `nixpkgs#${receipt.recipe.source.attribute}`} · {displayVersion(receipt.version)}{variantText} · {receipt.status}</span>
      <code className="receipt-path">{receipt.activations.cli.path}</code>
      {/* The switch changes DotCode's wrapper, not the Store version. */}
      {activationSwitch(receipt.sideBySide ? 'DotCode launcher' : 'Add to PATH', `Enable ${receipt.name}${receipt.sideBySide ? ' launcher' : ' on PATH'}`, receipt.activations.cli,
        locked || receipt.status === 'conflict' || (hasService && receipt.activations.cli.enabled),
        () => act({ action: receipt.activations.cli.enabled ? 'disable' : 'enable', componentId: receipt.id }))}
      {receiptActions(receipt, locked || hasService)}
      {hasService ? <p className="w-full text-xs">Manage the service in <a className="workspace-link" href="#services">Services</a>. Remove it before disabling or uninstalling this CLI.</p>
        : receipt.status === 'enabled' && <a className="workspace-link" href="#services">Run as a service</a>}
      {receipt.sideBySide ? <p className="text-xs">Run the managed CLI using the launcher above. Your existing PATH and services are unchanged.</p>
        : receipt.needsPath && <p className="text-xs">Add {receipt.activations.cli.path.slice(0, receipt.activations.cli.path.lastIndexOf('/'))} to PATH to run {receipt.name}.</p>}
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div> : receipt.kind !== 'skill' ? (() => {
      const activation = receipt.kind === 'desktop-app' ? receipt.activations.launcher
        : receipt.kind === 'subagent' ? receipt.activations.subagent : receipt.kind === 'plugin' ? receipt.activations.plugin : receipt.activations.mcp;
      const kindLabel = { 'desktop-app': 'AppImage', subagent: 'Subagent', plugin: 'Plugin', mcp: 'MCP' }[receipt.kind];
      const label = receipt.kind === 'desktop-app' ? 'Launcher' : receipt.agent === 'codex' ? 'Codex' : 'Claude Code';
      const context = receipt.kind === 'desktop-app' ? 'in the application menu' : `for ${label}`;
      const companion = receipt.kind === 'desktop-app' ? receipt.activations.companion : undefined;
      const binDir = companion?.path.slice(0, companion.path.lastIndexOf('/'));
      const commandName = companion?.path.split('/').at(-1);
      return <div key={receipt.id} className="receipt-controls">
        <span>{kindLabel} {receipt.name} · {displayVersion(receipt.version)}{variantText} · {receipt.status}</span>
        {receipt.kind === 'desktop-app' && receipt.unverified && <span title="The release did not provide a digest">Unverified</span>}
        <code className="receipt-path">{activation.path}</code>
        {activationSwitch(label, `Enable ${receipt.name} ${context}`, activation, locked || receipt.status === 'conflict',
          () => act({ action: activation.enabled ? 'disable' : 'enable', componentId: receipt.id }))}
        {companion && <>
          <code className="receipt-path">{companion.path}</code>
          {activationSwitch('Companion CLI', `Enable ${commandName} on PATH`, companion, locked || receipt.status === 'conflict',
            () => act({ action: companion.enabled ? 'disable' : 'enable', componentId: receipt.id, agent: 'companion' }))}
          {receipt.kind === 'desktop-app' && companion.enabled && receipt.needsPath && <p className="text-xs">Add {binDir} to PATH to run {commandName}.</p>}
        </>}
        {receiptActions(receipt, locked || receipt.status === 'conflict')}
        {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
      </div>;
    })() : <div key={receipt.id} className="receipt-controls">
      <span>{receipt.name} · {displayVersion(receipt.version)}</span>
      {(['codex', 'claude'] as const).map(agent => {
        const activation = receipt.activations[agent];
        const label = agent === 'codex' ? 'Codex' : 'Claude';
        return <div key={agent}>{activationSwitch(label, `Enable ${receipt.name} for ${label}`, activation, locked || receipt.status === 'conflict',
          () => act({ action: activation.enabled ? 'disable' : 'enable', componentId: receipt.id, agent }))}</div>;
      })}
      {receiptActions(receipt, locked || receipt.status === 'conflict')}
      {receipt.error && <p role="alert" className="text-xs text-(--ctp-red)">{receipt.error}</p>}
    </div>;
    })}
    {/* Without a Receipt, an existing installation remains display-only. */}
    {item.installed && !receipts.length
      ? <span className="text-xs" title="Installed without DotCode. Manage it with the tool that installed it.">Unmanaged · display only</span>
      : !receipts.length ? installButton('Install') : null}
    {approval && (approval.action === 'uninstall'
      ? <UninstallApproval plan={approval} disabled={working} onCancel={() => setApproval(undefined)}
          onApprove={paths => void apply(() => postInstaller('execute', { planId: approval.id, approvedRemovals: paths }))} />
      : <UpdateApproval plan={approval} disabled={working} onCancel={() => setApproval(undefined)}
          onApprove={() => void apply(() => postInstaller('execute', { planId: approval.id, approvedRemovals: approval.removedFiles }), approval.action !== 'rollback' ? approval : undefined)} />)}
    {receipts.length > 0 && additionalInstalls.length > 0 && <div className="component-installs">
      <p>Add components</p>
      <div className="component-install-grid" role="group" aria-label="Add components">{additionalInstalls}</div>
    </div>}
  </div>;
}
