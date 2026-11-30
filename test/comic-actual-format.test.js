import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { ComicChapterDownloader, validateImageFile } = require("../src/main/comic-downloader.cjs");
const { ComicTaskStore } = require("../src/main/comic-task-store.cjs");

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-format-"));
  const bytes = {
    jpg: await sharp({ create: { width: 19, height: 23, channels: 3, background: "red" } }).jpeg().toBuffer(),
    png: await sharp({ create: { width: 21, height: 25, channels: 4, background: "blue" } }).png().toBuffer(),
    webp: await sharp({ create: { width: 22, height: 26, channels: 3, background: "green" } }).webp().toBuffer()
  };
  const requests = new Map();
  const server = http.createServer((request, response) => {
    requests.set(request.url, (requests.get(request.url) ?? 0) + 1);
    const cases = {
      "/jpg.jpg": ["image/jpeg", bytes.jpg],
      "/png.png": ["image/png", bytes.png],
      "/webp.webp": ["image/webp", bytes.webp],
      "/false.jpg": ["image/jpeg", bytes.png],
      "/no-extension": ["application/octet-stream", bytes.png],
      "/false-type.jpg": ["image/jpeg", bytes.png],
      "/fallback.jpg": ["image/png", bytes.png],
      "/bad.jpg": ["image/png", bytes.png.subarray(0, 16)],
      "/html.jpg": ["text/html", Buffer.from("<html>blocked</html>")]
    };
    const chosen = cases[request.url];
    if (!chosen) { response.writeHead(404); response.end(); return; }
    response.writeHead(200, { "Content-Type": chosen[0] });
    response.end(chosen[1]);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  return { root, bytes, requests, base: `http://127.0.0.1:${server.address().port}` };
}

function chapter(base, routes) {
  return {
    url: `${base}/chapter`, expectedPageCount: routes.length, pageCountConfirmed: true,
    pages: routes.map((candidates, index) => ({
      pageNumber: index + 1, candidates: candidates.map((route) => `${base}${route}`), status: "waiting", retryCount: 0
    }))
  };
}

test("混合JPG/PNG/WebP按真实二进制保存，误导URL和Content-Type不改变页码", async (t) => {
  const f = await fixture(t);
  const work = chapter(f.base, [["/jpg.jpg"], ["/false.jpg"], ["/jpg.jpg"], ["/webp.webp"], ["/no-extension"], ["/jpg.jpg"]]);
  const result = await new ComicChapterDownloader({ concurrency: 3, attemptsPerCandidate: 1 }).download({ chapter: work, directory: f.root });
  assert.equal(result.complete, true);
  assert.deepEqual((await fs.readdir(f.root)).sort(), ["001.jpg", "002.png", "003.jpg", "004.webp", "005.png", "006.jpg"]);
  for (const page of work.pages) {
    const actual = await validateImageFile(path.join(f.root, page.savedFile));
    assert.deepEqual(actual, page.validation);
  }
  assert.equal(work.pages[1].validation.format, "png");
  assert.equal(work.pages[1].validation.width, 21);
  assert.equal(work.pages[1].validation.height, 25);
  assert.match(work.pages[1].validation.sha256, /^[a-f0-9]{64}$/);
});

test("备用图源格式不同仍保存实际格式，坏图和HTML不留下正式图片或part", async (t) => {
  const f = await fixture(t);
  const work = chapter(f.base, [["/bad.jpg", "/fallback.jpg"], ["/html.jpg"], ["/bad.jpg"]]);
  const result = await new ComicChapterDownloader({ attemptsPerCandidate: 1 }).download({ chapter: work, directory: f.root });
  assert.equal(result.complete, false);
  assert.deepEqual(result.failedPages, [2, 3]);
  assert.deepEqual((await fs.readdir(f.root)).sort(), ["001.png"]);
  assert.equal(work.pages[0].sourceUrl, `${f.base}/fallback.jpg`);
  assert.equal(work.pages[0].retryCount, 2);
  assert.equal(work.pages[1].pageNumber, 2);
  assert.equal(work.pages[2].pageNumber, 3);
});

test("PNG持久化恢复跳过健康页；损坏后仅补原页，不改变邻页", async (t) => {
  const f = await fixture(t);
  const store = new ComicTaskStore();
  const work = chapter(f.base, [["/jpg.jpg"], ["/false.jpg"], ["/webp.webp"]]);
  const downloader = new ComicChapterDownloader({ attemptsPerCandidate: 1 });
  assert.equal((await downloader.download({ chapter: work, directory: f.root })).complete, true);
  const task = { schemaVersion: 2, work: { title: "测试", catalogUrl: `${f.base}/catalog`, directory: f.root }, chapters: [work], selectedOrders: [0], status: "paused" };
  await store.write(f.root, task);
  const restored = (await store.read(f.root)).chapters[0];
  const before = new Map(f.requests);
  assert.equal((await downloader.download({ chapter: restored, directory: f.root })).complete, true);
  assert.deepEqual(f.requests, before);
  await fs.writeFile(path.join(f.root, "002.png"), "broken");
  assert.equal((await downloader.download({ chapter: restored, directory: f.root })).complete, true);
  assert.equal(f.requests.get("/false.jpg"), (before.get("/false.jpg") ?? 0) + 1);
  assert.equal(f.requests.get("/jpg.jpg"), before.get("/jpg.jpg"));
  assert.equal(f.requests.get("/webp.webp"), before.get("/webp.webp"));
  assert.equal(restored.pages[1].savedFile, "002.png");
  assert.ok((await fs.readdir(f.root)).some((name) => name.startsWith(".tuxia-invalid-002-")));
});

test("同页已有不同扩展名不覆盖，保持现场并明确失败", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.root, "001.jpg"), f.bytes.jpg);
  const work = chapter(f.base, [["/false.jpg"]]);
  work.pages[0].error = "图片完整性校验失败：文件扩展名与实际格式不符：jpg / png";
  const result = await new ComicChapterDownloader({ attemptsPerCandidate: 1 }).download({ chapter: work, directory: f.root });
  assert.equal(result.complete, false);
  assert.equal(work.pages[0].status, "failed");
  assert.match(work.pages[0].error, /现有编号文件未通过校验/);
  assert.deepEqual(await fs.readFile(path.join(f.root, "001.jpg")), f.bytes.jpg);
  assert.equal(f.requests.get("/false.jpg"), undefined);
  assert.deepEqual((await fs.readdir(f.root)).filter((name) => /^001\./.test(name)), ["001.jpg"]);
});
