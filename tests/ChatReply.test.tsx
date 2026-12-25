import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatActivity, ChatReply } from '../frontend/src/components/ChatReply';

test('assistant replies render Markdown and code without executing HTML or loading remote images', () => {
  const text = [
    '## Tools', '', '**ripgrep**', '', '```bash', 'rg --files', '```', '',
    '| Tool | Status |', '| --- | --- |', '| ripgrep | Ready |', '',
    '[Docs](https://example.test/docs) [unsafe](javascript:alert%281%29)', '',
    '![tracking pixel](https://example.test/pixel) <img src=x onerror=alert(1)>',
  ].join('\n');
  const html = renderToStaticMarkup(<ChatReply text={text} />);
  assert.match(html, /<h2>Tools<\/h2>/);
  assert.match(html, /<strong>ripgrep<\/strong>/);
  assert.match(html, /<code class="language-bash">rg --files\n<\/code>/);
  assert.match(html, /<table>/);
  assert.match(html, /href="https:\/\/example\.test\/docs" target="_blank" rel="noreferrer"/);
  assert.doesNotMatch(html, /<img|onerror|javascript:|example\.test\/pixel/);
});

test('Assistant activity names the failed attempt and the next action with a visible loader', () => {
  const html = renderToStaticMarkup(<ChatActivity status="Working on your request…" steps={[
    { id: 1, tool: 'service_status', state: 'failed' },
    { id: 2, tool: 'existing_service_status', state: 'running' },
  ]} />);
  assert.match(html, /<details class="ap-steps" open=""><summary>.*2 steps.*1 failed/);
  assert.match(html, /chat-spinner.*Working on your request…/);
  assert.match(html, /Check service status.*Failed.*Check existing user service.*Running/);
  const paused = renderToStaticMarkup(<ChatActivity status="Working…" paused="Waiting for approval" steps={[
    { id: 1, kind: 'file', title: '/fixture/notes.txt', diff: '+new line', state: 'running' },
  ]} />);
  assert.match(paused, /<details class="ap-step running"><summary>.*Edit notes.txt.*Waiting for approval.*<\/summary>.*\+new line/);
  assert.match(paused, /chat-spinner.*<span class="chat-shimmer">Waiting for approval<\/span>/);
  const finished = renderToStaticMarkup(<ChatActivity steps={[{ id: 1, tool: "service_status", state: "done" }]} />);
  assert.doesNotMatch(finished, /chat-spinner|chat-shimmer| open=/);
});

test('Assistant folds diff evidence without hiding the reply', () => {
  const html = renderToStaticMarkup(<ChatReply text={'Proposed change\n\n```diff\n-old\n+new\n```'} />);
  assert.match(html, /<p>Proposed change<\/p>.*<details[^>]*><summary>View diff<\/summary>.*\+new/s);
});
