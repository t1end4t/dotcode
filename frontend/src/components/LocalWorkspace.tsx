import React, { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { GitHubSearch, type RepositoryPicker } from './GitHubSearch';
import { ArrowDownToLine, ArrowRight, Box, Check, ChevronDown, Cpu, FileCode2, HardDrive, Monitor, Paperclip, Play, Plus, RefreshCw, Search, Server, Square, Terminal, TriangleAlert, X } from 'lucide-react';
import { workspaceDrag, type WorkspaceAttachment } from '../workspaceAttachment';

type Attach = (item: WorkspaceAttachment) => void;
export function AttachReference({ item, onAttach, iconOnly = false }: { item: WorkspaceAttachment; onAttach: Attach; iconOnly?: boolean }) {
  return <button type="button" className={iconOnly ? 'icon-button' : 'text-button reference-attach'} aria-label={`Attach ${item.label} to chat`} title={iconOnly ? 'Attach to chat' : undefined} onClick={() => onAttach(item)}><Paperclip size={14} aria-hidden="true" />{!iconOnly && 'Attach to chat'}</button>;
}

export function WorkspaceDialog({ title, children, dialogRef, onClose, wide }: { title: string; children: ReactNode; dialogRef: React.RefObject<HTMLDialogElement | null>; onClose?: () => void; wide?: boolean }) {
  // Portal out of draggable cards so text inside stays selectable.
  const node = <dialog ref={dialogRef} className={`dialog workspace-dialog${wide ? ' wide' : ''}`} aria-label={title} onClose={onClose}>
    <header><h2>{title}</h2><button type="button" className="icon-button" aria-label={`Close ${title}`} onClick={() => dialogRef.current?.close()}><X size={18} /></button></header>
    {children}
  </dialog>;
  return typeof document === 'undefined' ? node : createPortal(node, document.body);
}

function SearchField({ label, query, setQuery }: { label: string; query: string; setQuery: (value: string) => void }) {
  return <label className="search workspace-search"><Search size={16} /><span className="sr-only">{label}</span><input type="search" placeholder={`${label}…`} value={query} onChange={event => setQuery(event.target.value)} /></label>;
}

const matches = (query: string, ...fields: string[]) => fields.join(' ').toLowerCase().includes(query.trim().toLowerCase());
type LogLine = { level: 'Info' | 'Error'; text: string };
export type PreviewService = { cli: string; running: boolean; autostart: boolean; port?: number; model?: PreviewModel; context?: string; args?: string[]; secretKeys?: string[]; logs: LogLine[]; failed?: boolean };
const qwenRepo = 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF';
export const sampleServices: PreviewService[] = [
  { cli: 'llama-server', running: true, autostart: true, port: 8080, model: { repo: qwenRepo, quant: 'Q4_K_M' }, context: '8K tokens', logs: [{ level: 'Info', text: 'Loaded Qwen2.5 Coder 7B · Q4_K_M.' }, { level: 'Info', text: 'Listening on TCP 8080.' }] },
  { cli: 'caddy', running: false, autostart: false, port: 20128, failed: true, logs: [{ level: 'Info', text: 'Starting caddy.' }, { level: 'Error', text: 'Could not listen on TCP 20128: address already in use.' }, { level: 'Info', text: 'Process exited.' }] },
];
export function PreviewServices({ clis, services, setServices, onAttach }: { clis: string[]; services: PreviewService[]; setServices: React.Dispatch<React.SetStateAction<PreviewService[]>>; onAttach: Attach }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const removalDialog = useRef<HTMLDialogElement>(null);
  const latestError = useRef<HTMLLIElement>(null);
  const [configuring, setConfiguring] = useState(false);
  const [logService, setLogService] = useState<PreviewService>();
  const [removeService, setRemoveService] = useState<string>();
  const [error, setError] = useState('');
  const available = clis.filter(cli => !services.some(service => service.cli === cli));
  useLayoutEffect(() => { if (logService?.failed) latestError.current?.scrollIntoView({ block: 'nearest' }); }, [logService]);
  const update = (cli: string, change: (service: PreviewService) => PreviewService) => setServices(previous => previous.map(service => service.cli === cli ? change(service) : service));
  return <>
    <div className="library-heading"><div><h1>Services</h1><p>{services.filter(service => service.running).length} running · {services.length} configured</p></div><button className="button primary" onClick={() => { setConfiguring(true); dialog.current?.showModal(); }}><Plus size={16} />Create service</button></div>
    {services.length ? <section className="card-grid service-grid" aria-label="Managed services">{services.map(service => {
      const unit = `${service.cli}.service`;
      const attachment: WorkspaceAttachment = { kind: 'service', id: unit, label: unit };
      const RunningIcon = service.running ? Square : Play;
      return <article className="tool-card service-preview-card" key={service.cli} aria-label={unit} {...workspaceDrag(attachment)}>
        <header><span className="row-icon"><Server size={18} aria-hidden="true" /></span><h2>{unit}</h2><span className={`status ${service.failed ? 'conflict' : service.running ? 'enabled' : 'available'}`}><span className="status-dot" />{service.failed ? 'Failed' : service.running ? 'Running' : 'Stopped'}</span></header>
        <dl className="workspace-facts"><dt>CLI</dt><dd><code>{service.cli}</code></dd><dt>Monitored port</dt><dd>{service.port ? <code>TCP {service.port}</code> : 'None'}</dd>{service.model && <><dt>Model</dt><dd>{modelCatalog.find(model => model.repo === service.model?.repo)?.name} <code>{service.model.quant}</code></dd></>}</dl>
        {service.failed && <p className="service-failure">{[...service.logs].reverse().find(line => line.level === 'Error')?.text}</p>}
        {(!!service.args?.length || !!service.secretKeys?.length) && <details className="workspace-disclosure"><summary>Configuration</summary>{service.args?.length ? <p><code>{service.args.join(' · ')}</code></p> : null}{service.secretKeys?.length ? <p>Required secrets: {service.secretKeys.join(', ')}</p> : null}</details>}
        <div className="service-login"><span>Start at login</span><button type="button" className="enable-switch" role="switch" aria-label={`Start ${service.cli} at login`} aria-checked={service.autostart} onClick={() => update(service.cli, entry => ({ ...entry, autostart: !entry.autostart }))}><span className="switch-track"><span /></span></button></div>
        <footer><AttachReference item={attachment} onAttach={onAttach} /><div className="row-actions"><button type="button" className="text-button" aria-label={`Remove ${unit}`} onClick={() => { setRemoveService(service.cli); removalDialog.current?.showModal(); }}>Remove</button><button className="button" aria-label={`Logs for ${service.cli}`} onClick={() => { setLogService(service); dialog.current?.showModal(); }}><Terminal size={14} />Logs</button>
          <button className={`button${service.running ? '' : ' primary'}`} aria-label={`${service.running ? 'Stop' : 'Start'} ${service.cli}`} onClick={() => update(service.cli, entry => {
            const running = !entry.running && !entry.failed;
            const log: LogLine = entry.failed ? { level: 'Error', text: `Could not listen on TCP ${entry.port}: address already in use.` } : { level: 'Info', text: running ? 'Service started.' : 'Service stopped.' };
            return { ...entry, running, logs: [...entry.logs.slice(-49), log] };
          })}><RunningIcon size={14} />{service.running ? 'Stop' : 'Start'}</button></div></footer>
      </article>;
    })}</section> : <div className="empty workspace-empty"><Server size={22} /><h2>No services configured</h2><p>Create a service from an enabled CLI.</p></div>}
    <WorkspaceDialog title={`Remove ${removeService ?? ''}.service?`} dialogRef={removalDialog}>
      <div className="workspace-form"><p>This removes the sample service only. The CLI stays installed.</p><footer><button type="button" className="button" onClick={() => removalDialog.current?.close()}>Cancel</button><button type="button" className="button danger" onClick={() => { setServices(previous => previous.filter(service => service.cli !== removeService)); removalDialog.current?.close(); }}>Remove service</button></footer></div>
    </WorkspaceDialog>
    <WorkspaceDialog title={configuring ? 'Create service' : `Logs${logService ? ` · ${logService.cli}` : ''}`} dialogRef={dialog} onClose={() => { setConfiguring(false); setLogService(undefined); setError(''); }}>
      {configuring ? available.length ? <form className="workspace-form" onSubmit={event => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const cli = String(fields.get('cli'));
        const port = Number(fields.get('port')) || undefined;
        const args = String(fields.get('args')).split(/\r?\n/).filter(Boolean);
        const secretKeys = String(fields.get('keys')).trim().split(/\s+/).filter(Boolean);
        if (!available.includes(cli)) return;
        if (new Set(secretKeys).size !== secretKeys.length || secretKeys.some(key => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) { setError('Use distinct environment variable names, without values.'); return; }
        if (port && services.some(service => service.port === port)) { setError(`TCP ${port} is already configured for another service.`); return; }
        setServices(previous => [...previous, { cli, port, args, secretKeys, running: false, autostart: true, logs: [] }]);
        dialog.current?.close();
      }} onChange={() => setError('')}>
        <label>Enabled CLI<select name="cli" required defaultValue=""><option value="" disabled>Choose a CLI</option>{available.map(cli => <option key={cli}>{cli}</option>)}</select></label>
        <label>TCP port to monitor <span>(optional)</span><input type="number" name="port" min={1} max={65535} placeholder="8080" /></label>
        <details className="workspace-disclosure"><summary>Arguments and secret names</summary><label>Arguments <span>(one per line)</span><textarea name="args" rows={3} maxLength={4096} placeholder="No shell commands or secrets" /></label><label>Required environment variable names <span>(no values)</span><textarea name="keys" rows={2} maxLength={512} aria-invalid={error.startsWith('Use distinct') || undefined} placeholder="API_KEY" /></label></details>
        {error && <p role="alert" className="library-error">{error}</p>}
        <footer><button type="button" className="button" onClick={() => dialog.current?.close()}>Cancel</button><button className="button primary">Create service</button></footer>
      </form> : <div className="workspace-form"><p>No enabled CLI is available. Enable a CLI in Library or choose one that does not already have a service.</p><footer><a className="button primary" href="#library" onClick={() => dialog.current?.close()}>Go to Library</a></footer></div> : logService && <div className="workspace-form"><p>Sample logs · {logService.cli}.service</p>{logService.logs.length ? <ol className="service-log" aria-label="Log entries" tabIndex={0}>{logService.logs.map((line, index) => <li key={index} className={line.level === 'Error' ? 'log-error' : undefined} ref={index === logService.logs.map(entry => entry.level).lastIndexOf('Error') ? latestError : undefined}><strong>{line.level}</strong><code>{line.text}</code></li>)}</ol> : <p>No log entries yet.</p>}</div>}
    </WorkspaceDialog>
  </>;
}

type SampleModel = { name: string; repo: string; purpose: string; context: string; variants: { quant: string; disk: string }[] };
const modelCatalog: SampleModel[] = [
  { name: 'Qwen2.5 Coder 7B', repo: qwenRepo, purpose: 'Code', context: '32K tokens', variants: [{ quant: 'Q4_K_M', disk: '4.7 GB' }, { quant: 'Q5_K_M', disk: '5.4 GB' }, { quant: 'Q8_0', disk: '8.1 GB' }] },
  { name: 'Llama 3.2 3B', repo: 'bartowski/Llama-3.2-3B-Instruct-GGUF', purpose: 'Chat', context: '128K tokens', variants: [{ quant: 'Q4_K_M', disk: '2.0 GB' }, { quant: 'Q8_0', disk: '3.4 GB' }] },
  { name: 'Gemma 3 4B', repo: 'lmstudio-community/gemma-3-4b-it-GGUF', purpose: 'Chat · Vision', context: '128K tokens', variants: [{ quant: 'Q4_K_M', disk: '2.5 GB' }, { quant: 'Q6_K', disk: '3.4 GB' }] },
];
export type PreviewModel = { repo: string; quant: string };
export const sampleModels: PreviewModel[] = [{ repo: modelCatalog[0].repo, quant: 'Q4_K_M' }];
const modelReference = (model: SampleModel, kind: 'model' | 'model-repo' | 'model-file', quant?: string): WorkspaceAttachment => ({
  kind, id: quant ? `${model.repo}/${quant}` : model.repo, label: quant ? `${model.name} · ${quant}` : model.repo,
});
const modelFacts = (model: SampleModel, quant: string) => ({ runtime: 'llama.cpp', disk: model.variants.find(variant => variant.quant === quant)?.disk });

export function ModelMetrics({ values }: { values: { label: string; value: ReactNode; note?: string }[] }) {
  return <dl className="model-metrics">{values.map(({ label, value, note }) => <div key={label}><dt>{label}</dt><dd>{value}</dd>{note && <dd className="metric-note">{note}</dd>}</div>)}</dl>;
}

function ModelTrial({ model, quant, context }: { model: { name: string }; quant: string; context?: string }) {
  const [prompt, setPrompt] = useState('');
  const [turns, setTurns] = useState<string[]>([]);
  const end = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [turns]);
  return <div className="model-trial workspace-form">
    <p><strong>{model.name}</strong> · <code>{quant}</code> · llama.cpp{context && ` · ${context} context`}</p>
    <div className="trial-transcript" role="log" aria-label="Model trial conversation" tabIndex={0}>
      {!turns.length && <p>Send a prompt to try the conversation. Responses and metrics below are simulated.</p>}
      {turns.map((turn, index) => <div key={index} className="trial-turn"><p><strong>You</strong><br />{turn}</p><p><strong>{model.name} · Sample response</strong><br />This is a sample reply for the selected file. No model was loaded and no prompt left this page.</p></div>)}<div ref={end} />
    </div>
    <form className="trial-composer" onSubmit={event => { event.preventDefault(); if (!prompt.trim()) return; setTurns(previous => [...previous, prompt.trim()]); setPrompt(''); }}>
      <label htmlFor="trial-prompt">Prompt<textarea autoFocus id="trial-prompt" rows={2} maxLength={4000} placeholder="Write a prompt…" value={prompt} onChange={event => setPrompt(event.target.value)} /></label>
      <button className="button primary" disabled={!prompt.trim()}><ArrowRight size={15} />Send prompt</button>
    </form>
    <section className="workspace-subsection" aria-label="Trial run metrics"><h3>{turns.length ? 'Latest run · Sample metrics' : 'Run metrics'}</h3><ModelMetrics values={[
      { label: 'Generation speed', value: turns.length ? '34 tok/s' : '—' },
      { label: 'Time to first token', value: turns.length ? '420 ms' : '—' },
      { label: 'Peak RAM / VRAM', value: turns.length ? '6.2 / 5.1 GiB' : '—' },
    ]} />{turns.length > 0 && <p>Illustrative hardware: 16 GiB RAM · 8 GiB GPU · {context ?? '4K tokens'} context.</p>}</section>
  </div>;
}

type OpenTrial = (name: string, quant?: string | null, context?: string) => void;
export function ModelWorkspace({ files = [], setFiles, services = [], onAttach, local }: {
  files?: PreviewModel[]; setFiles?: React.Dispatch<React.SetStateAction<PreviewModel[]>>; services?: PreviewService[]; onAttach: Attach;
  local?: { fileCount?: number; runningCount: number; disk: (openTrial: OpenTrial) => ReactNode; refresh: ReactNode };
}) {
  const [view, setView] = useState<'disk' | 'discover'>('disk');
  const [query, setQuery] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [selection, select] = useState<{ model: SampleModel; quant: string }>();
  const [trial, setTrial] = useState<{ name: string; quant?: string | null; context?: string }>();
  const [queued, queue] = useState<PreviewModel>();
  const [notice, setNotice] = useState('');
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLElement>(null);
  const remoteRepo = selection?.model.repo;
  useLayoutEffect(() => { if (remoteRepo) filePicker.current?.focus(); }, [remoteRepo]);
  useLayoutEffect(() => { if (view === 'discover') search.current?.focus(); }, [view]);
  const openTrial: OpenTrial = (name, quant, context) => { setTrial({ name, quant, context }); dialog.current?.showModal(); };
  const installed = (repo: string, quant: string) => files.some(file => file.repo === repo && file.quant === quant);
  const active = services.filter(service => service.running && service.model);
  const fileCount = local ? local.fileCount : files.length;
  const results = submitted ? modelCatalog.filter(model => matches(submitted, model.name, model.repo)) : [];
  const changeView = (value: 'disk' | 'discover') => { setView(value); select(undefined); if (value === 'discover') { setQuery(''); setSubmitted(''); } };
  return <>
    <div className="library-heading"><div><h1>Models</h1><p>{local?.runningCount ?? active.length} running{fileCount !== undefined && ` · ${fileCount} ${fileCount === 1 ? 'file' : 'files'} on disk`}</p></div>{view === 'disk' && local?.refresh}</div>
    <div className="status-tabs model-tabs" role="group" aria-label="Model view">{([['disk', 'On disk'], ['discover', 'Discover']] as const).map(([value, label]) => <button key={value} aria-pressed={view === value} className={view === value ? 'active' : ''} onClick={() => { if (value !== view) changeView(value); }}>{label}</button>)}</div>
    {queued && setFiles && <div className="workspace-banner" role="status"><ArrowDownToLine size={16} /><div><strong>{modelCatalog.find(model => model.repo === queued.repo)?.name} · {queued.quant}</strong><p>Download simulation</p></div><button className="button quiet" onClick={() => { queue(undefined); setNotice('Download canceled.'); }}>Cancel</button><button className="button primary" onClick={() => { setFiles(previous => [...previous, queued]); queue(undefined); changeView('disk'); setNotice('Sample file added to On disk.'); }}>Complete</button></div>}
    {notice && <p className="section-meta" role="status">{notice}</p>}
    {view === 'disk' ? (local ? local.disk(openTrial) : <div className="model-workspace">
      <section className="running-models" aria-labelledby="running-models"><h2 id="running-models">Running models</h2>{active.length ? active.map(service => {
        const file = service.model!;
        const model = modelCatalog.find(entry => entry.repo === file.repo);
        if (!model) return null;
        const attachment = modelReference(model, 'model', file.quant);
        return <article className="running-model" key={service.cli} aria-label={`${model.name} on ${service.cli}`} {...workspaceDrag(attachment)}>
          <header><span className="row-icon"><Cpu size={20} aria-hidden="true" /></span><div><h3>{model.name}</h3><p>{service.cli}.service · <code>{file.quant}</code></p></div><span className="status enabled"><span className="status-dot" />Running</span></header>
          <dl className="workspace-facts"><dt>Runtime</dt><dd>llama.cpp</dd><dt>Configured context</dt><dd>{service.context ?? 'Unknown'}</dd><dt>Generation speed</dt><dd>Not measured</dd><dt>Time to first token</dt><dd>Not measured</dd><dt>Peak RAM / VRAM</dt><dd>Not measured</dd></dl>
          <footer><AttachReference item={attachment} onAttach={onAttach} /><button className="button primary" onClick={() => openTrial(model.name, file.quant, service.context)}><Play size={14} />Try model</button></footer>
        </article>;
      }) : <p className="model-empty-note">No models running. Start a service with a Model attached, or try a file below.</p>}</section>
      <section className="model-files" aria-labelledby="model-files"><h2 id="model-files">Files on disk</h2>{files.length ? <ul>{files.map(file => {
        const model = modelCatalog.find(entry => entry.repo === file.repo);
        if (!model) return null;
        const attachment = modelReference(model, 'model', file.quant);
        return <li key={attachment.id} {...workspaceDrag(attachment)}><HardDrive size={16} aria-hidden="true" /><div><h3>{model.name}</h3><p><code>{file.quant}</code> · {modelFacts(model, file.quant).disk} · GGUF</p><div className="row-actions"><AttachReference item={attachment} onAttach={onAttach} /><button className="text-button" onClick={() => openTrial(model.name, file.quant, active.find(entry => entry.model?.repo === file.repo && entry.model.quant === file.quant)?.context)}>Try model</button></div></div></li>;
      })}</ul> : <p className="model-empty-note">No local files. Search for a GGUF file in Discover.</p>}</section>
    </div>) : <section className="model-discover" aria-label="Discover models">
      <form className="model-search" onSubmit={event => { event.preventDefault(); select(undefined); setSubmitted(query.trim().replace(/^https:\/\/huggingface\.co\//i, '').replace(/\/$/, '')); }}>
        <label htmlFor="model-query">Search Hugging Face</label><div><span className="search"><Search size={17} aria-hidden="true" /><input ref={search} id="model-query" type="search" maxLength={200} placeholder="Model name or owner/repository" value={query} onChange={event => setQuery(event.target.value)} /></span><button className="button primary" disabled={!query.trim()}>Search</button></div>
        <p>GGUF · Sample search, no network requests</p>
      </form>
      {submitted && <section className="model-results" aria-label="Model search results"><h2>{results.length ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : 'No matching models'} <span>for “{submitted}”</span></h2>{results.length ? <ul>{results.map(model => {
        const attachment = modelReference(model, 'model-repo');
        return <li key={model.repo} {...(!local && workspaceDrag(attachment))}><Box size={18} aria-hidden="true" /><div><h3>{model.name}</h3><p>{model.repo}</p><p>{model.purpose} · {model.context} max context · {model.variants.length} files</p></div><div className="row-actions">{!local && <AttachReference item={attachment} onAttach={onAttach} />}<button className="button" onClick={() => select({ model, quant: model.variants[0].quant })}>Choose file</button></div></li>;
      })}</ul> : <p>Try a model name such as Qwen, Llama or Gemma.</p>}</section>}
      {selection && <section className="model-file-picker workspace-form" ref={filePicker} tabIndex={-1} aria-label="Choose GGUF file">
        <header><div><h2>Choose a file</h2><p>{selection.model.repo} · Hugging Face</p></div><button type="button" className="icon-button" aria-label="Close file picker" onClick={() => { select(undefined); search.current?.focus(); }}><X size={16} /></button></header>
        <fieldset className="model-variants"><legend>GGUF file variant</legend>{selection.model.variants.map(variant => <label key={variant.quant} {...(!local && workspaceDrag(modelReference(selection.model, 'model-file', variant.quant)))}><input type="radio" name="quant" value={variant.quant} checked={selection.quant === variant.quant} onChange={() => select({ ...selection, quant: variant.quant })} /><code>{variant.quant}</code><span>{variant.disk}</span></label>)}</fieldset>
        <dl className="workspace-facts"><dt>Runtime</dt><dd>{modelFacts(selection.model, selection.quant).runtime}</dd><dt>Max context (catalog)</dt><dd>{selection.model.context}</dd><dt>RAM / VRAM estimate</dt><dd>Unavailable without runtime settings</dd></dl>
        <footer>{local ? <p>Sample catalog. Downloads are not connected.</p> : <><AttachReference item={modelReference(selection.model, 'model-file', selection.quant)} onAttach={onAttach} /><button className="button primary" disabled={Boolean(queued) || installed(selection.model.repo, selection.quant)} onClick={() => { queue({ repo: selection.model.repo, quant: selection.quant }); setNotice(''); select(undefined); search.current?.focus(); }}><ArrowDownToLine size={15} />{installed(selection.model.repo, selection.quant) ? 'Already on disk' : queued ? 'Download in progress' : 'Simulate download'}</button></>}</footer>
      </section>}
    </section>}
    <WorkspaceDialog title="Try model" dialogRef={dialog} onClose={() => setTrial(undefined)}>
      {trial && <ModelTrial model={trial} quant={trial.quant ?? 'Unknown quantization'} context={trial.context} />}
    </WorkspaceDialog>
  </>;
}

const kinds = { service: 'Service', cli: 'CLI', app: 'Desktop app', 'desktop-app': 'Desktop app', skill: 'Skill', subagent: 'Subagent', plugin: 'Plugin', mcp: 'MCP' };
const kindIcons = { service: Server, cli: Terminal, app: Monitor, 'desktop-app': Monitor, skill: FileCode2, subagent: FileCode2, plugin: Box, mcp: Cpu };
export type DetectedItem = { kind: string; name: string; path: string; agent?: string; ports?: number[]; source?: string; conflict?: string; preserve?: string; nix?: boolean };
export const sampleDetected: DetectedItem[] = [
  { kind: 'service', name: '9router', path: '~/.config/systemd/user/dotcode-9router.service', ports: [20128], conflict: 'TCP 20128 is claimed by the existing service. Stop it only at cutover, before starting the replacement.', preserve: 'Keep the old unit and its environment file. Reuse the data directory only after checking compatibility.' },
  { kind: 'cli', name: 'bat', path: '~/.local/bin/bat', source: 'https://github.com/sharkdp/bat', conflict: 'Both commands can appear on PATH. Verify which binary is selected before switching.', preserve: 'Keep shell aliases and the existing configuration.' },
  { kind: 'desktop-app', name: 'Obsidian', path: '~/.local/share/applications/obsidian.desktop', conflict: 'Check for duplicate launcher entries.', preserve: 'Keep vaults and app settings outside the installation.' },
  { kind: 'skill', name: 'ui-taste', path: '~/.agents/skills/ui-taste', agent: 'Codex', conflict: 'Avoid loading two copies of the same skill.', preserve: 'Keep a copy of local skill edits before switching.' },
];
export type MigrationDraft = { id: string; source: string };
const validSource = (value: string) => /^https:\/\/github\.com\/[a-z\d][a-z\d-]{0,38}\/[\w.-]{1,100}\/?$/i.test(value) && !/^\.{1,2}(?:\.git)?$/i.test(value.replace(/\/$/, '').split('/').at(-1) ?? '') || /^(?:npm:(?:@[\w-]+\/)?|nixpkgs#)[a-z\d][\w.-]{0,127}$/i.test(value);
export function Unmanaged({ items = sampleDetected, warnings = [], drafts, setDrafts, onAttach, onRefresh, onPrepareMigration, preparingDisabled, sampleRepoSearch }: {
  items?: DetectedItem[]; warnings?: string[]; drafts: MigrationDraft[]; setDrafts: React.Dispatch<React.SetStateAction<MigrationDraft[]>>; onAttach: Attach; onRefresh?: () => void;
  onPrepareMigration: (item: WorkspaceAttachment, source: string) => void; preparingDisabled: boolean;
  sampleRepoSearch?: RepositoryPicker['sampleSearch'];
}) {
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState('all');
  const [item, setItem] = useState<DetectedItem>();
  const [source, setSource] = useState('');
  const [error, setError] = useState('');
  const [review, setReview] = useState(false);
  const reviewSource = (value: string) => {
    const candidate = value.trim();
    if (!validSource(candidate)) { setError('Use a GitHub repository URL, npm:package or nixpkgs#attribute.'); return; }
    setError(''); setSource(candidate); setReview(true);
  };
  const dialog = useRef<HTMLDialogElement>(null);
  const reviewFacts = useRef<HTMLDListElement>(null);
  useLayoutEffect(() => { if (review) reviewFacts.current?.focus(); }, [review]);
  const visible = items.filter(item => (kind === 'all' || item.kind === kind) && matches(query, item.name, item.path, item.kind, item.agent ?? ''));
  const itemId = (entry: DetectedItem) => JSON.stringify([entry.kind, entry.agent ?? '', entry.name, entry.path]);
  const draftFor = (entry: DetectedItem) => drafts.find(draft => draft.id === itemId(entry));
  return <>
    <div className="library-heading"><div><h1>Unmanaged</h1><p>{items.length} detected · {drafts.length} migration {drafts.length === 1 ? 'draft' : 'drafts'}</p></div>{onRefresh && <button className="button" onClick={onRefresh}><RefreshCw size={14} aria-hidden="true" />Rescan</button>}</div>
    {warnings.length > 0 && <details className="unmanaged-warnings"><summary><TriangleAlert size={16} aria-hidden="true" /><strong>{warnings.length} {warnings.length === 1 ? 'conflict' : 'conflicts'} to review</strong><ChevronDown size={14} aria-hidden="true" /></summary><ul aria-label="Conflict warnings">{warnings.map(warning => <li key={warning}>{warning}</li>)}</ul></details>}
    <div className="toolbar workspace-toolbar"><SearchField label="Search detected installations" query={query} setQuery={setQuery} /><label className="kind-filter"><span className="sr-only">Installation kind</span><select value={kind} onChange={event => setKind(event.target.value)}><option value="all">All kinds</option>{Object.entries(kinds).filter(([key]) => items.some(item => item.kind === key)).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select><ChevronDown size={13} /></label></div>
    {visible.length ? <section className="unmanaged-table" aria-label="Detected installations"><div className="unmanaged-columns" aria-hidden="true"><span>Installation</span><span>Location</span><span>Actions</span></div><ul className="workspace-list">{visible.map(entry => {
      const Icon = kindIcons[entry.kind as keyof typeof kindIcons] ?? Box;
      const draft = draftFor(entry);
      const attachment: WorkspaceAttachment = { kind: 'unmanaged', id: itemId(entry), label: entry.name };
      return <li key={attachment.id} className="workspace-row" {...workspaceDrag(attachment)}>
        <div className="row-identity"><span className="row-icon"><Icon size={15} aria-hidden="true" /></span><div><h3>{entry.name}</h3><p className="row-detail">{kinds[entry.kind as keyof typeof kinds] ?? entry.kind}{entry.agent && ` · ${entry.agent}`}{entry.ports?.length ? ` · TCP ${entry.ports.join(', ')}` : ''}</p></div></div>
        <details className="unmanaged-path"><summary dir="rtl" aria-label={`Installation path for ${entry.name}`} title={entry.path}><bdi dir="ltr">{entry.path}</bdi></summary><code>{entry.path}</code></details>
        <div className="row-actions"><AttachReference item={attachment} onAttach={onAttach} iconOnly />
          {entry.nix ? <span className="status">Managed by Nix</span> : <button className="button" onClick={() => { setItem(entry); setSource(draft?.source ?? entry.source ?? ''); setReview(!!draft); dialog.current?.showModal(); }}>{draft ? 'View draft' : 'Migrate…'}</button>}</div>
      </li>;
    })}</ul></section> : <div className="empty workspace-empty"><Search size={22} /><h2>{items.length ? 'No matching installations' : 'No Unmanaged installations found'}</h2>{items.length > 0 && <p>Try a different name or kind.</p>}</div>}
    <WorkspaceDialog title={item ? `Migrate ${item.name}` : 'Migrate installation'} dialogRef={dialog} onClose={() => { setItem(undefined); setError(''); setReview(false); }}>
      {item && (review ? <div className="workspace-form">
        <dl className="workspace-facts" tabIndex={-1} ref={reviewFacts}><dt>Replacement source</dt><dd>{source}</dd><dt>Existing location</dt><dd><code>{item.path}</code></dd></dl>
        <section className="workspace-subsection"><h3>Before switching</h3><p>{item.conflict ?? (item.ports?.length ? `Check whether TCP ${item.ports.join(', ')} is available before starting the replacement.` : 'Check for path or name conflicts before installing the replacement.')}</p><h3>Keep and roll back</h3><p>{item.preserve ?? 'Keep the original installation, configuration, and data.'} If the replacement fails verification, switch back to the existing installation.</p></section>
        <p>{draftFor(item)?.source === source ? 'Prepare migration opens an editable request in Assistant. Nothing is sent or changed yet.' : 'Saving a draft does not change this machine. The draft is kept for this session.'}</p>
        <footer><button type="button" className="button" onClick={() => setReview(false)}>Back</button>
          {draftFor(item)?.source === source ? <button type="button" className="button primary" disabled={preparingDisabled} onClick={() => {
            dialog.current?.close();
            onPrepareMigration({ kind: 'unmanaged', id: itemId(item), label: item.name }, source);
          }}>Prepare migration</button> : <button type="button" className="button primary" onClick={() => {
            const id = itemId(item);
            setDrafts(previous => [...previous.filter(draft => draft.id !== id), { id, source }]);
            dialog.current?.close();
          }}><Check size={15} />Save draft</button>}
        </footer>
      </div> : <>
        <GitHubSearch initialQuery={(/^https:\/\/github\.com\//i.test(source) ? source : item.kind === 'service' ? item.name.replace(/\.service$/, '') : item.name).slice(0, 256)} sampleSearch={sampleRepoSearch} onSelect={reviewSource} />
        {validSource(source) && <button type="button" className="text-button migration-suggested-source" onClick={() => reviewSource(source)}>Use {source}</button>}
        <details className="workspace-disclosure migration-source">
          <summary>Enter a source manually</summary>
          <form className="workspace-form" onSubmit={event => { event.preventDefault(); reviewSource(String(new FormData(event.currentTarget).get('source'))); }}>
            <label>Replacement source<input name="source" required defaultValue={source} maxLength={256} placeholder="GitHub URL, npm:package or nixpkgs#attribute" aria-invalid={Boolean(error)} aria-describedby={error ? 'migration-error' : undefined} onChange={() => setError('')} /></label>
            <footer><button className="button primary">Review migration</button></footer>
          </form>
        </details>
        {error && <p id="migration-error" className="library-error" role="alert">{error}</p>}
      </>)}
    </WorkspaceDialog>
  </>;
}
