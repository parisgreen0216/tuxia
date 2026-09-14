const ASSIST_WORLD_ID = 1001;
const SELECTION_KEY = "__tuxiaBoxSelectionV1";
const { DEFAULT_SCROLL_SETTINGS, normalizeScrollSettings } = require("./settings.cjs");

function hasMeaningfulIntersection(selection, image) {
  const width = Math.max(0, Math.min(selection.right, image.right) - Math.max(selection.left, image.left));
  const height = Math.max(0, Math.min(selection.bottom, image.bottom) - Math.max(selection.top, image.top));
  if (width < 4 || height < 4) return false;
  const overlap = width * height;
  const imageArea = Math.max(1, image.width * image.height);
  const selectionArea = Math.max(1, selection.width * selection.height);
  return overlap >= 16 && (overlap / imageArea >= 0.02 || overlap / selectionArea >= 0.02);
}

function sortVisualItems(items) {
  const ordered = [...items].sort((left, right) => {
    const leftCenter = left.rect.top + left.rect.height / 2;
    const rightCenter = right.rect.top + right.rect.height / 2;
    return leftCenter - rightCenter || left.rect.left - right.rect.left;
  });
  const rows = [];

  for (const item of ordered) {
    const centerY = item.rect.top + item.rect.height / 2;
    let bestRow = null;
    let bestDistance = Infinity;
    for (const row of rows) {
      const overlap = Math.max(0, Math.min(row.bottom, item.rect.bottom) - Math.max(row.top, item.rect.top));
      const overlapRatio = overlap / Math.max(1, Math.min(row.averageHeight, item.rect.height));
      const distance = Math.abs(centerY - row.centerY);
      const tolerance = Math.max(12, Math.min(row.averageHeight, item.rect.height) * 0.4);
      if ((overlapRatio >= 0.35 || distance <= tolerance) && distance < bestDistance) {
        bestRow = row;
        bestDistance = distance;
      }
    }
    if (!bestRow) {
      rows.push({ items: [item], top: item.rect.top, bottom: item.rect.bottom, centerY, averageHeight: item.rect.height });
      continue;
    }
    bestRow.items.push(item);
    bestRow.top = Math.min(bestRow.top, item.rect.top);
    bestRow.bottom = Math.max(bestRow.bottom, item.rect.bottom);
    bestRow.centerY = bestRow.items.reduce((sum, entry) => sum + entry.rect.top + entry.rect.height / 2, 0) / bestRow.items.length;
    bestRow.averageHeight = bestRow.items.reduce((sum, entry) => sum + entry.rect.height, 0) / bestRow.items.length;
  }

  return rows
    .sort((left, right) => left.centerY - right.centerY)
    .flatMap((row) => row.items.sort((left, right) => left.rect.left - right.rect.left || left.rect.top - right.rect.top));
}

function limitText(value, maximum = 8192) {
  return typeof value === "string" ? value.slice(0, maximum) : "";
}

function sanitizeSelectionItems(value) {
  if (!Array.isArray(value)) return [];
  const seen = new Set();
  const result = [];
  for (const item of value.slice(0, 5000)) {
    const srcURL = limitText(item?.srcURL || item?.currentSrc || item?.src);
    if (!srcURL || seen.has(srcURL)) continue;
    seen.add(srcURL);
    result.push({
      srcURL,
      currentSrc: limitText(item?.currentSrc),
      src: limitText(item?.src),
      srcset: limitText(item?.srcset),
      dataSrc: limitText(item?.dataSrc),
      dataSrcset: limitText(item?.dataSrcset),
      dataOriginal: limitText(item?.dataOriginal),
      dataLazySrc: limitText(item?.dataLazySrc),
      dataLazySrcset: limitText(item?.dataLazySrcset),
      linkURL: limitText(item?.linkURL),
      pageURL: limitText(item?.pageURL),
      frameURL: limitText(item?.frameURL),
      altText: limitText(item?.altText, 1024),
      rect: {
        top: Number(item?.rect?.top) || 0,
        left: Number(item?.rect?.left) || 0,
        right: Number(item?.rect?.right) || 0,
        bottom: Number(item?.rect?.bottom) || 0,
        width: Number(item?.rect?.width) || 0,
        height: Number(item?.rect?.height) || 0
      }
    });
  }
  return result;
}

function isolatedSelectionTask(key, visualSorter, intersectionTest) {
  return new Promise((resolve) => {
    globalThis[key]?.cancel?.("replaced");
    const documentRoot = document.documentElement;
    if (!documentRoot) {
      resolve({ status: "failed", error: "页面尚未准备好" });
      return;
    }

    const previousFocus = document.activeElement;
    const overlay = document.createElement("div");
    const rectangle = document.createElement("div");
    Object.assign(overlay.style, {
      position: "fixed", inset: "0", zIndex: "2147483647", cursor: "crosshair",
      background: "rgba(18, 18, 22, 0.06)", userSelect: "none", touchAction: "none"
    });
    Object.assign(rectangle.style, {
      position: "absolute", display: "none", border: "2px solid #75a7ff",
      background: "rgba(86, 145, 255, 0.20)", boxSizing: "border-box", pointerEvents: "none"
    });
    overlay.tabIndex = 0;
    overlay.setAttribute("aria-label", "图匣框选区域");
    overlay.append(rectangle);
    documentRoot.append(overlay);
    overlay.focus({ preventScroll: true });

    let start = null;
    let finished = false;
    const stopEvent = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation?.();
    };
    const cleanup = (result) => {
      if (finished) return;
      finished = true;
      overlay.removeEventListener("mousedown", onDown, true);
      overlay.removeEventListener("mousemove", onMove, true);
      overlay.removeEventListener("mouseup", onUp, true);
      overlay.removeEventListener("dragstart", stopEvent, true);
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
      delete globalThis[key];
      resolve(result);
    };
    const selectionRect = (event) => {
      const left = Math.min(start.x, event.clientX);
      const top = Math.min(start.y, event.clientY);
      const right = Math.max(start.x, event.clientX);
      const bottom = Math.max(start.y, event.clientY);
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const onDown = (event) => {
      stopEvent(event);
      if (event.button !== 0) return;
      start = { x: event.clientX, y: event.clientY };
      rectangle.style.display = "block";
      Object.assign(rectangle.style, { left: `${start.x}px`, top: `${start.y}px`, width: "0px", height: "0px" });
    };
    const onMove = (event) => {
      if (!start) return;
      stopEvent(event);
      const box = selectionRect(event);
      Object.assign(rectangle.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
    };
    const onUp = (event) => {
      stopEvent(event);
      if (!start || event.button !== 0) return;
      const selection = selectionRect(event);
      const pageURL = location.href;
      const items = [];
      if (selection.width >= 4 && selection.height >= 4) {
        for (const image of document.images) {
          const rectValue = image.getBoundingClientRect();
          const style = getComputedStyle(image);
          const rect = {
            top: rectValue.top, left: rectValue.left, right: rectValue.right, bottom: rectValue.bottom,
            width: rectValue.width, height: rectValue.height
          };
          if (rect.width <= 0 || rect.height <= 0 || style.display === "none"
            || style.visibility === "hidden" || style.visibility === "collapse") continue;
          if (!intersectionTest(selection, rect)) continue;
          const anchor = image.closest("a[href]");
          items.push({
            srcURL: image.currentSrc || image.src || image.getAttribute("src") || "",
            currentSrc: image.currentSrc || "",
            src: image.getAttribute("src") || "",
            srcset: image.getAttribute("srcset") || "",
            dataSrc: image.getAttribute("data-src") || "",
            dataSrcset: image.getAttribute("data-srcset") || "",
            dataOriginal: image.getAttribute("data-original") || "",
            dataLazySrc: image.getAttribute("data-lazy-src") || "",
            dataLazySrcset: image.getAttribute("data-lazy-srcset") || "",
            linkURL: anchor?.href || "",
            pageURL,
            frameURL: pageURL,
            altText: image.getAttribute("alt") || "",
            rect
          });
        }
      }
      cleanup({ status: items.length ? "selected" : "empty", items: visualSorter(items) });
    };
    const onKey = (event) => {
      if (event.key !== "Escape") return;
      stopEvent(event);
      cleanup({ status: "canceled", reason: "escape", items: [] });
    };

    overlay.addEventListener("mousedown", onDown, true);
    overlay.addEventListener("mousemove", onMove, true);
    overlay.addEventListener("mouseup", onUp, true);
    overlay.addEventListener("dragstart", stopEvent, true);
    document.addEventListener("keydown", onKey, true);
    globalThis[key] = { cancel: (reason = "canceled") => cleanup({ status: "canceled", reason, items: [] }) };
  });
}

function selectionStartCode() {
  return `(${isolatedSelectionTask.toString()})(${JSON.stringify(SELECTION_KEY)}, ${sortVisualItems.toString()}, ${hasMeaningfulIntersection.toString()})`;
}

function selectionCancelCode(reason) {
  return `(() => { globalThis[${JSON.stringify(SELECTION_KEY)}]?.cancel?.(${JSON.stringify(reason)}); return true; })()`;
}

const SCROLL_STEP_CODE = `(() => {
  const root = document.scrollingElement || document.documentElement;
  const viewportHeight = Math.max(1, window.innerHeight || root.clientHeight || 1);
  const before = root.scrollTop;
  window.scrollBy(0, Math.max(1, Math.round(viewportHeight * 0.8)));
  return { before, scrollY: root.scrollTop, scrollHeight: root.scrollHeight, viewportHeight, imageCount: document.images.length,
    atBottom: root.scrollTop + viewportHeight >= root.scrollHeight - 4 };
})()`;

const SCROLL_SNAPSHOT_CODE = `(() => {
  const root = document.scrollingElement || document.documentElement;
  const viewportHeight = Math.max(1, window.innerHeight || root.clientHeight || 1);
  return { scrollY: root.scrollTop, scrollHeight: root.scrollHeight, viewportHeight, imageCount: document.images.length,
    atBottom: root.scrollTop + viewportHeight >= root.scrollHeight - 4 };
})()`;

class BrowserAssistController {
  constructor({ getWebContents, send, worldId = ASSIST_WORLD_ID, waitImpl = null }) {
    this.getWebContents = getWebContents;
    this.send = send;
    this.worldId = worldId;
    this.waitImpl = waitImpl;
    this.selectionGeneration = 0;
    this.selectionActive = false;
    this.autoGeneration = 0;
    this.autoActive = false;
    this.autoStep = 0;
    this.autoSettings = DEFAULT_SCROLL_SETTINGS;
    this.autoTimer = null;
    this.autoWaitResolve = null;
    this.lastScroll = null;
  }

  contents() {
    const contents = this.getWebContents();
    return contents && !contents.isDestroyed?.() ? contents : null;
  }

  execute(code, userGesture = false) {
    const contents = this.contents();
    if (!contents?.executeJavaScriptInIsolatedWorld) throw new Error("浏览器页面当前不可用");
    return contents.executeJavaScriptInIsolatedWorld(this.worldId, [{ code }], userGesture);
  }

  snapshot(reason = null, message = null) {
    return {
      selectionActive: this.selectionActive,
      autoScroll: {
        active: this.autoActive,
        step: this.autoStep,
        maxSteps: this.autoSettings.maxSteps,
        imageCount: this.lastScroll?.imageCount ?? 0,
        reason
      },
      message
    };
  }

  emit(reason = null, message = null) {
    const value = this.snapshot(reason, message);
    this.send("browser:assist-state", value);
    return value;
  }

  async startSelection() {
    this.stopAutoScroll("selection");
    await this.cancelSelection("replaced", false);
    const generation = ++this.selectionGeneration;
    this.selectionActive = true;
    this.emit("selection-started", "拖动鼠标框住图片，Esc取消");
    Promise.resolve()
      .then(() => this.execute(selectionStartCode(), true))
      .then((raw) => {
        if (generation !== this.selectionGeneration) return;
        this.selectionActive = false;
        const result = raw && typeof raw === "object" ? raw : { status: "failed", error: "框选脚本执行失败" };
        if (result.status === "selected" || result.status === "empty") {
          const items = sanitizeSelectionItems(result.items);
          this.emit("selection-finished", items.length ? `本次识别 ${items.length} 张` : "该区域没有可采集图片");
          this.send("browser:selection-result", { status: items.length ? "selected" : "empty", items });
        } else if (result.status === "failed") {
          this.execute(selectionCancelCode("failed")).catch(() => {});
          this.emit("selection-failed", result.error || "框选失败，网页操作已恢复");
        } else {
          this.emit("selection-canceled", result.reason === "escape" ? "已取消框选" : null);
        }
      })
      .catch((error) => {
        if (generation !== this.selectionGeneration) return;
        this.selectionActive = false;
        this.execute(selectionCancelCode("failed")).catch(() => {});
        this.emit("selection-failed", error?.message || "框选失败，网页操作已恢复");
      });
    return this.snapshot("selection-started");
  }

  async cancelSelection(reason = "manual", emit = true) {
    const wasActive = this.selectionActive;
    this.selectionActive = false;
    this.selectionGeneration += 1;
    if (wasActive && this.contents()) {
      await this.execute(selectionCancelCode(reason)).catch(() => {});
    }
    return emit ? this.emit("selection-canceled", reason === "manual" ? "已取消框选" : null) : this.snapshot(reason);
  }

  async startAutoScroll(settings) {
    await this.cancelSelection("auto-scroll", false);
    if (this.autoActive) return this.snapshot("already-running");
    this.autoSettings = normalizeScrollSettings(settings);
    this.autoActive = true;
    this.autoStep = 0;
    this.lastScroll = null;
    const generation = ++this.autoGeneration;
    this.contents()?.focus?.();
    this.emit("auto-started", "自动滚动中");
    this.runAutoScroll(generation).catch((error) => {
      if (generation === this.autoGeneration) this.finishAutoScroll("error", error?.message || "自动滚动已停止");
    });
    return this.snapshot("auto-started");
  }

  wait(milliseconds) {
    if (this.waitImpl) return Promise.resolve(this.waitImpl(milliseconds));
    return new Promise((resolve) => {
      this.autoWaitResolve = resolve;
      this.autoTimer = setTimeout(() => {
        this.autoTimer = null;
        this.autoWaitResolve = null;
        resolve();
      }, milliseconds);
    });
  }

  async runAutoScroll(generation) {
    let stable = 0;
    while (this.autoActive && generation === this.autoGeneration && this.autoStep < this.autoSettings.maxSteps) {
      await this.execute(SCROLL_STEP_CODE);
      if (!this.autoActive || generation !== this.autoGeneration) return;
      this.autoStep += 1;
      await this.wait(this.autoSettings.stepDelayMs);
      if (!this.autoActive || generation !== this.autoGeneration) return;
      const current = await this.execute(SCROLL_SNAPSHOT_CODE);
      const unchanged = this.lastScroll
        && Math.abs(current.scrollHeight - this.lastScroll.scrollHeight) <= 2
        && current.imageCount === this.lastScroll.imageCount
        && Math.abs(current.scrollY - this.lastScroll.scrollY) <= 2;
      stable = current.atBottom && unchanged ? stable + 1 : 0;
      this.lastScroll = current;
      this.emit("auto-progress", `自动滚动中 · ${this.autoStep} / ${this.autoSettings.maxSteps}`);
      if (stable >= this.autoSettings.stableRounds) {
        this.finishAutoScroll("stable", "页面已到底，自动滚动完成");
        return;
      }
    }
    if (this.autoActive && generation === this.autoGeneration) {
      this.finishAutoScroll("maximum", "已达到自动滚动最大次数");
    }
  }

  finishAutoScroll(reason, message) {
    this.autoActive = false;
    if (this.autoTimer) clearTimeout(this.autoTimer);
    this.autoTimer = null;
    const resolve = this.autoWaitResolve;
    this.autoWaitResolve = null;
    resolve?.();
    return this.emit(reason, message);
  }

  stopAutoScroll(reason = "manual") {
    if (!this.autoActive) return this.snapshot(reason);
    this.autoGeneration += 1;
    const labels = {
      manual: "已停止自动滚动",
      selection: "已停止滚动，可以开始框选",
      "right-click": "已停止滚动，可以右键采集"
    };
    return this.finishAutoScroll(reason, labels[reason] || null);
  }

  async stopAll(reason = "closed") {
    this.stopAutoScroll(reason);
    await this.cancelSelection(reason, false);
    return this.emit(reason);
  }
}

module.exports = {
  ASSIST_WORLD_ID,
  BrowserAssistController,
  DEFAULT_SCROLL_SETTINGS,
  SCROLL_SNAPSHOT_CODE,
  SCROLL_STEP_CODE,
  hasMeaningfulIntersection,
  normalizeScrollSettings,
  sanitizeSelectionItems,
  selectionCancelCode,
  selectionStartCode,
  sortVisualItems
};
