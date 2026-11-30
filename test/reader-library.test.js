import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
sharp.cache(false);
const { scanLibrary, chapterPages, imageOrder, chapterOrder, within } = require("../src/main/reader-library.cjs");
const { ReaderService } = require("../src/main/reader-service.cjs");
const { createReaderProgressStore, normalizePosition } = require("../src/main/reader-progress.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-reader-"));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 }));
  const work = path.join(root, "漫画");
  await fs.mkdir(work);
  const create = async (chapter, files) => {
    const directory = path.join(work, chapter);
    await fs.mkdir(directory);
    for (const name of files) {
      const format = path.extname(name).slice(1).replace("jpg", "jpeg");
      await sharp({ create: { width: 24, height: 40, channels: 3, background: "white" } }).toFormat(format).toFile(path.join(directory, name));
    }
  };
  return { root, work, create };
}

test("本地章节自然排序、最终话排末，数字图片跨格式保持页码", async (t) => {
  const { work, create } = await fixture(t);
  await create("第10話", ["10.webp", "2.png", "1.jpg"]);
  await create("第2話", ["001.jpg", "002.png"]);
  await create("最終話", ["001.jpg"]);
  const library = await scanLibrary(work);
  assert.deepEqual(library.chapters.map((item) => item.name), ["第2話", "第10話", "最終話"]);
  assert.deepEqual((await chapterPages(library, 1)).map((item) => item.name), ["1.jpg", "2.png", "10.webp"]);
  assert.deepEqual(library.chapters.map((item) => item.pageCount), [2, 3, 1]);
  assert.deepEqual(["cover-b.jpg", "cover-a.png"].sort(imageOrder), ["cover-a.png", "cover-b.jpg"]);
  assert.ok(chapterOrder("第2話", "第10話") < 0);
});

test("单章文件夹可直接打开，报告及part不计入图片", async (t) => {
  const { work, create } = await fixture(t);
  await create("第1話", ["001.jpg", "003.webp"]);
  const chapterDirectory = path.join(work, "第1話");
  await fs.writeFile(path.join(chapterDirectory, "报告.md"), "ignore");
  await fs.writeFile(path.join(chapterDirectory, "002.jpg.part"), "ignore");
  const library = await scanLibrary(chapterDirectory);
  assert.equal(library.chapters.length, 1);
  assert.equal(library.chapters[0].pageCount, 2);
  assert.deepEqual((await chapterPages(library, 0)).map((item) => item.name), ["001.jpg", "003.webp"]);
});

test("空章节与章节编号空缺明确提示，不伪装完整", async (t) => {
  const { work, create } = await fixture(t);
  await create("第1話", ["001.jpg"]);
  await create("第3話", ["001.jpg"]);
  await fs.mkdir(path.join(work, "第2話"));
  const library = await scanLibrary(work);
  assert.equal(library.chapters.length, 2);
  assert.match(library.warnings.join("；"), /空章节.*第2話/);
  assert.match(library.warnings.join("；"), /章节序号存在空缺：2/);
});

test("阅读图片地址只允许当前授权章节与页位，拒绝越界和旧会话令牌", async (t) => {
  const { root, work, create } = await fixture(t);
  await create("第1話", ["001.png"]);
  const store = createReaderProgressStore(path.join(root, "app-data"));
  const service = new ReaderService(store);
  await service.openDirectory(work);
  const { pages } = await service.openChapter(0);
  const response = await service.imageResponse(pages[0].url);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/png");
  assert.ok((await response.arrayBuffer()).byteLength > 20);
  assert.equal((await service.imageResponse(pages[0].url.replace("/0/0", "/0/999"))).status, 404);
  assert.equal((await service.imageResponse(pages[0].url.replace("/0/0", "/0/0/../other"))).status, 404);
  service.closeChapter();
  assert.equal((await service.imageResponse(pages[0].url)).status, 404);
  assert.equal(within(work, path.resolve(work, "..", "outside.png")), false);
});

test("阅读进度持久化、页内比例边界与单章恢复", async (t) => {
  const { root, work, create } = await fixture(t);
  await create("第1話", ["001.jpg", "002.jpg"]);
  const directory = path.join(root, "app-data");
  const service = new ReaderService(createReaderProgressStore(directory));
  await service.openDirectory(work);
  await service.saveProgress({ chapter: 0, page: 1, fraction: .63, read: false });
  const reopened = new ReaderService(createReaderProgressStore(directory));
  const catalog = await reopened.openDirectory(work);
  assert.equal(catalog.progress.recent.page, 1);
  assert.equal(catalog.progress.chapters[0].fraction, .63);
  await assert.rejects(reopened.saveProgress({ chapter: 0, page: 999, fraction: 0 }), /页位无效/);
  assert.equal(normalizePosition({ chapter: 0, page: 0, fraction: 100 }).fraction, 1);
});
