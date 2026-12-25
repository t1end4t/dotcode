import React, { useState, type ReactNode } from "react";
import { Check, ChevronDown, Circle, CircleAlert, CircleX, Copy, FileText, LoaderCircle, Terminal, Wrench } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const labels = {
  search: "Search GitHub", repo_info: "Read repository details", detect: "Check available install methods",
  list_components: "Read installed Components", list_models: "Read local Models", service_status: "Check service status",
  list_unmanaged: "Check unmanaged installations", existing_service_status: "Check existing user service",
  plan: "Prepare a Plan for review", plan_status: "Check Plan status",
};
export type Activity = { id: number; tool?: keyof typeof labels; kind?: "command" | "file" | "read" | "search"; title?: string; note?: string;
  approved?: boolean; state: "running" | "done" | "failed" | "declined"; output?: string; diff?: string };
export type PlanStep = { step: string; status: "pending" | "inProgress" | "completed" };

const fileName = (paths = "") => paths.split(", ").map(file => file.split("/").at(-1)).join(", ");
const stepLabel = (step: Activity) => step.tool ? labels[step.tool] ?? "Tool action"
  : step.kind === "file" ? `Edit ${fileName(step.title)}` : step.kind === "read" ? `Read ${fileName(step.title)}` : step.kind === "search" ? `Search ${step.title}`
  : step.kind === "command" ? step.title || "Run command" : "Tool action";
// What a finished step established; "verified" is reserved for checking the goal itself (#116).
const doneLabel = { read: "Read", search: "Found", file: "Applied", command: "Ran" };
const stateLabel = (step: Activity) => step.state === "done" ? step.kind ? doneLabel[step.kind] : "Done"
  : { running: "Running", failed: "Failed", declined: "Declined" }[step.state];
// The one-line current action for the status line: the newest running step.
export const currentAction = (steps: Activity[] = []) => {
  const step = steps.filter(entry => entry.state === "running").at(-1);
  return step && { label: stepLabel(step), applying: step.approved && (step.kind === "file" || step.kind === "command") };
};

// Unified diff with added and removed lines marked; file headers stay plain.
export function Diff({ text }: { text: string }) {
  return <pre className="chat-diff" tabIndex={0} aria-label="Changes">{text.split("\n").map((line, index) =>
    <span key={index} data-line={/^\+(?!\+\+)/.test(line) ? "add" : /^-(?!--)/.test(line) ? "remove" : undefined}>{line}{"\n"}</span>)}</pre>;
}

export function ChatPlan({ plan, live = false }: { plan: PlanStep[]; live?: boolean }) {
  if (!plan.length) return null;
  return <ol className="chat-plan-steps" aria-label="Codex plan">{plan.map((entry, index) => <li key={index} data-status={entry.status}>
    {entry.status === "completed" ? <Check size={14} aria-hidden="true" /> : <Circle size={14} aria-hidden="true" />}
    <span className={live && entry.status === "inProgress" ? "chat-shimmer" : undefined}>{entry.step}</span></li>)}</ol>;
}

// Conversation A uses the same disclosure in its prototype and live transcript.
export function StepGroup({ count, failed, children, expanded = false }: {
  count: number; failed: number; children: ReactNode; expanded?: boolean;
}) {
  return <details className="ap-steps" open={expanded || undefined}>
    <summary><Wrench size={14} aria-hidden="true" />
      <span>{count} {count === 1 ? "step" : "steps"}{failed > 0 && <small> · {failed} failed</small>}</span>
      <ChevronDown className="ap-chevron" size={14} aria-hidden="true" />
    </summary>
    <div className="ap-step-list">{children}</div>
  </details>;
}

export function ChatActivity({ steps, status, paused }: { steps: Activity[]; status?: string; paused?: string }) {
  const live = !!status && paused !== "Disconnected";
  const progress = live && <p className="chat-progress" role="status"><LoaderCircle size={15} className="chat-spinner" aria-hidden="true" /><span className="chat-shimmer">{paused ?? status}</span></p>;
  if (!steps.length) return progress || null;
  return <div className="chat-activity">
    <StepGroup count={steps.length} failed={steps.filter(step => step.state === "failed").length}
      expanded={live}>
      {steps.map(step => {
        const { state, kind, title, diff, output } = step;
        const Icon = state === "failed" ? CircleAlert : state === "declined" ? CircleX : state === "running" ? Circle
          : kind === "command" ? Terminal : kind === "file" ? FileText : Check;
        const label = state === "running" ? paused ?? (status ? "Running" : "Interrupted") : stateLabel(step);
        const detail = kind === "command" && title || diff || output || step.note;
        const active = live && state === "running";
        const row = <><Icon size={15} aria-hidden="true" /><span className={active ? "chat-shimmer" : undefined}>{stepLabel(step)}{active && !paused ? "…" : ""}</span><small>{label}</small>
          {detail && <ChevronDown className="ap-chevron" size={15} aria-hidden="true" />}</>;
        const className = `ap-step ${state}`;
        return detail ? <details key={step.id} className={className}><summary>{row}</summary>
          {step.note && <p>{step.note}</p>}
          {kind === "command" && title && <pre className="ap-step-command" tabIndex={0}>{title}</pre>}
          {diff && <Diff text={diff} />}{output && <pre className="ap-step-output" tabIndex={0}>{output}</pre>}
        </details> : <div key={step.id} className={className}><div className="ap-step-row">{row}</div></div>;
      })}
    </StepGroup>
    {progress}
  </div>;
}

export function CopyText({ text, label }: { text: string; label: string }) {
  const [feedback, setFeedback] = useState("");
  return <button type="button" className="chat-copy" onClick={async () => {
    try { await navigator.clipboard.writeText(text); setFeedback("Copied"); }
    catch { setFeedback("Copy failed"); }
  }}><Copy size={14} aria-hidden="true" /><span aria-live="polite">{feedback || label}</span></button>;
}

export function ChatReply({ text }: { text: string }) {
  return <div className="chat-prose"><Markdown remarkPlugins={[remarkGfm]} skipHtml
    disallowedElements={["img"]}
    urlTransform={url => /^https?:\/\//i.test(url) ? url : ""}
    components={{
      a: ({ href, children }) => href ? <a href={href} target="_blank" rel="noreferrer">{children}</a> : <>{children}</>,
      table: ({ children }) => <div className="chat-table" tabIndex={0} role="region" aria-label="Response table"><table>{children}</table></div>,
      pre: ({ node, children }) => {
        const code = node?.children[0];
        if (code?.type !== "element" || code.tagName !== "code") return <pre>{children}</pre>;
        const language = String(code.properties.className ?? "").match(/language-([\w+#.-]+)/)?.[1];
        const value = code.children.map(child => child.type === "text" ? child.value : "").join("");
        const block = <div className="chat-code"><div><span>{language || "Code"}</span><CopyText text={value} label="Copy code" /></div>
          <pre tabIndex={0} aria-label={language ? `${language} code` : "Code block"}>{children}</pre></div>;
        return language === "diff" ? <details className="chat-evidence"><summary>View diff</summary>{block}</details> : block;
      },
    }}>{text}</Markdown></div>;
}
