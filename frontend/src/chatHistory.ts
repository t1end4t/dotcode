import type { Activity } from './components/ChatReply';
import type { updateChatScope } from './chatScope';
import { attachmentKinds, type WorkspaceAttachment } from './workspaceAttachment';

export type Choice = { label: string; description: string };
export type ChatReference = { kind: 'repository' | 'install' | WorkspaceAttachment['kind']; label: string };
export type Message = { role: 'user' | 'assistant'; text: string; references?: ChatReference[]; scope?: string;
  steps?: Activity[]; planIds?: string[]; choices?: Choice[]; choiceGeneration?: number; installResult?: { launchers: string[] }; interrupted?: boolean };
type Chat = { id: string; messages: Message[]; scope: Parameters<typeof updateChatScope>[0]; contextRepo: string | null; draft: string };
export type ChatHistory = { activeId: string; chats: Chat[] };
export const chatHistoryKey = 'dotcode_chat_history_v1';

export function newChat(): Chat {
  return { id: crypto.randomUUID(), messages: [], scope: { githubUrls: [], installCardId: null, choiceGeneration: 0 }, contextRepo: null, draft: '' };
}

export function chatTitle(chat: Chat) {
  const text = chat.messages.find(message => message.role === 'user')?.text ?? chat.draft;
  const title = text.trim().replace(/\s+/g, ' ');
  return title.length > 68 ? title.slice(0, 67) + '…' : title || 'Untitled chat';
}

const string = (value: unknown) => typeof value === 'string';
const list = (value: unknown, valid: (item: any) => boolean) => Array.isArray(value) && value.every(valid);
const optional = (value: unknown, valid: (item: any) => boolean) => value === undefined || valid(value);
const nullableString = (value: unknown) => value === null || string(value);
const kind = (value: unknown) => typeof value === 'string' && Object.hasOwn(attachmentKinds, value);
const generation = (value: unknown) => Number.isSafeInteger(value);
const validMessage = (item: any) => item && ['user', 'assistant'].includes(item.role) && string(item.text)
  && optional(item.scope, string) && optional(item.choiceGeneration, generation)
  && optional(item.interrupted, value => typeof value === 'boolean')
  && optional(item.installResult, result => result && list(result.launchers, string))
  && optional(item.references, entries => list(entries, ref => ref && (ref.kind === 'install' || ref.kind === 'repository' || kind(ref.kind)) && string(ref.label)))
  && optional(item.steps, entries => list(entries, step => step && generation(step.id) && string(step.tool) && ['running', 'done', 'failed'].includes(step.state)))
  && optional(item.planIds, entries => list(entries, id => typeof id === 'string' && /^[\w-]+$/.test(id)))
  && optional(item.choices, entries => list(entries, choice => choice && string(choice.label) && string(choice.description)));

export function readChatHistory(raw: string | null): ChatHistory {
  const saved = JSON.parse(raw ?? '{"chats":[]}');
  if (!saved || !list(saved.chats, chat => chat && string(chat.id) && nullableString(chat.contextRepo) && list(chat.messages, validMessage)
    && chat.scope && list(chat.scope.githubUrls, string) && nullableString(chat.scope.installCardId) && generation(chat.scope.choiceGeneration)
    && optional(chat.scope.workspace, entries => list(entries, ref => ref && kind(ref.kind) && string(ref.id) && string(ref.label))))) {
    throw new Error('Invalid chat history');
  }
  const chats: Chat[] = saved.chats.map((chat: Chat) => ({ ...chat, draft: '' }));
  const active = chats.find(chat => chat.id === saved.activeId) ?? newChat();
  return { activeId: active.id, chats: chats.includes(active) ? chats : [active, ...chats] };
}

// ponytail: browser-only history. Move to server storage if history needs to follow the workspace across origins.
export function writeChatHistory({ activeId, chats }: ChatHistory) {
  return JSON.stringify({ activeId, chats: chats.filter(chat => chat.messages.length).map(({ draft, ...chat }) => chat) });
}
