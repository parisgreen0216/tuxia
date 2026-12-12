const path = require("node:path");
const crypto = require('node:crypto');
const {setWindowFullscreen,fullscreenState}=require('./window-fullscreen.cjs');
const {sessionCacheContext}=require('./cache-context.cjs');
const { version: productVersion } = require("../../package.json");
const { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, protocol, session, shell, WebContentsView } = require("electron");
// Keep the packaged app's userData directory identical to the existing development app.
app.setName("tuxia");
const { BrowserModeController } = require("./browser-mode.cjs");
const { BrowserSessionNetwork,sessionError,retryDelay } = require('./browser-session-network.cjs');
const { BrowserPreview } = require('./browser-preview.cjs');
const { ImageRequestDiagnostics } = require('./image-request-diagnostics.cjs');
const { ComicBookService } = require("./comic-book-service.cjs");
const { ComicInspector } = require("./comic-inspector.cjs");
const { ChapterVariants } = require("./chapter-variants.cjs");
const { ChapterVariantDownload } = require("./chapter-variant-download.cjs");
const { OfficialChapters } = require("./official-chapters.cjs");
const { DownloadManager } = require("./download-manager.cjs");
const { GalleryTaskService, galleryActualExtension } = require("./gallery-task-service.cjs");
const { gallery8sePageUrl, create8seFetch, create8seRenderedDetails } = require("./gallery-8se-network.cjs");
const { editMenuTemplate } = require("./edit-menu.cjs");
const { ImageProbeService } = require("./image-probe.cjs");
const { inspectDirectory } = require("./numbering.cjs");
const { PageFetcher } = require("./page-fetcher.cjs");
const { ReaderService } = require("./reader-service.cjs");
const { ReaderExport } = require("./reader-export.cjs");
const { createReaderProgressStore } = require("./reader-progress.cjs");
const { createSettingsStore, normalizeScrollSettings, normalizeThumbnailSize, normalizeWebpSaveMode, normalizeReaderWidth } = require("./settings.cjs");

protocol.registerSchemesAsPrivileged([
  { scheme: "tuxia-reader", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: "tuxia-inspector", privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: "tuxia-preview", privileges: { standard: true, secure: true, supportFetchAPI: true } }
]);

let mainWindow = null;
let currentDirectory = null;
let hasChosenDownloadDirectory = false;
let thumbnailSize = "small";
let scrollSettings = normalizeScrollSettings();
let webpSaveMode = "jpg";
let settingsStore = null;
let readerService = null;
let inspectorService = null;
let chapterVariants = null;
let chapterVariantDownload = null;
let pendingOnlinePreview = null;
let pendingVariantPreview = null;
let pendingOfficialPlan = null;
let readerExport = null;
let pendingExportPlan = null;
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
let fetch8seRenderedDetail = null;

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
    hasChosenDownloadDirectory,
    thumbnailSize,
    scrollSettings,
    webpSaveMode,
    readerWidth
  });
}

const downloadManager = new DownloadManager({
  concurrency: 4,
  maxAttempts: 3,
  fetchImpl:(...args)=>galleryImageFetch(null,null,'download')(...args),
  onProgress: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("downloads:progress", progress);
    }
  }
});

const imageDiagnostics=new ImageRequestDiagnostics();
const blockedImageHosts=new Set();
// One guard around the existing transports, using the existing persistent waits.
function galleryImageFetch(galleryUrl,network,stage='download') {
  const browser=network?.type==='browser-session',special=gallery8sePageUrl(galleryUrl);
  const fetchImpl=browser?async(value,options)=>browserSessionNetwork.fetchFor(network,galleryUrl,{stage,diagnosticContext:await galleryTaskService.cacheContext(galleryUrl,network)})(value,options):special?create8seFetch(session.fromPartition('persist:tuxia-browser')):browserSessionNetwork.fetchPublic({stage});
  return async(value,options={})=>{
    let current=new URL(value).href;
    for(let hop=0;hop<=5;hop++){
      try{await browserSessionNetwork.waitAllowed(current);}catch(error){blockedImageHosts.add(new URL(current).host);imageDiagnostics.record({event:'rate-block',stage,url:current,retryAt:error.retryAt,reason:'waiting'});throw error;}
      if(blockedImageHosts.delete(new URL(current).host))imageDiagnostics.record({event:'resume',stage,url:current,reason:'wait-ended'});
      const sourcePage=options.headers?.Referer||galleryUrl;
      if(special)imageDiagnostics.record({event:'request',stage,url:current,sourcePage});
      const response=await fetchImpl(current,{...options,redirect:browser||special?options.redirect:'manual'});
      if(special)imageDiagnostics.record({event:'response',stage,url:current,sourcePage,status:response.status,retryAfter:response.headers.get('retry-after')});
      if(response.status===429){const raw=response.headers.get('retry-after'),retryAt=Date.now()+retryDelay(raw),host=new URL(response.finalUrl||current).host;await galleryTaskService.setRateLimit(host,retryAt);imageDiagnostics.record({event:'rate-limit',stage,url:response.finalUrl||current,status:429,retryAfter:raw,retryAt,reason:raw?'retry-after':'default-wait'});await response.body?.cancel();}
      return response;
    }
  };
}
const galleryTaskService = new GalleryTaskService({
  observe:event=>imageDiagnostics.record(event),
  networkFor: source=>browserSessionNetwork.forSource(source),
  managerFactory: (onProgress, galleryUrl, resolveCached, network, stage='download') => new DownloadManager({
    concurrency: 1, maxAttempts: 3, stopOnRateLimit: true, onProgress, detectActualExtension: galleryActualExtension,
    resolveCached,
    fetchImpl: galleryImageFetch(galleryUrl,network,stage)
  }),
  cacheContext: async (galleryUrl,network) => {
    if (network?.type!=='browser-session'&&!gallery8sePageUrl(galleryUrl)) return 'public-session-fetch-v1:'+crypto.createHash('sha256').update(session.fromPartition('persist:tuxia-browser').getUserAgent()).digest('hex');
    const browserSession = session.fromPartition('persist:tuxia-browser');
    return sessionCacheContext(browserSession,galleryUrl);
  },
  onProgress: (progress) => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("downloads:progress", progress);
} });

const browserSessionNetwork=new BrowserSessionNetwork({
  observe:event=>imageDiagnostics.record(event),
  getSession:()=>session.fromPartition('persist:tuxia-browser'),
  rateLimits:()=>galleryTaskService.rateLimits(),setRateLimit:(host,until)=>galleryTaskService.setRateLimit(host,until)
});
// Ordinary galleries use the same Chromium proxy route, without borrowing a
// verified site's Cookie until that site has been explicitly authorized.
const galleryPageFetcher=new PageFetcher({
  userAgent:pageFetcher.userAgent,
  onDiagnostic:event=>imageDiagnostics.record(event),
  fetchImpl:(url,options)=>{const context=browserSessionNetwork.forSource(url);return context?browserSessionNetwork.fetchFor(context,url,{stage:'page'})(url,options):browserSessionNetwork.fetchPublic({stage:'page'})(url,options);}
});
const browserPreview=new BrowserPreview({network:browserSessionNetwork,gallery:galleryTaskService,
  notify:state=>{if(mainWindow&&!mainWindow.isDestroyed())mainWindow.webContents.send('browser:preview-state',state);}});
let browserReadChain=Promise.resolve();
let paginationDiagnosticWrites=Promise.resolve();
const cancelledPaginationCollections=new Set();
function recordPaginationDiagnostic(input={}) {
  const enums={event:['start','page','end','navigation','cancel-request'],mode:['automatic','ignore','retry-and-continue','single-page'],outcome:['success','failed','attempt','cancelled'],reason:['complete','user-cancelled','browser-verification','rate-limited','safety-blocked','single-page-complete','undiscovered-links','failed-pages','incomplete-content','unexpected-error'],resumeEntry:['none','continue','verify-and-resume','retry-or-continue'],code:['browser-verification','rate-limited','safety-blocked','page-navigation-failed','pagination-cancelled','page-error','http-error','unexpected-error','proxy-route-unverified']};
  const record={time:new Date().toISOString()};
  for(const [key,allowed]of Object.entries(enums))if(allowed.includes(input[key]))record[key]=input[key];
  if(!record.event)return Promise.resolve();
  if(/^[0-9a-f-]{36}$/i.test(input.collectionId||''))record.collectionId=input.collectionId;
  if(record.event==='start'&&record.collectionId)cancelledPaginationCollections.delete(record.collectionId);
  for(const key of ['current','total','successful','failed','pending','undiscovered','newLinks','durationMs'])if(Number.isSafeInteger(input[key])&&input[key]>=0&&input[key]<=1000000)record[key]=input[key];
  if(typeof input.fallback==='boolean')record.fallback=input.fallback;
  const operation=paginationDiagnosticWrites.catch(()=>{}).then(()=>require('node:fs/promises').appendFile(path.join(app.getPath('userData'),'pagination-diagnostics.jsonl'),JSON.stringify(record)+'\n'));
  paginationDiagnosticWrites=operation;return operation;
}
async function waitForBrowserPage(contents) {
  if(!contents||contents.isDestroyed())throw new Error('浏览器已经关闭，请重新打开后继续分页采集');
  if(!contents.isLoadingMainFrame())return;
  await new Promise((resolve,reject)=>{
    const cleanup=()=>{clearTimeout(timer);contents.removeListener('did-stop-loading',done);contents.removeListener('destroyed',gone);};
    const done=()=>{cleanup();resolve();},gone=()=>{cleanup();reject(new Error('浏览器已关闭'));};
    const timer=setTimeout(()=>{cleanup();reject(new Error('分页加载超时，请在浏览器检查'));},25000);
    contents.once('did-stop-loading',done);contents.once('destroyed',gone);
  });
}
async function browserSnapshot(expectedOrigin=null) {
  await waitForBrowserPage(browserController.view?.webContents);
  const page=await browserController.snapshot();
  if(expectedOrigin&&new URL(page.finalUrl).origin!==expectedOrigin)throw sessionError('网页跳转到验证或其他站点，请在浏览器核对后重试');
  if(/<title>\s*(?:Just a moment|Attention Required|Age Verification|年龄验证)/i.test(page.html)||/id=["']challenge-form["']/i.test(page.html))throw sessionError('网站仍在显示验证页面，请手动完成验证后再识别');
  await browserSessionNetwork.authorize(page.finalUrl);
  return page;
}
async function readBrowserPage(value,trace={}) {
  const isCancelled=()=>cancelledPaginationCollections.has(trace.collectionId);
  const checkCancelled=()=>{if(isCancelled())throw Object.assign(new Error('分页采集已取消'),{code:'pagination-cancelled'});};
  checkCancelled();
  const url=await browserSessionNetwork.validateUrl(value,{resourceKind:'page'}),context=browserSessionNetwork.forSource(url.href);
  if(!context)throw new Error('请先在内置浏览器打开并确认同一网站');
  await browserSessionNetwork.waitAllowed(url.href);
  const contents=browserController.view?.webContents;
  if(!contents||contents.isDestroyed())throw new Error('浏览器已经关闭，请重新打开后识别分页');
  browserSessionNetwork.strictContents.add(contents.id);
  let navigationFallback=false;const started=Date.now();
  try {
    const settle=()=>waitForBrowserPage(contents);
    const checkCurrent=async()=>{
      try { await browserSnapshot(context.sourceOrigin); }
      catch(error) {
        // A failed page must not prevent moving to other already-known pages.
        // Verification/permission/limit/security errors are never swallowed.
        if(error.code!=='http-error'||new URL(contents.getURL()).origin!==context.sourceOrigin)throw error;
      }
    };
    await checkCurrent();
    let direct=false;
    if(contents.getURL()!==url.href){
      try { direct=!await browserController.followLink(url.href,{isCancelled}); }
      catch(error) {
        if(error.code!=='page-navigation-failed')throw error;
        if(contents.isLoadingMainFrame()){contents.stop();await settle();}
        await checkCurrent();
        direct=true;navigationFallback=true;
        await recordPaginationDiagnostic({event:'navigation',collectionId:trace.collectionId,current:trace.pageNumber,fallback:true,outcome:'attempt'}).catch(()=>{});
      }
      if(direct){
        checkCancelled();
        // One fallback only, using the existing Session navigation path. The
        // caller still checks album/page/body before recording success.
        await browserSessionNetwork.validateUrl(url.href,{resourceKind:'page'});
        await browserSessionNetwork.waitAllowed(url.href);
        checkCancelled();
        await browserController.navigate(url.href);
      }
    }
    await settle();
    await browserSessionNetwork.waitAllowed(url.href);
    const page=await browserSnapshot(context.sourceOrigin);
    page.navigationFallback=navigationFallback;
    if(navigationFallback)await recordPaginationDiagnostic({event:'navigation',collectionId:trace.collectionId,current:trace.pageNumber,fallback:true,outcome:'success',durationMs:Date.now()-started}).catch(()=>{});
    return page;
  } catch(error) {
    if(navigationFallback)await recordPaginationDiagnostic({event:'navigation',collectionId:trace.collectionId,current:trace.pageNumber,fallback:true,outcome:'failed',code:error.code,durationMs:Date.now()-started}).catch(()=>{});
    throw error;
  } finally {browserSessionNetwork.strictContents.delete(contents.id);}
}

const imageProbeService = new ImageProbeService({
  concurrency: 6,
  probeImpl:async(url,options)=>{
    const source=options.headers?.Referer,context=browserSessionNetwork.forSource(source);
    const cached=await browserPreview.cachedOriginal(url,source);
    if(cached)return {width:cached.width,height:cached.height,type:cached.format==='jpeg'?'jpg':cached.format,length:cached.bytes};
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),options.timeout);
    let stream;
    try {
      const response=await galleryImageFetch(source,context,'probe')(url,{headers:options.headers,signal:controller.signal});
      if(!response.ok){await response.body?.cancel();throw Object.assign(new Error(`图片尺寸请求返回HTTP ${response.status}`),{code:response.status===429?'rate-limited':'http-error',status:response.status,retryAt:Number((await galleryTaskService.rateLimits())[new URL(url).host])||null});}
      stream=require('node:stream').Readable.fromWeb(response.body);
      return await require('probe-image-size')(stream);
    } finally {clearTimeout(timer);stream?.destroy();controller.abort();}
  },
  onProgress: (progress) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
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
      retryAt: error?.retryAt ?? null,
      phase: ['request','headers','body'].includes(error?.phase)?error.phase:null,
      durationMs: Number.isSafeInteger(error?.durationMs)?error.durationMs:null,
      conflicts: error?.conflicts || []
    }
  };
}

async function describeDirectory(directory) {
  if (!directory) return { ok: true, directory: null, available: false, nextNumber: 1 };
  try {
    const inspection = await inspectDirectory(directory);
    const reservedMaximum = await galleryTaskService.reservedMaximum(directory);
    const maximumNumber = Math.max(inspection.maximumNumber, reservedMaximum);
    return {
      ok: true,
      directory,
      available: true,
      maximumNumber,
      nextNumber: maximumNumber + 1,
      hasNonstandardFiles: inspection.hasNonstandardFiles,
      nonstandardFileCount: inspection.nonstandardFiles.length
      ,rateLimits: await galleryTaskService.rateLimits()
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
  ipcMain.handle("reader:open-chapter", async (event, order, versionId) => {
    try { requireReaderSender(event); return { ok: true, chapter: await readerService.openChapter(order, versionId) }; }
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
    requireReaderSender(event); return setWindowFullscreen(mainWindow,value);
  });
  ipcMain.handle("reader:get-fullscreen", (event) => { requireReaderSender(event); return fullscreenState(mainWindow); });
  ipcMain.handle("reader:export-prepare", async (event, { includeReferences } = {}) => {
    try {
      requireReaderSender(event);
      if (!readerService.library?.root) throw new Error("请先打开本地漫画");
      const choice = await dialog.showOpenDialog(mainWindow, { title: "选择阅读副本的保存位置", properties: ["openDirectory"] });
      if (choice.canceled || !choice.filePaths[0]) return { ok: true, canceled: true };
      pendingExportPlan = await readerExport.prepare(readerService.library.root, choice.filePaths[0], { includeReferences });
      return { ok: true, canceled: false, destination: pendingExportPlan.destination,
        chapters: pendingExportPlan.library.chapters.length, includeReferences: pendingExportPlan.includeReferences };
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("reader:export-start", async (event) => {
    try { requireReaderSender(event); if (!pendingExportPlan) throw new Error("请先选择导出位置");
      const plan = pendingExportPlan; pendingExportPlan = null;
      return { ok: true, export: await readerExport.start(plan) }; }
    catch (error) { return errorResult(error); }
  });
  ipcMain.handle("reader:export-status", (event) => { requireReaderSender(event); return { ok: true, export: readerExport.status() }; });
  ipcMain.handle("reader:export-pause", (event) => { requireReaderSender(event); return { ok: true, export: readerExport.pause() }; });
  ipcMain.handle("reader:export-resume", (event) => {
    try { requireReaderSender(event); return { ok: true, export: readerExport.resume() }; }
    catch (error) { return errorResult(error); }
  });
  const inspectorAction = (action) => async (event, value) => {
    try { requireReaderSender(event); return await action(value); }
    catch (error) { return errorResult(error); }
  };
  ipcMain.handle("inspector:open-comic", inspectorAction(() => {
    if (!comicWorkDirectory) throw new Error("请先选择已有漫画任务目录");
    return inspectorService.open(comicWorkDirectory);
  }));
  ipcMain.handle("inspector:open-reader", inspectorAction(() => {
    if (!readerService.library?.root) throw new Error("请先选择本地漫画文件夹");
    return inspectorService.open(readerService.library.root);
  }));
  ipcMain.handle("inspector:refresh", inspectorAction(() => inspectorService.refresh()));
  ipcMain.handle("inspector:chapter", inspectorAction((order) => inspectorService.chapter(order)));
  ipcMain.handle("inspector:detail", inspectorAction(({ order, number }) => inspectorService.detail(order, number)));
  ipcMain.handle("inspector:preview", inspectorAction(({ order, number, candidateIndex }) => inspectorService.preview(order, number, candidateIndex)));
  ipcMain.handle("inspector:cancel-preview", inspectorAction(() => { inspectorService.cancelPreview(); return { ok: true }; }));
  ipcMain.handle("inspector:mark", inspectorAction(({ order, number, mark }) => inspectorService.mark(order, number, mark)));
  ipcMain.handle("inspector:keep", inspectorAction(({ order, number, candidateIndex }) => inspectorService.keep(order, number, candidateIndex)));
  ipcMain.handle("inspector:save-partial", inspectorAction(async ({ order, number }) => {
    if (comicService.activeBook || chapterVariantDownload.running) throw new Error("请先暂停当前下载任务");
    return inspectorService.saveAcceptedPartial(order, number);
  }));
  ipcMain.handle("inspector:replace-partial", inspectorAction(async ({ order, number, candidateIndex }) => {
    if (comicService.activeBook || chapterVariantDownload.running) throw new Error("请先暂停当前下载任务");
    return inspectorService.replaceAcceptedPartial(order, number, candidateIndex);
  }));
  ipcMain.handle("inspector:save-partial-batch", inspectorAction(async ({ pages }) => {
    if (comicService.activeBook || chapterVariantDownload.running) throw new Error("请先暂停当前下载任务");
    if (!Array.isArray(pages) || !pages.length || pages.length > 300) throw new Error("批量页数无效");
    const results = [];
    for (const item of pages) {
      try { results.push(await inspectorService.saveAcceptedPartial(item.order, item.number)); }
      catch (error) { results.push({ ok: false, order: item.order, number: item.number, error: error.message }); }
    }
    return { ok: true, results };
  }));
  ipcMain.handle("inspector:unkeep", inspectorAction(({ order, number }) => inspectorService.unkeep(order, number)));
  ipcMain.handle("inspector:batch-plan", inspectorAction(({ orders }) => ({ ok: true, plan: inspectorService.batchPlan(orders) })));
  ipcMain.handle("inspector:batch-start", inspectorAction(async ({ orders }) => ({ ok: true, batch: await inspectorService.startBatch(orders) })));
  ipcMain.handle("inspector:batch-state", inspectorAction(() => ({ ok: true, batch: inspectorService.batchState() })));
  ipcMain.handle("inspector:batch-pause", inspectorAction(async () => ({ ok: true, batch: await inspectorService.pauseBatch() })));
  ipcMain.handle("inspector:batch-resume", inspectorAction(async () => ({ ok: true, batch: await inspectorService.resumeBatch() })));
  ipcMain.handle("inspector:batch-cancel", inspectorAction(async () => ({ ok: true, batch: await inspectorService.cancelBatch() })));
  ipcMain.handle("inspector:batch-keep", inspectorAction(async ({ order, number }) => inspectorService.keepBatch(order, number)));
  ipcMain.handle("inspector:open-references", inspectorAction(async () => {
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    const directory = path.join(inspectorService.notesDir(inspectorService.root), "kept");
    await require("node:fs/promises").mkdir(directory, { recursive: true });
    const message = await shell.openPath(directory);
    if (message) throw new Error(message);
    return { ok: true, directory };
  }));
  ipcMain.handle("inspector:export-references", inspectorAction(async () => {
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    const choice = await dialog.showOpenDialog(mainWindow, { title: "选择残缺参考图导出位置", properties: ["openDirectory"] });
    if (choice.canceled || !choice.filePaths[0]) return { ok: true, canceled: true };
    return inspectorService.exportKept(choice.filePaths[0]);
  }));
  ipcMain.handle("variants:list", inspectorAction(async () => {
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    await chapterVariants.open(inspectorService.root);
    await chapterVariantDownload.open(inspectorService.root);
    return { ok: true, ...await chapterVariants.list() };
  }));
  ipcMain.handle("variants:choose-local", inspectorAction(async ({ order }) => {
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    await chapterVariants.open(inspectorService.root);
    const result = await dialog.showOpenDialog(mainWindow, { title: "选择替代章节图片文件夹", properties: ["openDirectory"] });
    if (result.canceled || !result.filePaths[0]) return { ok: true, canceled: true };
    const preview = await chapterVariants.inspectLocal(order, result.filePaths[0]);
    pendingVariantPreview = { token: require("node:crypto").randomUUID(), preview, root: inspectorService.root };
    return { ok: true, token: pendingVariantPreview.token, preview };
  }));
  ipcMain.handle("variants:confirm-local", inspectorAction(async ({ token }) => {
    if (chapterVariantDownload.running) throw new Error("请等待在线章节下载结束或先暂停");
    if (!pendingVariantPreview || pendingVariantPreview.token !== token || pendingVariantPreview.root !== inspectorService.root) throw new Error("预览已过期，请重新选择文件夹");
    const { preview } = pendingVariantPreview; pendingVariantPreview = null;
    const item = await chapterVariants.importLocal(preview.chapterOrder, preview.sourceDirectory, preview);
    return { ok: true, item };
  }));
  ipcMain.handle("variants:activate", inspectorAction(async ({ order, id }) => {
    if (chapterVariantDownload.running) throw new Error("请等待在线章节下载结束或先暂停");
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    await chapterVariants.open(inspectorService.root);
    return { ok: true, ...await chapterVariants.setActive(order, id) };
  }));
  ipcMain.handle("variants:reassociate", inspectorAction(async ({ fromOrder, id, toOrder }) => {
    if (comicService.activeBook || chapterVariantDownload.running) throw new Error("请先暂停当前下载任务");
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    await chapterVariants.open(inspectorService.root);
    return { ok: true, item: await chapterVariants.reassociate(fromOrder, id, toOrder) };
  }));
  ipcMain.handle("variants:plan-apply", inspectorAction(async ({ order, id }) => {
    if (comicService.activeBook || chapterVariantDownload.running) throw new Error("请先暂停当前下载任务");
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    const official = new OfficialChapters(); await official.open(inspectorService.root);
    const plan = await official.plan(order, id);
    pendingOfficialPlan = { token: require('node:crypto').randomUUID(), root: inspectorService.root, order, id, plan };
    return { ok: true, token: pendingOfficialPlan.token, plan };
  }));
  ipcMain.handle("variants:apply-official", inspectorAction(async ({ order, id, token }) => {
    if (comicService.activeBook || chapterVariantDownload.running) throw new Error("请先暂停当前下载任务");
    if (!pendingOfficialPlan || pendingOfficialPlan.token !== token || pendingOfficialPlan.root !== inspectorService.root ||
      pendingOfficialPlan.order !== order || pendingOfficialPlan.id !== id) throw new Error("正式应用确认已过期，请重新检查");
    const official = new OfficialChapters(); await official.open(inspectorService.root);
    const plan = await official.plan(order, id, pendingOfficialPlan.plan.transactionId);
    if (plan.targetDirectory !== pendingOfficialPlan.plan.targetDirectory || plan.count !== pendingOfficialPlan.plan.count ||
      plan.originalCount !== pendingOfficialPlan.plan.originalCount) throw new Error("章节文件已变化，请重新检查");
    pendingOfficialPlan = null;
    const result = await official.apply(order, id, plan.transactionId);
    await inspectorService.refresh();
    return result;
  }));
  ipcMain.handle("variants:probe-url", inspectorAction(async ({ url, order }) => {
    if (!inspectorService.root) throw new Error("请先打开漫画任务");
    await chapterVariants.open(inspectorService.root);
    chapterVariants.chapter(order);
    const preview = await chapterVariantDownload.probe(url);
    const adapter = chapterVariantDownload.registry.byId(preview.adapterId);
    const indices = [...new Set([0, Math.floor((preview.pageCount - 1) / 2), preview.pageCount - 1])];
    const samples = [];
    for (const index of indices) samples.push(await adapter.previewImage(preview.pages[index], preview.sourceUrl));
    pendingOnlinePreview = { token: require("node:crypto").randomUUID(), preview, root: inspectorService.root, order };
    return { ok: true, token: pendingOnlinePreview.token, title: preview.title, workTitle: preview.workTitle,
      count: preview.pageCount, sourceHost: preview.sourceHost, samples };
  }));
  ipcMain.handle("variants:start-online", inspectorAction(async ({ order, token }) => {
    if (!pendingOnlinePreview || pendingOnlinePreview.token !== token || pendingOnlinePreview.root !== inspectorService.root || pendingOnlinePreview.order !== order)
      throw new Error("在线章节预览已过期，请重新检查网页");
    const { preview, root } = pendingOnlinePreview;
    pendingOnlinePreview = null;
    return { ok: true, ...await chapterVariantDownload.start(root, order, preview) };
  }));
  ipcMain.handle("variants:online-status", inspectorAction(async ({ id }) => ({ ok: true, ...await chapterVariantDownload.status(id) })));
  let onlineThumbnailPending = 0;
  ipcMain.handle("variants:online-thumbnail", inspectorAction(async ({ id, number, size }) => {
    if (onlineThumbnailPending >= 4) throw new Error("图片预览繁忙，请稍后再试");
    onlineThumbnailPending += 1;
    try { return await chapterVariantDownload.thumbnail(id, number, size); }
    finally { onlineThumbnailPending -= 1; }
  }));
  ipcMain.handle("variants:pause-online", inspectorAction(async () => ({ ok: true, ...await chapterVariantDownload.pause() })));
  ipcMain.handle("variants:cancel-online", inspectorAction(async () => ({ ok: true, ...await chapterVariantDownload.cancel() })));
  ipcMain.handle("variants:resume-online", inspectorAction(async ({ id }) => ({ ok: true, ...await chapterVariantDownload.resume(inspectorService.root, id) })));
  ipcMain.handle("pages:fetch-html", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) {
        throw Object.assign(new Error("网页读取请求来源无效"), { code: "forbidden" });
      }
      await browserSessionNetwork.waitAllowed(payload?.url);
      return await galleryPageFetcher.fetchHtml(payload?.url);
    } catch (error) {
      if(error?.code==='rate-limited'&&error?.status===429){error.retryAt=Date.now()+retryDelay(error.retryAfter);await galleryTaskService.setRateLimit(new URL(payload.url).host,error.retryAt);}
      console.error("[page-fetch]", error?.cause || error);
      return errorResult(error);
    }
  });
  ipcMain.handle("pages:fetch-8se-html", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("网页读取请求来源无效");
      if (!gallery8sePageUrl(payload?.url)) throw new Error("该网址不是受支持的相册页面");
      const browserSession = session.fromPartition("persist:tuxia-browser");
      if (/^\/photoShow\.html$/i.test(new URL(payload.url).pathname)) {
        fetch8seRenderedDetail ||= create8seRenderedDetails({ BrowserWindow, browserSession });
        return await fetch8seRenderedDetail(payload.url);
      }
      const fetcher = new PageFetcher({
        fetchImpl: create8seFetch(browserSession), timeoutMs: 25_000,
        userAgent: pageFetcher.userAgent
      });
      return await fetcher.fetchHtml(payload.url);
    } catch (error) { return errorResult(error); }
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
  let comicThumbnailPending = 0;
  ipcMain.handle("comics:thumbnail", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents) throw new Error("漫画预览请求来源无效");
      const order = payload?.order; const number = payload?.number;
      const size = payload?.size === "large" ? 900 : 150;
      if (!Number.isSafeInteger(order) || !Number.isSafeInteger(number) || number < 1 || comicThumbnailPending >= 4) {
        throw new Error("图片预览暂不可用");
      }
      const task = comicService.activeBook;
      if (!task || task.work.directory !== comicWorkDirectory) throw new Error("当前没有正在下载的漫画任务");
      const chapter = task.chapters.find((item) => item.order === order);
      const page = chapter?.pages.find((item) => item.pageNumber === number);
      if (!page || page.status !== "success" || !page.savedFile) throw new Error("该页尚未成功保存");
      const { safeChapterPath } = require("./comic-book-service.cjs");
      const { safePagePath } = require("./comic-downloader.cjs");
      const chapterDirectory = safeChapterPath(task.work.directory, chapter.directory);
      const file = safePagePath(chapterDirectory, page);
      comicThumbnailPending += 1;
      try {
        const fileSystem = require("node:fs/promises");
        const parent = await fileSystem.lstat(chapterDirectory);
        if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error("章节目录不是普通文件夹");
        const stat = await fileSystem.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== page.validation?.bytes) throw new Error("正式图片已变化");
        const bytes = await require("sharp")(file, { failOn: "error" }).resize(size, size, { fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
        return { ok: true, imageUrl: `data:image/jpeg;base64,${bytes.toString("base64")}`, filename: page.savedFile };
      } finally { comicThumbnailPending -= 1; }
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("comics:open-chapter-folder", async (event, payload) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents || !comicWorkDirectory) throw new Error("章节文件夹请求来源无效");
      if (!Number.isSafeInteger(payload?.order)) throw new Error("章节编号无效");
      const task = await comicService.taskStore.read(comicWorkDirectory);
      const chapter = task?.chapters.find((item) => item.order === payload.order);
      if (!chapter) throw new Error("章节不存在");
      const { safeChapterPath } = require("./comic-book-service.cjs");
      const directory = safeChapterPath(comicWorkDirectory, chapter.directory);
      const stat = await require("node:fs/promises").lstat(directory);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("章节文件夹不可用");
      const message = await shell.openPath(directory);
      return message ? errorResult(new Error(message)) : { ok: true, directory };
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("comics:outcome", async (event) => {
    try {
      if (!mainWindow || event.sender !== mainWindow.webContents || !comicWorkDirectory) throw new Error("漫画结果请求来源无效");
      if (comicService.activeBook) throw new Error("请等待当前下载结束");
      const inspector = new ComicInspector({ userData: app.getPath("userData") });
      return await inspector.open(comicWorkDirectory);
    } catch (error) { return errorResult(error); }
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
  ipcMain.handle("browser:close", browserAction(async () => {await browserController.browserSession?.cookies.flushStore();return browserController.close();}));
  ipcMain.handle('browser:snapshot',browserAction(()=>browserSnapshot()));
  ipcMain.handle('pagination:diagnostic',async(event,payload)=>{requireReaderSender(event);await recordPaginationDiagnostic(payload);return {ok:true};});
  ipcMain.handle('pagination:cancel',async(event,id)=>{
    requireReaderSender(event);if(!/^[0-9a-f-]{36}$/i.test(id||''))throw new Error('分页任务标识无效');
    cancelledPaginationCollections.add(id);await recordPaginationDiagnostic({event:'cancel-request',collectionId:id});return {ok:true};
  });
  ipcMain.handle('browser:read-page',browserAction(payload=>{
    const result=browserReadChain.then(()=>readBrowserPage(payload?.url,payload));browserReadChain=result.catch(()=>{});return result;
  }));
  ipcMain.handle('browser:preview-register',async(event,payload)=>{
    try{requireReaderSender(event);const items=Array.isArray(payload?.items)&&payload.items.length?sanitizeItems(payload.items):[];
      if(!items.length){await browserPreview.clear();return {ok:true,browserSession:false,sources:[]};}
      return {ok:true,...await browserPreview.register(sanitizeSourcePage(payload.galleryUrl),items)};
    }catch(error){return errorResult(error);}
  });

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
    hasChosenDownloadDirectory = true;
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
        webpSaveMode,
        jobId: /^[0-9a-f-]{36}$/i.test(payload?.requestId || "") ? payload.requestId : null
      });
    } catch (error) {
      return errorResult(error);
    }
  });

  ipcMain.handle("gallery-download:start", async (event, payload) => {
    try {
      requireReaderSender(event);
      if (!currentDirectory) throw new Error("请先选择保存目录");
      const inspection = await describeDirectory(currentDirectory);
      if (!inspection.available) throw new Error("保存目录当前不可用");
      await browserPreview.pause({abort:false});try{return await galleryTaskService.start({ directory: currentDirectory,
        galleryUrl: String(payload?.galleryUrl || ""), title: String(payload?.title || ""),
        startNumber: Number(payload?.startNumber), items: sanitizeItems(payload?.items), webpSaveMode, requestId: payload?.requestId, taskId: payload?.taskId || null, cacheId: payload?.cacheId || null });}finally{browserPreview.resume();}
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle('gallery-cache:prepare', async (event, payload) => {
    try {
      requireReaderSender(event);
      await browserPreview.pause({abort:false});try{return await galleryTaskService.prepareCache({ galleryUrl: String(payload?.galleryUrl || ''), items: sanitizeItems(payload?.items), cacheId: payload?.cacheId || null, similarity: payload?.similarity === true });}finally{browserPreview.resume();}
    } catch (error) { return errorResult(error); }
  });
  ipcMain.handle('gallery-cache:cancel', event => {
    try { requireReaderSender(event); return galleryTaskService.cancelCache(); } catch (error) { return errorResult(error); }
  });
  ipcMain.handle('gallery-cache:discard', async (event, id) => {
    try { requireReaderSender(event); return await galleryTaskService.discardCache(id); } catch(error) { return errorResult(error); }
  });
  ipcMain.handle("gallery-download:pause", (event) => {
    try { requireReaderSender(event); return galleryTaskService.pause(); } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("gallery-download:list", async (event, payload) => {
    try { requireReaderSender(event); if (!currentDirectory) throw new Error('请先选择保存目录'); return { ok: true, tasks: await galleryTaskService.list(currentDirectory, payload?.galleryUrl || null) }; }
    catch (error) { return errorResult(error); }
  });
  ipcMain.handle("gallery-download:resume", async (event, payload) => {
    try { requireReaderSender(event); if (!currentDirectory) throw new Error('请先选择保存目录');await browserPreview.pause({abort:false});try{return await galleryTaskService.resume(currentDirectory, String(payload?.taskId || ''), payload?.requestId);}finally{browserPreview.resume();} }
    catch (error) { return errorResult(error); }
  });
  ipcMain.handle("gallery-download:cancel", async (event) => {
    try { requireReaderSender(event); return await galleryTaskService.cancel(currentDirectory); } catch (error) { return errorResult(error); }
  });
  ipcMain.handle("gallery-download:status", async (event, payload) => {
    try {
      requireReaderSender(event);
      if (!currentDirectory) return { ok: true, task: null };
      return { ok: true, task: await galleryTaskService.status(currentDirectory, String(payload?.galleryUrl || ""), payload?.requestId, payload?.taskId || null) };
    } catch (error) { return errorResult(error); }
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
    icon: path.join(__dirname, "..", "..", "assets", "tuxia-mark.png"),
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
      if (chapterVariantDownload?.running) await chapterVariantDownload.pause();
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
    imageProbeService.cancel();
    inspectorService?.cancelPreview();
    comicService.stop();
    browserController?.close();
    browserController = null;
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  imageDiagnostics.file=path.join(app.getPath('userData'),'image-requests.jsonl');
  galleryTaskService.rateLimitPath = path.join(app.getPath('userData'), 'gallery-rate-limits.json');
  galleryTaskService.cacheRoot = path.join(app.getPath('userData'), 'gallery-content-cache');
  for(const target of [session.defaultSession,session.fromPartition('persist:tuxia-browser')]) {
    target.webRequest.onBeforeRequest({urls:['http://*/*','https://*/*']},(details,callback)=>{
      (async()=>{
        if(browserSessionNetwork.strictContents.has(details.webContentsId))await browserSessionNetwork.validateUrl(details.url,{resourceKind:details.resourceType==='image'?'image':['mainFrame','subFrame'].includes(details.resourceType)?'page':'resource'});
        // A known host wait also covers page-script fetch/XHR image loading.
        await browserSessionNetwork.waitAllowed(details.url);
        if(details.resourceType==='image')imageDiagnostics.record({event:'request',stage:'native-preview',url:details.url});
        callback({cancel:false});
      })().catch(()=>callback({cancel:true}));
    });
    target.webRequest.onHeadersReceived({urls:['http://*/*','https://*/*']},(details,callback)=>{
      if(details.resourceType==='image')imageDiagnostics.record({event:'response',stage:'native-preview',url:details.url,status:details.statusCode});
      if(details.statusCode===429){const key=Object.keys(details.responseHeaders||{}).find(k=>k.toLowerCase()==='retry-after'),raw=details.responseHeaders?.[key]?.[0],retryAt=Date.now()+retryDelay(raw);galleryTaskService.setRateLimit(new URL(details.url).host,retryAt).catch(()=>{});imageDiagnostics.record({event:'rate-limit',stage:'native-preview',url:details.url,status:429,retryAfter:raw,retryAt,reason:raw?'retry-after':'default-wait'});}
      callback({});
    });
  }
  await galleryTaskService.expireCaches();
  settingsStore = createSettingsStore(app.getPath("userData"));
  readerProgressStore = createReaderProgressStore(app.getPath("userData"));
  inspectorService = new ComicInspector({ userData: app.getPath("userData"),
    resolveProxy: (url) => session.defaultSession.resolveProxy(url) });
  chapterVariants = new ChapterVariants();
  chapterVariantDownload = new ChapterVariantDownload();
  readerExport = new ReaderExport(inspectorService);
  readerService = new ReaderService(readerProgressStore, inspectorService, chapterVariants);
  session.defaultSession.protocol.handle("tuxia-reader", (request) => readerService.imageResponse(request.url));
  session.defaultSession.protocol.handle("tuxia-inspector", (request) => inspectorService.imageResponse(request.url));
  session.defaultSession.protocol.handle('tuxia-preview',request=>browserPreview.response(request));
  const settings = await settingsStore.read();
  currentDirectory = settings.lastDownloadDirectory;
  hasChosenDownloadDirectory = settings.hasChosenDownloadDirectory;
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

app.on("window-all-closed", async () => {
  await browserPreview.clear();
  await galleryTaskService.abandonCandidates();
  await imageDiagnostics.flush();
  if (process.platform !== "darwin") app.quit();
});
