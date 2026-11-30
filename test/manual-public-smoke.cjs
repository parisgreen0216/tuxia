require('./test-isolation.cjs').install();
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { DownloadManager } = require("../src/main/download-manager.cjs");
const { ImageProbeService } = require("../src/main/image-probe.cjs");
const { PageFetcher } = require("../src/main/page-fetcher.cjs");

const pages = [
  { kind: "摄影图片页", url: "https://www.flickr.com/explore", endToEnd: true },
  { kind: "Wikipedia", url: "https://en.wikipedia.org/wiki/NASA", endToEnd: true },
  { kind: "Wikimedia", url: "https://commons.wikimedia.org/wiki/Commons:Featured_pictures" },
  { kind: "srcset页面", url: "https://developer.mozilla.org/en-US/docs/Web/HTML/Guides/Responsive_images" },
  { kind: "HTTP重定向", url: "http://wikipedia.org/wiki/NASA", endToEnd: true },
  { kind: "大型文章", url: "https://en.wikipedia.org/wiki/Apollo_11" }
];

async function run() {
  const { DOMParser } = await import("linkedom");
  const { collectImagesFromHtml } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/collector.js")).href);
  const { ImageQueue } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/image-queue.js")).href);
  const fetcher = new PageFetcher({ timeoutMs: 30_000 });
  const report = [];

  for (const target of pages) {
    const row = { kind: target.kind, requestedUrl: target.url };
    try {
      const page = await fetcher.fetchHtml(target.url);
      const collected = collectImagesFromHtml(page.html, page.finalUrl, { parser: new DOMParser() });
      const queue = new ImageQueue(collected.images);
      const requests = queue.getCandidateRequests().slice(0, 15);
      const probe = await new ImageProbeService({ concurrency: 4, timeoutMs: 15_000 }).probeBatch(requests, `public-${report.length}`);
      probe.results.forEach((result) => queue.applyProbeResult(result));
      Object.assign(row, {
        ok: true,
        status: page.status,
        finalUrl: page.finalUrl,
        htmlBytes: page.byteLength,
        imageEntries: collected.images.length,
        uniqueCandidates: collected.diagnostics.uniqueCandidateCount,
        probed: probe.results.length,
        dimensionsSucceeded: probe.results.filter((item) => item.ok).length
      });

      if (target.endToEnd) {
        const successfulUrls = new Set(probe.results.filter((item) => item.ok).map((item) => item.url));
        const downloadable = queue.getAll().filter((item) => successfulUrls.has(item.url)).slice(0, 3);
        const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-public-smoke-"));
        try {
          const downloaded = await new DownloadManager({ concurrency: 3, maxAttempts: 2 }).start({
            directory,
            startNumber: 1,
            items: downloadable
          });
          row.downloadAttempted = downloadable.length;
          row.downloadSucceeded = downloaded.successCount;
          row.downloadFailed = downloaded.failureCount;
          row.files = (await fs.readdir(directory)).sort();
        } finally {
          await fs.rm(directory, { recursive: true, force: true });
        }
      }
    } catch (error) {
      Object.assign(row, { ok: false, errorCode: error?.code || "unexpected", error: error?.message || String(error) });
    }
    report.push(row);
  }
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (!report.some((item) => item.downloadSucceeded > 0)) process.exitCode = 1;
}

run().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
