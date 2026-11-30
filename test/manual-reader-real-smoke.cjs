require('./test-isolation.cjs').install();
// Read-only acceptance against an explicitly supplied local manga directory.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const sharp = require("sharp");
const { app, BrowserWindow, ipcMain, protocol, session } = require("electron");
const { ReaderService } = require("../src/main/reader-service.cjs");
const { createReaderProgressStore } = require("../src/main/reader-progress.cjs");

const directory = process.argv[2];
if (!directory) throw new Error("用法：electron test/manual-reader-real-smoke.cjs <已有漫画目录>");
protocol.registerSchemesAsPrivileged([{ scheme: "tuxia-reader", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.on("window-all-closed", () => {});
const keepAlive = setInterval(() => {}, 1000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(window, expression) {
  for (let i = 0; i < 200; i += 1) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await delay(50);
  }
  throw new Error(`界面未达到预期：${expression}`);
}
async function fileManifest(root) {
  const result = new Map();
  const visit = async (current) => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) await visit(target);
      else if (entry.isFile()) {
        const hash = createHash("sha256");
        for await (const chunk of createReadStream(target)) hash.update(chunk);
        result.set(path.relative(root, target), hash.digest("hex"));
      } else throw new Error(`漫画目录存在非普通文件：${target}`);
    }
  };
  await visit(root);
  return result;
}

async function main() {
  sharp.cache(false);
  const root = await fs.realpath(directory);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-reader-real-ui-"));
  const start = Date.now();
  process.stderr.write("正在只读计算源目录首次 SHA-256 快照…\n");
  const before = await fileManifest(root);
  const service = new ReaderService(createReaderProgressStore(path.join(temp, "app-data")));
  let window;
  try {
    const scanStarted = Date.now();
    const catalog = await service.openDirectory(root);
    const catalogScanMs = Date.now() - scanStarted;
    const total = catalog.chapters.reduce((sum, chapter) => sum + chapter.pageCount, 0);
    assert.equal(catalog.chapters.length, 130);
    assert.equal(total, 4809);
    assert.match(catalog.chapters.at(-1).name, /最終|最终/);
    const find = (number) => {
      const index = catalog.chapters.findIndex((chapter) => new RegExp(`第0*${number}(?:話|话)`).test(chapter.name));
      assert.ok(index >= 0, `找不到第${number}话`);
      return index;
    };
    const selected = [1, 38, 52, 60, 62, 100, 129].map(find);
    const png = [];
    for (const order of selected) {
      const chapter = await service.openChapter(order);
      assert.equal(chapter.pages.length, catalog.chapters[order].pageCount);
      if ([52, 60, 62].includes(Number(/第0*(\d+)/.exec(chapter.chapter)?.[1]))) {
        png.push({ chapter: chapter.chapter, count: chapter.pages.filter((page) => page.name.toLowerCase().endsWith(".png")).length });
      }
    }
    assert.equal(png.length, 3);
    assert.ok(png.every((item) => item.count > 0));
    session.defaultSession.protocol.handle("tuxia-reader", (request) => service.imageResponse(request.url));
    const handlers = {
      "app:version": () => require("../package.json").version,
      "reader:choose-directory": async () => ({ ok: true, canceled: false, catalog: await service.openDirectory(root) }),
      "reader:get-catalog": async () => ({ ok: true, catalog: await service.catalog() }),
      "reader:open-chapter": async (_event, order) => ({ ok: true, chapter: await service.openChapter(order) }),
      "reader:close-chapter": () => { service.closeChapter(); return { ok: true }; },
      "reader:save-progress": async (_event, value) => ({ ok: true, position: await service.saveProgress(value) }),
      "reader:get-width": () => 900,
      "reader:set-width": (_event, value) => value,
      "reader:get-fullscreen": () => window.isFullScreen(),
      "reader:set-fullscreen": (_event, value) => { window.setFullScreen(value); return window.isFullScreen(); },
      "folders:get-current": () => ({ ok: true, directory: null, available: false, nextNumber: 1 }),
      "preferences:get-thumbnail-size": () => "small",
      "preferences:get-webp-save-mode": () => "jpg",
      "preferences:get-scroll-settings": () => ({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 })
    };
    for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, handler);
    window = new BrowserWindow({ show: true, width: 1200, height: 800, webPreferences: {
      preload: path.join(__dirname, "../src/main/preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true
    } });
    const errors = [];
    window.webContents.on("console-message", (_event, level, message) => { if (level >= 3) errors.push(message); });
    await window.loadFile(path.join(__dirname, "../index.html"));
    const evaluate = (script) => window.webContents.executeJavaScript(script);
    const uiStarted = Date.now();
    await evaluate("document.querySelector('#readerEntryBtn').click(); document.querySelector('#readerChooseBtn').click()");
    await waitUntil(window, "document.querySelectorAll('.reader-chapter-row').length === 130");
    const catalogUiMs = Date.now() - uiStarted;
    const rendererMemory = () => app.getAppMetrics().find((item) => item.pid === window.webContents.getOSProcessId())?.memory?.workingSetSize ?? null;
    const rendererMemoryBefore = rendererMemory();
    for (const order of [selected[0], selected[1], selected[2], selected[3], selected[4], selected[5], 129]) {
      await evaluate(`document.querySelectorAll('.reader-chapter-row')[${order}].click()`);
      await waitUntil(window, `document.querySelector('#readerCurrentChapter').textContent === ${JSON.stringify(catalog.chapters[order].name)}`);
      await waitUntil(window, "document.querySelector('.reader-page-item img')?.naturalWidth > 0");
      assert.equal(await evaluate("document.querySelectorAll('.reader-page-item').length"), catalog.chapters[order].pageCount);
      if (order === selected[0]) {
        const loaded = await evaluate("document.querySelectorAll('.reader-page-item img[src]').length");
        assert.ok(loaded < catalog.chapters[order].pageCount, "不应同时加载整章所有图片");
        await evaluate("window.scrollTo(0, 6000)");
        await delay(250);
        assert.ok(await evaluate("document.querySelectorAll('.reader-page-item img[src]').length") < catalog.chapters[order].pageCount);
        await evaluate("window.scrollTo(0, document.body.scrollHeight)");
        await waitUntil(window, "document.querySelector('.reader-page-item:last-child img').naturalWidth > 0");
        assert.ok(await evaluate("document.querySelectorAll('.reader-page-item img[src]').length") < catalog.chapters[order].pageCount);
      }
      const pngPage = new Map([[selected[2], 22], [selected[3], 40], [selected[4], 43]]).get(order);
      if (pngPage) {
        await evaluate(`document.querySelectorAll('.reader-page-item')[${pngPage - 1}].scrollIntoView()`);
        await waitUntil(window, `document.querySelectorAll('.reader-page-item img')[${pngPage - 1}].naturalWidth > 0`);
        assert.match(await evaluate(`document.querySelectorAll('.reader-page-item img')[${pngPage - 1}].dataset.url`), /^tuxia-reader:\/\//);
      }
      await evaluate("document.querySelector('#readerBackBtn').click()");
      await waitUntil(window, "!document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
    }
    assert.equal(errors.length, 0, errors.join("\n"));
    const rendererMemoryAfter = rendererMemory();
    service.closeChapter();
    process.stderr.write("正在只读计算源目录第二次 SHA-256 快照…\n");
    const after = await fileManifest(root);
    assert.deepEqual(after, before, "漫画图片、任务JSON、报告及所有源文件必须完全不变");
    process.stderr.write(JSON.stringify({ chapters: catalog.chapters.length, pages: total, filesUnchanged: before.size,
      pngChapters: png, catalogScanMs, catalogUiMs, rendererWorkingSetKbBefore: rendererMemoryBefore,
      rendererWorkingSetKbAfter: rendererMemoryAfter, elapsedSeconds: Math.round((Date.now() - start) / 1000) }) + "\n");
  } finally {
    window?.destroy();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  }
}

app.whenReady().then(main).then(() => { clearInterval(keepAlive); app.quit(); }).catch((error) => { clearInterval(keepAlive); console.error(error); app.exit(1); });
