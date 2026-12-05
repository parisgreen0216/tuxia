import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

test("preload 只暴露固定业务接口，不暴露任意文件系统能力", () => {
  const source = fs.readFileSync(new URL("../src/main/preload.cjs", import.meta.url), "utf8");
  let exposed = null;
  const ipcRenderer = {
    invoke: () => {}, on: () => {}, removeListener: () => {}
  };
  vm.runInNewContext(source, {
    require: (name) => {
      assert.equal(name, "electron");
      return {
        contextBridge: { exposeInMainWorld: (_name, api) => { exposed = api; } },
        ipcRenderer
      };
    },
    process: { platform: "win32", versions: { electron: "test" } },
    Object
  });

  assert.deepEqual(Object.keys(exposed).sort(), [
    "prepareGalleryCache", "cancelGalleryCache", "discardGalleryCache", "snapshotBrowserPage", "readBrowserPage", "cancelPagination", "recordPaginationDiagnostic", "registerBrowserPreviews", "onBrowserPreviewState",
    "browserBack", "browserForward", "browserReload", "cancelBrowserSelection", "chooseComicDirectory", "chooseDownloadDirectory", "closeBrowserMode",
    "identifyComic", "prepareComic", "startComicBook", "resumeComicBook", "pauseComicDownload", "verifyComicBook",
    "electronVersion", "fetchPageHtml", "fetch8sePageHtml", "getDownloadDirectory", "getScrollSettings", "getThumbnailSize", "getWebpSaveMode", "isDesktop", "navigateBrowser",
    "onBrowserAssistState", "onBrowserFullPageCapture", "onBrowserImageContext", "onBrowserSelectionResult", "onBrowserState", "onComicProgress", "onDownloadProgress", "onImageProbeProgress",
    "openBrowserMode", "openComicOutput", "openComicChapterFolder", "getComicThumbnail", "getComicOutcome", "openDownloadDirectory", "platform", "probeImageCandidates",
    "resolveDownloadFailures", "retryDownloadFailures", "setBrowserBounds", "setScrollSettings", "setThumbnailSize", "setWebpSaveMode",
    "startBrowserAutoScroll", "startBrowserSelection", "startDownload", "startGalleryDownload", "pauseGalleryDownload", "cancelGalleryDownload", "getGalleryDownloadStatus", "listGalleryDownloads", "resumeGalleryDownload", "stopBrowserAutoScroll", "stopBrowserCapture",
    "getAppVersion", "pasteIntoFocusedInput", "chooseReaderDirectory", "getReaderCatalog", "openReaderChapter", "closeReaderChapter", "saveReaderProgress", "getReaderWidth", "setReaderWidth", "setReaderFullscreen", "getReaderFullscreen", "onReaderClosing", "sendReaderClosingPosition",
    "openComicInspector", "openReaderInspector", "refreshInspector", "getInspectorChapter", "getInspectorDetail", "previewInspectorPage", "cancelInspectorPreview", "markInspectorPage", "keepInspectorPage", "unkeepInspectorPage", "saveInspectorPartial", "saveInspectorPartialBatch", "replaceInspectorPartial",
    "getChapterVariants", "chooseLocalChapterVariant", "confirmLocalChapterVariant", "activateChapterVariant", "reassociateChapterVariant", "planApplyChapterVariant", "applyChapterVariantOfficial", "probeChapterVariantUrl",
    "startOnlineChapterVariant", "getOnlineChapterVariant", "getOnlineChapterThumbnail", "pauseOnlineChapterVariant", "resumeOnlineChapterVariant", "cancelOnlineChapterVariant",
    "planInspectorBatch", "startInspectorBatch", "getInspectorBatch", "pauseInspectorBatch", "resumeInspectorBatch", "cancelInspectorBatch", "keepInspectorBatchPage",
    "openInspectorReferences", "exportInspectorReferences", "prepareReaderExport", "startReaderExport", "getReaderExport", "pauseReaderExport", "resumeReaderExport"
  ].sort());
  assert.equal(/require\(["']node:fs/.test(source), false);
  assert.equal("readFile" in exposed, false);
  assert.equal("writeFile" in exposed, false);
  assert.equal("fetch" in exposed, false);
  assert.equal("request" in exposed, false);
  assert.match(source, /getWebpSaveMode:.*preferences:get-webp-save-mode/);
  assert.match(source, /fetch8sePageHtml:\s*\(url\).*pages:fetch-8se-html.*\{ url \}/);
  assert.match(source, /setWebpSaveMode:.*preferences:set-webp-save-mode/);
  assert.match(source, /openReaderChapter:.*reader:open-chapter/);
  assert.match(source, /pasteIntoFocusedInput:.*editing:paste/);
  assert.equal("readArbitraryFile" in exposed, false);
  assert.match(source, /openReaderInspector:.*inspector:open-reader/);
  assert.match(source, /previewInspectorPage:.*inspector:preview/);
  assert.equal(/Inspector.*filePath/.test(source), false);
  assert.equal(/startOnlineChapterVariant:\s*\([^)]*filePath/.test(source), false);
});

test("粘贴IPC只触发主窗口原生粘贴，不读取或返回任意剪贴板内容", () => {
  const main = fs.readFileSync(new URL("../src/main/main.cjs", import.meta.url), "utf8");
  assert.match(main, /ipcMain\.handle\("editing:paste", \(event\) => \{\s*requireReaderSender\(event\);\s*mainWindow\.webContents\.paste\(\);/);
});

test("主页面CSP禁止渲染进程绕过IPC直接发起网络连接", () => {
  const source = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(source, /connect-src 'none'/);
});

test("网页读取IPC只接收URL并校验调用方，不开放请求头控制", () => {
  const preload = fs.readFileSync(new URL("../src/main/preload.cjs", import.meta.url), "utf8");
  const main = fs.readFileSync(new URL("../src/main/main.cjs", import.meta.url), "utf8");
  assert.match(preload, /fetchPageHtml:\s*\(url\).*pages:fetch-html.*\{ url \}/);
  assert.equal(/fetchPageHtml:\s*\([^)]*headers/.test(preload), false);
  assert.match(main, /pages:fetch-html[\s\S]*event\.sender !== mainWindow\.webContents/);
});

test("漫画复核只经受限IPC进入主进程，网页和渲染层没有任意文件接口", () => {
  const preload = fs.readFileSync(new URL("../src/main/preload.cjs", import.meta.url), "utf8");
  const main = fs.readFileSync(new URL("../src/main/main.cjs", import.meta.url), "utf8");
  assert.match(preload, /verifyComicBook:\s*\(\)\s*=>\s*ipcRenderer\.invoke\("comics:verify"\)/);
  assert.match(main, /ipcMain\.handle\("comics:verify",[\s\S]*?event\.sender !== mainWindow\.webContents/);
  assert.equal(/comics:test-close-window/.test(main + preload), false, "临时诊断IPC必须移除");
});

test("漫画实时缩略图和章节文件夹IPC仅接受编号并验证主窗口来源", () => {
  const preload = fs.readFileSync(new URL("../src/main/preload.cjs", import.meta.url), "utf8");
  const main = fs.readFileSync(new URL("../src/main/main.cjs", import.meta.url), "utf8");
  assert.match(preload, /getComicThumbnail:\s*\(order, number, size/);
  assert.match(preload, /openComicChapterFolder:\s*\(order\)/);
  assert.equal(/getComicThumbnail:\s*\([^)]*filePath/.test(preload), false);
  assert.match(main, /ipcMain\.handle\("comics:thumbnail"[\s\S]*?event\.sender !== mainWindow\.webContents/);
  assert.match(main, /ipcMain\.handle\("comics:open-chapter-folder"[\s\S]*?event\.sender !== mainWindow\.webContents/);
  assert.match(main, /comicThumbnailPending >= 4/);
});
