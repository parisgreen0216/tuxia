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
const cardMetaMarkup = (item) => `
  <div class="card-meta"><span>${escapeHtml(dimensionsText(item))}</span><span>${escapeHtml(item.format)}</span></div>
  <div class="card-flags">
    <span class="quality ${item.mayNotBeOriginal ? "uncertain" : ""}">${confidenceText(item)}</span>
    ${item.isSmall ? `<span class="small-image">小图</span>` : ""}
  </div>`;

export function createUI(queue) {
  const elements = {
    hero: $("#hero"), results: $("#results"), loading: $("#loading"),
    url: $("#urlInput"), start: $("#startBtn"), back: $("#backBtn"),
    download: $("#downloadBtn"), grid: $("#imageGrid"), title: $("#pageTitle"),
    stats: $("#statsText"), hint: $("#loadingHint"), chips: $("#formatChips"),
    chooseDirectory: $("#chooseDirectoryBtn"), saveDirectory: $("#saveDirectory"),
    confirmDirectory: $("#confirmDirectory"), selectedCount: $("#selectedCount"),
    automaticStart: $("#automaticStart"), startNumber: $("#startNumber"),
    progress: $("#downloadProgress"), progressText: $("#progressText"),
    progressDetail: $("#progressDetail"), complete: $("#downloadComplete"),
    completeSummary: $("#completeSummary"), failureList: $("#failureList"),
    openDirectory: $("#openDirectoryBtn"), retryFailures: $("#retryFailuresBtn"),
    closeComplete: $("#closeCompleteBtn")
  };

  let mode = "format";
  let format = "all";
  let handlers = {};
  let directoryInfo = { directory: null, available: false, nextNumber: 1 };
  let busy = false;
  let startNumberDirty = false;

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
    elements.chips.querySelectorAll(".chip").forEach((button) => {
      button.addEventListener("click", () => {
        format = button.dataset.format;
        render();
      });
    });
  }

  function render() {
    renderFormats();
    const visible = queue.filter({ format, mode });
    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 当前显示 ${visible.length} 张`;
    elements.grid.innerHTML = visible.length
      ? visible.map((item) => `
        <article class="card" data-id="${escapeHtml(item.id)}">
          <img class="thumb" loading="lazy" src="${escapeHtml(item.url)}" alt="${escapeHtml(item.alt || "网页图片")}">
          <div class="card-body">
            <input class="card-select" type="checkbox" data-id="${escapeHtml(item.id)}" ${item.selected ? "checked" : ""} ${busy ? "disabled" : ""}>
            <div class="card-index">#${formatNumber(item.order + 1)}</div>
            <div class="card-name" title="${escapeHtml(item.url)}">${escapeHtml(item.alt || item.url.split("/").pop() || "网页图片")}</div>
            ${cardMetaMarkup(item)}
          </div>
        </article>`).join("")
      : `<div class="empty">没有符合条件的图片</div>`;

    elements.grid.querySelectorAll(".thumb").forEach((image) => {
      image.addEventListener("error", () => { image.classList.add("load-error"); });
    });
    elements.grid.querySelectorAll(".card-select").forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        queue.setSelected(checkbox.dataset.id, checkbox.checked);
        updateDownloadSummary();
      });
    });
    updateDownloadSummary();
  }

  function updateImageCard(item) {
    const card = elements.grid.querySelector(`.card[data-id="${CSS.escape(item.id)}"]`);
    if (!card) return;
    const image = card.querySelector(".thumb");
    if (image.src !== item.url) image.src = item.url;
    const name = card.querySelector(".card-name");
    name.title = item.url;
    card.querySelectorAll(".card-meta, .card-flags").forEach((node) => node.remove());
    name.insertAdjacentHTML("afterend", cardMetaMarkup(item));
  }

  function setProbeProgress(completed, total) {
    if (!total || completed >= total) {
      elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 尺寸分析完成 ${completed || 0} / ${total || 0}`;
      return;
    }
    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 正在分析尺寸 ${completed} / ${total}`;
  }

  function setDirectory(info, resetStartNumber = true) {
    directoryInfo = info ?? { directory: null, available: false, nextNumber: 1 };
    const text = directoryInfo.directory || "尚未选择文件夹";
    elements.saveDirectory.textContent = text;
    elements.saveDirectory.title = text;
    elements.confirmDirectory.textContent = text;
    elements.confirmDirectory.title = text;
    elements.automaticStart.textContent = formatNumber(directoryInfo.nextNumber ?? 1);
    if (resetStartNumber || !startNumberDirty) {
      elements.startNumber.value = directoryInfo.nextNumber ?? 1;
      startNumberDirty = false;
    }
  }

  function setBusy(value) {
    busy = Boolean(value);
    elements.chooseDirectory.disabled = busy;
    elements.back.disabled = busy;
    elements.startNumber.disabled = busy;
    elements.grid.querySelectorAll(".card-select").forEach((checkbox) => { checkbox.disabled = busy; });
    updateDownloadSummary();
  }

  function showProgress(progress) {
    elements.complete.classList.add("hidden");
    elements.progress.classList.remove("hidden");
    elements.progressText.textContent = `正在下载 ${progress.completed} / ${progress.total}`;
    const stateLabels = { waiting: "等待中", downloading: "下载中", retrying: "正在重试", downloaded: "成功", failed: "最终失败" };
    elements.progressDetail.textContent = `${stateLabels[progress.state] || progress.state} · 成功 ${progress.success} · 失败 ${progress.failed}`;
  }

  function showComplete(result) {
    elements.progress.classList.add("hidden");
    elements.complete.classList.remove("hidden");
    const range = result.numberRange
      ? `${formatNumber(result.numberRange.start)}–${formatNumber(result.numberRange.end)}`
      : "无";
    elements.completeSummary.textContent = `成功：${result.successCount} 张\n失败：${result.failureCount} 张\n保存位置：${result.directory}\n编号范围：${range}`;
    if (result.failures.length) {
      const suffix = result.preserveGaps === true ? "下载失败，已保留空号" : "下载失败，未保留空号";
      elements.failureList.innerHTML = result.failures
        .map((item) => `${formatNumber(item.originalNumber)} ${suffix}：${escapeHtml(item.error || "未知错误")}`)
        .join("<br>");
      elements.failureList.classList.remove("hidden");
    } else {
      elements.failureList.classList.add("hidden");
      elements.failureList.innerHTML = "";
    }
    elements.retryFailures.classList.toggle("hidden", !(result.failureCount > 0 && result.preserveGaps === true));
  }

  function resetFilters() {
    mode = "format";
    format = "all";
    document.querySelectorAll(".tab").forEach((item) => {
      item.classList.toggle("active", item.dataset.mode === "format");
    });
  }

  function showHero() {
    elements.results.classList.add("hidden");
    elements.loading.classList.add("hidden");
    elements.hero.classList.remove("hidden");
  }
  function showLoading() {
    elements.hero.classList.add("hidden");
    elements.results.classList.add("hidden");
    elements.loading.classList.remove("hidden");
    elements.hint.textContent = "正在读取网页内容";
  }
  function showResults() {
    elements.hero.classList.add("hidden");
    elements.loading.classList.add("hidden");
    elements.results.classList.remove("hidden");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function bind(nextHandlers) {
    handlers = nextHandlers;
    elements.start.addEventListener("click", () => handlers.onStart(elements.url.value));
    elements.url.addEventListener("keydown", (event) => {
      if (event.key === "Enter") handlers.onStart(elements.url.value);
    });
    elements.back.addEventListener("click", showHero);
    elements.download.addEventListener("click", () => handlers.onDownload(queue.getSelected(), Number(elements.startNumber.value)));
    elements.startNumber.addEventListener("input", () => { startNumberDirty = true; });
    elements.chooseDirectory.addEventListener("click", () => handlers.onChooseDirectory());
    elements.openDirectory.addEventListener("click", () => handlers.onOpenDirectory());
    elements.retryFailures.addEventListener("click", () => handlers.onRetryFailures());
    elements.closeComplete.addEventListener("click", () => elements.complete.classList.add("hidden"));

    document.querySelectorAll(".example-btn").forEach((button) => {
      button.addEventListener("click", () => {
        elements.url.value = button.dataset.url;
        handlers.onStart(elements.url.value);
      });
    });
    document.querySelectorAll(".tab").forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
        button.classList.add("active");
        mode = button.dataset.mode;
        render();
      });
    });
  }

  return {
    bind, render, resetFilters, setDirectory, setBusy, showHero, showLoading, showResults,
    showProgress, showComplete, updateDownloadSummary, updateImageCard, setProbeProgress,
    getDirectoryInfo: () => directoryInfo,
    setTitle: (title) => { elements.title.textContent = title; },
    showError: (message) => window.alert(message),
    confirm: (message) => window.confirm(message)
  };
}
