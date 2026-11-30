import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { ChapterVariants } = require('../src/main/chapter-variants.cjs');
const { OfficialChapters, readOfficialState, BACKUPS } = require('../src/main/official-chapters.cjs');
const { ComicInspector, pageKey } = require('../src/main/comic-inspector.cjs');
const { ComicBookService } = require('../src/main/comic-book-service.cjs');
const { ReaderService } = require('../src/main/reader-service.cjs');
const { createReaderProgressStore } = require('../src/main/reader-progress.cjs');

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-official-'));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(home, '漫画');
  const names = ['第001話 - 一', '第002話 - 二'];
  for (const name of names) await fs.mkdir(path.join(root, name), { recursive: true });
  const image = async (directory, name, color) => sharp({ create: { width: 40, height: 50, channels: 3, background: color } })
    .toFormat(path.extname(name).slice(1) === 'jpg' ? 'jpeg' : path.extname(name).slice(1)).toFile(path.join(directory, name));
  await image(path.join(root, names[0]), '001.jpg', 'red');
  await image(path.join(root, names[1]), '001.jpg', 'green');
  const task = { schemaVersion: 2, status: 'partial', work: { title: '漫画', catalogUrl: 'https://example.test/comic' }, selectedOrders: [0, 1], chapters: names.map((name, order) => ({
    order, name, directory: name, url: `https://example.test/chapter/${order + 1}`, expectedPageCount: order ? 3 : 2,
    pageCountConfirmed: true, status: 'incomplete', missingPages: [], duplicatePages: [], pages: Array.from({ length: order ? 3 : 2 }, (_, index) => ({
      pageNumber: index + 1, status: index ? 'failed' : 'success', savedFile: index ? null : '001.jpg',
      candidates: [], validation: null, retryCount: 0
    }))
  })) };
  const taskFile = path.join(root, '.tuxia-comic-task.json');
  await fs.writeFile(taskFile, JSON.stringify(task));
  const source = path.join(home, '替代'); await fs.mkdir(source);
  await image(source, '01.jpg', 'blue'); await image(source, '02.png', 'yellow'); await image(source, '03.webp', 'white');
  return { home, root, names, source, image, taskFile };
}

test('整话替换备份原章节，正式目录只含替代版；原任务历史不伪造', async (t) => {
  const f = await fixture(t);
  const before = await fs.readFile(f.taskFile);
  const old = await fs.readFile(path.join(f.root, f.names[1], '001.jpg'));
  const variants = new ChapterVariants(); await variants.open(f.root);
  const item = await variants.importLocal(1, f.source, await variants.inspectLocal(1, f.source));
  const official = new OfficialChapters(); await official.open(f.root);
  const plan = await official.plan(1, item.id);
  assert.equal(plan.originalCount, 1); assert.equal(plan.count, 3); assert.equal(plan.order, 1);
  const result = await official.apply(1, item.id);
  assert.deepEqual((await fs.readdir(path.join(f.root, f.names[1]))).sort(), ['001.jpg', '002.png', '003.webp']);
  assert.deepEqual(await fs.readFile(path.join(result.backupPath, '001.jpg')), old);
  assert.deepEqual(await fs.readFile(f.taskFile), before);
  const state = await readOfficialState(f.root);
  assert.equal(state.applied[1].variantId, item.id);
  assert.equal((await official.verifyApplied(1)).complete, true);
  const inspector = new ComicInspector({ userData: path.join(f.home, 'inspector') });
  await inspector.open(f.root);
  assert.equal(inspector.overview().formalComplete, 1);
  const reader = new ReaderService(createReaderProgressStore(path.join(f.home, 'app')));
  const catalog = await reader.openDirectory(f.root);
  assert.equal(catalog.chapters.length, 2);
  assert.equal((await reader.openChapter(1)).pages.length, 3);
  assert.equal((await reader.openChapter(0)).pages.length, 2);
  const service = new ComicBookService();
  const verified = await service.verifyBook(f.root);
  assert.equal(verified.chapters[1].status, 'incomplete');
  assert.deepEqual((await fs.readdir(path.join(f.root, f.names[1]))).sort(), ['001.jpg', '002.png', '003.webp']);
  await assert.rejects(official.plan(0, item.id), /属于目标章节/);
  await fs.rm(path.join(f.root, f.names[1], '002.png'));
  assert.equal((await official.verifyApplied(1)).complete, false);
  await inspector.refresh();
  assert.equal(inspector.overview().formalComplete, 0);
});

test('异常中断留下交换记录时恢复原章节并保留失败现场', async (t) => {
  const f = await fixture(t); const original = path.join(f.root, f.names[0]);
  const backups = path.join(f.root, BACKUPS); await fs.mkdir(backups);
  const id = '12345678-1234-1234-1234-123456789abc';
  const backupName = `chapter-0-${id}`; const stageName = `.tuxia-stage-${id}`;
  await fs.rename(original, path.join(backups, backupName));
  await fs.mkdir(original); await f.image(original, '001.jpg', 'blue');
  await fs.mkdir(path.join(f.root, stageName));
  await fs.writeFile(path.join(f.root, '.tuxia-official-swap.json'), JSON.stringify({ order: 0, transactionId: id, backupName, stageName, hadOriginal: true }));
  const official = new OfficialChapters(); await official.open(f.root);
  assert.deepEqual(await fs.readdir(original), ['001.jpg']);
  assert.ok((await fs.readdir(backups)).some((name) => name.startsWith('failed-')));
  await assert.rejects(fs.stat(path.join(f.root, '.tuxia-official-swap.json')), { code: 'ENOENT' });
});

test('人工接受残缺页按原编号落地，原任务复核仍为未完成且不覆盖健康页', async (t) => {
  const f = await fixture(t); const app = path.join(f.home, 'app');
  const inspector = new ComicInspector({ userData: app }); await inspector.open(f.root);
  const key = pageKey('https://example.test/chapter/2', 2);
  const notes = inspector.notesDir(f.root); await fs.mkdir(path.join(notes, 'kept'), { recursive: true });
  await f.image(path.join(notes, 'kept'), `${key}.png`, 'yellow');
  inspector.notes.kept[key] = { filename: `${key}.png`, chapterUrl: 'https://example.test/chapter/2', pageNumber: 2 };
  await inspector.writeNotes(); await inspector.mark(1, 2, 'readable');
  const before = await fs.readFile(f.taskFile);
  const healthy = await fs.readFile(path.join(f.root, f.names[1], '001.jpg'));
  const saved = await inspector.saveAcceptedPartial(1, 2);
  assert.match(saved.file, /002\.png$/);
  assert.deepEqual(await fs.readFile(f.taskFile), before);
  assert.deepEqual(await fs.readFile(path.join(f.root, f.names[1], '001.jpg')), healthy);
  await assert.rejects(inspector.saveAcceptedPartial(1, 2), /页位已有文件/);
  const book = new ComicBookService(); const verified = await book.verifyBook(f.root);
  assert.equal(verified.chapters[1].status, 'incomplete');
  assert.equal(verified.chapters[1].failedPages.includes(2), true);
  const reader = new ReaderService(createReaderProgressStore(app), inspector);
  await reader.openDirectory(f.root);
  assert.equal((await reader.openChapter(1)).pages[1].missing, false);
});

test('第098页残缺补入保持097和099原文件及编号，重启仍识别残缺', async (t) => {
  const f = await fixture(t);
  const task = JSON.parse(await fs.readFile(f.taskFile, 'utf8'));
  const chapter = task.chapters[1];
  chapter.expectedPageCount = 100;
  chapter.pages = Array.from({ length: 100 }, (_, index) => ({
    pageNumber: index + 1, status: index === 97 ? 'failed' : 'success',
    savedFile: index === 97 ? null : `${String(index + 1).padStart(3, '0')}.jpg`,
    candidates: [], retryCount: 0
  }));
  await fs.writeFile(f.taskFile, JSON.stringify(task));
  const directory = path.join(f.root, f.names[1]);
  await f.image(directory, '097.jpg', 'red'); await f.image(directory, '099.jpg', 'green');
  const before97 = await fs.readFile(path.join(directory, '097.jpg'));
  const before99 = await fs.readFile(path.join(directory, '099.jpg'));
  const app = path.join(f.home, 'app');
  const inspector = new ComicInspector({ userData: app }); await inspector.open(f.root);
  const key = pageKey(chapter.url, 98);
  const notes = inspector.notesDir(f.root); await fs.mkdir(path.join(notes, 'kept'), { recursive: true });
  await f.image(path.join(notes, 'kept'), `${key}.png`, 'yellow');
  inspector.notes.kept[key] = { filename: `${key}.png`, chapterUrl: chapter.url, pageNumber: 98 };
  await inspector.writeNotes(); await inspector.mark(1, 98, 'readable');
  await inspector.saveAcceptedPartial(1, 98);
  assert.deepEqual(await fs.readFile(path.join(directory, '097.jpg')), before97);
  assert.deepEqual(await fs.readFile(path.join(directory, '099.jpg')), before99);
  assert.ok((await fs.stat(path.join(directory, '098.png'))).size > 0);
  const reopened = new ComicInspector({ userData: app }); await reopened.open(f.root);
  assert.equal(reopened.chapter(1).pages[97].acceptedPartial, true);
  assert.equal((await new ComicBookService().verifyBook(f.root)).chapters[1].failedPages.includes(98), true);
});

test('误关联的完整版本可复制到正确话，不删除原版本或正式文件', async (t) => {
  const f = await fixture(t); const versions = new ChapterVariants(); await versions.open(f.root);
  const item = await versions.importLocal(0, f.source, await versions.inspectLocal(0, f.source));
  const before = await fs.readFile(f.taskFile);
  const corrected = await versions.reassociate(0, item.id, 1);
  assert.equal(corrected.chapterOrder, 1); assert.equal(corrected.count, 3);
  assert.deepEqual((await versions.pages(corrected)).map((page) => page.name), ['001.jpg', '002.png', '003.webp']);
  assert.equal((await versions.pages(item)).length, 3);
  assert.deepEqual(await fs.readFile(f.taskFile), before);
});

test('后来取得完整页时备份并替换已接受残缺图，状态与原任务同步', async (t) => {
  const f = await fixture(t); const app = path.join(f.home, 'app');
  const inspector = new ComicInspector({ userData: app }); await inspector.open(f.root);
  const key = pageKey('https://example.test/chapter/2', 2);
  const notes = inspector.notesDir(f.root); await fs.mkdir(path.join(notes, 'kept'), { recursive: true });
  await f.image(path.join(notes, 'kept'), `${key}.png`, 'yellow');
  inspector.notes.kept[key] = { filename: `${key}.png`, chapterUrl: 'https://example.test/chapter/2', pageNumber: 2 };
  await inspector.writeNotes(); await inspector.mark(1, 2, 'readable'); await inspector.saveAcceptedPartial(1, 2);
  const old = await fs.readFile(path.join(f.root, f.names[1], '002.png'));
  const bytes = await sharp({ create: { width: 40, height: 50, channels: 3, background: 'blue' } }).jpeg().toBuffer();
  const sourceUrl = 'https://example.test/image/2.jpg';
  inspector.chapters.find((item) => item.order === 1).pages[1].record.candidates = [sourceUrl];
  inspector.previewCache.set(`${key}:0`, { state: 'valid', imageUrl: inspector.registerImage({ buffer: bytes, mime: 'image/jpeg' }) });
  const result = await inspector.replaceAcceptedPartial(1, 2);
  assert.match(result.file, /002\.jpg$/);
  assert.deepEqual(await fs.readFile(result.backup), old);
  assert.deepEqual((await fs.readdir(path.join(f.root, f.names[1]))).sort(), ['001.jpg', '002.jpg']);
  const state = await readOfficialState(f.root);
  assert.equal(state.partial[1]?.[2], undefined);
  assert.equal(state.recovered[1][2].source, sourceUrl);
  const task = JSON.parse(await fs.readFile(f.taskFile, 'utf8'));
  assert.equal(task.chapters[1].pages[1].status, 'success');
  assert.equal(task.chapters[1].pages[1].savedFile, '002.jpg');
  assert.equal(task.chapters[1].status, 'incomplete');
});
