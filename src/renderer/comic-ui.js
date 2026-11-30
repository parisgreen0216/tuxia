import {
  identifyComic, chooseComicDirectory, prepareComic, startComicBook,
  resumeComicBook, verifyComicBook, pauseComicDownload, openComicOutput, onComicProgress,
  getComicThumbnail, openComicChapterFolder, getComicOutcome
} from "./comic-api.js";

export function createComicUI({ onInspect = () => {} } = {}) {
  const el = (id) => document.getElementById(id);
  let catalog = null;
  let directory = null;
  let existingTask = null;
  let running = false;
  let latestProgress = null;
  let progressTimer = null;
  let currentNetworkPage = null;
  const shownPages = new Set();
  const selected = new Set();
  const message = (value) => { el("comicProgress").textContent = value; };
  const check = (result) => {
    if (!result?.ok) throw new Error(result?.error?.message || "漫画任务操作失败");
    return result;
  };
  const showError = (error) => message(`操作失败：${error?.message || error}`);
  const syncRangeFromSelection = () => {
    const orders = [...selected].sort((a, b) => a - b);
    el("comicStartOrder").value = orders.length ? String(orders[0] + 1) : "";
    el("comicEndOrder").value = orders.length ? String(orders.at(-1) + 1) : "";
  };
  const updateControls = () => {
    el("comicStartBtn").disabled = running || !catalog || !directory || selected.size === 0;
    el("comicIdentifyBtn").disabled = running;
    el("comicChooseBtn").disabled = running;
    el("comicSelectAllBtn").disabled = running || !catalog;
    el("comicClearSelectionBtn").disabled = running || !catalog;
    el("comicPauseBtn").classList.toggle("hidden", !running);
    el("comicResumeBtn").classList.toggle("hidden", running || !existingTask || existingTask.status === "complete");
    el("comicVerifyBtn").classList.toggle("hidden", running || !existingTask);
    el("comicRetryBtn").classList.toggle("hidden", running || !existingTask || !existingTask.incompleteCount);
    el("comicInspectBtn").classList.toggle("hidden", !existingTask);
    el("comicInspectBtn").disabled = running;
    el("comicOpenBtn").classList.toggle("hidden", !existingTask);
    el("comicReturnBtn").disabled = running;
    el("comicSelectedCount").textContent = `已选 ${selected.size} 章`;
  };
  const renderChapters = () => {
    const list = el("comicChapterList");
    list.replaceChildren();
    for (const chapter of catalog.chapters) {
      const label = document.createElement("label");
      const input = document.createElement("input");
      input.type = "checkbox";
      input.checked = selected.has(chapter.order);
      input.addEventListener("change", () => {
        if (input.checked) selected.add(chapter.order); else selected.delete(chapter.order);
        syncRangeFromSelection();
        updateControls();
      });
      label.append(input, document.createTextNode(`${String(chapter.order + 1).padStart(3, "0")} · ${chapter.name}`));
      list.append(label);
    }
    updateControls();
  };
  const showTask = (task) => {
    existingTask = task;
    el("comicInspectBtn").textContent = task?.incompleteCount > 0 ? "处理未完成章节" : "检查章节文件";
    if (task) {
      el("comicExisting").classList.remove("hidden");
      el("comicExisting").textContent = `已有任务：${task.workTitle} · 已完成 ${task.completeCount}/${task.selectedCount} 章 · ${task.status}`;
      el("comicUrl").value = task.catalogUrl;
    } else el("comicExisting").classList.add("hidden");
    updateControls();
    if (task?.chapters) renderLive(task);
  };
  const renderLive = (task) => {
    if (!Array.isArray(task?.chapters)) return;
    const live = el("comicLive"); live.classList.remove("hidden");
    el("comicLiveTitle").textContent = task.workTitle || catalog?.workTitle || "漫画下载";
    el("comicLiveCounts").textContent = `共 ${task.selectedCount} 话 · 完整 ${task.completeCount} · 不完整 ${task.incompleteCount} · 已处理 ${task.completeCount + task.incompleteCount}`;
    const current = task.currentChapter;
    el("comicLiveCurrent").textContent = current
      ? `当前：第${String(current.order + 1).padStart(3, "0")}話 · ${current.name} · 已保存 ${current.successCount}/${current.expectedPageCount || current.discoveredPageCount || "?"} 张${currentNetworkPage ? ` · 正在处理第${String(currentNetworkPage).padStart(3, "0")}页` : ""}`
      : task.status === "complete" ? "所有所选章节已处理完成" : "等待下一章或任务已结束";
    el("comicOverallBar").max = Math.max(1, task.selectedCount); el("comicOverallBar").value = task.completeCount + task.incompleteCount;
    el("comicChapterBar").max = Math.max(1, current?.expectedPageCount || current?.discoveredPageCount || 1);
    el("comicChapterBar").value = current?.successCount || 0;
    const list = el("comicLiveChapters");
    if (list.children.length !== task.chapters.length) {
      list.replaceChildren();
      for (const chapter of task.chapters) {
        const button = document.createElement("button"); button.type = "button"; button.dataset.order = String(chapter.order);
        button.addEventListener("click", async () => { try { check(await openComicChapterFolder(chapter.order)); } catch (error) { showError(error); } });
        list.append(button);
      }
    }
    for (const chapter of task.chapters) {
      const button = list.querySelector(`[data-order="${chapter.order}"]`); if (!button) continue;
      const state = chapter.status === "complete" ? "完成" : ["incomplete", "failed"].includes(chapter.status) ? "不完整" :
        chapter.status === "downloading" ? "正在下载" : chapter.status === "parsing" ? "读取页位" : "等待处理";
      button.textContent = `第${String(chapter.order + 1).padStart(3, "0")}話 · ${chapter.name} · ${state} · ${chapter.successCount}/${chapter.expectedPageCount || chapter.discoveredPageCount || "?"} 张`;
      button.classList.toggle("current", current?.order === chapter.order);
      if (current?.order === chapter.order && task.phase === "downloading") button.scrollIntoView({ block: "nearest" });
    }
  };
  const scheduleLive = (progress) => {
    latestProgress = progress;
    if (progressTimer) return;
    progressTimer = setTimeout(() => { progressTimer = null; if (latestProgress) renderLive(latestProgress); }, 120);
  };
  const showSavedImage = async (progress) => {
    const chapter = progress.currentChapter; const page = progress.pageProgress;
    if (!chapter || page?.state !== "success" || !page.savedFile) return;
    const key = `${chapter.order}:${page.pageNumber}:${page.savedFile}`;
    if (shownPages.has(key)) return;
    shownPages.add(key);
    try {
      const preview = check(await getComicThumbnail(chapter.order, page.pageNumber));
      const button = document.createElement("button"); button.type = "button";
      const image = document.createElement("img"); image.src = preview.imageUrl; image.alt = page.savedFile;
      image.addEventListener("error", () => {
        image.replaceWith(document.createTextNode("预览图片无法显示 · "));
      }, { once: true });
      button.append(image, document.createTextNode(`第${String(chapter.order + 1).padStart(3, "0")}話 · ${page.savedFile}`));
      button.addEventListener("click", async () => {
        const dialog = el("comicImageDialog"); el("comicImageCaption").textContent = `${chapter.name} · ${page.savedFile}`;
        el("comicImageLarge").src = preview.imageUrl; dialog.classList.remove("hidden");
        try { const large = check(await getComicThumbnail(chapter.order, page.pageNumber, "large")); el("comicImageLarge").src = large.imageUrl; }
        catch { /* The retained small preview remains available after the task finishes. */ }
      });
      const strip = el("comicLiveLatest"); strip.prepend(button);
      while (strip.children.length > 8) strip.lastChild.remove();
    } catch { shownPages.delete(key); }
  };
  const renderReport = (task) => {
    const report = el("comicReport");
    report.classList.remove("hidden");
    const processedCount = task.completeCount + task.incompleteCount;
    const savedPages = task.chapters.reduce((sum, chapter) => sum + (chapter.successCount || 0), 0);
    const confirmedPages = task.chapters.every((chapter) => chapter.pageCountConfirmed && Number.isSafeInteger(chapter.expectedPageCount));
    const expectedPages = confirmedPages ? task.chapters.reduce((sum, chapter) => sum + chapter.expectedPageCount, 0) : null;
    const lines = [`${task.workTitle} · ${task.status === "complete" ? "下载完成" : task.status}`,
      `本次选择：${task.selectedCount}话 · 已处理：${processedCount}话 · 完成：${task.completeCount}话 · 未完成：${task.incompleteCount}话 · 待处理：${task.pendingCount}话`,
      `图片：${savedPages}/${expectedPages ?? "待确认"}张${expectedPages === null ? " · 仍有章节页数未确认" : ` · 失败：${Math.max(0, expectedPages - savedPages)}张`}`,
      `保存位置：${task.workDirectory}`, `任务文件：${task.taskPath}`];
    if (task.pauseReason) lines.push(`暂停原因：${task.pauseReason}`);
    for (const chapter of task.chapters.filter((item) => item.status !== "complete")) {
      const missing = chapter.failedPages.length ? `缺失页码 ${chapter.failedPages.map((n) => String(n).padStart(3, "0")).join("、")}` : "尚未开始/页数未确认";
      lines.push(`${chapter.name}：${chapter.status} · ${missing}${chapter.error ? ` · ${chapter.error}` : ""}`);
    }
    report.textContent = lines.join("\n");
  };
  const execute = async (action, automaticRetry = false) => {
    running = true;
    currentNetworkPage = null;
    shownPages.clear();
    el("comicLiveLatest").replaceChildren();
    updateControls();
    el("comicReport").classList.add("hidden");
    try {
      let result = check(await action());
      const failed = result.chapters.reduce((sum, chapter) => sum + chapter.failedPages.length, 0);
      const candidateCount = result.chapters.reduce((sum, chapter) => sum + (chapter.failedCandidateCount || 0), 0);
      if (automaticRetry && result.status === "partial" && failed > 0 && failed <= 5 && candidateCount > 0 && candidateCount <= 20) {
        message(`首轮结束：${failed} 页未完成。自动补缺最多一轮，预计图片请求不超过 ${candidateCount * 2} 次；可随时暂停。`);
        const stop = setTimeout(() => { void pauseComicDownload(); }, 10 * 60 * 1000);
        try { result = check(await resumeComicBook(true)); } finally { clearTimeout(stop); }
      }
      showTask(result);
      renderReport(result);
      try {
        const outcome = check(await getComicOutcome());
        if (outcome.available) {
          el("comicReport").textContent += `\n整本漫画：共${outcome.total}话`;
        }
      } catch { /* Keep the original task result if local outcome inspection fails. */ }
      message(result.status === "complete" ? "所选章节已全部通过校验。" : result.status === "paused" ? "任务已暂停，可以稍后继续。" :
        `任务结束，${result.incompleteCount}话仍未完成。可点击“为未完成章节寻找替代来源”，逐话选择其他网站或本地文件夹；原始文件保留。`);
    } catch (error) { showError(error); }
    finally { running = false; if (progressTimer) clearTimeout(progressTimer); progressTimer = null; currentNetworkPage = null; updateControls(); }
  };

  el("comicEntryBtn").addEventListener("click", () => {
    el("hero").classList.add("hidden");
    el("results").classList.add("hidden");
    el("comicWorkspace").classList.remove("hidden");
    if (!el("comicUrl").value) el("comicUrl").value = el("urlInput").value;
  });
  const goHome = () => {
    if (running) return;
    el("comicWorkspace").classList.add("hidden");
    el("hero").classList.remove("hidden");
  };
  el("comicReturnBtn").addEventListener("click", goHome);
  el("comicIdentifyBtn").addEventListener("click", async () => {
    message("正在读取漫画章节目录…");
    try {
      catalog = check(await identifyComic(el("comicUrl").value.trim()));
      selected.clear();
      for (const chapter of catalog.chapters) selected.add(chapter.order);
      el("comicWorkTitle").textContent = catalog.workTitle;
      el("comicChapterCount").textContent = `共 ${catalog.chapterCount} 章`;
      syncRangeFromSelection();
      el("comicStartOrder").max = el("comicEndOrder").max = String(catalog.chapterCount);
      el("comicOverview").classList.remove("hidden");
      renderChapters();
      message(`已识别 ${catalog.chapterCount} 章。可修改范围或单独取消章节，然后选择保存文件夹。`);
      if (directory) {
        const prepared = check(await prepareComic(catalog.catalogUrl));
        showTask(prepared.existingSummary);
        if (prepared.existingTask) message(`已有任务：已完成 ${prepared.completedChapters} 章，可继续或选择本次章节范围。`);
      }
    } catch (error) { catalog = null; showError(error); updateControls(); }
  });
  const applyRange = () => {
    if (!catalog) return;
    const start = Number(el("comicStartOrder").value);
    const end = Number(el("comicEndOrder").value);
    selected.clear();
    if (Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 1 && end <= catalog.chapterCount && start <= end) {
      for (let n = start - 1; n < end; n += 1) selected.add(n);
    }
    renderChapters();
  };
  el("comicStartOrder").addEventListener("change", applyRange);
  el("comicEndOrder").addEventListener("change", applyRange);
  el("comicSelectAllBtn").addEventListener("click", () => {
    if (!catalog || running) return;
    selected.clear();
    for (const chapter of catalog.chapters) selected.add(chapter.order);
    syncRangeFromSelection();
    renderChapters();
  });
  el("comicClearSelectionBtn").addEventListener("click", () => {
    if (!catalog || running) return;
    selected.clear();
    syncRangeFromSelection();
    renderChapters();
    message("未选择章节，请至少勾选一章。");
  });
  el("comicChooseBtn").addEventListener("click", async () => {
    try {
      const result = check(await chooseComicDirectory());
      if (result.canceled) return;
      directory = result.directory;
      el("comicDirectory").textContent = directory;
      showTask(result.existingTask);
      if (catalog) {
        const prepared = check(await prepareComic(catalog.catalogUrl));
        showTask(prepared.existingSummary);
        message(`保存到：${prepared.workDirectory}${prepared.existingTask ? ` · 已完成 ${prepared.completedChapters} 章` : ""}`);
      }
      updateControls();
    } catch (error) { showError(error); }
  });
  el("comicStartBtn").addEventListener("click", async () => {
    if (!selected.size) { message("未选择章节，请至少勾选一章。"); return; }
    if (!catalog || !directory) return;
    try {
      const prepared = check(await prepareComic(catalog.catalogUrl));
      if (!window.confirm(`作品：${catalog.workTitle}\n本次选择：${selected.size} 章\n保存到：${prepared.workDirectory}${prepared.existingTask ? "\n已有任务会复用已验证的图片。" : ""}${prepared.recoveringPlaceholderDirectory ? "\n此目录没有原任务记录。仅允许修复经指纹确认的 ROUMAN Loading 图片；旧占位图会先备份。若所选章节含其他图片，将停止，不会覆盖。" : ""}\n\n开始下载？`)) return;
      await execute(() => startComicBook(catalog.catalogUrl, [...selected].sort((a, b) => a - b)), true);
    } catch (error) { showError(error); }
  });
  el("comicPauseBtn").addEventListener("click", async () => {
    try { check(await pauseComicDownload()); message("正在暂停：等待当前少量下载完成并保存任务状态…"); }
    catch (error) { showError(error); }
  });
  el("comicResumeBtn").addEventListener("click", () => {
    if (window.confirm(`继续《${existingTask.workTitle}》已有任务？`)) execute(() => resumeComicBook(false));
  });
  el("comicRetryBtn").addEventListener("click", () => {
    if (window.confirm("只重新处理未完成章节？已完成章节不会重复下载。")) execute(() => resumeComicBook(true));
  });
  el("comicVerifyBtn").addEventListener("click", () => execute(() => verifyComicBook()));
  el("comicInspectBtn").addEventListener("click", () => { if (!running && existingTask) onInspect({ source: "comic" }); });
  el("comicOpenBtn").addEventListener("click", async () => {
    try { check(await openComicOutput()); } catch (error) { showError(error); }
  });
  onComicProgress((progress) => {
    if (!running) return;
    const chapter = progress.currentChapter;
    const page = progress.pageProgress;
    message(`${progress.phase} · 章节 ${progress.completeCount}/${progress.selectedCount}${chapter ? ` · ${chapter.name} ${chapter.successCount}/${chapter.expectedPageCount ?? chapter.discoveredPageCount} 页` : ""}${page?.pageNumber ? ` · 页码 ${page.pageNumber}` : ""}`);
    if (page?.state === "downloading") currentNetworkPage = page.pageNumber;
    if (page?.state === "success" && page.savedFile) void showSavedImage(progress);
    scheduleLive(progress);
  });
  el("comicImageCloseBtn").addEventListener("click", () => el("comicImageDialog").classList.add("hidden"));
  window.addEventListener("keydown", (event) => { if (event.key === "Escape") el("comicImageDialog").classList.add("hidden"); });
  updateControls();
  return { goHome, isRunning: () => running, retryMissing: () => {
    if (running || !existingTask || !directory) return showError(new Error("请先在漫画下载页选择原任务目录"));
    void execute(() => resumeComicBook(true));
  } };
}
