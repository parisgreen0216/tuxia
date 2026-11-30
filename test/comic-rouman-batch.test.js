import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { ComicBookService } from '../src/main/comic-book-service.cjs';
import { ChapterSourceRegistry, RoumanSourceAdapter, restoreRoumanImage } from '../src/main/chapter-sources.cjs';
import { chapterDirectoryName } from '../src/main/comic-parser.cjs';
import { validateImageFile } from '../src/main/comic-downloader.cjs';

const catalogUrl = 'https://rouman5.com/books/testbook';
const chapterUrl = `${catalogUrl}/0`;
const loadingFixture = new URL('./fixtures/rouman-loading.jpg', import.meta.url);
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const imageUrl = (number) => `https://v1.rmcdn13.xyz/m/test/wm:0/sr:0/${Buffer.from(`page-${number}`).toString('base64url')}.jpg`;

async function setup(context, count = 3) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-rouman-batch-'));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const loading = await fs.readFile(loadingFixture);
  const good = await sharp({ create: { width: 120, height: 180, channels: 3, background: '#bdedfa' } }).jpeg().toBuffer();
  const broken = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00]);
  const requests = new Map();
  const bodies = new Map(Array.from({ length: count }, (_, index) => [imageUrl(index + 1), good]));
  const fetchImpl = async (url) => {
    requests.set(url, (requests.get(url) || 0) + 1);
    if (url === chapterUrl) {
      const urls = Array.from({ length: count }, (_, index) => imageUrl(index + 1));
      return new Response(`<title>第1話</title><img src="/loading.jpg">imagePaths:$R[25]=${JSON.stringify(urls)}`, { headers: { 'content-type': 'text/html' } });
    }
    return new Response(bodies.get(url) || 'missing', { status: bodies.has(url) ? 200 : 404,
      headers: { 'content-type': bodies.has(url) ? 'image/jpeg' : 'text/plain' } });
  };
  const chapter = { order: 0, name: '第1話-测试', title: '测试', number: 1, kind: 'numbered', url: chapterUrl };
  const catalog = { workTitle: 'ROUMAN测试漫画', catalogUrl, chapterCount: 1, duplicateNumbers: [], chapters: [chapter] };
  const service = (more = {}) => {
    const item = new ComicBookService({ sourceRegistry: new ChapterSourceRegistry([new RoumanSourceAdapter({ fetchImpl })]), minFreeBytes: 0, ...more });
    item.identify = async () => catalog;
    return item;
  };
  const work = path.join(root, catalog.workTitle);
  const chapterPath = path.join(work, chapterDirectoryName(chapter));
  return { root, work, chapterPath, loading, good, broken, bodies, requests, service, chapter };
}

test('普通整本下载复用 ROUMAN 真实清单；相同内容的两个合法页位均保留', async (context) => {
  const f = await setup(context);
  const result = await f.service().startBook({ catalogUrl, rootDirectory: f.root, selectedOrders: [0] });
  assert.equal(result.status, 'complete');
  assert.equal(result.chapters[0].successCount, 3);
  assert.deepEqual((await fs.readdir(f.chapterPath)).sort(), ['001.jpg', '002.jpg', '003.jpg']);
  assert.equal((await validateImageFile(path.join(f.chapterPath, '001.jpg'))).sha256, digest(f.good));
  assert.equal(f.requests.get(chapterUrl), 1);
  assert.equal(f.requests.get('https://rouman5.com/loading.jpg'), undefined);
  const verified = await f.service().verifyBook(f.work);
  assert.equal(verified.status, 'complete');
});

test('旧任务误报完整时，复核发现占位图；重试只备份并补回错误页', async (context) => {
  const f = await setup(context);
  await f.service().startBook({ catalogUrl, rootDirectory: f.root, selectedOrders: [0] });
  const originalGoodHash = digest(await fs.readFile(path.join(f.chapterPath, '001.jpg')));
  const taskFile = path.join(f.work, '.tuxia-comic-task.json');
  const task = JSON.parse(await fs.readFile(taskFile, 'utf8'));
  await fs.writeFile(path.join(f.chapterPath, '002.jpg'), f.loading);
  task.chapters[0].pages[1].validation = await validateImageFile(path.join(f.chapterPath, '002.jpg'));
  await fs.writeFile(taskFile, JSON.stringify(task));
  const checked = await f.service().verifyBook(f.work);
  assert.equal(checked.status, 'partial');
  assert.deepEqual(checked.chapters[0].failedPages, [2]);
  const firstRequests = f.requests.get(imageUrl(1));
  const thirdRequests = f.requests.get(imageUrl(3));
  const resumed = await f.service().resumeBook(f.work, true);
  assert.equal(resumed.status, 'complete');
  assert.equal(f.requests.get(imageUrl(1)), firstRequests);
  assert.equal(f.requests.get(imageUrl(3)), thirdRequests);
  assert.equal(digest(await fs.readFile(path.join(f.chapterPath, '001.jpg'))), originalGoodHash);
  assert.equal((await validateImageFile(path.join(f.chapterPath, '002.jpg'))).sha256, digest(f.good));
  const backupDir = path.join(f.chapterPath, '.tuxia-placeholder-backup');
  const backupFiles = await fs.readdir(backupDir);
  assert.equal(backupFiles.length, 1);
  assert.equal(digest(await fs.readFile(path.join(backupDir, backupFiles[0]))), digest(f.loading));
});

test('没有任务记录的旧目录仅允许用户选中的已证实占位图，不覆盖正常图', async (context) => {
  const f = await setup(context);
  await fs.mkdir(f.chapterPath, { recursive: true });
  await fs.writeFile(path.join(f.chapterPath, '001.jpg'), f.good);
  await assert.rejects(f.service().startBook({ catalogUrl, rootDirectory: f.root, selectedOrders: [0] }), /已有非 Loading 图片/);
  assert.equal(digest(await fs.readFile(path.join(f.chapterPath, '001.jpg'))), digest(f.good));
  await assert.rejects(fs.access(path.join(f.work, '.tuxia-comic-task.json')));
  await fs.writeFile(path.join(f.chapterPath, '001.jpg'), f.loading);
  const repaired = await f.service().startBook({ catalogUrl, rootDirectory: f.root, selectedOrders: [0] });
  assert.equal(repaired.status, 'complete');
  assert.equal((await validateImageFile(path.join(f.chapterPath, '001.jpg'))).sha256, digest(f.good));
});

test('图片响应是 Loading 或损坏 JPEG 不计成功，页码仍固定', async (context) => {
  const f = await setup(context, 4);
  f.bodies.set(imageUrl(2), f.loading);
  f.bodies.set(imageUrl(3), f.broken);
  const result = await f.service().startBook({ catalogUrl, rootDirectory: f.root, selectedOrders: [0] });
  assert.equal(result.status, 'partial');
  assert.deepEqual(result.chapters[0].failedPages, [2, 3]);
  assert.deepEqual((await fs.readdir(f.chapterPath)).sort(), ['001.jpg', '004.jpg']);
  assert.equal((await f.service().verifyBook(f.work)).status, 'partial');
});

test('ROUMAN 共用还原入口直接拒绝 Loading 指纹', async () => {
  const bytes = await fs.readFile(loadingFixture);
  await assert.rejects(restoreRoumanImage(bytes, imageUrl(1)), /Loading/);
});

test('ROUMAN 普通下载暂停并重建服务后只补未完成页位', async (context) => {
  const f = await setup(context, 8);
  let worker;
  let paused = false;
  worker = f.service({ onProgress: (event) => {
    if (!paused && event.phase === 'page') { paused = true; worker.pause(); }
  } });
  const first = await worker.startBook({ catalogUrl, rootDirectory: f.root, selectedOrders: [0] });
  assert.equal(first.status, 'paused');
  const completed = (await worker.readTask(f.work)).chapters[0].pages.filter(page => page.status === 'success');
  assert.ok(completed.length > 0 && completed.length < 8);
  const prior = new Map(completed.map(page => [page.pageNumber, f.requests.get(imageUrl(page.pageNumber))]));
  const resumed = await f.service().resumeBook(f.work);
  assert.equal(resumed.status, 'complete');
  for (const [page, count] of prior) assert.equal(f.requests.get(imageUrl(page)), count);
  assert.equal((await fs.readdir(f.chapterPath)).filter(name => /^\d+\.jpg$/.test(name)).length, 8);
});
