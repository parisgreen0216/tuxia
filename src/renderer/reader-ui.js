const api = window.tuxiaDesktop;

export function createReaderUI({ onInspect = () => {} } = {}) {
  const el = (id) => document.getElementById(id);
  let catalog = null;
  let chapter = null;
  let observer = null;
  let saveTimer = null;
  let closing = false;
  let scrollFrame = null;
  let widthTimer = null;
  let widthFrame = null;
  let read = false;
  let opening = false;
  let inspectorPosition = null;
  const rows = [];

  const check = (result) => {
    if (!result?.ok) throw new Error(result?.error?.message || "漫画阅读操作失败");
    return result;
  };
  const message = (value) => { el("readerCatalogMessage").textContent = value; };
  const showError = (error) => message(`无法打开漫画：${error?.message || error}`);
  const setScreen = (screen) => {
    document.body.classList.toggle("reader-active", screen !== "home");
    document.body.classList.toggle("reader-reading", screen === "page");
    el("hero").classList.toggle("hidden", screen !== "home");
    el("readerCatalogWorkspace").classList.toggle("hidden", screen !== "catalog");
    el("readerPageWorkspace").classList.toggle("hidden", screen !== "page");
  };
  const position = () => {
    if (!chapter || !rows.length) return null;
    const anchor = Math.min(window.innerHeight * .35, 280);
    let page = rows.length - 1;
    for (let index = 0; index < rows.length; index += 1) {
      if (rows[index].getBoundingClientRect().bottom > anchor) { page = index; break; }
    }
    const rect = rows[page].getBoundingClientRect();
    const fraction = Math.max(0, Math.min(1, (anchor - rect.top) / Math.max(1, rect.height)));
    return { chapter: chapter.order, page, fraction, read, version: chapter.version ?? "original" };
  };
  const updateCounter = () => {
    const current = position();
    if (current) el("readerPageCounter").textContent = `${current.page + 1} / ${rows.length}`;
  };
  const save = async () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (closing) return;
    const current = position();
    if (!current) return;
    try {
      const saved = check(await api.saveReaderProgress(current)).position;
      if (catalog) {
        if (saved.version === "original") catalog.progress.chapters[current.chapter] = saved;
        else { catalog.progress.variants ??= {}; catalog.progress.variants[`${current.chapter}:${saved.version}`] = saved; }
        catalog.progress.recent = saved;
      }
    } catch (error) { console.error("[reader-progress]", error); }
  };
  const scheduleSave = () => { if (closing) return; clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); };
  const onScroll = () => {
    if (!chapter || el("readerPageWorkspace").classList.contains("hidden")) return;
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      updateCounter();
      const last = rows.at(-1);
      if (!read && window.scrollY > 0 && last && last.getBoundingClientRect().bottom <= window.innerHeight + 4 && el("readerEnd").getBoundingClientRect().top <= window.innerHeight) read = true;
      scheduleSave();
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("beforeunload", () => {
    if (chapter && !closing) { clearTimeout(saveTimer); void save(); }
  });
  api.onReaderClosing(() => {
    // Main owns the final durable write. beforeunload must not enqueue another
    // write after the main process has flushed its persistence queue.
    closing = true;
    clearTimeout(saveTimer);
    saveTimer = null;
    api.sendReaderClosingPosition(inspectorPosition ?? position());
  });

  const releasePages = async () => {
    clearTimeout(saveTimer);
    if (scrollFrame) cancelAnimationFrame(scrollFrame);
    scrollFrame = null;
    if (widthFrame) cancelAnimationFrame(widthFrame);
    widthFrame = null;
    if (chapter) await save();
    observer?.disconnect();
    observer = null;
    for (const row of rows) row.querySelector("img")?.removeAttribute("src");
    rows.length = 0;
    chapter = null;
    el("readerPages").replaceChildren();
    await api.closeReaderChapter();
  };
  const renderCatalog = () => {
    if (!catalog) return;
    el("readerWorkTitle").textContent = catalog.title;
    el("readerDirectory").textContent = catalog.directory;
    el("readerChapterTotal").textContent = `共 ${catalog.chapters.length} 章`;
    const recent = catalog.progress.recent;
    el("readerRecent").textContent = recent && catalog.chapters[recent.chapter]
      ? `最近阅读：${catalog.chapters[recent.chapter].name} · 第 ${recent.page + 1} 页` : "尚未开始阅读";
    el("readerContinueBtn").classList.toggle("hidden", !recent || !catalog.chapters[recent.chapter]);
    el("readerInspectBtn").classList.toggle("hidden", !catalog.hasDownloadTask);
    el("readerSummary").classList.remove("hidden");
    const list = el("readerChapterList");
    list.replaceChildren();
    for (const item of catalog.chapters) {
      const progress = item.activeVersion === "original" ? catalog.progress.chapters[item.order] : catalog.progress.variants?.[`${item.order}:${item.activeVersion}`];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reader-chapter-row";
      const number = document.createElement("span"); number.textContent = String(item.order + 1).padStart(3, "0");
      const name = document.createElement("strong"); name.textContent = item.name;
      const pages = document.createElement("span"); pages.textContent = `${item.activeVersion === "original" ? item.pageCount : item.variants.find((v) => v.id === item.activeVersion)?.count ?? item.pageCount} 页${item.activeVersion !== "original" ? " · 替代版" : ""}`;
      const status = document.createElement("span"); status.textContent = progress?.read ? "已读" : progress ? "阅读中" : "未读";
      button.append(number, name, pages, status);
      button.addEventListener("click", () => openChapter(item.order));
      list.append(button);
    }
    message(catalog.warnings?.length ? catalog.warnings.join("；") : "点击章节开始纵向阅读。阅读进度只保存在图匣应用数据中。");
  };
  const openChapter = async (order, versionId = null) => {
    if (opening || !catalog?.chapters[order]) return;
    opening = true;
    message(`正在打开：${catalog.chapters[order].name}…`);
    try {
      if (chapter) await releasePages();
      const result = check(await api.openReaderChapter(order, versionId));
      chapter = result.chapter;
      const saved = chapter.version === "original" ? catalog.progress.chapters[order] : catalog.progress.variants?.[`${order}:${chapter.version}`];
      const versionSelect = el("readerVersion"); versionSelect.replaceChildren();
      for (const version of chapter.versions) { const option = document.createElement("option"); option.value = version.id; option.textContent = version.title; versionSelect.append(option); }
      versionSelect.value = chapter.version;
      read = saved?.read === true;
      el("readerCurrentWork").textContent = catalog.title;
      el("readerCurrentChapter").textContent = chapter.chapter;
      const hasPrevious = order > 0;
      const hasNext = order + 1 < catalog.chapters.length;
      el("readerPreviousBtn").classList.toggle("hidden", !hasPrevious);
      el("readerEndPreviousBtn").classList.toggle("hidden", !hasPrevious);
      el("readerNextBtn").classList.toggle("hidden", !hasNext);
      el("readerEndNextBtn").classList.toggle("hidden", !hasNext);
      const container = el("readerPages");
      container.replaceChildren();
      for (const page of chapter.pages) {
        const row = document.createElement("div");
        row.className = "reader-page-item";
        row.dataset.page = String(page.index + 1);
        if (page.missing) row.classList.add("reader-page-missing");
        if (page.width && page.height) row.style.aspectRatio = `${page.width} / ${page.height}`;
        else row.classList.add("reader-page-unknown");
        const image = document.createElement("img");
        image.alt = `${chapter.chapter} 第${page.index + 1}页`;
        image.decoding = "async";
        image.dataset.url = page.missing ? page.referenceUrl || "" : page.url;
        image.onload = () => { row.classList.add("loaded"); row.classList.remove("failed"); onScroll(); };
        image.onerror = () => { if (image.hasAttribute("src")) { row.classList.add("failed"); row.querySelector("span").textContent = `第 ${page.index + 1} 页无法显示：${page.name}`; } };
        const notice = document.createElement("span"); notice.textContent = page.missing
          ? `第 ${page.number} 页缺失：${page.reason}${page.referenceUrl ? " · 残缺版本仅供阅读" : ""}`
          : `第 ${page.index + 1} 页加载中`;
        row.append(image, notice);
        if (page.missing) {
          const inspect = document.createElement("button");
          inspect.type = "button";
          inspect.className = "btn ghost compact reader-inspect-page";
          inspect.textContent = "查看缺页详情";
          inspect.addEventListener("click", () => { inspectorPosition = position(); onInspect({ source: "reader", order: chapter.taskOrder, number: page.number }); });
          row.append(inspect);
        }
        rows.push(row);
        container.append(row);
      }
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const image = entry.target.querySelector("img");
          if (!image?.dataset.url) continue;
          if (entry.isIntersecting) {
            if (!image.hasAttribute("src")) image.src = image.dataset.url;
          } else if (image.hasAttribute("src")) {
            image.removeAttribute("src");
            entry.target.classList.remove("loaded");
          }
        }
      }, { rootMargin: "1600px 0px" });
      for (const row of rows) observer.observe(row);
      setScreen("page");
      const pageIndex = Math.min(Math.max(saved?.page ?? 0, 0), rows.length - 1);
      const fraction = Math.max(0, Math.min(1, saved?.fraction ?? 0));
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const rect = rows[pageIndex]?.getBoundingClientRect();
        if (rect) window.scrollTo(0, Math.max(0, window.scrollY + rect.top + fraction * rect.height - 90));
        updateCounter();
        onScroll();
      }));
    } catch (error) {
      showError(error);
      setScreen("catalog");
    } finally { opening = false; }
  };
  const returnCatalog = async () => {
    await releasePages();
    try { catalog = check(await api.getReaderCatalog()).catalog; renderCatalog(); }
    catch (error) { showError(error); }
    setScreen("catalog");
    window.scrollTo(0, 0);
  };
  const goHome = async () => {
    if (opening) return false;
    if (chapter) await releasePages();
    if (await api.getReaderFullscreen()) {
      await api.setReaderFullscreen(false);
      el("readerFullscreenBtn").textContent = "全屏阅读";
    }
    setScreen("home");
    window.scrollTo(0, 0);
    return true;
  };
  const changeChapter = (direction) => {
    const next = chapter?.order + direction;
    if (Number.isInteger(next) && catalog?.chapters[next]) void openChapter(next);
  };
  el("readerEntryBtn").addEventListener("click", async () => {
    setScreen("catalog");
    window.scrollTo(0, 0);
    try { const width = await api.getReaderWidth(); el("readerWidth").value = String(width); applyWidth(width); }
    catch { applyWidth(900); }
  });
  el("readerHomeBtn").addEventListener("click", goHome);
  el("readerChooseBtn").addEventListener("click", async () => {
    message("正在读取本地章节目录…");
    try {
      const result = check(await api.chooseReaderDirectory());
      if (result.canceled) { message("已取消选择文件夹。"); return; }
      catalog = result.catalog;
      renderCatalog();
    } catch (error) { showError(error); }
  });
  el("readerContinueBtn").addEventListener("click", () => openChapter(catalog.progress.recent.chapter, catalog.progress.recent.version ?? "original"));
  el("readerExportBtn").addEventListener("click", async () => {
    try {
      const prepared = check(await api.prepareReaderExport(el("readerExportReferences").checked));
      if (prepared.canceled) return;
      if (!window.confirm(`将 ${prepared.chapters} 章导出为新副本：\n${prepared.destination}\n原漫画文件不会修改。是否开始？`)) return;
      const result = check(await api.startReaderExport());
      el("readerExportStatus").textContent = `导出：${result.export.chaptersDone}/${result.export.chaptersTotal} 章`;
    } catch (error) { el("readerExportStatus").textContent = error.message; }
  });
  el("readerExportPauseBtn").addEventListener("click", async () => { try { const result = check(await api.pauseReaderExport()); el("readerExportStatus").textContent = `已暂停：${result.export.chaptersDone}/${result.export.chaptersTotal} 章`; } catch (error) { el("readerExportStatus").textContent = error.message; } });
  el("readerExportResumeBtn").addEventListener("click", async () => { try { const result = check(await api.resumeReaderExport()); el("readerExportStatus").textContent = `已继续：${result.export.chaptersDone}/${result.export.chaptersTotal} 章`; } catch (error) { el("readerExportStatus").textContent = error.message; } });
  setInterval(async () => { if (!catalog || el("readerCatalogWorkspace").classList.contains("hidden")) return;
    try { const result = check(await api.getReaderExport()); if (result.export.status !== "idle") el("readerExportStatus").textContent = `导出 ${result.export.status}：${result.export.chaptersDone}/${result.export.chaptersTotal} 章${result.export.error ? ` · ${result.export.error}` : ""}`; } catch { /* Window may be closing. */ }
  }, 1500);
  el("readerVersion").addEventListener("change", () => { if (chapter) void openChapter(chapter.order, el("readerVersion").value); });
  el("readerInspectBtn").addEventListener("click", () => { inspectorPosition = null; onInspect({ source: "reader" }); });
  el("readerBackBtn").addEventListener("click", returnCatalog);
  el("readerEndCatalogBtn").addEventListener("click", returnCatalog);
  el("readerPreviousBtn").addEventListener("click", () => changeChapter(-1));
  el("readerEndPreviousBtn").addEventListener("click", () => changeChapter(-1));
  el("readerNextBtn").addEventListener("click", () => changeChapter(1));
  el("readerEndNextBtn").addEventListener("click", () => changeChapter(1));
  el("readerFullscreenBtn").addEventListener("click", async () => {
    const active = await api.getReaderFullscreen();
    el("readerFullscreenBtn").textContent = await api.setReaderFullscreen(!active) ? "退出全屏" : "全屏阅读";
  });
  document.addEventListener("keydown", async (event) => {
    if (event.key === "Escape" && document.body.classList.contains("reader-reading") && await api.getReaderFullscreen()) {
      await api.setReaderFullscreen(false); el("readerFullscreenBtn").textContent = "全屏阅读";
    }
  });
  function applyWidth(value) {
    const width = Math.max(500, Math.min(1400, Number(value) || 900));
    const current = position();
    el("readerPages").style.setProperty("--reader-width", `${width}px`);
    el("readerWidthValue").textContent = `${width}px`;
    if (widthFrame) cancelAnimationFrame(widthFrame);
    if (current && rows[current.page]) widthFrame = requestAnimationFrame(() => {
      widthFrame = null;
      const rect = rows[current.page]?.getBoundingClientRect();
      if (!rect) return;
      const anchor = Math.min(window.innerHeight * .35, 280);
      window.scrollTo(0, Math.max(0, window.scrollY + rect.top + current.fraction * rect.height - anchor));
    });
  }
  el("readerWidth").addEventListener("input", (event) => {
    applyWidth(event.target.value);
    clearTimeout(widthTimer);
    widthTimer = setTimeout(() => api.setReaderWidth(Number(event.target.value)), 350);
  });
  const suspendForInspector = () => {
    inspectorPosition = chapter ? position() : null;
    clearTimeout(saveTimer);
    if (inspectorPosition) void api.saveReaderProgress(inspectorPosition);
    el("readerPageWorkspace").classList.add("hidden");
    el("readerCatalogWorkspace").classList.add("hidden");
    document.body.classList.remove("reader-reading");
  };
  const restoreFromInspector = () => {
    setScreen(chapter ? "page" : "catalog");
    if (inspectorPosition && rows[inspectorPosition.page]) requestAnimationFrame(() => requestAnimationFrame(() => {
      const rect = rows[inspectorPosition.page]?.getBoundingClientRect();
      if (!rect) return;
      const anchor = Math.min(window.innerHeight * .35, 280);
      window.scrollTo(0, Math.max(0, window.scrollY + rect.top + inspectorPosition.fraction * rect.height - anchor));
      inspectorPosition = null;
    }));
  };
  return { openChapter, returnCatalog, goHome, suspendForInspector, restoreFromInspector };
}
