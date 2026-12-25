import type { Activity, PlanStep } from './components/ChatReply';
import type { updateChatScope } from './chatScope';
import { attachmentKinds, type WorkspaceAttachment } from './workspaceAttachment';

export type Choice = { label: string; description: string };
export type ChatReference = { kind: 'repository' | 'install' | WorkspaceAttachment['kind']; label: string };
export type ChatImage = { name: string; url: string; size: number };
type ChatScope = Parameters<typeof updateChatScope>[0];
type SubmittedContext = Pick<ChatScope, 'githubUrls' | 'workspace'>;
export type Message = { role: 'user' | 'assistant'; text: string; references?: ChatReference[]; scope?: string; images?: (ChatImage | { name: string })[];
  turnId?: string; steps?: Activity[]; plan?: PlanStep[]; automatic?: boolean; planIds?: string[]; choices?: Choice[]; choiceGeneration?: number; submittedContext?: SubmittedContext; installResult?: { launchers: string[] }; interrupted?: boolean };
export type SessionOptions = { model?: string; effort?: string; mode: 'ask' | 'read'; cwd?: string };
export type PendingTurn = { id: string; user: Message; scope: string; choiceGeneration: number; submittedContext?: SubmittedContext };
type Chat = { agent?: 'Claude Code' | 'Codex'; claudeModel?: string; options?: SessionOptions; pending?: PendingTurn; id: string; messages: Message[]; scope: ChatScope; contextRepo: string | null; draft: string; draftImages?: ChatImage[] };
export type ChatHistory = { activeId: string; chats: Chat[] };
export const chatHistoryKey = 'dotcode_chat_history_v1';

export function newChat(): Chat {
  return { id: crypto.randomUUID(), messages: [], scope: { githubUrls: [], installCardId: null, choiceGeneration: 0 }, contextRepo: null, draft: '' };
}

export function chatTitle(chat: Chat) {
  const user = chat.messages.find(message => message.role === 'user') ?? chat.pending?.user;
  const title = (user ? user.text.trim() || user.images?.[0]?.name || '' : chat.draft.trim() || chat.draftImages?.[0]?.name || '').replace(/\s+/g, ' ');
  return title.length > 68 ? title.slice(0, 67) + '…' : title || 'Untitled chat';
}

const string = (value: unknown) => typeof value === 'string';
const list = (value: unknown, valid: (item: any) => boolean) => Array.isArray(value) && value.every(valid);
const optional = (value: unknown, valid: (item: any) => boolean) => value === undefined || valid(value);
const nullableString = (value: unknown) => value === null || string(value);
const kind = (value: unknown) => typeof value === 'string' && Object.hasOwn(attachmentKinds, value);
const generation = (value: unknown) => Number.isSafeInteger(value);
const validAttachments = (scope: any) => scope && list(scope.githubUrls, string)
  && optional(scope.workspace, entries => list(entries, ref => ref && kind(ref.kind) && string(ref.id) && string(ref.label)));
const validMessage = (item: any) => item && ['user', 'assistant'].includes(item.role) && string(item.text)
  && optional(item.turnId, string) && optional(item.scope, string) && optional(item.choiceGeneration, generation)
  && optional(item.submittedContext, validAttachments)
  && optional(item.interrupted, value => typeof value === 'boolean')
  && optional(item.installResult, result => result && list(result.launchers, string))
  && optional(item.images, entries => Array.isArray(entries) && entries.length <= 4 && list(entries, image => image && string(image.name) && image.url === undefined))
  && optional(item.references, entries => list(entries, ref => ref && (ref.kind === 'install' || ref.kind === 'repository' || kind(ref.kind)) && string(ref.label)))
  && optional(item.automatic, value => typeof value === 'boolean')
  && optional(item.steps, entries => list(entries, step => step && generation(step.id) && ['running', 'done', 'failed', 'declined'].includes(step.state)
    && ['tool', 'kind', 'title', 'note', 'output', 'diff'].every(key => optional(step[key], string)) && optional(step.approved, value => typeof value === 'boolean')))
  && optional(item.plan, entries => list(entries, entry => entry && string(entry.step) && ['pending', 'inProgress', 'completed'].includes(entry.status)))
  && optional(item.planIds, entries => list(entries, id => typeof id === 'string' && /^[\w-]+$/.test(id)))
  && optional(item.choices, entries => list(entries, choice => choice && string(choice.label) && string(choice.description)));

export function readChatHistory(raw: string | null): ChatHistory {
  const saved = JSON.parse(raw ?? '{"chats":[]}');
  if (!saved || !list(saved.chats, chat => chat && string(chat.id) && nullableString(chat.contextRepo) && list(chat.messages, validMessage)
    && optional(chat.agent, agent => agent === 'Claude Code' || agent === 'Codex') && optional(chat.claudeModel, string)
    && optional(chat.options, o => o && ['read', 'ask'].includes(o.mode) && optional(o.model, string) && optional(o.effort, string) && optional(o.cwd, string))
    && optional(chat.pending, p => p && string(p.id) && validMessage(p.user) && p.user.role === 'user' && string(p.scope)
      && generation(p.choiceGeneration) && optional(p.submittedContext, validAttachments))
    && validAttachments(chat.scope) && nullableString(chat.scope.installCardId) && generation(chat.scope.choiceGeneration))) {
    throw new Error('Invalid chat history');
  }
  const chats: Chat[] = saved.chats.map((chat: Chat) => ({ ...chat, draft: '' }));
  const active = chats.find(chat => chat.id === saved.activeId) ?? newChat();
  return { activeId: active.id, chats: chats.includes(active) ? chats : [active, ...chats] };
}

// ponytail: save image names only; use IndexedDB if previews must survive a reload.
export function writeChatHistory({ activeId, chats }: ChatHistory) {
  const savedMessage = (message: Message) => message.images ? { ...message, images: message.images.map(({ name }) => ({ name })) } : message;
  return JSON.stringify({ activeId, chats: chats.filter(chat => chat.messages.length || chat.pending).map(({ draft, draftImages, messages, pending, ...chat }) => ({
    ...chat, messages: messages.map(savedMessage), pending: pending && { ...pending, user: savedMessage(pending.user) },
  })) });
}
