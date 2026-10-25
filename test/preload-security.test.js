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
    "browserBack", "browserForward", "browserReload", "cancelBrowserSelection", "chooseComicDirectory", "chooseDownloadDirectory", "closeBrowserMode",
    "identifyComic", "prepareComic", "startComicBook", "resumeComicBook", "pauseComicDownload", "verifyComicBook",
    "electronVersion", "fetchPageHtml", "getDownloadDirectory", "getScrollSettings", "getThumbnailSize", "getWebpSaveMode", "isDesktop", "navigateBrowser",
    "onBrowserAssistState", "onBrowserFullPageCapture", "onBrowserImageContext", "onBrowserSelectionResult", "onBrowserState", "onComicProgress", "onDownloadProgress", "onImageProbeProgress",
    "openBrowserMode", "openComicOutput", "openDownloadDirectory", "platform", "probeImageCandidates",
    "resolveDownloadFailures", "retryDownloadFailures", "setBrowserBounds", "setScrollSettings", "setThumbnailSize", "setWebpSaveMode",
    "startBrowserAutoScroll", "startBrowserSelection", "startDownload", "stopBrowserAutoScroll", "stopBrowserCapture",
    "getAppVersion", "chooseReaderDirectory", "getReaderCatalog", "openReaderChapter", "closeReaderChapter", "saveReaderProgress", "getReaderWidth", "setReaderWidth", "setReaderFullscreen", "getReaderFullscreen", "onReaderClosing", "sendReaderClosingPosition"
  ].sort());
  assert.equal(/require\(["']node:fs/.test(source), false);
  assert.equal("readFile" in exposed, false);
  assert.equal("writeFile" in exposed, false);
  assert.equal("fetch" in exposed, false);
  assert.equal("request" in exposed, false);
  assert.match(source, /getWebpSaveMode:.*preferences:get-webp-save-mode/);
  assert.match(source, /setWebpSaveMode:.*preferences:set-webp-save-mode/);
  assert.match(source, /openReaderChapter:.*reader:open-chapter/);
  assert.equal("readArbitraryFile" in exposed, false);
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
