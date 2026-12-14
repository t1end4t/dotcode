// The app uses the Library UI with persisted Cards; standalone prototype mode keeps its fixtures.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { createRoot } from "react-dom/client";
import { ArrowRight, ArrowUpRight, BookOpen, Check, ChevronDown, Download, Github, HardDrive, Library, MessageSquare, Monitor, PanelRightClose, PanelRightOpen, Plus, Search, Settings, Star, Terminal, Upload, X, Zap } from "lucide-react";
import "./index.css";
import { readApiJson, useCatalog } from "./useCatalog";
import { InstallerControls, Models, Services, displayVersion, installationState, primaryReceipt, type InstallKind } from "./installer";
import { PreviewServices, PreviewModels, Unmanaged, WorkspaceDialog, sampleServices, sampleModels, type MigrationDraft } from "./components/LocalWorkspace";
import { attachmentKey, attachmentKinds, workspaceAttachmentLimit, workspaceDrop, type WorkspaceAttachment } from "./workspaceAttachment";
import { readSetup, writeSetup, setupFileLimit, type SetupEntry } from "./setup";
import { AttachRepoButton, GitHubSearch, repoDrag, repoDrop, repoKey } from "./components/GitHubSearch";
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
const stateLabels = { available: "Not installed", enabled: "Installed · Enabled", disabled: "Installed · Disabled", unmanaged: "Installed · Unmanaged", conflict: "Installed · Conflict" };
const kindLabels = { cli: "CLI", "desktop-app": "Desktop app", skill: "Skill", mcp: "MCP", subagent: "Subagent", plugin: "Plugin" };
const icons = { cli: Terminal, "desktop-app": Monitor, skill: BookOpen, mcp: MessageSquare, subagent: MessageSquare, plugin: BookOpen };
// Workspace navigation prototype. Keep Library and existing /#plan-… links intact.
const workspaceViews = [["library", "Library"], ["services", "Services"], ["models", "Models"], ["unmanaged", "Unmanaged"]] as const;
const actionLabels = { install: "Install", enable: "Enable", disable: "Disable", uninstall: "Uninstall" };
const repoLabel = (url: string) => url.slice("https://github.com/".length).replace(/\/$/, "").replace(/\.git$/i, "");
type PlanComponent = { componentId: string; description: string; version: string };
type Plan = { id: string; action: string; expiresAt: number } & (PlanComponent | { description: string; components: PlanComponent[] });
type Choice = { label: string; description: string };
type ChatRequest = { message: string; githubUrls?: string[]; installCardId?: string; workspace?: Pick<WorkspaceAttachment, 'id' | 'kind'>[] };
type Message = { role: "user" | "assistant"; text: string; planIds?: string[]; choices?: Choice[]; scope?: string; choiceGeneration?: number };

function ConnectedLibrary() {
  const catalog = useCatalog();
  return <Prototype catalog={catalog} />;
}

function Prototype({ catalog }: { catalog?: ReturnType<typeof useCatalog> }) {
  const [hash, setHash] = useState(() => window.location.hash);
  const [view, viewLabel] = workspaceViews.find(([id]) => hash === `#${id}`) ?? workspaceViews[0];
  const main = useRef<HTMLElement>(null);
  const [demoCards, setCards] = useState(initialCards);
  const cards: Card[] = catalog ? catalog.items.map<Card>(item => {
    const badges = item.detection?.badges ?? [];
    const primary = primaryReceipt(item.installedComponents);
    const referenceBadge = !item.installed && badges.length === 1 ? badges.find(badge => badge === "Hook" || badge === "Library") : undefined;
    const kind = primary?.kind ?? item.kind ?? (badges.includes("Plugin") ? "plugin" : badges.includes("Skill") ? "skill" : badges.includes("MCP") ? "mcp" : badges.includes("AppImage") ? "desktop-app" : badges.some(badge => ["CLI", "npm CLI", "Nix flake"].includes(badge)) ? "cli" : badges.includes("Subagent") ? "subagent" : undefined);
    return { name: item.name, repo: item.repo, description: item.description, kind: referenceBadge ? undefined : kind, referenceBadge, language: item.primaryLanguage, avatar: item.iconUrl ?? `https://github.com/${encodeURIComponent(item.repo.split('/')[0])}.png?size=80`,
      backend: primary?.recipe.backend ?? (item.receipt ? /nix/i.test(item.receipt.method) ? "nix" : /npm/i.test(item.receipt.method) ? "npm" : item.receipt.method : "—"), version: item.currentVersion ?? "—",
      state: installationState(item), source: item };
  }).sort((a, b) => (a.kind ?? "").localeCompare(b.kind ?? "") || a.name.localeCompare(b.name)) : demoCards;
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const [status, setStatus] = useState("all");
  const [chatOpen, setChatOpen] = useState(() => !catalog && matchMedia('(min-width: 801px)').matches);
  const [contextRepo, setContextRepo] = useState<string | null>(null);
  const [scope, setScope] = useState<Parameters<typeof updateChatScope>[0]>({ githubUrls: [], installCardId: null, choiceGeneration: 0 });
  const { githubUrls: attachments, installCardId, workspace: workspaceAttachments = [] } = scope;
  const setAttachments = (change: (previous: string[]) => string[]) =>
    setScope(previous => updateChatScope(previous, { githubUrls: change(previous.githubUrls) }));
  const didAttachInDiscovery = useRef(false);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [chatPending, setChatPending] = useState(false);
  const [chatError, setChatError] = useState("");
  // Install waits here while the page is not paired.
  const [pendingInstall, setPendingInstall] = useState<{ card: Card; kind?: InstallKind } | null>(null);
  // Follow-up answers after Install stay in that Card's context so the Assistant can finalize the Plan.
  const setInstallCardId = (id: string | null) => setScope(previous => updateChatScope(previous, { installCardId: id }));
  const [plans, setPlans] = useState<Plan[]>([]);
  const [planNotice, setPlanNotice] = useState("");
  const [planError, setPlanError] = useState("");
  const [decidingPlan, setDecidingPlan] = useState(false);
  const plansHeading = useRef<HTMLHeadingElement>(null);
  // Held only by this page so reloads and other tabs must pair again.
  const [pairingToken, setPairingToken] = useState("");
  const [pairingDraft, setPairingDraft] = useState("");
  const [pairingError, setPairingError] = useState("");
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
  const chatSettings = useRef<HTMLButtonElement>(null);
  const chatToggle = useRef<HTMLButtonElement>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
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
  const hasLinkedPlan = plans.some(plan => hash === `#plan-${plan.id}`);
  useEffect(() => {
    if (!hasLinkedPlan) return;
    document.getElementById(hash.slice(1))?.focus();
  }, [hash, hasLinkedPlan]);

  const focusComposer = () => (chatInput.current ?? chatSettings.current)?.focus();
  const openSettings = (pair = false) => {
    settingsDialog.current?.showModal();
    if (pair) {
      const details = settingsDialog.current?.querySelector('details');
      if (details) details.open = true;
      settingsDialog.current?.querySelector<HTMLInputElement>('#assistant-token')?.focus();
    }
  };
  const clearSettings = () => {
    setupRequest.current++; setPairingDraft(""); setPairingError(""); setSetupPreview(null); setSetupError("");
    const details = settingsDialog.current?.querySelector('details');
    if (details) details.open = false;
  };
  const closeSettings = () => settingsDialog.current?.close();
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
  useEffect(() => { if (chatOpen && !addDialog.current?.open) focusComposer(); }, [chatOpen]);
  useEffect(() => { if (chatOpen) chatEnd.current?.scrollIntoView({ block: "nearest" }); }, [chatOpen, messages, chatPending, chatError]);
  useEffect(() => { if (uninstallRepo) uninstallDialog.current?.showModal(); }, [uninstallRepo]);
  const loadPlans = () => fetch("/api/installer/plans").then(readApiJson).then(data => setPlans(data.plans), () => {});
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
    setScope(previous => attachToChat(previous, url));
    setContextRepo(null);
    setPendingInstall(null);
    setChatOpen(true);
    if (addDialog.current?.open) didAttachInDiscovery.current = true;
    else if (chatOpen) focusComposer();
  };
  const attachWorkspace = (item: WorkspaceAttachment) => {
    if (chatPending || catalog && !['service', 'model', 'unmanaged'].includes(item.kind)) return;
    if (workspaceAttachments.some(entry => attachmentKey(entry) === attachmentKey(item))) { setChatOpen(true); if (chatOpen) focusComposer(); return; }
    if (workspaceAttachments.length >= workspaceAttachmentLimit) { setAnnouncement(`Attach up to ${workspaceAttachmentLimit} workspace items at a time.`); return; }
    setScope(previous => updateChatScope(previous, { workspace: [...(previous.workspace ?? []), item], installCardId: null }));
    setContextRepo(null);
    setPendingInstall(null);
    setChatOpen(true);
    if (chatOpen) focusComposer();
  };
  const assistantDrop = workspaceDrop(attachWorkspace, repoDrop(attachRepo));
  const closeChat = () => { setChatOpen(false); chatToggle.current?.focus(); };
  const requestUninstall = (card: Card, trigger: HTMLButtonElement) => { uninstallTrigger.current = trigger; setUninstallRepo(card.repo); };
  const closeUninstall = () => { uninstallDialog.current?.close(); setUninstallRepo(null); if (uninstallTrigger.current?.isConnected) uninstallTrigger.current.focus(); else chatToggle.current?.focus(); };
  const submitChat = async (event: React.FormEvent) => {
    event.preventDefault();
    const message = draft.trim();
    if (!message || chatPending || (catalog && !pairingToken)) return;
    const user: Message = { role: "user", text: `${chatPrefix}${message}` };
    if (!catalog) {
      const migration = /\b(migrate|migration|unmanaged|9router)\b/i.test(message);
      const review = /\b(review|installed|inventory)\b/i.test(message);
      if (migration) {
        const id = 'preview-migration';
        setPlans(previous => previous.some(plan => plan.id === id) ? previous : [...previous, { id, action: 'migration', expiresAt: Date.now() + 3_600_000, componentId: id, description: 'Review migration for 9router. Confirm a replacement source in Unmanaged before switching.', version: '' }]);
        setMessages(previous => [...previous, user, { role: 'assistant', text: 'I prepared a migration review. The existing service stays untouched.', planIds: [id] }]);
      } else setMessages(previous => [...previous, user, { role: 'assistant', text: review ? `${installed} repositories with installed tools, ${previewServices.length} configured services, and ${previewModels.length} model files in this sample workspace.` : 'No AI provider is connected in this preview. Try reviewing installed tools or planning a migration.' }]);
      setDraft("");
      return;
    }
    if (await sendChat(user, followUp(message))) setDraft("");
  };
  const activeScope = installCardId ? { installCardId } : { githubUrls: attachments,
    ...(workspaceAttachments.length && { workspace: workspaceAttachments.map(({ kind, id }) => ({ kind, id })) }) };
  const chatRepos = context ? [context.repo] : attachments.map(repoLabel);
  const chatReferences = [...chatRepos, ...(!installCardId ? workspaceAttachments.map(item => `${attachmentKinds[item.kind]}: ${item.label}`) : [])];
  const chatPrefix = chatReferences.length ? `[${chatReferences.join(", ")}] ` : "";
  const followUp = (message: string) => ({ message, ...activeScope });
  // A choice is the same as typing its label: it continues the conversation and never approves a Plan.
  const answerChoice = (choice: Choice) => {
    if (chatPending || !pairingToken) return;
    void sendChat({ role: "user", text: `${chatPrefix}${choice.label}` }, followUp(choice.label));
  };
  const sendChat = async (user: Message, request: ChatRequest, token = pairingToken, choiceGeneration = scope.choiceGeneration) => {
    const scopeKey = chatScope(request);
    setChatError("");
    setChatPending(true);
    setMessages(previous => [...previous, { ...user, scope: scopeKey }]);
    try {
      const response = await fetch("/api/ai/chat", {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ ...request,
          history: messages.filter(message => message.scope === scopeKey).slice(-8).map(({ role, text }) => ({ role, text: text.slice(0, 4000) })) }),
      });
      if (response.status === 401) setPairingToken("");
      const { reply, choices = [], plans: proposed = [] } = await readApiJson(response);
      if (typeof reply !== "string" || !reply.trim()) throw new Error("Codex returned an empty answer. Try again.");
      setMessages(previous => [...previous, { role: "assistant", text: reply, choices, scope: scopeKey, choiceGeneration, planIds: proposed.map((plan: Plan) => plan.id) }]);
      if (proposed.length) void loadPlans();
      return true;
    } catch (error) {
      setMessages(previous => previous.slice(0, -1));
      setChatError(error instanceof Error && !(error instanceof TypeError) ? error.message : "Could not reach DotCode. Check the connection and try again.");
      return false;
    } finally { setChatPending(false); }
  };
  // Install only opens chat with the Card; the server attaches the saved Card and a fresh Detector result.
  const startInstall = (card: Card, kind?: InstallKind, token = pairingToken) => {
    setContextRepo(card.repo); setChatOpen(true);
    if (!token || !card.source) { setInstallCardId(null); setPendingInstall({ card, kind }); requestAnimationFrame(focusComposer); return; }
    setPendingInstall(null); setInstallCardId(card.source.id);
    const message = kind === 'skill' ? `Help me choose which remaining skills to install from ${card.name}.` : kind === 'cli' ? `Install a CLI from ${card.name}.`
      : kind === 'desktop-app' ? `Install the AppImage desktop app from ${card.name}.`
      : kind === 'mcp' ? `Install an MCP server from ${card.name}.`
      : kind === 'subagent' ? `Help me choose a remaining subagent to install from ${card.name}.`
      : kind === 'plugin' ? `Help me choose a remaining plugin to install from ${card.name}.` : `Install ${card.name}.`;
    const choiceGeneration = updateChatScope(scope, { installCardId: card.source.id }).choiceGeneration;
    void sendChat({ role: "user", text: `[${card.repo}] ${message}` }, { message, installCardId: card.source.id }, token, choiceGeneration);
  };
  const decidePlan = async (plan: Plan, decision: "approve" | "reject") => {
    if (!catalog) {
      setPlans(previous => previous.filter(entry => entry.id !== plan.id));
      setAnnouncement(decision === 'approve' ? 'Review saved. No changes made.' : 'Plan rejected.');
      if (decision === 'approve' && plan.action === 'migration') window.location.hash = '#unmanaged';
      return;
    }
    setDecidingPlan(true); setPlanError(""); setPlanNotice("");
    try {
      const response = await fetch(`/api/installer/${decision}`, {
        method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${pairingToken}` }, body: JSON.stringify({ planId: plan.id }),
      });
      if (response.status === 401) setPairingToken("");
      await readApiJson(response);
      setPlanNotice(decision === "approve" ? "Plan applied. See the Card for its status." : "Plan rejected.");
      if (decision === "approve") await catalog?.refreshCatalog();
    } catch (error) {
      setPlanError(error instanceof Error && !(error instanceof TypeError) ? error.message : "Could not reach DotCode. Check the connection and try again.");
    } finally {
      await loadPlans();
      setDecidingPlan(false);
      plansHeading.current?.focus();
    }
  };
  const editRepoQuery = (value: string) => {
    setRepoInput(value); setRepoError(""); setRepoInvalid(false); setRepoResults(null);
  };
  const closeDiscovery = () => setDiscoveryOpen(false);
  const searchGitHub = (value = repoInput) => {
    const input = value.trim().replace(/^https:\/\/github\.com\//i, "").replace(/\/$/, "").replace(/\.git$/i, "");
    if (!input || input.includes("://")) {
      setRepoError("Enter a repository name or a GitHub URL."); setRepoInvalid(true); setRepoResults(null); return;
    }
    setRepoInvalid(false); setRepoError("");
    setRepoResults([...initialCards, { name: "bat", repo: "sharkdp/bat", description: "A cat clone with syntax highlighting and Git integration.", language: "Rust" }, { name: "Ollama", repo: "ollama/ollama", description: "Run language models locally.", language: "Go" }]
      .filter(card => `${card.repo} ${card.description}`.toLowerCase().includes(input.toLowerCase())));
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
      <div className="topbar-actions"><button type="button" className="icon-button" aria-label="Settings" title="Settings" onClick={() => openSettings()}><Settings size={18} /></button><button ref={chatToggle} {...assistantDrop} className={`button assistant-toggle ${chatOpen ? "is-active" : ""}`} aria-expanded={chatOpen} aria-controls="assistant" onClick={() => chatOpen ? closeChat() : setChatOpen(true)}>{chatOpen ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}<span>Assistant</span></button></div>
    </header>
    <div className="workspace">
      <main ref={main} id="workspace-content" className="library" tabIndex={-1}>
        {catalog?.inventoryError && (view === "library" || view === "services") && <p role="alert" className="library-error">{catalog.inventoryError}</p>}
        {view === "library" && <>
        <div className="library-heading"><div><h1>Library</h1><p>{cards.length} repositories <span> / </span> {installed} installed</p></div><button ref={addTrigger} className="button primary" onClick={() => { editRepoQuery(""); setDiscoveryOpen(true); setAnnouncement(""); }}><Plus size={16} />Add repository</button></div>
        {(plans.length > 0 || planNotice || planError) && <section className="unmanaged-inventory pending-plans" aria-labelledby="plans-heading">
          <h2 id="plans-heading" ref={plansHeading} tabIndex={-1}>Pending Plans</h2>
          {planNotice && <p role="status">{planNotice}</p>}
          {planError && <p role="alert" className="library-error">{planError}</p>}
          {catalog && !pairingToken && plans.length > 0 && <button className="button" onClick={() => openSettings(true)}>Open Settings to pair</button>}
          {plans.length ? <ul aria-label="Pending Plans">{plans.map(plan => <li key={plan.id} id={`plan-${plan.id}`} tabIndex={-1}>
            {'components' in plan ? <><strong>Install {plan.components.length} Components</strong>
              <ul>{plan.components.map(component => <li key={component.componentId}>{component.description} Version <code>{displayVersion(component.version)}</code></li>)}</ul></>
              : <><strong>{plan.description}</strong><br />{plan.action === "install" && <>Version <code>{displayVersion(plan.version)}</code> · </>}</>}
            Expires <time dateTime={new Date(plan.expiresAt).toISOString()}>{new Date(plan.expiresAt).toLocaleTimeString()}</time>
            <div className="plan-actions"><button className="button primary" disabled={decidingPlan || (Boolean(catalog) && !pairingToken)} onClick={() => void decidePlan(plan, "approve")}>Approve</button><button className="button" disabled={decidingPlan || (Boolean(catalog) && !pairingToken)} onClick={() => void decidePlan(plan, "reject")}>Reject</button></div>
          </li>)}</ul> : null}
        </section>}
        <div className="toolbar"><div className="status-tabs" role="group" aria-label="Installation status">{[["all", "All repositories", cards.length], ["installed", "Installed", installed], ["available", "Not installed", cards.filter(notInstalled).length]].map(([value, label, count]) => <button key={value} aria-pressed={status === value} className={status === value ? "active" : ""} onClick={() => setStatus(String(value))}>{label}<span>{count}</span></button>)}</div><div className="search-filters"><label className="search"><Search size={15} /><span className="sr-only">Search Library</span><input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Search repositories…" /></label><label className="kind-filter"><span className="sr-only">Kind</span><select value={kind} onChange={event => setKind(event.target.value)}><option value="all">All kinds</option>{Object.entries(kindLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select><ChevronDown size={13} /></label></div></div>
        {catalog && <div className="library-quick-filters"><button type="button" className="button" aria-pressed={kind === "desktop-app"} onClick={() => setKind(kind === "desktop-app" ? "all" : "desktop-app")}><Monitor size={15} />Desktop apps</button></div>}
        {catalog && !catalog.catalogLoaded ? <p role="status">Loading Library…</p> : visible.length ? <div className="card-grid">{visible.map(card => { const Icon = card.referenceBadge === "Hook" ? Zap : card.referenceBadge === "Library" ? Library : card.kind ? icons[card.kind] : Github; const url = card.source?.githubUrl ?? `https://github.com/${card.repo}`; return <article key={card.repo} className={`tool-card ${chatOpen && (contextRepo === card.repo || attachments.some(attached => repoKey(attached) === repoKey(url))) ? "in-context" : ""}`} aria-label={card.name} {...repoDrag(url)}>
          <header className="card-heading"><span className="owner-avatar">{catalog && card.avatar ? <img src={card.avatar} width="32" height="32" alt="" /> : <Github size={26} />}</span><div className="card-identity"><h2><a href={`https://github.com/${card.repo}`} target="_blank" rel="noreferrer">{card.name}<span className="sr-only"> (opens in a new tab)</span></a></h2><a className="owner" href={`https://github.com/${card.repo}`} target="_blank" rel="noreferrer"><span>{card.repo.split("/")[0]}</span><ArrowUpRight size={12} /><span className="sr-only"> (opens in a new tab)</span></a></div><span className="kind-label"><Icon size={12} />{card.referenceBadge ?? (card.kind ? kindLabels[card.kind] : "Unknown")}</span></header>
          <p className="card-description">{card.description}</p>
          {card.source && <div className="card-meta discovery-meta"><span><Star size={12} />{(card.source.stars ?? 0).toLocaleString("en-US")} stars</span><span>{card.language}</span>{card.source.latestReleaseAt && <span>Latest release: <time dateTime={card.source.latestReleaseAt}>{card.source.latestReleaseAt.slice(0, 10)}</time></span>}</div>}
          <div className="card-installation"><span className={`status ${card.state}`}><span className="status-dot" />{card.referenceBadge ? "Not installable" : stateLabels[card.state]}</span><span className="version">{card.state !== "available" ? <><code>{card.version}</code><span>{card.backend}</span></> : card.language || "Details unavailable"}</span></div>
          <footer className="card-actions"><AttachRepoButton repo={card.repo} onClick={() => attachRepo(url)} />{!card.referenceBadge && <div>{card.source && catalog ? <InstallerControls item={card.source} onChanged={catalog.refreshCatalog} onInstall={kind => startInstall(card, kind)} installDisabled={chatPending} /> : card.state === "available" ? <button className="button install-button" disabled={card.backend === "—"} title={card.backend === "—" ? "Installation details are unavailable in this prototype" : undefined} aria-label={`Install ${card.name}`} onClick={() => act(card, "install")}><Download size={14} />Install</button> : <><button className="text-button uninstall-button" aria-label={`Uninstall ${card.name}`} onClick={event => requestUninstall(card, event.currentTarget)}>Uninstall</button><button className="enable-switch" role="switch" aria-checked={card.state === "enabled"} aria-label={`Enable ${card.name}`} onClick={() => act(card, card.state === "enabled" ? "disable" : "enable")}><span className="sr-only">{card.state === "enabled" ? "Enabled" : "Disabled"}</span><span className="switch-track"><span /></span></button></>}</div>}</footer>
        </article>; })}</div> : <div className="empty"><Search size={24} /><h2>{cards.length ? "No matching repositories" : "Your Library is empty"}</h2><p>{cards.length ? "Try another search or clear your filters." : "Use Add repository to search GitHub and save your first Card."}</p>{cards.length > 0 && <button className="button" onClick={() => { setQuery(""); setKind("all"); setStatus("all"); }}>Clear filters</button>}</div>}
        </>}
        {!catalog && view === "services" && <PreviewServices clis={previewClis} services={previewServices} setServices={setPreviewServices} onAttach={attachWorkspace} />}
        {!catalog && view === "models" && <PreviewModels files={previewModels} setFiles={setPreviewModels} services={previewServices} onAttach={attachWorkspace} />}
        {catalog && view === "services" && <Services receipts={catalog.receipts} loaded={catalog.inventoryLoaded} onChanged={catalog.refreshInventory} onAttach={attachWorkspace} />}
        {catalog && view === "models" && <Models receipts={catalog.receipts} onChanged={catalog.refreshInventory} onAttach={attachWorkspace} />}
        {view === "unmanaged" && (catalog && (!catalog.unmanaged || 'error' in catalog.unmanaged) ? <>
          <div className="library-heading"><h1>Unmanaged</h1><button className="button" onClick={() => void catalog.refreshUnmanaged()}>Rescan</button></div>
          {catalog.unmanaged ? <p role="alert" className="library-error">Unmanaged scan unavailable: {catalog.unmanaged.error}</p> : <p role="status">Scanning…</p>}
        </> : <Unmanaged items={catalog?.unmanaged && 'items' in catalog.unmanaged ? catalog.unmanaged.items : undefined} warnings={catalog?.unmanaged && 'warnings' in catalog.unmanaged ? catalog.unmanaged.warnings : undefined}
          drafts={migrationDrafts} setDrafts={setMigrationDrafts} onAttach={attachWorkspace} onRefresh={catalog?.refreshUnmanaged} />)}
      </main>
      <div ref={assistantDock} className="assistant-dock" />
      {createPortal(<aside id="assistant" className="assistant" aria-label="Assistant" hidden={!chatOpen} {...assistantDrop} onKeyDown={event => { if (event.key === "Escape" && !discoveryOpen) closeChat(); }}>
        <header className="assistant-header"><div><MessageSquare size={16} /><h2>Assistant</h2></div><button className="icon-button" onClick={closeChat} aria-label="Close assistant"><PanelRightClose size={17} /></button></header>
        <div className="chat-messages" role="log" aria-label="Conversation">{!messages.length && <div className="chat-intro"><h3>{context ? context.name : "What would you like to manage?"}</h3>{context && <p>{context.description}</p>}{(!catalog || pairingToken) && <div className="chat-prompts">{[["Review installed tools", "Review the tools I have installed"], ["Plan a migration", "Help me plan a migration for 9router" ]].map(([label, prompt]) => <button key={label} className="chat-suggestion" disabled={chatPending} onClick={() => { setDraft(prompt); chatInput.current?.focus(); }}><span>{label}</span><ArrowRight size={14} /></button>)}</div>}</div>}{messages.map((message, index) => <div key={index} className={`chat-message ${message.role}`}><span>{message.role === "user" ? "You" : catalog ? "Assistant" : "Assistant · demo"}</span><p>{message.text}</p>{message.planIds?.map(id => <a key={id} className="text-button" href={`/#plan-${id}`} onClick={!catalog && matchMedia("(max-width: 800px)").matches ? closeChat : undefined}>Review Plan</a>)}{!!message.choices?.length && message.choiceGeneration === scope.choiceGeneration && index === messages.length - 1 && <div className="chat-choices" role="group" aria-label="Suggested answers">{message.choices.map(choice => <button key={choice.label} className="chat-choice" disabled={chatPending || !pairingToken} onClick={() => answerChoice(choice)}><strong>{choice.label}</strong>{choice.description && <span>{choice.description}</span>}</button>)}<small>Or type your own answer. Choosing does not approve a Plan.</small></div>}</div>)}{chatPending && <p className="chat-message" role="status">Waiting for Codex…</p>}{chatError && <p className="chat-message chat-error" role="alert">{chatError}</p>}<div ref={chatEnd} /></div>
        {context && <div className="chat-context"><div><Github size={14} /><strong>{context.name}</strong><button className="icon-button" aria-label="Remove repository context" disabled={chatPending} onClick={() => { setContextRepo(null); setInstallCardId(null); setPendingInstall(null); focusComposer(); }}><X size={13} /></button></div><span>{context.repo}</span><div className="context-actions">{!catalog && !context.referenceBadge && context.state !== "unmanaged" && (context.state === "available" ? ["install"] as const : [context.state === "enabled" ? "disable" : "enable"] as const).map(action => <button key={action} className="button" disabled={context.backend === "—"} onClick={() => { const result = act(context, action); setMessages(previous => [...previous, { role: "assistant", text: `${result} Simulated action; your machine is unchanged.` }]); }}>{actionLabels[action]} {context.name}</button>)}<span className={`status ${context.state}`}><span className="status-dot" />{context.referenceBadge ? "Not installable" : stateLabels[context.state]}</span></div></div>}
        {attachments.length > 0 && context && catalog && <p id="attachment-scope" className="chat-scope-note">Remove Install context to ask about attached repositories.</p>}
        {attachments.length > 0 && <ul className="chat-context chat-attachments" aria-label="Attached repositories" aria-describedby={context && catalog ? "attachment-scope" : undefined}>{attachments.map(url => <li key={url}>
          <span>{repoLabel(url)}</span><button type="button" className="icon-button" aria-label={`Remove ${repoLabel(url)} from chat`} onClick={() => {
            setAttachments(previous => previous.filter(attached => attached !== url));
            focusComposer();
          }}><X size={13} aria-hidden="true" /></button>
        </li>)}</ul>}
        {!installCardId && workspaceAttachments.length > 0 && <ul className="chat-context chat-attachments workspace-attachments" aria-label="Attached workspace items">{workspaceAttachments.map(item => <li key={attachmentKey(item)} title={item.id}>
          <span><small>{attachmentKinds[item.kind]}</small>{item.label}</span><button type="button" className="icon-button" disabled={chatPending} aria-label={`Remove ${item.label} (${attachmentKinds[item.kind]}) from chat`} onClick={() => { setScope(previous => updateChatScope(previous, { workspace: previous.workspace?.filter(entry => attachmentKey(entry) !== attachmentKey(item)) })); focusComposer(); }}><X size={13} aria-hidden="true" /></button>
        </li>)}</ul>}
        {catalog && !pairingToken ? <div className="chat-composer chat-connect"><p>Connect Assistant to send messages.</p><button ref={chatSettings} className="button" onClick={() => openSettings(true)}><Settings size={15} />Open Settings</button></div> :
        <form className="chat-composer" onSubmit={submitChat}><label className="sr-only" htmlFor="chat-input">Message assistant</label><textarea ref={chatInput} id="chat-input" value={draft} onChange={event => setDraft(event.target.value)} placeholder="Ask about your tools…" rows={3} maxLength={4000} readOnly={chatPending} onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} /><div><span>{catalog ? "" : "Sample workspace · no AI connected"}</span><button className="send-button" type="submit" disabled={!draft.trim() || chatPending} aria-label="Send message"><ArrowRight size={16} /></button></div></form>}
      </aside>, assistantHost)}
    </div>
    <WorkspaceDialog title="Settings" dialogRef={settingsDialog} onClose={clearSettings}>
      <section className="settings-section" aria-labelledby="assistant-settings">
        <h3 id="assistant-settings"><MessageSquare size={16} />Assistant</h3>
        {catalog ? pairingToken ? <div className="settings-row"><span>Paired for this page</span><button className="button" onClick={() => { setPairingToken(''); setPendingInstall(null); }}>Disconnect</button></div> :
          <details className="workspace-disclosure"><summary>Pair this page</summary><form className="workspace-form" onSubmit={event => {
            event.preventDefault();
            const value = pairingDraft.trim();
            if (!/^[\w-]{43}$/.test(value)) { setPairingError('Paste the 43-character pairing token.'); return; }
            setPairingToken(value); setChatError(''); closeSettings();
            requestAnimationFrame(() => { if (chatOpen) focusComposer(); else chatToggle.current?.focus(); });
            if (pendingInstall) startInstall(pendingInstall.card, pendingInstall.kind, value);
          }}><label htmlFor="assistant-token">Pairing token<input id="assistant-token" type="password" autoComplete="off" spellCheck={false} value={pairingDraft} onChange={event => { setPairingDraft(event.target.value); setPairingError(''); }} aria-invalid={Boolean(pairingError)} aria-describedby="assistant-token-help" /></label><p id="assistant-token-help">Paste the token from <code>DOTCODE_HOME/assistant-token</code> (default <code>~/.dotcode</code>). It stays in this page until you reload.</p>{pairingError && <p role="alert" className="library-error">{pairingError}</p>}<footer><button className="button primary" disabled={!pairingDraft.trim()}>Pair</button></footer></form></details> : <p>No AI provider connected in this preview.</p>}
      </section>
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

createRoot(document.getElementById("root")!).render(import.meta.env.MODE === "prototype" ? <Prototype /> : <ConnectedLibrary />);
