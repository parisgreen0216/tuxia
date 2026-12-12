import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DownloadManager, safeDownloadError } from "../src/main/download-manager.cjs";

test('下载错误保留安全的底层类型与代码，不泄露图片网址参数', () => {
  const error = new Error('fetch failed https://img.example/a?token=secret');
  error.cause = Object.assign(new Error('connection timeout'), { name: 'ConnectTimeoutError', code: 'UND_ERR_CONNECT_TIMEOUT' });
  const message = safeDownloadError(error);
  assert.match(message, /ConnectTimeoutError\/UND_ERR_CONNECT_TIMEOUT/);
  assert.doesNotMatch(message, /secret|img\.example/);
});

async function createDirectory() {
  return fs.mkdtemp(path.join(os.tmpdir(), "tuxia-download-test-"));
}

test('明确的DNS及路由安全拒绝不连续重试，也不创建图片或改变预留编号',async()=>{
 const directory=await createDirectory();
 try{
  for(const code of ['dns-verification-failed','proxy-route-unverified','forbidden','unsafe-url']){
   let requests=0;const manager=new DownloadManager({maxAttempts:3,fetchImpl:async()=>{requests++;throw Object.assign(new Error('安全核验拒绝'),{code});}});
   const result=await manager.start({directory,startNumber:25,items:[{url:'https://cdn.example/denied.jpg',format:'JPG'}]});
   assert.equal(requests,1);assert.equal(result.successCount,0);assert.equal(result.failureCount,1);assert.deepEqual(await fs.readdir(directory),[]);
  }
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});

async function createServer() {
  const attempts = new Map();
  const referers = new Map();
  let active = 0;
  let maximumActive = 0;
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    attempts.set(pathname, (attempts.get(pathname) ?? 0) + 1);
    referers.set(pathname, request.headers.referer ?? null);
    active += 1;
    maximumActive = Math.max(maximumActive, active);

    const finish = (status, type, body) => {
      response.writeHead(status, type ? { "Content-Type": type } : {});
      response.end(body, () => { active -= 1; });
    };

    if (pathname === "/redirect") {
      response.writeHead(302, { Location: "/png" });
      response.end(() => { active -= 1; });
    } else if (pathname === "/png") {
      finish(200, "image/png", Buffer.from("png"));
    } else if (pathname === "/jpeg") {
      finish(200, "image/jpeg", Buffer.from("jpeg"));
    } else if (pathname === "/flaky" && attempts.get(pathname) < 3) {
      finish(503, "text/plain", "retry");
    } else if (pathname === "/flaky") {
      finish(200, "image/webp", Buffer.from("webp"));
    } else if (pathname === "/fail") {
      finish(500, "text/plain", "failed");
    } else if (pathname.startsWith("/slow/")) {
      const index = Number(pathname.split("/").pop());
      setTimeout(() => finish(200, "image/png", Buffer.from([index % 256])), index % 5);
    } else {
      finish(404, "text/plain", "missing");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    attempts,
    referers,
    getMaximumActive: () => maximumActive,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

test("格式、重定向、重试和单张失败不会终止整批任务", async (context) => {
  const directory = await createDirectory();
  const server = await createServer();
  context.after(async () => {
    await server.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const progress = [];
  const manager = new DownloadManager({ concurrency: 3, maxAttempts: 3, onProgress: (item) => progress.push(item) });
  const result = await manager.start({
    directory,
    startNumber: 1,
    webpSaveMode: "original",
    items: [
      { id: "jpeg", url: `${server.baseUrl}/jpeg`, format: "OTHER", order: 0 },
      { id: "redirect", url: `${server.baseUrl}/redirect`, format: "OTHER", order: 1 },
      { id: "flaky", url: `${server.baseUrl}/flaky`, format: "OTHER", order: 2 },
      { id: "fail", url: `${server.baseUrl}/fail`, format: "JPG", order: 3 }
    ]
  });

  assert.equal(result.successCount, 3);
  assert.equal(result.failureCount, 1);
  assert.deepEqual((await fs.readdir(directory)).sort(), ["001.jpg", "002.png", "003.webp"]);
  assert.equal(server.attempts.get("/flaky"), 3);
  assert.equal(server.attempts.get("/fail"), 3);
  assert.equal(progress.some((item) => item.itemId === "flaky" && item.state === "retrying"), true);
  assert.equal(progress.some((item) => item.itemId === "fail" && item.state === "failed"), true);
});

test("正式下载按图片上下文携带来源页Referer，不需要时不添加", async (context) => {
  const directory = await createDirectory();
  const server = await createServer();
  context.after(async () => {
    await server.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const manager = new DownloadManager({ maxAttempts: 1 });
  const sourcePage = `${server.baseUrl}/gallery`;
  const result = await manager.start({
    directory,
    startNumber: 1,
    items: [
      { id: "with", url: `${server.baseUrl}/jpeg`, sourcePage, format: "JPG", order: 0 },
      { id: "without", url: `${server.baseUrl}/png`, sourcePage: null, format: "PNG", order: 1 }
    ]
  });
  assert.equal(result.successCount, 2);
  assert.equal(server.referers.get("/jpeg"), sourcePage);
  assert.equal(server.referers.get("/png"), null);
});

test("冲突检查不会覆盖原文件", async (context) => {
  const directory = await createDirectory();
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, "001.jpg"), "original");
  const manager = new DownloadManager();

  await assert.rejects(
    manager.start({
      directory,
      startNumber: 1,
      items: [{ id: "a", url: "https://example.test/a.jpg", format: "JPG", order: 0 }]
    }),
    (error) => error.code === "filename-conflict" && error.conflicts[0] === "001.jpg"
  );
  assert.equal(await fs.readFile(path.join(directory, "001.jpg"), "utf8"), "original");
});

test("保留空号时保持原编号，不保留时按原始队列顺序连续编号", async (context) => {
  const server = await createServer();
  const keepDirectory = await createDirectory();
  const compactDirectory = await createDirectory();
  context.after(async () => {
    await server.close();
    await fs.rm(keepDirectory, { recursive: true, force: true });
    await fs.rm(compactDirectory, { recursive: true, force: true });
  });
  const items = [
    { id: "a", url: `${server.baseUrl}/jpeg`, format: "JPG", order: 0 },
    { id: "b", url: `${server.baseUrl}/fail`, format: "JPG", order: 1 },
    { id: "c", url: `${server.baseUrl}/png`, format: "PNG", order: 2 }
  ];

  const keepManager = new DownloadManager({ maxAttempts: 1 });
  const keepInitial = await keepManager.start({ directory: keepDirectory, startNumber: 1, items });
  const kept = await keepManager.resolveFailures(keepInitial.jobId, true);
  assert.deepEqual((await fs.readdir(keepDirectory)).sort(), ["001.jpg", "003.png"]);
  assert.equal(kept.failures[0].originalNumber, 2);
  assert.deepEqual(kept.numberRange, { start: 1, end: 3 });

  const compactManager = new DownloadManager({ maxAttempts: 1 });
  const compactInitial = await compactManager.start({ directory: compactDirectory, startNumber: 1, items });
  const compacted = await compactManager.resolveFailures(compactInitial.jobId, false);
  assert.deepEqual((await fs.readdir(compactDirectory)).sort(), ["001.jpg", "002.png"]);
  assert.deepEqual(compacted.entries.filter((item) => item.status === "downloaded").map((item) => item.id), ["a", "c"]);
  assert.deepEqual(compacted.entries.filter((item) => item.status === "downloaded").map((item) => item.assignedNumber), [1, 2]);
});

test("300 张乱序响应压力验证仍按队列编号并限制为 4 路并发", async (context) => {
  const directory = await createDirectory();
  const server = await createServer();
  context.after(async () => {
    await server.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  const items = Array.from({ length: 300 }, (_value, index) => ({
    id: `image-${index}`,
    url: `${server.baseUrl}/slow/${index}`,
    format: "JPG",
    order: index
  })).reverse();
  const manager = new DownloadManager({ concurrency: 4, maxAttempts: 1 });
  const result = await manager.start({ directory, startNumber: 1, items });
  const names = (await fs.readdir(directory)).sort((left, right) => Number.parseInt(left) - Number.parseInt(right));

  assert.equal(result.successCount, 300, JSON.stringify(result.failures.slice(0, 3)));
  assert.equal(result.failureCount, 0);
  assert.equal(names.length, 300);
  assert.equal(names[0], "001.png");
  assert.equal(names[299], "300.png");
  assert.equal(result.entries[0].id, "image-0");
  assert.equal(result.entries[299].id, "image-299");
  assert.ok(server.getMaximumActive() <= 4);
  assert.equal(names.some((name) => name.endsWith(".part")), false);
});
