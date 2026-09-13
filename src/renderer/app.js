import { collectImagesFromUrl } from "./collector.js";
import {
  chooseDownloadDirectory,
  getDownloadDirectory,
  onDownloadProgress,
  openDownloadDirectory,
  resolveDownloadFailures,
  retryDownloadFailures,
  startFolderDownload
} from "./downloader.js";
import { ImageQueue } from "./image-queue.js";
import { onImageProbeProgress, probeImageCandidates } from "./image-probe.js";
import { createUI } from "./ui.js";
import { normalizeUrl } from "./url-utils.js";

const queue = new ImageQueue();
const ui = createUI(queue);
let currentResult = null;
let activeProbeRequestId = null;

async function startImageProbing() {
  const requestId = `probe-${Date.now()}`;
  const urls = queue.getCandidateUrls();
  activeProbeRequestId = requestId;
  ui.setProbeProgress(0, urls.length);
  try {
    const result = await probeImageCandidates(urls, requestId);
    if (activeProbeRequestId !== requestId || !result.ok || result.canceled) return;
    ui.setProbeProgress(result.results.length, urls.length);
  } catch {
    if (activeProbeRequestId === requestId) ui.setProbeProgress(0, urls.length);
  }
}

async function startCollection(rawUrl) {
  let targetUrl;
  try {
    targetUrl = normalizeUrl(rawUrl);
  } catch (error) {
    ui.showError(error?.message || "请输入有效的网页地址");
    return;
  }

  ui.showLoading();
  try {
    const result = await collectImagesFromUrl(targetUrl);
    queue.replace(result.images);
    currentResult = null;
    ui.setTitle(result.title);
    ui.resetFilters();
    ui.render();
    ui.showResults();
    startImageProbing();
  } catch (error) {
    ui.showHero();
    const message = error?.message || "收图失败";
    ui.showError(`${message}。部分网站会阻止跨域读取，请换一个页面试试。`);
  }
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

  if (directoryInfo.hasNonstandardFiles && !ui.confirm("当前目录中存在非标准命名文件，图匣将只根据纯数字文件计算起始编号，是否继续？")) {
    return;
  }

  ui.setBusy(true);
  try {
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

ui.bind({
  onStart: startCollection,
  onChooseDirectory: chooseDirectory,
  onDownload: downloadSelected,
  onRetryFailures: retryFailures,
  onOpenDirectory: openDirectory,
  onThumbnailSizeChange: (size) => window.tuxiaDesktop.setThumbnailSize(size)
});

onDownloadProgress((progress) => {
  if (progress.itemId) queue.setStatus(progress.itemId, progress.state, progress.error ?? null);
  ui.showProgress(progress);
});

onImageProbeProgress((progress) => {
  if (progress.requestId !== activeProbeRequestId) return;
  const updated = queue.applyProbeResult(progress.result);
  updated.forEach((item) => ui.updateImageCard(item));
  ui.setProbeProgress(progress.completed, progress.total);
});

getDownloadDirectory()
  .then((info) => ui.setDirectory(info))
  .catch(() => ui.setDirectory({ directory: null, available: false, nextNumber: 1 }));

window.tuxiaDesktop.getThumbnailSize()
  .then((size) => ui.setThumbnailSize(size))
  .catch(() => ui.setThumbnailSize("small"));
