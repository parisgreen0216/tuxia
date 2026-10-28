import {
  identifyComic, chooseComicDirectory, prepareComic, startComicBook,
  resumeComicBook, verifyComicBook, pauseComicDownload, openComicOutput, onComicProgress
} from "./comic-api.js";

export function createComicUI() {
  const el = (id) => document.getElementById(id);
  let catalog = null;
  let directory = null;
  let existingTask = null;
  let running = false;
  const selected = new Set();
  const message = (value) => { el("comicProgress").textContent = value; };
  const check = (result) => {
    if (!result?.ok) throw new Error(result?.error?.message || "漫画任务操作失败");
    return result;
  };
  const showError = (error) => message(`操作失败：${error?.message || error}`);
  const updateControls = () => {
    el("comicStartBtn").disabled = running || !catalog || !directory || selected.size === 0;
    el("comicIdentifyBtn").disabled = running;
    el("comicChooseBtn").disabled = running;
    el("comicPauseBtn").classList.toggle("hidden", !running);
    el("comicResumeBtn").classList.toggle("hidden", running || !existingTask || existingTask.status === "complete");
    el("comicVerifyBtn").classList.toggle("hidden", running || !existingTask);
    el("comicRetryBtn").classList.toggle("hidden", running || !existingTask || !existingTask.incompleteCount);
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
        updateControls();
      });
      label.append(input, document.createTextNode(`${String(chapter.order + 1).padStart(3, "0")} · ${chapter.name}`));
      list.append(label);
    }
    updateControls();
  };
  const showTask = (task) => {
    existingTask = task;
    if (task) {
      el("comicExisting").classList.remove("hidden");
      el("comicExisting").textContent = `已有任务：${task.workTitle} · 已完成 ${task.completeCount}/${task.selectedCount} 章 · ${task.status}`;
      el("comicUrl").value = task.catalogUrl;
    } else el("comicExisting").classList.add("hidden");
    updateControls();
  };
  const renderReport = (task) => {
    const report = el("comicReport");
    report.classList.remove("hidden");
    const lines = [`${task.workTitle} · ${task.status}`, `章节完成 ${task.completeCount}/${task.selectedCount}；未完成 ${task.incompleteCount}；待处理 ${task.pendingCount}`, `保存位置：${task.workDirectory}`, `任务文件：${task.taskPath}`];
    if (task.pauseReason) lines.push(`暂停原因：${task.pauseReason}`);
    for (const chapter of task.chapters.filter((item) => item.status !== "complete")) {
      const missing = chapter.failedPages.length ? `缺失页码 ${chapter.failedPages.map((n) => String(n).padStart(3, "0")).join("、")}` : "尚未开始/页数未确认";
      lines.push(`${chapter.name}：${chapter.status} · ${missing}${chapter.error ? ` · ${chapter.error}` : ""}`);
    }
    report.textContent = lines.join("\n");
  };
  const execute = async (action) => {
    running = true;
    updateControls();
    el("comicReport").classList.add("hidden");
    try {
      const result = check(await action());
      showTask(result);
      renderReport(result);
      message(result.status === "complete" ? "所选章节已全部通过校验。" : result.status === "paused" ? "任务已暂停，可以稍后继续。" : "任务结束，仍有未完成章节，请查看报告。");
    } catch (error) { showError(error); }
    finally { running = false; updateControls(); }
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
      el("comicStartOrder").value = "1";
      el("comicEndOrder").value = String(catalog.chapterCount);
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
    if (!catalog || !directory || !selected.size) return;
    try {
      const prepared = check(await prepareComic(catalog.catalogUrl));
      if (!window.confirm(`作品：${catalog.workTitle}\n本次选择：${selected.size} 章\n保存到：${prepared.workDirectory}${prepared.existingTask ? "\n已有任务会复用已验证的图片。" : ""}\n\n开始下载？`)) return;
      await execute(() => startComicBook(catalog.catalogUrl, [...selected].sort((a, b) => a - b)));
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
  el("comicOpenBtn").addEventListener("click", async () => {
    try { check(await openComicOutput()); } catch (error) { showError(error); }
  });
  onComicProgress((progress) => {
    if (!running) return;
    const chapter = progress.currentChapter;
    const page = progress.pageProgress;
    message(`${progress.phase} · 章节 ${progress.completeCount}/${progress.selectedCount}${chapter ? ` · ${chapter.name} ${chapter.successCount}/${chapter.expectedPageCount ?? chapter.discoveredPageCount} 页` : ""}${page?.pageNumber ? ` · 页码 ${page.pageNumber}` : ""}`);
  });
  updateControls();
  return { goHome, isRunning: () => running };
}
