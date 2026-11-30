import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const { parseRoumanChapter, roumanStrips, restoreRoumanImage, RoumanSourceAdapter, ChapterSourceRegistry } = require('../src/main/chapter-sources.cjs');
const chapterUrl = 'https://rouman5.com/books/abc123/13';
const imageUrl = (index, scrambled = false) => `https://v1.rmcdn13.xyz/m/token/wm:0/sr:${scrambled ? 1 : 0}/${Buffer.from(`s3://images/${index}.jpg`).toString('base64url')}.jpg`;

test('ROUMAN 解析真实图片清单并排除 loading.jpg，页数由页面决定', () => {
  const urls = [imageUrl(1), imageUrl(2, true), imageUrl(3)];
  const html = `<title>第14話</title><img src="loading.jpg">imagePaths:$R[25]=${JSON.stringify(urls)}`;
  const chapter = parseRoumanChapter(html, chapterUrl);
  assert.equal(chapter.pageCount, 3);
  assert.deepEqual(chapter.pages.map((page) => page.number), [1, 2, 3]);
  assert.deepEqual(chapter.pages.map((page) => page.scrambled), [false, true, false]);
  assert.throws(() => parseRoumanChapter(html.replace(urls[1], 'https://example.org/2.jpg'), chapterUrl), /允许|结构/);
  assert.throws(() => new ChapterSourceRegistry().adapter('https://example.org/chapter'), /尚不支持/);
});

test('ROUMAN 行块还原按图片自身标记处理，普通图片保留原字节', async () => {
  const url = imageUrl(2, true);
  const width = 32, height = 173;
  const original = await sharp({ create: { width, height, channels: 3, background: '#000' } })
    .composite(Array.from({ length: height }, (_, y) => ({
      input: Buffer.from([y % 256, 20, 180]), raw: { width: 1, height: 1, channels: 3 }, left: y % width, top: y
    }))).png().toBuffer();
  const strips = roumanStrips(url, width, height);
  const scrambled = await sharp({ create: { width, height, channels: 3, background: '#000' } })
    .composite(await Promise.all(strips.map(async (strip) => ({
      input: await sharp(original).extract({ left: 0, top: strip.targetTop, width, height: strip.height }).toBuffer(),
      left: 0, top: strip.sourceTop
    })))).jpeg({ quality: 100 }).toBuffer();
  const restored = await restoreRoumanImage(scrambled, url);
  assert.equal(restored.transformed, true);
  assert.deepEqual([ (await sharp(restored.bytes).metadata()).width, (await sharp(restored.bytes).metadata()).height ], [width, height]);
  const normal = await restoreRoumanImage(scrambled, imageUrl(2, false));
  assert.equal(normal.transformed, false);
  assert.equal(normal.bytes, scrambled);
});

test('ROUMAN 限定章节和图片域名，不跟随跳往其他站点的重定向', async () => {
  const adapter = new RoumanSourceAdapter({ fetchImpl: async () => new Response(null, { status: 302, headers: { location: 'https://example.org/blocked' } }) });
  await assert.rejects(adapter.probe(chapterUrl), /允许/);
  await assert.rejects(adapter.fetchImage(imageUrl(1), chapterUrl, AbortSignal.timeout(500)), /允许/);
});
