import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { DownloadManager } from "../src/main/download-manager.cjs";
import { JPEG_QUALITY } from "../src/main/webp-converter.cjs";

async function temporaryDirectory() {
  return fs.mkdtemp(path.join(os.tmpdir(), "tuxia-webp-test-"));
}

async function fixtures() {
  const webp = await sharp({ create: { width: 8, height: 6, channels: 4, background: { r: 30, g: 80, b: 180, alpha: 1 } } }).webp({ lossless: true }).toBuffer();
  const transparentWebp = await sharp({ create: { width: 5, height: 4, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).webp({ lossless: true }).toBuffer();
  const frames = Buffer.alloc(3 * 4 * 4);
  for (let index = 0; index < 24; index += 4) { frames[index] = 255; frames[index + 3] = 255; }
  for (let index = 24; index < 48; index += 4) { frames[index + 1] = 255; frames[index + 3] = 255; }
  const animatedWebp = await sharp(frames, { raw: { width: 3, height: 4, channels: 4, pageHeight: 2 } })
    .webp({ delay: [100, 100], loop: 0 }).toBuffer();
  const jpeg = await sharp({ create: { width: 7, height: 5, channels: 3, background: "#884422" } }).jpeg().toBuffer();
  const png = await sharp({ create: { width: 6, height: 4, channels: 4, background: "#227744" } }).png().toBuffer();
  return { webp, transparentWebp, animatedWebp, jpeg, png };
}

async function serve(images) {
  let active = 0;
  let maximumActive = 0;
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    const key = new URL(request.url, "http://localhost").pathname.slice(1);
    const value = images[key];
    if (!value) {
      response.writeHead(404).end(() => { active -= 1; });
      return;
    }
    response.writeHead(200, { "Content-Type": value.type, "Content-Length": value.body.length });
    response.end(value.body, () => { active -= 1; });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
    getMaximumActive: () => maximumActive,
    getRequests: () => requests
  };
}

test("WebP保持原格式，WebP转JPG且JPG/PNG不受影响", async (context) => {
  assert.equal(JPEG_QUALITY, 95);
  const data = await fixtures();
  const server = await serve({
    webp: { type: "image/webp", body: data.webp },
    jpeg: { type: "image/jpeg", body: data.jpeg },
    png: { type: "image/png", body: data.png }
  });
  const originalDirectory = await temporaryDirectory();
  const jpgDirectory = await temporaryDirectory();
  context.after(async () => {
    await server.close();
    await fs.rm(originalDirectory, { recursive: true, force: true });
    await fs.rm(jpgDirectory, { recursive: true, force: true });
  });

  const manager = new DownloadManager({ maxAttempts: 1 });
  const original = await manager.start({
    directory: originalDirectory, startNumber: 1, webpSaveMode: "original",
    items: [{ id: "webp", url: `${server.baseUrl}/webp`, format: "WEBP", order: 0 }]
  });
  assert.equal(original.entries[0].filename, "001.webp");
  assert.deepEqual(await fs.readFile(path.join(originalDirectory, "001.webp")), data.webp);

  const converted = await manager.start({
    directory: jpgDirectory, startNumber: 7, webpSaveMode: "jpg",
    items: [
      { id: "png", url: `${server.baseUrl}/png`, format: "PNG", order: 2 },
      { id: "webp", url: `${server.baseUrl}/webp`, format: "WEBP", order: 0 },
      { id: "jpeg", url: `${server.baseUrl}/jpeg`, format: "JPG", order: 1 }
    ]
  });
  assert.deepEqual(converted.entries.map((item) => item.filename), ["007.jpg", "008.jpg", "009.png"]);
  assert.deepEqual(await fs.readFile(path.join(jpgDirectory, "008.jpg")), data.jpeg);
  assert.deepEqual(await fs.readFile(path.join(jpgDirectory, "009.png")), data.png);
  const metadata = await sharp(path.join(jpgDirectory, "007.jpg")).metadata();
  assert.deepEqual([metadata.format, metadata.width, metadata.height], ["jpeg", 8, 6]);
});

test("定向调用未传保存方式时默认将静态WebP转为JPG，显式原格式仍保留WebP", async (context) => {
  const data = await fixtures();
  const server = await serve({ webp: { type: "image/webp", body: data.webp } });
  const jpgDirectory = await temporaryDirectory();
  const originalDirectory = await temporaryDirectory();
  context.after(async () => {
    await server.close();
    await fs.rm(jpgDirectory, { recursive: true, force: true });
    await fs.rm(originalDirectory, { recursive: true, force: true });
  });
  const items = [{ id: "webp", url: `${server.baseUrl}/webp`, format: "WEBP", order: 0 }];
  const manager = new DownloadManager({ maxAttempts: 1 });
  const jpg = await manager.start({ directory: jpgDirectory, startNumber: 1, items });
  assert.equal(jpg.entries[0].filename, "001.jpg");
  assert.equal((await sharp(path.join(jpgDirectory, "001.jpg")).metadata()).format, "jpeg");
  const original = await manager.start({ directory: originalDirectory, startNumber: 1, items, webpSaveMode: "original" });
  assert.equal(original.entries[0].filename, "001.webp");
  assert.deepEqual(await fs.readFile(path.join(originalDirectory, "001.webp")), data.webp);
});

test("透明WebP转JPG后铺白色背景", async (context) => {
  const data = await fixtures();
  const server = await serve({ transparent: { type: "image/webp", body: data.transparentWebp } });
  const directory = await temporaryDirectory();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const result = await new DownloadManager({ maxAttempts: 1 }).start({
    directory, startNumber: 1, webpSaveMode: "jpg",
    items: [{ id: "transparent", url: `${server.baseUrl}/transparent`, format: "WEBP", order: 0 }]
  });
  assert.equal(result.successCount, 1);
  const { data: pixels, info } = await sharp(path.join(directory, "001.jpg")).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [5, 4]);
  assert.equal([...pixels].every((value) => value >= 248), true);
});

test("动态WebP在转JPG模式下仍保留动画原格式并返回轻量提示状态", async (context) => {
  const data = await fixtures();
  const server = await serve({ animated: { type: "image/webp", body: data.animatedWebp } });
  const directory = await temporaryDirectory();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const result = await new DownloadManager({ maxAttempts: 1 }).start({
    directory, startNumber: 1, webpSaveMode: "jpg",
    items: [{ id: "animated", url: `${server.baseUrl}/animated`, format: "WEBP", order: 0 }]
  });
  assert.equal(result.entries[0].filename, "001.webp");
  assert.equal(result.entries[0].dynamicWebpPreserved, true);
  assert.equal(result.dynamicWebpPreservedCount, 1);
  assert.equal((await sharp(path.join(directory, "001.webp")).metadata()).pages, 2);
});

test("WebP转换失败进入原失败流程且清理JPG和part文件", async (context) => {
  const data = await fixtures();
  const server = await serve({ webp: { type: "image/webp", body: data.webp } });
  const directory = await temporaryDirectory();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true }); });
  let conversions = 0;
  const manager = new DownloadManager({
    maxAttempts: 2,
    webpConverter: { convert: async (_input, output) => {
      conversions += 1;
      await fs.writeFile(output, "broken");
      throw Object.assign(new Error("WebP转换失败：模拟错误"), { code: "webp-conversion-failed" });
    } }
  });
  const result = await manager.start({
    directory, startNumber: 1, webpSaveMode: "jpg",
    items: [{ id: "bad", url: `${server.baseUrl}/webp`, format: "WEBP", order: 0 }]
  });
  assert.equal(result.failureCount, 1);
  assert.equal(conversions, 2);
  assert.match(result.failures[0].error, /WebP转换失败/);
  assert.deepEqual(await fs.readdir(directory), []);
});

test("WebP转JPG在下载前按最终编号识别冲突", async (context) => {
  const directory = await temporaryDirectory();
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  await fs.writeFile(path.join(directory, "001.jpg"), "original");
  let fetched = 0;
  const manager = new DownloadManager({ fetchImpl: async () => { fetched += 1; throw new Error("不应发起请求"); } });
  await assert.rejects(manager.start({
    directory, startNumber: 1, webpSaveMode: "jpg",
    items: [{ id: "webp", url: "https://example.test/a.webp", format: "WEBP", order: 0 }]
  }), (error) => error.code === "filename-conflict" && error.conflicts.includes("001.jpg"));
  assert.equal(fetched, 0);
  assert.equal(await fs.readFile(path.join(directory, "001.jpg"), "utf8"), "original");
});

test("100张WebP转换保持编号顺序、限制并发且无part残留", async (context) => {
  const data = await fixtures();
  const images = Object.fromEntries(Array.from({ length: 100 }, (_, index) => [`webp-${index}`, { type: "image/webp", body: data.webp }]));
  const server = await serve(images);
  const directory = await temporaryDirectory();
  context.after(async () => { await server.close(); await fs.rm(directory, { recursive: true, force: true }); });
  const items = Array.from({ length: 100 }, (_, index) => ({
    id: `item-${index}`, url: `${server.baseUrl}/webp-${index}`, format: "WEBP", order: index
  })).reverse();
  const result = await new DownloadManager({ concurrency: 4, maxAttempts: 1 }).start({
    directory, startNumber: 1, webpSaveMode: "jpg", items
  });
  const names = (await fs.readdir(directory)).sort();
  assert.equal(result.successCount, 100, JSON.stringify(result.failures.slice(0, 2)));
  assert.deepEqual([names[0], names.at(-1)], ["001.jpg", "100.jpg"]);
  assert.deepEqual([result.entries[0].id, result.entries.at(-1).id], ["item-0", "item-99"]);
  assert.equal(names.some((name) => name.endsWith(".part")), false);
  assert.ok(server.getMaximumActive() <= 4);
});
