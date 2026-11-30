import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createRequire } from 'node:module';
const { ContentCache } = createRequire(import.meta.url)('../src/main/content-cache.cjs');

test('完整图片缓存复用、损坏缓存重新获取，失败不生成可信结果', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-content-cache-'));
  try {
    const image = await sharp({ create: { width: 32, height: 48, channels: 3, background: '#456' } }).png().toBuffer();
    let requests = 0;
    const cache = new ContentCache(dir, { fetchImpl: async url => { requests++; return url.endsWith('/bad') ? new Response('bad', { status: 200 }) : new Response(image, { status: 200 }); } });
    const first = await cache.get('https://example.test/image');
    assert.equal(first.ok, true); assert.equal(first.cacheHit, false); assert.equal(first.width, 32);
    assert.equal((await cache.get('https://example.test/image')).cacheHit, true); assert.equal(requests, 1);
    const file = (await fs.readdir(dir)).find(name => name.endsWith('.image'));
    await fs.writeFile(path.join(dir, file), 'broken');
    assert.equal((await cache.get('https://example.test/image')).cacheHit, false); assert.equal(requests, 2);
    await assert.rejects(cache.get('https://example.test/bad'));
    assert.equal((await fs.readdir(dir)).some(name => name.endsWith('.part')), false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('429后同主机在等待期内不再请求', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-content-limit-'));
  try {
    let requests = 0;
    const cache = new ContentCache(dir, { fetchImpl: async () => { requests++; return new Response('', { status: 429, headers: { 'retry-after': '10' } }); } });
    assert.equal((await cache.get('https://example.test/a')).code, 'rate-limited');
    assert.equal((await cache.get('https://example.test/b')).code, 'rate-limited');
    assert.equal(requests, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('相同图片地址在不同来源页上下文不复用缓存', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-content-context-'));
  try {
    const image = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#123' } }).png().toBuffer();
    let requests = 0;
    const cache = new ContentCache(dir, { fetchImpl: async () => { requests++; return new Response(image); } });
    await cache.get('https://example.test/image', 'https://example.test/first');
    await cache.get('https://example.test/image', 'https://example.test/second');
    assert.equal(requests, 2);
    assert.equal((await cache.get('https://example.test/image', 'https://example.test/first')).cacheHit, true);
    assert.equal(requests, 2);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('缓存请求使用共享限流记录，重建实例后仍然遵守等待时间', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-content-shared-limit-'));
  try {
    const limits = {}; let requests = 0;
    const options = { fetchImpl: async () => { requests++; return new Response('', { status: 429, headers: { 'retry-after': '10' } }); },
      rateLimits: async () => limits, setRateLimit: async (host, until) => { limits[host] = until; } };
    assert.equal((await new ContentCache(dir, options).get('https://example.test/a')).code, 'rate-limited');
    assert.equal((await new ContentCache(dir, options).get('https://example.test/b')).code, 'rate-limited');
    assert.equal(requests, 1);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
