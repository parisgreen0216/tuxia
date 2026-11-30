import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import sharp from 'sharp';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { GalleryTaskService, TASK_NAME } = require('../src/main/gallery-task-service.cjs');

async function fixture() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-gallery-task-'));
  const bytes = await sharp({ create: { width: 64, height: 80, channels: 3, background: '#557799' } }).jpeg().toBuffer();
  const hits = new Map();
  let broken = false;
  const server = http.createServer((request, response) => {
    hits.set(request.url, (hits.get(request.url) || 0) + 1);
    if (broken && request.url === '/2.jpg') { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<html>bad</html>'); return; }
    response.writeHead(200, { 'content-type': 'image/jpeg' }); response.end(bytes);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const items = [1,2,3].map((n, i) => ({ id: String(n), order: i, url: `${base}/${n}.jpg`, sourcePage: `${base}/detail/${n}`, format: 'jpg' }));
  const params = { directory, galleryUrl: `${base}/gallery`, title: '测试相册', startNumber: 1, items, webpSaveMode: 'original' };
  return { directory, bytes, hits, items, params, setBroken: value => { broken = value; }, close: async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(directory, { recursive: true, force: true });
  } };
}

test('429 按 Retry-After 暂停后续请求，提前恢复不发请求，允许后仅补缺页', async () => {
  const f = await fixture();
  try {
    let limited = true;
    const hits = [];
    const service = new GalleryTaskService({ managerFactory: onProgress => {
      const { DownloadManager } = require('../src/main/download-manager.cjs');
      return new DownloadManager({ concurrency: 1, maxAttempts: 3, stopOnRateLimit: true, onProgress,
        fetchImpl: async (url, options) => {
          hits.push(new URL(url).pathname);
          if (limited && url.endsWith('/2.jpg')) return new Response('', { status: 429, headers: { 'retry-after': '2' } });
          return fetch(url, options);
        } });
    } });
    const first = await service.start(f.params);
    assert.equal(first.status, 'paused'); assert.equal(first.pauseReason, 'rate-limited');
    assert.equal(first.successCount, 1); assert.deepEqual(hits, ['/1.jpg', '/2.jpg']);
    const again = await service.start(f.params);
    assert.equal(again.status, 'paused'); assert.deepEqual(hits, ['/1.jpg', '/2.jpg']);
    // Let the real wait expire; editing one task cannot clear the shared host wait.
    await new Promise(resolve=>setTimeout(resolve,Math.max(0,first.retryAt-Date.now())+20));limited = false;
    const done = await service.start(f.params);
    assert.equal(done.status, 'complete'); assert.deepEqual(hits, ['/1.jpg', '/2.jpg', '/2.jpg', '/3.jpg']);
    assert.equal(f.hits.get('/1.jpg'), 1);
  } finally { await f.close(); }
});

test('429等待跨任务和服务重启保留，另一任务提前开始不请求同一主机', async () => {
  const f = await fixture();
  try {
    const rateLimitPath = path.join(f.directory, 'isolated-rate-limits.json');
    let calls = 0;
    const factory = onProgress => {
      const { DownloadManager } = require('../src/main/download-manager.cjs');
      return new DownloadManager({ concurrency: 1, stopOnRateLimit: true, onProgress,
        fetchImpl: async () => { calls++; return new Response('', { status: 429, headers: { 'retry-after': '30' } }); } });
    };
    const first = await new GalleryTaskService({ rateLimitPath, managerFactory: factory }).start(f.params);
    assert.equal(first.pauseReason, 'rate-limited'); assert.equal(calls, 1);
    const restarted = new GalleryTaskService({ rateLimitPath, managerFactory: factory });
    const second = await restarted.start({ ...f.params, galleryUrl: `${new URL(f.params.galleryUrl).origin}/other`, startNumber: 4 });
    assert.equal(second.pauseReason, 'rate-limited'); assert.equal(calls, 1);
    assert.equal((await restarted.start({ ...f.params, galleryUrl: `${new URL(f.params.galleryUrl).origin}/other`, startNumber: 4 })).pauseReason, 'rate-limited');
    assert.equal(calls, 1);
    const otherDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-rate-other-'));
    try {
      const third = await new GalleryTaskService({ rateLimitPath, managerFactory: factory }).start({ ...f.params, directory: otherDirectory, galleryUrl: `${new URL(f.params.galleryUrl).origin}/third` });
      assert.equal(third.pauseReason, 'rate-limited'); assert.equal(calls, 1);
    } finally { await fs.rm(otherDirectory, { recursive: true, force: true }); }
  } finally { await f.close(); }
});

test('持续429无等待头采用保守等待，不会连续请求；取消后保留文件', async () => {
  const f = await fixture();
  try {
    let calls = 0;
    const { DownloadManager } = require('../src/main/download-manager.cjs');
    const service = new GalleryTaskService({ managerFactory: onProgress => new DownloadManager({
      concurrency: 1, stopOnRateLimit: true, onProgress,
      fetchImpl: async () => { calls++; return new Response('', { status: 429 }); }
    }) });
    const result = await service.start(f.params);
    assert.equal(result.status, 'paused'); assert.equal(calls, 1);
    assert.ok(result.retryAt - Date.now() > 50_000);
    await service.start(f.params); assert.equal(calls, 1);
    let cancelling;
    cancelling = new GalleryTaskService({ onProgress: p => { if (p.state === 'downloaded' && p.number === 1) cancelling.cancel(); } });
    const other = await fixture();
    try { const cancelled = await cancelling.start(other.params); assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.successCount, 1); }
    finally { await other.close(); }
  } finally { await f.close(); }
});

test('仅在本地文件通过校验后发布有编号的本地缩略图', async () => {
  const f = await fixture();
  try {
    const events = [];
    const service = new GalleryTaskService({ onProgress: p => events.push(p) });
    await service.start(f.params);
    const thumbs = events.filter(p => p.state === 'gallery-thumbnail');
    assert.equal(thumbs.length, 3);
    for (const event of thumbs) {
      assert.equal(event.filename, `${String(event.number).padStart(3, '0')}.jpg`);
      assert.match(event.imageUrl, /^data:image\/jpeg;base64,/);
      const meta = await sharp(Buffer.from(event.imageUrl.split(',')[1], 'base64')).metadata();
      assert.ok(meta.width <= 160 && meta.height <= 120);
    }
  } finally { await f.close(); }
});

test('套图按实际字节识别WebP并遵循保存设置，而非信任错误的响应类型', async () => {
  const f = await fixture();
  try {
    const webp = await sharp({ create: { width: 64, height: 80, channels: 3, background: '#445566' } }).webp().toBuffer();
    const { DownloadManager } = require('../src/main/download-manager.cjs');
    const { galleryActualExtension } = require('../src/main/gallery-task-service.cjs');
    const service = new GalleryTaskService({ managerFactory: onProgress => new DownloadManager({ concurrency: 1, stopOnRateLimit: true, onProgress,
      detectActualExtension: galleryActualExtension, fetchImpl: async () => new Response(webp, { status: 200, headers: { 'content-type': 'image/jpeg' } }) }) });
    const result = await service.start({ ...f.params, items: [f.items[0]], webpSaveMode: 'original' });
    assert.equal(result.successCount, 1);
    assert.deepEqual(await fs.readFile(path.join(f.directory, '001.webp')), webp);
  } finally { await f.close(); }
});

test('统一任务可保存并恢复SVG图片', async () => {
  const f = await fixture();
  try {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>');
    const { DownloadManager } = require('../src/main/download-manager.cjs');
    const { galleryActualExtension } = require('../src/main/gallery-task-service.cjs');
    const service = new GalleryTaskService({ managerFactory: onProgress => new DownloadManager({ onProgress, detectActualExtension: galleryActualExtension,
      fetchImpl: async () => new Response(svg, { status: 200, headers: { 'content-type': 'image/svg+xml' } }) }) });
    const result = await service.start({ ...f.params, items: [{ ...f.items[0], format: 'svg' }] });
    assert.equal(result.successCount, 1); assert.deepEqual(await fs.readFile(path.join(f.directory, '001.svg')), svg);
    assert.equal((await new GalleryTaskService().status(f.directory, f.params.galleryUrl)).successCount, 1);
  } finally { await f.close(); }
});

test('PNG编码ICO保留原格式并生成本地缩略图', async () => {
  const f = await fixture();
  try {
    const ico = await fs.readFile(new URL('../build/icon.ico', import.meta.url));
    const events = [];
    const { DownloadManager } = require('../src/main/download-manager.cjs');
    const { galleryActualExtension } = require('../src/main/gallery-task-service.cjs');
    const service = new GalleryTaskService({ onProgress: event => events.push(event), managerFactory: onProgress => new DownloadManager({ onProgress, detectActualExtension: galleryActualExtension,
      fetchImpl: async () => new Response(ico, { status: 200, headers: { 'content-type': 'image/x-icon' } }) }) });
    const result = await service.start({ ...f.params, items: [{ ...f.items[0], format: 'ico' }] });
    assert.equal(result.successCount, 1); assert.deepEqual(await fs.readFile(path.join(f.directory, '001.ico')), ico);
    assert.ok(events.some(event => event.state === 'gallery-thumbnail' && event.filename === '001.ico'));
  } finally { await f.close(); }
});

test('暂停、重启恢复、健康页跳过及重复开始不发起重复请求', async () => {
  const f = await fixture();
  try {
    let first;
    first = new GalleryTaskService({ onProgress: progress => {
      if (progress.state === 'downloaded' && progress.number === 1) first.pause();
    } });
    const paused = await first.start(f.params);
    assert.equal(paused.status, 'paused');
    assert.equal(paused.successCount, 1);
    assert.equal(await first.reservedMaximum(f.directory), 3);
    const restarted = new GalleryTaskService();
    assert.equal((await restarted.status(f.directory, f.params.galleryUrl)).successCount, 1);
    const complete = await restarted.start(f.params);
    assert.equal(complete.status, 'complete');
    assert.equal(complete.successCount, 3);
    assert.equal((await restarted.start(f.params)).successCount, 3);
    for (let n = 1; n <= 3; n++) {
      assert.equal(f.hits.get(`/${n}.jpg`), 1);
      assert.deepEqual(await fs.readFile(path.join(f.directory, `${String(n).padStart(3, '0')}.jpg`)), f.bytes);
    }
  } finally { await f.close(); }
});

test('HTML错误内容不标记成功，失败页保留编号并能仅补该页', async () => {
  const f = await fixture();
  try {
    f.setBroken(true);
    const service = new GalleryTaskService();
    const partial = await service.start(f.params);
    assert.equal(partial.status, 'partial');
    assert.equal(partial.successCount, 2);
    assert.equal(partial.failures[0].originalNumber, 2);
    assert.equal((await fs.readdir(f.directory)).some(name => name === '002.jpg'), false);
    f.setBroken(false);
    const complete = await service.start(f.params);
    assert.equal(complete.status, 'complete');
    assert.equal(f.hits.get('/1.jpg'), 1);
    assert.equal(f.hits.get('/3.jpg'), 1);
    assert.ok(f.hits.get('/2.jpg') > 1);
    assert.deepEqual((await fs.readdir(f.directory)).filter(name => /^\d+\.jpg$/.test(name)).sort(), ['001.jpg','002.jpg','003.jpg']);
  } finally { await f.close(); }
});

test('任务列表和按ID恢复不依赖重新输入网址', async () => {
  const f = await fixture();
  try {
    f.setBroken(true);
    const first = await new GalleryTaskService().start(f.params);
    const reopened = new GalleryTaskService();
    const list = await reopened.list(f.directory);
    assert.equal(list.length, 1); assert.equal(list[0].taskId, first.taskId);
    assert.equal(list[0].successCount, 2); assert.ok(list[0].createdAt);
    f.setBroken(false);
    const done = await reopened.resume(f.directory, list[0].taskId, 'test-request');
    assert.equal(done.successCount, 3); assert.equal((await reopened.list(f.directory)).length, 0);
    assert.equal(f.hits.get('/1.jpg'), 1);
  } finally { await f.close(); }
});

test('首次任务不覆盖已有编号图片', async () => {
  const f = await fixture();
  try {
    await fs.writeFile(path.join(f.directory, '001.jpg'), 'user file');
    await assert.rejects(new GalleryTaskService().start(f.params), /已有同编号/);
    assert.equal(await fs.readFile(path.join(f.directory, '001.jpg'), 'utf8'), 'user file');
    await assert.rejects(fs.access(path.join(f.directory, TASK_NAME)), { code: 'ENOENT' });
  } finally { await f.close(); }
});

test('已完成任务中本地文件损坏时撤销完整状态且不覆盖现有文件', async () => {
  const f = await fixture();
  try {
    await new GalleryTaskService().start(f.params);
    const target = path.join(f.directory, '002.jpg');
    await fs.writeFile(target, '<html>changed</html>');
    const reopened = new GalleryTaskService();
    const state = await reopened.status(f.directory, f.params.galleryUrl);
    assert.equal(state.status, 'partial');
    assert.equal(state.successCount, 2);
    const after = await reopened.start(f.params);
    assert.equal(after.status, 'partial');
    assert.equal(await fs.readFile(target, 'utf8'), '<html>changed</html>');
  } finally { await f.close(); }
});

test('异常退出后仅接管已完整写入的本任务页位，并清理本任务临时文件', async () => {
  const f = await fixture();
  try {
    let first;
    first = new GalleryTaskService({ onProgress: progress => {
      if (progress.state === 'downloaded' && progress.number === 1) first.pause();
    } });
    await first.start(f.params);
    const taskFile = path.join(f.directory, TASK_NAME);
    const task = JSON.parse(await fs.readFile(taskFile, 'utf8'));
    task.rows[1].status = 'downloading';
    task.status = 'running';
    await fs.writeFile(path.join(f.directory, '002.jpg'), f.bytes);
    const part = `.tuxia-${task.id}-2-0-1.part`;
    await fs.writeFile(path.join(f.directory, part), 'incomplete');
    await fs.writeFile(taskFile, JSON.stringify(task));
    const reopened = new GalleryTaskService();
    const state = await reopened.status(f.directory, f.params.galleryUrl);
    assert.equal(state.status, 'paused');
    assert.equal(state.successCount, 2);
    await assert.rejects(fs.access(path.join(f.directory, part)), { code: 'ENOENT' });
    const done = await reopened.start(f.params);
    assert.equal(done.successCount, 3);
    assert.equal(f.hits.get('/2.jpg'), undefined);
  } finally { await f.close(); }
});

test('同目录隔离两个任务，重启后按原编号补齐并保留健康文件', async () => {
  const f = await fixture();
  try {
    const base = new URL(f.params.galleryUrl).origin;
    const items = (count, prefix) => Array.from({ length: count }, (_, i) => ({ id: `${prefix}-${i}`, order: i, url: `${base}/${i === 24 && prefix === 'a' ? 2 : 1}.jpg`, sourcePage: `${base}/${prefix}`, format: 'jpg' }));
    const a = { ...f.params, galleryUrl: `${base}/a`, items: items(50, 'a') };
    const bItems = items(30, 'b'); bItems[4].url = `${base}/2.jpg`;
    const b = { ...f.params, galleryUrl: `${base}/a`, startNumber: 51, items: bItems };
    f.setBroken(true);
    const first = await new GalleryTaskService().start(a);
    assert.equal(first.successCount, 49); assert.equal(first.failures[0].originalNumber, 25);
    const completeB = await new GalleryTaskService().start(b);
    assert.equal(completeB.successCount, 29); assert.notEqual(first.taskId, completeB.taskId);
    const reopened = new GalleryTaskService();
    assert.equal((await reopened.all(f.directory)).length, 2);
    assert.equal((await reopened.list(f.directory, a.galleryUrl)).length, 2);
    await assert.rejects(reopened.status(f.directory, a.galleryUrl), /多个未完成任务/);
    assert.equal(await reopened.reservedMaximum(f.directory), 80);
    assert.equal((await reopened.status(f.directory, a.galleryUrl, null, first.taskId)).successCount, 49);
    const changed = [...a.items]; [changed[0], changed[24]] = [changed[24], changed[0]];
    await assert.rejects(reopened.start({ ...a, items: changed, taskId: first.taskId }), /清单或顺序/);
    await assert.rejects(reopened.start({ ...b, galleryUrl: `${base}/c`, startNumber: 25 }), /预留范围冲突/);
    const before = await fs.readFile(path.join(f.directory, '026.jpg'));
    f.setBroken(false);
    const restored = await reopened.start({ ...a, taskId: first.taskId });
    assert.equal(restored.successCount, 50);
    assert.deepEqual(await fs.readFile(path.join(f.directory, '025.jpg')), f.bytes);
    assert.deepEqual(await fs.readFile(path.join(f.directory, '026.jpg')), before);
    assert.equal((await reopened.status(f.directory, b.galleryUrl, null, completeB.taskId)).successCount, 29);
    assert.equal((await reopened.start({ ...b, taskId: completeB.taskId })).successCount, 30);
  } finally { await f.close(); }
});
