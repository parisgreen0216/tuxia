import { PreviewState } from "./preview-state.js";

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[char]));
const formatNumber = (value) => String(value).padStart(3, "0");
const dimensionsText = (item) => item.width && item.height ? `${item.width} × ${item.height}` : "尺寸未知";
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

function cardMarkup(item, busy) {
  return `
    <article class="card" data-id="${escapeHtml(item.id)}" draggable="${busy ? "false" : "true"}">
      <span class="drag-handle" aria-hidden="true" title="拖动调整顺序">⠿</span>
      <label class="card-select-hit" data-id="${escapeHtml(item.id)}" title="保留或取消这张图片">
        <input class="card-select" type="checkbox" draggable="false" data-id="${escapeHtml(item.id)}" ${item.selected ? "checked" : ""} ${busy ? "disabled" : ""}>
      </label>
      <img class="thumb" loading="lazy" draggable="false" src="${escapeHtml(item.url)}" alt="${escapeHtml(item.alt || "网页图片")}">
      <div class="card-body">
        <div class="card-index">#${formatNumber(item.order + 1)}</div>
        <div class="card-name" title="${escapeHtml(item.url)}">${escapeHtml(item.alt || item.url.split("/").pop() || "网页图片")}</div>
        ${cardMetaMarkup(item)}
      </div>
    </article>`;
}

export function createUI(queue) {
  const elements = {
    hero: $("#hero"), results: $("#results"), loading: $("#loading"), url: $("#urlInput"),
    start: $("#startBtn"), back: $("#backBtn"), download: $("#downloadBtn"), grid: $("#imageGrid"),
    title: $("#pageTitle"), stats: $("#statsText"), hint: $("#loadingHint"), chips: $("#formatChips"),
    gallerySummary: $("#gallerySummary"), gallerySummaryText: $("#gallerySummaryText"), galleryCandidates: $("#galleryCandidates"), galleryWarnings: $("#galleryWarnings"),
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
  let handlers = {};
  let directoryInfo = { directory: null, available: false, nextNumber: 1 };
  let busy = false;
  let startNumberDirty = false;
  let draggedId = null;
  let dragArmedId = null;
  let selectionBrush = null;
  let suppressPreviewClick = false;

  function updateDownloadSummary() {
    const selected = queue.getSelected().length;
    elements.selectedCount.textContent = `${selected} 张`;
    elements.download.disabled = busy || selected === 0;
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
    const scrollTop = window.scrollY;
    renderFormats();
    const visible = queue.filter({ format, mode });
    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 当前显示 ${visible.length} 张`;
    elements.grid.innerHTML = visible.length ? visible.map((item) => cardMarkup(item, busy)).join("") : `<div class="empty">没有符合条件的图片</div>`;
    applyThumbnailSize(thumbnailSize, false);
    updateDownloadSummary();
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
    if (elements.previewImage.getAttribute("src") !== item.url) elements.previewImage.src = item.url;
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
    const visibleItems = queue.filter({ format, mode });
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
      wrapper.innerHTML = cardMarkup(item, busy);
      card = wrapper.firstElementChild;
      if (followingCard) elements.grid.insertBefore(card, followingCard); else elements.grid.append(card);
    }
    if (card) {
      const image = card.querySelector(".thumb");
      if (image.getAttribute("src") !== item.url) image.src = item.url;
      const name = card.querySelector(".card-name");
      name.title = item.url;
      card.querySelectorAll(".card-meta, .card-flags").forEach((node) => node.remove());
      name.insertAdjacentHTML("afterend", cardMetaMarkup(item));
    }
    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 当前显示 ${elements.grid.querySelectorAll(".card").length} 张`;
    updateWebpControls();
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
    directoryInfo = info ?? { directory: null, available: false, nextNumber: 1 };
    const text = directoryInfo.directory || "尚未选择文件夹";
    elements.saveDirectory.textContent = text; elements.saveDirectory.title = text;
    elements.confirmDirectory.textContent = text; elements.confirmDirectory.title = text;
    elements.automaticStart.textContent = formatNumber(directoryInfo.nextNumber ?? 1);
    if (resetStartNumber || !startNumberDirty) {
      elements.startNumber.value = directoryInfo.nextNumber ?? 1;
      startNumberDirty = false;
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
    const labels = { waiting: "等待中", downloading: "下载中", retrying: "正在重试", downloaded: "成功", failed: "最终失败" };
    elements.progressDetail.textContent = `${labels[progress.state] || progress.state} · 成功 ${progress.success} · 失败 ${progress.failed}`;
  }

  function showComplete(result) {
    elements.progress.classList.add("hidden"); elements.complete.classList.remove("hidden");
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
    mode = "format"; format = "all";
    document.querySelectorAll(".tab[data-mode]").forEach((item) => item.classList.toggle("active", item.dataset.mode === "format"));
  }

  function showHero() { elements.results.classList.add("hidden"); elements.loading.classList.add("hidden"); elements.hero.classList.remove("hidden"); }
  function showLoading() { elements.hero.classList.add("hidden"); elements.results.classList.add("hidden"); elements.loading.classList.remove("hidden"); elements.hint.textContent = "正在读取网页内容"; }
  function setGallerySummary(result) {
    elements.gallerySummary.classList.toggle("hidden", !result);
    if (!result) return;
    const pageCount = result.pages?.length ?? 1;
    const expected = result.expectedPageCount ?? pageCount;
    elements.gallerySummaryText.textContent = `${result.complete ? "已识别" : "部分识别"}：${pageCount}/${expected} 页 · ${result.images.length} 张图片${result.declaredImages ? ` · 网页标称 ${result.declaredImages} 张` : ""} · 正文判断${result.confidence === "high" ? "较可靠" : "需核对"}`;
    refreshGalleryCandidateSummary();
    const notes = [...(result.warnings || []), ...(result.failures || []).map((item) => `第 ${item.number} 页失败：${item.error}`)];
    elements.galleryWarnings.textContent = notes.join("；");
  }
  function refreshGalleryCandidateSummary() {
    if (elements.gallerySummary.classList.contains("hidden")) return;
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
  function showCollectionFailure(message) { elements.collectionFailureMessage.textContent = message; elements.collectionFailure.classList.remove("hidden"); }
  function hideCollectionFailure() { elements.collectionFailure.classList.add("hidden"); }

  function bind(nextHandlers) {
    handlers = nextHandlers;
    elements.start.addEventListener("click", () => handlers.onStart(elements.url.value));
    elements.url.addEventListener("keydown", (event) => { if (event.key === "Enter") handlers.onStart(elements.url.value); });
    elements.back.addEventListener("click", () => handlers.onHome?.() ?? showHero());
    elements.download.addEventListener("click", () => handlers.onDownload(queue.getSelected(), Number(elements.startNumber.value)));
    elements.startNumber.addEventListener("input", () => { startNumberDirty = true; });
    elements.chooseDirectory.addEventListener("click", () => handlers.onChooseDirectory());
    elements.openDirectory.addEventListener("click", () => handlers.onOpenDirectory());
    elements.retryFailures.addEventListener("click", () => handlers.onRetryFailures());
    elements.closeComplete.addEventListener("click", () => elements.complete.classList.add("hidden"));
    document.querySelectorAll(".example-btn").forEach((button) => button.addEventListener("click", () => { elements.url.value = button.dataset.url; handlers.onStart(elements.url.value); }));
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
      const dragHandle = event.target.closest(".drag-handle");
      dragArmedId = dragHandle?.closest(".card")?.dataset.id ?? null;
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
    bind, render, resetFilters, setDirectory, setBusy, showHero, showLoading, showResults, showProgress, showComplete,
    showCollectionFailure, hideCollectionFailure, setGallerySummary, refreshGalleryCandidateSummary, setLoadingHint: (value) => { elements.hint.textContent = value; },
    updateDownloadSummary, updateImageCard, setProbeProgress, setThumbnailSize: (value) => applyThumbnailSize(value, false),
    setWebpSaveMode: applyWebpSaveMode, getWebpSaveMode: () => webpSaveMode,
    getThumbnailSize: () => thumbnailSize, getDirectoryInfo: () => directoryInfo, isBusy: () => busy,
    setTitle: (title) => { elements.title.textContent = title; }, showError: (message) => window.alert(message),
    confirm: (message) => window.confirm(message)
  };
}
