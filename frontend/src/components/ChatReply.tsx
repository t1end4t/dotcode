import React, { useState } from "react";
import { Check, ChevronRight, Circle, CircleX, Copy, LoaderCircle } from "lucide-react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

const labels = {
  search: "Search GitHub", repo_info: "Read repository details", detect: "Check available install methods",
  list_components: "Read installed Components", list_models: "Read local Models", service_status: "Check service status",
  list_unmanaged: "Check unmanaged installations", existing_service_status: "Check existing user service",
  plan: "Prepare a Plan for review", plan_status: "Check Plan status",
};
export type Activity = { id: number; tool: keyof typeof labels; state: "running" | "done" | "failed" };

export function ChatActivity({ steps, status }: { steps: Activity[]; status?: string }) {
  if (!steps.length) return status ? <p className="chat-progress" role="status"><LoaderCircle size={14} aria-hidden="true" />{status}</p> : null;
  const running = steps.filter(step => step.state === "running").at(-1);
  const failures = steps.filter(step => step.state === "failed");
  return <div className="chat-activity">
    {failures.length > 0 && <p className="chat-error"><CircleX size={14} aria-hidden="true" />{labels[failures.at(-1)!.tool] ?? "Tool action"} · Failed{failures.length > 1 && ` (${failures.length} failed steps)`}</p>}
    <details>
      <summary><ChevronRight size={14} aria-hidden="true" /><span role={status ? "status" : undefined}>{status
        ? running ? `${labels[running.tool] ?? "Tool action"}…` : status
        : `Activity · ${steps.length} ${steps.length === 1 ? "step" : "steps"}`}</span></summary>
      <ul>{steps.map(step => <li key={step.id}>
        {step.state === "running" ? <Circle size={14} aria-hidden="true" /> : step.state === "done" ? <Check size={14} aria-hidden="true" /> : <CircleX size={14} aria-hidden="true" />}
        <span>{labels[step.tool] ?? "Tool action"}</span><small>{step.state === "running" ? status ? "Running" : "Interrupted" : step.state === "done" ? "Done" : "Failed"}</small>
      </li>)}</ul>
    </details>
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
