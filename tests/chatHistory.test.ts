import assert from 'node:assert/strict';
import test from 'node:test';
import { chatTitle, newChat, readChatHistory, writeChatHistory } from '../frontend/src/chatHistory';

test('history restores the selected conversation with its own attachments and excludes drafts', () => {
  const chat = newChat();
  chat.messages.push({ role: 'user', text: 'What can Orca do?', references: [{ kind: 'repository', label: 'stablyai/orca' }] });
  chat.scope.githubUrls = ['https://github.com/stablyai/orca'];
  chat.draft = 'not sent';
  const blank = newChat();
  const saved = writeChatHistory({ activeId: chat.id, chats: [chat, blank] });
  assert.doesNotMatch(saved, /not sent/);
  const restored = readChatHistory(saved);
  assert.deepEqual(restored, { activeId: chat.id, chats: [{ ...chat, draft: '' }] });
  assert.equal(chatTitle(restored.chats[0]), 'What can Orca do?');
  assert.throws(() => readChatHistory('{"chats":[null]}'), /Invalid chat history/);
});
