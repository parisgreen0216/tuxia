require('./test-isolation.cjs').install();
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const sharp = require("sharp");
const reportPath = process.argv.find((value) => value.startsWith("--report-path="))?.slice("--report-path=".length);
const { app, BrowserWindow, ipcMain, protocol, session } = require("electron");
const isolatedProfile=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'tuxia-reader-profile-'));
app.setPath('userData',isolatedProfile);app.setPath('sessionData',isolatedProfile);
const { ReaderService } = require("../src/main/reader-service.cjs");
const {setWindowFullscreen,fullscreenState}=require('../src/main/window-fullscreen.cjs');
const { createReaderProgressStore } = require("../src/main/reader-progress.cjs");

protocol.registerSchemesAsPrivileged([{ scheme: "tuxia-reader", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
app.on("window-all-closed", () => {});
const keepAlive = setInterval(() => {}, 1000);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitUntil(window, condition) {
  for (let i = 0; i < 120; i += 1) {
    if (await window.webContents.executeJavaScript(condition)) return;
    await delay(50);
  }
  const state = await window.webContents.executeJavaScript(`({image:document.querySelector('.reader-page-item img')?.getAttribute('src'),naturalWidth:document.querySelector('.reader-page-item img')?.naturalWidth,complete:document.querySelector('.reader-page-item img')?.complete,error:document.querySelector('.reader-page-error')?.textContent,scrollY,innerWidth,innerHeight,height:document.documentElement.scrollHeight,endTop:document.querySelector('#readerEnd')?.getBoundingClientRect().top,hidden:document.hidden,focused:document.hasFocus()})`);
  throw new Error(`阅读界面未达到预期：${condition}；${JSON.stringify(state)}`);
}

async function main() {
  process.stderr.write("Reader Electron smoke starting\n");
  sharp.cache(false);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-reader-electron-"));
  const work = path.join(temp, "测试漫画");
  await fs.mkdir(work);
  let window;
  try {
    for (const chapter of ["第2話", "第10話", "最終話"]) {
      const directory = path.join(work, chapter);
      await fs.mkdir(directory);
      for (const [index, format] of ["jpeg", "png", "webp"].entries()) {
        const extension = format === "jpeg" ? "jpg" : format;
        await sharp({ create: { width: 400, height: 800, channels: 3, background: "white" } })
          .toFormat(format).toFile(path.join(directory, `${String(index + 1).padStart(3, "0")}.${extension}`));
      }
    }
    const service = new ReaderService(createReaderProgressStore(path.join(temp, "app-data")));
    session.defaultSession.protocol.handle("tuxia-reader", (request) => service.imageResponse(request.url));
    let readerWidth = 900;
    let progressSaveCalls = 0;
    const handlers = {
      'browser:preview-register':()=>({ok:true,browserSession:false,sources:[]}),
      "app:version": () => require("../package.json").version,
      "reader:choose-directory": async () => ({ ok: true, canceled: false, catalog: await service.openDirectory(work) }),
      "reader:get-catalog": async () => ({ ok: true, catalog: await service.catalog() }),
      "reader:open-chapter": async (_event, order) => ({ ok: true, chapter: await service.openChapter(order) }),
      "reader:close-chapter": () => { service.closeChapter(); return { ok: true }; },
      "reader:save-progress": async (_event, value) => { progressSaveCalls++; return { ok: true, position: await service.saveProgress(value) }; },
      "reader:get-width": () => readerWidth,
      "reader:set-width": (_event, value) => { readerWidth = value; return value; },
      "reader:get-fullscreen": () => fullscreenState(window),
      "reader:export-status": () => ({ ok:true, export:{status:'idle'} }),
      "reader:set-fullscreen": (_event, value) => setWindowFullscreen(window,value),
      "folders:get-current": () => ({ ok: true, directory: null, available: false, nextNumber: 1 }),
      "preferences:get-thumbnail-size": () => "small",
      "preferences:get-webp-save-mode": () => "jpg",
      "preferences:get-scroll-settings": () => ({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 })
    };
    for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, handler);
    window = new BrowserWindow({ show: true, width: 1100, height: 760, webPreferences: {
      preload: path.join(__dirname, "../src/main/preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true
    } });
    const errors = [];
    window.webContents.on("console-message", (_event, level, message) => { if (level >= 3) errors.push(message); });
    await window.loadFile(path.join(__dirname, "../index.html"));
    const evaluate = (script) => window.webContents.executeJavaScript(script);
    const layoutFrames = async () => {
      window.show();window.focus();
      await Promise.race([evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))"),delay(10000).then(()=>{throw new Error('阅读器前台布局帧等待超时');})]);
    };
    await waitUntil(window, `document.querySelector('#appVersion').textContent === 'v${require("../package.json").version}'`);
    await evaluate("document.querySelector('#readerEntryBtn').click()");
    await evaluate("document.querySelector('#readerChooseBtn').click()");
    await waitUntil(window, "document.querySelectorAll('.reader-chapter-row').length === 3");
    assert.deepEqual(await evaluate("[...document.querySelectorAll('.reader-chapter-row strong')].map(x => x.textContent)"), ["第2話", "第10話", "最終話"]);
    await evaluate("document.querySelector('.reader-chapter-row').click()");
    await waitUntil(window, "document.querySelectorAll('.reader-page-item').length === 3");
    await waitUntil(window, "document.querySelector('.reader-page-item img').naturalWidth === 400");
    await layoutFrames();
    assert.equal(await evaluate("document.querySelector('#readerCurrentChapter').textContent"), "第2話");
    assert.equal(await evaluate("document.querySelector('#readerEndPreviousBtn').classList.contains('hidden')"), true);
    await evaluate("document.querySelector('#readerWidth').value = 1150; document.querySelector('#readerWidth').dispatchEvent(new Event('input'))");
    assert.equal(await evaluate("document.querySelector('#readerWidthValue').textContent"), "1150px");
    await layoutFrames();
    await evaluate("window.scrollTo({top:document.documentElement.scrollHeight,behavior:'instant'})");
    await waitUntil(window, "window.scrollY > 1000 && document.querySelector('#readerEnd').getBoundingClientRect().top <= window.innerHeight");
    for (let attempt = 0; attempt < 30 && !(await service.catalog()).progress.chapters[0]?.read; attempt += 1) await delay(100);
    assert.equal((await service.catalog()).progress.chapters[0].read, true);
    await evaluate("document.querySelector('#readerEndNextBtn').click()");
    await waitUntil(window, "document.querySelector('#readerCurrentChapter').textContent === '第10話'");
    assert.equal(await evaluate("document.querySelectorAll('.reader-page-item').length"), 3);
    await evaluate("document.querySelector('#readerBackBtn').click()");
    await waitUntil(window, "!document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
    assert.match(await evaluate("document.querySelector('#readerRecent').textContent"), /第10話/);
    await evaluate("document.querySelector('#readerContinueBtn').click()");
    await waitUntil(window, "document.querySelector('#readerCurrentChapter').textContent === '第10話'");
    const originalBounds=window.getBounds();
    await evaluate("document.querySelector('#readerFullscreenBtn').click()");
    await waitUntil(window, "window.innerWidth > 1100");
    assert.equal(window.isFullScreen(), true);
    await evaluate("document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape', bubbles:true}))");
    await waitUntil(window, `window.innerWidth <= ${originalBounds.width}`);
    assert.equal(window.isFullScreen(), false);
    const closingPosition = new Promise((resolve) => ipcMain.once("reader:closing-position", (_event, value) => resolve(value)));
    window.webContents.send("reader:request-close-position");
    assert.equal((await Promise.race([closingPosition, delay(2000).then(() => { throw new Error("关闭前阅读进度未上报"); })])).chapter, 1);
    const beforeClosingSaves = progressSaveCalls;
    await evaluate("window.dispatchEvent(new Event('beforeunload')); true");
    await delay(60);
    assert.equal(progressSaveCalls, beforeClosingSaves, "主进程已接管最后保存后，卸载事件不得再次排队写进度");
    await evaluate("document.querySelector('#homeBrandBtn').click()");
    await waitUntil(window, "!document.querySelector('#hero').classList.contains('hidden') && document.querySelector('#readerPageWorkspace').classList.contains('hidden')");
    assert.equal((await service.catalog()).progress.recent.chapter, 1);
    await evaluate("document.querySelector('#readerEntryBtn').click()");
    await waitUntil(window, "!document.querySelector('#readerCatalogWorkspace').classList.contains('hidden')");
    assert.match(await evaluate("document.querySelector('#readerRecent').textContent"), /第10話/);
    assert.equal(errors.length, 0, errors.join("\n"));
    if (reportPath) await fs.writeFile(reportPath, JSON.stringify({ ok: true, chapters: 3, renderedPages: 3, fullscreen: true }), "utf8");
    process.stderr.write("Reader Electron smoke passed: directory, natural order, actual image render, width, read-state, continue, fullscreen/Esc\n");
  } finally {
    window?.destroy();
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  }
}

app.whenReady().then(main).then(() => { clearInterval(keepAlive); app.quit(); }).catch(async (error) => { if (reportPath) await fs.writeFile(`${reportPath}.error`, error.stack || String(error), "utf8").catch(() => {}); clearInterval(keepAlive); console.error(error); app.exit(1); });
