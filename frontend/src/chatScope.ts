import { repoKey } from './components/GitHubSearch';
import { attachmentKey, type WorkspaceAttachment } from './workspaceAttachment';

type Scope = { githubUrls?: string[]; installCardId?: string | null; workspace?: Pick<WorkspaceAttachment, 'kind' | 'id'>[] };

// History is reusable by scope; suggested answers belong to one visit to that scope.
export const chatScope = ({ installCardId, githubUrls = [], workspace = [] }: Scope) =>
  JSON.stringify(installCardId ? ['install', installCardId] : [...githubUrls.map(repoKey).sort(), ...workspace.map(attachmentKey).sort()]);

type ChatScope = { githubUrls: string[]; installCardId: string | null; choiceGeneration: number; workspace?: WorkspaceAttachment[] };

export function updateChatScope(previous: ChatScope, change: Partial<Omit<ChatScope, 'choiceGeneration'>>): ChatScope {
  const next = { ...previous, ...change };
  return chatScope(next) === chatScope(previous) ? next : { ...next, choiceGeneration: previous.choiceGeneration + 1 };
}

export function attachToChat(previous: ChatScope, url: string): ChatScope {
  const key = repoKey(url);
  const githubUrls = previous.githubUrls.some(attached => repoKey(attached) === key) ? previous.githubUrls : [...previous.githubUrls, url];
  return updateChatScope(previous, { githubUrls, installCardId: null });
}
