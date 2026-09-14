const path = require("node:path");
const { app, BrowserWindow, dialog, ipcMain, session, shell, WebContentsView } = require("electron");
const { BrowserModeController } = require("./browser-mode.cjs");
const { DownloadManager } = require("./download-manager.cjs");
const { ImageProbeService } = require("./image-probe.cjs");
const { inspectDirectory } = require("./numbering.cjs");
const { PageFetcher } = require("./page-fetcher.cjs");
const { createSettingsStore, normalizeScrollSettings, normalizeThumbnailSize, normalizeWebpSaveMode } = require("./settings.cjs");

let mainWindow = null;
let currentDirectory = null;
let thumbnailSize = "small";
let scrollSettings = normalizeScrollSettings();
let webpSaveMode = "jpg";
let settingsStore = null;
let browserController = null;

const pageFetcher = new PageFetcher({
  userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`
});

async function persistSettings() {
  await settingsStore.write({
    lastDownloadDirectory: currentDirectory,
    thumbnailSize,
    scrollSettings,
    webpSaveMode
  });
}

const downloadManager = new DownloadManager({
  concurrency: 4,
  maxAttempts: 3,
  onProgress: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("downloads:progress", progress);
    }
  }
});

const imageProbeService = new ImageProbeService({
  concurrency: 6,
  onProgress: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("images:probe-progress", progress);
    }
  }
});

function errorResult(error) {
  return {
    ok: false,
    error: {
      code: error?.code || "unexpected-error",
      message: error?.message || "操作失败",
      status: error?.status ?? null,
      conflicts: error?.conflicts || []
    }
  };
}

async function describeDirectory(directory) {
  if (!directory) return { ok: true, directory: null, available: false, nextNumber: 1 };
  try {
    const inspection = await inspectDirectory(directory);
    return {
      ok: true,
      directory,
      available: true,
      maximumNumber: inspection.maximumNumber,
      nextNumber: inspection.nextNumber,
      hasNonstandardFiles: inspection.hasNonstandardFiles,
      nonstandardFileCount: inspection.nonstandardFiles.length
    };
  } catch (error) {
    return {
      ok: true,
      directory,
      available: false,
      nextNumber: 1,
      error: error?.message || "保存目录当前不可用"
    };
  }
}

function sanitizeHttpUrl(value, message) {
  if (value === null || value === undefined || value === "") return null;
  const url = new URL(value);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw Object.assign(new Error(message), { code: "invalid-url" });
  }
  return url.href;
}

function sanitizeSourcePage(value) {
  const href = sanitizeHttpUrl(value, "来源页面必须使用 HTTP 或 HTTPS");
  if (!href) return null;
  const url = new URL(href);
  url.username = "";
  url.password = "";
  url.hash = "";
  return url.href;
}

function sanitizeItems(items) {
  if (!Array.isArray(items) || items.length === 0 || items.length > 10_000) {
    throw Object.assign(new Error("待下载图片数量无效"), { code: "invalid-request" });
  }
  return items.map((item, index) => {
    const url = new URL(item.url);
    if (!["http:", "https:"].includes(url.protocol)) {
      throw Object.assign(new Error("图片地址必须使用 HTTP 或 HTTPS"), { code: "invalid-url" });
    }
    return {
      id: String(item.id),
      url: url.href,
      sourcePage: sanitizeSourcePage(item.sourcePage),
      format: typeof item.format === "string" ? item.format : null,
      order: Number.isFinite(item.order) ? item.order : index
    };
  });
}

function sanitizeImageRequests(requests) {
  if (!Array.isArray(requests) || requests.length > 5_000) {
    throw Object.assign(new Error("图片候选数量无效"), { code: "invalid-request" });
  }
  return requests.map((value) => {
    const request = typeof value === "string" ? { url: value, sourcePage: null } : value;
    if (!request?.url) throw Object.assign(new Error("图片地址无效"), { code: "invalid-url" });
    return {
      url: sanitizeHttpUrl(request?.url, "图片地址必须使用 HTTP 或 HTTPS"),
      sourcePage: sanitizeSourcePage(request?.sourcePage)
    };
  });
}

function registerIpcHandlers() {
  ipcMain.handle("pages:fetch-html", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw Object.assign(new Error("网页读取请求来源无效"), { code: "forbidden" });
      }
      return await pageFetcher.fetchHtml(payload?.url);
    } catch (error) {
      console.error("[page-fetch]", error?.cause || error);
      return errorResult(error);
    }
  });
  ipcMain.handle("folders:get-current", () => describeDirectory(currentDirectory));
  ipcMain.handle("preferences:get-thumbnail-size", () => thumbnailSize);
  ipcMain.handle("preferences:set-thumbnail-size", async (_event, value) => {
    thumbnailSize = normalizeThumbnailSize(value);
    await persistSettings();
    return thumbnailSize;
  });
  ipcMain.handle("preferences:get-scroll-settings", () => scrollSettings);
  ipcMain.handle("preferences:set-scroll-settings", async (_event, value) => {
    scrollSettings = normalizeScrollSettings(value);
    await persistSettings();
    return scrollSettings;
  });
  ipcMain.handle("preferences:get-webp-save-mode", () => webpSaveMode);
  ipcMain.handle("preferences:set-webp-save-mode", async (_event, value) => {
    webpSaveMode = normalizeWebpSaveMode(value);
    await persistSettings();
    return webpSaveMode;
  });

  const browserAction = (action) => async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents || !browserController) {
        throw Object.assign(new Error("浏览器请求来源无效"), { code: "forbidden" });
      }
      return { ok: true, ...(await action(payload)) };
    } catch (error) {
      return errorResult(error);
    }
  };
  ipcMain.handle("browser:open", browserAction((payload) => browserController.open(payload?.url)));
  ipcMain.handle("browser:navigate", browserAction((payload) => browserController.navigate(payload?.url)));
  ipcMain.handle("browser:back", browserAction(() => browserController.back()));
  ipcMain.handle("browser:forward", browserAction(() => browserController.forward()));
  ipcMain.handle("browser:reload", browserAction(() => browserController.reload()));
  ipcMain.handle("browser:set-bounds", browserAction((payload) => browserController.setBounds(payload)));
  ipcMain.handle("browser:stop-capture", browserAction(() => browserController.stopCapturing()));
  ipcMain.handle("browser:start-selection", browserAction(() => browserController.startSelection()));
  ipcMain.handle("browser:cancel-selection", browserAction(() => browserController.cancelSelection()));
  ipcMain.handle("browser:start-auto-scroll", browserAction(() => browserController.startAutoScroll(scrollSettings)));
  ipcMain.handle("browser:stop-auto-scroll", browserAction(() => browserController.stopAutoScroll()));
  ipcMain.handle("browser:close", browserAction(() => browserController.close()));

  ipcMain.handle("images:probe", async (_event, payload) => {
    try {
      return await imageProbeService.probeBatch(
        sanitizeImageRequests(payload?.requests ?? payload?.urls),
        String(payload?.requestId ?? "")
      );
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("folders:choose", async () => {
    const result = await dialog.showOpenDialog(mainWindow, {
      title: "选择图匣保存目录",
      defaultPath: currentDirectory || undefined,
      properties: ["openDirectory", "createDirectory"]
    });
    if (result.canceled || !result.filePaths[0]) {
      return { ...(await describeDirectory(currentDirectory)), canceled: true };
    }
    currentDirectory = path.resolve(result.filePaths[0]);
    await persistSettings();
    return { ...(await describeDirectory(currentDirectory)), canceled: false };
  });

  ipcMain.handle("downloads:start", async (_event, payload) => {
    try {
      if (!currentDirectory) throw Object.assign(new Error("请先选择保存目录"), { code: "directory-required" });
      const inspection = await describeDirectory(currentDirectory);
      if (!inspection.available) {
        throw Object.assign(new Error("保存目录当前不可用，请重新选择"), { code: "directory-unavailable" });
      }
      return await downloadManager.start({
        directory: currentDirectory,
        startNumber: Number(payload?.startNumber),
        items: sanitizeItems(payload?.items),
        webpSaveMode
      });
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("downloads:resolve-failures", async (_event, payload) => {
    try {
      return await downloadManager.resolveFailures(String(payload?.jobId), Boolean(payload?.preserveGaps));
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("downloads:retry-failures", async (_event, payload) => {
    try {
      return await downloadManager.retryFailures(String(payload?.jobId));
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("folders:open-current", async () => {
    if (!currentDirectory) return errorResult(new Error("尚未选择保存目录"));
    const message = await shell.openPath(currentDirectory);
    return message ? errorResult(new Error(message)) : { ok: true };
  });
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 860,
    minHeight: 600,
    backgroundColor: "#09090b",
    autoHideMenuBar: true,
    title: "图匣",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webviewTag: false
    }
  });
  browserController = new BrowserModeController({
    WebContentsView,
    session,
    hostWindow: mainWindow,
    send: (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
    }
  });
  mainWindow.loadFile(path.join(__dirname, "..", "..", "index.html"));
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.on("closed", () => {
    browserController?.close();
    browserController = null;
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  settingsStore = createSettingsStore(app.getPath("userData"));
  const settings = await settingsStore.read();
  currentDirectory = settings.lastDownloadDirectory;
  thumbnailSize = settings.thumbnailSize;
  scrollSettings = settings.scrollSettings;
  webpSaveMode = settings.webpSaveMode;
  registerIpcHandlers();
  createMainWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
