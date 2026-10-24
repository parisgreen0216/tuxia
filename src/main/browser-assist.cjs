const ASSIST_WORLD_ID = 1001;
const SELECTION_KEY = "__tuxiaBoxSelectionV1";
const FULL_PAGE_KEY = "__tuxiaFullPageCaptureV1";
const SELECTION_EDGE_ZONE_PX = 80;
const SELECTION_EDGE_MAX_SPEED = 18;
const { DEFAULT_SCROLL_SETTINGS, normalizeScrollSettings } = require("./settings.cjs");

function selectionEdgeVelocity(clientY, viewportHeight, zoneSize = 80, maximum = 18) {
  const height = Math.max(1, Number(viewportHeight) || 1);
  const zone = Math.max(1, Math.min(Number(zoneSize) || 80, height / 2));
  let ratio = 0;
  let direction = 0;
  if (clientY < zone) {
    ratio = Math.min(1, Math.max(0, (zone - clientY) / zone));
    direction = -1;
  } else if (clientY > height - zone) {
    ratio = Math.min(1, Math.max(0, (clientY - (height - zone)) / zone));
    direction = 1;
  }
  if (!direction || ratio <= 0) return 0;
  return direction * Math.max(1, maximum * ratio * ratio);
}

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
    return leftCenter - rightCenter || left.rect.left - right.rect.left
      || (Number(left.domOrder) || 0) - (Number(right.domOrder) || 0);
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
    .flatMap((row) => row.items.sort((left, right) => left.rect.left - right.rect.left || left.rect.top - right.rect.top
      || (Number(left.domOrder) || 0) - (Number(right.domOrder) || 0)));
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
      pictureSrcset: limitText(item?.pictureSrcset),
      linkURL: limitText(item?.linkURL),
      pageURL: limitText(item?.pageURL),
      frameURL: limitText(item?.frameURL),
      altText: limitText(item?.altText, 1024),
      domOrder: Number.isFinite(Number(item?.domOrder)) ? Number(item.domOrder) : 0,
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

function isolatedFullPageCommand(key, action) {
  const documentRoot = document.documentElement;
  if (!documentRoot) return { status: "failed", error: "页面尚未准备好", items: [] };

  const documentScrollRoot = document.scrollingElement || document.documentElement;
  const isDocumentRoot = (root) => root === documentScrollRoot || root === document.documentElement
    || (root === document.body && documentScrollRoot === document.body);
  const visibleGeometry = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0
      && rect.top < window.innerHeight && rect.left < window.innerWidth;
  };
  const isScrollable = (element) => {
    if (!element) return false;
    if (isDocumentRoot(element)) return element.scrollHeight > Math.max(1, window.innerHeight) + 4;
    const style = getComputedStyle(element);
    return element.scrollHeight > element.clientHeight + 4
      && ["auto", "scroll", "overlay"].includes(style.overflowY)
      && visibleGeometry(element);
  };
  const rootInfo = (root) => isDocumentRoot(root)
    ? { type: "document", tag: documentScrollRoot.tagName, id: documentScrollRoot.id || "", className: "" }
    : { type: "element", tag: root.tagName, id: root.id || "",
        className: typeof root.className === "string" ? root.className.slice(0, 200) : "" };
  const chooseScrollRoot = () => {
    const candidates = [];
    if (isScrollable(documentScrollRoot)) candidates.push(documentScrollRoot);
    for (const element of document.querySelectorAll("*")) {
      if (isScrollable(element)) candidates.push(element);
    }
    if (!candidates.length) return documentScrollRoot;
    const depth = (element) => {
      let value = 0;
      for (let current = element; current; current = current.parentElement) value += 1;
      return value;
    };
    const score = (element) => {
      const imageCount = isDocumentRoot(element) ? document.images.length : element.querySelectorAll("img").length;
      const viewportHeight = isDocumentRoot(element) ? window.innerHeight : element.clientHeight;
      const viewportWidth = isDocumentRoot(element) ? window.innerWidth : element.clientWidth;
      const range = Math.max(0, element.scrollHeight - viewportHeight);
      return imageCount * 1e12 + range * 1e5 + viewportWidth * viewportHeight + depth(element);
    };
    candidates.sort((left, right) => score(right) - score(left));
    return candidates[0];
  };
  const session = globalThis[key];

  if (action === "initialize") {
    session?.restore?.();
    const root = chooseScrollRoot();
    const original = { x: root.scrollLeft || 0, y: root.scrollTop || 0 };
    const state = {
      root,
      original,
      restore() {
        if (!this.root?.isConnected && !isDocumentRoot(this.root)) return false;
        this.root.scrollLeft = this.original.x;
        this.root.scrollTop = this.original.y;
        return true;
      }
    };
    globalThis[key] = state;
    root.scrollLeft = 0;
    root.scrollTop = 0;
  }

  const active = globalThis[key];
  if (!active?.root) return { status: "failed", error: "没有活动的全页采集任务", items: [] };
  const root = active.root;

  if (action === "restore") {
    const restored = active.restore();
    delete globalThis[key];
    return { status: "restored", restored, originalScroll: active.original, scrollRoot: rootInfo(root) };
  }

  if (action === "step") {
    const viewportHeight = Math.max(1, isDocumentRoot(root) ? window.innerHeight : root.clientHeight);
    const before = root.scrollTop || 0;
    root.scrollTop = before + Math.max(1, Math.round(viewportHeight * 0.8));
  }

  const rootRect = isDocumentRoot(root) ? { left: 0, top: 0 } : root.getBoundingClientRect();
  const originLeft = isDocumentRoot(root) ? 0 : rootRect.left + root.clientLeft;
  const originTop = isDocumentRoot(root) ? 0 : rootRect.top + root.clientTop;
  const scrollX = root.scrollLeft || 0;
  const scrollY = root.scrollTop || 0;
  const pageURL = location.href;
  const absoluteURL = (value) => {
    try { return value ? new URL(value, document.baseURI).href : ""; }
    catch { return ""; }
  };
  const firstSrcsetURL = (value) => absoluteURL(String(value || "").split(",")[0]?.trim().split(/\s+/)[0] || "");
  const images = isDocumentRoot(root) ? [...document.images] : [...root.querySelectorAll("img")];
  const items = [];
  images.forEach((image, domOrder) => {
    const rectValue = image.getBoundingClientRect();
    const style = getComputedStyle(image);
    if (rectValue.width <= 0 || rectValue.height <= 0 || style.display === "none"
      || style.visibility === "hidden" || style.visibility === "collapse") return;
    const pictureSrcset = [...(image.closest("picture")?.querySelectorAll("source[srcset]") || [])]
      .map((source) => source.getAttribute("srcset") || "").filter(Boolean).join(", ");
    const currentSrc = image.currentSrc || "";
    const src = image.getAttribute("src") || "";
    const dataSrc = image.getAttribute("data-src") || "";
    const dataOriginal = image.getAttribute("data-original") || "";
    const dataLazySrc = image.getAttribute("data-lazy-src") || "";
    const srcset = image.getAttribute("srcset") || "";
    const dataSrcset = image.getAttribute("data-srcset") || "";
    const dataLazySrcset = image.getAttribute("data-lazy-srcset") || "";
    const srcURL = absoluteURL(currentSrc || src || dataSrc || dataOriginal || dataLazySrc)
      || firstSrcsetURL(srcset || dataSrcset || dataLazySrcset || pictureSrcset);
    if (!srcURL && !srcset && !dataSrcset && !dataLazySrcset && !pictureSrcset) return;
    const anchor = image.closest("a[href]");
    items.push({
      srcURL, currentSrc, src, srcset, dataSrc, dataSrcset, dataOriginal, dataLazySrc, dataLazySrcset,
      pictureSrcset, linkURL: anchor?.href || "", pageURL, frameURL: pageURL,
      altText: image.getAttribute("alt") || "", domOrder,
      rect: {
        top: rectValue.top - originTop + scrollY,
        left: rectValue.left - originLeft + scrollX,
        right: rectValue.right - originLeft + scrollX,
        bottom: rectValue.bottom - originTop + scrollY,
        width: rectValue.width,
        height: rectValue.height
      }
    });
  });
  const viewportHeight = Math.max(1, isDocumentRoot(root) ? window.innerHeight : root.clientHeight);
  return {
    status: "scanned",
    items,
    scrollY: root.scrollTop || 0,
    scrollHeight: root.scrollHeight || 0,
    viewportHeight,
    imageCount: items.length,
    atBottom: (root.scrollTop || 0) + viewportHeight >= (root.scrollHeight || 0) - 4,
    originalScroll: active.original,
    scrollRoot: rootInfo(root)
  };
}

function fullPageCommandCode(action) {
  return `(${isolatedFullPageCommand.toString()})(${JSON.stringify(FULL_PAGE_KEY)}, ${JSON.stringify(action)})`;
}

function isolatedSelectionTask(key, visualSorter, intersectionTest, edgeVelocity) {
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
      background: "rgba(18, 18, 22, 0.06)", userSelect: "none", touchAction: "none", overflow: "hidden"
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
    let current = null;
    let pointer = null;
    let edgeFrame = null;
    let activeScrollRoot = document.scrollingElement || document.documentElement;
    let scrollListenerTarget = null;
    let finished = false;
    const isDocumentScrollRoot = (root) => root === document.scrollingElement
      || root === document.documentElement || (root === document.body && document.scrollingElement === document.body);
    const scrollRoot = () => activeScrollRoot || document.scrollingElement || document.documentElement;
    const scrollPosition = () => {
      const root = scrollRoot();
      return isDocumentScrollRoot(root)
        ? { x: root.scrollLeft || window.scrollX || 0, y: root.scrollTop || window.scrollY || 0 }
        : { x: root.scrollLeft || 0, y: root.scrollTop || 0 };
    };
    const scrollGeometry = () => {
      const root = scrollRoot();
      if (isDocumentScrollRoot(root)) {
        return { originLeft: 0, originTop: 0, left: 0, top: 0, right: window.innerWidth,
          bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight };
      }
      const rect = root.getBoundingClientRect();
      const originLeft = rect.left + root.clientLeft;
      const originTop = rect.top + root.clientTop;
      const left = Math.max(0, originLeft);
      const top = Math.max(0, originTop);
      const right = Math.min(window.innerWidth, originLeft + root.clientWidth);
      const bottom = Math.min(window.innerHeight, originTop + root.clientHeight);
      return { originLeft, originTop, left, top, right, bottom,
        width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
    };
    const findScrollRoot = (clientX, clientY) => {
      const isScrollable = (element) => {
        const style = getComputedStyle(element);
        return element.scrollHeight > element.clientHeight + 4
          && (style.overflowY === "auto" || style.overflowY === "scroll" || style.overflowY === "overlay");
      };
      let target = document.elementsFromPoint(clientX, clientY)
        .find((element) => element !== overlay && !overlay.contains(element));
      if (!target) {
        overlay.style.pointerEvents = "none";
        void overlay.offsetWidth;
        target = document.elementFromPoint(clientX, clientY);
        overlay.style.pointerEvents = "";
      }
      for (let element = target; element && element !== document.documentElement; element = element.parentElement) {
        if (isScrollable(element)) return element;
      }
      const containingRoots = [...document.querySelectorAll("*")].filter((element) => {
        if (!isScrollable(element)) return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0 && clientX >= rect.left && clientX <= rect.right
          && clientY >= rect.top && clientY <= rect.bottom;
      });
      if (containingRoots.length) {
        const depth = (element) => { let value = 0; for (; element; element = element.parentElement) value += 1; return value; };
        containingRoots.sort((left, right) => depth(right) - depth(left)
          || left.clientWidth * left.clientHeight - right.clientWidth * right.clientHeight);
        return containingRoots[0];
      }
      return document.scrollingElement || document.documentElement;
    };
    const documentPoint = (clientX, clientY) => {
      const scroll = scrollPosition();
      const geometry = scrollGeometry();
      return { x: clientX - geometry.originLeft + scroll.x, y: clientY - geometry.originTop + scroll.y };
    };
    const selectionRect = () => {
      const left = Math.min(start.x, current.x);
      const top = Math.min(start.y, current.y);
      const right = Math.max(start.x, current.x);
      const bottom = Math.max(start.y, current.y);
      return { left, top, right, bottom, width: right - left, height: bottom - top };
    };
    const renderRectangle = () => {
      if (!start || !current) return;
      const box = selectionRect();
      const scroll = scrollPosition();
      const geometry = scrollGeometry();
      const viewportLeft = geometry.originLeft + box.left - scroll.x;
      const viewportTop = geometry.originTop + box.top - scroll.y;
      const viewportRight = geometry.originLeft + box.right - scroll.x;
      const viewportBottom = geometry.originTop + box.bottom - scroll.y;
      const visibleLeft = Math.max(geometry.left, viewportLeft);
      const visibleTop = Math.max(geometry.top, viewportTop);
      const visibleRight = Math.min(geometry.right, viewportRight);
      const visibleBottom = Math.min(geometry.bottom, viewportBottom);
      Object.assign(rectangle.style, {
        display: visibleRight >= visibleLeft && visibleBottom >= visibleTop ? "block" : "none",
        left: `${visibleLeft}px`, top: `${visibleTop}px`,
        width: `${Math.max(0, visibleRight - visibleLeft)}px`,
        height: `${Math.max(0, visibleBottom - visibleTop)}px`,
        borderTopWidth: viewportTop >= geometry.top ? "2px" : "0px",
        borderRightWidth: viewportRight <= geometry.right ? "2px" : "0px",
        borderBottomWidth: viewportBottom <= geometry.bottom ? "2px" : "0px",
        borderLeftWidth: viewportLeft >= geometry.left ? "2px" : "0px"
      });
      rectangle.dataset.startDocumentY = String(start.y);
      rectangle.dataset.currentDocumentY = String(current.y);
      rectangle.dataset.selectionHeight = String(box.height);
    };
    const stopEdgeScroll = () => {
      if (edgeFrame !== null) cancelAnimationFrame(edgeFrame);
      edgeFrame = null;
    };
    const runEdgeScroll = () => {
      edgeFrame = null;
      if (!start || !pointer || finished) return;
      const geometry = scrollGeometry();
      const speed = edgeVelocity(pointer.y - geometry.top, geometry.height);
      if (!speed) return;
      const root = scrollRoot();
      root.scrollTop += speed;
      current = documentPoint(pointer.x, pointer.y);
      renderRectangle();
      edgeFrame = requestAnimationFrame(runEdgeScroll);
    };
    const updateEdgeScroll = () => {
      const geometry = scrollGeometry();
      if (!start || !pointer || !edgeVelocity(pointer.y - geometry.top, geometry.height)) {
        stopEdgeScroll();
        return;
      }
      if (edgeFrame === null) edgeFrame = requestAnimationFrame(runEdgeScroll);
    };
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
      scrollListenerTarget?.removeEventListener("scroll", onScroll, true);
      scrollListenerTarget = null;
      stopEdgeScroll();
      overlay.remove();
      if (previousFocus?.isConnected) previousFocus.focus?.({ preventScroll: true });
      delete globalThis[key];
      resolve(result);
    };
    const onDown = (event) => {
      stopEvent(event);
      if (event.button !== 0) return;
      pointer = { x: event.clientX, y: event.clientY };
      activeScrollRoot = findScrollRoot(pointer.x, pointer.y);
      const nextScrollListenerTarget = isDocumentScrollRoot(activeScrollRoot) ? window : activeScrollRoot;
      if (nextScrollListenerTarget !== scrollListenerTarget) {
        scrollListenerTarget?.removeEventListener("scroll", onScroll, true);
        scrollListenerTarget = nextScrollListenerTarget;
        scrollListenerTarget.addEventListener("scroll", onScroll, true);
      }
      start = documentPoint(pointer.x, pointer.y);
      current = { ...start };
      rectangle.style.display = "block";
      renderRectangle();
      updateEdgeScroll();
    };
    const onMove = (event) => {
      if (!start) return;
      stopEvent(event);
      pointer = { x: event.clientX, y: event.clientY };
      current = documentPoint(pointer.x, pointer.y);
      renderRectangle();
      updateEdgeScroll();
    };
    const onScroll = () => {
      if (!start || !pointer) return;
      current = documentPoint(pointer.x, pointer.y);
      renderRectangle();
    };
    const onUp = (event) => {
      stopEvent(event);
      if (!start || event.button !== 0) return;
      pointer = { x: event.clientX, y: event.clientY };
      current = documentPoint(pointer.x, pointer.y);
      stopEdgeScroll();
      const selection = selectionRect();
      const pageURL = location.href;
      const items = [];
      if (selection.width >= 4 && selection.height >= 4) {
        const scroll = scrollPosition();
        const geometry = scrollGeometry();
        for (const image of document.images) {
          if (!isDocumentScrollRoot(activeScrollRoot) && !activeScrollRoot.contains(image)) continue;
          const rectValue = image.getBoundingClientRect();
          const style = getComputedStyle(image);
          const rect = {
            top: rectValue.top - geometry.originTop + scroll.y,
            left: rectValue.left - geometry.originLeft + scroll.x,
            right: rectValue.right - geometry.originLeft + scroll.x,
            bottom: rectValue.bottom - geometry.originTop + scroll.y,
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
    globalThis[key] = {
      cancel: (reason = "canceled") => cleanup({ status: "canceled", reason, items: [] }),
      snapshot: () => ({
        start: start ? { ...start } : null,
        current: current ? { ...current } : null,
        selection: start && current ? selectionRect() : null,
        pointer: pointer ? { ...pointer } : null,
        edgeActive: edgeFrame !== null,
        scrollRoot: isDocumentScrollRoot(activeScrollRoot) ? { type: "document" } : {
          type: "element", tag: activeScrollRoot.tagName, id: activeScrollRoot.id,
          className: typeof activeScrollRoot.className === "string" ? activeScrollRoot.className.slice(0, 200) : ""
        }
      })
    };
  });
}

function selectionStartCode() {
  return `(${isolatedSelectionTask.toString()})(${JSON.stringify(SELECTION_KEY)}, ${sortVisualItems.toString()}, ${hasMeaningfulIntersection.toString()}, ${selectionEdgeVelocity.toString()})`;
}

function selectionCancelCode(reason) {
  return `(() => { globalThis[${JSON.stringify(SELECTION_KEY)}]?.cancel?.(${JSON.stringify(reason)}); return true; })()`;
}

const FULL_PAGE_INITIALIZE_CODE = fullPageCommandCode("initialize");
const FULL_PAGE_SCAN_CODE = fullPageCommandCode("scan");
const FULL_PAGE_STEP_CODE = fullPageCommandCode("step");
const FULL_PAGE_RESTORE_CODE = fullPageCommandCode("restore");
const SCROLL_STEP_CODE = FULL_PAGE_STEP_CODE;
const SCROLL_SNAPSHOT_CODE = FULL_PAGE_SCAN_CODE;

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
    this.fullPageItems = new Map();
    this.fullPageFinalizing = null;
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
        imageCount: this.fullPageItems.size,
        scrollRoot: this.lastScroll?.scrollRoot ?? null,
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
    await this.stopAutoScroll("selection");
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
    await this.cancelSelection("full-page", false);
    if (this.autoActive) return this.snapshot("already-running");
    if (this.fullPageFinalizing) await this.fullPageFinalizing;
    this.autoSettings = normalizeScrollSettings(settings);
    this.autoActive = true;
    this.autoStep = 0;
    this.lastScroll = null;
    this.fullPageItems = new Map();
    const generation = ++this.autoGeneration;
    this.contents()?.focus?.();
    this.send("browser:full-page-capture", { phase: "started", items: [] });
    this.emit("auto-started", "正在采集全页 · 已发现 0 张");
    this.runAutoScroll(generation).catch((error) => {
      if (generation === this.autoGeneration) this.finishAutoScroll("error", error?.message || "全页采集已停止");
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
    const initial = await this.execute(FULL_PAGE_INITIALIZE_CODE);
    this.collectFullPageItems(initial?.items);
    this.lastScroll = { ...initial, imageCount: this.fullPageItems.size };
    this.emit("auto-progress", `正在采集全页 · 已发现 ${this.fullPageItems.size} 张`);
    let stable = 0;
    while (this.autoActive && generation === this.autoGeneration && this.autoStep < this.autoSettings.maxSteps) {
      await this.wait(this.autoSettings.stepDelayMs);
      if (!this.autoActive || generation !== this.autoGeneration) return;
      const current = await this.execute(FULL_PAGE_SCAN_CODE);
      this.collectFullPageItems(current?.items);
      current.imageCount = this.fullPageItems.size;
      const unchanged = this.lastScroll
        && Math.abs(current.scrollHeight - this.lastScroll.scrollHeight) <= 2
        && current.imageCount === this.lastScroll.imageCount
        && Math.abs(current.scrollY - this.lastScroll.scrollY) <= 2;
      stable = current.atBottom && unchanged ? stable + 1 : 0;
      this.lastScroll = current;
      this.emit("auto-progress", `正在采集全页 · 已发现 ${this.fullPageItems.size} 张`);
      if (stable >= this.autoSettings.stableRounds) {
        await this.finishAutoScroll("stable", `全页采集完成 · 共 ${this.fullPageItems.size} 张`);
        return;
      }
      await this.execute(FULL_PAGE_STEP_CODE);
      if (!this.autoActive || generation !== this.autoGeneration) return;
      this.autoStep += 1;
    }
    if (this.autoActive && generation === this.autoGeneration) {
      await this.finishAutoScroll("maximum", `已达到采集上限 · 共发现 ${this.fullPageItems.size} 张`);
    }
  }

  collectFullPageItems(value) {
    const scanned = sanitizeSelectionItems(value);
    const added = [];
    for (const item of scanned) {
      const key = item.srcURL;
      if (!key) continue;
      if (!this.fullPageItems.has(key)) added.push(item);
      this.fullPageItems.set(key, item);
    }
    if (added.length) this.send("browser:full-page-capture", { phase: "batch", items: added });
    return added;
  }

  async finalizeFullPage(reason, message) {
    if (this.fullPageFinalizing) return this.fullPageFinalizing;
    this.fullPageFinalizing = (async () => {
      if (this.contents()) {
        const finalScan = await this.execute(FULL_PAGE_SCAN_CODE).catch(() => null);
        this.collectFullPageItems(finalScan?.items);
        await this.execute(FULL_PAGE_RESTORE_CODE).catch(() => null);
      }
      const items = sortVisualItems([...this.fullPageItems.values()]);
      this.send("browser:full-page-capture", { phase: "finished", reason, items });
      return this.emit(reason, message);
    })().finally(() => { this.fullPageFinalizing = null; });
    return this.fullPageFinalizing;
  }

  finishAutoScroll(reason, message) {
    this.autoActive = false;
    if (this.autoTimer) clearTimeout(this.autoTimer);
    this.autoTimer = null;
    const resolve = this.autoWaitResolve;
    this.autoWaitResolve = null;
    resolve?.();
    return this.finalizeFullPage(reason, message);
  }

  stopAutoScroll(reason = "manual") {
    if (!this.autoActive) return this.fullPageFinalizing || Promise.resolve(this.snapshot(reason));
    this.autoGeneration += 1;
    const labels = {
      manual: `已停止采集 · 保留 ${this.fullPageItems.size} 张`,
      selection: `已停止全页采集 · 保留 ${this.fullPageItems.size} 张，可以开始框选`,
      "right-click": `已停止全页采集 · 保留 ${this.fullPageItems.size} 张，可以右键采集`
    };
    return this.finishAutoScroll(reason, labels[reason] || null);
  }

  async stopAll(reason = "closed") {
    await this.stopAutoScroll(reason);
    await this.cancelSelection(reason, false);
    return this.emit(reason);
  }
}

module.exports = {
  ASSIST_WORLD_ID,
  BrowserAssistController,
  DEFAULT_SCROLL_SETTINGS,
  FULL_PAGE_INITIALIZE_CODE,
  FULL_PAGE_RESTORE_CODE,
  FULL_PAGE_SCAN_CODE,
  FULL_PAGE_STEP_CODE,
  SCROLL_SNAPSHOT_CODE,
  SCROLL_STEP_CODE,
  SELECTION_EDGE_MAX_SPEED,
  SELECTION_EDGE_ZONE_PX,
  hasMeaningfulIntersection,
  normalizeScrollSettings,
  sanitizeSelectionItems,
  selectionCancelCode,
  selectionEdgeVelocity,
  selectionStartCode,
  sortVisualItems
};
