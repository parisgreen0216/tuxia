const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs/promises");
const reportPath = process.argv.find((value) => value.startsWith("--report-path="))?.slice("--report-path=".length);
const { app, BrowserWindow, ipcMain } = require("electron");

const catalogUrl = "https://example.test/comic/123";
const chapters = Array.from({ length: 10 }, (_, order) => ({ order, name: `第${order + 1}話-章节${order + 1}`, url: `${catalogUrl}/${order + 1}` }));
let started = null;
let finishResume = null;
const handlers = {
  "app:version": () => require("../package.json").version,
  "folders:get-current": () => ({ directory: null, available: false, nextNumber: 1 }),
  "preferences:get-thumbnail-size": () => "small",
  "preferences:get-webp-save-mode": () => "jpg",
  "preferences:get-scroll-settings": () => ({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 }),
  "comics:identify": () => ({ ok: true, workTitle: "模拟漫画", catalogUrl, chapterCount: 10, chapters }),
  "comics:choose-directory": () => ({ ok: true, canceled: false, directory: "C:\\ComicTest", existingTask: null }),
  "comics:prepare": () => ({ ok: true, workTitle: "模拟漫画", catalogUrl, chapterCount: 10, chapters, workDirectory: "C:\\ComicTest\\模拟漫画", existingTask: false, existingSummary: null }),
  "comics:start": (_event, payload) => {
    started = payload;
    return { ok: true, workTitle: "模拟漫画", catalogUrl, workDirectory: "C:\\ComicTest\\模拟漫画", taskPath: "C:\\ComicTest\\模拟漫画\\.tuxia-comic-task.json", selectedCount: payload.selectedOrders.length, completeCount: payload.selectedOrders.length, incompleteCount: 0, pendingCount: 0, status: "complete", chapters: payload.selectedOrders.map((order) => ({ order, name: chapters[order].name, status: "complete", failedPages: [] })) };
  },
  "comics:verify": () => ({ ok: true, workTitle: "模拟漫画", catalogUrl, workDirectory: "C:\\ComicTest\\模拟漫画", taskPath: "C:\\ComicTest\\模拟漫画\\.tuxia-comic-task.json", selectedCount: 3, completeCount: 2, incompleteCount: 1, pendingCount: 0, status: "partial", chapters: [{ order: 1, name: "第2話-章节2", status: "incomplete", failedPages: [17], error: "图片文件缺失" }] }),
  "comics:resume": () => new Promise((resolve) => { finishResume = resolve; }),
  "comics:stop": () => {
    finishResume?.({ ok: true, workTitle: "模拟漫画", catalogUrl, workDirectory: "C:\\ComicTest\\模拟漫画", taskPath: "C:\\ComicTest\\模拟漫画\\.tuxia-comic-task.json", selectedCount: 3, completeCount: 2, incompleteCount: 0, pendingCount: 1, status: "paused", chapters: [{ order: 1, name: "第2話-章节2", status: "paused", failedPages: [17] }] });
    return { ok: true, stopped: true };
  }
};

async function run() {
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
  await waitUntil("document.querySelectorAll('#comicChapterList input').length === 10");
  assert.equal(await evaluate("[...document.querySelectorAll('#comicChapterList input')].every(x => x.checked)"), true);
  await evaluate("document.querySelector('#comicStartOrder').value = 2; document.querySelector('#comicEndOrder').value = 4; document.querySelector('#comicEndOrder').dispatchEvent(new Event('change')); document.querySelector('#comicChooseBtn').click()");
  await waitUntil("!document.querySelector('#comicStartBtn').disabled");
  await evaluate("window.confirm = () => true; document.querySelector('#comicStartBtn').click()");
  await waitUntil("document.querySelector('#comicProgress').textContent.includes('校验')");
  assert.deepEqual(started.selectedOrders, [1, 2, 3]);
  assert.equal(await evaluate("document.querySelector('#comicReport').textContent.includes('章节完成 3/3')"), true);
  assert.equal(await evaluate("!document.querySelector('#comicVerifyBtn').classList.contains('hidden')"), true);
  await evaluate("document.querySelector('#comicVerifyBtn').click()");
  await waitUntil("document.querySelector('#comicReport').textContent.includes('缺失页码 017')");
  assert.equal(await evaluate("document.querySelector('#comicReport').textContent.includes('章节完成 2/3')"), true);
  await evaluate("document.querySelector('#comicResumeBtn').click()");
  await waitUntil("!document.querySelector('#comicPauseBtn').classList.contains('hidden')");
  await evaluate("document.querySelector('#homeBrandBtn').click()");
  assert.equal(await evaluate("!document.querySelector('#comicWorkspace').classList.contains('hidden')"), true);
  window.webContents.send("comics:progress", { phase: "page", completeCount: 2, selectedCount: 3, currentChapter: { name: "第2話-章节2", successCount: 16, expectedPageCount: 20 }, pageProgress: { pageNumber: 17 } });
  await waitUntil("document.querySelector('#comicProgress').textContent.includes('16/20 页')");
  assert.equal(await evaluate("document.querySelector('#comicProgress').textContent.includes('页码 17')"), true);
  await evaluate("document.querySelector('#comicPauseBtn').click()");
  await waitUntil("document.querySelector('#comicReport').textContent.includes('章节完成 2/3')");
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
  if (reportPath) await fs.writeFile(reportPath, JSON.stringify({ ok: true, chapters: 10, pause: true, verifyReport: true }), "utf8");
  window.destroy();
  console.log("Comic UI smoke passed: selection, chapter progress, pause, page-017 verify report, resize/maximize/restore, no renderer errors");
}

app.whenReady().then(run).then(() => app.quit()).catch(async (error) => { if (reportPath) await fs.writeFile(`${reportPath}.error`, error.stack || String(error), "utf8").catch(() => {}); console.error(error); app.exit(1); });
