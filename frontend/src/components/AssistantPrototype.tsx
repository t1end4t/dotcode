// #104 fixture workspaces and the #112 dock preview.
import { useEffect, useImperativeHandle, useRef, useState, type Dispatch, type FormEvent, type ReactNode, type Ref, type RefObject, type SetStateAction } from 'react';
import { ArrowLeft, ArrowRight, ArrowUp, Bot, Check, Cpu, Eye, Lock, LockOpen, ShieldCheck, Sparkles, Zap, ChevronDown, ChevronRight, CircleAlert, CircleCheck, Clock3, FileText, FlaskConical, Link2, MessageSquare, Paperclip, Plus, Radio, Settings2, Square, Terminal, Wrench, X } from 'lucide-react';
import { ChatReply, CopyText } from './ChatReply';
import { incidents, runtimes, type Agent, type Evidence, type Incident } from './assistantPrototypeFixtures';
import { workspaceAttachmentLimit, type WorkspaceAttachment } from '../workspaceAttachment';
import './assistantPrototype.css';

type Variant = 'A' | 'B' | 'C';
const variants = { A: 'Conversation', B: 'Run log', C: 'Case file' } as const;
const keys = Object.keys(variants) as Variant[];
const variantFromUrl = () => keys.find(key => key === new URLSearchParams(location.search).get('variant')) ?? 'A';
export type DockAttachment = Omit<WorkspaceAttachment, 'kind'> & { kind: WorkspaceAttachment['kind'] | 'repository' };
const dockAttachmentKey = ({kind, id}: DockAttachment) => `${kind}:${id}`;
type Session = { id: number; incident: Incident; step: number; agent: Agent; model: string; effort: string; execution: string; disconnectedAt?: number; stopped?: boolean; decision?: 'approved' | 'rejected'; scope?: string; draft: string; attachments: DockAttachment[]; notes: { text: string; attachments: DockAttachment[]; reply: string }[]; notice?: string };
const makeSession = (id: number, incident: Incident, step = -1): Session => ({ id, incident, step, agent: incident === 'orca' ? 'Codex' : 'Claude Code', model: incident === 'orca' ? 'GPT-5.4' : 'Sonnet 5.6', effort: 'Medium', execution: 'Ask before changes', draft: '', attachments: [], notes: [] });
const isRunning = (s: Session) => !s.stopped && ((s.step >= 0 && s.step < 3) || (s.step >= 4 && s.step < 7));
const status = (s: Session) => s.disconnectedAt !== undefined ? ['Disconnected', 'wait'] : s.stopped ? ['Stopped', 'muted'] : s.step < 0 ? ['Ready', 'muted'] : s.step < 3 ? ['Investigating', 'live'] : s.step === 3 ? s.decision === 'rejected' ? ['Unresolved', 'wait'] : ['Approval needed', 'wait'] : s.step === 4 ? ['Applying change', 'live'] : s.step < 7 ? ['Verifying', 'live'] : ['Verified', 'success'];
const currentAction = (s: Session, step: number) => {
  const d = incidents[s.incident];
  if (s.disconnectedAt !== undefined) return 'Live view lost; reconnect to reconcile activity.';
  if (s.stopped) return 'Goal cancelled. Stop does not undo changes.';
  if (s.decision === 'rejected') return 'No approved alternative. No changes made.';
  if (step < 0) return 'Ready to run the fixture.';
  if (step < 3) return d.evidence[step].title;
  if (step === 3) return 'Review the proposed change and its scope.';
  if (step === 4) return d.apply.title;
  if (step < 7) return d.checks[step - 5].title;
  return 'Goal verified against the requested outcome.';
};

function Status({ s }: { s: Session }) {
  const [label, tone] = status(s);
  return <span className={`ap-status ${tone}`}><i />{label}</span>;
}

function EvidenceBlock({ item }: { item: Evidence }) {
  return <div className="ap-output"><div className="ap-command"><Terminal size={14} /><code>{item.command}</code><CopyText text={item.output} label="Copy output" /></div><pre>{item.output}</pre><p>Filtered fixture output · read-only display</p></div>;
}

function ActivityRow({ item }: { item: Evidence }) {
  const Icon = item.status === 'Failed' ? CircleAlert : item.status === 'Verified' ? CircleCheck : Terminal;
  return <details className={`ap-event ${item.status.toLowerCase()}`}><summary><Icon size={15} /><span><strong>{item.title}</strong><small>{item.note}</small></span><span className="ap-event-status">{item.status}</span><ChevronRight className="ap-chevron" size={14} /></summary><EvidenceBlock item={item} /></details>;
}

// Dock: one summary line per group; each step opens to its command and output.
function StepGroup({ items }: { items: Evidence[] }) {
  if (!items.length) return null;
  const failed = items.filter(item => item.status === 'Failed').length;
  return <details className="ap-steps" open><summary><Wrench size={14} /><span>{items.length} {items.length === 1 ? 'step' : 'steps'}{failed > 0 && <small> · {failed} failed</small>}</span></summary>
    <div className="ap-step-list">{items.map(item => {
      const Icon = item.status === 'Failed' ? CircleAlert : item.status === 'Verified' ? CircleCheck : Terminal;
      return <details key={item.title} className={`ap-step ${item.status.toLowerCase()}`}><summary><Icon size={15} /><span>{item.title}</span><span className="sr-only"> · {item.status}</span><ChevronDown className="ap-chevron" size={15} /></summary>
        <p>{item.note}</p><pre className="ap-step-command">{item.command}</pre><pre className="ap-step-output" tabIndex={0}>{item.output}</pre></details>;
    })}</div></details>;
}

function SettingOption({ name, checked = false, disabled = false, onChange, icon, title, note }: { name: string; checked?: boolean; disabled?: boolean; onChange?: () => void; icon: ReactNode; title: string; note?: string }) {
  return <label className="ap-option"><input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} />{icon}<span><strong>{title}</strong>{note && <small>{note}</small>}</span><Check className="ap-option-check" size={15} /></label>;
}

function Review({ s, update }: { s: Session; update: (p: Partial<Session>) => void }) {
  const d = incidents[s.incident];
  const scope = s.scope ?? 'Exact action';
  const pending = s.step === 3 && !s.stopped && !s.decision;
  return <section className="ap-review" aria-label="Proposed change">
    <div className="ap-section-label"><FileText size={15} />{s.decision === 'approved' ? 'Approved change' : s.decision === 'rejected' ? 'Change rejected' : s.stopped ? 'Change cancelled' : 'Proposed change'}</div>
    <h3>{d.plan.title}</h3><p>{d.plan.description}</p>
    <dl className="ap-review-scope"><div><dt>Target & effects</dt><dd>{d.plan.scope.map(line => <span key={line}>{line}</span>)}</dd></div><div><dt>Recovery</dt><dd>{d.plan.recovery}</dd></div></dl>
    <details className="ap-diff"><summary><ChevronRight size={14} className="ap-chevron" /> View proposed diff</summary><pre>{d.plan.diff}</pre></details>
    {pending ? <><div className="ap-review-actions"><label><span className="sr-only">Approval scope</span><select value={scope} onChange={e => update({scope: e.target.value})}><option>Exact action</option><option>Bounded goal</option></select></label><button className="ap-button" disabled={s.disconnectedAt !== undefined} onClick={() => update({decision: 'rejected'})}>Reject</button><button className="ap-button ap-primary" disabled={s.execution === 'Read only' || s.disconnectedAt !== undefined} onClick={() => update({decision: 'approved', scope, step: 4})}>{scope === 'Exact action' ? 'Approve action' : 'Approve bounded goal'}</button></div>
      <small className="ap-scope-help">{s.disconnectedAt !== undefined ? 'Reconnect before making a decision.' : s.execution === 'Read only' ? 'Read only blocks changes. Switch execution mode in Session settings to approve.' : scope === 'Exact action' ? 'Only the reviewed changes. No additional writes or ownership transfer.' : 'Only these targets and effects, including the listed recovery and verification; ends with this goal.'}</small></> : <small className="ap-scope-help">{s.decision === 'approved' ? `${scope} authorized · ${s.stopped || s.step >= 7 ? 'grant ended' : 'only for this goal'}.` : 'No permission granted. No changes made.'}</small>}
  </section>;
}

function Outcome({ s }: { s: Session }) {
  const d = incidents[s.incident];
  if (s.step >= 7) return <section className="ap-outcome"><CircleCheck size={19} /><div><h3>Goal verified</h3><p>{d.outcome}</p><small>{d.boundary}</small></div></section>;
  if (s.stopped || s.decision === 'rejected') return <section className="ap-outcome unsettled"><CircleAlert size={19} /><div><h3>{s.stopped ? 'Goal stopped' : 'Change rejected · unresolved'}</h3><p>{s.step < 5 ? 'No change was applied. The original issue remains unresolved.' : 'The approved change was already applied. Verification is incomplete; no changes were undone.'}</p></div></section>;
  return null;
}

function ConversationNotes({ s }: { s: Session }) {
  return s.notes.map((note, index) => <div key={index} className="ap-exchange"><div className="ap-message ap-user"><div className="ap-message-meta">You</div>{note.attachments.length > 0 && <ul className="ap-attachments" aria-label="Message attachments">{note.attachments.map(item => <li className="ap-attachment" key={dockAttachmentKey(item)}><Paperclip size={12} aria-hidden="true" />{item.label}</li>)}</ul>}<p>{note.text}</p></div><div className="ap-message"><div className="ap-message-meta">Assistant · fixture</div><p>{note.reply}</p></div></div>);
}

function Composer({ s, update, onStop, runtime, message, docked }: { s: Session; update: (p: Partial<Session>) => void; onStop?: () => void; runtime?: ReactNode; message: RefObject<HTMLTextAreaElement | null>; docked: boolean }) {
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const text = s.draft.trim();
    if (!text || s.disconnectedAt !== undefined) return;
    const reply = s.step >= 7 ? 'The recorded checks support the outcome shown above. This fixture cannot run new commands.' : s.decision === 'rejected' || s.stopped ? 'This goal will not continue automatically. Start a new fixture session to explore another run.' : 'Context noted. This fixture follows the selected incident; a message does not authorize changes or replace the current goal.';
    update({notes: [...s.notes, {text, attachments: s.attachments, reply}], draft: '', attachments: []});
  };
  const target = incidents[s.incident].target;
  return <form className="ap-composer" onSubmit={submit}>
    {s.attachments.length > 0 && <ul className="ap-attachments" aria-label="Draft attachments">{s.attachments.map(item => <li key={dockAttachmentKey(item)} className="ap-attachment"><Paperclip size={13} aria-hidden="true" />{item.label}<button type="button" aria-label={`Remove ${item.label}`} onClick={() => { update({attachments: s.attachments.filter(entry => entry !== item)}); message.current?.focus(); }}><X size={13} /></button></li>)}</ul>}
    <textarea ref={message} aria-label="Message" aria-describedby={docked ? 'ap-drop-hint' : undefined} placeholder={s.disconnectedAt !== undefined ? 'Reconnect to send a message…' : 'Add context or ask a follow-up…'} value={s.draft} onChange={e => update({draft: e.target.value})} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(); } }} />
    <div className="ap-compose-actions">
      {docked ? <span id="ap-drop-hint" className="ap-drop-hint"><Paperclip size={15} aria-hidden="true" />Drop to attach</span> : <button type="button" className="ap-button ap-quiet" aria-pressed={s.attachments.length > 0} onClick={() => update({attachments: s.attachments.length ? [] : [{kind: 'unmanaged', id: target, label: target}]})}><Paperclip size={15} aria-hidden="true" />Attach to chat</button>}
      {runtime}{onStop && !s.draft.trim() ? <button className="ap-button ap-send ap-stop" type="button" aria-label="Stop" title="Stop this goal" onClick={onStop}><Square size={12} fill="currentColor" /></button> : <button className="ap-button ap-send" type="submit" aria-label="Send message" disabled={!s.draft.trim() || s.disconnectedAt !== undefined}><ArrowUp size={17} /></button>}
    </div>
  </form>;
}

function SessionList({ list, selected, select, newSession, className = '' }: { list: Session[]; selected: number; select: (id: number) => void; newSession: () => void; className?: string }) {
  return <section className={`ap-sessions ${className}`} aria-label="Sessions"><div className="ap-sessions-head"><h2>Sessions</h2><button className="ap-button ap-quiet" onClick={newSession}><Plus size={15} /><span>New session</span></button></div><div className="ap-session-list">{list.map(s => <button key={s.id} className="ap-session" aria-current={s.id === selected ? 'true' : undefined} onClick={() => select(s.id)}><span className="ap-session-title">{incidents[s.incident].title}</span><Status s={s} /><span className="ap-session-id">#{String(s.id).padStart(2, '0')}</span></button>)}</div></section>;
}

type View = { docked?: boolean; s: Session; step: number; items: Evidence[]; review: ReactNode; outcome: ReactNode; composer: ReactNode; sessionList: ReactNode; start: ReactNode; picked?: typeof sections[number]; setPicked: Dispatch<SetStateAction<typeof sections[number] | undefined>> };

function ConversationVariant({ docked, s, step, items, review, outcome, composer, sessionList, start, controls }: View & { controls: ReactNode }) {
  const d = incidents[s.incident];
  return <div className="ap-conversation">
    {sessionList}
    <div className="ap-conversation-main">{controls}<div className="ap-scroll ap-transcript" tabIndex={0} role="region" aria-label="Conversation history"><div className="ap-thread">
      <div className="ap-message ap-user"><div className="ap-message-meta">You</div><ChatReply text={d.prompt} /></div>
      {start}
      {step >= 0 && <div className="ap-message"><div className="ap-message-meta"><MessageSquare size={14} /> Assistant</div><p>{step < 3 ? 'I’ll check the target and confirm what is actually failing before making any changes.' : d.diagnosis}</p>
      {docked ? <StepGroup items={items.slice(0, 3)} /> : <div className="ap-event-list">{items.slice(0, 3).map(item => <ActivityRow key={item.title} item={item} />)}</div>}
      {step >= 3 && <p>{d.recovery}</p>}{review}
      {items.length > 3 && (docked ? <StepGroup items={items.slice(3)} /> : <div className="ap-event-list">{items.slice(3).map(item => <ActivityRow key={item.title} item={item} />)}</div>)}</div>}
      {outcome}<ConversationNotes s={s} />
    </div></div><div className="ap-compose-wrap">{composer}</div></div>
  </div>;
}

function RunLogVariant({ s, step, items, review, outcome, composer, sessionList, start }: View) {
  const d = incidents[s.incident];
  const [selected, setSelected] = useState<string>();
  const item = items.find(entry => entry.title === selected);
  return <div className="ap-runlog">{sessionList}<div className="ap-run-columns">
    <section className="ap-run-main"><header className="ap-pane-heading"><h2>Activity</h2><span>{items.length} {items.length === 1 ? 'event' : 'events'}</span></header><div className="ap-scroll ap-ledger" tabIndex={0} role="region" aria-label="Run activity">
      {start}
      {items.slice(0, 3).map((entry, i) => <LogRow key={entry.title} entry={entry} index={i} selected={selected} select={setSelected} />)}
      {step >= 3 && <div className="ap-log-decision">{review}</div>}
      {items.slice(3).map((entry, i) => <LogRow key={entry.title} entry={entry} index={i + 3} selected={selected} select={setSelected} />)}
      {step >= 0 && (isRunning(s) || s.disconnectedAt !== undefined) && <p className="ap-live-line"><Radio size={15} />{currentAction(s, step)}</p>}{outcome}
    </div></section>
    <aside className="ap-run-side"><header className="ap-pane-heading"><h2>{item ? 'Evidence' : 'Conversation'}</h2>{item && <button className="ap-button ap-quiet" onClick={() => setSelected(undefined)}><X size={14} /> Close evidence</button>}</header><div className="ap-scroll ap-inspector" tabIndex={0} role="region" aria-label={item ? 'Selected evidence' : 'Conversation'}>
      {item ? <><h3>{item.title}</h3><p>{item.note}</p><EvidenceBlock item={item} /></> : <><div className="ap-message ap-user"><div className="ap-message-meta">You</div><ChatReply text={d.prompt} /></div>{step >= 3 && <div className="ap-message"><div className="ap-message-meta">Assistant</div><p>{d.diagnosis}</p><p>{d.recovery}</p></div>}<ConversationNotes s={s} /></>}
    </div><div className="ap-compose-wrap">{composer}</div></aside>
  </div></div>;
}

function LogRow({ entry, index, selected, select }: { entry: Evidence; index: number; selected?: string; select: (title?: string) => void }) {
  return <button className={`ap-log-row ${entry.status.toLowerCase()}`} aria-pressed={selected === entry.title} onClick={() => select(selected === entry.title ? undefined : entry.title)}><span className="ap-log-time">00:{String(index * 2 + 1).padStart(2, '0')}</span><span className="ap-log-marker" /><span><strong>{entry.title}</strong><small>{entry.note}</small></span><span className="ap-event-status">{entry.status}</span><ChevronRight size={15} /></button>;
}

const sections = ['Diagnosis', 'Decision', 'Verification', 'Conversation'] as const;
function CaseFileVariant({ s, step, items, review, outcome, composer, sessionList, start, picked, setPicked }: View) {
  const d = incidents[s.incident];
  const active = picked ?? (step < 3 ? 'Diagnosis' : step === 3 ? 'Decision' : 'Verification');
  return <div className="ap-case">{sessionList}<section className="ap-case-main"><div className="ap-case-summary"><div><h2>Goal</h2><ChatReply text={d.prompt} /></div><dl><div><dt>Target</dt><dd><code>{d.target}</code></dd></div><div><dt>Ownership</dt><dd>{d.ownership}</dd></div></dl></div>
  <nav className="ap-case-nav" aria-label="Case sections">{sections.map((section, i) => <button key={section} aria-current={section === active ? 'true' : undefined} onClick={() => setPicked(section)}><span>{i + 1}</span>{section}{section === 'Decision' && step === 3 && !s.decision && !s.stopped && <i />}</button>)}{picked && <button className="ap-follow-stage" onClick={() => setPicked(undefined)}>Follow current phase</button>}</nav>
  <div className="ap-scroll ap-case-scroll" tabIndex={0} role="region" aria-label={active} key={active}><div className="ap-case-content">
    {active === 'Diagnosis' && <><h3>Findings</h3>{start}{step >= 3 && <><p>{d.diagnosis}</p><p>{d.recovery}</p></>}<div className="ap-event-list">{items.slice(0, 3).map(item => <ActivityRow key={item.title} item={item} />)}</div>{outcome && step < 3 && outcome}</>}
    {active === 'Decision' && (step >= 3 ? <><p className="ap-case-finding"><strong>Why this change</strong>{d.recovery}</p>{review}{(s.decision === 'rejected' || s.stopped) && outcome}</> : <><h3>No change proposed</h3><p>Diagnosis must find a safe remedy before a decision is needed.</p></>)}
    {active === 'Verification' && <><h3>Observed outcome</h3>{outcome || <p>{step < 5 ? 'No approved change has been applied yet.' : 'The change was applied. The requested outcome is not verified yet.'}</p>}<div className="ap-event-list">{items.slice(3).map(item => <ActivityRow key={item.title} item={item} />)}</div></>}
    {active === 'Conversation' && <><h3>Conversation</h3>{!s.notes.length && <p>No follow-up yet. Add context without changing the goal or approving an action.</p>}<ConversationNotes s={s} /></>}
  </div></div>{active === 'Conversation' && <div className="ap-compose-wrap">{composer}</div>}</section></div>;
}

function PrototypeSwitcher({ variant, change }: { variant: Variant; change: (variant: Variant) => void }) {
  const cycle = (offset: number) => change(keys[(keys.indexOf(variant) + offset + keys.length) % keys.length]);
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !(e.target instanceof Element) || e.target.closest('input, textarea, select, [contenteditable], dialog')) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); cycle(e.key === 'ArrowLeft' ? -1 : 1); }
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  });
  return <nav className="ap-switcher" aria-label="Prototype variants"><button aria-label="Previous variant" onClick={() => cycle(-1)}><ArrowLeft size={16} /></button><span aria-live="polite">{variant} · {variants[variant]}</span><button aria-label="Next variant" onClick={() => cycle(1)}><ArrowRight size={16} /></button></nav>;
}

export function AssistantPrototype({ docked = false, onClose, attachmentRef, inputRef }: { docked?: boolean; onClose?: () => void; attachmentRef?: Ref<(item: DockAttachment) => void>; inputRef?: RefObject<HTMLTextAreaElement | null> } = {}) {
  const standaloneInput = useRef<HTMLTextAreaElement>(null);
  const [variant, setVariant] = useState(() => docked ? 'A' : variantFromUrl());
  const [list, setList] = useState(() => [makeSession(1, 'orca', 3), makeSession(2, 'router', 0)]);
  const [selected, setSelected] = useState(1);
  const [picked, setPicked] = useState<typeof sections[number]>();
  const [jump, setJump] = useState<{ target: 'review' | 'outcome' }>();
  const reviewRegion = useRef<HTMLDivElement>(null);
  const outcomeRegion = useRef<HTMLDivElement>(null);
  const settings = useRef<HTMLDialogElement>(null);
  const create = useRef<HTMLDialogElement>(null);
  const s = list.find(session => session.id === selected)!;
  // ponytail: keep dropped references in the fixture draft until real Sessions own attachments.
  useImperativeHandle(attachmentRef, () => item => {
    setList(prev => prev.map(session => {
      if (session.id !== selected || session.attachments.length >= workspaceAttachmentLimit || session.attachments.some(entry => dockAttachmentKey(entry) === dockAttachmentKey(item))) return session;
      return {...session, attachments: [...session.attachments, item]};
    }));
  }, [selected]);
  const d = incidents[s.incident];
  const step = s.disconnectedAt ?? s.step;
  const items = [...d.evidence.slice(0, Math.min(step, 3)), ...(step >= 5 ? [d.apply] : []), ...d.checks.slice(0, Math.max(0, step - 5))];
  const update = (p: Partial<Session>) => setList(prev => prev.map(session => session.id === selected ? {...session, ...p} : session));

  // ponytail: per-session fixture timers stand in for independent runtimes; no transport or persistence.
  useEffect(() => {
    const timers = list.filter(isRunning).map(({id, step: expected}) => window.setTimeout(() => setList(prev => prev.map(session => session.id === id && session.step === expected && isRunning(session) ? {...session, step: expected + 1} : session)), 2600));
    return () => timers.forEach(clearTimeout);
  }, [list.map(session => `${session.id}:${session.step}:${session.stopped ?? false}`).join(',')]);
  useEffect(() => {
    if (!jump) return;
    const node = (jump.target === 'review' ? reviewRegion : outcomeRegion).current;
    node?.scrollIntoView({block: 'nearest'});
    node?.focus({preventScroll: true});
  }, [jump]);
  const jumpTo = (target: 'review' | 'outcome') => {
    setPicked(target === 'review' ? 'Decision' : 'Verification');
    setJump({target});
  };
  const canStop = s.disconnectedAt === undefined && (isRunning(s) || (s.step === 3 && !s.stopped && !s.decision));
  const stop = () => update({stopped: true, notice: 'Goal cancelled. Unexecuted approval invalidated; completed changes are not undone.'});
  const change = (next: Variant) => { const url = new URL(location.href); url.searchParams.set('variant', next); history.replaceState(null, '', url); setVariant(next); setPicked(undefined); };
  const select = (id: number) => { setSelected(id); setPicked(undefined); };
  const add = (incident: Incident) => { const id = list.length + 1; setList([...list, makeSession(id, incident)]); select(id); create.current?.close(); };
  const runtime = <button type="button" className="ap-button ap-runtime" onClick={() => settings.current?.showModal()} aria-label={`Session settings: ${s.agent}, ${s.model}, ${s.effort}, Protected, ${s.execution}`} title="Session settings"><Settings2 size={15} />{s.agent}<span>{s.model} · {s.effort}</span></button>;
  const view: View = {docked, s, step, items, picked, setPicked, sessionList: <SessionList list={list} selected={selected} select={select} newSession={() => create.current?.showModal()} />, review: step >= 3 ? <div ref={reviewRegion} tabIndex={-1}><Review s={{...s, step}} update={p => { update(p); if (p.step === 4) setPicked(undefined); }} /></div> : null, outcome: step >= 7 || s.stopped || s.decision === 'rejected' ? <div ref={outcomeRegion} tabIndex={-1}><Outcome s={{...s, step}} /></div> : null, composer: <Composer s={s} update={update} message={inputRef ?? standaloneInput} docked={docked} onStop={docked && canStop ? stop : undefined} runtime={docked ? runtime : undefined} />, start: step < 0 && !s.stopped ? <div className="ap-start"><p>Run a synthetic diagnosis. No commands leave this page.</p><button className="ap-button ap-primary" onClick={() => update({step: 0})}>Start diagnosis <ArrowRight size={15} /></button></div> : null};
  const dockStatus = <div className="ap-context ap-dock-status"><Status s={s} />{step === 3 && !s.decision && !s.stopped && s.disconnectedAt === undefined ? <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpTo('review')}>Review change <ArrowRight size={14} /></button> : view.outcome ? <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpTo('outcome')}>View outcome <ArrowRight size={14} /></button> : <span className="ap-current" role="status">{currentAction(s, step)}</span>}{s.disconnectedAt !== undefined && <button className="ap-button ap-primary" onClick={() => update({disconnectedAt: undefined, notice: `Reconnected. ${s.step === step ? 'No missed activity.' : `${s.step - step} fixture updates reconciled.`} No commands replayed.`})}><Link2 size={14} />Reconnect</button>}{s.notice && <span className="ap-notice" role="status">{s.notice}</span>}{s.notice && <button className="ap-icon" aria-label="Dismiss notice" onClick={() => update({notice: undefined})}><X size={15} /></button>}</div>;
  const controls = docked ? dockStatus : <>{/* Same session controls; A anchors them to the chat pane. */}
    <header className="ap-session-header"><div className="ap-session-name"><h1>{d.title}</h1><Status s={s} /></div><div className="ap-session-controls">{!docked && runtime}{s.disconnectedAt !== undefined ? <button className="ap-button ap-primary" onClick={() => update({disconnectedAt: undefined, notice: `Reconnected. ${s.step === step ? 'No missed activity.' : `${s.step - step} fixture updates reconciled.`} No commands replayed.`})}><Link2 size={14} />Reconnect</button> : !docked && <button className="ap-button" disabled={!canStop} onClick={stop}><Square size={12} />Stop</button>}</div></header>
    <div className="ap-context"><span><strong>Protected</strong><span className="ap-context-divider" />{s.execution}</span><span className="ap-current" role="status"><Radio size={14} />{currentAction(s, step)}</span>{step === 3 && !s.decision && !s.stopped && s.disconnectedAt === undefined && <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpTo('review')}>Review change <ArrowRight size={14} /></button>}{view.outcome && <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpTo('outcome')}>View outcome <ArrowRight size={14} /></button>}{s.notice && <span className="ap-notice" role="status">{s.notice}</span>}{s.notice && <button className="ap-icon" aria-label="Dismiss notice" onClick={() => update({notice: undefined})}><X size={15} /></button>}</div>
  </>;
  return <div className={`ap-shell ap-${variant.toLowerCase()}${docked ? ' ap-docked' : ''}`}>
    {docked ? <header className="ap-dock-header"><h2>Assistant</h2><span>Preview</span><button type="button" className="ap-icon" aria-label="New session" title="New session" onClick={() => create.current?.showModal()}><Plus size={17} /></button><button type="button" className="ap-icon" aria-label="Close assistant" title="Close assistant" onClick={onClose}><X size={17} /></button></header> : <header className="ap-top"><a href="?" className="ap-brand" aria-label="DotCode Library"><span className="brand-mark" aria-hidden="true"><span/><span/><span/><span/></span>DotCode</a><nav aria-label="Workspace"><span aria-current="page">Assistant</span>{['Library', 'Services', 'Models', 'Unmanaged'].map(name => <a href={`?#${name.toLowerCase()}`} key={name}>{name}</a>)}</nav><div className="ap-fixture"><FlaskConical size={14} />Synthetic preview</div></header>}
    <div className="ap-workspace">{variant !== 'A' && controls}
    {variant === 'A' ? <ConversationVariant key={s.id} {...view} controls={controls} /> : variant === 'B' ? <RunLogVariant key={s.id} {...view} /> : <CaseFileVariant key={s.id} {...view} />}</div>
    {!docked && <PrototypeSwitcher variant={variant} change={change} />}
    <dialog className="ap-dialog ap-settings" ref={settings} aria-labelledby="ap-settings-title"><header><div><h2 id="ap-settings-title">Session settings</h2><small>Applies to this session only · fixture choices</small></div><button className="ap-icon" aria-label="Close settings" onClick={() => settings.current?.close()}><X size={18} /></button></header>
      <div className="ap-dialog-body">
        <fieldset className="ap-choice-group"><legend>Agent</legend><div className="ap-segment">{(Object.keys(runtimes) as Agent[]).map(agent => <label key={agent}><input type="radio" name="ap-agent" checked={s.agent === agent} onChange={() => update({agent, model: runtimes[agent][0]})} /><Bot size={15} />{agent}</label>)}</div></fieldset>
        <fieldset className="ap-choice-group"><legend>Model</legend><div className="ap-options">{runtimes[s.agent].map(model => <SettingOption key={model} name="ap-model" checked={s.model === model} onChange={() => update({model})} icon={<Sparkles size={15} />} title={model} />)}<SettingOption name="ap-model" disabled icon={<Cpu size={15} />} title="Local model" note="No connection" /></div></fieldset>
        <fieldset className="ap-choice-group"><legend>Effort</legend><div className="ap-segment">{['Low', 'Medium', 'High'].map(effort => <label key={effort}><input type="radio" name="ap-effort" checked={s.effort === effort} onChange={() => update({effort})} />{effort}</label>)}<label title="Unsupported by this runtime"><input type="radio" name="ap-effort" disabled />Max</label></div></fieldset>
        <fieldset className="ap-choice-group" disabled={s.decision === 'approved' && s.step < 7 && !s.stopped}><legend>Changes</legend><div className="ap-options">
          <SettingOption name="ap-exec" checked={s.execution === 'Ask before changes'} onChange={() => update({execution: 'Ask before changes'})} icon={<ShieldCheck size={15} />} title="Ask before changes" note="You approve each change" />
          <SettingOption name="ap-exec" checked={s.execution === 'Read only'} onChange={() => update({execution: 'Read only'})} icon={<Eye size={15} />} title="Read only" note="Diagnose without changing the machine" />
          <SettingOption name="ap-exec" disabled icon={<Zap size={15} />} title="Auto" note="Not verified" />
        </div></fieldset>
        <fieldset className="ap-choice-group"><legend>Data access</legend><div className="ap-options">
          <SettingOption name="ap-data" checked onChange={() => {}} icon={<Lock size={15} />} title="Protected" note="Only filtered evidence is shown or shared" />
          <SettingOption name="ap-data" disabled icon={<LockOpen size={15} />} title="Native" note="No verified disclosure controls" />
        </div></fieldset>
      </div>
      <footer><button className="ap-button ap-quiet" disabled={s.disconnectedAt !== undefined} onClick={() => {update({disconnectedAt: s.step, notice: undefined}); settings.current?.close();}}><Clock3 size={15} />Simulate disconnect</button><button className="ap-button ap-primary" onClick={() => settings.current?.close()}>Done</button></footer>
    </dialog>
    <dialog className="ap-dialog" ref={create} aria-labelledby="ap-new-title"><header><h2 id="ap-new-title">New fixture session</h2><button className="ap-icon" aria-label="Close new session" onClick={() => create.current?.close()}><X size={18} /></button></header><div className="ap-dialog-body"><p>Choose an incident. Other sessions keep their progress.</p>{(Object.keys(incidents) as Incident[]).map(incident => <button key={incident} className="ap-fixture-option" onClick={() => add(incident)}><span><strong>{incidents[incident].title}</strong><small>{incidents[incident].kind}</small></span><ChevronRight size={17} /></button>)}</div></dialog>
  </div>;
}
