// The app uses the Library UI with persisted Cards; standalone prototype mode keeps its fixtures.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { ArrowRight, ArrowUp, ArrowUpRight, BookOpen, Check, ChevronDown, CircleAlert, CircleCheck, Download, FileText, Github, HardDrive, History, Library, Server, Cpu, MessageSquare, Monitor, PanelRightClose, PanelRightOpen, Plus, Search, Settings, Square, SquarePen, Star, Terminal, Trash2, Upload, X, Zap } from "lucide-react";
import "./index.css";
import { readApiJson, useCatalog } from "./useCatalog";
import { InstallerControls, Models, Services, displayVersion, installationState, primaryReceipt, type InstallKind } from "./installer";
import { PreviewServices, ModelWorkspace, Unmanaged, WorkspaceDialog, sampleServices, sampleModels, type MigrationDraft } from "./components/LocalWorkspace";
import { attachmentKey, attachmentKinds, workspaceAttachmentLimit, workspaceDrop, type WorkspaceAttachment } from "./workspaceAttachment";
import { readSetup, writeSetup, setupFileLimit, type SetupEntry } from "./setup";
import { AttachRepoButton, GitHubSearch, repoDrag, repoDrop, repoKey } from "./components/GitHubSearch";
import { AssistantPrototype, type DockAttachment } from "./components/AssistantPrototype";
import { ChatActivity, ChatReply, CopyText, type Activity } from "./components/ChatReply";
import { chatHistoryKey, chatTitle, newChat, readChatHistory, writeChatHistory, type ChatHistory, type ChatReference, type Choice, type Message } from "./chatHistory";
import { GitHubSettings } from "./components/GitHubSettings";
import { attachToChat, chatScope, updateChatScope } from "./chatScope";
import type { ManageableItem } from "./data/items";

type Card = {
  name: string; repo: string; kind?: ManageableItem["kind"]; referenceBadge?: "Hook" | "Library";
  description: string; backend: string; version: string; state: "available" | "enabled" | "disabled" | "unmanaged" | "conflict";
  avatar?: string; language?: string;
  source?: ManageableItem;
};
type GitHubRepo = { repo: string; name: string; description: string; avatar?: string; language?: string };
type Action = "install" | "enable" | "disable" | "uninstall";
const initialCards: Card[] = [
  {
    "name": "ripgrep",
    "kind": "cli",
    "backend": "nix",
    "version": "14.1.1",
    "state": "enabled",
    "repo": "BurntSushi/ripgrep",
    "description": "ripgrep recursively searches directories for a regex pattern while respecting your gitignore",
    "avatar": "https://avatars.githubusercontent.com/u/456674?v=4",
    "language": "Rust"
  },
  {
    "name": "Zed",
    "kind": "desktop-app",
    "backend": "appimage",
    "version": "0.161.2",
    "state": "enabled",
    "repo": "zed-industries/zed",
    "description": "Code at the speed of thought – Zed is a high-performance, multiplayer code editor from the creators of Atom and Tree-sitter.",
    "avatar": "https://avatars.githubusercontent.com/u/79345384?v=4",
    "language": "Rust"
  },
  {
    "name": "Taste Skill",
    "kind": "skill",
    "backend": "files",
    "version": "a31c8ef",
    "state": "enabled",
    "repo": "Leonxlnx/taste-skill",
    "description": "Agent skills that give coding agents taste: art direction, reference images and a browser check instead of generic AI pages",
    "avatar": "https://avatars.githubusercontent.com/u/219127460?v=4",
    "language": "JavaScript"
  },
  {
    "name": "Context7",
    "kind": "mcp",
    "backend": "mise",
    "version": "1.0.0",
    "state": "disabled",
    "repo": "upstash/context7",
    "description": "Context7 Platform -- Up-to-date docs for AI agents",
    "avatar": "https://avatars.githubusercontent.com/u/74989412?v=4",
    "language": "TypeScript"
  },
  {
    "name": "llama.cpp",
    "kind": "cli",
    "backend": "nix",
    "version": "b4120",
    "state": "enabled",
    "repo": "ggml-org/llama.cpp",
    "description": "LLM inference in C/C++",
    "avatar": "https://avatars.githubusercontent.com/u/134263123?v=4",
    "language": "C++"
  },
  {
    "name": "Skills Manager",
    "kind": "desktop-app",
    "backend": "appimage",
    "version": "0.2.0",
    "state": "available",
    "repo": "xingkongliang/skills-manager",
    "description": "A lightweight desktop app to manage, sync, and organize AI agent skills across 50+ coding tools — Claude Code, Codex, Cursor, Copilot, Gemini CLI, and more.",
    "avatar": "https://avatars.githubusercontent.com/u/8827798?v=4",
    "language": "Rust"
  },
  { name: "Caddy", kind: "cli", backend: "nix", version: "2.10.0", state: "enabled", repo: "caddyserver/caddy", description: "Web server and reverse proxy.", language: "Go" }
];
function searchSampleRepositories(query: string) {
  const input = query.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/i, "").toLowerCase();
  if (!input || input.includes("://")) throw new Error("Enter a repository name or a GitHub URL.");
  return [...initialCards, { name: "bat", repo: "sharkdp/bat", description: "A cat clone with syntax highlighting and Git integration.", language: "Rust" }, { name: "Ollama", repo: "ollama/ollama", description: "Run language models locally.", language: "Go" }]
    .filter(card => `${card.repo} ${card.description}`.toLowerCase().includes(input));
}
const stateLabels = { available: "Not installed", enabled: "Installed · Enabled", disabled: "Installed · Disabled", unmanaged: "Installed · Unmanaged", conflict: "Installed · Conflict" };
const kindLabels = { cli: "CLI", "desktop-app": "Desktop app", skill: "Skill", mcp: "MCP", subagent: "Subagent", plugin: "Plugin" };
const icons = { cli: Terminal, "desktop-app": Monitor, skill: BookOpen, mcp: MessageSquare, subagent: MessageSquare, plugin: BookOpen };
// Workspace navigation. Existing /#plan-… links open review in the Assistant.
const workspaceViews = [["library", "Library"], ["services", "Services"], ["models", "Models"], ["unmanaged", "Unmanaged"]] as const;
const actionLabels = { install: "Install", enable: "Enable", disable: "Disable", uninstall: "Uninstall" };
const repoLabel = (url: string) => url.slice("https://github.com/".length).replace(/\/$/, "").replace(/\.git$/i, "");
type PlanComponent = { componentId: string; description: string; version: string };
type Plan = { id: string; action: string; expiresAt: number; description: string } &
  (PlanComponent | { components: PlanComponent[] } | { action: 'add-to-library'; version?: never } | { action: 'terminal'; command: string; cwd: string; version?: never });
type ChatRequest = { message: string; githubUrls?: string[]; installCardId?: string; workspace?: Pick<WorkspaceAttachment, 'id' | 'kind'>[] };
type ChatAnswer = { reply: string; choices?: Choice[]; plans?: Plan[] };
type InstalledComponent = { name: string; version: string; cli?: { backend: string; path: string } };

function ConnectedLibrary() {
  const catalog = useCatalog();
  // ponytail: Assistant is the #112 dock prototype with fixture data until Session backends land (#114/#115).
  return <Prototype catalog={catalog} dockedPreview />;
}

function Prototype({ catalog, dockedPreview = false }: { catalog?: ReturnType<typeof useCatalog>; dockedPreview?: boolean }) {
  const [hash, setHash] = useState(() => window.location.hash);
  const [view, viewLabel] = workspaceViews.find(([id]) => hash === `#${id}`) ?? workspaceViews[0];
  const main = useRef<HTMLElement>(null);
  const [demoCards, setCards] = useState(initialCards);
  const cards: Card[] = catalog ? catalog.items.map<Card>(item => {
    const badges = item.detection?.badges ?? [];
    const primary = primaryReceipt(item.installedComponents);
    const referenceBadge = !item.installed && !item.installedComponents?.length && badges.length === 1 ? badges.find(badge => badge === "Hook" || badge === "Library") : undefined;
    const kind = primary?.kind ?? item.kind ?? (badges.includes("Plugin") ? "plugin" : badges.includes("Skill") ? "skill" : badges.includes("MCP") ? "mcp" : badges.includes("AppImage") ? "desktop-app" : badges.some(badge => ["CLI", "npm CLI", "Nix flake"].includes(badge)) ? "cli" : badges.includes("Subagent") ? "subagent" : undefined);
    return { name: item.name, repo: item.repo, description: item.description, kind: referenceBadge ? undefined : kind, referenceBadge, language: item.primaryLanguage, avatar: item.iconUrl ?? `https://github.com/${encodeURIComponent(item.repo.split('/')[0])}.png?size=80`,
      backend: primary?.recipe.backend ?? (item.receipt ? /nix/i.test(item.receipt.method) ? "nix" : /npm/i.test(item.receipt.method) ? "npm" : item.receipt.method : "—"), version: item.currentVersion ?? "—",
      state: installationState(item), source: item };
  }).sort((a, b) => (a.kind ?? "").localeCompare(b.kind ?? "") || a.name.localeCompare(b.name)) : demoCards;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [status, setStatus] = useState("all");
  const [chatOpen, setChatOpen] = useState(() => matchMedia('(min-width: 801px)').matches);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [initialHistory] = useState(() => {
    try {
      const saved = catalog ? localStorage.getItem(chatHistoryKey) : null;
      return { value: readChatHistory(saved), saved, error: "" };
    } catch {
      return { value: readChatHistory(null), saved: null, error: "Could not load saved chats. Existing browser data was left unchanged." };
    }
  });
  const [chatHistory, setChatHistory] = useState(initialHistory.value);
  const [historyIssue, setHistoryIssue] = useState(initialHistory.error);
  const savedHistory = useRef(initialHistory.saved);
  const lastSavedHistory = useRef(writeChatHistory(initialHistory.value));
  const clearChatDialog = useRef<HTMLDialogElement>(null);
  const historyButton = useRef<HTMLButtonElement>(null);
  const chat = chatHistory.chats.find(entry => entry.id === chatHistory.activeId)!;
  const { contextRepo, scope, draft, messages } = chat;
  const updateChat = (change: (current: typeof chat) => Partial<typeof chat>) =>
    setChatHistory(previous => ({ ...previous, chats: previous.chats.map(entry => entry.id === chat.id ? { ...entry, ...change(entry) } : entry) }));
  const setContextRepo = (contextRepo: string | null) => updateChat(() => ({ contextRepo }));
  const setScope = (change: (previous: typeof scope) => typeof scope) => updateChat(current => ({ scope: change(current.scope) }));
  const setDraft = (draft: string) => updateChat(() => ({ draft }));
  const setMessages = (change: (previous: Message[]) => Message[]) => updateChat(current => ({ messages: change(current.messages) }));
  const { githubUrls: attachments, installCardId, workspace: workspaceAttachments = [] } = scope;
  const setAttachments = (change: (previous: string[]) => string[]) =>
    setScope(previous => updateChatScope(previous, { githubUrls: change(previous.githubUrls) }));
  const didAttachInDiscovery = useRef(false);
  const [pendingPrompt, setPendingPrompt] = useState<Message>();
  const [chatPending, setChatPending] = useState(false);
  const [steps, setSteps] = useState<Activity[]>([]);
  const [chatStatus, setChatStatus] = useState("");
  const chatRequest = useRef<AbortController | null>(null);
  // Follow-up answers after Install stay in that Card's context so the Assistant can finalize the Plan.
  const setInstallCardId = (id: string | null) => setScope(previous => updateChatScope(previous, { installCardId: id }));
  const [plans, setPlans] = useState<Plan[] | null>(catalog ? null : []);
  const [planFeedback, setPlanFeedback] = useState<Record<string, { plan: Plan; notice?: string; error?: string; output?: string }>>({});
  const [decidingPlan, setDecidingPlan] = useState<{ id: string; decision: 'approve' | 'reject' }>();
  const [latestPlanResult, setLatestPlanResult] = useState<string>();
  const planRequest = useRef(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsDialog = useRef<HTMLDialogElement>(null);
  const [previewServices, setPreviewServices] = useState(sampleServices);
  const [previewModels, setPreviewModels] = useState(sampleModels);
  const [migrationDrafts, setMigrationDrafts] = useState<MigrationDraft[]>([]);
  const [setupPreview, setSetupPreview] = useState<SetupEntry[] | null>(null);
  const [importedSetup, setImportedSetup] = useState<SetupEntry[]>(() => {
    if (!catalog) return [];
    try { return readSetup(localStorage.getItem('dotcode_restore_list') ?? ''); } catch { return []; }
  });
  const restoreCount = (count: number, noun: string, plural = `${noun}s`) => `${count} ${count === 1 ? noun : plural}`;
  const [setupError, setSetupError] = useState("");
  const setupRequest = useRef(0);
  const [announcement, setAnnouncement] = useState("");
  const [uninstallRepo, setUninstallRepo] = useState<string | null>(null);
  const removeDialog = useRef<HTMLDialogElement>(null);
  const [removeCard, setRemoveCard] = useState<Card>();
  const [removePending, setRemovePending] = useState(false);
  const [removeError, setRemoveError] = useState('');
  const [repoInput, setRepoInput] = useState("");
  const [repoError, setRepoError] = useState("");
  const [repoInvalid, setRepoInvalid] = useState(false);
  const [discoveryOpen, setDiscoveryOpen] = useState(false);
  const [repoResults, setRepoResults] = useState<GitHubRepo[] | null>(null);
  const uninstallDialog = useRef<HTMLDialogElement>(null);
  const addDialog = useRef<HTMLDialogElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const assistantDock = useRef<HTMLDivElement>(null);
  const [assistantHost] = useState(() => {
    const host = document.createElement("div");
    host.className = "assistant-host";
    return host;
  });
  const chatInput = useRef<HTMLTextAreaElement>(null);
  const attachToDock = useRef<(item: DockAttachment) => void>(null);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const chatLog = useRef<HTMLDivElement>(null);
  const followChat = useRef(true);
  const uninstallTrigger = useRef<HTMLButtonElement | null>(null);
  const context = cards.find(card => card.repo === contextRepo);
  const uninstallCard = cards.find(card => card.repo === uninstallRepo);
  const installed = cards.filter(card => card.state !== "available").length;
  const notInstalled = (card: Card) => card.state === "available" && !card.referenceBadge;
  const visible = cards.filter(card => (kind === "all" || card.kind === kind || (kind === "desktop-app" &&
    (card.source?.installedComponents?.some(receipt => receipt.kind === "desktop-app") || card.source?.detection?.badges.includes("AppImage"))))
    && (status === "all" || (status === "installed" ? card.state !== "available" : notInstalled(card)))
    && `${card.name} ${card.repo} ${card.description}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  useLayoutEffect(() => {
    const onHashChange = () => { setHash(window.location.hash); setAnnouncement(""); };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);
  useLayoutEffect(() => {
    document.title = `DotCode · ${viewLabel}`;
    if (hash && hash !== `#${view}`) return;
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [hash, view, viewLabel]);
  const linkedPlanId = /^#plan-([\w-]+)$/.exec(hash)?.[1];
  const latestReply = messages.filter(message => message.role === "assistant").at(-1);
  const chatPlanIds = new Set(messages.flatMap(message => message.planIds ?? []));
  const savedPlanIds = new Set(chatHistory.chats.flatMap(entry => entry.messages.flatMap(message => message.planIds ?? [])));
  const otherPlanIds = [...new Set([
    ...(plans ?? []).map(plan => plan.id), ...Object.keys(planFeedback),
  ].filter(id => !savedPlanIds.has(id)).concat(linkedPlanId && !chatPlanIds.has(linkedPlanId) ? [linkedPlanId] : []))];
  const visiblePlan = (id: string) => chatPlanIds.has(id) || otherPlanIds.includes(id);
  const awaitingReview = (plans ?? []).filter(plan => visiblePlan(plan.id) && plan.id !== decidingPlan?.id && plan.expiresAt > Date.now() && !planFeedback[plan.id]?.notice);
  const jumpToChat = (id: string) => {
    const target = document.getElementById(id);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'nearest' });
  };
  useEffect(() => {
    if (!linkedPlanId) return;
    setHistoryOpen(false);
    setChatOpen(true);
  }, [linkedPlanId]);
  useEffect(() => {
    if (linkedPlanId && chatOpen && !historyOpen) document.getElementById(`plan-${linkedPlanId}`)?.focus();
  }, [linkedPlanId, chatOpen, historyOpen]);

  const focusComposer = () => chatInput.current?.focus({ preventScroll: true });
  const saveChatHistory = (next: ChatHistory) => {
    if (!catalog) return true;
    try {
      const data = writeChatHistory(next);
      if (data === lastSavedHistory.current) return true;
      // Do not overwrite unreadable history or changes another tab has already saved.
      if (initialHistory.error || localStorage.getItem(chatHistoryKey) !== savedHistory.current) {
        setHistoryIssue(initialHistory.error || "Chat history changed in another tab. Reload before saving more changes.");
        return false;
      }
      localStorage.setItem(chatHistoryKey, data);
      savedHistory.current = lastSavedHistory.current = data;
      setHistoryIssue("");
      return true;
    } catch {
      setHistoryIssue("Could not save chat history in this browser. Changes may be lost on reload.");
      return false;
    }
  };
  useEffect(() => { saveChatHistory(chatHistory); }, [chatHistory]);

  const showChat = (next: ChatHistory) => {
    setChatHistory(next);
    setHistoryOpen(false);
    setSteps([]);
    followChat.current = true;
    requestAnimationFrame(focusComposer);
  };
  const startNewChat = () => {
    if (chatRequest.current) return;
    const next = newChat();
    showChat({ activeId: next.id, chats: [next, ...chatHistory.chats.filter(entry => entry.messages.length || entry.draft.trim())] });
  };
  const clearChat = () => {
    if (chatRequest.current) return;
    const next = newChat();
    const updated = { activeId: next.id, chats: [next, ...chatHistory.chats.filter(entry => entry.id !== chat.id)] };
    if (!saveChatHistory(updated)) return;
    clearChatDialog.current?.close();
    showChat(updated);
  };
  const clearSettings = () => {
    setSettingsOpen(false);
    setupRequest.current++; setSetupPreview(null); setSetupError("");
  };
  const confirmRemove = async () => {
    if (!removeCard || removePending) return;
    setRemovePending(true); setRemoveError('');
    try {
      if (catalog && removeCard.source) await catalog.removeCard(removeCard.source.id);
      else setCards(previous => previous.filter(card => card.repo !== removeCard.repo));
      if (contextRepo === removeCard.repo) { setContextRepo(null); setInstallCardId(null); }
      removeDialog.current?.close();
      addTrigger.current?.focus();
      setAnnouncement(`Removed ${removeCard.name} from Library. Installations were not changed.`);
    } catch (error) { setRemoveError(error instanceof Error ? error.message : 'Could not remove this Card.'); }
    finally { setRemovePending(false); }
  };
  const previewSetup = async (file: File | undefined) => {
    const request = ++setupRequest.current;
    setSetupPreview(null); setSetupError("");
    if (!file) return;
    try {
      if (file.size > setupFileLimit) throw new Error('Choose a setup file smaller than 256 KiB.');
      const entries = readSetup(await file.text());
      if (request === setupRequest.current) setSetupPreview(entries);
    } catch (error) { if (request === setupRequest.current) setSetupError(error instanceof Error ? error.message : 'Could not read this file.'); }
  };
  const saveRestoreList = () => {
    if (!setupPreview) return;
    try {
      if (catalog) localStorage.setItem('dotcode_restore_list', writeSetup(setupPreview));
      setImportedSetup(setupPreview); setSetupPreview(null); setSetupError('');
    } catch { setSetupError('Could not save the restore list in this browser.'); }
  };
  const exportSetup = () => {
    try {
      const entries: SetupEntry[] = catalog ? [...new Set([
        ...catalog.items.map(item => repoKey(item.githubUrl)), ...catalog.receipts.map(receipt => repoKey(receipt.recipe.source.githubUrl)),
      ])].map(url => ({ repo: repoLabel(url), components: catalog.receipts.filter(receipt => repoKey(receipt.recipe.source.githubUrl) === url)
        .map(({ kind, name, version }) => ({ kind, name, version })) })) : demoCards.map(card => {
        const components: SetupEntry['components'] = card.kind && ['enabled', 'disabled'].includes(card.state)
          ? [{ kind: card.kind, name: card.repo.split('/')[1], version: card.version }] : [];
        const cli = card.repo === 'ggml-org/llama.cpp' ? 'llama-server' : card.name.toLowerCase();
        if (card.kind === 'cli' && previewServices.some(service => service.cli === cli)) components.push({ kind: 'service', name: cli });
        return { repo: card.repo, components };
      });
      const url = URL.createObjectURL(new Blob([writeSetup(entries)], { type: 'application/json' }));
      const link = document.createElement('a'); link.href = url; link.download = catalog ? 'dotcode-setup.json' : 'dotcode-setup-preview.json'; link.click();
      setSetupError('');
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (error) { setSetupError(error instanceof Error ? error.message : 'Could not export setup.'); }
  };
  useLayoutEffect(() => {
    const dialog = addDialog.current!;
    // Move the same Assistant DOM into the modal. showModal() makes everything outside it inert.
    const parent = discoveryOpen && chatOpen ? dialog : assistantDock.current;
    const moved = assistantHost.parentElement !== parent;
    if (moved) parent?.append(assistantHost);
    if (discoveryOpen) {
      const opening = !dialog.open;
      if (opening) dialog.showModal();
      if (opening || (moved && !chatOpen)) {
        (dialog.querySelector<HTMLInputElement>('input[type="search"]:enabled') ?? dialog.querySelector<HTMLButtonElement>("header button"))?.focus();
      }
    } else if (dialog.open) {
      dialog.close();
      if (didAttachInDiscovery.current && chatOpen) focusComposer();
      else addTrigger.current?.focus();
      didAttachInDiscovery.current = false;
    }
  }, [assistantHost, chatOpen, discoveryOpen]);
  useEffect(() => { if (chatOpen && !addDialog.current?.open && !chatLog.current?.contains(document.activeElement)) focusComposer(); }, [chatOpen]);
  useLayoutEffect(() => {
    const log = chatLog.current;
    if (chatOpen && log && followChat.current) log.scrollTop = log.scrollHeight;
  }, [chatOpen, chat.id, messages, steps, chatPending, chatStatus, historyOpen]);
  useEffect(() => { if (uninstallRepo) uninstallDialog.current?.showModal(); }, [uninstallRepo]);
  const loadPlans = async () => {
    const request = ++planRequest.current;
    try {
      const { plans } = await readApiJson(await fetch("/api/installer/plans"));
      if (request === planRequest.current) setPlans(plans);
    } catch { /* Keep the last server snapshot; a decision still requires server validation. */ }
  };
  useEffect(() => {
    if (!catalog) return;
    void loadPlans();
    // Plan links from Codex CLI or Claude Code arrive as hash changes; other MCP Plans show up on focus or the next poll.
    // ponytail: 15 s polling; switch to server-sent events if Plans need to appear instantly.
    const poll = window.setInterval(() => { if (!document.hidden) void loadPlans(); }, 15000);
    for (const event of ["hashchange", "focus"]) window.addEventListener(event, loadPlans);
    return () => { window.clearInterval(poll); for (const event of ["hashchange", "focus"]) window.removeEventListener(event, loadPlans); };
  }, []);

  const act = (card: Card, action: Action) => {
    const nextState = action === "uninstall" ? "available" : action === "disable" ? "disabled" : "enabled";
    setCards(previous => previous.map(entry => entry.repo === card.repo ? { ...entry, state: nextState } : entry));
    const text = `${actionLabels[action]} ${card.name}: ${stateLabels[nextState]}.`;
    setAnnouncement(`${text} (Simulated)`);
    return text;
  };
  const attachRepo = (url: string) => {
    if (!/^https:\/\/github\.com\/[a-z\d-]{1,39}\/[\w.-]{1,100}\/?$/i.test(url)) return;
    const key = repoKey(url);
    if (['', '.', '..'].includes(key.split('/').at(-1) ?? '')) return;
    if (dockedPreview) attachToDock.current?.({ kind: 'repository', id: key, label: repoLabel(url) });
    else {
      setScope(previous => attachToChat(previous, url));
      setHistoryOpen(false);
      setContextRepo(null);
    }
    setChatOpen(true);
    if (addDialog.current?.open) didAttachInDiscovery.current = true;
    else if (chatOpen) focusComposer();
  };
  const attachWorkspace = (item: WorkspaceAttachment) => {
    if (catalog && !['service', 'model', 'unmanaged'].includes(item.kind)) return;
    if (dockedPreview) {
      attachToDock.current?.(item);
      setChatOpen(true);
      if (chatOpen) focusComposer();
      return;
    }
    const attached = workspaceAttachments.some(entry => attachmentKey(entry) === attachmentKey(item));
    if (!attached && workspaceAttachments.length >= workspaceAttachmentLimit) { setAnnouncement(`Attach up to ${workspaceAttachmentLimit} workspace items at a time.`); return; }
    setScope(previous => updateChatScope(previous, { workspace: attached ? previous.workspace : [...(previous.workspace ?? []), item], installCardId: null }));
    setContextRepo(null);
    setHistoryOpen(false);
    setChatOpen(true);
    if (chatOpen) focusComposer();
  };
  const prepareMigration = (item: WorkspaceAttachment, source: string) => {
    if (chatRequest.current) return;
    const next = newChat();
    next.scope = { ...next.scope, workspace: [item], githubUrls: /^https:\/\/github\.com\//i.test(source) ? [source] : [] };
    next.draft = `Help me prepare a migration for the attached ${item.label} installation using ${source}. Check compatibility, conflicts, verification, and rollback. Keep the original installation unchanged.`;
    setChatOpen(true);
    showChat({ activeId: next.id, chats: [next, ...chatHistory.chats.filter(entry => entry.messages.length || entry.draft.trim())] });
  };
  const assistantDrop = workspaceDrop(attachWorkspace, repoDrop(attachRepo));
  const closeChat = () => { setHistoryOpen(false); setChatOpen(false); chatToggle.current?.focus(); };
  const requestUninstall = (card: Card, trigger: HTMLButtonElement) => { uninstallTrigger.current = trigger; setUninstallRepo(card.repo); };
  const closeUninstall = () => { uninstallDialog.current?.close(); setUninstallRepo(null); if (uninstallTrigger.current?.isConnected) uninstallTrigger.current.focus(); else chatToggle.current?.focus(); };
  const submitChat = async (event: React.FormEvent) => {
    event.preventDefault();
    const message = draft.trim();
    if (!message || chatRequest.current) return;
    const user = userMessage(message);
    if (!catalog) {
      const migration = /\b(migrate|migration|unmanaged|9router)\b/i.test(message);
      const review = /\b(review|installed|inventory)\b/i.test(message);
      if (migration) {
        const id = crypto.randomUUID();
        setPlans(previous => [...(previous ?? []), { id, action: 'migration', expiresAt: Date.now() + 3_600_000, componentId: id, description: 'Review migration for 9router. Confirm a replacement source in Unmanaged before switching.', version: '' }]);
        setMessages(previous => [...previous, user, { role: 'assistant', text: 'I prepared a migration review. The existing service stays untouched.', planIds: [id] }]);
      } else setMessages(previous => [...previous, user, { role: 'assistant', text: review ? `${installed} repositories with installed tools, ${previewServices.length} configured services, and ${previewModels.length} model files in this sample workspace.` : 'No AI provider is connected in this preview. Try reviewing installed tools or planning a migration.' }]);
      setDraft("");
      return;
    }
    setDraft("");
    if (!(await sendChat(user, followUp(message)))) setDraft(draft);
  };
  const activeScope = installCardId ? { installCardId } : { githubUrls: attachments,
    ...(workspaceAttachments.length && { workspace: workspaceAttachments.map(({ kind, id }) => ({ kind, id })) }) };
  const references: ChatReference[] = installCardId
    ? contextRepo ? [{ kind: "install", label: contextRepo }] : []
    : [...attachments.map<ChatReference>(url => ({ kind: "repository", label: repoLabel(url) })),
      ...workspaceAttachments.map(({ kind, label }) => ({ kind, label }))];
  const userMessage = (text: string): Message => ({ role: "user", text, references });
  const followUp = (message: string) => ({ message, ...activeScope });
  // A choice is the same as typing its label: it continues the conversation and never approves a Plan.
  const answerChoice = (choice: Choice) => {
    if (chatPending) return;
    void sendChat(userMessage(choice.label), followUp(choice.label));
  };
  const sendChat = async (user: Message, request: ChatRequest, choiceGeneration = scope.choiceGeneration) => {
    if (chatRequest.current) return false;
    const controller = chatRequest.current = new AbortController();
    const turnSteps = new Map<number, Activity>();
    const scopeKey = chatScope(request);
    followChat.current = true;
    setSteps([]);
    setChatStatus(request.installCardId ? "Preparing the Install request…" : "Starting Codex…");
    setChatPending(true);
    setPendingPrompt(user);
    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST", headers: { "content-type": "application/json", accept: "application/x-ndjson" }, signal: controller.signal,
        body: JSON.stringify({ ...request,
          history: messages.filter(message => message.scope === scopeKey).slice(-8).map(({ role, text }) => ({ role, text: text.slice(0, 4000) })) }),
      });
      let answer: ChatAnswer | undefined;
      if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("application/x-ndjson")) {
        answer = await readApiJson(response);
      } else {
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let line = "";
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            const lines = (line + value).split("\n");
            line = lines.pop()!;
            for (const text of lines) {
              let event;
              try { event = JSON.parse(text); }
              catch { throw new Error("The response was interrupted. Try again."); }
              if (event.type === "error") throw new Error(event.error);
              if (event.type === "ready") setChatStatus("Working on your request…");
              if (event.type === "activity") {
                turnSteps.set(event.id, event);
                setSteps([...turnSteps.values()]);
              }
              if (event.type === "answer") answer = event;
            }
          }
        } finally { await reader.cancel(); }
      }
      const { reply, choices = [], plans: proposed = [] } = answer ?? {};
      if (typeof reply !== "string" || !reply.trim()) throw new Error("The answer was interrupted. Try again.");
      setMessages(previous => [...previous, { ...user, scope: scopeKey }, { role: "assistant", text: reply, choices, scope: scopeKey, choiceGeneration,
        planIds: proposed.map(plan => plan.id), steps: [...turnSteps.values()] }]);
      if (proposed.length) {
        ++planRequest.current;
        const ids = new Set(proposed.map(plan => plan.id));
        setPlans(previous => [...(previous ?? []).filter(plan => !ids.has(plan.id)), ...proposed]);
        void loadPlans();
      }
      return true;
    } catch (error) {
      const text = controller.signal.aborted ? "Response stopped." : error instanceof Error && !(error instanceof TypeError)
        ? error.message : "Could not reach DotCode. Check the connection and try again.";
      // Keep the interrupted exchange visible, but never feed it into a later request.
      setMessages(previous => [...previous, user, { role: 'assistant', text, interrupted: true, steps: [...turnSteps.values()] }]);
      return false;
    } finally {
      chatRequest.current = null;
      setPendingPrompt(undefined);
      setChatPending(false);
    }
  };
  // Install only opens chat with the Card; the server attaches the saved Card and a fresh Detector result.
  const startInstall = (card: Card, kind?: InstallKind) => {
    if (!card.source || chatRequest.current) return;
    setContextRepo(card.repo); setHistoryOpen(false); setChatOpen(true);
    setInstallCardId(card.source.id);
    const message = kind === 'skill' ? `Help me choose which remaining skills to install from ${card.name}.` : kind === 'cli' ? `Install a CLI from ${card.name}.`
      : kind === 'desktop-app' ? `Install the AppImage desktop app from ${card.name}.`
      : kind === 'mcp' ? `Install an MCP server from ${card.name}.`
      : kind === 'subagent' ? `Help me choose a remaining subagent to install from ${card.name}.`
      : kind === 'plugin' ? `Help me choose a remaining plugin to install from ${card.name}.` : `Install ${card.name}.`;
    const choiceGeneration = updateChatScope(scope, { installCardId: card.source.id }).choiceGeneration;
    void sendChat({ role: "user", text: message, references: [{ kind: "install", label: card.repo }] }, { message, installCardId: card.source.id }, choiceGeneration);
  };
  const decidePlan = async (plan: Plan, decision: "approve" | "reject") => {
    if (decidingPlan) return;
    const id = plan.id;
    const feedback = (value: { notice?: string; error?: string; output?: string }) => {
      setPlanFeedback(previous => ({ ...previous, [id]: { plan, ...value } }));
      if (value.notice || value.error) setLatestPlanResult(id);
    };
    document.getElementById(`plan-${id}`)?.focus({ preventScroll: true });
    setDecidingPlan({ id, decision });
    feedback({});
    try {
      const result = catalog ? await readApiJson(await fetch(`/api/installer/${decision}`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ planId: id }),
      })) : undefined;
      ++planRequest.current;
      setPlans(previous => previous?.filter(entry => entry.id !== id) ?? []);
      if (decision === "approve" && 'command' in plan) {
        const output = [result?.stdout, result?.stderr].filter(Boolean).join('\n');
        feedback(result?.ok ? { notice: 'Command completed.', output } : { error: result?.message ?? 'Command did not complete.', output });
      } else if (decision === 'approve' && plan.action === 'install' && result?.ok && result.installed?.length) {
        const installed: InstalledComponent[] = result.installed;
        const text = [
          installed.map(({ name, version }) => `Installed ${name} ${displayVersion(version)}.`).join(' '),
          ...(installed.some(({ cli }) => cli?.backend === 'mise')
            ? ['DotCode uses a separate mise environment. Your personal mise configuration is unchanged.'] : []),
        ].join('\n\n');
        const owner = chatHistory.chats.find(entry => entry.messages.some(message => message.planIds?.includes(id))) ?? chat;
        const scope = owner.messages.find(message => message.planIds?.includes(id))?.scope ?? chatScope(followUp(''));
        const installResult = { launchers: installed.flatMap(({ cli }) => cli ? [cli.path] : []) };
        followChat.current = true;
        setChatHistory(previous => ({ ...previous, chats: previous.chats.map(entry => entry.id !== owner.id ? entry
          : { ...entry, messages: [...entry.messages, { role: 'assistant', installResult, text, scope }] }) }));
        feedback({ notice: 'Install complete.' });
      } else feedback({ notice: decision === "reject" ? "Plan rejected." : catalog ? "Plan applied." : "Review saved. No changes made." });
    } catch (error) {
      feedback({ error: error instanceof Error && !(error instanceof TypeError) ? error.message : "Could not reach DotCode. Check the connection and try again." });
    } finally {
      setDecidingPlan(undefined);
      if (catalog) {
        void loadPlans();
        if (decision === "approve") void catalog.refreshCatalog();
      }
    }
  };
  const reviewPlan = (id: string) => {
    const feedback = planFeedback[id];
    const pending = plans?.find(plan => plan.id === id);
    const plan = pending ?? feedback?.plan;
    const busy = decidingPlan?.id === id;
    const progress = decidingPlan?.decision === 'reject' ? 'Rejecting Plan…' : plan?.action === 'install' ? 'Installing…' : 'Applying Plan…';
    const reviewable = pending && pending.expiresAt > Date.now() && !feedback?.notice;
    const resultTone = feedback?.error ? 'failed' : feedback?.notice ? feedback.notice === 'Plan rejected.' ? 'neutral' : 'done' : undefined;
    return <section key={id} id={`plan-${id}`} className="chat-plan" data-pending={Boolean(reviewable && !busy)} tabIndex={-1} aria-label="Plan review">
      <header className="chat-plan-header">
        <span><FileText size={14} aria-hidden="true" />{reviewable && !busy ? 'Proposed change' : 'Plan review'}</span>
        {plan && <h3>{plan.action === 'terminal' ? 'Run terminal command' : plan.action === 'adopt-service' ? 'Adopt existing service' : plan.action === 'add-to-library' ? 'Add to Library' : 'components' in plan ? `Install ${plan.components.length} Components` : 'Review the requested change'}</h3>}
      </header>
      {plan && ('components' in plan
        ? <ul>{plan.components.map(component => <li key={component.componentId}>{component.description} Version <code>{displayVersion(component.version)}</code></li>)}</ul>
        : <p>{plan.description}{plan.action === "install" && plan.version && <> Version <code>{displayVersion(plan.version)}</code>.</>}</p>)}
      {plan && 'command' in plan && <><p>Working directory: <code>{plan.cwd}</code></p><pre className="terminal-output" tabIndex={0}><code>{plan.command}</code></pre></>}
      {busy ? <p role="status">{progress}</p> : feedback?.notice ? <p role="status" className="chat-plan-result" data-tone={resultTone}>{resultTone === 'done' && <CircleCheck size={15} aria-hidden="true" />}{feedback.notice}</p>
        : !reviewable && !feedback?.error ? <p role="status">{plans === null ? "Checking Plan status…" : "This Plan is no longer pending."}</p> : null}
      {feedback?.error && <p role="alert" className="chat-plan-result" data-tone={resultTone}><CircleAlert size={15} aria-hidden="true" />{feedback.error}</p>}
      {feedback?.output && <details className="chat-evidence"><summary>Command output (local)</summary><pre className="terminal-output" tabIndex={0}>{feedback.output}</pre></details>}
      {reviewable && <>
        <small>Expires at <time dateTime={new Date(pending.expiresAt).toISOString()}>{new Date(pending.expiresAt).toLocaleTimeString()}</time></small>
        <div className="plan-actions"><button type="button" className="button primary" disabled={!!decidingPlan} onClick={() => void decidePlan(pending, "approve")}>Approve</button><button type="button" className="button" disabled={!!decidingPlan} onClick={() => void decidePlan(pending, "reject")}>Reject</button></div>
      </>}
    </section>;
  };
  const editRepoQuery = (value: string) => {
    setRepoInput(value); setRepoError(""); setRepoInvalid(false); setRepoResults(null);
  };
  const closeDiscovery = () => setDiscoveryOpen(false);
  const searchGitHub = (value = repoInput) => {
    try {
      setRepoResults(searchSampleRepositories(value)); setRepoInvalid(false); setRepoError("");
    } catch (error) {
      setRepoError((error as Error).message); setRepoInvalid(true); setRepoResults(null);
    }
  };
  const addRepo = (repo: GitHubRepo) => {
    setCards(previous => previous.some(card => card.repo.toLowerCase() === repo.repo.toLowerCase()) ? previous
      : [...previous, { ...repo, backend: "—", version: "—", state: "available" }]);
    setQuery(""); setKind("all"); setStatus("all");
    setAnnouncement(`Added ${repo.repo} to Library. Not installed.`);
  };

  const previewClis = demoCards.filter(card => card.kind === 'cli' && card.state === 'enabled').map(card => card.repo === 'ggml-org/llama.cpp' ? 'llama-server' : card.name.toLowerCase());
  const existingRepos = new Set(cards.map(card => card.repo.toLowerCase()));
  return <div className={`prototype ${catalog ? "" : "preview-workspace"} ${chatOpen ? "chat-open" : ""}`}>
    <a className="skip-link" href="#workspace-content" onClick={event => { event.preventDefault(); main.current?.focus(); main.current?.scrollIntoView(); }}>Skip to {viewLabel}</a>
    <header className="topbar">
      <a className="brand" href="#library" aria-label="DotCode Library"><span className="brand-mark" aria-hidden="true"><span /><span /><span /><span /></span>dotcode</a>
      <nav className="workspace-nav" aria-label="Workspace">{workspaceViews.map(([id, label]) => <a key={id} className="header-location" href={`#${id}`} aria-current={view === id ? "page" : undefined}>{label}</a>)}</nav>
      <div className="topbar-actions"><button type="button" className="icon-button" aria-label="Settings" title="Settings" onClick={() => { settingsDialog.current?.showModal(); setSettingsOpen(true); }}><Settings size={18} /></button><button ref={chatToggle} {...assistantDrop} className={`button assistant-toggle ${chatOpen ? "is-active" : ""}`} aria-expanded={chatOpen} aria-controls="assistant" onClick={() => chatOpen ? closeChat() : setChatOpen(true)}>{chatOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}<span>Assistant</span></button></div>
    </header>
    <div className="workspace">
      <main ref={main} id="workspace-content" className="library" tabIndex={-1}>
        {catalog?.inventoryError && (view === "library" || view === "services") && <p role="alert" className="library-error">{catalog.inventoryError}</p>}
        {view === "library" && <>
        <div className="library-heading"><div><h1>Library</h1><p>{cards.length} repositories <span> / </span> {installed} installed</p></div><button ref={addTrigger} className="button primary" onClick={() => { editRepoQuery(""); setDiscoveryOpen(true); setAnnouncement(""); }}><Plus size={16} />Add repository</button></div>
        <div className="toolbar"><div className="status-tabs" role="group" aria-label="Installation status">{[["all", "All repositories", cards.length], ["installed", "Installed", installed], ["available", "Not installed", cards.filter(notInstalled).length]].map(([value, label, count]) => <button key={value} aria-pressed={status === value} className={status === value ? "active" : ""} onClick={() => setStatus(String(value))}>{label}<span>{count}</span></button>)}</div><div className="search-filters"><label className="search"><Search size={15} /><span className="sr-only">Search Library</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search repositories…" /></label><label className="kind-filter"><span className="sr-only">Kind</span><select value={kind} onChange={event => setKind(event.target.value)}><option value="all">All kinds</option>{Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><ChevronDown size={13} /></label></div></div>
        {catalog && <div className="library-quick-filters"><button type="button" className="button" aria-pressed={kind === "desktop-app"} onClick={() => setKind(kind === "desktop-app" ? "all" : "desktop-app")}><Monitor size={15} />Desktop apps</button></div>}
        {catalog && !catalog.catalogLoaded ? <p role="status">Loading Library…</p> : visible.length ? <div className="card-grid">{visible.map(card => {
          const Icon = card.referenceBadge === "Hook" ? Zap : card.referenceBadge === "Library" ? Library : card.kind ? icons[card.kind] : Github;
          const url = card.source?.githubUrl ?? `https://github.com/${card.repo}`;
          const installer = card.source && catalog && !card.referenceBadge && <InstallerControls item={card.source} onChanged={catalog.refreshInventory} onInstall={kind => startInstall(card, kind)} installDisabled={chatPending} />;
          const managed = installer && card.state !== "available" && card.state !== "unmanaged";
          return <article key={card.repo} className={`tool-card repository-card ${chatOpen && (contextRepo === card.repo || attachments.some(attached => repoKey(attached) === repoKey(url))) ? "in-context" : ""}`} aria-label={card.name} {...repoDrag(url)}>
          <header className="card-heading">
            <span className="repo-mark" aria-hidden="true"><Icon size={22} />{card.avatar && <img key={card.avatar} src={card.avatar} width="44" height="44" alt="" onError={event => { event.currentTarget.hidden = true; }} />}</span>
            <div className="card-identity"><h2><a href={url} target="_blank" rel="noreferrer">{card.name}<ArrowUpRight size={13} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a></h2><span className="card-owner">{card.repo.split("/")[0]}</span></div>
            <button type="button" className="icon-button card-remove" aria-label={`Remove ${card.name} from Library`} title="Remove from Library" onClick={() => { setRemoveCard(card); setRemoveError(''); removeDialog.current?.showModal(); }}><Trash2 size={15} aria-hidden="true" /></button>
          </header>
          <p className="card-description">{card.description || "No description provided."}</p>
          <div className="card-meta"><span><Icon size={13} aria-hidden="true" />{card.referenceBadge ?? (card.kind ? kindLabels[card.kind] : "Unknown")}</span>{card.source?.stars !== undefined && <span><Star size={13} aria-hidden="true" />{card.source.stars.toLocaleString("en-US")} stars</span>}{card.language && <span>{card.language}</span>}{card.source?.latestReleaseAt && <span>Released <time dateTime={card.source.latestReleaseAt}>{card.source.latestReleaseAt.slice(0, 10)}</time></span>}</div>
          <div className="card-installation"><span className={`status ${card.state}`} title={card.state === "unmanaged" ? "Installed outside DotCode. Manage it with the tool that installed it." : undefined}><span className="status-dot" />{card.referenceBadge ? "Not installable" : stateLabels[card.state]}</span>{card.state !== "available" && <span className="version"><code>{card.version}</code><span>{card.backend}</span></span>}</div>
          <footer className="card-actions">
            <AttachRepoButton repo={card.repo} onClick={() => attachRepo(url)} />
            {managed ? <details className="card-manage"><summary className="button">Manage<span className="sr-only"> installation</span><ChevronDown size={14} aria-hidden="true" /></summary><div className="card-installer">{installer}</div></details>
              : card.state === "unmanaged" ? <span className="card-external">Managed outside DotCode</span>
              : !card.referenceBadge && <div>{installer || (card.state === "available" ? <button className="button install-button" disabled={card.backend === "—"} title={card.backend === "—" ? "Installation details are unavailable in this prototype" : undefined} aria-label={`Install ${card.name}`} onClick={() => act(card, "install")}><Download size={14} />Install</button> : <><button className="text-button uninstall-button" aria-label={`Uninstall ${card.name}`} onClick={event => requestUninstall(card, event.currentTarget)}>Uninstall</button><button className="enable-switch" role="switch" aria-checked={card.state === "enabled"} aria-label={`Enable ${card.name}`} onClick={() => act(card, card.state === "enabled" ? "disable" : "enable")}><span className="sr-only">{card.state === "enabled" ? "Enabled" : "Disabled"}</span><span className="switch-track"><span /></span></button></>)}</div>}
          </footer>
        </article>; })}</div> : <div className="empty"><Search size={24} /><h2>{cards.length ? "No matching repositories" : "Your Library is empty"}</h2><p>{cards.length ? "Try another search or clear your filters." : "Use Add repository to search GitHub and save your first Card."}</p>{cards.length > 0 && <button className="button" onClick={() => { setQuery(""); setKind("all"); setStatus("all"); }}>Clear filters</button>}</div>}
        </>}
        {!catalog && view === "services" && <PreviewServices clis={previewClis} services={previewServices} setServices={setPreviewServices} onAttach={attachWorkspace} />}
        {!catalog && view === "models" && <ModelWorkspace files={previewModels} setFiles={setPreviewModels} services={previewServices} onAttach={attachWorkspace} />}
        {catalog && view === "services" && <Services receipts={catalog.receipts} loaded={catalog.inventoryLoaded} onChanged={catalog.refreshInventory} onAttach={attachWorkspace} />}
        {catalog && view === "models" && <Models receipts={catalog.receipts} onChanged={catalog.refreshInventory} onAttach={attachWorkspace} />}
        {view === "unmanaged" && (catalog && (!catalog.unmanaged || 'error' in catalog.unmanaged) ? <>
          <div className="library-heading"><h1>Unmanaged</h1><button className="button" onClick={() => void catalog.refreshUnmanaged()}>Rescan</button></div>
          {catalog.unmanaged ? <p role="alert" className="library-error">Unmanaged scan unavailable: {catalog.unmanaged.error}</p> : <p role="status">Scanning…</p>}
        </> : <Unmanaged items={catalog?.unmanaged && 'items' in catalog.unmanaged ? catalog.unmanaged.items : undefined} warnings={catalog?.unmanaged && 'warnings' in catalog.unmanaged ? catalog.unmanaged.warnings : undefined}
          drafts={migrationDrafts} setDrafts={setMigrationDrafts} onAttach={attachWorkspace} onRefresh={catalog?.refreshUnmanaged} onPrepareMigration={prepareMigration} preparingDisabled={chatPending}
          sampleRepoSearch={catalog ? undefined : query => searchSampleRepositories(query).map(repo => ({ ...repo, githubUrl: `https://github.com/${repo.repo}`, primaryLanguage: repo.language ?? '' }))} />)}
      </main>
      <div ref={assistantDock} className="assistant-dock" />
      {createPortal(<aside id="assistant" className="assistant" aria-label="Assistant" hidden={!chatOpen} {...assistantDrop} onKeyDown={event => {
        if (event.key !== "Escape" || clearChatDialog.current?.open) return;
        if (historyOpen) { event.preventDefault(); setHistoryOpen(false); historyButton.current?.focus(); }
        else if (!discoveryOpen) closeChat();
      }}>
        {dockedPreview ? <AssistantPrototype docked onClose={closeChat} attachmentRef={attachToDock} inputRef={chatInput} /> : <>
        <header className="assistant-header">
          <div className="chat-heading"><h2>Assistant</h2><p>{catalog ? 'Codex · Request-based' : 'Sample workspace'}</p></div>
          <div className="chat-header-actions">
            <button type="button" className="icon-button" title="New chat" aria-label="New chat" disabled={chatPending} onClick={startNewChat}><SquarePen size={17} /></button>
            <button ref={historyButton} type="button" className="icon-button" title="Chat history" aria-label="Chat history" aria-expanded={historyOpen} aria-controls="chat-history" disabled={chatPending} onClick={() => setHistoryOpen(open => !open)}><History size={17} /></button>
            <button type="button" className="icon-button" title="Clear chat" aria-label="Clear chat" disabled={chatPending || !(messages.length || draft || references.length)} onClick={() => clearChatDialog.current?.showModal()}><Trash2 size={16} /></button>
            <button type="button" className="icon-button" title="Close assistant" onClick={closeChat} aria-label="Close assistant"><PanelRightClose size={17} /></button>
          </div>
        </header>
        {!historyOpen && (awaitingReview.length > 0 || decidingPlan && visiblePlan(decidingPlan.id) || latestPlanResult && visiblePlan(latestPlanResult) || chatPending || latestReply) && <div className="chat-turn-bar" role="group" aria-label="Conversation shortcuts">
          {awaitingReview.length > 0 && <button type="button" className="button chat-review-link" onClick={() => jumpToChat(`plan-${awaitingReview[0].id}`)}>Review Plan{awaitingReview.length > 1 && ` (${awaitingReview.length})`}</button>}
          {decidingPlan && visiblePlan(decidingPlan.id) && <button type="button" className="button" onClick={() => jumpToChat(`plan-${decidingPlan.id}`)}>Plan in progress</button>}
          {!decidingPlan && latestPlanResult && visiblePlan(latestPlanResult) && <button type="button" className="button" onClick={() => jumpToChat(`plan-${latestPlanResult}`)}>Latest Plan result</button>}
          {(chatPending || latestReply) && <button type="button" className="button" onClick={() => jumpToChat(chatPending ? 'chat-current-turn' : 'chat-latest-reply')}>{chatPending ? 'Current activity' : 'Latest reply'}</button>}
        </div>}
        {historyIssue && <p className="chat-history-warning" role="status">{historyIssue}</p>}
        <section id="chat-history" className="chat-history" aria-labelledby="chat-history-title" hidden={!historyOpen}>
          <header><h3 id="chat-history-title">Chat history</h3><p>{catalog ? "Saved in this browser · Not running sessions" : "Sample workspace only"}</p></header>
          {chatHistory.chats.some(entry => entry.messages.length || entry.draft.trim()) ? <ul>{chatHistory.chats.filter(entry => entry.messages.length || entry.draft.trim()).map(entry => <li key={entry.id}>
            <button type="button" aria-current={entry.id === chat.id ? "true" : undefined} onClick={() => {
              if (!chatRequest.current) showChat({ ...chatHistory, activeId: entry.id });
            }}><MessageSquare size={15} aria-hidden="true" /><span title={chatTitle(entry)}>{chatTitle(entry)}</span>{entry.id === chat.id && <small>Current</small>}</button>
          </li>)}</ul> : <p className="chat-history-empty">No conversations yet. Send a message to start one.</p>}
        </section>
        <div key={chat.id} ref={chatLog} className="chat-messages" role="log" aria-label="Conversation" hidden={historyOpen} onScroll={event => {
          const log = event.currentTarget;
          if (!historyOpen) followChat.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
        }}>
          {!messages.length && !pendingPrompt && <div className="chat-intro">
            <h3>{context ? context.name : "What would you like to manage?"}</h3>
            <p>{context?.description || "Ask about a repository, check your local tools, or prepare a Plan to review."}</p>
            <div className="chat-prompts">{(catalog
              ? [["Review installed tools", "Review the tools I have installed"], ["Check service status", "Which of my services are running?"]]
              : [["Review installed tools", "Review the tools I have installed"], ["Plan a migration", "Help me plan a migration for 9router"]]
            ).map(([label, prompt]) => <button key={label} className="chat-suggestion" onClick={() => { setDraft(prompt); focusComposer(); }}><span>{label}</span><ArrowRight size={14} /></button>)}</div>
          </div>}
          {(pendingPrompt ? [...messages, pendingPrompt] : messages).map((message, index) => <article key={index} id={message === latestReply ? "chat-latest-reply" : undefined} tabIndex={message === latestReply ? -1 : undefined} className={`chat-message ${message.role}`} aria-label={message.role === "user" ? "You" : message.installResult ? 'DotCode' : "Assistant"}>
            {message.installResult ? <div className="chat-prose">
              <strong>Install result</strong>
              <p>{message.text.split('\n\n')[0]}</p>
              {message.installResult.launchers.map(path => <p key={path}>Launcher: <code>{path}</code></p>)}
              {message.text.split('\n\n').slice(1).map(paragraph => <p key={paragraph}>{paragraph}</p>)}
            </div> : message.role === "user" ? <>
              {!!message.references?.length && <ul className="chat-message-references" aria-label="Message attachments">{message.references.map(({ kind, label }, index) => {
                const repository = kind === "repository" || kind === "install";
                const Icon = repository ? Github : kind === "service" ? Server : kind === "model" ? Cpu : HardDrive;
                return <li key={index}><Icon size={17} aria-hidden="true" /><span><small>{kind === "install" ? "Install context" : kind === "repository" ? "GitHub repository" : attachmentKinds[kind]}</small><strong>{label}</strong></span></li>;
              })}</ul>}
              <p>{message.text}</p>
            </> : <>
              <div className="chat-message-meta" aria-hidden="true"><MessageSquare size={14} />Assistant</div>
              {message.interrupted ? <p className="chat-error" role="status">{message.text}</p> : <ChatReply text={message.text} />}
              <ChatActivity steps={message.steps ?? []} />
              {message.planIds?.map(reviewPlan)}
              {!!message.choices?.length && message.choiceGeneration === scope.choiceGeneration && !pendingPrompt && index === messages.length - 1 && <div className="chat-choices" role="group" aria-label="Suggested answers">
                {message.choices.map(choice => <button key={choice.label} className="chat-choice" disabled={chatPending} onClick={() => answerChoice(choice)}><strong>{choice.label}</strong>{choice.description && <span>{choice.description}</span>}</button>)}
                <small>Or type your own answer. Choosing does not approve a Plan.</small>
              </div>}
              {!message.interrupted && <CopyText text={message.text} label="Copy response" />}
            </>}
          </article>)}
          {otherPlanIds.length > 0 && <div className="chat-message assistant" aria-label="Other Plans">{otherPlanIds.map(reviewPlan)}</div>}
          {chatPending && <div id="chat-current-turn" className="chat-message assistant" tabIndex={-1}>
            <div className="chat-message-meta" aria-hidden="true"><MessageSquare size={14} />Assistant</div>
            <ChatActivity steps={steps} status={chatStatus} />
          </div>}
        </div>
        {!historyOpen && <>
        {installCardId && !context && catalog?.catalogLoaded && <div className="chat-context"><div><span>Install Card is no longer in the Library.</span><button type="button" className="icon-button" aria-label="Remove repository context" disabled={chatPending} onClick={() => { setContextRepo(null); setInstallCardId(null); focusComposer(); }}><X size={13} /></button></div></div>}
        {context && <div className="chat-context"><div><Github size={14} /><strong>{context.name}</strong><button className="icon-button" aria-label="Remove repository context" disabled={chatPending} onClick={() => { setContextRepo(null); setInstallCardId(null); focusComposer(); }}><X size={13} /></button></div><span>{context.repo}</span><div className="context-actions">{!catalog && !context.referenceBadge && context.state !== "unmanaged" && (context.state === "available" ? ["install"] as const : [context.state === "enabled" ? "disable" : "enable"] as const).map(action => <button key={action} className="button" disabled={context.backend === "—"} onClick={() => { const result = act(context, action); setMessages(previous => [...previous, { role: "assistant", text: `${result} Simulated action; your machine is unchanged.` }]); }}>{actionLabels[action]} {context.name}</button>)}<span className={`status ${context.state}`}><span className="status-dot" />{context.referenceBadge ? "Not installable" : stateLabels[context.state]}</span></div></div>}
        <form className="chat-composer" onSubmit={submitChat}>
        {attachments.length > 0 && context && catalog && <p id="attachment-scope" className="chat-scope-note">Remove Install context to ask about attached repositories.</p>}
        {attachments.length > 0 && <ul className="chat-context chat-attachments" aria-label="Attached repositories" aria-describedby={context && catalog ? "attachment-scope" : undefined}>{attachments.map(url => <li key={url}>
          <Github size={13} aria-hidden="true" /><span>{repoLabel(url)}</span><button type="button" className="icon-button" aria-label={`Remove ${repoLabel(url)} from chat`} onClick={() => {
            setAttachments(previous => previous.filter(attached => attached !== url));
            focusComposer();
          }}><X size={13} aria-hidden="true" /></button>
        </li>)}</ul>}
        {!installCardId && workspaceAttachments.length > 0 && <ul className="chat-context chat-attachments workspace-attachments" aria-label="Attached workspace items">{workspaceAttachments.map(item => <li key={attachmentKey(item)} title={item.id}>
          <span><small>{attachmentKinds[item.kind]}</small>{item.label}</span><button type="button" className="icon-button" disabled={chatPending} aria-label={`Remove ${item.label} (${attachmentKinds[item.kind]}) from chat`} onClick={() => { setScope(previous => updateChatScope(previous, { workspace: previous.workspace?.filter(entry => attachmentKey(entry) !== attachmentKey(item)) })); focusComposer(); }}><X size={13} aria-hidden="true" /></button>
        </li>)}</ul>}
          <label className="sr-only" htmlFor="chat-input">Message assistant</label>
          <textarea ref={chatInput} id="chat-input" value={draft} onChange={event => setDraft(event.target.value)} placeholder="Ask a question or add context…" rows={1} maxLength={4000} readOnly={chatPending} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
          <div><span>{catalog ? "Attachments are sent with your message" : "Sample workspace · no AI connected"}</span>
            {chatPending ? <button className="send-button" type="button" aria-label="Stop response" onClick={() => { chatRequest.current?.abort(); focusComposer(); }}><Square size={14} fill="currentColor" /></button>
              : <button className="send-button" type="submit" disabled={!draft.trim()} aria-label="Send message"><ArrowUp size={17} /></button>}
          </div>
        </form>
        </>}
        <WorkspaceDialog title="Clear chat?" dialogRef={clearChatDialog}>
          <form className="workspace-form" onSubmit={event => { event.preventDefault(); clearChat(); }}>
            <p>This permanently removes this conversation from this browser. Other chats and Plans stay unchanged.</p>
            {historyIssue && <p className="library-error" role="alert">{historyIssue}</p>}
            <footer><button type="button" className="button" autoFocus onClick={() => clearChatDialog.current?.close()}>Cancel</button><button className="button danger">Clear chat</button></footer>
          </form>
        </WorkspaceDialog>
        </>}
      </aside>, assistantHost)}
    </div>
    <WorkspaceDialog title="Settings" dialogRef={settingsDialog} onClose={clearSettings}>
      {catalog && settingsOpen && <GitHubSettings />}
      <section className="settings-section" aria-labelledby="transfer-settings">
        <h3 id="transfer-settings"><HardDrive size={16} />Transfer setup</h3>
        <div className="settings-row"><div><strong>Move to another machine</strong><p>Repository and Component references. No secrets or local files.</p></div><div className="row-actions"><button className="button" disabled={Boolean(catalog && (!catalog.catalogLoaded || !catalog.inventoryLoaded || catalog.inventoryError))} onClick={exportSetup}><Download size={15} />Export setup</button><label className="button file-trigger"><Upload size={15} />Import data<input type="file" accept=".json,application/json" onChange={event => { void previewSetup(event.target.files?.[0]); event.target.value = ''; }} /></label></div></div>
        {setupError && <p role="alert" className="library-error">{setupError}</p>}
        {setupPreview && <section className="workspace-subsection setup-preview" aria-label="Import preview"><h3>Import preview</h3><p>{restoreCount(setupPreview.length, "repository", "repositories")} · {restoreCount(setupPreview.reduce((sum, entry) => sum + entry.components.length, 0), "Component")} to review. Nothing will be installed.</p><ul>{setupPreview.map(entry => <li key={entry.repo}><strong>{entry.repo}</strong><span>{existingRepos.has(entry.repo.toLowerCase()) ? 'In Library' : 'New repository'}</span>{!!entry.components.length && <p>{entry.components.map(part => `${part.name} (${part.kind}${part.version ? ` · ${part.version}` : ''})`).join(', ')}</p>}</li>)}</ul>
          <div className="row-actions"><button className="button" onClick={() => setSetupPreview(null)}>Discard preview</button><button className="button primary" onClick={saveRestoreList}>Save restore list</button></div>
        </section>}
        {importedSetup.length > 0 && <details className="workspace-disclosure"><summary>Restore list · {restoreCount(importedSetup.length, "repository", "repositories")}</summary><ul>{importedSetup.map(entry => <li key={entry.repo}>{entry.repo}{entry.components.length > 0 && ` · ${entry.components.map(part => `${part.name} (${part.kind}${part.version ? ` · ${part.version}` : ''})`).join(', ')}`}</li>)}</ul><p>{catalog ? 'Saved in this browser.' : 'Saved for this session.'} No installations started.</p></details>}
      </section>
    </WorkspaceDialog>
    <WorkspaceDialog title={`Remove ${removeCard?.name ?? 'Card'} from Library?`} dialogRef={removeDialog}>
      <form className="workspace-form" onSubmit={event => { event.preventDefault(); void confirmRemove(); }}>
        <p>This removes the Card and its notes from your Library. Installed Components, files and settings stay in place.</p>
        {removeError && <p role="alert" className="library-error">{removeError}</p>}
        <footer><button type="button" className="button" autoFocus disabled={removePending} onClick={() => removeDialog.current?.close()}>Cancel</button><button className="button danger" disabled={removePending}>{removePending ? 'Removing…' : 'Remove Card'}</button></footer>
      </form>
    </WorkspaceDialog>
    <div className="action-announcement" role="status">{announcement && <><Check size={15} />{announcement}<button className="icon-button" onClick={() => setAnnouncement("")} aria-label="Dismiss notification"><X size={14} /></button></>}</div>
    <dialog ref={uninstallDialog} className="dialog" onCancel={closeUninstall}><form method="dialog"><header><h2>Uninstall {uninstallCard?.name}?</h2><button type="button" className="icon-button" onClick={closeUninstall} aria-label="Close dialog"><X size={18} /></button></header><p>The installation will be removed. The repository stays in your Library so you can install it again.</p><p className="dialog-note">Your data and configuration are kept. This is a simulated action.</p><footer><button type="button" className="button" onClick={closeUninstall}>Cancel</button><button className="button danger" onClick={() => { if (uninstallCard) act(uninstallCard, "uninstall"); closeUninstall(); }}>Uninstall</button></footer></form></dialog>
    <dialog ref={addDialog} className="dialog discovery-dialog" aria-labelledby="discovery-title" onCancel={event => { event.preventDefault(); closeDiscovery(); }}>
      <div className="discovery">
      <header><div><h2 id="discovery-title"><Github size={20} />Add repository</h2><p>Find a public repository and add it to your Library.</p></div><div className="discovery-actions">
        {!chatOpen && <button type="button" className="button" aria-label="Open Assistant" aria-controls="assistant" {...assistantDrop} onClick={() => {
          setChatOpen(true);
          requestAnimationFrame(focusComposer);
        }}><MessageSquare size={14} />Assistant</button>}
        <button type="button" className="icon-button" onClick={closeDiscovery} aria-label="Close add repository dialog"><X size={18} /></button>
      </div></header>
      {catalog ? discoveryOpen && <GitHubSearch items={catalog.items} onAttach={attachRepo} onCatalogChanged={async added => { await catalog.refreshCatalog(); if (added) { setQuery(""); setKind("all"); setStatus("all"); } }} /> : <><form className="discovery-search" onSubmit={event => { event.preventDefault(); void searchGitHub(); }}><label className="discovery-query"><Search size={17} /><span className="sr-only">Search GitHub</span><input autoFocus id="repo-input" type="search" value={repoInput} onChange={event => editRepoQuery(event.target.value)} placeholder="Search sample repositories…" maxLength={256} aria-invalid={repoInvalid} aria-describedby={repoInvalid ? "repo-error" : "repo-help"} /></label><button type="submit" className="button primary"><Search size={15} />Search</button></form>
      <p id="repo-help" className="discovery-help">Sample GitHub catalog</p>
      <div className="discovery-results">
        {repoError ? <div className="discovery-message search-error"><p id="repo-error" role="alert">{repoError}</p>{!repoInvalid && <button className="button" onClick={() => void searchGitHub()}>Retry search</button>}</div>
          : repoResults === null ? <div className="discovery-message"><Github size={30} /><h3>Find a repository</h3><div className="suggested-searches">{["bat", "ollama", "caddy"].map(value => <button key={value} className="button" onClick={() => { setRepoInput(value); void searchGitHub(value); }}>{value}<ArrowUpRight size={12} /></button>)}</div></div>
          : repoResults.length === 0 ? <div className="discovery-message" role="status"><Search size={25} /><h3>No repositories found</h3><p>Try another name or a broader search.</p></div>
          : <><div className="discovery-result-count" role="status">{repoResults.length} {repoResults.length === 1 ? "repository" : "repositories"}{repoResults.length === 10 && " · first 10 matches"}</div>{repoResults.map(repo => {
            const existing = cards.find(card => card.repo.toLowerCase() === repo.repo.toLowerCase());
            const url = `https://github.com/${repo.repo}`;
            return <article key={repo.repo} className="discovery-result" aria-label={repo.repo} {...repoDrag(url)}><span className="owner-avatar">{repo.avatar ? <img src={repo.avatar + "&s=80"} width="32" height="32" alt="" /> : <Github size={26} />}</span><div className="discovery-result-body"><h3><a href={`https://github.com/${repo.repo}`} target="_blank" rel="noreferrer">{repo.repo}<ArrowUpRight size={12} /><span className="sr-only"> (opens in a new tab)</span></a></h3><p>{repo.description}</p><div className="discovery-meta">{repo.language && <span>{repo.language}</span>}</div></div><div className="discovery-result-controls">{existing ? <><span className="library-badge"><Check size={13} />In Library</span><span className={`status ${existing.state}`}><span className="status-dot" />{stateLabels[existing.state]}</span></> : <button className="button" aria-label={`Add ${repo.repo} to Library`} onClick={() => addRepo(repo)}><Plus size={14} />Add to Library</button>}<AttachRepoButton repo={repo.repo} onClick={() => attachRepo(url)} /></div></article>;
          })}</>}
      </div></>}
      <footer><p className="discovery-notice" role="status">{announcement}</p><button className="button" onClick={closeDiscovery}>Done</button></footer>
      </div>
    </dialog>
  </div>;
}

const root = createRoot(document.getElementById("root")!);
const assistantVariant = new URLSearchParams(window.location.search).get('variant');
if (import.meta.env.DEV && import.meta.env.MODE === 'prototype' && assistantVariant && /^[ABC]$/.test(assistantVariant)) {
  root.render(<AssistantPrototype />);
} else {
  root.render(import.meta.env.MODE === 'prototype' ? <Prototype dockedPreview={assistantVariant === 'dock'} /> : <ConnectedLibrary />);
}
