import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { ComicChapterDownloader, validateImageFile } from "../src/main/comic-downloader.cjs";

test("受控网络故障不会伪造成功或跳号，备用图源可接管", async (context) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-net-faults-"));
  const image = {
    jpg: await sharp({ create: { width: 12, height: 8, channels: 3, background: "red" } }).jpeg().toBuffer(),
    png: await sharp({ create: { width: 12, height: 8, channels: 3, background: "red" } }).png().toBuffer(),
    webp: await sharp({ create: { width: 12, height: 8, channels: 3, background: "red" } }).webp().toBuffer()
  };
  const requests = new Map();
  const requestTimes = new Map();
  const server = http.createServer((request, response) => {
    const key = request.url;
    requests.set(key, (requests.get(key) ?? 0) + 1);
    requestTimes.set(key, [...(requestTimes.get(key) ?? []), Date.now()]);
    if (/^\/(403|404|429|500)$/.test(key)) { response.writeHead(Number(key.slice(1))); response.end("blocked"); return; }
    if (key === "/timeout") { setTimeout(() => { if (!response.destroyed) response.end(); }, 500); return; }
    if (key === "/reset") { request.socket.destroy(); return; }
    if (key === "/html") { response.writeHead(200, { "Content-Type": "text/html" }); response.end("<html>verification</html>"); return; }
    const match = /^\/(good|truncated)\.(jpg|png|webp)$/.exec(key);
    if (match) {
      const buffer = image[match[2]];
      response.writeHead(200, { "Content-Type": `image/${match[2] === "jpg" ? "jpeg" : match[2]}` });
      response.end(match[1] === "good" ? buffer : buffer.subarray(0, 12));
      return;
    }
    response.writeHead(404); response.end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  context.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  });
  const run = async (name, candidates, succeeds, extension = "jpg") => {
    const directory = path.join(root, name);
    const page = { pageNumber: 7, candidates: candidates.map((candidate) => `${base}${candidate}`), status: "waiting", retryCount: 0 };
    const chapter = { url: `${base}/chapter`, expectedPageCount: 1, pageCountConfirmed: true, pages: [page] };
    const downloader = new ComicChapterDownloader({ concurrency: 1, attemptsPerCandidate: 2, requestTimeoutMs: 150 });
    const result = await downloader.download({ chapter, directory });
    assert.equal(result.complete, false, "只有第7页，不能误报整章完成");
    assert.equal(result.successCount, succeeds ? 1 : 0, `${name}: ${page.error}`);
    assert.equal(page.status, succeeds ? "success" : "failed", name);
    assert.equal(page.pageNumber, 7, name);
    const files = await fs.readdir(directory);
    assert.deepEqual(files.filter((file) => file.endsWith(".part")), [], name);
    assert.deepEqual(files.filter((file) => /^007\./.test(file)), succeeds ? [`007.${extension}`] : [], name);
    if (succeeds) assert.equal((await validateImageFile(path.join(directory, page.savedFile))).format, extension);
    else assert.ok(page.error, name);
    return page;
  };
  for (const status of [403, 404, 429, 500]) {
    const page = await run(`http-${status}`, [`/${status}`], false);
    assert.match(page.error, new RegExp(`HTTP ${status}`));
    assert.equal(requests.get(`/${status}`), 2);
  }
  assert.ok(requestTimes.get("/429")[1] - requestTimes.get("/429")[0] >= 850, "429重试需要退避，不得紧贴服务器反复请求");
  assert.ok(requestTimes.get("/500")[1] - requestTimes.get("/500")[0] >= 400, "500临时错误需要退避");
  for (const fault of ["timeout", "reset", "html", "truncated.jpg", "truncated.png", "truncated.webp"]) {
    await run(fault.replace(".", "-"), [`/${fault}`], false);
    assert.equal(requests.get(`/${fault}`), 2, fault);
  }
  const fallback = await run("fallback", ["/403", "/good.png"], true, "png");
  assert.equal(fallback.sourceUrl, `${base}/good.png`);
  await run("jpeg", ["/good.jpg"], true);
  await run("webp", ["/good.webp"], true, "webp");
});
