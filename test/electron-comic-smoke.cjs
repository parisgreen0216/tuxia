require('./test-isolation.cjs').install();
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const os = require("node:os");
const sharp = require("sharp");
const reportPath = process.argv.find((value) => value.startsWith("--report-path="))?.slice("--report-path=".length);
const screenshotDirectory = process.argv.find((value) => value.startsWith("--screenshots="))?.slice("--screenshots=".length);
const { app, BrowserWindow, ipcMain } = require("electron");
const isolatedProfile=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'tuxia-comic-profile-'));
app.setPath('userData',isolatedProfile);app.setPath('sessionData',isolatedProfile);

const catalogUrl = "https://example.test/comic/123";
const chapters = Array.from({ length: 85 }, (_, order) => ({ order, name: `第${order + 1}話-章节${order + 1}`, url: `${catalogUrl}/${order + 1}` }));
let started = null;
let finishResume = null;
let fixtureImage = null;
const handlers = {
  'browser:preview-register':()=>({ok:true,browserSession:false,sources:[]}),
  "app:version": () => require("../package.json").version,
  "folders:get-current": () => ({ directory: null, available: false, nextNumber: 1 }),
  "preferences:get-thumbnail-size": () => "small",
  "preferences:get-webp-save-mode": () => "jpg",
  "preferences:get-scroll-settings": () => ({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 }),
  "comics:identify": () => ({ ok: true, workTitle: "模拟漫画", catalogUrl, chapterCount: 85, chapters }),
  "comics:choose-directory": () => ({ ok: true, canceled: false, directory: "C:\\ComicTest", existingTask: null }),
  "comics:prepare": () => ({ ok: true, workTitle: "模拟漫画", catalogUrl, chapterCount: 10, chapters, workDirectory: "C:\\ComicTest\\模拟漫画", existingTask: false, existingSummary: null }),
  "comics:outcome": () => ({ ok: true, available: true, title: "模拟漫画", total: 85, formalComplete: 85, complete: 85, chapters: [] }),
  "comics:thumbnail": async (_event, { order, number, size }) => {
    if (order !== 1 || number !== 17 || !fixtureImage) return { ok: false, error: { message: "图片尚未成功保存" } };
    const bytes = await sharp(fixtureImage).resize(size === "large" ? 900 : 150, 900, { fit: "inside" }).jpeg().toBuffer();
    return { ok: true, imageUrl: `data:image/jpeg;base64,${bytes.toString("base64")}`, filename: "017.jpg" };
  },
  "comics:start": (_event, payload) => {
    started = payload;
    return { ok: true, workTitle: "模拟漫画", catalogUrl, workDirectory: "C:\\ComicTest\\模拟漫画", taskPath: "C:\\ComicTest\\模拟漫画\\.tuxia-comic-task.json", selectedCount: payload.selectedOrders.length, completeCount: payload.selectedOrders.length, incompleteCount: 0, pendingCount: 0, status: "complete", chapters: payload.selectedOrders.map((order) => ({ order, name: chapters[order].name, status: "complete", expectedPageCount: order === 0 ? 210 : 20, pageCountConfirmed: true, successCount: order === 0 ? 210 : 20, failedPages: [] })) };
  },
  "comics:verify": () => ({ ok: true, workTitle: "模拟漫画", catalogUrl, workDirectory: "C:\\ComicTest\\模拟漫画", taskPath: "C:\\ComicTest\\模拟漫画\\.tuxia-comic-task.json", selectedCount: 3, completeCount: 2, incompleteCount: 1, pendingCount: 0, status: "partial", chapters: [{ order: 1, name: "第2話-章节2", status: "incomplete", failedPages: [17], error: "图片文件缺失" }] }),
  "comics:resume": () => new Promise((resolve) => { finishResume = resolve; }),
  "comics:stop": () => {
    finishResume?.({ ok: true, workTitle: "模拟漫画", catalogUrl, workDirectory: "C:\\ComicTest\\模拟漫画", taskPath: "C:\\ComicTest\\模拟漫画\\.tuxia-comic-task.json", selectedCount: 3, completeCount: 2, incompleteCount: 0, pendingCount: 1, status: "paused", chapters: [{ order: 1, name: "第2話-章节2", status: "paused", failedPages: [17] }] });
    return { ok: true, stopped: true };
  }
};

async function run() {
  const fixtureRoot = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-live-"));
  fixtureImage = path.join(fixtureRoot, "017.jpg");
  await sharp({ create: { width: 500, height: 700, channels: 3, background: "#82a5c2" } }).jpeg().toFile(fixtureImage);
  for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, handler);
  const window = new BrowserWindow({
    show: true, width: 1100, height: 800,
    webPreferences: { preload: path.join(__dirname, "../src/main/preload.cjs"), nodeIntegration: false, contextIsolation: true, sandbox: true }
  });
  const errors = [];
  window.webContents.on("console-message", (_event, level, message) => { if (level >= 3) errors.push(message); });
  await window.loadFile(path.join(__dirname, "../index.html"));
  const evaluate = (code) => window.webContents.executeJavaScript(code);
  async function waitUntil(code) {
    for (let i = 0; i < 100; i += 1) {
      if (await evaluate(code)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`界面未达到预期状态：${code}`);
  }
  await evaluate("document.querySelector('#comicEntryBtn').click()");
  assert.equal(await evaluate("!document.querySelector('#comicWorkspace').classList.contains('hidden')"), true);
  await evaluate(`document.querySelector('#comicUrl').value = ${JSON.stringify(catalogUrl)}; document.querySelector('#comicIdentifyBtn').click()`);
  await waitUntil("document.querySelectorAll('#comicChapterList input').length === 85");
  assert.equal(await evaluate("[...document.querySelectorAll('#comicChapterList input')].every(x => x.checked)"), true);
  assert.equal(await evaluate("document.querySelector('#comicSelectedCount').textContent"), "已选 85 章");
  await evaluate("document.querySelector('#comicClearSelectionBtn').click()");
  assert.equal(await evaluate("[...document.querySelectorAll('#comicChapterList input')].every(x => !x.checked)"), true);
  assert.equal(await evaluate("document.querySelector('#comicSelectedCount').textContent"), "已选 0 章");
  assert.equal(await evaluate("document.querySelector('#comicStartBtn').disabled"), true);
  assert.equal(await evaluate("document.querySelector('#comicStartOrder').value === '' && document.querySelector('#comicEndOrder').value === ''"), true);
  await evaluate("document.querySelectorAll('#comicChapterList input')[0].click()");
  await evaluate("document.querySelector('#comicChooseBtn').click()");
  await waitUntil("!document.querySelector('#comicStartBtn').disabled");
  await evaluate("window.confirm = () => true; document.querySelector('#comicStartBtn').click()");
  await waitUntil("document.querySelector('#comicReport').textContent.includes('整本漫画：共85话')");
  assert.deepEqual(started.selectedOrders, [0]);
  assert.match(await evaluate("document.querySelector('#comicReport').textContent"), /本次选择：1话 · 已处理：1话 · 完成：1话 · 未完成：0话/);
  assert.match(await evaluate("document.querySelector('#comicReport').textContent"), /图片：210\/210张 · 失败：0张/);
  assert.equal(await evaluate("document.querySelector('#comicReport').textContent.includes('85话已处理')"), false);
  await evaluate("document.querySelector('#comicClearSelectionBtn').click()");
  await evaluate("document.querySelectorAll('#comicChapterList input')[13].click()");
  assert.equal(await evaluate("document.querySelector('#comicSelectedCount').textContent"), "已选 1 章");
  assert.equal(await evaluate("document.querySelector('#comicStartOrder').value === '14' && document.querySelector('#comicEndOrder').value === '14'"), true);
  await evaluate("document.querySelector('#comicChooseBtn').click()");
  await waitUntil("!document.querySelector('#comicStartBtn').disabled");
  await evaluate("window.confirm = () => true; document.querySelector('#comicStartBtn').click()");
  await waitUntil("document.querySelector('#comicProgress').textContent.includes('校验')");
  assert.deepEqual(started.selectedOrders, [13]);
  await evaluate("document.querySelector('#comicClearSelectionBtn').click(); [0, 2, 4].forEach(i => document.querySelectorAll('#comicChapterList input')[i].click())");
  assert.equal(await evaluate("document.querySelector('#comicSelectedCount').textContent"), "已选 3 章");
  await evaluate("document.querySelector('#comicStartBtn').click()");
  await waitUntil("document.querySelector('#comicReport').textContent.includes('本次选择：3话')");
  assert.deepEqual(started.selectedOrders, [0, 2, 4]);
  assert.match(await evaluate("document.querySelector('#comicReport').textContent"), /已处理：3话 · 完成：3话/);
  await evaluate("document.querySelector('#comicSelectAllBtn').click()");
  assert.equal(await evaluate("[...document.querySelectorAll('#comicChapterList input')].every(x => x.checked)"), true);
  assert.equal(await evaluate("document.querySelector('#comicSelectedCount').textContent"), "已选 85 章");
  assert.equal(await evaluate("document.querySelector('#comicStartOrder').value === '1' && document.querySelector('#comicEndOrder').value === '85'"), true);
  await evaluate("document.querySelector('#comicStartOrder').value = 1; document.querySelector('#comicEndOrder').value = 17; document.querySelector('#comicEndOrder').dispatchEvent(new Event('change'))");
  assert.equal(await evaluate("document.querySelector('#comicSelectedCount').textContent"), "已选 17 章");
  assert.equal(await evaluate("[...document.querySelectorAll('#comicChapterList input')].filter(x => x.checked).length"), 17);
  await evaluate("document.querySelector('#comicStartOrder').value = 2; document.querySelector('#comicEndOrder').value = 4; document.querySelector('#comicEndOrder').dispatchEvent(new Event('change')); document.querySelector('#comicChooseBtn').click()");
  await waitUntil("!document.querySelector('#comicStartBtn').disabled");
  await evaluate("window.confirm = () => true; document.querySelector('#comicStartBtn').click()");
  await waitUntil("document.querySelector('#comicProgress').textContent.includes('校验')");
  assert.deepEqual(started.selectedOrders, [1, 2, 3]);
  assert.equal(await evaluate("document.querySelector('#comicReport').textContent.includes('本次选择：3话 · 已处理：3话 · 完成：3话')"), true);
  assert.equal(await evaluate("!document.querySelector('#comicVerifyBtn').classList.contains('hidden')"), true);
  await evaluate("document.querySelector('#comicVerifyBtn').click()");
  await waitUntil("document.querySelector('#comicReport').textContent.includes('缺失页码 017')");
  assert.equal(await evaluate("document.querySelector('#comicReport').textContent.includes('本次选择：3话 · 已处理：3话 · 完成：2话')"), true);
  await evaluate("document.querySelector('#comicResumeBtn').click()");
  await waitUntil("!document.querySelector('#comicPauseBtn').classList.contains('hidden')");
  await evaluate("document.querySelector('#homeBrandBtn').click()");
  assert.equal(await evaluate("!document.querySelector('#comicWorkspace').classList.contains('hidden')"), true);
  window.webContents.send("comics:progress", { phase: "page", completeCount: 2, selectedCount: 3, currentChapter: { name: "第2話-章节2", successCount: 16, expectedPageCount: 20 }, pageProgress: { pageNumber: 17 } });
  await waitUntil("document.querySelector('#comicProgress').textContent.includes('16/20 页')");
  assert.equal(await evaluate("document.querySelector('#comicProgress').textContent.includes('页码 17')"), true);
  window.webContents.send("comics:progress", { phase: "page", completeCount: 2, incompleteCount: 0, selectedCount: 3,
    chapters: [{ order: 1, name: "第2話-章节2", status: "downloading", successCount: 17, expectedPageCount: 20 }],
    currentChapter: { order: 1, name: "第2話-章节2", successCount: 17, expectedPageCount: 20 },
    pageProgress: { pageNumber: 17, state: "success", savedFile: "017.jpg" } });
  await waitUntil("document.querySelector('#comicLiveLatest img')?.naturalWidth > 0");
  assert.match(await evaluate("document.querySelector('#comicLiveLatest').textContent"), /017\.jpg/);
  if (screenshotDirectory) {
    await fs.mkdir(screenshotDirectory, { recursive: true });
    await evaluate("document.querySelector('#comicLive').scrollIntoView({block:'start'})");
    await new Promise((resolve) => setTimeout(resolve, 120));
    await fs.writeFile(path.join(screenshotDirectory, "09-下载进度-Electron.png"), (await window.webContents.capturePage()).toPNG());
  }
  await evaluate("document.querySelector('#comicPauseBtn').click()");
  await waitUntil("document.querySelector('#comicReport').textContent.includes('本次选择：3话 · 已处理：2话 · 完成：2话')");
  assert.equal(await evaluate("document.querySelector('#comicProgress').textContent.includes('暂停')"), true);
  await evaluate("document.querySelector('#homeBrandBtn').click()");
  await waitUntil("!document.querySelector('#hero').classList.contains('hidden')");
  assert.equal(await evaluate("document.querySelector('#comicWorkspace').classList.contains('hidden')"), true);
  window.setSize(1280, 800);
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
  window.maximize();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
  window.restore();
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
  assert.deepEqual(errors, []);
  if (reportPath) await fs.writeFile(reportPath, JSON.stringify({ ok: true, chapters: 85, pause: true, verifyReport: true }), "utf8");
  window.destroy();
  if (path.resolve(fixtureRoot).startsWith(path.resolve(os.tmpdir()) + path.sep)) await fs.rm(fixtureRoot, { recursive: true, force: true });
  console.log("Comic UI smoke passed: selection, chapter progress, pause, page-017 verify report, resize/maximize/restore, no renderer errors");
}

app.whenReady().then(run).then(() => app.quit()).catch(async (error) => { if (reportPath) await fs.writeFile(`${reportPath}.error`, error.stack || String(error), "utf8").catch(() => {}); console.error(error); app.exit(1); });
