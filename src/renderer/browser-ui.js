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
    finish: document.querySelector("#browserFinishBtn"),
    returnButton: document.querySelector("#browserReturnBtn"),
    loadStatus: document.querySelector("#browserLoadStatus"),
    resolveStatus: document.querySelector("#browserResolveStatus"),
    selectedCount: document.querySelector("#browserSelectedCount"),
    strip: document.querySelector("#browserSelectionStrip")
  };
  let active = false;
  let ending = false;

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
    requestAnimationFrame(reportBounds);
  }

  function hide() {
    active = false;
    elements.root.classList.add("hidden");
    document.body.classList.remove("browser-open");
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

  function setEnding(value) {
    ending = Boolean(value);
    elements.finish.disabled = ending;
    elements.returnButton.disabled = ending;
    elements.go.disabled = ending;
    elements.address.disabled = ending;
    if (ending) elements.resolveStatus.textContent = "正在完成候选解析…";
  }

  elements.back.addEventListener("click", () => handlers.onBack());
  elements.forward.addEventListener("click", () => handlers.onForward());
  elements.reload.addEventListener("click", () => handlers.onReload());
  elements.go.addEventListener("click", () => handlers.onNavigate(elements.address.value));
  elements.address.addEventListener("keydown", (event) => { if (event.key === "Enter") handlers.onNavigate(elements.address.value); });
  elements.finish.addEventListener("click", () => { if (!ending) handlers.onFinish(); });
  elements.returnButton.addEventListener("click", () => { if (!ending) handlers.onReturn(); });
  window.addEventListener("resize", reportBounds);
  const resizeObserver = typeof ResizeObserver === "function" ? new ResizeObserver(reportBounds) : null;
  resizeObserver?.observe(elements.viewport);

  return { show, hide, setState, renderSelection, setEnding, reportBounds, isActive: () => active };
}
