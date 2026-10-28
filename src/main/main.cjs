const path = require("node:path");
const { version: productVersion } = require("../../package.json");
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, session, shell, WebContentsView } = require("electron");
const { BrowserModeController } = require("./browser-mode.cjs");
const { ComicBookService } = require("./comic-book-service.cjs");
const { DownloadManager } = require("./download-manager.cjs");
const { editMenuTemplate } = require("./edit-menu.cjs");
const { ImageProbeService } = require("./image-probe.cjs");
const { inspectDirectory } = require("./numbering.cjs");
const { PageFetcher } = require("./page-fetcher.cjs");
const { ReaderService } = require("./reader-service.cjs");
const { createReaderProgressStore } = require("./reader-progress.cjs");
const { createSettingsStore, normalizeScrollSettings, normalizeThumbnailSize, normalizeWebpSaveMode, normalizeReaderWidth } = require("./settings.cjs");

protocol.registerSchemesAsPrivileged([{ scheme: "tuxia-reader", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

let mainWindow = null;
let currentDirectory = null;
let thumbnailSize = "small";
let scrollSettings = normalizeScrollSettings();
let webpSaveMode = "jpg";
let settingsStore = null;
let readerService = null;
let readerProgressStore = null;
let readerWidth = 900;
let resolveReaderClose = null;
let browserController = null;
let comicRootDirectory = null;
let lastComicOutputDirectory = null;
let comicWorkDirectory = null;
let preparedComicUrl = null;

const pageFetcher = new PageFetcher({
  userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${process.versions.chrome} Safari/537.36`
});

const comicService = new ComicBookService({
  pageFetcher,
  onProgress: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("comics:progress", progress);
    }
  }
});

async function persistSettings() {
  await settingsStore.write({
    lastDownloadDirectory: currentDirectory,
    thumbnailSize,
    scrollSettings,
    webpSaveMode,
    readerWidth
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
  ipcMain.on("reader:closing-position", (event, value) => {
    if (mainWindow && event.sender === mainWindow.webContents && resolveReaderClose) {
      const resolve = resolveReaderClose;
      resolveReaderClose = null;
      resolve(value);
    }
  });
  const requireReaderSender = (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) throw Object.assign(new Error("阅读请求来源无效"), { code: "forbidden" });
  };
  ipcMain.handle("app:version", (event) => { requireReaderSender(event); return productVersion; });
  ipcMain.handle("editing:paste", (event) => {
    requireReaderSender(event);
    mainWindow.webContents.paste();
  });
  ipcMain.handle("reader:choose-directory", async (event) => {
    try {
      requireReaderSender(event);
      const result = await dialog.showOpenDialog(mainWindow, { title: "选择本地漫画文件夹", properties: ["openDirectory"] });
      if (result.canceled || !result.filePaths[0]) return { ok: true, canceled: true };
      return { ok: true, canceled: false, catalog: await readerService.openDirectory(result.filePaths[0]) };
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("reader:get-catalog", async (event) => {
    try { requireReaderSender(event); return { ok: true, catalog: await readerService.catalog() }; }
    catch (error) { return errorResult(error); }
  });
  ipcMain.handle("reader:open-chapter", async (event, order) => {
    try { requireReaderSender(event); return { ok: true, chapter: await readerService.openChapter(order) }; }
    catch (error) { return errorResult(error); }
  });
  ipcMain.handle("reader:close-chapter", (event) => { requireReaderSender(event); readerService.closeChapter(); return { ok: true }; });
  ipcMain.handle("reader:save-progress", async (event, value) => {
    try { requireReaderSender(event); return { ok: true, position: await readerService.saveProgress(value) }; }
    catch (error) { return errorResult(error); }
  });
  ipcMain.handle("reader:get-width", (event) => { requireReaderSender(event); return readerWidth; });
  ipcMain.handle("reader:set-width", async (event, value) => {
    requireReaderSender(event); readerWidth = normalizeReaderWidth(value); await persistSettings(); return readerWidth;
  });
  ipcMain.handle("reader:set-fullscreen", (event, value) => {
    requireReaderSender(event); mainWindow.setFullScreen(Boolean(value)); return mainWindow.isFullScreen();
  });
  ipcMain.handle("reader:get-fullscreen", (event) => { requireReaderSender(event); return mainWindow.isFullScreen(); });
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
  ipcMain.handle("comics:identify", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw Object.assign(new Error("漫画分析请求来源无效"), { code: "forbidden" });
      }
      const url = sanitizeHttpUrl(payload?.url, "漫画目录必须使用 HTTP 或 HTTPS");
      const catalog = await comicService.identify(url);
      return { ok: true, workTitle: catalog.workTitle, catalogUrl: catalog.catalogUrl, chapterCount: catalog.chapterCount, chapters: catalog.chapters.map(({ order, name, url }) => ({ order, name, url })) };
    } catch (error) {
      return errorResult(error);
    }
  });
  ipcMain.handle("comics:choose-directory", async (event) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw Object.assign(new Error("漫画目录选择请求来源无效"), { code: "forbidden" });
      }
      const result = await dialog.showOpenDialog(mainWindow, {
        title: "选择漫画保存位置或已有任务目录",
        defaultPath: comicRootDirectory || currentDirectory || undefined,
        properties: ["openDirectory", "createDirectory"]
      });
      if (result.canceled || !result.filePaths[0]) return { ok: true, canceled: true, directory: comicRootDirectory };
      comicRootDirectory = path.resolve(result.filePaths[0]);
      comicWorkDirectory = null;
      preparedComicUrl = null;
      const existing = await comicService.taskStore.read(comicRootDirectory);
      if (existing) {
        comicWorkDirectory = comicRootDirectory;
        lastComicOutputDirectory = comicRootDirectory;
        return { ok: true, canceled: false, directory: comicRootDirectory, existingTask: await comicService.inspectTask(comicRootDirectory) };
      }
      return { ok: true, canceled: false, directory: comicRootDirectory, existingTask: null };
    } catch (error) {
      return errorResult(error);
    }
  });
  ipcMain.handle("comics:prepare", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw Object.assign(new Error("漫画下载请求来源无效"), { code: "forbidden" });
      }
      const url = sanitizeHttpUrl(payload?.url, "漫画目录必须使用 HTTP 或 HTTPS");
      if (!comicRootDirectory) throw Object.assign(new Error("请先选择漫画保存位置"), { code: "directory-required" });
      const result = await comicService.prepare(url, comicRootDirectory);
      comicWorkDirectory = result.workDirectory;
      preparedComicUrl = result.catalogUrl;
      lastComicOutputDirectory = result.workDirectory;
      return result;
    } catch (error) {
      return errorResult(error);
    }
  });
  ipcMain.handle("comics:start", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) throw Object.assign(new Error("漫画下载请求来源无效"), { code: "forbidden" });
      if (!comicRootDirectory || !comicWorkDirectory) throw Object.assign(new Error("请先识别章节并选择保存位置"), { code: "directory-required" });
      const url = sanitizeHttpUrl(payload?.url, "漫画目录必须使用 HTTP 或 HTTPS");
      if (url !== preparedComicUrl) throw Object.assign(new Error("漫画目录已变化，请重新识别并确认保存位置"), { code: "comic-catalog-changed" });
      const result = await comicService.startBook({ catalogUrl: url, rootDirectory: comicRootDirectory, selectedOrders: payload?.selectedOrders });
      lastComicOutputDirectory = result.workDirectory;
      return result;
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("comics:resume", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) throw Object.assign(new Error("漫画恢复请求来源无效"), { code: "forbidden" });
      if (!comicWorkDirectory) throw Object.assign(new Error("请先选择已有漫画任务目录"), { code: "directory-required" });
      return await comicService.resumeBook(comicWorkDirectory, Boolean(payload?.retryIncomplete));
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("comics:verify", async (event) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) throw Object.assign(new Error("漫画复核请求来源无效"), { code: "forbidden" });
      if (!comicWorkDirectory) throw Object.assign(new Error("请先选择已有漫画任务目录"), { code: "directory-required" });
      return await comicService.verifyBook(comicWorkDirectory);
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("comics:stop", async (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return errorResult(Object.assign(new Error("漫画任务停止请求来源无效"), { code: "forbidden" }));
    try { return { ok: true, stopped: await comicService.pauseAndPersist() }; }
    catch (error) { return errorResult(error); }
  });
  ipcMain.handle("comics:open-output", async (event) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw Object.assign(new Error("打开漫画目录请求来源无效"), { code: "forbidden" });
      }
      if (!lastComicOutputDirectory) throw new Error("尚无漫画下载结果");
      const message = await shell.openPath(lastComicOutputDirectory);
      return message ? errorResult(new Error(message)) : { ok: true };
    } catch (error) {
      return errorResult(error);
    }
  });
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
  mainWindow.webContents.on("context-menu", async (_event, params) => {
    if (!params.isEditable) return;
    const hasText = Boolean(await clipboard.readText().catch(() => ""));
    if (mainWindow.isDestroyed()) return;
    const template = editMenuTemplate(params, hasText);
    if (template) Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  let closingForPersistence = false;
  mainWindow.on("close", (event) => {
    if (closingForPersistence) return;
    event.preventDefault();
    closingForPersistence = true;
    (async () => {
      const position = await new Promise((resolve) => {
        resolveReaderClose = resolve;
        mainWindow.webContents.send("reader:request-close-position");
        setTimeout(() => { if (resolveReaderClose === resolve) { resolveReaderClose = null; resolve(null); } }, 600);
      });
      if (position) await readerService.saveProgress(position);
      await readerProgressStore.flush();
      if (comicService.activeBook) {
        await comicService.pauseAndPersist();
        const deadline = Date.now() + 5000;
        while (comicService.activeBook && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    })().catch((error) => console.error("[app-close]", error))
      .finally(() => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.close(); });
  });
  mainWindow.on("closed", () => {
    comicService.stop();
    browserController?.close();
    browserController = null;
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  settingsStore = createSettingsStore(app.getPath("userData"));
  readerProgressStore = createReaderProgressStore(app.getPath("userData"));
  readerService = new ReaderService(readerProgressStore);
  session.defaultSession.protocol.handle("tuxia-reader", (request) => readerService.imageResponse(request.url));
  const settings = await settingsStore.read();
  currentDirectory = settings.lastDownloadDirectory;
  thumbnailSize = settings.thumbnailSize;
  scrollSettings = settings.scrollSettings;
  webpSaveMode = settings.webpSaveMode;
  readerWidth = settings.readerWidth;
  registerIpcHandlers();
  createMainWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
