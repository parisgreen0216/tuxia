const BROWSER_PARTITION = "persist:tuxia-browser";
const { BrowserAssistController } = require("./browser-assist.cjs");

function normalizeBrowserUrl(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const candidate = /^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`;
  const url = new URL(candidate);
  if (!["http:", "https:"].includes(url.protocol)) throw new Error("浏览器只允许访问 HTTP 或 HTTPS 地址");
  return url.href;
}

function imageContextFromParams(params) {
  if (params?.mediaType !== "image" || !params.srcURL) return null;
  let srcURL;
  try { srcURL = normalizeBrowserUrl(params.srcURL); } catch { return null; }
  if (!srcURL) return null;
  let linkURL = null;
  try { linkURL = params.linkURL ? normalizeBrowserUrl(params.linkURL) : null; } catch { linkURL = null; }
  let pageURL = null;
  let frameURL = null;
  try { pageURL = params.pageURL ? normalizeBrowserUrl(params.pageURL) : null; } catch {}
  try { frameURL = params.frameURL ? normalizeBrowserUrl(params.frameURL) : null; } catch {}
  return {
    srcURL,
    linkURL,
    pageURL,
    frameURL,
    hasImageContents: Boolean(params.hasImageContents),
    altText: typeof params.altText === "string" ? params.altText : ""
  };
}

function sanitizeBounds(value) {
  const number = (item) => Math.max(0, Math.round(Number(item) || 0));
  return { x: number(value?.x), y: number(value?.y), width: number(value?.width), height: number(value?.height) };
}

class BrowserModeController {
  constructor({ WebContentsView, session, hostWindow, send }) {
    this.WebContentsView = WebContentsView;
    this.sessionModule = session;
    this.hostWindow = hostWindow;
    this.send = send;
    this.view = null;
    this.browserSession = null;
    this.acceptingCaptures = false;
    this.bounds = { x: 0, y: 0, width: 0, height: 0 };
    this.assist = new BrowserAssistController({
      getWebContents: () => this.view?.webContents ?? null,
      send: this.send
    });
  }

  configureSession() {
    this.browserSession = this.sessionModule.fromPartition(BROWSER_PARTITION);
    this.browserSession.setPermissionCheckHandler(() => false);
    this.browserSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    return this.browserSession;
  }

  state(status = "ready", extra = {}) {
    const contents = this.view?.webContents;
    return {
      active: Boolean(this.view),
      status,
      url: contents?.getURL?.() || "",
      canGoBack: Boolean(contents?.navigationHistory?.canGoBack?.()),
      canGoForward: Boolean(contents?.navigationHistory?.canGoForward?.()),
      ...extra
    };
  }

  emitState(status, extra) {
    const value = this.state(status, extra);
    this.send("browser:state", value);
    return value;
  }

  create() {
    if (this.view) return this.view;
    const browserSession = this.configureSession();
    this.view = new this.WebContentsView({
      webPreferences: {
        session: browserSession,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false
      }
    });
    this.view.setBounds(this.bounds);
    this.hostWindow.contentView.addChildView(this.view);
    this.acceptingCaptures = true;
    const contents = this.view.webContents;

    contents.on("context-menu", (event, params) => {
      event.preventDefault();
      if (!this.acceptingCaptures) return;
      const context = imageContextFromParams(params);
      if (context) {
        const finishingFullPage = this.assist.autoActive || this.assist.fullPageFinalizing;
        const sendContext = () => {
          if (this.acceptingCaptures) this.send("browser:image-context", context);
        };
        if (finishingFullPage) Promise.resolve(this.assist.stopAutoScroll("right-click")).then(sendContext).catch(() => {});
        else sendContext();
      }
    });
    contents.on("did-start-navigation", (_event, _url, _isInPlace, isMainFrame) => {
      if (isMainFrame !== false) this.assist.stopAll("navigation").catch(() => {});
    });
    contents.once("destroyed", () => this.assist.stopAll("destroyed").catch(() => {}));
    contents.on("did-start-loading", () => this.emitState("loading"));
    contents.on("did-stop-loading", () => this.emitState("loaded"));
    contents.on("did-navigate", (_event, url) => this.emitState("loaded", { url }));
    contents.on("did-navigate-in-page", (_event, url) => this.emitState("loaded", { url }));
    contents.on("will-navigate", (event) => {
      try { normalizeBrowserUrl(event.url); }
      catch {
        event.preventDefault();
        this.emitState("failed", { url: event.url || "", error: "已阻止非网页地址" });
      }
    });
    contents.on("did-fail-load", (_event, code, description, url, isMainFrame) => {
      if (isMainFrame !== false && code !== -3) this.emitState("failed", { url, error: description || `错误 ${code}` });
    });
    contents.setWindowOpenHandler(({ url }) => {
      queueMicrotask(() => { this.navigate(url).catch((error) => this.emitState("failed", { url, error: error.message })); });
      return { action: "deny" };
    });
    return this.view;
  }

  async open(url) {
    this.create();
    this.acceptingCaptures = true;
    if (url) await this.navigate(url);
    return this.state(url ? "loading" : "ready");
  }

  async navigate(value) {
    if (!this.view) this.create();
    const url = normalizeBrowserUrl(value);
    if (!url) return this.state("ready");
    this.emitState("loading", { url });
    await this.view.webContents.loadURL(url);
    return this.state("loaded", { url: this.view.webContents.getURL() || url });
  }

  back() {
    const history = this.view?.webContents.navigationHistory;
    if (history?.canGoBack()) history.goBack();
    return this.state();
  }

  forward() {
    const history = this.view?.webContents.navigationHistory;
    if (history?.canGoForward()) history.goForward();
    return this.state();
  }

  reload() {
    this.assist.stopAll("navigation").catch(() => {});
    this.view?.webContents.reload();
    return this.state("loading");
  }

  setBounds(value) {
    this.bounds = sanitizeBounds(value);
    if (this.view) this.view.setBounds(this.bounds);
    return this.bounds;
  }

  startSelection() {
    if (!this.acceptingCaptures) throw new Error("浏览器采集当前不可用");
    return this.assist.startSelection();
  }

  cancelSelection() {
    return this.assist.cancelSelection();
  }

  startAutoScroll(settings) {
    if (!this.acceptingCaptures) throw new Error("浏览器采集当前不可用");
    return this.assist.startAutoScroll(settings);
  }

  stopAutoScroll() {
    return this.assist.stopAutoScroll();
  }

  async stopCapturing() {
    this.acceptingCaptures = false;
    await this.assist.stopAll("finish");
    return this.state("resolving");
  }

  close() {
    if (!this.view) return { active: false };
    this.acceptingCaptures = false;
    this.assist.stopAll("closed").catch(() => {});
    const view = this.view;
    this.view = null;
    if (!this.hostWindow.isDestroyed?.()) this.hostWindow.contentView.removeChildView(view);
    if (!view.webContents.isDestroyed?.()) view.webContents.close();
    return { active: false };
  }
}

module.exports = {
  BROWSER_PARTITION,
  BrowserModeController,
  imageContextFromParams,
  normalizeBrowserUrl,
  sanitizeBounds
};
