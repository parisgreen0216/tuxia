import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { ComicInspector, proxyFakeIpForPreview } = require("../src/main/comic-inspector.cjs");
const { ReaderService } = require("../src/main/reader-service.cjs");
const { createReaderProgressStore } = require("../src/main/reader-progress.cjs");
sharp.cache(false);

test('ROUMAN代理许可只适用于已验证的HTTPS图片地址和逐跳安全路径', async () => {
  const candidate = 'https://v3.rmcdn13.xyz/m/x/wm:2/sr:0/cw.jpg';
  const chapter = 'https://rouman5.com/books/example/9';
  const resolver = async () => 'PROXY 127.0.0.1:7897';
  const permit = proxyFakeIpForPreview(candidate, chapter, resolver);
  assert.equal(typeof permit, 'function');
  assert.equal(await permit(new URL(candidate)), true);
  assert.equal(await permit(new URL('https://v3.rmcdn13.xyz/loading.jpg')), false);
  assert.equal(await permit(new URL('https://v2.rmcdn13.xyz/m/x/wm:2/sr:0/cw.jpg')), false);
  assert.equal(await permit(new URL('http://v3.rmcdn13.xyz/m/x/wm:2/sr:0/cw.jpg')), false);
  assert.equal(proxyFakeIpForPreview(candidate, 'https://other.example/chapter/9', resolver), null);
  assert.equal(proxyFakeIpForPreview('https://other.example/image.jpg', chapter, resolver), null);
  const direct = proxyFakeIpForPreview(candidate, chapter, async () => 'DIRECT');
  assert.equal(await direct(new URL(candidate)), false);
});

async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-inspector-"));
  t.after(() => fs.rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = path.join(home, "魯蛇測試");
  const name = "第001話 - 測試&中文";
  const directory = path.join(root, name);
  await fs.mkdir(directory, { recursive: true });
  const image = async (number, ext = "jpg") => {
    const file = `${String(number).padStart(3, "0")}.${ext}`;
    await sharp({ create: { width: 30, height: 40, channels: 3, background: "white" } })
      .toFormat(ext === "jpg" ? "jpeg" : ext).toFile(path.join(directory, file));
    return file;
  };
  const task = { schemaVersion: 2, status: "partial", work: { title: "魯蛇測試", catalogUrl: "https://example.test/comic" }, chapters: [{
    order: 0, name, url: "https://example.test/chapter/1", directory: name,
    expectedPageCount: 6, status: "partial", pages: Array.from({ length: 6 }, (_, index) => ({
      pageNumber: index + 1, status: "failed", savedFile: null, validation: null,
      candidates: [`https://example.test/image/${index + 1}.jpg`], error: "JPEG不完整"
    }))
  }] };
  const saveTask = async () => fs.writeFile(path.join(root, ".tuxia-comic-task.json"), JSON.stringify(task));
  return { home, root, directory, task, image, saveTask };
}

test("离线总览保留单页和连续缺页，前后对照标出真实间隔", async (t) => {
  const f = await fixture(t);
  for (const [number, ext] of [[1, "jpg"], [2, "png"], [4, "webp"], [6, "jpg"]]) {
    f.task.chapters[0].pages[number - 1].savedFile = await f.image(number, ext);
    f.task.chapters[0].pages[number - 1].status = "success";
  }
  await f.saveTask();
  const inspector = new ComicInspector({ userData: path.join(f.home, "app") });
  const overview = await inspector.open(f.root);
  assert.equal(overview.total, 1);
  assert.deepEqual(overview.chapters[0].missing, [3, 5]);
  assert.deepEqual(inspector.chapter(0).pages.map((page) => page.number), [1, 2, 3, 4, 5, 6]);
  const detail = await inspector.detail(0, 3);
  assert.equal(detail.previous.number, 2);
  assert.equal(detail.next.number, 4);
  assert.equal((await inspector.imageResponse(detail.previous.url)).status, 200);
  assert.equal((await inspector.imageResponse(detail.previous.url.replace(/\/[0-9a-f-]{36}$/, "/not-an-image"))).status, 404);
  await fs.rm(path.join(f.directory, "004.webp"));
  await inspector.refresh();
  assert.deepEqual((await inspector.detail(0, 3)).next.number, 6);
});

test("未选择且尚未解析页数的章节不能计为整本完整", async (t) => {
  const f = await fixture(t);
  f.task.chapters.push({ order: 1, name: "第002話 - 尚未下载", directory: "第002話 - 尚未下载",
    url: "https://example.test/chapter/2", expectedPageCount: null, pageCountConfirmed: false,
    status: "pending", pages: [] });
  await f.saveTask();
  const inspector = new ComicInspector({ userData: path.join(f.home, "app") });
  const overview = await inspector.open(f.root);
  assert.equal(overview.total, 2);
  assert.equal(overview.formalComplete, 0);
  assert.equal(overview.complete, 0);
  assert.equal(overview.chapters[1].status, "incomplete");
  assert.equal(overview.chapters[1].unresolvedCount, 1);
});

test("阅读器保持固定页位与混合格式，普通无任务漫画仍按原方式读取", async (t) => {
  const f = await fixture(t);
  for (const [number, ext] of [[1, "jpg"], [3, "png"], [6, "webp"]]) {
    f.task.chapters[0].pages[number - 1].savedFile = await f.image(number, ext);
    f.task.chapters[0].pages[number - 1].status = "success";
  }
  await f.saveTask();
  const inspector = new ComicInspector({ userData: path.join(f.home, "app") });
  const reader = new ReaderService(createReaderProgressStore(path.join(f.home, "app")), inspector);
  assert.equal((await reader.openDirectory(f.root)).hasDownloadTask, true);
  const chapter = await reader.openChapter(0);
  assert.deepEqual(chapter.pages.map((page) => page.missing), [false, true, false, true, true, false]);
  assert.deepEqual(chapter.pages.map((page) => page.number), [1, 2, 3, 4, 5, 6]);
  assert.equal((await reader.imageResponse(chapter.pages[1].url ?? "tuxia-reader://bad/0/1")).status, 404);
  await reader.saveProgress({ chapter: 0, page: 4, fraction: .4, read: false });
  assert.equal((await reader.catalog()).progress.recent.page, 4);
  const plain = path.join(f.home, "plain"); await fs.mkdir(plain); await fs.copyFile(path.join(f.directory, "001.jpg"), path.join(plain, "001.jpg"));
  assert.equal((await reader.openDirectory(plain)).hasDownloadTask, false);
  assert.equal((await reader.openChapter(0)).pages.length, 1);
  assert.equal((await inspector.open(plain)).available, false);
});

test("记录与文件大小不一致时提示异常；人工标记持久化且不改任务JSON", async (t) => {
  const f = await fixture(t);
  f.task.chapters[0].pages[0].savedFile = await f.image(1);
  f.task.chapters[0].pages[0].status = "success";
  f.task.chapters[0].pages[0].validation = { bytes: 999999 };
  await f.saveTask();
  const before = await fs.readFile(path.join(f.root, ".tuxia-comic-task.json"));
  const inspector = new ComicInspector({ userData: path.join(f.home, "app") });
  assert.equal((await inspector.open(f.root)).chapters[0].missing.includes(1), true);
  await inspector.mark(0, 2, "wanted");
  await inspector.mark(0, 2, "severe");
  const reopened = new ComicInspector({ userData: path.join(f.home, "app") });
  await reopened.open(f.root);
  assert.equal(reopened.chapter(0).pages[1].mark, "severe");
  assert.deepEqual(await fs.readFile(path.join(f.root, ".tuxia-comic-task.json")), before);
});

test("按需预览缓存、候选重复识别与取消；不改变正式任务状态", async (t) => {
  const f = await fixture(t); await f.image(1); await f.saveTask();
  const raw = await fs.readFile(path.join(f.directory, "001.jpg"));
  let requests = 0;
  const inspector = new ComicInspector({ userData: path.join(f.home, "app"), fetchImpl: async () => { requests++; return new Response(raw, { status: 200 }); } });
  await inspector.open(f.root);
  const first = await inspector.preview(0, 2, 0);
  assert.equal(first.state, "valid");
  assert.equal((await inspector.preview(0, 2, 0)).cached, true);
  assert.equal(requests, 1);
  f.task.chapters[0].pages[1].candidates.push("https://example.test/other.jpg");
  inspector.task.chapters[0].pages[1].candidates.push("https://example.test/other.jpg");
  assert.equal((await inspector.preview(0, 2, 1)).sameAsEarlierCandidate, true);
  assert.equal(requests, 2);
  assert.equal(inspector.chapter(0).pages[1].taskStatus, "failed");
});

test("截断JPEG只能作为残缺预览保留，恢复后正式页始终优先", async (t) => {
  const f = await fixture(t); await f.image(1); await f.saveTask();
  const raw = await sharp({ create: { width: 600, height: 900, channels: 3, background: "white" } }).jpeg().toBuffer();
  const truncated = raw.subarray(0, raw.length - 4);
  const userData = path.join(f.home, "app");
  const inspector = new ComicInspector({ userData, fetchImpl: async () => new Response(truncated) });
  await inspector.open(f.root);
  const preview = await inspector.preview(0, 2);
  assert.equal(preview.state, "partial");
  assert.match(preview.message, /残缺预览/);
  const taskBefore = await fs.readFile(path.join(f.root, ".tuxia-comic-task.json"));
  await inspector.keep(0, 2);
  assert.ok((await inspector.detail(0, 2)).referenceUrl);
  assert.deepEqual(await fs.readFile(path.join(f.root, ".tuxia-comic-task.json")), taskBefore);
  const reopened = new ComicInspector({ userData });
  await reopened.open(f.root);
  assert.ok((await reopened.detail(0, 2)).referenceUrl);
  f.task.chapters[0].pages[1].savedFile = await f.image(2);
  f.task.chapters[0].pages[1].status = "success";
  await f.saveTask();
  const reader = new ReaderService(createReaderProgressStore(userData), reopened);
  await reader.openDirectory(f.root);
  const chapter = await reader.openChapter(0);
  assert.equal(chapter.pages[1].missing, false);
  await reopened.unkeep(0, 2);
  assert.equal((await reopened.detail(0, 2)).referenceUrl, null);
});

test("请求取消不留下残缺副本", async (t) => {
  const f = await fixture(t); await f.image(1); await f.saveTask();
  const inspector = new ComicInspector({ userData: path.join(f.home, "app"), fetchImpl: (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true })) });
  await inspector.open(f.root);
  const request = inspector.preview(0, 2);
  inspector.cancelPreview();
  await assert.rejects(request, /aborted/);
  assert.equal((await inspector.detail(0, 2)).referenceUrl, null);
});

test("预览超时、不可解码响应和相同损坏候选均有明确结果", async (t) => {
  const f = await fixture(t); await f.image(1); await f.saveTask();
  const slow = new ComicInspector({ userData: path.join(f.home, "app"), previewTimeoutMs: 20,
    fetchImpl: (_url, { signal }) => new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("timeout")), { once: true })) });
  await slow.open(f.root);
  await assert.rejects(slow.preview(0, 2), /timeout/);
  const broken = new ComicInspector({ userData: path.join(f.home, "app"), fetchImpl: async () => new Response(Buffer.from("not an image")) });
  await broken.open(f.root);
  assert.equal((await broken.preview(0, 2)).state, "unreadable");
  broken.task.chapters[0].pages[1].candidates.push("https://example.test/other.jpg");
  const second = await broken.preview(0, 2, 1);
  assert.equal(second.state, "unreadable");
  assert.equal(second.sameAsEarlierCandidate, true);
});

test("首尾缺页与空章节保留页位；同编号双扩展名不会选错文件", async (t) => {
  const f = await fixture(t);
  f.task.chapters[0].pages[1].savedFile = await f.image(2, "png");
  f.task.chapters[0].pages[1].status = "success";
  await f.image(2, "jpg");
  await f.saveTask();
  const inspector = new ComicInspector({ userData: path.join(f.home, "app") });
  const summary = await inspector.open(f.root);
  assert.equal(summary.chapters[0].missing.includes(1), true);
  assert.equal(inspector.chapter(0).pages[1].localStatus, "conflict");
  assert.equal(summary.chapters[0].missing.includes(6), true);
  const reader = new ReaderService(createReaderProgressStore(path.join(f.home, "app")), inspector);
  await reader.openDirectory(f.root);
  const pages = (await reader.openChapter(0)).pages;
  assert.equal(pages[0].missing, true);
  assert.equal(pages[1].missing, true);
  assert.equal(pages[5].missing, true);
  await fs.rm(f.directory, { recursive: true });
  await fs.mkdir(f.directory);
  const empty = new ReaderService(createReaderProgressStore(path.join(f.home, "app")), inspector);
  const catalog = await empty.openDirectory(f.root);
  assert.equal(catalog.chapters[0].pageCount, 6);
  assert.equal((await empty.openChapter(0)).pages.filter((page) => page.missing).length, 6);
});

test("批量缺页预估、暂停、重启恢复、缓存和残缺参考保留均不改变原任务", async (t) => {
  const f = await fixture(t); await f.saveTask();
  const raw = await sharp({ create: { width: 600, height: 900, channels: 3, background: "white" } }).jpeg().toBuffer();
  const broken = raw.subarray(0, raw.length - 4);
  let requests = 0;
  const fetchImpl = async () => { requests++; return new Response(broken); };
  const userData = path.join(f.home, "app");
  const beforeTask = await fs.readFile(path.join(f.root, ".tuxia-comic-task.json"));
  const first = new ComicInspector({ userData, fetchImpl }); await first.open(f.root);
  assert.equal(first.batchPlan([0]).total, 6);
  assert.equal(first.batchPlan([0]).requests, 6);
  await first.startBatch([0]); await first.pauseBatch();
  assert.equal(first.batchState().status, "paused");
  for (let i = 0; i < 100 && first.batchRunning; i++) await new Promise((resolve) => setTimeout(resolve, 10));
  const reopened = new ComicInspector({ userData, fetchImpl }); await reopened.open(f.root);
  assert.equal(reopened.batchState().status, "paused");
  await reopened.resumeBatch();
  for (let i = 0; i < 300 && reopened.batchState().status === "running"; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(reopened.batchState().status, "done");
  assert.equal(reopened.batchState().items.length, 6);
  assert.ok(reopened.batchState().items.some((item) => item.state === "partial"));
  const partial = reopened.batchState().items.find((item) => item.state === "partial");
  await reopened.keepBatch(partial.order, partial.number);
  assert.ok((await reopened.detail(partial.order, partial.number)).referenceUrl);
  assert.equal(reopened.batchPlan([0]).cached, 6);
  assert.equal(reopened.batchPlan([0]).requests, 0);
  assert.ok(requests <= 7);
  assert.deepEqual(await fs.readFile(path.join(f.root, ".tuxia-comic-task.json")), beforeTask);
  const exported = await reopened.exportKept(f.home);
  assert.equal(exported.count, 1);
  assert.match((await fs.readdir(exported.destination)).join(" "), /残缺参考/);
});
