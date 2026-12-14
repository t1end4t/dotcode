import assert from 'node:assert/strict';
import test from 'node:test';
import { readSetup, setupFormat, writeSetup } from '../frontend/src/setup';

test('portable setup round-trips only repository and Component references', () => {
  const entry = { repo: 'sharkdp/bat', installed: true, token: 'secret', components: [{ kind: 'cli' as const, name: 'bat', version: '0.25.0', command: '/tmp/bat' }] };
  const raw = JSON.stringify({ format: setupFormat, entries: [entry] });
  const clean = [{ repo: 'sharkdp/bat', components: [{ kind: 'cli', name: 'bat', version: '0.25.0' }] }];
  assert.deepEqual(readSetup(raw), clean);
  assert.deepEqual(readSetup(writeSetup([entry])), clean);
  assert.throws(() => readSetup(JSON.stringify({ format: setupFormat, entries: [entry, { ...entry, repo: 'Sharkdp/Bat' }] })), /more than once/);
  assert.throws(() => readSetup(JSON.stringify({ format: setupFormat, entries: [{ ...entry, repo: 'https://example.org/bat' }] })), /invalid repository/);
});
