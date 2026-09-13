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
    "browserBack", "browserForward", "browserReload", "chooseDownloadDirectory", "closeBrowserMode",
    "electronVersion", "getDownloadDirectory", "getThumbnailSize", "isDesktop", "navigateBrowser",
    "onBrowserImageContext", "onBrowserState", "onDownloadProgress", "onImageProbeProgress",
    "openBrowserMode", "openDownloadDirectory", "platform", "probeImageCandidates",
    "resolveDownloadFailures", "retryDownloadFailures", "setBrowserBounds", "setThumbnailSize",
    "startDownload", "stopBrowserCapture"
  ]);
  assert.equal(/require\(["']node:fs/.test(source), false);
  assert.equal("readFile" in exposed, false);
  assert.equal("writeFile" in exposed, false);
});
