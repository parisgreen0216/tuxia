require('./test-isolation.cjs').install();
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const { app, BrowserWindow, ipcMain, protocol, session } = require("electron");
const isolatedProfile=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'tuxia-inspector-profile-'));
app.setPath('userData',isolatedProfile);app.setPath('sessionData',isolatedProfile);
const { ComicInspector } = require("../src/main/comic-inspector.cjs");
const { ChapterVariants } = require("../src/main/chapter-variants.cjs");
const { OfficialChapters } = require("../src/main/official-chapters.cjs");
const { ReaderExport } = require("../src/main/reader-export.cjs");
const { ReaderService } = require("../src/main/reader-service.cjs");
const { createReaderProgressStore } = require("../src/main/reader-progress.cjs");

protocol.registerSchemesAsPrivileged([
  { scheme: "tuxia-reader", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: "tuxia-inspector", privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);
app.on("window-all-closed", () => {});
const keepAlive = setInterval(() => {}, 1000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const screenshotDirectory = process.argv.find((item) => item.startsWith("--screenshots="))?.slice(14);

async function main() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-inspector-electron-"));
  let window;
  try {
    const root = path.join(temp, "魯蛇測試");
    const chapterName = "第001話 - 測試";
    const directory = path.join(root, chapterName);
    await fs.mkdir(directory, { recursive: true });
    for (const number of [1, 3, 4]) await sharp({ create: { width: 400, height: 800, channels: 3, background: "white" } })
      .jpeg().toFile(path.join(directory, `${String(number).padStart(3, "0")}.jpg`));
    const raw = await fs.readFile(path.join(directory, "001.jpg"));
    const source = path.join(temp, "本地替代章节"); await fs.mkdir(source);
    await sharp({ create: { width: 300, height: 500, channels: 3, background: "blue" } }).jpeg().toFile(path.join(source, "001.jpg"));
    await sharp({ create: { width: 300, height: 500, channels: 3, background: "green" } }).png().toFile(path.join(source, "002.png"));
    const task = { schemaVersion: 2, status: "partial", work: { title: "魯蛇測試", catalogUrl: "https://example.test/comic" }, chapters: [{
      order: 0, name: chapterName, directory: chapterName, url: "https://example.test/chapter/1",
      expectedPageCount: 4, status: "partial", pages: Array.from({ length: 4 }, (_, index) => ({
        pageNumber: index + 1, status: index === 1 ? "failed" : "success", savedFile: index === 1 ? null : `${String(index + 1).padStart(3, "0")}.jpg`,
        validation: null, candidates: ["https://example.test/image.jpg"], error: index === 1 ? "JPEG不完整" : null
      }))
    }] };
    await fs.writeFile(path.join(root, ".tuxia-comic-task.json"), JSON.stringify(task));
    const inspector = new ComicInspector({ userData: path.join(temp, "app-data"), fetchImpl: async () => new Response(raw.subarray(0, raw.length - 4)) });
    const variants = new ChapterVariants();
    const official = new OfficialChapters();
    const reader = new ReaderService(createReaderProgressStore(path.join(temp, "app-data")), inspector, variants);
    const exporter = new ReaderExport(inspector);
    let exportPlan = null;
    let pendingPreview = null;
    session.defaultSession.protocol.handle("tuxia-reader", (request) => reader.imageResponse(request.url));
    session.defaultSession.protocol.handle("tuxia-inspector", (request) => inspector.imageResponse(request.url));
    const handlers = {
      "app:version": () => "0.8.0",
      "reader:choose-directory": async () => ({ ok: true, canceled: false, catalog: await reader.openDirectory(root) }),
      "reader:get-catalog": async () => ({ ok: true, catalog: await reader.catalog() }),
      "reader:open-chapter": async (_event, order, versionId) => ({ ok: true, chapter: await reader.openChapter(order, versionId) }),
      "reader:close-chapter": () => { reader.closeChapter(); return { ok: true }; },
      "reader:save-progress": async (_event, value) => ({ ok: true, position: await reader.saveProgress(value) }),
      "reader:get-width": () => 900,
      "reader:set-width": (_event, value) => value,
      "reader:get-fullscreen": () => window.isFullScreen(),
      "reader:set-fullscreen": (_event, value) => { window.setFullScreen(value); return window.isFullScreen(); },
      "reader:export-prepare": async (_event, value) => { exportPlan = await exporter.prepare(root, temp, value); return { ok: true, destination: exportPlan.destination, chapters: exportPlan.library.chapters.length, canceled: false }; },
      "reader:export-start": async () => ({ ok: true, export: await exporter.start(exportPlan) }),
      "reader:export-status": () => ({ ok: true, export: exporter.status() }),
      "reader:export-pause": () => ({ ok: true, export: exporter.pause() }),
      "reader:export-resume": () => ({ ok: true, export: exporter.resume() }),
      "inspector:open-reader": () => inspector.open(reader.library.root),
      "inspector:refresh": () => inspector.refresh().then(() => inspector.overview()),
      "inspector:chapter": (_event, order) => inspector.chapter(order),
      "inspector:detail": (_event, { order, number }) => inspector.detail(order, number),
      "inspector:preview": (_event, { order, number, candidateIndex }) => inspector.preview(order, number, candidateIndex),
      "inspector:cancel-preview": () => { inspector.cancelPreview(); return { ok: true }; },
      "inspector:mark": (_event, { order, number, mark }) => inspector.mark(order, number, mark),
      "inspector:keep": (_event, { order, number }) => inspector.keep(order, number),
      "inspector:save-partial": (_event, { order, number }) => inspector.saveAcceptedPartial(order, number),
      "inspector:save-partial-batch": async (_event, { pages }) => ({ ok: true, results: await Promise.all(pages.map(async ({ order, number }) => {
        try { return await inspector.saveAcceptedPartial(order, number); }
        catch (error) { return { ok: false, order, number, error: error.message }; }
      })) }),
      "inspector:unkeep": (_event, { order, number }) => inspector.unkeep(order, number),
      "variants:list": async () => ({ ok: true, ...await variants.list() }),
      "variants:choose-local": async (_event, { order }) => { pendingPreview = await variants.inspectLocal(order, source); return { ok: true, token: "fixture", preview: pendingPreview }; },
      "variants:confirm-local": async () => ({ ok: true, item: await variants.importLocal(0, source, pendingPreview) }),
      "variants:activate": async (_event, { order, id }) => ({ ok: true, ...await variants.setActive(order, id) }),
      "variants:plan-apply": async (_event, { order, id }) => { await official.open(root); return { ok: true, token: 'fixture', plan: await official.plan(order, id) }; },
      "variants:apply-official": async (_event, { order, id, token }) => { assert.equal(token, 'fixture'); await official.open(root); return official.apply(order, id); },
      "inspector:batch-plan": (_event, { orders }) => ({ ok: true, plan: inspector.batchPlan(orders) }),
      "inspector:batch-state": () => ({ ok: true, batch: inspector.batchState() }),
      "inspector:batch-start": async (_event, { orders }) => ({ ok: true, batch: await inspector.startBatch(orders) }),
      "inspector:batch-pause": async () => ({ ok: true, batch: await inspector.pauseBatch() }),
      "inspector:batch-resume": async () => ({ ok: true, batch: await inspector.resumeBatch() }),
      "inspector:batch-cancel": async () => ({ ok: true, batch: await inspector.cancelBatch() }),
      "inspector:batch-keep": async (_event, { order, number }) => inspector.keepBatch(order, number),
      "folders:get-current": () => ({ ok: true, directory: null, available: false, nextNumber: 1 }),
      "preferences:get-thumbnail-size": () => "small",
      "preferences:get-webp-save-mode": () => "jpg",
      "preferences:get-scroll-settings": () => ({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 })
    };
    for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, handler);
    window = new BrowserWindow({ show: true, width: 1200, height: 820, webPreferences: {
      preload: path.join(__dirname, "../src/main/preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true
    } });
    const errors = [];
    window.webContents.on("console-message", (_event, level, message) => { if (level >= 3) errors.push(message); });
    await window.loadFile(path.join(__dirname, "../index.html"));
    const evaluate = (code) => window.webContents.executeJavaScript(code);
    const wait = async (code) => {
      for (let i = 0; i < 150; i += 1) { if (await evaluate(code)) return; await delay(50); }
      throw new Error(`界面未达到预期：${code}`);
    };
    await wait("document.querySelector('#appVersion').textContent === 'v0.8.0'");
    await evaluate("document.querySelector('#readerEntryBtn').click()");
    await evaluate("document.querySelector('#readerChooseBtn').click()");
    await wait("!document.querySelector('#readerInspectBtn').classList.contains('hidden')");
    await evaluate("document.querySelector('.reader-chapter-row').click()");
    await wait("document.querySelectorAll('.reader-page-item').length === 4");
    assert.equal(await evaluate("document.querySelectorAll('.reader-page-missing').length"), 1);
    await evaluate("document.querySelector('.reader-inspect-page').click()");
    await wait("!document.querySelector('#inspectorWorkspace').classList.contains('hidden') && document.querySelectorAll('.inspector-panel').length === 3");
    assert.match(await evaluate("document.querySelector('#inspectorSummary').textContent"), /缺页|待核对/);
    assert.match(await evaluate("document.querySelector('#inspectorCompare').textContent"), /第 002 页/);
    await wait("[...document.querySelectorAll('.inspector-panel img')].length === 2 && [...document.querySelectorAll('.inspector-panel img')].every(x => x.naturalWidth > 0)");
    if (screenshotDirectory) {
      await fs.mkdir(screenshotDirectory, { recursive: true });
      await fs.writeFile(path.join(screenshotDirectory, "01-缺页定位.png"), (await window.webContents.capturePage()).toPNG());
    }
    await evaluate("document.querySelector('#inspectorPreviewBtn').click()");
    await wait("document.querySelector('#inspectorStatus').textContent.includes('残缺预览')");
    await wait("document.querySelector('.inspector-panel:nth-child(2) img')?.naturalWidth > 0");
    if (screenshotDirectory) {
      await evaluate("window.scrollTo(0, 280)"); await delay(100);
      await fs.writeFile(path.join(screenshotDirectory, "02-残缺预览.png"), (await window.webContents.capturePage()).toPNG());
    }
    await wait("!document.querySelector('#inspectorSavePartialBtn').disabled");
    await evaluate("window.confirm = () => true; document.querySelector('#inspectorSavePartialBtn').click()");
    await wait("document.querySelector('#inspectorStatus').textContent.includes('已保存残缺图片')");
    assert.equal((await fs.readdir(directory)).includes('002.png'), true);
    if (screenshotDirectory) await fs.writeFile(path.join(screenshotDirectory, '07-残缺页已落地.png'), (await window.webContents.capturePage()).toPNG());
    await evaluate("window.confirm = () => true; document.querySelector('#inspectorChangeSourceBtn').click(); document.querySelector('#inspectorVariantChooseBtn').click()");
    await wait("document.querySelector('#inspectorVariantStatus').textContent.includes('已导入')");
    await wait("document.querySelector('#inspectorVariantSelect').options.length === 2 && document.querySelector('#inspectorVariantSelect').options[1].value !== 'original'");
    await evaluate("document.querySelector('#inspectorVariantSelect').selectedIndex = 1; document.querySelector('#inspectorVariantSelect').dispatchEvent(new Event('change')); document.querySelector('#inspectorVariantActivateBtn').click()");
    await wait("document.querySelector('#inspectorVariantStatus').textContent.includes('设为本话默认阅读版本')");
    await wait("document.querySelector('#inspectorVariantSummary').textContent.includes('目标：第001話')");
    await wait("document.querySelectorAll('.inspector-panel').length === 3");
    if (screenshotDirectory) await fs.writeFile(path.join(screenshotDirectory, "03-章节换源.png"), (await window.webContents.capturePage()).toPNG());
    await evaluate("document.querySelector('#inspectorBatchPlanBtn').click()");
    await wait("document.querySelector('#inspectorBatchStatus').textContent.includes('预计')");
    await evaluate("document.querySelector('#inspectorBatchStartBtn').click()");
    await wait("document.querySelector('#inspectorBatchStatus').textContent.includes('批量检查')");
    await wait("document.querySelectorAll('.inspector-batch-card').length === 1");
    await wait("document.querySelector('.inspector-batch-card small')?.textContent.includes('partial')");
    await evaluate("[...document.querySelectorAll('.inspector-batch-card button')].find(x => x.textContent === '保留参考').click()");
    await wait("document.querySelector('.inspector-batch-card input[type=checkbox]') !== null");
    await evaluate("document.querySelector('.inspector-batch-card input[type=checkbox]').click(); document.querySelector('#inspectorBatchSavePartialBtn').click()");
    await wait("document.querySelector('#inspectorBatchStatus').textContent.includes('失败/跳过 1 张')");
    assert.equal((await fs.readdir(directory)).includes('002.png'), true);
    if (screenshotDirectory) { await evaluate("window.scrollTo(0, 0)"); await delay(100); await fs.writeFile(path.join(screenshotDirectory, "04-批量缺页.png"), (await window.webContents.capturePage()).toPNG()); }
    await inspector.pauseBatch();
    await evaluate("document.querySelector('#inspectorBackBtn').click()");
    await wait("!document.querySelector('#readerPageWorkspace').classList.contains('hidden')");
    await evaluate("document.querySelector('#readerBackBtn').click()");
    await wait("!document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
    await evaluate("document.querySelector('#readerExportBtn').click()");
    await wait("document.querySelector('#readerExportStatus').textContent.includes('done')");
    assert.equal((await fs.readdir(path.join(temp, "魯蛇測試-阅读副本", chapterName))).length, 2);
    if (screenshotDirectory) await fs.writeFile(path.join(screenshotDirectory, "05-阅读版本导出.png"), (await window.webContents.capturePage()).toPNG());
    await evaluate("document.querySelector('.reader-chapter-row').click()");
    await wait("document.querySelectorAll('.reader-page-item').length === 2");
    assert.equal(await evaluate("document.querySelector('#readerVersion').value !== 'original'"), true);
    if (screenshotDirectory) await fs.writeFile(path.join(screenshotDirectory, "06-替代版阅读.png"), (await window.webContents.capturePage()).toPNG());
    await evaluate("document.querySelector('#readerVersion').value = 'original'; document.querySelector('#readerVersion').dispatchEvent(new Event('change'))");
    await wait("document.querySelectorAll('.reader-page-item').length === 4");
    assert.equal(await evaluate("document.querySelector('#readerVersion').value"), "original");
    await evaluate("document.querySelector('#readerVersion').selectedIndex = 1; document.querySelector('#readerVersion').dispatchEvent(new Event('change'))");
    await wait("document.querySelectorAll('.reader-page-item').length === 2");
    await evaluate("document.querySelector('#readerBackBtn').click()");
    await wait("!document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
    await evaluate("document.querySelector('#readerInspectBtn').click()");
    await wait("!document.querySelector('#inspectorWorkspace').classList.contains('hidden')");
    await evaluate("document.querySelector('#inspectorIncompleteOnly').checked = false; document.querySelector('#inspectorIncompleteOnly').dispatchEvent(new Event('change')); document.querySelector('.inspector-chapter')?.click()");
    await wait("document.querySelector('#inspectorVariantSummary').textContent.includes('目标：第001話')");
    await wait("!document.querySelector('#inspectorControls').classList.contains('hidden')");
    await evaluate("document.querySelector('#inspectorVariantSelect').selectedIndex = 1; document.querySelector('#inspectorVariantSelect').dispatchEvent(new Event('change'));");
    assert.equal(await evaluate("document.querySelector('#inspectorVariantApplyBtn').disabled"), false,
      await evaluate("JSON.stringify({summary:document.querySelector('#inspectorVariantSummary').textContent, options:[...document.querySelector('#inspectorVariantSelect').options].map(x=>[x.value,x.textContent]), selected:document.querySelector('#inspectorVariantSelect').value})"));
    await evaluate("document.querySelector('#inspectorVariantApplyBtn').click()");
    try { await wait("document.querySelector('#inspectorVariantStatus').textContent.includes('替换成功')"); }
    catch (error) { throw new Error(`${error.message}: ${await evaluate("document.querySelector('#inspectorVariantStatus').textContent")}`); }
    assert.equal(await evaluate("document.querySelector('#inspectorWorkspace').classList.contains('hidden')"), false);
    assert.equal(await evaluate("document.querySelector('#inspectorFormalNotice').textContent.includes('完整替换')"), true);
    assert.equal(await evaluate("getComputedStyle(document.querySelector('#inspectorPageStrip')).display"), 'none');
    assert.deepEqual((await fs.readdir(directory)).sort(), ['001.jpg', '002.png']);
    if (screenshotDirectory) await fs.writeFile(path.join(screenshotDirectory, '08-整话已应用.png'), (await window.webContents.capturePage()).toPNG());
    assert.equal(errors.length, 0, errors.join("\n"));
    console.log("Inspector Electron smoke passed: fixed slots, comparison, partial preview, keep, return to reader");
    console.log(JSON.stringify({ok:true,fixedSlots:true,comparison:true,partialPreview:true,returnToReader:true}));
  } finally {
    window?.destroy();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  }
}
app.whenReady().then(main).then(() => { clearInterval(keepAlive); app.quit(); }).catch((error) => { clearInterval(keepAlive); console.error(error); app.exit(1); });
