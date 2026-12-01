import { collectImagesFromHtml } from "./collector.js";
import { collectGallery } from "./gallery-service.js";
import { is8seListingUrl } from "./gallery-8se.js";
import {isTuzacAlbumUrl} from './gallery-tuzac.js';
import { createComicUI } from "./comic-ui.js";
import { createReaderUI } from "./reader-ui.js";
import { createInspectorUI } from "./inspector-ui.js";
import {
  browserBack,
  browserForward,
  browserReload,
  cancelBrowserSelection,
  closeBrowserMode,
  getScrollSettings,
  navigateBrowser,
  onBrowserAssistState,
  onBrowserImageContext,
  onBrowserFullPageCapture,
  onBrowserSelectionResult,
  onBrowserState,
  openBrowserMode,
  setScrollSettings,
  setBrowserBounds,
  startBrowserAutoScroll,
  startBrowserSelection,
  stopBrowserAutoScroll,
  stopBrowserCapture
} from "./browser-api.js";
import { BrowserCaptureQueue, BrowserCaptureResolver } from "./browser-capture.js";
import { createBrowserUI } from "./browser-ui.js";
import {
  chooseDownloadDirectory,
  getDownloadDirectory,
  getWebpSaveMode,
  onDownloadProgress,
  openDownloadDirectory,
  resolveDownloadFailures,
  retryDownloadFailures,
  setWebpSaveMode,
  startFolderDownload,
  startGalleryDownload,
  pauseGalleryDownload,
  cancelGalleryDownload,
  getGalleryDownloadStatus
} from "./downloader.js";
import { ImageQueue } from "./image-queue.js";
import { createContentDedupUI } from './content-dedup-ui.js';
import { createSimilarityUI } from './image-similarity-ui.js';
import { onImageProbeProgress, probeImageCandidates } from "./image-probe.js";
import { fetchPageHtml, fetch8sePageHtml } from "./page-fetcher.js";
import { createUI } from "./ui.js";
import { normalizeUrl } from "./url-utils.js";
import { belongsToDownloadRequest } from "./download-progress-scope.js";

const queue = new ImageQueue();
const ui = createUI(queue);
let currentResult = null;
let activeDownloadRequestId = null;
let activeProbeRequestId = null;
let currentSourceUrl = null;
let currentGalleryAnalysis = null;
let collectionGeneration = 0;
let pendingProbe = null;
let savedResumeTask = null;
const contentDedup = createContentDedupUI(queue,ui,()=>currentSourceUrl || queue.getAll()[0]?.sourcePage);
const similarityUI=createSimilarityUI(queue,ui,contentDedup,()=>currentSourceUrl||queue.getAll()[0]?.sourcePage);
window.tuxiaDesktop?.onBrowserPreviewState?.(state=>{ui.previewState(state);browserUI.previewState(state);});
async function resetBrowserPreviews(){ui.setPreviewSources();await window.tuxiaDesktop?.registerBrowserPreviews?.({items:[]});}
async function configureBrowserPreviews(){
  if(!window.tuxiaDesktop?.registerBrowserPreviews)return;
  ui.setPreviewSources([],true);
  const items=[...new Map(queue.getAll().flatMap(item=>(item.candidates?.length?item.candidates:[item]).map(candidate=>({url:candidate.url,sourcePage:item.sourcePage||currentSourceUrl}))).map(item=>[JSON.stringify([item.url,item.sourcePage]),item])).values()];
  const result=await window.tuxiaDesktop.registerBrowserPreviews({galleryUrl:currentSourceUrl,items});
  if(!result.ok)throw new Error(result.error?.message||'会话预览准备失败');
  ui.setPreviewSources(result.sources,result.browserSession);
}
function chooseSavedTask(tasks, allowNew = false) {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.style.cssText = 'background:#151518;color:#eee;border:1px solid #444;border-radius:12px;padding:20px;max-width:680px;width:85%;max-height:80vh;overflow:auto';
    const title = document.createElement('h3'); title.textContent = '选择未完成的下载任务'; dialog.append(title);
    for (const task of tasks) {
      const row = document.createElement('div'); row.style.cssText = 'padding:12px 0;border-bottom:1px solid #444';
      const label = document.createElement('div');
      label.textContent = `${task.title || task.galleryUrl} · ${task.createdAt ? new Date(task.createdAt).toLocaleString() : '时间未知'} · ${task.directory} · ${task.successCount}/${task.total}张 · 编号 ${task.numberRange.start}–${task.numberRange.end} · ${task.status}`;
      const button = document.createElement('button'); button.className = 'btn ghost compact'; button.textContent = '继续此任务';
      button.onclick = () => finish(task); row.append(label, button); dialog.append(row);
    }
    if (allowNew) { const button = document.createElement('button'); button.className = 'btn ghost compact'; button.textContent = '开始新任务'; button.onclick = () => finish('new'); dialog.append(button); }
    const cancel = document.createElement('button'); cancel.className = 'btn ghost compact'; cancel.textContent = '取消'; cancel.onclick = () => finish(null); dialog.append(cancel);
    const finish = value => { dialog.close(); dialog.remove(); resolve(value); };
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
    document.body.append(dialog); dialog.showModal();
  });
}

async function resumeSavedTask(task) {
  await resetBrowserPreviews();
  savedResumeTask = task;
  currentSourceUrl=task.galleryUrl;
  queue.replace([]); ui.clearDownloadResult(); ui.setGallerySummary(null); ui.render();
  ui.setRestoredGalleryTask(task);
  ui.setTitle(task.title || '继续未完成任务'); ui.showResults(); ui.setBusy(true); ui.setGalleryRunning(true);
  activeDownloadRequestId = crypto.randomUUID();
  let pausedResult = null;
  try {
    const result = await window.tuxiaDesktop.resumeGalleryDownload(task.taskId, activeDownloadRequestId);
    activeDownloadRequestId = null;
    if (!result.ok) { showDownloadError(result); return; }
    if (['paused', 'cancelled'].includes(result.status)) pausedResult = result;
    ui.setDirectory(await getDownloadDirectory());
    if (!pausedResult) { savedResumeTask = null; currentResult = result; ui.showComplete(result); ui.setGalleryTaskStatus(result); }
  } catch (error) { ui.showError(error?.message || '恢复任务失败'); }
  finally { ui.setGalleryRunning(false); ui.setBusy(false); if (pausedResult) ui.showGalleryPaused(pausedResult); }
}
let screenBeforeBrowser = "hero";
const browserCaptures = new BrowserCaptureQueue();
let identifyingBrowserAlbum=false,browserPageScroll=null;
let browserPreviewSource=null;
let pendingVerificationUrl=null, verificationReturnUrl=null;
let pendingVerificationOrdinary=false, verificationReturnOrdinary=false;
let fullPageAddedKeys = new Set();
const browserResolver = new BrowserCaptureResolver(
  browserCaptures,
  async (urls, requestId) => {
    // Validate the loaded document before using its Session for size probes.
    const page = await readSessionPage();
    return probeImageCandidates(browserCaptures.probeRequests(urls, page.finalUrl), requestId);
  },
  () => browserUI.renderSelection(browserCaptures.getAll())
);

const browserUI = createBrowserUI({
  onPreviewSources: async items => {
    if(!browserUI.isActive())return null;
    if(!items.length)return window.tuxiaDesktop.registerBrowserPreviews({items:[]});
    const page=await readSessionPage();if(!browserUI.isActive())return null;
    browserPreviewSource ||= items[0].sourcePage||page.finalUrl;
    return window.tuxiaDesktop.registerBrowserPreviews({galleryUrl:browserPreviewSource,items:items.map(item=>({url:item.url,sourcePage:item.sourcePage||page.finalUrl}))});
  },
  onBounds: (bounds) => setBrowserBounds(bounds),
  onNavigate: async (url) => {
    const result = await navigateBrowser(url);
    if (!result.ok) browserUI.setState({ status: "failed", error: result.error?.message });
  },
  onBack: () => browserBack(),
  onForward: () => browserForward(),
  onReload: () => browserReload(),
  onStartSelection: async () => {
    const result = await startBrowserSelection();
    if (!result.ok) browserUI.showAssistMessage(result.error?.message || "无法开始框选");
  },
  onCancelSelection: () => cancelBrowserSelection(),
  onStartAutoScroll: async () => {
    const result = await startBrowserAutoScroll();
    if (!result.ok) browserUI.showAssistMessage(result.error?.message || "无法开始采集全页");
  },
  onStopAutoScroll: () => stopBrowserAutoScroll(),
  onSaveScrollSettings: (value) => setScrollSettings(value),
  onFinish: finishBrowserCollection,
  onAlbum: collectBrowserAlbum,
  onReturn: returnFromBrowser
});

async function startImageProbing() {
  const requestId = `probe-${Date.now()}`;
  const requests = queue.getCandidateRequests();
  activeProbeRequestId = requestId;
  ui.setProbeProgress(0, requests.length);
  try {
    const result = await probeImageCandidates(requests, requestId);
    if (activeProbeRequestId !== requestId || !result.ok || result.canceled) return;
    ui.setProbeProgress(result.results.length, requests.length);
  } catch {
    if (activeProbeRequestId === requestId) ui.setProbeProgress(0, requests.length);
  }
}

async function startCollection(rawUrl, { ordinary = false, browserPage = null } = {}) {
  pendingVerificationUrl=null;
  await resetBrowserPreviews();
  similarityUI.reset();
  await contentDedup.reset();
  const generation = ++collectionGeneration;
  savedResumeTask = null;
  activeProbeRequestId = null;
  pendingProbe = null;
  let targetUrl;
  try {
    targetUrl = normalizeUrl(rawUrl);
    currentSourceUrl = targetUrl;
  } catch (error) {
    ui.showError(error?.message || "请输入有效的网页地址");
    return;
  }

  currentResult = null;
  activeDownloadRequestId = crypto.randomUUID();
  ui.clearDownloadResult();
  ui.showLoading();
  ui.hideCollectionFailure();
  browserPreviewSource=null;
  try {
    const galleryFetch = browserPage ? readSessionPage : !ordinary && is8seListingUrl(targetUrl) ? fetch8sePageHtml : fetchPageHtml;
    const page = browserPage || await galleryFetch(targetUrl);
    if (generation !== collectionGeneration) return;
    currentSourceUrl = page.finalUrl;
    let result;
    if (ordinary && !isTuzacAlbumUrl(page.finalUrl)) {
      result = collectImagesFromHtml(page.html, page.finalUrl);
      currentGalleryAnalysis = null;
    } else {
      try {
        const gallery = await collectGallery(page, {
          browserSession: !!browserPage,
          fetchPage: galleryFetch,
          probeDetails: async (requests) => {
            const response = await probeImageCandidates(requests, `gallery-detail-${generation}`);
            if (!response.ok || response.canceled) throw new Error("图片尺寸探测未完成");
            return response.results;
          },
          onProgress: ({ current, total }) => {const message=`正在核对分页 ${current} / ${total}`;ui.setLoadingHint(message);if(browserPage)browserUI.showAssistMessage(message);},
          onDetailProgress: ({ current, total }) => ui.setLoadingHint(`正在读取图片详情 ${current} / ${total}`)
        });
        if (generation !== collectionGeneration) return;
        if (!gallery.images.length) throw new Error("没有可识别的正文图片");
        result = gallery;
        currentGalleryAnalysis = gallery;
      } catch (error) {
        if (is8seListingUrl(page.finalUrl)||isTuzacAlbumUrl(page.finalUrl)) throw error;
        result = collectImagesFromHtml(page.html, page.finalUrl);
        currentGalleryAnalysis = {
          ...result, pages: [{ number: 1, url: page.finalUrl, count: result.images.length }],
          expectedPageCount: 1, confidence: "uncertain", complete: false,
          warnings: [`套图自动识别未完成：${error?.message || "未知错误"}；已保留普通抓取候选供筛选`], failures: []
        };
      }
    }
    if(browserPage){await closeBrowserMode();browserUI.hide();browserCaptures.clear();}
    queue.replace(result.images);
    await configureBrowserPreviews();
    currentResult = null;
    ui.setTitle(result.title);
    ui.setGallerySummary(currentGalleryAnalysis);
    ui.resetFilters();
    ui.render();
    ui.showResults();
    if (currentGalleryAnalysis?.detailPages) {
      getGalleryDownloadStatus(page.finalUrl, activeDownloadRequestId).then((status) => {
        if (generation === collectionGeneration && status.ok) ui.setGalleryTaskStatus(status.task);
      }).catch(() => {});
    }
    const probe = startImageProbing();
    pendingProbe = probe;
    probe.finally(() => { if (pendingProbe === probe) pendingProbe = null; });
  } catch (error) {
    if (generation !== collectionGeneration) return;
    pendingVerificationUrl=error?.code==='browser-verification'?targetUrl:null;
    pendingVerificationOrdinary=ordinary;
    if(browserPage){browserUI.showAssistMessage(error.message);return;}
    ui.showHero();
    ui.showCollectionFailure(error);
  }
}

async function enterBrowserMode(rawUrl = currentSourceUrl, {verification=false}={}) {
  similarityUI.reset();
  await contentDedup.reset();
  let targetUrl = null;
  if (String(rawUrl ?? "").trim()) {
    try { targetUrl = normalizeUrl(rawUrl); }
    catch (error) { ui.showError(error?.message || "请输入有效的网页地址"); return; }
  }
  screenBeforeBrowser = document.querySelector("#results").classList.contains("hidden") ? "hero" : "results";
  verificationReturnUrl=verification?targetUrl:null;
  verificationReturnOrdinary=verification&&pendingVerificationOrdinary;
  browserUI.setVerificationReturn(!!verificationReturnUrl);
  ui.hideCollectionFailure();
  browserPreviewSource=null;
  browserCaptures.clear();
  browserUI.renderSelection([]);
  browserUI.show(targetUrl || "");
  const result = await openBrowserMode(targetUrl);
  if (!result.ok) browserUI.setState({ status: "failed", error: result.error?.message });
  else browserUI.setState(result);
  if(verificationReturnUrl)browserUI.showAssistMessage('请亲自完成网站验证，再点击“返回并继续”。');
}

async function finishBrowserCollection() {
  browserUI.setEnding(true);
  try {
  const page=await readSessionPage();
  currentSourceUrl=page.finalUrl;
  await stopBrowserCapture();
  await browserResolver.flush();
  const items = browserCaptures.getAll().map((item, order) => ({ ...item, order, selected: true }));
  await closeBrowserMode();
  browserUI.hide();
    similarityUI.reset();await contentDedup.reset();queue.replace(items);
    await configureBrowserPreviews();
  currentResult = null;
  activeDownloadRequestId = null;
  ui.clearDownloadResult();
  currentGalleryAnalysis = null;
  ui.setTitle("浏览器采集结果");
  ui.setGallerySummary(null);
  ui.resetFilters();
  ui.render();
  ui.showResults();
  browserCaptures.clear();
  pendingProbe=startImageProbing();
  } catch(error){browserUI.showAssistMessage(error.message);}
  browserUI.setEnding(false);
}

async function readSessionPage(url=null) {
  const result=await (url?window.tuxiaDesktop.readBrowserPage(url):window.tuxiaDesktop.snapshotBrowserPage());
  if(!result.ok)throw Object.assign(new Error(result.error?.message||'浏览器页面读取失败'),{code:result.error?.code,status:result.error?.status});
  return result;
}

async function collectBrowserAlbum() {
  browserUI.setEnding(true);
  identifyingBrowserAlbum=true;
  const generation=++collectionGeneration;
  try {
    await stopBrowserAutoScroll();
    let page=await readSessionPage();
    // Reuse normal browser scrolling to materialize lazy DOM images, not a fixed sleep.
    const scrollPage=async()=>{
      const complete=new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{browserPageScroll=null;stopBrowserAutoScroll();reject(new Error('本页加载时间过长，已停止，请人工核对'));},180000);
        browserPageScroll=result=>{clearTimeout(timer);browserPageScroll=null;result.reason==='error'||result.reason==='maximum'?reject(new Error('本页滚动加载未完整结束，请人工核对')):resolve();};
      });
      const started=await startBrowserAutoScroll();if(!started.ok){browserPageScroll?.({reason:'error'});throw new Error(started.error?.message||'网页滚动加载失败');}
      await complete;
    };
    if(isTuzacAlbumUrl(page.finalUrl)){await scrollPage();page=await readSessionPage();}
    const gallery=await collectGallery(page,{
      browserSession:true,fetchPage:async(url,context)=>{const result=await readSessionPage(url);if(isTuzacAlbumUrl(result.finalUrl)&&context?.type!=='detail'){await scrollPage();return readSessionPage();}return result;},
      probeDetails:async requests=>(await probeImageCandidates(requests,`browser-detail-${generation}`)).results,
      onProgress:({current,total})=>browserUI.showAssistMessage(`正在识别分页 ${current} / ${total}`),
      onDetailProgress:({current,total})=>browserUI.showAssistMessage(`正在读取详情 ${current} / ${total}`)
    });
    if(generation!==collectionGeneration)return;
    if(!gallery.images.length)throw new Error('当前页面没有可确认的相册图片，请检查验证状态或手动选图');
    currentSourceUrl=page.finalUrl;currentGalleryAnalysis=gallery;currentResult=null;activeDownloadRequestId=crypto.randomUUID();savedResumeTask=null;
    await stopBrowserCapture();await closeBrowserMode();browserUI.hide();browserCaptures.clear();
    similarityUI.reset();await contentDedup.reset();queue.replace(gallery.images);await configureBrowserPreviews();ui.clearDownloadResult();ui.setTitle(gallery.title);ui.setGallerySummary(gallery);ui.resetFilters();ui.render();ui.showResults();
    if(gallery.complete)pendingProbe=startImageProbing();
  } catch(error){browserUI.showAssistMessage(error.message);}
  finally{identifyingBrowserAlbum=false;browserUI.setEnding(false);}
}

async function returnFromBrowser(home = false) {
  if(verificationReturnUrl&&!home){
    browserUI.setEnding(true);
    try{
      let page=await readSessionPage();
      if(new URL(page.finalUrl).origin!==new URL(verificationReturnUrl).origin)throw new Error('当前网页已离开原网站，请返回原网页完成验证后再继续。');
      const url=verificationReturnUrl,ordinary=verificationReturnOrdinary;
      if(page.finalUrl!==url)page=await readSessionPage(url);
      await stopBrowserCapture();
      await startCollection(url,{ordinary,browserPage:page});
      if(!browserUI.isActive())verificationReturnUrl=null;
    }catch(error){browserUI.showAssistMessage(error.message);}
    finally{browserUI.setEnding(false);}
    return;
  }
  const count = browserCaptures.getAll().length;
  if (count && !ui.confirm(`当前已选择 ${count} 张图片，返回将放弃本次采集，是否继续？`)) return false;
  await stopBrowserCapture();
  await closeBrowserMode();
  browserCaptures.clear();
  browserUI.hide();
  verificationReturnUrl=null;
  if (home || screenBeforeBrowser !== "results") {await resetBrowserPreviews();ui.showHero();} else {await configureBrowserPreviews();ui.render();ui.showResults();}
  return true;
}

async function chooseDirectory() {
  try {
    const info = await chooseDownloadDirectory();
    if (!info.canceled) { ui.clearGalleryThumbnails(); ui.setDirectory(info); }
    return info;
  } catch (error) {
    ui.showError(error?.message || "无法选择保存目录");
    return null;
  }
}

function showDownloadError(result) {
  if (result?.error?.code === "filename-conflict") {
    const examples = result.error.conflicts.slice(0, 5).join("、");
    ui.showError(`存在编号冲突：${examples}${result.error.conflicts.length > 5 ? "等" : ""}。请修改起始编号或更换目录。`);
    return;
  }
  ui.showError(result?.error?.message || "下载失败");
}

async function downloadSelected(items, startNumber) {
  if (!Number.isSafeInteger(startNumber) || startNumber < 1) {
    ui.showError("起始编号必须是大于 0 的整数");
    return;
  }
  if (currentGalleryAnalysis?.requiresVerifiedDetails && !currentGalleryAnalysis.complete) {
    ui.showError("相册分页或大图详情尚未完整识别。请稍后重试，当前不会把预览缩略图当作完整套图下载。");
    return;
  }
  if (currentGalleryAnalysis && !currentGalleryAnalysis.complete
    && !ui.confirm("套图识别结果不完整或与网页标称数量不符。当前只会下载列表中已选择的图片，是否继续？")) return;

  ui.setBusy(true);
  let pausedGalleryResult = null;
  try {
    if (pendingProbe) {
      await pendingProbe;
      items = ui.getDownloadSelection();
    }
    if (!items.length) { ui.showError('没有符合当前条件的已选图片'); return; }
    let directoryInfo = ui.getDirectoryInfo();
    if (!directoryInfo.available) {
      directoryInfo = await chooseDirectory();
      if (!directoryInfo?.available) return;
      startNumber = directoryInfo.nextNumber;
    }
    try {
      directoryInfo = await getDownloadDirectory();
      ui.setDirectory(directoryInfo, false);
      startNumber = Number(document.querySelector('#startNumber').value);
    } catch (error) {
      ui.showError(error?.message || "无法检查保存目录");
      return;
    }
    let matchingGalleryTask = null;
    const sourceUrl = currentSourceUrl || items[0].sourcePage || items[0].url;
    {
      const status = await window.tuxiaDesktop.listGalleryDownloads(sourceUrl);
      if (!status.ok) { showDownloadError(status); return; }
      if (status.tasks.length) {
        const chosen = await chooseSavedTask(status.tasks, true);
        if (!chosen) return;
        if (chosen !== 'new') { ui.setBusy(false); await resumeSavedTask(chosen); return; }
        startNumber = directoryInfo.nextNumber;
      }
    }
    if (directoryInfo.hasNonstandardFiles && !matchingGalleryTask
      && !ui.confirm("当前目录中存在非标准命名文件，图匣将只根据纯数字文件计算起始编号，是否继续？")) return;

    activeDownloadRequestId = crypto.randomUUID();
    ui.setGalleryRunning(true);
    let result = await startGalleryDownload(sourceUrl, currentGalleryAnalysis?.title || document.querySelector('#pageTitle').textContent, items, startNumber, activeDownloadRequestId, contentDedup.getCacheId());
    if(result.ok)contentDedup.transferred();
    activeDownloadRequestId = null;
    ui.setGalleryRunning(false);
    if (!result.ok) {
      showDownloadError(result);
      return;
    }

    if (result.galleryTask && ["paused", "cancelled"].includes(result.status)) {
      pausedGalleryResult = result;
      return;
    }

    if (result.failureCount > 0 && !result.galleryTask) {
      const preserveGaps = ui.confirm(`有 ${result.failureCount} 张图片最终下载失败，是否保留失败图片对应的编号空位？`);
      result = await resolveDownloadFailures(result.jobId, preserveGaps);
      if (!result.ok) {
        showDownloadError(result);
        return;
      }
    }

    ui.setDirectory(await getDownloadDirectory());
    currentResult = result;
    ui.showComplete(result);
    if (result.galleryTask) ui.setGalleryTaskStatus(result);
  } catch (error) {
    ui.showError(error?.message || "下载失败");
  } finally {
    ui.setGalleryRunning(false);
    ui.setBusy(false);
    if (pausedGalleryResult) { savedResumeTask = pausedGalleryResult; ui.showGalleryPaused(pausedGalleryResult); }
  }
}

async function retryFailures() {
  if (currentResult?.galleryTask) { await resumeSavedTask(currentResult); return; }
  if (!currentResult?.jobId) return;
  ui.setBusy(true);
  try {
    const result = await retryDownloadFailures(currentResult.jobId);
    if (!result.ok) {
      showDownloadError(result);
      return;
    }
    ui.setDirectory(await getDownloadDirectory());
    currentResult = result;
    ui.showComplete(result);
  } catch (error) {
    ui.showError(error?.message || "重试失败");
  } finally {
    ui.setBusy(false);
  }
}

async function openDirectory() {
  const result = await openDownloadDirectory();
  if (!result.ok) showDownloadError(result);
}

let inspectorUI;
const comicUI = createComicUI({ onInspect: (options) => inspectorUI.open(options) });
const readerUI = createReaderUI({ onInspect: (options) => inspectorUI.open(options) });
inspectorUI = createInspectorUI({ readerUI, comicUI });

async function goHome() {
  if (ui.isBusy() || comicUI.isRunning()) return;
  similarityUI.reset();
  await contentDedup.reset();
  if (inspectorUI.isActive()) await inspectorUI.close();
  if (browserUI.isActive() && !await returnFromBrowser(true)) return;
  if (document.body.classList.contains("reader-active") && !await readerUI.goHome()) return;
  if (!document.querySelector("#comicWorkspace").classList.contains("hidden")) comicUI.goHome();
  ++collectionGeneration;
    await resetBrowserPreviews();
  ui.showHero();
  window.scrollTo(0, 0);
}

ui.bind({
  onStart: startCollection,
  onHome: goHome,
  onChooseDirectory: chooseDirectory,
  onDownload: downloadSelected,
  onPauseGallery: async () => {
    const result = await pauseGalleryDownload();
    if (!result.ok) ui.showError(result.error?.message || "无法暂停相册下载");
  },
  onCancelGallery: async () => {
    const result = await cancelGalleryDownload();
    if (!result.ok) ui.showError(result.error?.message || "无法取消相册下载");
    else if (result.galleryTask) ui.showGalleryPaused(result);
  },
  onResumeGallery: () => {
    if (savedResumeTask) { resumeSavedTask(savedResumeTask); return; }
    const items = queue.getSelected();
    downloadSelected(items, Number(document.querySelector("#startNumber").value));
  },
  onRetryFailures: retryFailures,
  onOpenDirectory: openDirectory,
  onThumbnailSizeChange: (size) => window.tuxiaDesktop.setThumbnailSize(size),
  onWebpSaveModeChange: (mode) => setWebpSaveMode(mode)
});

document.querySelector("#homeBrandBtn").addEventListener("click", goHome);
document.querySelector("#pasteUrlBtn").addEventListener("click", async () => {
  const input = document.querySelector("#urlInput");
  input.focus();
  try { await window.tuxiaDesktop.pasteIntoFocusedInput(); }
  catch (error) { ui.showError(error?.message || "无法粘贴网址"); }
});

document.querySelector("#collectionRetryBtn").addEventListener("click", () => startCollection(document.querySelector("#urlInput").value));
document.querySelector("#collectionBrowserBtn").addEventListener("click", () => enterBrowserMode(pendingVerificationUrl||document.querySelector("#urlInput").value,{verification:!!pendingVerificationUrl}));

document.querySelector("#browserModeBtn").addEventListener("click", () => enterBrowserMode());
document.querySelector("#plainModeHeroBtn").addEventListener("click", () => startCollection(document.querySelector("#urlInput").value, { ordinary: true }));
document.querySelector("#plainModeResultsBtn").addEventListener("click", () => startCollection(currentSourceUrl, { ordinary: true }));
document.querySelector("#browserModeHeroBtn").addEventListener("click", () => enterBrowserMode(document.querySelector("#urlInput").value));
document.querySelector('#resumeSavedGalleryBtn').addEventListener('click', async () => {
  try {
    let info = ui.getDirectoryInfo(); if (!info.available) info = await chooseDirectory(); if (!info?.available) return;
    const result = await window.tuxiaDesktop.listGalleryDownloads();
    if (!result.ok) { showDownloadError(result); return; }
    if (!result.tasks.length) { ui.showError('当前保存目录没有未完成任务'); return; }
    const task = await chooseSavedTask(result.tasks); if (task) await resumeSavedTask(task);
  } catch (error) { ui.showError(error?.message || '无法读取任务'); }
});
window.tuxiaDesktop.getAppVersion().then((version) => { document.querySelector("#appVersion").textContent = `v${version}`; }).catch(() => {});

onBrowserState((state) => {
  browserUI.setState(state);
  if (state.url) currentSourceUrl = state.url;
});

onBrowserImageContext((context) => {
  const change = browserCaptures.toggle(context);
  if (change.action === "ignored") return;
  browserUI.renderSelection(browserCaptures.getAll());
  if (change.action === "added") browserResolver.schedule();
});

onBrowserSelectionResult((result) => {
  const changes = browserCaptures.addMany(result?.items);
  browserUI.renderSelection(browserCaptures.getAll());
  browserUI.showAssistMessage(changes.added.length
    ? `本次加入 ${changes.added.length} 张${changes.duplicates.length ? `，忽略重复 ${changes.duplicates.length} 张` : ""}`
    : "该区域没有新的可采集图片");
  if (changes.added.length) browserResolver.schedule();
});

onBrowserFullPageCapture((result) => {
  if(identifyingBrowserAlbum){if(result?.phase==='finished')browserPageScroll?.(result);return;}
  if (result?.phase === "started") {
    fullPageAddedKeys = new Set();
    return;
  }
  if (result?.phase === "batch") {
    const changes = browserCaptures.addMany(result.items);
    changes.added.forEach((item) => fullPageAddedKeys.add(item.captureKey));
    browserUI.renderSelection(browserCaptures.getAll());
    if (changes.added.length || changes.duplicates.length) browserResolver.schedule();
    return;
  }
  if (result?.phase === "finished") {
    browserCaptures.addMany(result.items);
    browserCaptures.reorderSubset((result.items || []).map((item) => item.srcURL).filter((key) => fullPageAddedKeys.has(key)));
    browserUI.renderSelection(browserCaptures.getAll());
    browserResolver.schedule();
  }
});

onBrowserAssistState((state) => browserUI.setAssistState(state));

onDownloadProgress((progress) => {
  if (!belongsToDownloadRequest(progress, activeDownloadRequestId)) return;
  if (progress.state === 'rate-limited') ui.blockRateLimitedImages(progress.rateLimitHost, progress.retryAt);
  if (progress.state === "gallery-thumbnail" || progress.state === "gallery-thumbnail-error") {
    ui.addGalleryThumbnail(progress); return;
  }
  if (progress.itemId) queue.setStatus(progress.itemId, progress.state, progress.error ?? null);
  ui.showProgress(progress);
});

onImageProbeProgress((progress) => {
  if (progress.requestId !== activeProbeRequestId) return;
  const updated = queue.applyProbeResult(progress.result);
  updated.forEach((item) => ui.updateImageCard(item));
  ui.refreshGalleryCandidateSummary();
  ui.setProbeProgress(progress.completed, progress.total);
});

getDownloadDirectory()
  .then((info) => ui.setDirectory(info))
  .catch(() => ui.setDirectory({ directory: null, available: false, nextNumber: 1 }));

window.tuxiaDesktop.getThumbnailSize()
  .then((size) => ui.setThumbnailSize(size))
  .catch(() => ui.setThumbnailSize("small"));

getWebpSaveMode()
  .then((mode) => ui.setWebpSaveMode(mode))
  .catch(() => ui.setWebpSaveMode("jpg"));

getScrollSettings()
  .then((settings) => browserUI.setScrollSettings(settings))
  .catch(() => browserUI.setScrollSettings({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 }));
