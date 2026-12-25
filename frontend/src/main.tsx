// The app uses the Library UI with persisted Cards; standalone prototype mode keeps its fixtures.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { ArrowRight, ArrowUp, ArrowUpRight, BookOpen, Check, ChevronDown, CircleAlert, CircleCheck, Download, FileText, Github, HardDrive, History, Library, Server, Cpu, MessageSquare, Monitor, PanelRightClose, PanelRightOpen, Plus, Search, Settings, Square, Paperclip, Star, Terminal, Trash2, Upload, X, Zap } from "lucide-react";
import "./index.css";
import { readApiJson, useCatalog } from "./useCatalog";
import { InstallerControls, Models, Services, displayVersion, installationState, primaryReceipt, type InstallKind } from "./installer";
import { PreviewServices, ModelWorkspace, Unmanaged, WorkspaceDialog, sampleServices, sampleModels, type MigrationDraft } from "./components/LocalWorkspace";
import { attachmentKey, attachmentKinds, workspaceAttachmentLimit, workspaceDrop, type WorkspaceAttachment } from "./workspaceAttachment";
import { readSetup, writeSetup, setupFileLimit, type SetupEntry } from "./setup";
import { AttachRepoButton, GitHubSearch, repoDrag, repoDrop, repoKey } from "./components/GitHubSearch";
import { AssistantPrototype, type DockAttachment } from "./components/AssistantPrototype";
import { ApprovalCard, FolderPicker, ModeToggle, ModelPicker, useCodexSession } from "./components/CodexSession";
import { ChatActivity, ChatPlan, ChatReply, CopyText, currentAction } from "./components/ChatReply";
import { chatHistoryKey, chatTitle, newChat, readChatHistory, writeChatHistory, type ChatHistory, type ChatImage, type ChatReference, type Choice, type Message, type PendingTurn, type SessionOptions } from "./chatHistory";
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
type ChatRequest = { message: string; githubUrls?: string[]; installCardId?: string; workspace?: Pick<WorkspaceAttachment, 'id' | 'kind'>[]; images?: string[] };
const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
const maxImageBytes = 5 * 1024 ** 2;
const emptyImages: ChatImage[] = [];
const readChatImage = (file: File) => new Promise<ChatImage>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve({ name: file.name, url: String(reader.result), size: file.size });
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
type InstalledComponent = { name: string; version: string; cli?: { backend: string; path: string } };

function ConnectedLibrary() {
  const catalog = useCatalog();
  return <Prototype catalog={catalog} />;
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
  const deleteSessionDialog = useRef<HTMLDialogElement>(null);
  const [deleteSessionId, setDeleteSessionId] = useState<string>();
  const sessionToDelete = chatHistory.chats.find(entry => entry.id === deleteSessionId);
  const historyButton = useRef<HTMLButtonElement>(null);
  const chat = chatHistory.chats.find(entry => entry.id === chatHistory.activeId)!;
  const { contextRepo, scope, draft, messages, draftImages = emptyImages } = chat;
  const imagePicker = useRef<HTMLInputElement>(null);
  const [imageUpload, setImageUpload] = useState<{ chatId: string; pending?: boolean; error?: string }>();
  const imageUploadPending = imageUpload?.pending;
  const imageUploadError = imageUpload?.chatId === chat.id ? imageUpload.error : undefined;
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
  const options: SessionOptions = chat.options ?? { mode: 'ask' };
  const owner = chatHistory.chats.find(entry => entry.pending);
  const pendingPrompt = chat.pending?.user;
  const chatPending = !!pendingPrompt;
  const codex = useCodexSession(!!catalog, owner?.pending, turn => {
    if (!owner?.pending || turn.turnId !== owner.pending.id) return;
    const { id, user, scope, choiceGeneration, submittedContext } = owner.pending;
    const stopped = turn.state === 'Stopped' ? 'Response stopped.' : turn.error;
    // A reply already received stays; a later stop or failure (during a queued follow-up) is noted after it.
    const error = turn.reply ? '' : stopped || 'The answer was interrupted. Try again.';
    const followUps = turn.followUps ?? [];
    const unsent = followUps.filter(entry => entry.state === 'queued').map(entry => entry.text);
    const answered = followUps.filter(entry => entry.state === 'sent').flatMap<Message>(entry => [{ role: 'user', text: entry.text, scope },
      ...(entry.reply ? [{ role: 'assistant' as const, turnId: turn.turnId, text: entry.reply, scope, choiceGeneration }] : [])]);
    const late: Message[] = turn.reply && stopped ? [{ role: 'assistant', turnId: turn.turnId, text: stopped, interrupted: true }] : [];
    const result: Message = { role: 'assistant', turnId: turn.turnId, text: error || turn.reply!, steps: turn.activity, plan: turn.plan?.length ? turn.plan : undefined,
      planIds: turn.plans?.map(plan => plan.id), ...(error ? { interrupted: true } : { choices: turn.choices, scope, choiceGeneration, submittedContext }) };
    setChatHistory(previous => ({ ...previous, chats: previous.chats.map(entry => entry.pending?.id !== id ? entry : {
      ...entry, pending: undefined, draft: [entry.draft || (error ? user.text : ''), ...unsent].filter(Boolean).join('\n\n'),
      scope: error && submittedContext && entry.scope.choiceGeneration === choiceGeneration ? updateChatScope(entry.scope, submittedContext) : entry.scope,
      draftImages: error && user.images?.some(image => 'url' in image) ? user.images.filter(image => 'url' in image) : entry.draftImages,
      messages: [...entry.messages, error ? user : { ...user, scope }, result, ...answered, ...late],
    }) }));
    if (turn.plans?.length) void loadPlans();
  });
  const profile = codex.status?.claude;
  const claude = chat.agent === 'Claude Code' || !!profile?.demo;
  const claudeModel = chat.claudeModel ?? profile?.model;
  const canAttachImages = !!catalog && !chatPending && !imageUploadPending;
  const unavailable = claude ? !profile || !claudeModel || !profile.models.includes(claudeModel) : !!codex.status?.reason;
  const blocked = codex.blocked || unavailable;
  const unavailableReason = claude ? codex.status?.claudeReason : codex.status?.reason;
  const steps = chatPending ? codex.current?.activity : undefined;
  const approval = chatPending ? codex.current?.approval : undefined;
  // One status vocabulary for tabs and the status line. Verifying and Verified arrive with goal verification (#116).
  const action = currentAction(codex.current?.activity);
  const liveState = codex.error ? 'Disconnected' : codex.current?.approval ? 'Approval needed' : action?.applying ? 'Applying' : 'Investigating';
  const outcome = (entry: typeof chat) => {
    const last = entry.messages.filter(message => message.role === 'assistant').at(-1);
    return !last ? '' : last.interrupted && last.text === 'Response stopped.' ? 'Stopped' : 'Unresolved';
  };
  const [followUpError, setFollowUpError] = useState('');
  const chatStatus = codex.error || (approval ? 'Waiting for your approval' : pendingPrompt?.references?.some(ref => ref.kind === 'install') ? 'Preparing the Install request…' : 'Working…');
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
    followChat.current = true;
    requestAnimationFrame(focusComposer);
  };
  const retained = chatHistory.chats.filter(entry => entry.messages.length || entry.draft.trim() || entry.draftImages?.length || entry.pending ||
    (imageUploadPending && entry.id === imageUpload?.chatId) ||
    entry.scope.githubUrls.length || entry.scope.workspace?.length || entry.contextRepo || entry.options);
  const startNewChat = () => {
    const next = { ...newChat(), options: chat.options, agent: chat.agent, claudeModel: chat.claudeModel };
    showChat({ activeId: next.id, chats: [next, ...retained] });
  };
  const deletionBlocked = (entry: typeof chat) => Boolean(entry.pending || (imageUploadPending && imageUpload?.chatId === entry.id));
  const requestSessionDeletion = (entry: typeof chat) => {
    if (deletionBlocked(entry)) return;
    setDeleteSessionId(entry.id);
    deleteSessionDialog.current?.showModal();
  };
  const deleteSession = () => {
    if (!sessionToDelete || deletionBlocked(sessionToDelete)) return;
    const chats = chatHistory.chats.filter(entry => entry.id !== sessionToDelete.id);
    if (!chats.length) chats.push(newChat());
    const activeId = sessionToDelete.id === chat.id ? chats[0].id : chat.id;
    const updated = { activeId, chats };
    if (!saveChatHistory(updated)) return;
    deleteSessionDialog.current?.close();
    if (historyOpen) {
      setChatHistory(updated);
      followChat.current = true;
      historyButton.current?.focus();
    } else showChat(updated);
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
    if (!dockedPreview && attachments.length >= 8 && !attachments.some(entry => repoKey(entry) === key)) {
      setAnnouncement('Attach up to eight repositories at a time.'); return;
    }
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
    if (chatPending) return;
    const next = { ...newChat(), options: chat.options, agent: chat.agent, claudeModel: chat.claudeModel };
    next.scope = { ...next.scope, workspace: [item], githubUrls: /^https:\/\/github\.com\//i.test(source) ? [source] : [] };
    next.draft = `Help me prepare a migration for the attached ${item.label} installation using ${source}. Check compatibility, conflicts, verification, and rollback. Keep the original installation unchanged.`;
    setChatOpen(true);
    showChat({ activeId: next.id, chats: [next, ...retained] });
  };
  const assistantDrop = workspaceDrop(attachWorkspace, repoDrop(attachRepo));
  const addImages = async (files: File[]) => {
    if (!files.length || !canAttachImages) return;
    const problem = files.some(file => !imageTypes.includes(file.type) || file.size === 0) ? 'Choose a PNG, JPEG or WebP image.'
      : files.some(file => file.size > maxImageBytes) ? 'Each image must be 5 MiB or smaller.'
      : draftImages.length + files.length > 4 ? 'Attach up to 4 images per message.'
      : draftImages.reduce((bytes, image) => bytes + image.size, 0) + files.reduce((bytes, file) => bytes + file.size, 0) > 2 * maxImageBytes
        ? 'Combined images must be 10 MiB or smaller.' : '';
    if (problem) { setImageUpload({ chatId: chat.id, error: problem }); return; }
    setImageUpload({ chatId: chat.id, pending: true });
    try {
      const images = await Promise.all(files.map(readChatImage));
      updateChat(current => ({ draftImages: [...(current.draftImages ?? []), ...images] }));
      setImageUpload(undefined);
    } catch {
      setImageUpload({ chatId: chat.id, error: 'Could not read the images. Choose the files again.' });
    }
  };
  const closeChat = () => { setHistoryOpen(false); setChatOpen(false); chatToggle.current?.focus(); };
  const requestUninstall = (card: Card, trigger: HTMLButtonElement) => { uninstallTrigger.current = trigger; setUninstallRepo(card.repo); };
  const closeUninstall = () => { uninstallDialog.current?.close(); setUninstallRepo(null); if (uninstallTrigger.current?.isConnected) uninstallTrigger.current.focus(); else chatToggle.current?.focus(); };
  const submitChat = (event: React.FormEvent) => {
    event.preventDefault();
    const message = draft.trim();
    if (chatPending) {
      if (!message || !codex.acceptsFollowUps) return;
      void codex.sendFollowUp(message).then(error => {
        setFollowUpError(error);
        if (!error) updateChat(current => ({ draft: current.draft.trim() === message ? '' : current.draft }));
      });
      return;
    }
    if ((!message && !draftImages.length) || blocked || imageUploadPending) return;
    const user = { ...userMessage(message), ...(draftImages.length > 0 && { images: draftImages }) };
    if (!catalog) {
      const migration = /\b(migrate|migration|unmanaged|9router)\b/i.test(message);
      const review = /\b(review|installed|inventory)\b/i.test(message);
      if (migration) {
        const id = crypto.randomUUID();
        setPlans(previous => [...(previous ?? []), { id, action: 'migration', expiresAt: Date.now() + 3_600_000, componentId: id, description: 'Review migration for 9router. Confirm a replacement source in Unmanaged before switching.', version: '' }]);
        setMessages(previous => [...previous, user, { role: 'assistant', text: 'I prepared a migration review. The existing service stays untouched.', planIds: [id] }]);
      } else setMessages(previous => [...previous, user, { role: 'assistant', text: review ? `${installed} repositories with installed tools, ${previewServices.length} configured services, and ${previewModels.length} model files in this sample workspace.` : 'No AI provider is connected in this preview. Try reviewing installed tools or planning a migration.' }]);
      updateChat(current => ({ draft: '', draftImages: [], scope: { ...current.scope, githubUrls: [], workspace: undefined } }));
      setImageUpload(undefined);
      return;
    }
    sendChat(user, { ...followUp(message), ...(draftImages.length > 0 && { images: draftImages.map(image => image.url) }) });
  };
  const activeScope = installCardId ? { installCardId } : { githubUrls: attachments,
    ...(workspaceAttachments.length && { workspace: workspaceAttachments.map(({ kind, id }) => ({ kind, id })) }) };
  const references: ChatReference[] = installCardId
    ? contextRepo ? [{ kind: "install", label: contextRepo }] : []
    : [...attachments.map<ChatReference>(url => ({ kind: "repository", label: repoLabel(url) })),
      ...workspaceAttachments.map(({ kind, label }) => ({ kind, label }))];
  const userMessage = (text: string): Message => ({ role: "user", text, references });
  const followUp = (message: string) => ({ message, ...activeScope });
  // A suggested answer continues the turn that offered it, without approving a Plan.
  const answerChoice = (choice: Choice, reply: Message) => {
    if (chatPending) return;
    const request = reply.submittedContext ? { message: choice.label, ...reply.submittedContext } : followUp(choice.label);
    const user = reply.submittedContext ? { role: 'user' as const, text: choice.label, references: messages.at(-2)?.references } : userMessage(choice.label);
    sendChat(user, request, scope.choiceGeneration, reply.submittedContext);
  };
  const sendChat = (user: Message, request: ChatRequest, generation = scope.choiceGeneration, submittedContext?: PendingTurn['submittedContext']) => {
    if (blocked) return;
    if (request.installCardId && options.mode === 'read') {
      setAnnouncement('Switch to Ask before changes (shield button) to prepare an Install.');
      setDraft(request.message);
      return;
    }
    const turnId = crypto.randomUUID();
    // A plain follow-up keeps the recent conversation, but does not reattach its sources.
    const previousReply = !request.installCardId && !request.githubUrls?.length && !request.workspace?.length
      ? messages.filter(message => message.role === 'assistant' && message.choiceGeneration === generation).at(-1) : undefined;
    const scopeKey = previousReply?.scope ?? chatScope(request);
    const consumeContext = !request.installCardId && !user.automatic && !submittedContext && (attachments.length || workspaceAttachments.length);
    const sentContext = consumeContext ? { githubUrls: attachments, workspace: scope.workspace } : submittedContext;
    followChat.current = true;
    if (request.images?.length) setImageUpload(undefined);
    updateChat(current => ({ draft: current.draft.trim() === user.text ? '' : current.draft,
      ...(request.images?.length && { draftImages: [] }),
      // Clearing sent attachments is not a user scope change: their reply can still offer suggested answers.
      ...(consumeContext && { scope: { ...current.scope, githubUrls: [], workspace: undefined } }),
      pending: { id: turnId, user, scope: scopeKey, choiceGeneration: generation, submittedContext: sentContext } }));
    const history = messages.filter(message => message.scope === scopeKey).slice(-8).map(({ role, text }) => ({ role, text: text.slice(0, 4000) }));
    // Claude takes the same turn as Codex, on its own confirmed profile, model and effort.
    const agentSettings = claude && profile && claudeModel ? { agent: 'Claude Code', profileId: profile.id, model: claudeModel,
      effort: options.effort && profile.efforts[claudeModel]?.includes(options.effort) ? options.effort : undefined } : { model: options.model || undefined };
    void codex.post({ ...request, ...options, ...agentSettings, history, turnId });
  };
  // Install only opens chat with the Card; the server attaches the saved Card and a fresh Detector result.
  const startInstall = (card: Card, kind?: InstallKind) => {
    if (!card.source || blocked) return;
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
  // The conversation continues after a decision: Codex learns the outcome and verifies or adapts.
  const reportPlan = (plan: Plan, outcome: "approved" | "rejected", failure?: string) => {
    const reply = messages.find(message => message.planIds?.includes(plan.id));
    if (!catalog || !reply || codex.blocked) return;
    const text = `Plan ${outcome}${failure ? ` but failed: ${failure}` : "."} ${plan.description}\nThe user ${outcome} this DotCode Plan. Continue from here: ${outcome === "approved" ? "verify the result and say what is next" : "adapt your approach or explain the alternatives"}.`;
    sendChat({ role: "user", text, automatic: true }, reply.submittedContext ? { message: text, ...reply.submittedContext } : followUp(text), scope.choiceGeneration, reply.submittedContext);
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
      reportPlan(plan, decision === "reject" ? "rejected" : "approved", result?.ok === false ? result.message ?? "It did not complete." : undefined);
    } catch (error) {
      const message = error instanceof Error && !(error instanceof TypeError) ? error.message : "Could not reach DotCode. Check the connection and try again.";
      feedback({ error: message });
      if (!(error instanceof TypeError)) reportPlan(plan, decision === "reject" ? "rejected" : "approved", message);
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
    return <section key={id} id={`plan-${id}`} className="chat-plan ap-review" data-pending={Boolean(reviewable && !busy)} tabIndex={-1} aria-label="Plan review">
      <header className="chat-plan-header">
        <span className="ap-section-label"><FileText size={15} aria-hidden="true" />{reviewable && !busy ? 'Proposed change' : 'Plan review'}</span>
        {plan && <h3>{plan.action === 'terminal' ? 'Run terminal command' : plan.action === 'adopt-service' ? 'Adopt existing service' : plan.action === 'repair-service' ? 'Repair service configuration' : plan.action === 'add-to-library' ? 'Add to Library' : 'components' in plan ? `Install ${plan.components.length} Components` : 'Review the requested change'}</h3>}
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
        <div className="ap-review-actions"><button type="button" className="ap-button ap-primary" disabled={!!decidingPlan} onClick={() => void decidePlan(pending, "approve")}>Approve</button><button type="button" className="ap-button" disabled={!!decidingPlan} onClick={() => void decidePlan(pending, "reject")}>Reject</button></div>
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
          const installer = card.source && catalog && !card.referenceBadge && <InstallerControls item={card.source} onChanged={catalog.refreshInventory} onInstall={kind => startInstall(card, kind)} installDisabled={blocked} />;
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
          drafts={migrationDrafts} setDrafts={setMigrationDrafts} onAttach={attachWorkspace} onRefresh={catalog?.refreshUnmanaged} onPrepareMigration={prepareMigration} preparingDisabled={!!owner}
          sampleRepoSearch={catalog ? undefined : query => searchSampleRepositories(query).map(repo => ({ ...repo, githubUrl: `https://github.com/${repo.repo}`, primaryLanguage: repo.language ?? '' }))} />)}
      </main>
      <div ref={assistantDock} className="assistant-dock" />
      {createPortal(<aside id="assistant" className="assistant" aria-label="Assistant" hidden={!chatOpen} {...assistantDrop} onKeyDown={event => {
        if (event.key !== "Escape" || deleteSessionDialog.current?.open) return;
        if (historyOpen) { event.preventDefault(); setHistoryOpen(false); historyButton.current?.focus(); }
        else if (!discoveryOpen) closeChat();
      }}>
        {dockedPreview ? <AssistantPrototype docked onClose={closeChat} attachmentRef={attachToDock} inputRef={chatInput} /> : <>
        <div className="ap-shell ap-a ap-docked">
        <header className="ap-dock-header"><h2>Assistant</h2>{(!catalog || profile?.demo) && <span>{catalog ? 'Demo' : 'Preview'}</span>}
          <button type="button" className="ap-icon" title="New session" aria-label="New session" onClick={startNewChat}><Plus size={17} /></button>
          <button ref={historyButton} type="button" className="ap-icon" title="Chat history" aria-label="Chat history" aria-expanded={historyOpen} aria-controls="chat-history" onClick={() => setHistoryOpen(open => !open)}><History size={17} /></button>
          <button type="button" className="ap-icon" title="Delete current session" aria-label="Delete current session" disabled={deletionBlocked(chat) || (chatHistory.chats.length === 1 && !retained.includes(chat))} onClick={() => requestSessionDeletion(chat)}><Trash2 size={16} aria-hidden="true" /></button>
          <button type="button" className="ap-icon" title="Close assistant" onClick={closeChat} aria-label="Close assistant"><X size={17} /></button>
        </header>
        <div className="ap-workspace"><div className="ap-conversation">
        <section className="ap-sessions" aria-label="Sessions"><div className="ap-session-list">
          {chatHistory.chats.map(entry => <button key={entry.id} type="button" className="ap-session" aria-current={entry === chat ? 'true' : undefined}
            onClick={() => showChat({ ...chatHistory, activeId: entry.id })}>
            <span className="ap-session-title" title={chatTitle(entry)}>{chatTitle(entry)}</span>
            <span className={`ap-status ${entry.pending ? liveState === 'Approval needed' ? 'wait' : 'live' : ''}`}><i />{entry.pending ? liveState : outcome(entry)}</span>
          </button>)}
        </div></section>
        <div className="ap-conversation-main">
        {!historyOpen && <div className="ap-context ap-dock-status chat-turn-bar" role="group" aria-label="Conversation shortcuts">
          <span className={`ap-status ${approval || awaitingReview.length ? 'wait' : chatPending ? 'live' : ''}`} role="status"><i />
            {codex.error ? 'Disconnected' : catalog && !codex.status ? 'Checking…' : catalog && (unavailable || !codex.status?.available) ? 'Unavailable' : approval || awaitingReview.length ? 'Approval needed' : chatPending ? liveState : owner ? 'Busy in another session' : outcome(chat) || 'Ready'}
          </span>
          {codex.error ? <button className="ap-button ap-quiet ap-review-jump" onClick={codex.reconnect}>Reconnect</button>
            : approval ? <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpToChat('chat-approval')}>Review change <ArrowRight size={14} /></button>
            : awaitingReview.length ? <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpToChat(`plan-${awaitingReview[0].id}`)}>Review change <ArrowRight size={14} /></button>
            : decidingPlan && visiblePlan(decidingPlan.id) ? <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpToChat(`plan-${decidingPlan.id}`)}>Plan in progress</button>
            : chatPending ? <><span className="ap-current" title={action?.label}>{action?.label ?? 'Thinking…'}</span>
              <button className="ap-button ap-quiet ap-review-jump" aria-label="Go to current activity" title="Go to current activity" onClick={() => jumpToChat('chat-current-turn')}><ArrowRight size={14} /></button></>
            : latestReply ? <button className="ap-button ap-quiet ap-review-jump" onClick={() => jumpToChat('chat-latest-reply')}>Latest reply <ArrowRight size={14} /></button>
            : <span className="ap-current">{catalog ? options.mode === 'read' ? 'Read only' : 'Ask before changes' : 'Sample workspace'}</span>}
          {!decidingPlan && !chatPending && !awaitingReview.length && latestPlanResult && visiblePlan(latestPlanResult) && <button className="ap-button ap-quiet" onClick={() => jumpToChat(`plan-${latestPlanResult}`)}>Latest Plan result</button>}
        </div>}
        {codex.error && <p className="chat-history-warning" role="alert">{codex.error}</p>}
        {unavailableReason && <p className="chat-history-warning" role="status">{unavailableReason}</p>}
        {historyIssue && <p className="chat-history-warning" role="status">{historyIssue}</p>}
        <section id="chat-history" className="chat-history" aria-labelledby="chat-history-title" hidden={!historyOpen}>
          <header><h3 id="chat-history-title">Chat history</h3><p>{catalog ? "Saved in this browser" : "Sample workspace only"}</p></header>
          {retained.length > 0 ? <ul>{retained.map(entry => <li key={entry.id}>
            <button type="button" className="chat-history-session" aria-current={entry.id === chat.id ? "true" : undefined} onClick={() => {
              showChat({ ...chatHistory, activeId: entry.id });
            }}><MessageSquare size={15} aria-hidden="true" /><span title={chatTitle(entry)}>{chatTitle(entry)}</span>{entry.id === chat.id && <small>Current</small>}</button>
            <button type="button" className="icon-button chat-history-delete" title={deletionBlocked(entry) ? 'Wait until the session is idle' : 'Delete session'}
              aria-label={`Delete session: ${chatTitle(entry)}`} disabled={deletionBlocked(entry)} onClick={() => requestSessionDeletion(entry)}><Trash2 size={15} aria-hidden="true" /></button>
          </li>)}</ul> : <p className="chat-history-empty">No conversations yet. Send a message to start one.</p>}
        </section>
        <div key={chat.id} ref={chatLog} className="chat-messages ap-scroll ap-transcript" role="log" aria-label="Conversation" hidden={historyOpen} onScroll={event => {
          const log = event.currentTarget;
          if (!historyOpen) followChat.current = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
        }}>
          <div className="ap-thread">
          {!messages.length && !pendingPrompt && <div className="chat-intro">
            <h3>{context ? context.name : "What would you like to manage?"}</h3>
            <p>{profile?.demo ? "Try the synthetic port conflict. This demo does not inspect your machine." : context?.description || "Ask about a repository, check your local tools, or prepare a Plan to review."}</p>
            <div className="chat-prompts">{(profile?.demo ? [["Diagnose fixture port conflict", "Diagnose the fixture port conflict."]] : catalog
              ? [["Review installed tools", "Review the tools I have installed"], ["Check service status", "Which of my services are running?"]]
              : [["Review installed tools", "Review the tools I have installed"], ["Plan a migration", "Help me plan a migration for 9router"]]
            ).map(([label, prompt]) => <button key={label} className="chat-suggestion" onClick={() => { setDraft(prompt); focusComposer(); }}><span>{label}</span><ArrowRight size={14} /></button>)}</div>
          </div>}
          {(pendingPrompt ? [...messages, pendingPrompt] : messages).map((message, index) => <article key={index} id={message === latestReply ? "chat-latest-reply" : undefined} tabIndex={message === latestReply ? -1 : undefined} className={`ap-message chat-message ${message.role}${message.role === "user" && !message.automatic ? " ap-user" : ""}`} aria-label={message.role === "user" ? "You" : message.installResult ? 'DotCode' : "Assistant"}>
            {message.installResult ? <div className="chat-prose">
              <strong>Install result</strong>
              <p>{message.text.split('\n\n')[0]}</p>
              {message.installResult.launchers.map(path => <p key={path}>Launcher: <code>{path}</code></p>)}
              {message.text.split('\n\n').slice(1).map(paragraph => <p key={paragraph}>{paragraph}</p>)}
            </div> : message.automatic ? <p className="chat-automatic">{message.text.split("\n")[0]}</p> : message.role === "user" ? <>
              {!!message.references?.length && <ul className="chat-message-references" aria-label="Message attachments">{message.references.map(({ kind, label }, index) => {
                const repository = kind === "repository" || kind === "install";
                const Icon = repository ? Github : kind === "service" ? Server : kind === "model" ? Cpu : HardDrive;
                return <li key={index}><Icon size={17} aria-hidden="true" /><span><small>{kind === "install" ? "Install context" : kind === "repository" ? "GitHub repository" : attachmentKinds[kind]}</small><strong>{label}</strong></span></li>;
              })}</ul>}
              {!!message.images?.length && <ul className="chat-images" aria-label="Sent images">{message.images.map((image, index) => <li key={index}>
                {'url' in image ? <img src={image.url} alt={image.name} title={image.name} /> : <span><Paperclip size={14} aria-hidden="true" />{image.name}</span>}
              </li>)}</ul>}
              {message.text && <p>{message.text}</p>}
            </> : <>
              <div className="ap-message-meta" aria-hidden="true"><MessageSquare size={14} />Assistant</div>
              <ChatPlan plan={message.plan ?? []} />
              <ChatActivity steps={message.steps ?? []} />
              {message.interrupted ? <p className="chat-error" role="status">{message.text}</p> : <ChatReply text={message.text} />}
              {message.planIds?.map(reviewPlan)}
              {!!message.choices?.length && message.choiceGeneration === scope.choiceGeneration && !pendingPrompt && index === messages.length - 1 && <div className="chat-choices" role="group" aria-label="Suggested answers">
                {message.choices.map(choice => <button key={choice.label} className="chat-choice" disabled={chatPending} onClick={() => answerChoice(choice, message)}><strong>{choice.label}</strong>{choice.description && <span>{choice.description}</span>}</button>)}
                <small>Or type your own answer. Choosing does not approve a Plan.</small>
              </div>}
              {!message.interrupted && <CopyText text={message.text} label="Copy response" />}
            </>}
          </article>)}
          {otherPlanIds.length > 0 && <div className="chat-message assistant" aria-label="Other Plans">{otherPlanIds.map(reviewPlan)}</div>}
          {chatPending && <div id="chat-current-turn" className="ap-message chat-message assistant" tabIndex={-1}>
            <div className="ap-message-meta" aria-hidden="true"><MessageSquare size={14} />Assistant</div>
            <ChatPlan plan={codex.current?.plan ?? []} live={!codex.error} />
            <ChatActivity steps={steps ?? []} status={chatStatus} paused={approval ? "Waiting for approval" : codex.error ? "Disconnected" : undefined} />
            {approval && <ApprovalCard approval={approval} decide={decision => void codex.decide(decision)} busy={!codex.canStop} />}
            {codex.current?.reply && <ChatReply text={codex.current.reply} />}
          </div>}
          {chatPending && codex.current?.followUps?.map((entry, index) => <div key={index} className="chat-follow-up">
            <article className="ap-message chat-message user ap-user" aria-label="You"><p>{entry.text}</p>
              <small className="chat-follow-up-state">{entry.state === 'queued' ? 'Queued · Claude reads it after the current reply' : 'Sent to Claude'}</small></article>
            {entry.reply && <article className="ap-message chat-message assistant" aria-label="Assistant"><ChatReply text={entry.reply} /></article>}
          </div>)}
        </div></div>
        {!historyOpen && <div className="ap-compose-wrap">
        {installCardId && !context && catalog?.catalogLoaded && <div className="chat-context"><div><span>Install Card is no longer in the Library.</span><button type="button" className="icon-button" aria-label="Remove repository context" disabled={chatPending} onClick={() => { setContextRepo(null); setInstallCardId(null); focusComposer(); }}><X size={13} /></button></div></div>}
        {context && <div className="chat-context"><div><Github size={14} /><strong>{context.name}</strong><button className="icon-button" aria-label="Remove repository context" disabled={chatPending} onClick={() => { setContextRepo(null); setInstallCardId(null); focusComposer(); }}><X size={13} /></button></div><span>{context.repo}</span><div className="context-actions">{!catalog && !context.referenceBadge && context.state !== "unmanaged" && (context.state === "available" ? ["install"] as const : [context.state === "enabled" ? "disable" : "enable"] as const).map(action => <button key={action} className="button" disabled={context.backend === "—"} onClick={() => { const result = act(context, action); setMessages(previous => [...previous, { role: "assistant", text: `${result} Simulated action; your machine is unchanged.` }]); }}>{actionLabels[action]} {context.name}</button>)}<span className={`status ${context.state}`}><span className="status-dot" />{context.referenceBadge ? "Not installable" : stateLabels[context.state]}</span></div></div>}
        <form className="chat-composer ap-composer" onSubmit={submitChat}
          onPaste={event => {
            if (!canAttachImages) return;
            const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'));
            if (!files.length) return;
            if (!event.clipboardData.getData('text/plain')) event.preventDefault();
            void addImages(files);
          }}
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = canAttachImages ? 'copy' : 'none'; } }}
          onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); void addImages(Array.from(event.dataTransfer.files)); } }}>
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
          {draftImages.length > 0 && <ul className="chat-images" aria-label="Attached images">{draftImages.map((image, index) => <li key={index}>
            <img src={image.url} alt={image.name} title={image.name} />
            <button type="button" className="ap-icon" aria-label={`Remove ${image.name}`} onClick={() => {
              updateChat(current => ({ draftImages: current.draftImages?.filter(entry => entry !== image) }));
              focusComposer();
            }}><X size={14} aria-hidden="true" /></button>
          </li>)}</ul>}
          {imageUploadError && <p className="chat-image-error" role="alert">{imageUploadError}</p>}
          {followUpError && chatPending && <p className="chat-image-error" role="alert">{followUpError}</p>}
          {catalog && <input ref={imagePicker} type="file" accept={imageTypes.join(',')} multiple hidden aria-label="Choose images" onChange={event => {
            void addImages(Array.from(event.currentTarget.files ?? []));
            event.currentTarget.value = '';
          }} />}
          <label className="sr-only" htmlFor="chat-input">Message assistant</label>
          <textarea ref={chatInput} id="chat-input" value={draft} onChange={event => setDraft(event.target.value)} placeholder={codex.acceptsFollowUps ? "Queue a message for Claude…" : claude ? "Ask Claude Code…" : "Add context or ask a follow-up…"} rows={1} maxLength={4000} readOnly={chatPending && !codex.acceptsFollowUps} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} />
          <div className="ap-compose-actions">
            {catalog && <button type="button" className="ap-icon ap-mode" title="Attach images" aria-label="Attach images" disabled={!canAttachImages} onClick={() => imagePicker.current?.click()}><Paperclip size={16} aria-hidden="true" /></button>}
            {catalog ? <><ModeToggle options={options} change={options => updateChat(() => ({ options }))} locked={chatPending} />
              <FolderPicker key={chat.id} options={options} change={options => updateChat(() => ({ options }))} locked={chatPending} /></>
              : <span className="ap-drop-hint"><Paperclip size={15} />Drop to attach</span>}
            <span className="ap-compose-spacer" />
            {catalog && <ModelPicker key={chat.id} options={options} change={options => updateChat(() => ({ options }))} locked={!!owner}
              claude={claude} claudeModel={claudeModel} status={codex.status} choose={(agent, options, claudeModel) => {
                const selection = { agent, options, claudeModel };
                if (!messages.length || (agent === 'Claude Code') === claude) updateChat(() => selection);
                else {
                  const next = { ...newChat(), ...selection };
                  showChat({ activeId: next.id, chats: [next, ...retained] });
                }
              }} />}
            {chatPending && !(codex.acceptsFollowUps && draft.trim()) ? <button className="ap-button ap-send ap-stop" disabled={!codex.canStop} type="button" aria-label="Stop response" onClick={() => { void codex.stop(); focusComposer(); }}><Square size={14} fill="currentColor" /></button>
              : <button className="ap-button ap-send" type="submit" disabled={chatPending ? false : (!draft.trim() && !draftImages.length) || blocked || imageUploadPending}
                aria-label={chatPending ? "Queue message" : "Send message"}><ArrowUp size={17} /></button>}
          </div>
        </form>
        </div>}
        </div></div></div></div>
        <WorkspaceDialog title="Delete session?" dialogRef={deleteSessionDialog} onClose={() => setDeleteSessionId(undefined)}>
          <form className="workspace-form delete-session-form" onSubmit={event => { event.preventDefault(); deleteSession(); }}>
            <p>Permanently delete <strong>{sessionToDelete && chatTitle(sessionToDelete)}</strong> from this browser? Other sessions and Plans stay unchanged.</p>
            {historyIssue && <p className="library-error" role="alert">{historyIssue}</p>}
            <footer><button type="button" className="button" autoFocus onClick={() => deleteSessionDialog.current?.close()}>Cancel</button><button type="submit" className="button danger" disabled={!sessionToDelete || deletionBlocked(sessionToDelete)}>Delete session</button></footer>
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
