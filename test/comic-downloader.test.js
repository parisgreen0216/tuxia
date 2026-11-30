import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { ComicChapterDownloader, validateImageFile, hasExpectedPageSequence } from "../src/main/comic-downloader.cjs";

async function createServer() {
  const jpg = await sharp({ create: { width: 8, height: 12, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  const png = await sharp({ create: { width: 9, height: 13, channels: 4, background: "#0000ff" } }).png().toBuffer();
  const attempts = new Map();
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    attempts.set(pathname, (attempts.get(pathname) ?? 0) + 1);
    if (pathname === "/one.jpg") { response.writeHead(200, { "Content-Type": "image/jpeg" }); response.end(jpg); }
    else if (pathname === "/two.png") { response.writeHead(200, { "Content-Type": "image/png" }); response.end(png); }
    else if (pathname === "/broken.jpg") { response.writeHead(200, { "Content-Type": "image/jpeg" }); response.end(Buffer.from("broken")); }
    else { response.writeHead(404, { "Content-Type": "text/html" }); response.end("missing"); }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { base: `http://127.0.0.1:${address.port}`, attempts, close: () => new Promise((resolve) => server.close(resolve)) };
}

test("单章下载保留固定页码、备用地址、格式并做完整解码校验", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-download-"));
  const server = await createServer();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const chapter = {
    url: `${server.base}/chapter`, expectedPageCount: 2, pageCountConfirmed: true,
    pages: [
      { pageNumber: 1, candidates: [`${server.base}/missing.jpg`, `${server.base}/one.jpg`], status: "waiting", retryCount: 0 },
      { pageNumber: 2, candidates: [`${server.base}/two.png`], status: "waiting", retryCount: 0 }
    ]
  };
  const downloader = new ComicChapterDownloader({ concurrency: 2, attemptsPerCandidate: 1 });
  const result = await downloader.download({ chapter, directory });
  assert.equal(result.complete, true);
  assert.deepEqual((await fs.readdir(directory)).sort(), ["001.jpg", "002.png"]);
  assert.equal(chapter.pages[0].sourceUrl, `${server.base}/one.jpg`);
  assert.equal(chapter.pages[0].retryCount, 2);
  assert.deepEqual(await validateImageFile(path.join(directory, "001.jpg")), chapter.pages[0].validation);
});

test("损坏图片不留正式文件且失败精确保留原页码", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-broken-"));
  const server = await createServer();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const chapter = {
    url: `${server.base}/chapter`, expectedPageCount: 3, pageCountConfirmed: true,
    pages: [
      { pageNumber: 1, candidates: [`${server.base}/one.jpg`], status: "waiting" },
      { pageNumber: 2, candidates: [`${server.base}/broken.jpg`], status: "waiting" },
      { pageNumber: 3, candidates: [`${server.base}/two.png`], status: "waiting" }
    ]
  };
  const result = await new ComicChapterDownloader({ attemptsPerCandidate: 1 }).download({ chapter, directory });
  assert.equal(result.complete, false);
  assert.deepEqual(result.failedPages, [2]);
  assert.deepEqual((await fs.readdir(directory)).sort(), ["001.jpg", "003.png"]);
  assert.equal((await fs.readdir(directory)).some((name) => name.endsWith(".part")), false);
});

test("任务恢复时损坏的已完成页移出正式编号并自动补回原页码", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-resume-"));
  const server = await createServer();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  await fs.writeFile(path.join(directory, "001.jpg"), "broken");
  const chapter = {
    url: `${server.base}/chapter`, expectedPageCount: 1, pageCountConfirmed: true,
    pages: [{ pageNumber: 1, candidates: [`${server.base}/one.jpg`], status: "success", savedFile: "001.jpg", retryCount: 1 }]
  };
  const result = await new ComicChapterDownloader({ attemptsPerCandidate: 1 }).download({ chapter, directory });
  const names = await fs.readdir(directory);
  assert.equal(result.complete, true);
  assert.equal(names.includes("001.jpg"), true);
  assert.equal(names.some((name) => name.startsWith(".tuxia-invalid-001-")), true);
  assert.equal((await validateImageFile(path.join(directory, "001.jpg"))).width, 8);
});

test("崩溃后任务文件尚未记成功时会接管已完整写入的固定页码文件", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-adopt-"));
  const server = await createServer();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); });
  const response = await fetch(`${server.base}/one.jpg`);
  await fs.writeFile(path.join(directory, "001.jpg"), Buffer.from(await response.arrayBuffer()));
  const chapter = {
    url: `${server.base}/chapter`, expectedPageCount: 1, pageCountConfirmed: true,
    pages: [{ pageNumber: 1, candidates: [`${server.base}/missing.jpg`], status: "waiting", retryCount: 0 }]
  };
  const result = await new ComicChapterDownloader({ attemptsPerCandidate: 1 }).download({ chapter, directory });
  assert.equal(result.complete, true);
  assert.equal(chapter.pages[0].savedFile, "001.jpg");
  assert.equal(server.attempts.get("/missing.jpg"), undefined);
});

test("恢复时仅清理当前章节中由图匣生成的孤立part", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-parts-"));
  context.after(() => fs.rm(root, { recursive: true, force: true }));
  const current = path.join(root, "current");
  const other = path.join(root, "other");
  await fs.mkdir(current);
  await fs.mkdir(other);
  const owned = ".tuxia-12345678-1234-1234-1234-123456789abc-0-1.part";
  const user = "my-photo.part";
  await fs.writeFile(path.join(current, owned), "partial bytes");
  await fs.writeFile(path.join(current, user), "user data");
  await fs.writeFile(path.join(other, owned), "other task");
  const removed = await new ComicChapterDownloader().cleanupOrphanParts(current);
  assert.equal(removed, 1);
  assert.deepEqual(await fs.readdir(current), [user]);
  assert.equal(await fs.readFile(path.join(other, owned), "utf8"), "other task");
  assert.equal(await fs.readFile(path.join(current, user), "utf8"), "user data");
});

test("章节成功必须有正整数预期页数和严格连续的页码顺序", () => {
  const chapter = { pageCountConfirmed: true, expectedPageCount: 3, missingPages: [], duplicatePages: [], pages: [{ pageNumber: 1 }, { pageNumber: 2 }, { pageNumber: 3 }] };
  assert.equal(hasExpectedPageSequence(chapter), true);
  chapter.pages[1].pageNumber = 4;
  assert.equal(hasExpectedPageSequence(chapter), false);
  chapter.pages[1].pageNumber = 2;
  chapter.pages.reverse();
  assert.equal(hasExpectedPageSequence(chapter), false);
  chapter.pages.reverse();
  chapter.expectedPageCount = 0;
  assert.equal(hasExpectedPageSequence(chapter), false);
});
