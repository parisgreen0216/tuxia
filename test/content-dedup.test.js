import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { groupExactContent, effectiveDeduplicatedIds } from '../src/renderer/content-dedup.js';

test('按已校验内容分组，不把失败、旧URL或相似但不同内容视作重复', () => {
  const items = ['a','b','c','d','e'].map((id, order) => ({ id, order, url: `https://example.test/${id}` }));
  const hash = 'a'.repeat(64), other = 'b'.repeat(64);
  const hashes = new Map([
    ['a', { url: items[0].url, valid: true, sha256: hash }],
    ['b', { url: items[1].url, valid: true, sha256: hash }],
    ['c', { url: items[2].url, valid: true, sha256: other }],
    ['d', { url: items[3].url, valid: false, sha256: hash }],
    ['e', { url: 'https://old.test/e', valid: true, sha256: hash }]
  ]);
  const result = effectiveDeduplicatedIds(items, hashes, () => true);
  assert.deepEqual(result.ids, ['a','c','d','e']);
  assert.equal(result.duplicateCount, 1);
  assert.deepEqual(result.pending, ['d','e']);
  assert.deepEqual(effectiveDeduplicatedIds(items, hashes, () => true, true).ids, ['a','b','c','d','e']);
  assert.deepEqual(effectiveDeduplicatedIds(items, hashes, item => item.id !== 'a').ids, ['b','c','d','e']);
  items[1].order = -1;
  assert.equal(groupExactContent(items, hashes).groups[0].representative, 'b');
});
