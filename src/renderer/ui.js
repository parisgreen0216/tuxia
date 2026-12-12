import { PreviewState } from "./preview-state.js";
import { pixelClassification } from "./image-queue.js";

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[char]));
const formatNumber = (value) => String(value).padStart(3, "0");
const dimensionsText = (item) => pixelClassification(item, 0, 0) !== 'unknown' ? `${item.width} × ${item.height}` : "尺寸未知";
const confidenceText = (item) => {
  if (item.originalConfidence === "confirmed") return "明确大图";
  if (item.originalConfidence === "likely") return "当前最大候选";
  return "可能不是原图";
};
const confidenceClass = (item) => item.mayNotBeOriginal ? "uncertain" : item.originalConfidence;
const selectorId = (id) => globalThis.CSS?.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, "\\$&");

export const THUMBNAIL_SIZES = Object.freeze(["small", "medium", "large"]);
export function normalizeThumbnailSize(value) {
  return THUMBNAIL_SIZES.includes(value) ? value : "small";
}

export function imageStatusFlags(item) {
  return { small: Boolean(item.isSmall), uncertain: Boolean(item.mayNotBeOriginal), confidence: confidenceText(item) };
}

const cardMetaMarkup = (item) => `
  <div class="card-meta"><span>${escapeHtml(dimensionsText(item))}</span><span class="card-format">${escapeHtml(item.format)}</span></div>
  <div class="card-flags">
    <span class="quality ${confidenceClass(item)}">${confidenceText(item)}</span>
    ${item.isSmall ? `<span class="small-image">小图</span>` : ""}
  </div>`;

function cardMarkup(item, busy, imageUrl = item.url) {
  return `
    <article class="card" data-id="${escapeHtml(item.id)}" draggable="${busy ? "false" : "true"}">
      <span class="drag-handle" aria-hidden="true" title="拖动调整顺序">⠿</span>
      <label class="card-select-hit" data-id="${escapeHtml(item.id)}" title="保留或取消这张图片">
        <input class="card-select" type="checkbox" draggable="false" data-id="${escapeHtml(item.id)}" ${item.selected ? "checked" : ""} ${busy ? "disabled" : ""}>
      </label>
      <img class="thumb" loading="lazy" draggable="false" ${imageUrl ? `src="${escapeHtml(imageUrl)}"` : ''} alt="${escapeHtml(item.alt || "网页图片")}">
      <div class="card-body">
        <div class="card-index">#${formatNumber(item.order + 1)}</div>
        <div class="card-name" title="${escapeHtml(item.url)}">${escapeHtml(item.alt || item.url.split("/").pop() || "网页图片")}</div>
        ${cardMetaMarkup(item)}
        ${item.contentDuplicateLabel ? `<div class="content-duplicate">${escapeHtml(item.contentDuplicateLabel)}</div>` : ''}
      </div>
    </article>`;
}

export function createUI(queue) {
  const selectionSummaryListeners = new Set();
  const elements = {
    hero: $("#hero"), results: $("#results"), loading: $("#loading"), url: $("#urlInput"),
    pixelEnabled: $("#pixelEnabled"), pixelWidth: $("#pixelWidth"), pixelHeight: $("#pixelHeight"), pixelFilter: $("#pixelFilter"), pixelStats: $("#pixelStats"),
    start: $("#startBtn"), back: $("#backBtn"), download: $("#downloadBtn"), grid: $("#imageGrid"),
    title: $("#pageTitle"), stats: $("#statsText"), hint: $("#loadingHint"), chips: $("#formatChips"),
    gallerySummary: $("#gallerySummary"), gallerySummaryText: $("#gallerySummaryText"), galleryCandidates: $("#galleryCandidates"), galleryWarnings: $("#galleryWarnings"),
    galleryResume: $("#galleryResumeBtn"), galleryPause: $("#galleryPauseBtn"), galleryCancel: $("#galleryCancelBtn"),
    galleryRecent: $("#galleryRecent"), galleryRecentItems: $("#galleryRecentItems"),
    thumbnailSizes: $("#thumbnailSizes"), webpSaveModes: $("#webpSaveModes"), chooseDirectory: $("#chooseDirectoryBtn"), saveDirectory: $("#saveDirectory"),
    confirmDirectory: $("#confirmDirectory"), selectedCount: $("#selectedCount"), automaticStart: $("#automaticStart"),
    startNumber: $("#startNumber"), progress: $("#downloadProgress"), progressText: $("#progressText"),
    progressDetail: $("#progressDetail"), complete: $("#downloadComplete"), completeSummary: $("#completeSummary"),
    failureList: $("#failureList"), openDirectory: $("#openDirectoryBtn"), retryFailures: $("#retryFailuresBtn"),
    closeComplete: $("#closeCompleteBtn"), preview: $("#imagePreview"), previewImage: $("#previewImage"),
    previewSequence: $("#previewSequence"), previewDimensions: $("#previewDimensions"), previewFlags: $("#previewFlags"),
    previewZoom: $("#previewZoom"), previewSelection: $("#previewSelectionBtn"), previewPrevious: $("#previewPreviousBtn"),
    previewNext: $("#previewNextBtn"), previewClose: $("#previewCloseBtn"), previewStage: $("#previewStage"),
    collectionFailure: $("#collectionFailure"), collectionFailureMessage: $("#collectionFailureMessage")
  };

  const previewState = new PreviewState(queue);
  let mode = "format";
  let format = "all";
  let thumbnailSize = "small";
  let webpSaveMode = "jpg";
  let currentGallerySummary = null;
  let restoredGalleryTask = null;
  let handlers = {};
  let directoryInfo = { directory: null, available: false, nextNumber: 1 };
  let busy = false;
  let startNumberDirty = false;
  let startNumberFromTask = false;
  let draggedId = null;
  let dragArmedId = null;
  let selectionBrush = null;
  let suppressPreviewClick = false;
  const blockedHosts = new Map();
  const previewSources=new Map(),previewByUrl=new Map(),previewTargets=new Map();let sessionPreviews=false;
  function setPreviewSources(sources=[],browserSession=false){
    sessionPreviews=browserSession;previewSources.clear();previewByUrl.clear();previewTargets.clear();
    for(const item of sources){previewSources.set(JSON.stringify([item.url,item.sourcePage]),item.previewUrl);
      previewByUrl.set(item.url,previewByUrl.has(item.url)?null:item.previewUrl);previewTargets.set(item.previewUrl,item.url);}
  }
  function imageSource(url,sourcePage=null,size='small') {
    if(sessionPreviews){const target=previewSources.get(JSON.stringify([url,sourcePage]))||previewByUrl.get(url);return target?target+'?size='+size:'';}
    try { if ((blockedHosts.get(new URL(url).host) || 0) > Date.now()) return ''; } catch {}
    return url;
  }
  function blockRateLimitedImages(host, retryAt) {
    if (!host || !Number.isFinite(retryAt)) return;
    blockedHosts.set(host, retryAt);
    for (const image of document.querySelectorAll('img[src]')) {
      try { const raw=new URL(image.getAttribute('src'));if(raw.protocol==='tuxia-preview:')continue;if(raw.host===host)image.removeAttribute('src'); } catch {}
    }
  }

  function pixelState(item) {
    return pixelClassification(item, Math.max(0, Number(elements.pixelWidth.value) || 0), Math.max(0, Number(elements.pixelHeight.value) || 0));
  }
  function visibleByPixels(item) { return !elements.pixelEnabled.checked || pixelState(item) !== 'filtered'; }
  function getDownloadSelection() { return queue.getSelected().filter(item => (format === 'all' || item.format === format) && visibleByPixels(item)); }
  function updatePixelStats() {
    const items = queue.getAll(); const states = items.map(pixelState);
    elements.pixelStats.textContent = `候选 ${items.length} · 符合 ${states.filter(s => s === 'matched').length} · 过滤 ${states.filter(s => s === 'filtered').length} · 未知 ${states.filter(s => s === 'unknown').length} · 已选 ${getDownloadSelection().length}`;
  }

  function updateDownloadSummary() {
    const selected = getDownloadSelection().length;
    updatePixelStats();
    elements.selectedCount.textContent = `${selected} 张`;
    elements.download.disabled = busy || selected === 0;
    for (const listener of selectionSummaryListeners) listener();
  }

  function renderFormats() {
    const formats = [...new Set(queue.getAll().map((item) => item.format))].sort();
    elements.chips.innerHTML = [
      `<button class="chip ${format === "all" ? "active" : ""}" data-format="all">全部</button>`,
      ...formats.map((item) => `<button class="chip ${format === item ? "active" : ""}" data-format="${escapeHtml(item)}">${escapeHtml(item)}</button>`)
    ].join("");
    updateWebpControls();
  }

  function updateWebpControls() {
    const available = queue.getAll().some((item) => String(item.format).toLowerCase() === "webp");
    elements.webpSaveModes.querySelectorAll("[data-webp-save-mode]").forEach((button) => {
      button.disabled = busy || !available;
      button.classList.toggle("active", button.dataset.webpSaveMode === webpSaveMode);
    });
  }

  function applyWebpSaveMode(value) {
    webpSaveMode = value === "original" ? "original" : "jpg";
    updateWebpControls();
    return webpSaveMode;
  }

  function applyThumbnailSize(value, preserveScroll = true) {
    const nextSize = normalizeThumbnailSize(value);
    const scrollTop = window.scrollY;
    thumbnailSize = nextSize;
    elements.grid.dataset.thumbnailSize = nextSize;
    elements.thumbnailSizes.querySelectorAll("[data-thumbnail-size]").forEach((button) => {
      button.classList.toggle("active", button.dataset.thumbnailSize === nextSize);
    });
    if (preserveScroll) requestAnimationFrame(() => window.scrollTo({ top: scrollTop }));
    return nextSize;
  }

  function render({ preserveScroll = false } = {}) {
    queue.beforeRender?.(item => (format === 'all' || item.format === format) && visibleByPixels(item));
    const scrollTop = window.scrollY;
    renderFormats();
    const visible = queue.filter({ format, mode }).filter(visibleByPixels);
    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 当前显示 ${visible.length} 张`;
    elements.grid.innerHTML = visible.length ? visible.map((item) => cardMarkup(item, busy, imageSource(item.url,item.sourcePage))).join("") : `<div class="empty">${queue.getAll().length ? "没有符合条件的图片" : "没有识别到图片"}</div>`;
    applyThumbnailSize(thumbnailSize, false);
    updateDownloadSummary();
    refreshRestoredGalleryTask();
    if (preserveScroll) requestAnimationFrame(() => window.scrollTo({ top: scrollTop }));
  }

  function syncCardSelection(item) {
    const checkbox = elements.grid.querySelector(`.card[data-id="${selectorId(item.id)}"] .card-select`);
    if (checkbox) checkbox.checked = item.selected;
    updateDownloadSummary();
  }

  function applyBrushSelection(id) {
    if (!selectionBrush || selectionBrush.processed.has(id)) return;
    selectionBrush.processed.add(id);
    const item = queue.setSelected(id, selectionBrush.selected);
    if (!item) return;
    syncCardSelection(item);
    if (previewState.currentId === item.id) renderPreview();
  }

  function beginSelectionBrush(id) {
    if (busy) return;
    const item = queue.getById(id);
    if (!item) return;
    selectionBrush = { selected: !item.selected, processed: new Set() };
    suppressPreviewClick = true;
    elements.grid.querySelectorAll(".card").forEach((card) => { card.draggable = false; });
    applyBrushSelection(id);
  }

  function endSelectionBrush() {
    if (!selectionBrush) return;
    selectionBrush = null;
    elements.grid.querySelectorAll(".card").forEach((card) => { card.draggable = !busy; });
    setTimeout(() => { if (!selectionBrush && !draggedId) suppressPreviewClick = false; }, 0);
  }

  function renderPreview() {
    const item = previewState.current();
    if (!item) return;
    const { index, total } = previewState.position();
    elements.previewSequence.textContent = `#${formatNumber(item.order + 1)} · ${index + 1} / ${total}`;
    elements.previewDimensions.textContent = dimensionsText(item);
    const source=imageSource(item.url,item.sourcePage,'large');
    if(!source) elements.previewImage.removeAttribute('src');
    else if (elements.previewImage.getAttribute("src") !== source) elements.previewImage.src = source;
    elements.previewImage.alt = item.alt || "网页图片";
    elements.previewImage.style.transform = `scale(${previewState.scale})`;
    elements.previewZoom.textContent = `${Math.round(previewState.scale * 100)}%`;
    elements.previewSelection.textContent = item.selected ? "保留（已选）" : "已取消，点击保留";
    elements.previewSelection.classList.toggle("primary", item.selected);
    elements.previewSelection.classList.toggle("ghost", !item.selected);
    elements.previewFlags.innerHTML = `<span class="quality ${confidenceClass(item)}">${confidenceText(item)}</span>${item.isSmall ? `<span class="small-image">小图</span>` : ""}`;
    elements.previewPrevious.disabled = index <= 0;
    elements.previewNext.disabled = index < 0 || index >= total - 1;
  }

  function openPreview(id) {
    if (!previewState.open(id)) return;
    renderPreview();
    elements.preview.classList.remove("hidden");
    document.body.classList.add("preview-open");
    elements.previewClose.focus();
  }

  function closePreview() {
    previewState.close();
    elements.preview.classList.add("hidden");
    document.body.classList.remove("preview-open");
  }

  function navigatePreview(offset) {
    const item = offset < 0 ? previewState.previous() : previewState.next();
    if (item) renderPreview();
  }

  function clearDropIndicators() {
    elements.grid.querySelectorAll(".drop-before, .drop-after").forEach((card) => card.classList.remove("drop-before", "drop-after"));
  }

  function dropPlacement(card, event) {
    const rect = card.getBoundingClientRect();
    const verticalDistance = Math.abs(event.clientY - (rect.top + rect.height / 2));
    const horizontalDistance = Math.abs(event.clientX - (rect.left + rect.width / 2));
    return verticalDistance > horizontalDistance
      ? (event.clientY < rect.top + rect.height / 2 ? "before" : "after")
      : (event.clientX < rect.left + rect.width / 2 ? "before" : "after");
  }

  function updateImageCard(item) {
    let card = elements.grid.querySelector(`.card[data-id="${selectorId(item.id)}"]`);
    const visibleItems = queue.filter({ format, mode }).filter(visibleByPixels);
    const visibleIndex = visibleItems.findIndex((entry) => entry.id === item.id);
    if (card && visibleIndex < 0) {
      card.remove();
      card = null;
      if (!elements.grid.querySelector(".card")) elements.grid.innerHTML = `<div class="empty">没有符合条件的图片</div>`;
    } else if (!card && visibleIndex >= 0) {
      elements.grid.querySelector(".empty")?.remove();
      const followingItem = visibleItems.slice(visibleIndex + 1).find((entry) => elements.grid.querySelector(`.card[data-id="${selectorId(entry.id)}"]`));
      const followingCard = followingItem ? elements.grid.querySelector(`.card[data-id="${selectorId(followingItem.id)}"]`) : null;
      const wrapper = document.createElement("div");
      wrapper.innerHTML = cardMarkup(item, busy, imageSource(item.url,item.sourcePage));
      card = wrapper.firstElementChild;
      if (followingCard) elements.grid.insertBefore(card, followingCard); else elements.grid.append(card);
    }
    if (card) {
      const image = card.querySelector(".thumb");
      const source = imageSource(item.url,item.sourcePage);
      if (!source) image.removeAttribute('src'); else if (image.getAttribute("src") !== source) image.src = source;
      const name = card.querySelector(".card-name");
      name.title = item.url;
      card.querySelectorAll(".card-meta, .card-flags").forEach((node) => node.remove());
      name.insertAdjacentHTML("afterend", cardMetaMarkup(item));
    }
    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 当前显示 ${elements.grid.querySelectorAll(".card").length} 张`;
    updateWebpControls();
    updateDownloadSummary();
    if (previewState.currentId === item.id) renderPreview();
  }

  function setProbeProgress(completed, total) {
    if (!total || completed >= total) {
      elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 尺寸分析完成 ${completed || 0} / ${total || 0}`;
      renderFormats();
      return;
    }
    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 正在分析尺寸 ${completed} / ${total}`;
  }

  function setDirectory(info, resetStartNumber = true) {
    for(const [host,retryAt] of Object.entries(info.rateLimits||{}))blockRateLimitedImages(host,Number(retryAt));
    directoryInfo = info ?? { directory: null, available: false, nextNumber: 1 };
    const text = directoryInfo.directory || "尚未选择文件夹";
    elements.saveDirectory.textContent = text; elements.saveDirectory.title = text;
    elements.confirmDirectory.textContent = text; elements.confirmDirectory.title = text;
    elements.automaticStart.textContent = formatNumber(directoryInfo.nextNumber ?? 1);
    if (resetStartNumber || !startNumberDirty) {
      elements.startNumber.value = directoryInfo.nextNumber ?? 1;
      startNumberDirty = false;
      startNumberFromTask = false;
    }
  }

  function setBusy(value) {
    busy = Boolean(value);
    elements.chooseDirectory.disabled = busy; elements.back.disabled = busy; elements.startNumber.disabled = busy;
    elements.grid.querySelectorAll(".card").forEach((card) => { card.draggable = !busy; });
    elements.grid.querySelectorAll(".card-select").forEach((checkbox) => { checkbox.disabled = busy; });
    updateWebpControls();
    updateDownloadSummary();
  }

  function showProgress(progress) {
    elements.complete.classList.add("hidden"); elements.progress.classList.remove("hidden");
    elements.progressText.textContent = `正在下载 ${progress.completed} / ${progress.total}`;
    const labels = { waiting: "等待中", downloading: "下载中", retrying: "正在重试", validating: "正在校验", 'gallery-verified': "已校验保存", 'rate-limited': "网站请求过于频繁，已暂停下载", downloaded: "成功", failed: "最终失败" };
    elements.progressDetail.textContent = `${labels[progress.state] || progress.state} · 成功 ${progress.success} · 失败 ${progress.failed}`;
    if(restoredGalleryTask&&Number.isFinite(progress.success)){
      restoredGalleryTask={...restoredGalleryTask,successCount:progress.success,failureCount:progress.failed??0,status:'running'};
      refreshRestoredGalleryTask();
    }
  }

  function showComplete(result) {
    elements.progress.classList.add("hidden"); elements.complete.classList.remove("hidden");
    elements.galleryPause.classList.add("hidden");
    const total = result.total ?? (result.successCount + result.failureCount);
    elements.complete.querySelector("h3").textContent = result.failureCount > 0 || (result.galleryTask && result.status !== "complete")
      ? `部分完成：${result.successCount}/${total}张` : "下载完成";
    const range = result.numberRange ? `${formatNumber(result.numberRange.start)}–${formatNumber(result.numberRange.end)}` : "无";
    const animationNotice = result.dynamicWebpPreservedCount ? `\n动态WebP已保留原格式：${result.dynamicWebpPreservedCount} 张` : "";
    elements.completeSummary.textContent = `成功：${result.successCount} 张\n失败：${result.failureCount} 张\n保存位置：${result.directory}\n编号范围：${range}${animationNotice}`;
    if (result.failures.length) {
      const suffix = result.preserveGaps === true ? "下载失败，已保留空号" : "下载失败，未保留空号";
      elements.failureList.innerHTML = result.failures.map((item) => `${formatNumber(item.originalNumber)} ${suffix}：${escapeHtml(item.error || "未知错误")}`).join("<br>");
      elements.failureList.classList.remove("hidden");
    } else { elements.failureList.classList.add("hidden"); elements.failureList.innerHTML = ""; }
    elements.retryFailures.classList.toggle("hidden", !(result.failureCount > 0 && result.preserveGaps === true));
  }

  function resetFilters() {
    if(startNumberFromTask){startNumberDirty=false;startNumberFromTask=false;elements.startNumber.value=directoryInfo.nextNumber??1;}
    mode = "format"; format = "all";
    document.querySelectorAll(".tab[data-mode]").forEach((item) => item.classList.toggle("active", item.dataset.mode === "format"));
  }

  function showHero() { elements.results.classList.add("hidden"); elements.loading.classList.add("hidden"); elements.hero.classList.remove("hidden"); }
  function clearDownloadResult() {
    restoredGalleryTask=null;
    elements.progress.classList.add("hidden");
    elements.complete.classList.add("hidden");
    elements.failureList.classList.add("hidden");
    elements.failureList.textContent = "";
    elements.retryFailures.classList.add("hidden");
    clearGalleryThumbnails();
  }
  function showLoading() { elements.hero.classList.add("hidden"); elements.results.classList.add("hidden"); elements.loading.classList.remove("hidden"); elements.hint.textContent = "正在读取网页内容"; }
  function setGallerySummary(result) {
    restoredGalleryTask=null;
    currentGallerySummary = result;
    elements.gallerySummary.classList.toggle("hidden", !result);
    elements.galleryResume.classList.add("hidden");
    if (!result) return;
    const pageCount = result.pages?.length ?? 1;
    const expected = result.expectedPageCount ?? pageCount;
    const pageCounts = pageCount > 1 ? `（各页 ${result.pages.map((page) => page.count).join("＋")} 张）` : "";
    elements.gallerySummaryText.textContent = `${result.complete ? "已识别" : "部分识别"}：${pageCount}/${expected} 页 · ${result.images.length} 张图片${pageCounts}${result.declaredImages ? ` · 网页标称 ${result.declaredImages} 张` : ""} · 正文判断${result.confidence === "high" ? "较可靠" : "需核对"}`;
    if(result.pageStates){const success=result.pageStates.filter(p=>p.status==='success').length,failed=result.pageStates.filter(p=>p.status==='failed').length,ignored=result.pageStates.filter(p=>p.status==='ignored').length,pending=result.pageStates.filter(p=>p.status==='pending').length,unknown=result.undiscoveredPageCount??Math.max(0,expected-result.pageStates.length);const reason={'browser-verification':'需要网站验证','rate-limited':'网站限流等待','safety-blocked':'安全检查未通过','user-cancelled':'用户已取消','single-page-complete':'本页操作完成，整套尚未完成','undiscovered-links':'队列已处理，仍缺真实分页链接','failed-pages':'仍有失败页待处理'}[result.stopReason];elements.gallerySummaryText.textContent=(result.status==='paused'?'采集已暂停':result.status==='cancelled'?'采集已取消':result.complete?'采集完成':'部分完成')+' · 当前第'+result.currentPage+'页 | 已成功'+success+'/'+expected+'页 | 失败'+failed+'页 | 已知待处理'+pending+'页 | 未发现链接'+unknown+'页 | 已忽略'+ignored+'页 · 已识别'+result.images.length+'张'+(reason?' · '+reason:'');}
    refreshGalleryCandidateSummary();
    const failures = result.failures || [];
    const notes = [...(result.warnings || []).slice(0,5), ...failures.slice(0, 5).map((item) =>
      Number.isInteger(item.number)?`第 ${item.number} ${item.url?.includes("photoShow") ? "张详情" : "页"}失败：${item.error}`:item.error),...(result.undiscoveredPageCount?[`${result.undiscoveredPageCount} 个分页尚未发现真实导航链接，整套采集尚未完整`]:[])];
    if((result.warnings||[]).length>5)notes.push('另有 '+(result.warnings.length-5)+' 项采集提示');
    if (failures.length > 5) notes.push(`另有 ${failures.length - 5} 项失败，暂不能认定整套完整`);
    elements.galleryWarnings.textContent = notes.join("；");
  }
  function refreshRestoredGalleryTask() {
    if(!restoredGalleryTask)return;
    const {total,successCount=0,failureCount=0,status}=restoredGalleryTask;
    const label={complete:'下载完成',partial:'部分完成',paused:'下载已暂停',cancelled:'下载已取消',running:'正在下载'}[status]||'下载任务';
    elements.stats.textContent=`任务共 ${total} 张 · 已保存 ${successCount}/${total} 张 · 未完成 ${Math.max(0,total-successCount)} 张`;
    elements.gallerySummary.classList.remove('hidden');
    elements.gallerySummaryText.textContent=`${label}：已保存 ${successCount}/${total} 张 · 失败 ${failureCount} 张`;
    elements.galleryCandidates.textContent='';elements.galleryWarnings.textContent='';
    if(!queue.getAll().length)elements.grid.innerHTML='<div class="empty">当前显示已建立的下载任务，可查看最近成功保存的图片或打开保存文件夹。</div>';
  }
  function setRestoredGalleryTask(task) {restoredGalleryTask=task;setGalleryTaskStatus(task);}
  function setGalleryTaskStatus(task) {
    if(restoredGalleryTask&&task&&(restoredGalleryTask.taskId||restoredGalleryTask.id)&&(task.taskId||task.id)===(restoredGalleryTask.taskId||restoredGalleryTask.id)){
      restoredGalleryTask={...restoredGalleryTask,...task};refreshRestoredGalleryTask();
    }
    elements.galleryResume.classList.toggle("hidden", !task || task.status === "complete");
    if (task && task.status !== "complete") {
      elements.galleryResume.textContent = `继续相册下载（已完成 ${task.successCount}/${task.total}）`;
      elements.startNumber.value = task.numberRange.start;
      startNumberDirty = true;
      startNumberFromTask = true;
    }
  }
  function setGalleryRunning(running) {
    elements.galleryPause.classList.toggle("hidden", !running);
    elements.galleryCancel.classList.toggle("hidden", !running);
  }
  function addGalleryThumbnail(progress) {
    if (!progress.filename || !/^\d+\.(?:jpe?g|png|webp|gif|bmp|tiff?|avif|svg|ico)$/i.test(progress.filename)) return;
    const existing = [...elements.galleryRecentItems.children].find(item => item.dataset.filename === progress.filename);
    if (existing) existing.remove();
    const figure = document.createElement("figure"); figure.dataset.filename = progress.filename;
    if (progress.imageUrl?.startsWith("data:image/jpeg;base64,")) {
      const img = document.createElement("img"); img.src = progress.imageUrl; img.alt = progress.filename; figure.append(img);
    } else { const note = document.createElement("div"); note.textContent = "缩略图不可用"; figure.append(note); }
    const caption = document.createElement("figcaption"); caption.textContent = progress.filename; figure.append(caption);
    elements.galleryRecentItems.prepend(figure);
    while (elements.galleryRecentItems.children.length > 6) elements.galleryRecentItems.lastElementChild.remove();
    elements.galleryRecent.classList.remove("hidden");
  }
  function clearGalleryThumbnails() {
    elements.galleryRecentItems.replaceChildren(); elements.galleryRecent.classList.add("hidden");
  }
  function showGalleryPaused(result) {
    if (result.pauseReason === 'rate-limited') blockRateLimitedImages(result.rateLimitHost, result.retryAt);
    elements.progress.classList.remove("hidden");
    elements.gallerySummary.classList.remove("hidden");
    elements.gallerySummaryText.textContent = `下载任务：已保存 ${result.successCount}/${result.total} 张`;
    elements.galleryPause.classList.add("hidden");
    elements.galleryCancel.classList.toggle("hidden", result.status === "cancelled");
    elements.progressText.textContent = result.pauseReason === 'browser-verification' ? `网站需要重新验证，下载已暂停 · ${result.successCount}/${result.total}张；请在浏览器模式完成验证后继续` : result.pauseReason === "rate-limited" ? "网站请求过于频繁，已暂停下载" : `${result.status === "cancelled" ? "已取消" : "已暂停"} ${result.successCount} / ${result.total}`;
    elements.progressDetail.textContent = result.retryAt && Date.now() < result.retryAt ? `可在 ${new Date(result.retryAt).toLocaleString()} 后手动继续；已保存文件会保留。` : "可点击继续未完成的相册下载；关闭软件后重新输入网址也可恢复。";
    setGalleryTaskStatus(result);
  }
  function refreshGalleryCandidateSummary() {
    if (elements.gallerySummary.classList.contains("hidden")) return;
    if (currentGallerySummary?.requiresVerifiedDetails) {
      elements.galleryCandidates.textContent = `已从 ${currentGallerySummary.detailPages} 张图片详情页取得公开大图；实际像素尺寸在下载后核验，不能保证网站没有隐藏的更大版本。`;
      return;
    }
    const entries = queue.getAll();
    const comparable = entries.filter((item) => item.candidates.length > 1).length;
    const verifiedLarger = entries.filter((item) => {
      const measured = item.candidates.filter((candidate) => candidate.probeStatus === "resolved" && candidate.actualWidth && candidate.actualHeight);
      return measured.length > 1 && measured.some((candidate) => candidate.url === item.url)
        && measured.some((candidate) => candidate.url !== item.url && candidate.actualWidth * candidate.actualHeight < item.width * item.height);
    }).length;
    const pending = entries.reduce((sum, item) => sum + item.candidates.filter((candidate) => ["pending", "probing"].includes(candidate.probeStatus)).length, 0);
    elements.galleryCandidates.textContent = `较大图片候选：${comparable} 张可比较，${verifiedLarger} 张已验证选用较大版本${pending ? `，${pending} 个地址待探测` : ""}。未发现更大候选不代表已取得最高分辨率原件。`;
  }
  function showResults() { elements.hero.classList.add("hidden"); elements.loading.classList.add("hidden"); elements.results.classList.remove("hidden"); window.scrollTo({ top: 0, behavior: "smooth" }); }
  function showCollectionFailure(error) {
    const verification = error?.code === "browser-verification";
    const forbidden = error?.code === "http-forbidden";
    elements.collectionFailure.querySelector("strong").textContent = verification ? "需要网站验证" : forbidden ? "普通抓取被网站拒绝" : "网页读取失败";
    elements.collectionFailure.querySelector("#collectionBrowserBtn").textContent = verification ? "前往验证" : forbidden ? "打开浏览器查看网页" : "使用浏览器模式";
    elements.collectionFailureMessage.textContent = verification
      ? "请点击“前往验证”，在内置浏览器中亲自完成网站要求的验证，再点击“返回并继续”。网站仍要求验证或限制访问时，采集不会继续。"
      : forbidden ? "网站拒绝了普通抓取（HTTP 403）。请打开浏览器查看网页，确认是否需要验证或存在访问限制；能看到相册后再点击“识别整套”。"
        : error?.message || String(error || "页面读取失败");
    const details = elements.collectionFailure.querySelector("#collectionFailureDetails");
    const phaseLabel = { request: "连接及响应头", headers: "响应状态检查", body: "网页正文读取" }[error?.phase];
    details.textContent = [error?.message, error?.code, error?.status && `HTTP ${error.status}`, phaseLabel && `阶段：${phaseLabel}`, Number.isFinite(error?.durationMs) && `耗时 ${(error.durationMs / 1000).toFixed(1)} 秒`].filter(Boolean).join(" · ") || "暂无更多诊断信息";
    elements.collectionFailure.classList.remove("hidden");
  }
  function hideCollectionFailure() { elements.collectionFailure.classList.add("hidden"); }

  function bind(nextHandlers) {
    handlers = nextHandlers;
    elements.start.addEventListener("click", () => handlers.onStart(elements.url.value));
    elements.url.addEventListener("keydown", (event) => { if (event.key === "Enter") handlers.onStart(elements.url.value); });
    elements.back.addEventListener("click", () => handlers.onHome?.() ?? showHero());
    elements.download.addEventListener("click", () => handlers.onDownload(getDownloadSelection(), Number(elements.startNumber.value)));
    for (const input of [elements.pixelEnabled, elements.pixelWidth, elements.pixelHeight]) input.addEventListener('input', () => render({ preserveScroll: true }));
    elements.pixelFilter.addEventListener('click', event => { const button = event.target.closest('[data-pixel]'); if (!button) return; if (button.dataset.pixel === 'none') elements.pixelEnabled.checked = false; else { elements.pixelWidth.value = button.dataset.pixel; elements.pixelHeight.value = button.dataset.pixel; elements.pixelEnabled.checked = true; } render({ preserveScroll: true }); });
    elements.startNumber.addEventListener("input", () => { startNumberDirty = true; startNumberFromTask = false; });
    elements.chooseDirectory.addEventListener("click", () => handlers.onChooseDirectory());
    elements.openDirectory.addEventListener("click", () => handlers.onOpenDirectory());
    elements.retryFailures.addEventListener("click", () => handlers.onRetryFailures());
    elements.galleryPause.addEventListener("click", () => handlers.onPauseGallery?.());
    elements.galleryCancel.addEventListener("click", () => handlers.onCancelGallery?.());
    elements.galleryResume.addEventListener("click", () => handlers.onResumeGallery?.());
    elements.closeComplete.addEventListener("click", () => elements.complete.classList.add("hidden"));
    document.querySelectorAll(".tab[data-mode]").forEach((button) => button.addEventListener("click", () => {
      document.querySelectorAll(".tab[data-mode]").forEach((item) => item.classList.remove("active"));
      button.classList.add("active"); mode = button.dataset.mode; render();
    }));
    elements.chips.addEventListener("click", (event) => {
      const button = event.target.closest("[data-format]");
      if (!button) return;
      format = button.dataset.format; render();
    });
    elements.thumbnailSizes.addEventListener("click", (event) => {
      const button = event.target.closest("[data-thumbnail-size]");
      if (!button) return;
      const size = applyThumbnailSize(button.dataset.thumbnailSize);
      handlers.onThumbnailSizeChange?.(size);
    });
    elements.webpSaveModes.addEventListener("click", async (event) => {
      const button = event.target.closest("[data-webp-save-mode]");
      if (!button || button.disabled) return;
      const previous = webpSaveMode;
      applyWebpSaveMode(button.dataset.webpSaveMode);
      try {
        const saved = await handlers.onWebpSaveModeChange?.(webpSaveMode);
        if (saved) applyWebpSaveMode(saved);
      } catch (error) {
        applyWebpSaveMode(previous);
        window.alert(error?.message || "无法保存WEBP处理设置");
      }
    });

    elements.grid.addEventListener("error", (event) => { if (event.target.matches(".thumb")) event.target.classList.add("load-error"); }, true);
    elements.grid.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || busy) return;
      const selectionHit = event.target.closest(".card-select-hit");
      if (selectionHit) {
        event.preventDefault();
        dragArmedId = null;
        beginSelectionBrush(selectionHit.dataset.id);
        return;
      }
      dragArmedId = event.target.closest(".card")?.dataset.id ?? null;
    });
    elements.grid.addEventListener("mouseover", (event) => {
      if (!selectionBrush) return;
      const card = event.target.closest(".card");
      if (card) applyBrushSelection(card.dataset.id);
    });
    elements.grid.addEventListener("click", (event) => {
      if (event.target.closest(".card-select-hit")) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (!event.target.matches(".thumb") || suppressPreviewClick) return;
      const card = event.target.closest(".card");
      if (card) openPreview(card.dataset.id);
    });
    elements.grid.addEventListener("dragstart", (event) => {
      const card = event.target.closest(".card");
      if (!card || busy || selectionBrush || dragArmedId !== card.dataset.id) { event.preventDefault(); return; }
      draggedId = card.dataset.id; suppressPreviewClick = true; card.classList.add("dragging");
      event.dataTransfer.effectAllowed = "move"; event.dataTransfer.setData("text/plain", draggedId);
    });
    elements.grid.addEventListener("dragover", (event) => {
      const card = event.target.closest(".card");
      if (!card || !draggedId || card.dataset.id === draggedId) return;
      event.preventDefault(); clearDropIndicators();
      card.classList.add(dropPlacement(card, event) === "before" ? "drop-before" : "drop-after");
      event.dataTransfer.dropEffect = "move";
    });
    elements.grid.addEventListener("drop", (event) => {
      const card = event.target.closest(".card");
      if (!card || !draggedId || card.dataset.id === draggedId) return;
      event.preventDefault();
      const placement = card.classList.contains("drop-after") ? "after" : "before";
      if (queue.moveById(draggedId, card.dataset.id, placement)) render({ preserveScroll: true });
      clearDropIndicators();
    });
    elements.grid.addEventListener("dragend", () => {
      elements.grid.querySelector(".dragging")?.classList.remove("dragging"); clearDropIndicators(); draggedId = null; dragArmedId = null;
      setTimeout(() => { if (!selectionBrush && !draggedId) suppressPreviewClick = false; }, 0);
    });

    document.addEventListener("mouseup", () => { endSelectionBrush(); dragArmedId = null; });
    window.addEventListener("blur", () => { endSelectionBrush(); dragArmedId = null; });

    elements.previewClose.addEventListener("click", closePreview);
    elements.preview.querySelector("[data-preview-close]").addEventListener("click", closePreview);
    elements.previewPrevious.addEventListener("click", () => navigatePreview(-1));
    elements.previewNext.addEventListener("click", () => navigatePreview(1));
    elements.previewSelection.addEventListener("click", () => {
      const item = previewState.current();
      if (!item) return;
      previewState.setSelected(!item.selected); syncCardSelection(item); renderPreview();
    });
    elements.previewStage.addEventListener("wheel", (event) => {
      event.preventDefault(); previewState.zoom(event.deltaY < 0 ? 1 : -1);
      elements.previewImage.style.transform = `scale(${previewState.scale})`;
      elements.previewZoom.textContent = `${Math.round(previewState.scale * 100)}%`;
    }, { passive: false });
    document.addEventListener("keydown", (event) => {
      if (!previewState.isOpen) return;
      const action = previewState.handleKey(event.key);
      if (!action) return;
      event.preventDefault();
      if (action === "close") closePreview(); else renderPreview();
    });
  }

  return {
    bind, render, getDownloadSelection, blockRateLimitedImages, resetFilters, setDirectory, setBusy, showHero, showLoading, showResults, showProgress, showComplete, clearDownloadResult, addGalleryThumbnail, clearGalleryThumbnails,
    setGalleryTaskStatus, setRestoredGalleryTask, setGalleryRunning, showGalleryPaused,
    showCollectionFailure, hideCollectionFailure, setGallerySummary, refreshGalleryCandidateSummary, setLoadingHint: (value) => { elements.hint.textContent = value; },
    updateDownloadSummary, updateImageCard, setProbeProgress, setThumbnailSize: (value) => applyThumbnailSize(value, false),
    onSelectionSummary: listener => { selectionSummaryListeners.add(listener); return () => selectionSummaryListeners.delete(listener); },
    setWebpSaveMode: applyWebpSaveMode, getWebpSaveMode: () => webpSaveMode,
    getThumbnailSize: () => thumbnailSize, getDirectoryInfo: () => directoryInfo, isBusy: () => busy,
    imageSource,setPreviewSources,openPreview,
    previewState:state=>{if(state.previewUrl&&!previewTargets.has(state.previewUrl))return;if(state.code==='rate-limited'){try{blockRateLimitedImages(new URL(state.url).host,state.retryAt);}catch{}}for(const item of queue.getAll().filter(i=>i.url===state.url)){const image=elements.grid.querySelector(`.card[data-id="${selectorId(item.id)}"] .thumb`);if(image){image.title=state.message;image.alt=state.message;}}},
    getEligibleCandidates: () => queue.getAll().filter(item => (format === 'all' || item.format === format) && visibleByPixels(item)),
    setTitle: (title) => { elements.title.textContent = title; }, showError: (message) => window.alert(message),
    confirm: (message) => window.confirm(message)
  };
}
