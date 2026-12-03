import { repoKey } from './components/GitHubSearch';

type Scope = { githubUrls?: string[]; installCardId?: string | null };

// History is reusable by scope; suggested answers belong to one visit to that scope.
export const chatScope = ({ installCardId, githubUrls = [] }: Scope) =>
  JSON.stringify(installCardId ? ['install', installCardId] : githubUrls.map(repoKey).sort());

type ChatScope = { githubUrls: string[]; installCardId: string | null; choiceGeneration: number };

export function updateChatScope(previous: ChatScope, change: Partial<Omit<ChatScope, 'choiceGeneration'>>): ChatScope {
  const next = { ...previous, ...change };
  return chatScope(next) === chatScope(previous) ? next : { ...next, choiceGeneration: previous.choiceGeneration + 1 };
}

export function attachToChat(previous: ChatScope, url: string): ChatScope {
  const key = repoKey(url);
  const githubUrls = previous.githubUrls.some(attached => repoKey(attached) === key) ? previous.githubUrls : [...previous.githubUrls, url];
  return updateChatScope(previous, { githubUrls, installCardId: null });
}
