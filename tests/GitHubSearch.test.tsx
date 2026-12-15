import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { GitHubSearch, GitHubResults } from '../frontend/src/components/GitHubSearch';
import { INITIAL_ITEMS } from '../frontend/src/data/items';

test('GitHub search exposes a labelled keyword/URL input and a search action without AI', () => {
  const html = renderToStaticMarkup(<GitHubSearch items={[]} onCatalogChanged={async () => {}} onAttach={() => {}} />);
  assert.match(html, /type="search"/);
  assert.match(html, /aria-label="Search GitHub"/);
  assert.match(html, /keyword or https:\/\/github.com\/owner\/repo/);
  assert.match(html, /type="submit"/);
  assert.match(html, />Search<\/button>/);
});

test('results show all requested metadata, Detector badges and duplicate-safe Add buttons', () => {
  const result = { ...INITIAL_ITEMS[0], iconUrl: 'https://avatars.githubusercontent.com/u/42?v=4', stars: 42, latestReleaseAt: '2026-11-20T12:00:00Z', detection: { checkedAt: '2026-11-21T12:00:00Z', commit: 'a'.repeat(40), badges: ['Skill'], skillPaths: [''] } };
  const html = renderToStaticMarkup(<GitHubResults results={[result]} items={[]} adding="" onAdd={() => {}} onAttach={() => {}} />);
  for (const text of [result.repo, result.description, result.primaryLanguage, '42 stars', 'Skill', '2026-11-20', `Add ${result.repo} to Library`]) assert.ok(html.includes(text), text);
  assert.ok(html.includes('<img src="https://avatars.githubusercontent.com/u/42?v=4"'));
  const added = renderToStaticMarkup(<GitHubResults results={[result]} items={[{ ...result, githubUrl: result.githubUrl.toUpperCase() + '.git/' }]} adding="" onAdd={() => {}} onAttach={() => {}} />);
  assert.match(added, /disabled=""/);
  assert.match(added, /In Library/);
  const empty = renderToStaticMarkup(<GitHubResults results={[]} items={[]} adding="" onAdd={() => {}} onAttach={() => {}} />);
  assert.match(empty, /No repositories found/);
});

test('migration search starts with a suggested query and only offers repository selection', () => {
  const result = INITIAL_ITEMS[0];
  const onSelect = () => {};
  const search = renderToStaticMarkup(<GitHubSearch initialQuery={result.name} onSelect={onSelect} />);
  assert.match(search, /aria-label="Find a replacement repository"/);
  assert.ok(search.includes(`value="${result.name}"`));
  const results = renderToStaticMarkup(<GitHubResults results={[result]} onSelect={onSelect} />);
  assert.ok(results.includes(`aria-label="Use ${result.repo} for migration"`));
  assert.doesNotMatch(results, /to Library|Attach .* to chat|Refresh detection/);
});

test('Search offers to refresh legacy evidence even when detection results are unchanged', () => {
  const legacy = { ...INITIAL_ITEMS[0], detection: { checkedAt: '2026-11-21T12:00:00Z', commit: 'a'.repeat(40), badges: ['Skill', 'npm CLI'], skillPaths: ['skills/review'] } };
  const verified = { ...legacy, detection: { ...legacy.detection, source: 'github-detector' as const } };
  const render = (result: typeof legacy, saved: typeof legacy) => renderToStaticMarkup(<GitHubResults results={[result]} items={[saved]} adding="" onAdd={() => {}} onAttach={() => {}} />);
  assert.match(render(verified, legacy), />Refresh detection<\/button>/);
  assert.doesNotMatch(render(verified, verified), />Refresh detection<\/button>/);
  assert.doesNotMatch(render(legacy, legacy), />Refresh detection<\/button>/);
});
