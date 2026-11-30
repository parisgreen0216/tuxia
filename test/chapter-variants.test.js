import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import sharp from "sharp";

const require = createRequire(import.meta.url);
const { ChapterVariants } = require("../src/main/chapter-variants.cjs");
const { ReaderService } = require("../src/main/reader-service.cjs");
const { createReaderProgressStore } = require("../src/main/reader-progress.cjs");
const { scanLibrary } = require("../src/main/reader-library.cjs");
const { ReaderExport } = require("../src/main/reader-export.cjs");

async function waitForExportIdle(exporter, timeoutMs = 30000) {
  const deadline = performance.now() + timeoutMs;
  while (exporter.running && performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(exporter.running, false, `导出未在${timeoutMs}ms内结束：${JSON.stringify(exporter.status())}`);
}

async function setup(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-variants-"));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(home, "魯蛇測試");
  const chapter = "第014話 - 測試";
  const original = path.join(root, chapter);
  const source = path.join(home, "替代來源");
  await fs.mkdir(original, { recursive: true }); await fs.mkdir(source);
  const image = async (folder, name, color) => sharp({ create: { width: 40, height: 50, channels: 3, background: color } })
    .toFormat(path.extname(name).slice(1) === "jpg" ? "jpeg" : path.extname(name).slice(1)).toFile(path.join(folder, name));
  await image(original, "001.jpg", "red");
  await image(source, "01.jpg", "blue"); await image(source, "02.png", "green"); await image(source, "03.webp", "yellow");
  const task = { schemaVersion: 2, status: "partial", work: { title: "魯蛇測試", catalogUrl: "https://example.test/book" }, chapters: [{
    order: 13, name: chapter, directory: chapter, url: "https://example.test/c14", expectedPageCount: 4, status: "partial",
    pages: Array.from({ length: 4 }, (_, index) => ({ pageNumber: index + 1, savedFile: index === 0 ? "001.jpg" : null, status: index === 0 ? "success" : "failed", candidates: [] }))
  }] };
  await fs.writeFile(path.join(root, ".tuxia-comic-task.json"), JSON.stringify(task));
  return { home, root, source, original, chapter, taskFile: path.join(root, ".tuxia-comic-task.json") };
}

test("本地整话换源独立保存，保持自身页数与格式；原始任务及图片完全不变", async (t) => {
  const f = await setup(t); const beforeTask = await fs.readFile(f.taskFile); const beforeOriginal = await fs.readFile(path.join(f.original, "001.jpg"));
  const versions = new ChapterVariants(); await versions.open(f.root);
  const preview = await versions.inspectLocal(13, f.source);
  assert.deepEqual(preview.pages.map((item) => item.format), ["jpg", "png", "webp"]);
  await assert.rejects(versions.importLocal(13, f.source, { ...preview, count: 4 }), /变化/);
  const item = await versions.importLocal(13, f.source, preview);
  assert.equal(item.count, 3);
  assert.deepEqual((await versions.pages(item)).map((page) => page.name), ["001.jpg", "002.png", "003.webp"]);
  assert.deepEqual(await fs.readFile(f.taskFile), beforeTask);
  assert.deepEqual(await fs.readFile(path.join(f.original, "001.jpg")), beforeOriginal);
  assert.equal((await scanLibrary(f.root)).chapters.length, 1);
  assert.equal((await versions.list()).active[13], undefined);
  await versions.setActive(13, item.id);
  assert.equal((await versions.list()).active[13], item.id);
  await versions.setActive(13, "original");
  assert.equal((await versions.list()).active[13], "original");
});

test("阅读器章节目录只保留一个条目，原始与替代页数及进度各自独立", async (t) => {
  const f = await setup(t); const versions = new ChapterVariants(); await versions.open(f.root);
  const item = await versions.importLocal(13, f.source, await versions.inspectLocal(13, f.source));
  await versions.setActive(13, item.id);
  const store = createReaderProgressStore(path.join(f.home, "userData"));
  const reader = new ReaderService(store, null, versions);
  const catalog = await reader.openDirectory(f.root);
  assert.equal(catalog.chapters.length, 1); assert.equal(catalog.chapters[0].activeVersion, item.id);
  const alternative = await reader.openChapter(0);
  assert.equal(alternative.pages.length, 3); assert.equal(alternative.version, item.id);
  assert.equal((await reader.imageResponse(alternative.pages[1].url)).status, 200);
  await reader.saveProgress({ chapter: 0, page: 2, version: item.id, fraction: .3 });
  const original = await reader.openChapter(0, "original");
  assert.equal(original.pages.length, 4); assert.deepEqual(original.pages.map((page) => page.missing), [false, true, true, true]);
  await reader.saveProgress({ chapter: 0, page: 0, version: "original", fraction: .7 });
  const progress = (await reader.catalog()).progress;
  assert.equal(progress.chapters[0].page, 0);
  assert.equal(progress.variants[`0:${item.id}`].page, 2);
  assert.equal((await reader.imageResponse(original.pages[1].url ?? "tuxia-reader://invalid/0/1")).status, 404);
});

test("整本导出使用当前阅读版本且保持原始不完整章节提示，重入不会覆盖目标", async (t) => {
  const f = await setup(t); const versions = new ChapterVariants(); await versions.open(f.root);
  const item = await versions.importLocal(13, f.source, await versions.inspectLocal(13, f.source));
  await versions.setActive(13, item.id);
  const exporter = new ReaderExport();
  const plan = await exporter.prepare(f.root, path.join(f.home), {});
  await exporter.start(plan);
  await waitForExportIdle(exporter);
  assert.equal(exporter.status().status, "done", exporter.status().error);
  assert.deepEqual((await fs.readdir(path.join(plan.destination, f.chapter))).sort(), ["001.jpg", "002.png", "003.webp"]);
  assert.match(await fs.readFile(path.join(plan.destination, "来源与完整性说明.txt"), "utf8"), /替代版本/);
  await assert.rejects(exporter.prepare(f.root, f.home), /已存在/);
});

test("原始版本导出保留缺页位置并记录不完整；暂停后可从暂存目录恢复", async (t) => {
  const f = await setup(t);
  const beforeTask = await fs.readFile(f.taskFile);
  const exporter = new ReaderExport();
  const plan = await exporter.prepare(f.root, f.home);
  await exporter.start(plan);
  exporter.pause();
  await waitForExportIdle(exporter);
  const resumed = new ReaderExport();
  const again = await resumed.prepare(f.root, f.home);
  await resumed.start(again);
  await waitForExportIdle(resumed);
  assert.equal(resumed.status().status, "done", resumed.status().error);
  assert.deepEqual((await fs.readdir(path.join(plan.destination, f.chapter))).sort(), ["001.jpg", "缺页说明.txt"]);
  assert.match(await fs.readFile(path.join(plan.destination, f.chapter, "缺页说明.txt"), "utf8"), /002、003、004/);
  assert.deepEqual(await fs.readFile(f.taskFile), beforeTask);
});

test("多章节混合来源导出保持章节顺序和各自页数", async (t) => {
  const f = await setup(t);
  const second = "第015話 - 下一章";
  const directory = path.join(f.root, second);
  await fs.mkdir(directory);
  await sharp({ create: { width: 25, height: 35, channels: 3, background: "red" } }).jpeg().toFile(path.join(directory, "001.jpg"));
  const task = JSON.parse(await fs.readFile(f.taskFile, "utf8"));
  task.chapters.push({ order: 14, name: second, directory: second, url: "https://example.test/c15", expectedPageCount: 1, status: "complete",
    pages: [{ pageNumber: 1, savedFile: "001.jpg", status: "success", candidates: [] }] });
  await fs.writeFile(f.taskFile, JSON.stringify(task));
  const versions = new ChapterVariants(); await versions.open(f.root);
  const variant = await versions.importLocal(13, f.source, await versions.inspectLocal(13, f.source));
  await versions.setActive(13, variant.id);
  const exporter = new ReaderExport();
  const plan = await exporter.prepare(f.root, f.home); await exporter.start(plan);
  await waitForExportIdle(exporter);
  assert.equal(exporter.status().status, "done", exporter.status().error);
  assert.deepEqual((await fs.readdir(path.join(plan.destination, f.chapter))).sort(), ["001.jpg", "002.png", "003.webp"]);
  assert.deepEqual(await fs.readdir(path.join(plan.destination, second)), ["001.jpg"]);
  const report = await fs.readFile(path.join(plan.destination, "来源与完整性说明.txt"), "utf8");
  assert.ok(report.indexOf(f.chapter) < report.indexOf(second));
  assert.match(report, /替代版本/);
  assert.match(report, /原始版本/);
});
