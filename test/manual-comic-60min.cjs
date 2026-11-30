require('./test-isolation.cjs').install();
// Local-only reliability run. Deliberately takes at least 60 minutes.
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const { ComicBookService } = require("../src/main/comic-book-service.cjs");

const counts = [40, 41, 42, 43, 44, 45, 46, 47, 48, 49];
const delayMs = 24_000;
const root = process.env.TUXIA_STRESS_ROOT || path.join(os.tmpdir(), `tuxia-stress-${Date.now()}`);
const telemetryPath = path.join(root, "reliability-telemetry.ndjson");
const started = Date.now();
let activeRequests = 0;
let peakRequests = 0;
let retryResponses = 0;
let lastProgress = null;
const requestCounts = new Map();

async function main() {
  await fs.mkdir(root, { recursive: true });
  const record = async (value) => {
    const line = `${JSON.stringify(value)}\n`;
    await fs.appendFile(telemetryPath, line, "utf8");
    process.stdout.write(line);
  };
  const images = {
    jpg: await sharp({ create: { width: 40, height: 60, channels: 3, background: "red" } }).jpeg().toBuffer(),
    png: await sharp({ create: { width: 1, height: 2, channels: 3, background: "white" } }).png().toBuffer(),
    webp: await sharp({ create: { width: 32, height: 48, channels: 3, background: "blue" } }).webp().toBuffer()
  };
  const server = http.createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://127.0.0.1").pathname;
    const match = /^\/image\/(\d+)\/(\d+)\.(jpg|png|webp)$/.exec(pathname);
    if (!match) { response.writeHead(404); response.end(); return; }
    const count = (requestCounts.get(pathname) || 0) + 1;
    requestCounts.set(pathname, count);
    activeRequests += 1;
    peakRequests = Math.max(peakRequests, activeRequests);
    try {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (Number(match[2]) === 13 && count === 1) {
        retryResponses += 1;
        response.writeHead(500); response.end("temporary");
      } else {
        const type = match[3] === "jpg" ? "jpeg" : match[3];
        response.writeHead(200, { "Content-Type": `image/${type}` });
        response.end(images[match[3]]);
      }
    } finally { activeRequests -= 1; }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const pageFetcher = { async fetchHtml(url) {
    const chapter = Number(new URL(url).pathname.match(/\/chapter\/(\d+)/)?.[1]);
    if (!chapter) return {
      finalUrl: url,
      html: `<title>《长跑测试》</title><h1>长跑测试</h1>${counts.map((_, i) => `<a href="${base}/chapter/${i + 1}">第${i + 1}話-长跑</a>`).join("")}`
    };
    return {
      finalUrl: url,
      html: `<h1>第${chapter}話</h1>${Array.from({ length: counts[chapter - 1] }, (_, i) => {
        const ext = ["jpg", "png", "webp"][i % 3];
        return `<img alt="第${i + 1}頁" src="${base}/image/${chapter}/${i + 1}.${ext}">`;
      }).join("")}`
    };
  } };
  const service = new ComicBookService({ pageFetcher, minFreeBytes: 0, onProgress: (value) => { lastProgress = value; } });
  await record({ event: "start", root, started: new Date(started).toISOString(), chapters: counts.length, pages: counts.reduce((a, b) => a + b, 0), delayMs });
  const monitor = setInterval(async () => {
    const memory = process.memoryUsage();
    const manifest = path.join(root, "长跑测试", ".tuxia-comic-task.json");
    let size = 0;
    let completeChapters = 0;
    let partCount = 0;
    try {
      size = (await fs.stat(manifest)).size;
      const chapters = JSON.parse(await fs.readFile(manifest, "utf8")).chapters || [];
      completeChapters = chapters.filter((chapter) => chapter.status === "complete").length;
      const current = chapters.find((chapter) => chapter.status === "downloading");
      if (current) partCount = (await fs.readdir(path.join(root, "长跑测试", current.directory))).filter((name) => name.endsWith(".part")).length;
    } catch {}
    await record({ event: "sample", elapsedMin: Number(((Date.now() - started) / 60000).toFixed(2)), rssMB: Number((memory.rss / 1048576).toFixed(1)), heapMB: Number((memory.heapUsed / 1048576).toFixed(1)), activeRequests, peakRequests, partCount, activeHandles: process._getActiveHandles().length, completeChapters, manifestBytes: size, uiCompleteCount: lastProgress?.completeCount ?? null, uiCurrentChapter: lastProgress?.currentChapter?.name ?? null });
  }, 60_000);
  try {
    const result = await service.startBook({ catalogUrl: `${base}/catalog`, rootDirectory: root, selectedOrders: counts.map((_, i) => i) });
    const task = await service.readTask(result.workDirectory);
    const pages = task.chapters.flatMap((chapter) => chapter.pages);
    const verified = await service.verifyBook(result.workDirectory);
    await record({ event: "final", elapsedMin: Number(((Date.now() - started) / 60000).toFixed(2)), status: result.status, verifiedStatus: verified.status, completeChapters: verified.completeCount, pages: pages.length, successPages: pages.filter((page) => page.status === "success").length, retryResponses, peakRequests, root });
    if (Date.now() - started < 60 * 60_000 || verified.status !== "complete" || verified.completeCount !== 10 || pages.length !== 445) process.exitCode = 1;
  } finally {
    clearInterval(monitor);
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
