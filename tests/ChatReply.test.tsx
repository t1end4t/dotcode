import React from 'react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { ChatReply } from '../frontend/src/components/ChatReply';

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
