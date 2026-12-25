import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Eye, FileText, Folder, Search, ShieldCheck, SquareTerminal } from 'lucide-react';
import { readApiJson } from '../useCatalog';
import type { Message, PendingTurn, SessionOptions } from '../chatHistory';
import { Diff, type PlanStep } from './ChatReply';

const endpoint = '/api/ai/session';
type Turn = {
  id: string; turnId?: string; state: 'Investigating' | 'Approval needed' | 'Unresolved' | 'Stopped';
  cwd?: string; plan?: PlanStep[]; approval?: Approval;
  activity: Message['steps']; settings: { agent?: string; model?: string; effort?: string; provider?: string };
  reply?: string; error?: string; choices?: Message['choices']; plans?: { id: string }[];
  followUps?: FollowUp[];
};
export type FollowUp = { text: string; state: 'queued' | 'sent'; reply?: string };
type Approval = { id: string; kind: 'command' | 'file' | 'read'; once?: boolean; command?: string; cwd?: string; reason?: string; diff?: string };
const running = (turn?: Turn | null) => turn?.state === 'Investigating' || turn?.state === 'Approval needed';
type CodexModel = { model: string; name: string; isDefault: boolean; defaultEffort: string | null; efforts: string[] };
const effortLabel = (value: string) => value[0].toUpperCase() + value.slice(1);
type Status = {
  available: boolean; reason?: string; session: Turn | null; profile?: { version: string };
  claudeReason?: string;
  claude?: { id: string; demo?: boolean; model: string; models: string[]; efforts: Record<string, string[]>; effort: string | null; recipient: string; billing: string; configuration: string; version: string };
};

// Only POST from an explicit action. Reload, tab changes and reconnect only read the turn.
export function useCodexSession(enabled: boolean, pending: PendingTurn | undefined, finish: (turn: Turn) => void) {
  const [status, setStatus] = useState<Status>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const busy = useRef(false);
  const [posting, setPosting] = useState(false);
  const rejected = useRef<Turn | undefined>(undefined);
  const onFinish = useRef(finish);
  onFinish.current = finish;
  const reconnect = () => { setError(''); setRevision(value => value + 1); };
  const session = status?.session;
  const current = pending && session?.turnId === pending.id ? session : undefined;
  useEffect(() => {
    if (!enabled || posting || error) return;
    if (pending && rejected.current?.turnId === pending.id) {
      onFinish.current(rejected.current);
      rejected.current = undefined;
      return;
    }
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next: Status = await readApiJson(await fetch(endpoint, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) }));
        if (controller.signal.aborted || busy.current) return;
        setStatus(next);
        setError('');
        if (pending && next.session?.turnId !== pending.id) {
          onFinish.current({ id: '', turnId: pending.id, state: 'Unresolved', settings: {}, activity: [], error: 'This turn is no longer available. Check Plans before retrying.' });
        } else if (running(next.session)) timer = setTimeout(poll, 600);
        else if (pending && next.session) onFinish.current(next.session);
      } catch {
        if (!controller.signal.aborted && !busy.current) setError('Disconnected. Reconnect to check the turn without resending it.');
      }
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [enabled, pending?.id, posting, revision, error]);

  const post = async (body: { turnId?: string } & Record<string, unknown>, stop = false) => {
    if (busy.current || !status?.available || (stop && !current)) return;
    busy.current = true;
    setPosting(true);
    try {
      const response = await fetch(stop ? `${endpoint}/${encodeURIComponent(current!.id)}/stop` : endpoint, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
      });
      if (!response.ok && !stop) {
        const { error } = await response.json();
        rejected.current = { id: '', turnId: body.turnId, state: 'Unresolved', settings: {}, activity: [], error: error || 'The turn was not accepted.' };
        return;
      }
      const turn: Turn = await readApiJson(response);
      setStatus({ ...status, session: turn });
    } catch {
      setError('Could not reach DotCode. Reconnect to check the turn without resending it.');
    } finally { busy.current = false; setPosting(false); }
  };
  const decide = async (decision: 'accept' | 'acceptForSession' | 'decline') => {
    const approval = current?.approval;
    if (!approval || busy.current) return;
    busy.current = true;
    setPosting(true);
    try {
      const turn: Turn = await readApiJson(await fetch(`${endpoint}/${encodeURIComponent(current.id)}/approval`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ approvalId: approval.id, decision }), signal: AbortSignal.timeout(10000),
      }));
      setStatus(previous => previous && { ...previous, session: turn });
    } catch {
      setError('The decision could not be confirmed. Reconnect to check the turn.');
    } finally { busy.current = false; setPosting(false); }
  };
  // Claude queues a mid-run message for the same conversation; it is answered after the current reply.
  const sendFollowUp = async (text: string) => {
    if (!current || busy.current) return 'Wait for the current request to finish.';
    busy.current = true;
    setPosting(true);
    try {
      const turn: Turn = await readApiJson(await fetch(`${endpoint}/${encodeURIComponent(current.id)}/messages`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(10000),
      }));
      setStatus(previous => previous && { ...previous, session: turn });
      return '';
    } catch (cause) {
      // Not a disconnect: the goal keeps running, and the draft stays for the user to resend.
      return cause instanceof Error ? cause.message : 'The message was not queued.';
    } finally { busy.current = false; setPosting(false); }
  };
  return { status, current, error, reconnect, post, decide, sendFollowUp, stop: () => post({}, true),
    acceptsFollowUps: running(current) && current?.settings.agent === 'Claude Code' && !error,
    blocked: enabled && (!status?.available || !!error || posting || !!pending || running(session)),
    canStop: running(current) && !posting };
}

// Codex's own catalog: provider-defined aliases appear here; anything else can be typed.
function useModels(enabled: boolean, cwd?: string) {
  const [catalog, setCatalog] = useState<{ cwd?: string; models?: CodexModel[]; error?: string }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let current = true;
    fetch(`/api/ai/models${cwd ? `?cwd=${encodeURIComponent(cwd)}` : ''}`).then(readApiJson).then(({ models }) => { if (current) setCatalog({ cwd, models }); },
      cause => { if (current) setCatalog(previous => previous?.models && previous.cwd === cwd ? previous : { cwd, error: cause instanceof Error ? cause.message : 'Models unavailable.' }); });
    return () => { current = false; };
  }, [revision, enabled, cwd]);
  return [catalog, () => setRevision(value => value + 1)] as const;
}

function AgentMark({ claude }: { claude: boolean }) {
  return <span aria-hidden="true" className={`ap-agent-mark ${claude ? 'claude' : 'codex'}`} />;
}

export function ModelPicker({ options, change, locked, claude, claudeModel, status, choose }: {
  options: SessionOptions; change: (next: SessionOptions) => void; locked: boolean;
  claude: boolean; claudeModel?: string; status?: Status;
  choose: (agent: 'Codex' | 'Claude Code', options: SessionOptions, claudeModel?: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [browseClaude, setBrowseClaude] = useState(claude);
  const [catalog, reload] = useModels(!claude || (open && !browseClaude), options.cwd);
  const [query, setQuery] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const models = catalog?.models ?? [];
  const fallback = models.find(entry => entry.isDefault);
  const selected = options.model ? models.find(entry => entry.model === options.model) : fallback;
  const profile = status?.claude;
  const claudeEfforts = (claudeModel && profile?.efforts[claudeModel]) || [];
  const efforts = claude ? claudeEfforts : selected?.efforts.length ? selected.efforts : [...new Set(models.flatMap(entry => entry.efforts))];
  const effort = claude ? (options.effort && claudeEfforts.includes(options.effort) ? options.effort : profile?.effort && claudeEfforts.includes(profile.effort) ? profile.effort : undefined)
    : options.effort ?? selected?.defaultEffort ?? undefined;
  const claudeName = claudeModel && profile?.models.includes(claudeModel)
    ? claudeModel : 'Choose a model';
  const name = claude ? claudeName : options.model ? selected?.name ?? options.model : fallback?.name ?? 'Codex default';
  const term = query.trim();
  const shown = (browseClaude ? (profile?.models ?? []).map(model => ({ name: model, model })) : models).filter(entry => `${entry.name} ${entry.model}`.toLowerCase().includes(term.toLowerCase()));
  const pick = (model?: string) => {
    const entry = model ? models.find(item => item.model === model) : fallback;
    if (browseClaude) {
      if (!model || !profile?.models.includes(model)) return;
      choose('Claude Code', { ...options, effort: claude && options.effort && profile.efforts[model]?.includes(options.effort) ? options.effort : undefined }, model);
    } else {
      choose('Codex', { ...options, model, effort: claude || (options.effort && entry && !entry.efforts.includes(options.effort)) ? undefined : options.effort });
    }
    setOpen(false); setQuery(''); trigger.current?.focus();
  };
  const browse = (next: boolean) => { setBrowseClaude(next); setQuery(''); };
  const close = () => { setOpen(false); trigger.current?.focus(); };
  return <div className="ap-picker" ref={root} onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); close(); } }}>
    <button ref={trigger} type="button" className="ap-picker-trigger" aria-haspopup="dialog" aria-expanded={open} disabled={locked}
      aria-label={`Model: ${name}${effort ? `, ${effort} effort` : ''}, ${claude ? 'Claude Code' : 'Codex'}`} onClick={() => {
        if (!open) { browse(claude); if (!claude) reload(); }
        setOpen(!open);
      }}>
      <AgentMark claude={claude} /><span className="ap-picker-name">{name}</span>{effort && <span className="ap-picker-effort">{effortLabel(effort)}</span>}<ChevronDown size={13} aria-hidden="true" />
    </button>
    {open && !locked && <div className="ap-picker-panel" role="dialog" aria-label="Choose model">
      <label className="ap-picker-search"><Search size={14} aria-hidden="true" /><input autoFocus value={query} placeholder="Search models…" aria-label="Search models"
        onChange={event => setQuery(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (term) pick(shown[0]?.model ?? term); } }} /></label>
      <div className="ap-picker-body">
        <div className="ap-picker-agents" role="group" aria-label="Agent">
          {!profile?.demo && <button type="button" aria-label="Codex" title="Codex" aria-pressed={!browseClaude} onClick={() => browse(false)}><AgentMark claude={false} /></button>}
          <button type="button" aria-label="Claude Code" title="Claude Code" aria-pressed={browseClaude} onClick={() => browse(true)}><AgentMark claude /></button>
        </div>
        <ul key={String(browseClaude)} className="ap-picker-list" role="listbox" aria-label={browseClaude ? 'Claude Code models' : 'Codex models'}>
          {!browseClaude && !term && <li role="option" aria-selected={!claude && !options.model}><button type="button" onClick={() => pick(undefined)}>
            <span>Codex default<small>{fallback?.name ?? 'From your Codex configuration'}</small></span>{!claude && !options.model && <Check size={15} aria-hidden="true" />}</button></li>}
          {shown.map(entry => {
            const active = browseClaude === claude && (claude ? claudeModel : options.model) === entry.model;
            return <li key={entry.model} role="option" aria-selected={active}><button type="button" onClick={() => pick(entry.model)}>
              <span>{entry.name}{entry.name !== entry.model && <small>{entry.model}</small>}</span>{active && <Check size={15} aria-hidden="true" />}</button></li>;
          })}
          {browseClaude && !shown.length && <li className="ap-picker-note" role="status">{status?.claudeReason ?? (profile ? 'No matching Claude models.' : 'Claude Code unavailable.')}</li>}
          {!browseClaude && term && !models.some(entry => entry.model === term) && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(term) && <li role="option" aria-selected={false}>
            <button type="button" onClick={() => pick(term)}><span>Use “{term}”<small>Model ID not listed by Codex</small></span></button></li>}
          {!browseClaude && !catalog && <li className="ap-picker-note" role="status">Loading models…</li>}
          {!browseClaude && catalog?.error && <li className="ap-picker-note" role="status">{catalog.error} Type a model ID to use it.</li>}
        </ul>
      </div>
      {browseClaude && profile && <div className="ap-picker-connection">
        <details>
          <summary>{profile.recipient}<ChevronDown size={14} aria-hidden="true" /></summary>
          <p>{profile.configuration} · Claude Code {profile.version}</p>
          <p>Sends your message, and file or command results you approve. Subscription login is not supported.</p>
        </details>
        <p>{profile.billing}</p>
      </div>}
      {browseClaude === claude && efforts.length > 0 && <div className="ap-picker-effort-row">
        <span>{effort ? effortLabel(effort) : 'Default'}</span>
        <input type="range" list="ap-effort-steps" min={0} max={efforts.length - 1} step={1} aria-label="Effort" aria-valuetext={effort ?? 'Default'}
          value={Math.max(0, efforts.indexOf(effort ?? ''))} onChange={event => change({ ...options, effort: efforts[Number(event.target.value)] })} />
        <datalist id="ap-effort-steps">{efforts.map((value, index) => <option key={value} value={index} label={effortLabel(value)} />)}</datalist>
        {options.effort && <button type="button" className="ap-button ap-quiet" onClick={() => change({ ...options, effort: undefined })}>Reset</button>}
      </div>}
    </div>}
  </div>;
}

// Read only offers inspection tools; Ask before changes may also propose Plans for approval.
export function ModeToggle({ options, change, locked }: { options: SessionOptions; change: (next: SessionOptions) => void; locked: boolean }) {
  const read = options.mode === 'read';
  const label = read ? 'Read only: inspect without proposing changes' : 'Ask before changes: you approve each Plan';
  return <button type="button" className="ap-icon ap-mode" aria-label={label} title={label} aria-pressed={read} disabled={locked}
    onClick={() => change({ ...options, mode: read ? 'ask' : 'read' })}>{read ? <Eye size={16} /> : <ShieldCheck size={16} />}</button>;
}

// Codex paused for a change: show exactly what it will write or run before it continues.
export function ApprovalCard({ approval, decide, busy }: { approval: Approval; decide: (decision: 'accept' | 'acceptForSession' | 'decline') => void; busy: boolean }) {
  const file = approval.kind === 'file';
  const read = approval.kind === 'read';
  return <section id="chat-approval" className="ap-review chat-approval" tabIndex={-1} aria-label="Proposed change">
    <div className="ap-section-label">{file ? <FileText size={15} aria-hidden="true" /> : <SquareTerminal size={15} aria-hidden="true" />}Proposed change</div>
    <h3>{file ? 'Edit files' : read ? 'Read files' : 'Run command'}</h3>
    {approval.reason && <p>{approval.reason}</p>}
    {!file && approval.command && <pre className="chat-output" tabIndex={0}><code>{approval.command}</code></pre>}
    {approval.cwd && <dl className="ap-review-scope"><div><dt>Working directory</dt><dd><code>{approval.cwd}</code></dd></div></dl>}
    {approval.diff && <details className="ap-diff" open><summary><ChevronRight className="ap-chevron" size={14} aria-hidden="true" />View proposed diff</summary><Diff text={approval.diff} /></details>}
    <div className="ap-review-actions">
      <button type="button" className="ap-button ap-primary" disabled={busy} onClick={() => decide('accept')}>Approve</button>
      {!approval.once && <button type="button" className="ap-button" disabled={busy} onClick={() => decide('acceptForSession')} title="Also approve similar changes for the rest of this turn">Approve for session</button>}
      <button type="button" className="ap-button" disabled={busy} onClick={() => decide('decline')}>Reject</button>
    </div>
  </section>;
}

// Each conversation remembers its folder; new conversations start from the previous one.
export function FolderPicker({ options, change, locked }: { options: SessionOptions; change: (next: SessionOptions) => void; locked: boolean }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState(options.cwd ?? '~');
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const folder = options.cwd && options.cwd !== '~' ? options.cwd : '~';
  const label = folder === '~' ? 'Home' : folder.replace(/\/+$/, '').split('/').at(-1) || '/';
  return <div className="ap-picker" ref={root} onKeyDown={event => { if (event.key === 'Escape' && open) { event.stopPropagation(); setOpen(false); } }}>
    <button type="button" className="ap-picker-trigger ap-folder-trigger" aria-expanded={open} disabled={locked} title={folder}
      aria-label={`Working folder: ${folder}`} onClick={() => { setValue(folder); setOpen(!open); }}><Folder size={14} aria-hidden="true" /><span className="ap-picker-name">{label}</span></button>
    {open && <form className="ap-picker-panel ap-folder-panel" aria-label="Working folder" onSubmit={event => {
      event.preventDefault(); event.stopPropagation();
      const cwd = value.trim();
      change({ ...options, cwd: cwd && cwd !== '~' ? cwd : undefined });
      setOpen(false);
    }}>
      <label>Working folder<input autoFocus value={value} spellCheck={false} placeholder="~/projects/app" maxLength={4096} onChange={event => setValue(event.target.value)} /></label>
      <small>The agent works here. Edits and commands that write ask for approval.</small>
      <button className="button primary">Use folder</button>
    </form>}
  </div>;
}
