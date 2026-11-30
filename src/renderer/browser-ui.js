const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[char]));

export function createBrowserUI(handlers) {
  const elements = {
    root: document.querySelector("#browserMode"),
    viewport: document.querySelector("#browserViewport"),
    address: document.querySelector("#browserAddress"),
    back: document.querySelector("#browserBackBtn"),
    forward: document.querySelector("#browserForwardBtn"),
    reload: document.querySelector("#browserReloadBtn"),
    go: document.querySelector("#browserGoBtn"),
    select: document.querySelector("#browserSelectBtn"),
    autoScroll: document.querySelector("#browserAutoScrollBtn"),
    album:document.querySelector('#browserAlbumBtn'),
    scrollSettingsButton: document.querySelector("#browserScrollSettingsBtn"),
    scrollSettingsPanel: document.querySelector("#browserScrollSettingsPanel"),
    maxScrollSteps: document.querySelector("#browserMaxScrollSteps"),
    scrollDelay: document.querySelector("#browserScrollDelay"),
    stableRounds: document.querySelector("#browserStableRounds"),
    saveScrollSettings: document.querySelector("#browserSaveScrollSettingsBtn"),
    finish: document.querySelector("#browserFinishBtn"),
    returnButton: document.querySelector("#browserReturnBtn"),
    loadStatus: document.querySelector("#browserLoadStatus"),
    assistStatus: document.querySelector("#browserAssistStatus"),
    resolveStatus: document.querySelector("#browserResolveStatus"),
    selectedCount: document.querySelector("#browserSelectedCount"),
    strip: document.querySelector("#browserSelectionStrip")
  };
  let active = false;
  let ending = false;
  let assistState = { selectionActive: false, autoScroll: { active: false, step: 0, maxSteps: 500, imageCount: 0 } };

  function reportBounds() {
    if (!active) return;
    const rect = elements.viewport.getBoundingClientRect();
    handlers.onBounds({ x: rect.x, y: rect.y, width: rect.width, height: rect.height });
  }

  function show(url = "") {
    active = true;
    ending = false;
    elements.address.value = url;
    elements.root.classList.remove("hidden");
    document.body.classList.add("browser-open");
    setEnding(false);
    setAssistState(assistState);
    // A result page can be scrolled far down. Restore the browser viewport
    // before native page-link input; stale offscreen bounds can drop a click.
    window.scrollTo(0, 0);
    reportBounds();
    requestAnimationFrame(reportBounds);
  }

  function hide() {
    active = false;
    elements.root.classList.add("hidden");
    document.body.classList.remove("browser-open");
    elements.scrollSettingsPanel.classList.add("hidden");
  }

  function setState(state) {
    if (typeof state?.url === "string" && state.url) elements.address.value = state.url;
    elements.back.disabled = !state?.canGoBack;
    elements.forward.disabled = !state?.canGoForward;
    const labels = { ready: "请输入网址", loading: "页面加载中…", loaded: "页面加载完成", failed: `页面加载失败：${state?.error || "未知错误"}`, resolving: "正在结束采集…" };
    elements.loadStatus.textContent = labels[state?.status] || "浏览器模式";
  }

  function renderSelection(items) {
    elements.selectedCount.textContent = `已选 ${items.length} 张`;
    const pending = items.reduce((count, item) => count + item.candidates.filter((candidate) => ["pending", "probing"].includes(candidate.probeStatus)).length, 0);
    elements.resolveStatus.textContent = pending ? `正在解析 ${pending} 个候选` : (items.length ? "候选解析完成" : "");
    elements.strip.innerHTML = items.length ? items.map((item, index) => `
      <div class="browser-capture-thumb ${item.status === "probing" ? "probing" : ""}" title="${escapeHtml(item.url)}">
        <img src="${escapeHtml(item.url)}" alt="第 ${index + 1} 张已选图片">
        <span>${String(index + 1).padStart(2, "0")}</span>
      </div>`).join("") : `<span class="browser-selection-empty">尚未选择图片</span>`;
    elements.strip.scrollLeft = elements.strip.scrollWidth;
  }

  function setAssistState(value = {}) {
    assistState = {
      selectionActive: Boolean(value.selectionActive),
      autoScroll: {
        active: Boolean(value.autoScroll?.active),
        step: Number(value.autoScroll?.step) || 0,
        maxSteps: Number(value.autoScroll?.maxSteps) || 500,
        imageCount: Number(value.autoScroll?.imageCount) || 0,
        reason: value.autoScroll?.reason || null
      },
      message: value.message || null
    };
    elements.select.textContent = assistState.selectionActive ? "退出框选" : "框选";
    elements.select.classList.toggle("primary", assistState.selectionActive);
    elements.select.classList.toggle("ghost", !assistState.selectionActive);
    elements.autoScroll.textContent = assistState.autoScroll.active ? "停止采集" : "采集全页";
    elements.autoScroll.classList.toggle("primary", assistState.autoScroll.active);
    elements.autoScroll.classList.toggle("ghost", !assistState.autoScroll.active);
    if (assistState.autoScroll.active) {
      elements.assistStatus.textContent = `正在采集全页 · 已发现 ${assistState.autoScroll.imageCount} 张`;
    } else {
      elements.assistStatus.textContent = assistState.message || "";
    }
  }

  function setScrollSettings(value = {}) {
    elements.maxScrollSteps.value = value.maxSteps ?? 500;
    elements.scrollDelay.value = value.stepDelayMs ?? 600;
    elements.stableRounds.value = value.stableRounds ?? 8;
  }

  function readScrollSettings() {
    return {
      maxSteps: Number(elements.maxScrollSteps.value),
      stepDelayMs: Number(elements.scrollDelay.value),
      stableRounds: Number(elements.stableRounds.value)
    };
  }

  function showAssistMessage(message) {
    assistState.message = message;
    if (!assistState.autoScroll.active) elements.assistStatus.textContent = message || "";
  }

  function setEnding(value) {
    ending = Boolean(value);
    elements.finish.disabled = ending;
    elements.returnButton.disabled = ending;
    elements.go.disabled = ending;
    elements.address.disabled = ending;
    elements.select.disabled = ending;
    elements.autoScroll.disabled = ending;
    if(elements.album)elements.album.disabled=ending;
    elements.scrollSettingsButton.disabled = ending;
    if (ending) elements.resolveStatus.textContent = "正在完成候选解析…";
  }

  elements.back.addEventListener("click", () => handlers.onBack());
  elements.forward.addEventListener("click", () => handlers.onForward());
  elements.reload.addEventListener("click", () => handlers.onReload());
  elements.go.addEventListener("click", () => handlers.onNavigate(elements.address.value));
  elements.address.addEventListener("keydown", (event) => { if (event.key === "Enter") handlers.onNavigate(elements.address.value); });
  elements.finish.addEventListener("click", () => { if (!ending) handlers.onFinish(); });
  elements.album?.addEventListener('click',()=>{if(!ending)handlers.onAlbum?.();});
  elements.returnButton.addEventListener("click", () => { if (!ending) handlers.onReturn(); });
  elements.select.addEventListener("click", () => {
    if (ending) return;
    if (assistState.selectionActive) handlers.onCancelSelection?.();
    else handlers.onStartSelection?.();
  });
  elements.autoScroll.addEventListener("click", () => {
    if (ending) return;
    if (assistState.autoScroll.active) handlers.onStopAutoScroll?.();
    else handlers.onStartAutoScroll?.();
  });
  elements.scrollSettingsButton.addEventListener("click", () => {
    elements.scrollSettingsPanel.classList.toggle("hidden");
    requestAnimationFrame(reportBounds);
  });
  elements.saveScrollSettings.addEventListener("click", async () => {
    try {
      const saved = await handlers.onSaveScrollSettings?.(readScrollSettings());
      if (saved) setScrollSettings(saved);
      elements.scrollSettingsPanel.classList.add("hidden");
      elements.assistStatus.textContent = "滚动设置已保存";
      requestAnimationFrame(reportBounds);
    } catch (error) {
      elements.assistStatus.textContent = error?.message || "滚动设置保存失败";
    }
  });
  window.addEventListener("resize", reportBounds);
  const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(reportBounds) : null;
  resizeObserver?.observe(elements.viewport);

  return {
    show, hide, setState, setAssistState, setScrollSettings, readScrollSettings, showAssistMessage,
    renderSelection, setEnding, reportBounds, isActive: () => active
  };
}
