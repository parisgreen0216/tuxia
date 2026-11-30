import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { ImageProbeService } from "../src/main/image-probe.cjs";

test("300 个尺寸探测任务并发受控且单张失败不影响批次", async () => {
  let active = 0;
  let maximumActive = 0;
  const probeImpl = async (url) => {
    active += 1;
    maximumActive = Math.max(maximumActive, active);
    await new Promise((resolve) => setTimeout(resolve, Number(url.split("/").pop()) % 4));
    active -= 1;
    if (url.endsWith("/127")) throw new Error("broken image");
    return { width: 4000, height: 3000, type: "jpg", length: 12345 };
  };
  const progress = [];
  const service = new ImageProbeService({
    probeImpl,
    concurrency: 6,
    onProgress: (item) => progress.push(item)
  });
  const urls = Array.from({ length: 300 }, (_value, index) => `https://example.test/${index}`);
  const result = await service.probeBatch(urls, "batch-1");

  assert.equal(result.results.length, 300);
  assert.equal(result.results.filter((item) => item.ok).length, 299);
  assert.equal(result.results.find((item) => item.url.endsWith("/127")).ok, false);
  assert.ok(maximumActive <= 6);
  assert.equal(progress.at(-1).completed, 300);
});

test("尺寸探测只在合法上下文提供时携带来源页 Referer", async () => {
  const calls = [];
  const service = new ImageProbeService({
    probeImpl: async (url, options) => {
      calls.push({ url, headers: options.headers });
      return { width: 1200, height: 800, type: "jpg" };
    }
  });
  await service.probeBatch([
    { url: "https://images.example/a.jpg", sourcePage: "https://site.example/article" },
    { url: "https://images.example/b.jpg", sourcePage: null }
  ], "referer-test");

  assert.equal(calls[0].headers.Referer, "https://site.example/article");
  assert.equal("Referer" in calls[1].headers, false);
});

test("真实流式探测取得 PNG 尺寸时不会读取完整大响应", async (context) => {
  let bytesWritten = 0;
  const pngHeader = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(pngHeader, 0);
  pngHeader.writeUInt32BE(13, 8);
  pngHeader.write("IHDR", 12, "ascii");
  pngHeader.writeUInt32BE(6000, 16);
  pngHeader.writeUInt32BE(4000, 20);

  const server = http.createServer((_request, response) => {
    response.writeHead(200, { "Content-Type": "image/png", "Content-Length": 8 * 1024 * 1024 });
    response.write(pngHeader);
    bytesWritten += pngHeader.length;
    const timer = setInterval(() => {
      const chunk = Buffer.alloc(64 * 1024);
      bytesWritten += chunk.length;
      if (!response.write(chunk)) response.once("drain", () => {});
    }, 2);
    response.on("close", () => clearInterval(timer));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const service = new ImageProbeService();
  const result = await service.probeOne(`http://127.0.0.1:${address.port}/large.png`);

  assert.equal(result.ok, true);
  assert.equal(result.width, 6000);
  assert.equal(result.height, 4000);
  assert.ok(bytesWritten < 8 * 1024 * 1024);
});
