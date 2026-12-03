import assert from 'node:assert/strict';
import test from 'node:test';
import { attachToChat, chatScope, updateChatScope } from '../frontend/src/chatScope';

const alpha = 'https://github.com/fixture/alpha';
const beta = 'https://github.com/fixture/beta';
const initial = { githubUrls: [], installCardId: null, choiceGeneration: 0 };

test('restoring an attachment scope restores its history key, not its choices', () => {
  const sent = updateChatScope(initial, { githubUrls: [alpha] });
  const removed = updateChatScope(sent, { githubUrls: [] });
  const restored = updateChatScope(removed, { githubUrls: [alpha] });

  assert.equal(chatScope(restored), chatScope(sent));
  assert.notEqual(restored.choiceGeneration, sent.choiceGeneration);
  assert.equal(updateChatScope(restored, { githubUrls: [`${alpha.toUpperCase()}.git/`] }).choiceGeneration, restored.choiceGeneration);
});

test('attaching switches from Install to the comparison scope without duplicating a repo', () => {
  const install = updateChatScope(initial, { installCardId: 'alpha', githubUrls: [alpha] });
  const attached = attachToChat(install, beta);
  const reattached = attachToChat(attached, `${beta.toUpperCase()}.git/`);

  assert.equal(attached.installCardId, null);
  assert.deepEqual(attached.githubUrls, [alpha, beta]);
  assert.equal(attached.choiceGeneration, install.choiceGeneration + 1);
  assert.deepEqual(reattached, attached);
  assert.equal(attachToChat(install, alpha).installCardId, null);
});

test('only effective scope changes invalidate Install choices', () => {
  const install = updateChatScope(initial, { installCardId: 'alpha' });
  const queued = updateChatScope(install, { githubUrls: [alpha, beta] });
  const unqueued = updateChatScope(queued, { githubUrls: [alpha] });

  assert.equal(queued.choiceGeneration, install.choiceGeneration);
  assert.equal(unqueued.choiceGeneration, install.choiceGeneration);
  assert.notEqual(updateChatScope(unqueued, { installCardId: null }).choiceGeneration, install.choiceGeneration);
  assert.notEqual(updateChatScope(unqueued, { installCardId: 'beta' }).choiceGeneration, install.choiceGeneration);
});
