import { collectImagesFromHtml } from "./collector.js";
import { collectGallery } from "./gallery-service.js";
import { createComicUI } from "./comic-ui.js";
import { createReaderUI } from "./reader-ui.js";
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
  startFolderDownload
} from "./downloader.js";
import { ImageQueue } from "./image-queue.js";
import { onImageProbeProgress, probeImageCandidates } from "./image-probe.js";
import { fetchPageHtml } from "./page-fetcher.js";
import { createUI } from "./ui.js";
import { normalizeUrl } from "./url-utils.js";

const queue = new ImageQueue();
const ui = createUI(queue);
let currentResult = null;
let activeProbeRequestId = null;
let currentSourceUrl = null;
let currentGalleryAnalysis = null;
let collectionGeneration = 0;
let screenBeforeBrowser = "hero";
const browserCaptures = new BrowserCaptureQueue();
let fullPageAddedKeys = new Set();
const browserResolver = new BrowserCaptureResolver(
  browserCaptures,
  (urls, requestId) => probeImageCandidates(urls, requestId),
  () => browserUI.renderSelection(browserCaptures.getAll())
);

const browserUI = createBrowserUI({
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

async function startCollection(rawUrl, { ordinary = false } = {}) {
  const generation = ++collectionGeneration;
  let targetUrl;
  try {
    targetUrl = normalizeUrl(rawUrl);
    currentSourceUrl = targetUrl;
  } catch (error) {
    ui.showError(error?.message || "请输入有效的网页地址");
    return;
  }

  ui.showLoading();
  ui.hideCollectionFailure();
  try {
    const page = await fetchPageHtml(targetUrl);
    if (generation !== collectionGeneration) return;
    currentSourceUrl = page.finalUrl;
    let result;
    if (ordinary) {
      result = collectImagesFromHtml(page.html, page.finalUrl);
      currentGalleryAnalysis = null;
    } else {
      try {
        const gallery = await collectGallery(page, {
          fetchPage: fetchPageHtml,
          onProgress: ({ current, total }) => ui.setLoadingHint(`正在核对分页 ${current} / ${total}`)
        });
        if (generation !== collectionGeneration) return;
        if (!gallery.images.length) throw new Error("没有可识别的正文图片");
        result = gallery;
        currentGalleryAnalysis = gallery;
      } catch (error) {
        result = collectImagesFromHtml(page.html, page.finalUrl);
        currentGalleryAnalysis = {
          ...result, pages: [{ number: 1, url: page.finalUrl, count: result.images.length }],
          expectedPageCount: 1, confidence: "uncertain", complete: false,
          warnings: [`套图自动识别未完成：${error?.message || "未知错误"}；已保留普通抓取候选供筛选`], failures: []
        };
      }
    }
    queue.replace(result.images);
    currentResult = null;
    ui.setTitle(result.title);
    ui.setGallerySummary(currentGalleryAnalysis);
    ui.resetFilters();
    ui.render();
    ui.showResults();
    startImageProbing();
  } catch (error) {
    if (generation !== collectionGeneration) return;
    ui.showHero();
    const message = error?.message || "收图失败";
    ui.showCollectionFailure(message);
  }
}

async function enterBrowserMode(rawUrl = currentSourceUrl) {
  let targetUrl = null;
  if (String(rawUrl ?? "").trim()) {
    try { targetUrl = normalizeUrl(rawUrl); }
    catch (error) { ui.showError(error?.message || "请输入有效的网页地址"); return; }
  }
  screenBeforeBrowser = document.querySelector("#results").classList.contains("hidden") ? "hero" : "results";
  browserCaptures.clear();
  browserUI.renderSelection([]);
  browserUI.show(targetUrl || "");
  const result = await openBrowserMode(targetUrl);
  if (!result.ok) browserUI.setState({ status: "failed", error: result.error?.message });
  else browserUI.setState(result);
}

async function finishBrowserCollection() {
  browserUI.setEnding(true);
  await stopBrowserCapture();
  await browserResolver.flush();
  const items = browserCaptures.getAll().map((item, order) => ({ ...item, order, selected: true }));
  await closeBrowserMode();
  browserUI.hide();
  queue.replace(items);
  currentResult = null;
  currentGalleryAnalysis = null;
  ui.setTitle("浏览器采集结果");
  ui.setGallerySummary(null);
  ui.resetFilters();
  ui.render();
  ui.showResults();
  browserCaptures.clear();
  browserUI.setEnding(false);
}

async function returnFromBrowser(home = false) {
  const count = browserCaptures.getAll().length;
  if (count && !ui.confirm(`当前已选择 ${count} 张图片，返回将放弃本次采集，是否继续？`)) return false;
  await stopBrowserCapture();
  await closeBrowserMode();
  browserCaptures.clear();
  browserUI.hide();
  if (home || screenBeforeBrowser !== "results") ui.showHero(); else ui.showResults();
  return true;
}

async function chooseDirectory() {
  try {
    const info = await chooseDownloadDirectory();
    if (!info.canceled) ui.setDirectory(info);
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
  if (currentGalleryAnalysis && !currentGalleryAnalysis.complete
    && !ui.confirm("套图识别结果不完整或与网页标称数量不符。当前只会下载列表中已选择的图片，是否继续？")) return;

  ui.setBusy(true);
  try {
    let directoryInfo = ui.getDirectoryInfo();
    if (!directoryInfo.available) {
      directoryInfo = await chooseDirectory();
      if (!directoryInfo?.available) return;
      startNumber = directoryInfo.nextNumber;
    }
    try {
      directoryInfo = await getDownloadDirectory();
      ui.setDirectory(directoryInfo, false);
    } catch (error) {
      ui.showError(error?.message || "无法检查保存目录");
      return;
    }
    if (directoryInfo.hasNonstandardFiles && !ui.confirm("当前目录中存在非标准命名文件，图匣将只根据纯数字文件计算起始编号，是否继续？")) return;

    let result = await startFolderDownload(items, startNumber);
    if (!result.ok) {
      showDownloadError(result);
      return;
    }

    if (result.failureCount > 0) {
      const preserveGaps = ui.confirm(`有 ${result.failureCount} 张图片最终下载失败，是否保留失败图片对应的编号空位？`);
      result = await resolveDownloadFailures(result.jobId, preserveGaps);
      if (!result.ok) {
        showDownloadError(result);
        return;
      }
    }

    currentResult = result;
    ui.showComplete(result);
    ui.setDirectory(await getDownloadDirectory());
  } catch (error) {
    ui.showError(error?.message || "下载失败");
  } finally {
    ui.setBusy(false);
  }
}

async function retryFailures() {
  if (!currentResult?.jobId) return;
  ui.setBusy(true);
  try {
    const result = await retryDownloadFailures(currentResult.jobId);
    if (!result.ok) {
      showDownloadError(result);
      return;
    }
    currentResult = result;
    ui.showComplete(result);
    ui.setDirectory(await getDownloadDirectory());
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

const comicUI = createComicUI();
const readerUI = createReaderUI();

async function goHome() {
  if (ui.isBusy() || comicUI.isRunning()) return;
  if (browserUI.isActive() && !await returnFromBrowser(true)) return;
  if (document.body.classList.contains("reader-active") && !await readerUI.goHome()) return;
  if (!document.querySelector("#comicWorkspace").classList.contains("hidden")) comicUI.goHome();
  ++collectionGeneration;
  ui.showHero();
  window.scrollTo(0, 0);
}

ui.bind({
  onStart: startCollection,
  onHome: goHome,
  onChooseDirectory: chooseDirectory,
  onDownload: downloadSelected,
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
document.querySelector("#collectionBrowserBtn").addEventListener("click", () => enterBrowserMode(document.querySelector("#urlInput").value));

document.querySelector("#browserModeBtn").addEventListener("click", () => enterBrowserMode());
document.querySelector("#plainModeHeroBtn").addEventListener("click", () => startCollection(document.querySelector("#urlInput").value, { ordinary: true }));
document.querySelector("#plainModeResultsBtn").addEventListener("click", () => startCollection(currentSourceUrl, { ordinary: true }));
document.querySelector("#browserModeHeroBtn").addEventListener("click", () => enterBrowserMode(document.querySelector("#urlInput").value));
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
