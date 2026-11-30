import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { ChapterVariantDownload } = require('../src/main/chapter-variant-download.cjs');
const { ChapterVariants } = require('../src/main/chapter-variants.cjs');

async function fixture(t, count = 4, delay = 0) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-online-version-'));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(home, '漫画');
  const original = path.join(root, '第014話 - 原始');
  await fs.mkdir(original, { recursive: true });
  const originalImage = await sharp({ create: { width: 22, height: 27, channels: 3, background: 'red' } }).jpeg().toBuffer();
  await fs.writeFile(path.join(original, '001.jpg'), originalImage);
  const task = { schemaVersion: 2, status: 'partial', work: { title: '漫画', catalogUrl: 'https://example.test/book' }, chapters: [{
    order: 13, name: '第014話 - 原始', directory: '第014話 - 原始', url: 'https://example.test/14',
    expectedPageCount: 5, status: 'partial', pages: []
  }] };
  const taskFile = path.join(root, '.tuxia-comic-task.json');
  await fs.writeFile(taskFile, JSON.stringify(task));
  const images = await Promise.all(Array.from({ length: count }, (_, index) => sharp({ create: {
    width: 30 + index, height: 40 + index, channels: 3, background: index % 2 ? 'blue' : 'green'
  } }).jpeg().toBuffer()));
  const url = 'https://source.test/chapter/14';
  const preview = { adapterId: 'mock', sourceUrl: url, sourceHost: 'source.test', title: '第14話', pageCount: count,
    pages: images.map((_, index) => ({ number: index + 1, key: `page-${index + 1}`, url: `https://images.test/${index + 1}.jpg`, scrambled: false })) };
  let requests = 0;
  const adapter = { id: 'mock', probe: async () => structuredClone(preview),
    fetchResponse: async (imageUrl) => { requests += 1; if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
      return new Response(images[Number(new URL(imageUrl).pathname.slice(1).replace('.jpg', '')) - 1], { status: 200, headers: { 'Content-Type': 'image/jpeg' } }); },
    restore: async (buffer) => ({ bytes: buffer, transformed: false }) };
  const registry = { probe: adapter.probe, byId: () => adapter };
  return { home, root, original, originalImage, taskFile, preview, registry, getRequests: () => requests };
}

// Windows 防病毒扫描和 Sharp 解码可能拖慢落盘；仍要求在有界时间内完成并逐页严格校验。
async function settled(service, id, timeout = 60000) {
  const deadline = Date.now() + timeout;
  let latest = null;
  while (Date.now() < deadline) {
    const state = await service.status(id);
    latest = state;
    if (!state.active && state.item) return state;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error(`在线章节任务超时：${JSON.stringify(latest)}`);
}

test('在线整话独立编号、完整校验、原始文件及任务不变，用户手动切换默认来源', async (t) => {
  const f = await fixture(t);
  const taskBefore = await fs.readFile(f.taskFile);
  const service = new ChapterVariantDownload({ registry: f.registry });
  const started = await service.start(f.root, 13, f.preview);
  const done = await settled(service, started.item.id);
  assert.equal(done.item.status, 'complete', done.error);
  assert.equal(done.item.complete, 4);
  assert.deepEqual(done.item.recent.map((page) => page.number).sort((a, b) => a - b), [1, 2, 3, 4]);
  const thumbnail = await service.thumbnail(started.item.id, 1);
  assert.match(thumbnail.imageUrl, /^data:image\/jpeg;base64,/);
  await assert.rejects(service.thumbnail(started.item.id, 99), /尚未完成保存/);
  const variants = new ChapterVariants(); await variants.open(f.root);
  const item = (await variants.list()).variants[0];
  assert.deepEqual((await variants.pages(item)).map((page) => page.name), ['001.jpg', '002.jpg', '003.jpg', '004.jpg']);
  assert.deepEqual(await fs.readFile(f.taskFile), taskBefore);
  assert.deepEqual(await fs.readFile(path.join(f.original, '001.jpg')), f.originalImage);
  assert.equal((await variants.list()).active[13], undefined);
  await variants.setActive(13, item.id);
  assert.equal((await variants.list()).active[13], item.id);
  await variants.setActive(13, 'original');
  assert.equal((await variants.list()).active[13], 'original');
  assert.equal(f.getRequests(), 4);
});

test('在线整话暂停后重新创建服务实例继续，仅补未完成页位', async (t) => {
  const f = await fixture(t, 12, 70);
  const first = new ChapterVariantDownload({ registry: f.registry, concurrency: 2 });
  const started = await first.start(f.root, 13, f.preview);
  await new Promise((resolve) => setTimeout(resolve, 180));
  const paused = await first.pause();
  assert.equal(paused.item.status, 'paused', paused.error);
  const saved = paused.item.complete;
  const second = new ChapterVariantDownload({ registry: f.registry, concurrency: 2 });
  const resumed = await second.resume(f.root, started.item.id);
  const done = await settled(second, resumed.item.id);
  assert.equal(done.item.status, 'complete', done.error);
  assert.equal(done.item.complete, 12);
  assert.ok(f.getRequests() >= 12 && f.getRequests() <= 16, `请求数 ${f.getRequests()}`);
  assert.ok(saved < 12);
});

test('预览后页位变化会阻止写入；取消中的任务保留独立记录且原任务不变', async (t) => {
  const f = await fixture(t, 8, 80);
  const taskBefore = await fs.readFile(f.taskFile);
  const changed = { probe: async () => ({ ...f.preview, pages: f.preview.pages.map((page, index) => index === 2 ? { ...page, key: 'different' } : page) }), byId: f.registry.byId };
  const rejected = new ChapterVariantDownload({ registry: changed });
  await assert.rejects(rejected.start(f.root, 13, f.preview), /清单已变化/);
  assert.equal((await new ChapterVariants().open(f.root)).variants.length, 0);
  const service = new ChapterVariantDownload({ registry: f.registry, concurrency: 2 });
  const started = await service.start(f.root, 13, f.preview);
  const stopped = await service.cancel();
  assert.equal(stopped.item.status, 'canceled');
  assert.deepEqual(await fs.readFile(f.taskFile), taskBefore);
  const resumed = new ChapterVariantDownload({ registry: f.registry, concurrency: 2 });
  await resumed.resume(f.root, started.item.id);
  assert.equal((await settled(resumed, started.item.id)).item.status, 'complete');
});
