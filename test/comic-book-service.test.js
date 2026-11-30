import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { ComicBookService } from "../src/main/comic-book-service.cjs";

async function fixture(context, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-book-"));
  const image = await sharp({ create: { width: 12, height: 18, channels: 3, background: "white" } }).jpeg().toBuffer();
  const requests = new Map();
  let failPage = options.failPage ?? null;
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    requests.set(pathname, (requests.get(pathname) ?? 0) + 1);
    if (pathname.startsWith("/image/")) {
      const [, , chapter, page] = pathname.split("/");
      if (failPage === `${chapter}/${page}`) { response.writeHead(404); response.end("missing"); return; }
      response.writeHead(200, { "Content-Type": "image/jpeg" }); response.end(image); return;
    }
    response.writeHead(404); response.end("missing");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  context.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  const pageFetcher = { async fetchHtml(url) {
    const number = Number(new URL(url).pathname.match(/\/chapter\/(\d+)/)?.[1]);
    if (!number) return {
      finalUrl: url,
      html: `<title>《模拟漫画》</title><h1>模拟漫画</h1>${Array.from({ length: 10 }, (_, i) => `<a href="${base}/chapter/${i + 1}">第${i + 1}話-章节${i + 1}</a>`).join("")}`
    };
    return {
      finalUrl: url,
      html: `<h1>第${number}話</h1>${Array.from({ length: options.pageCount ?? 3 }, (_, i) => i + 1).map((page) => `<img alt="第${page}頁" src="${base}/image/${number}/${page}.jpg">`).join("")}`
    };
  } };
  const service = (more = {}) => new ComicBookService({ pageFetcher, minFreeBytes: 0, ...more });
  return { root, base, requests, service, setFailPage: (value) => { failPage = value; } };
}

test("十章逐章调度，暂停后从任务文件恢复且不重复下载已验证页", async (context) => {
  const setup = await fixture(context);
  const worker = setup.service();
  const originalEmit = worker.emit.bind(worker);
  worker.emit = (...args) => {
    originalEmit(...args);
    if (args[1] === "chapter-settled" && args[2].order === 1) worker.pause();
  };
  const first = await worker.startBook({ catalogUrl: `${setup.base}/catalog`, rootDirectory: setup.root, selectedOrders: Array.from({ length: 10 }, (_, n) => n) });
  assert.equal(first.status, "paused");
  assert.equal(first.completeCount, 2, JSON.stringify((await worker.readTask(first.workDirectory)).chapters.slice(0, 2).map((item) => item.pages)));
  const prior = setup.requests.get("/image/1/1.jpg");
  const restarted = setup.service();
  const resumed = await restarted.resumeBook(first.workDirectory);
  assert.equal(resumed.status, "complete");
  assert.equal(resumed.completeCount, 10);
  assert.equal(setup.requests.get("/image/1/1.jpg"), prior);
  const task = JSON.parse(await fs.readFile(resumed.taskPath, "utf8"));
  assert.equal(task.schemaVersion, 2);
  assert.equal(task.chapters.length, 10);
  for (const chapter of task.chapters) {
    assert.equal(chapter.status, "complete");
    assert.deepEqual((await fs.readdir(path.join(task.work.directory, chapter.directory))).sort(), ["001.jpg", "002.jpg", "003.jpg"]);
    assert.equal(chapter.pages.every((page) => page.validation.sha256 && page.validation.width === 12), true);
  }
});

test("缺页不重排，重试仅补回原页码；磁盘不足安全暂停", async (context) => {
  const setup = await fixture(context, { failPage: "1/2.jpg" });
  const service = setup.service();
  const first = await service.startBook({ catalogUrl: `${setup.base}/catalog`, rootDirectory: setup.root, selectedOrders: [0, 1] });
  assert.equal(first.status, "partial");
  assert.equal(first.chapters[0].status, "incomplete");
  assert.deepEqual(first.chapters[0].failedPages, [2], JSON.stringify(first.chapters[0]));
  assert.equal(first.chapters[1].status, "complete");
  const firstPath = path.join(first.workDirectory, first.chapters[0].directory);
  assert.deepEqual((await fs.readdir(firstPath)).sort(), ["001.jpg", "003.jpg"]);
  const oldCount = setup.requests.get("/image/1/1.jpg");
  setup.setFailPage(null);
  const resumed = await setup.service().resumeBook(first.workDirectory, true);
  assert.equal(resumed.status, "complete");
  assert.equal(setup.requests.get("/image/1/1.jpg"), oldCount);
  assert.deepEqual((await fs.readdir(firstPath)).sort(), ["001.jpg", "002.jpg", "003.jpg"]);

  const lowDisk = setup.service({ diskSpace: async () => 1, minFreeBytes: 100 });
  const paused = await lowDisk.resumeBook(first.workDirectory);
  assert.equal(paused.status, "paused");
  assert.match(paused.pauseReason, /磁盘剩余空间不足/);
});

test("第一阶段任务文件可升级而不丢失已完成章节", async (context) => {
  const setup = await fixture(context);
  const book = setup.service();
  const catalog = await book.identify(`${setup.base}/catalog`);
  const old = book.createTask(catalog, path.join(setup.root, "模拟漫画"), null, [0]);
  old.schemaVersion = 1;
  old.chapters[0].status = "complete";
  await book.taskStore.write(old.work.directory, old);
  const migrated = await setup.service().readTask(old.work.directory);
  assert.equal(migrated.schemaVersion, 2);
  assert.equal(migrated.chapters[0].status, "complete");
  assert.equal(migrated.chapters.length, 10);
});

test("章节中途暂停并重启继续，不重复请求已落盘页", async (context) => {
  const setup = await fixture(context);
  const worker = setup.service();
  const originalEmit = worker.emit.bind(worker);
  let pausedOnce = false;
  worker.emit = (...args) => {
    originalEmit(...args);
    if (!pausedOnce && args[1] === "page" && args[3]?.state === "success") {
      pausedOnce = true;
      worker.pause();
    }
  };
  const first = await worker.startBook({ catalogUrl: `${setup.base}/catalog`, rootDirectory: setup.root, selectedOrders: [0, 1] });
  assert.equal(first.status, "paused");
  assert.equal(first.chapters[1].status, "pending");
  const prior = setup.requests.get("/image/1/1.jpg") ?? 0;
  const resumed = await setup.service().resumeBook(first.workDirectory);
  assert.equal(resumed.status, "complete");
  assert.equal(setup.requests.get("/image/1/1.jpg"), prior);
});

test("离线二次复核精确发现缺页、SHA不符与伪装HTML；只补坏页且保留无关文件", async (context) => {
  const setup = await fixture(context, { pageCount: 20 });
  const service = setup.service();
  const first = await service.startBook({ catalogUrl: `${setup.base}/catalog`, rootDirectory: setup.root, selectedOrders: [0] });
  assert.equal(first.status, "complete");
  const chapterDirectory = path.join(first.workDirectory, first.chapters[0].directory);
  const healthyRequests = setup.requests.get("/image/1/1.jpg");
  const badRequests = [8, 9, 17].map((page) => setup.requests.get(`/image/1/${page}.jpg`));
  await fs.writeFile(path.join(chapterDirectory, "008.jpg"), await sharp({ create: { width: 12, height: 18, channels: 3, background: "blue" } }).jpeg().toBuffer());
  await fs.writeFile(path.join(chapterDirectory, "009.jpg"), "<html>fake image</html>");
  await fs.unlink(path.join(chapterDirectory, "017.jpg"));
  await fs.writeFile(path.join(chapterDirectory, "用户笔记.txt"), "保留原样");
  const checked = await setup.service().verifyBook(first.workDirectory);
  assert.equal(checked.status, "partial");
  assert.equal(checked.chapters[0].status, "incomplete");
  assert.deepEqual(checked.chapters[0].failedPages, [8, 9, 17]);
  assert.equal(setup.requests.get("/image/1/1.jpg"), healthyRequests, "离线复核不得联网");
  const repaired = await setup.service().resumeBook(first.workDirectory, true);
  assert.equal(repaired.status, "complete");
  assert.deepEqual(repaired.chapters[0].failedPages, []);
  assert.equal(setup.requests.get("/image/1/1.jpg"), healthyRequests);
  for (const [index, page] of [8, 9, 17].entries()) assert.equal(setup.requests.get(`/image/1/${page}.jpg`), badRequests[index] + 1);
  assert.equal(await fs.readFile(path.join(chapterDirectory, "用户笔记.txt"), "utf8"), "保留原样");
  const files = await fs.readdir(chapterDirectory);
  assert.equal(files.filter((file) => /^\d{3}\.jpg$/.test(file)).length, 20);
  assert.equal(files.some((file) => file.endsWith(".part")), false);
  assert.equal((await setup.service().verifyBook(first.workDirectory)).status, "complete");
});

test("离线复核不会把任务文件中错序的页位误报为完整章节", async (context) => {
  const setup = await fixture(context);
  const service = setup.service();
  const first = await service.startBook({ catalogUrl: `${setup.base}/catalog`, rootDirectory: setup.root, selectedOrders: [0] });
  assert.equal(first.status, "complete");
  const task = await service.readTask(first.workDirectory);
  [task.chapters[0].pages[0], task.chapters[0].pages[1]] = [task.chapters[0].pages[1], task.chapters[0].pages[0]];
  await service.taskStore.write(first.workDirectory, task);
  const checked = await setup.service().verifyBook(first.workDirectory);
  assert.equal(checked.status, "partial");
  assert.equal(checked.chapters[0].status, "incomplete");
  assert.equal(checked.chapters[0].successCount, 3, "图片虽可解码，也不能掩盖清单错序");
});
