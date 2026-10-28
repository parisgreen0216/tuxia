const api = window.tuxiaDesktop;

export function createReaderUI() {
  const el = (id) => document.getElementById(id);
  let catalog = null;
  let chapter = null;
  let observer = null;
  let saveTimer = null;
  let scrollFrame = null;
  let widthTimer = null;
  let widthFrame = null;
  let read = false;
  let opening = false;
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
    return { chapter: chapter.order, page, fraction, read };
  };
  const updateCounter = () => {
    const current = position();
    if (current) el("readerPageCounter").textContent = `${current.page + 1} / ${rows.length}`;
  };
  const save = async () => {
    clearTimeout(saveTimer);
    saveTimer = null;
    const current = position();
    if (!current) return;
    try {
      const saved = check(await api.saveReaderProgress(current)).position;
      if (catalog) {
        catalog.progress.chapters[current.chapter] = saved;
        catalog.progress.recent = saved;
      }
    } catch (error) { console.error("[reader-progress]", error); }
  };
  const scheduleSave = () => { clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); };
  const onScroll = () => {
    if (!chapter || el("readerPageWorkspace").classList.contains("hidden")) return;
    if (scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = null;
      updateCounter();
      const last = rows.at(-1);
      if (!read && last && last.getBoundingClientRect().bottom <= window.innerHeight + 4 && el("readerEnd").getBoundingClientRect().top <= window.innerHeight) read = true;
      scheduleSave();
    });
  };
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("beforeunload", () => {
    if (chapter) { clearTimeout(saveTimer); void save(); }
  });
  api.onReaderClosing(() => api.sendReaderClosingPosition(position()));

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
    el("readerSummary").classList.remove("hidden");
    const list = el("readerChapterList");
    list.replaceChildren();
    for (const item of catalog.chapters) {
      const progress = catalog.progress.chapters[item.order];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "reader-chapter-row";
      const number = document.createElement("span"); number.textContent = String(item.order + 1).padStart(3, "0");
      const name = document.createElement("strong"); name.textContent = item.name;
      const pages = document.createElement("span"); pages.textContent = `${item.pageCount} 页`;
      const status = document.createElement("span"); status.textContent = progress?.read ? "已读" : progress ? "阅读中" : "未读";
      button.append(number, name, pages, status);
      button.addEventListener("click", () => openChapter(item.order));
      list.append(button);
    }
    message(catalog.warnings?.length ? catalog.warnings.join("；") : "点击章节开始纵向阅读。阅读进度只保存在图匣应用数据中。");
  };
  const openChapter = async (order) => {
    if (opening || !catalog?.chapters[order]) return;
    opening = true;
    message(`正在打开：${catalog.chapters[order].name}…`);
    try {
      if (chapter) await releasePages();
      const result = check(await api.openReaderChapter(order));
      chapter = result.chapter;
      const saved = catalog.progress.chapters[order];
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
        if (page.width && page.height) row.style.aspectRatio = `${page.width} / ${page.height}`;
        else row.classList.add("reader-page-unknown");
        const image = document.createElement("img");
        image.alt = `${chapter.chapter} 第${page.index + 1}页`;
        image.decoding = "async";
        image.dataset.url = page.url;
        image.onload = () => { row.classList.add("loaded"); row.classList.remove("failed"); };
        image.onerror = () => { if (image.hasAttribute("src")) { row.classList.add("failed"); row.querySelector("span").textContent = `第 ${page.index + 1} 页无法显示：${page.name}`; } };
        const notice = document.createElement("span"); notice.textContent = `第 ${page.index + 1} 页加载中`;
        row.append(image, notice);
        rows.push(row);
        container.append(row);
      }
      observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          const image = entry.target.querySelector("img");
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
  el("readerContinueBtn").addEventListener("click", () => openChapter(catalog.progress.recent.chapter));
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
      const rect = rows[current.page].getBoundingClientRect();
      const anchor = Math.min(window.innerHeight * .35, 280);
      window.scrollTo(0, Math.max(0, window.scrollY + rect.top + current.fraction * rect.height - anchor));
    });
  }
  el("readerWidth").addEventListener("input", (event) => {
    applyWidth(event.target.value);
    clearTimeout(widthTimer);
    widthTimer = setTimeout(() => api.setReaderWidth(Number(event.target.value)), 350);
  });
  return { openChapter, returnCatalog, goHome };
}
