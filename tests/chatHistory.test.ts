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

test('image-only turns persist names without saving image bytes or draft attachments', () => {
  const chat = newChat();
  const image = { name: 'screenshot.png', size: 42, url: 'data:image/png;base64,private' };
  chat.draftImages = [image];
  const user = { role: 'user' as const, text: '', images: [image] };
  chat.pending = { id: 'pending', user, scope: '', choiceGeneration: 0 };
  chat.messages.push(user);
  const saved = writeChatHistory({ activeId: chat.id, chats: [chat] });
  assert.doesNotMatch(saved, /private|draftImages/);
  const [restored] = readChatHistory(saved).chats;
  assert.equal(chatTitle(restored), image.name);
  assert.deepEqual(restored.messages[0].images, [{ name: image.name }]);
  assert.deepEqual(restored.pending?.user.images, [{ name: image.name }]);
});

test('reload keeps a Claude turn on its chosen agent and model', () => {
  const chat = newChat();
  chat.agent = 'Claude Code';
  chat.claudeModel = 'local-opus';
  chat.pending = { id: 'pending', user: { role: 'user', text: 'Check services' }, scope: 'claude', choiceGeneration: 0 };
  const saved = writeChatHistory({ activeId: chat.id, chats: [chat] });
  assert.deepEqual(readChatHistory(saved).chats[0], chat);
  assert.throws(() => readChatHistory(saved.replace('Claude Code', 'unknown')), /Invalid chat history/);
});

test('reload keeps per-step evidence: note, approval and filtered output', () => {
  const chat = newChat();
  chat.messages.push({ role: 'user', text: 'Find the port' }, { role: 'assistant', text: 'Port 8080 is taken.', steps: [
    { id: 50, kind: 'command', title: 'ss -ltnp', note: 'List listening ports', approved: true, state: 'done', output: 'LISTEN 0 *:8080' },
    { id: 51, kind: 'search', title: 'port in /etc', state: 'failed', output: 'Permission denied' },
  ] });
  const saved = writeChatHistory({ activeId: chat.id, chats: [chat] });
  assert.deepEqual(readChatHistory(saved).chats[0].messages, chat.messages);
  assert.throws(() => readChatHistory(saved.replace('"note":"List listening ports"', '"note":1')), /Invalid chat history/);
});
