import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  BROWSER_PARTITION,
  BrowserModeController,
  imageContextFromParams,
  normalizeBrowserUrl
} from "../src/main/browser-mode.cjs";

class MockWebContents extends EventEmitter {
  constructor() {
    super();
    this.url = "";
    this.closed = false;
    this.reloaded = false;
    this.history = { back: false, forward: false };
    this.navigationHistory = {
      canGoBack: () => this.history.back,
      canGoForward: () => this.history.forward,
      goBack: () => { this.wentBack = true; },
      goForward: () => { this.wentForward = true; }
    };
  }
  async loadURL(url) { this.url = url; }
  getURL() { return this.url; }
  reload() { this.reloaded = true; }
  setWindowOpenHandler(handler) { this.windowOpenHandler = handler; }
  async executeJavaScriptInIsolatedWorld(worldId, scripts) {
    this.executions ??= [];
    this.executions.push({ worldId, scripts });
    const code = scripts[0].code;
    if (code.includes("isolatedSelectionTask")) {
      return new Promise((resolve) => { this.selectionResolve = resolve; });
    }
    if (code.includes("?.cancel?.")) {
      this.selectionResolve?.({ status: "canceled", reason: "navigation", items: [] });
      this.selectionResolve = null;
      return true;
    }
    if (code.includes("scrollBy")) return {};
    return { scrollY: 0, scrollHeight: 800, viewportHeight: 800, imageCount: 0, atBottom: true };
  }
  isDestroyed() { return this.closed; }
  close() { this.closed = true; }
}

class MockWebContentsView {
  constructor(options) { this.options = options; this.webContents = new MockWebContents(); }
  setBounds(bounds) { this.bounds = bounds; }
}

function harness() {
  const sent = [];
  const childViews = [];
  const persistentSession = {
    cookie: "kept",
    setPermissionCheckHandler(handler) { this.checkPermission = handler; },
    setPermissionRequestHandler(handler) { this.requestPermission = handler; }
  };
  const partitions = [];
  const hostWindow = {
    isDestroyed: () => false,
    contentView: {
      addChildView: (view) => childViews.push(view),
      removeChildView: (view) => childViews.splice(childViews.indexOf(view), 1)
    }
  };
  const controller = new BrowserModeController({
    WebContentsView: MockWebContentsView,
    session: { fromPartition: (partition) => { partitions.push(partition); return persistentSession; } },
    hostWindow,
    send: (channel, payload) => sent.push({ channel, payload })
  });
  return { controller, childViews, partitions, persistentSession, sent };
}

test('提交分页地址时仍在加载则保持加载状态，停止加载后才报告完成',async()=>{
  const {controller,sent}=harness();await controller.open('https://example.com/');
  const contents=controller.view.webContents;contents.isLoadingMainFrame=()=>true;
  contents.emit('did-navigate',{},'https://example.com/?page=2');assert.equal(sent.at(-1).payload.status,'loading');
  contents.isLoadingMainFrame=()=>false;contents.emit('did-stop-loading');assert.equal(sent.at(-1).payload.status,'loaded');controller.close();
});

test('分页HTTP错误保留真实状态，权限和限流不能按正常正文读取',async()=>{
 for(const [status,code]of [[401,'browser-verification'],[403,'browser-verification'],[429,'rate-limited'],[503,'http-error']]){
  const {controller}=harness();await controller.open('https://example.test/page');
  const contents=controller.view.webContents;contents.isLoadingMainFrame=()=>false;
  contents.emit('did-navigate',{},contents.url,status);
  await assert.rejects(controller.snapshot(),e=>e.code===code&&e.status===status);controller.close();
 }
});

test("浏览器模式创建和销毁WebContentsView并使用独立持久化Session", async () => {
  const value = harness();
  await value.controller.open("example.test");
  assert.equal(value.childViews.length, 1);
  assert.deepEqual(value.partitions, [BROWSER_PARTITION]);
  assert.equal(BROWSER_PARTITION, "persist:tuxia-browser");
  const contents = value.controller.view.webContents;
  value.controller.close();
  assert.equal(value.childViews.length, 0);
  assert.equal(contents.closed, true);
});

test("浏览器View启用隔离、安全沙箱且不设置preload", async () => {
  const { controller } = harness();
  await controller.open();
  const preferences = controller.view.options.webPreferences;
  assert.equal(preferences.nodeIntegration, false);
  assert.equal(preferences.contextIsolation, true);
  assert.equal(preferences.sandbox, true);
  assert.equal(preferences.webSecurity, true);
  assert.equal("preload" in preferences, false);
});

test("地址、后退、前进和刷新使用navigationHistory", async () => {
  const { controller } = harness();
  await controller.open("example.test/gallery");
  assert.equal(controller.view.webContents.url, "https://example.test/gallery");
  controller.view.webContents.history = { back: true, forward: true };
  controller.back(); controller.forward(); controller.reload();
  assert.equal(controller.view.webContents.wentBack, true);
  assert.equal(controller.view.webContents.wentForward, true);
  assert.equal(controller.view.webContents.reloaded, true);
});

test("加载失败向主界面发送明确状态", async () => {
  const { controller, sent } = harness();
  await controller.open();
  controller.view.webContents.emit("did-fail-load", {}, -105, "NAME_NOT_RESOLVED", "https://bad.test/", true);
  assert.equal(sent.at(-1).channel, "browser:state");
  assert.equal(sent.at(-1).payload.status, "failed");
  assert.equal(sent.at(-1).payload.error, "NAME_NOT_RESOLVED");
});

test("图片右键进入采集，普通文本右键被忽略且原生菜单被阻止", async () => {
  const { controller, sent } = harness();
  await controller.open();
  let prevented = 0;
  controller.view.webContents.emit("context-menu", { preventDefault: () => { prevented += 1; } }, { mediaType: "none", pageURL: "https://example.test" });
  controller.view.webContents.emit("context-menu", { preventDefault: () => { prevented += 1; } }, {
    mediaType: "image", srcURL: "https://example.test/thumb.jpg", linkURL: "https://example.test/image?id=1",
    pageURL: "https://example.test/gallery", frameURL: "https://example.test/gallery", hasImageContents: true
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(prevented, 2);
  assert.equal(sent.filter((item) => item.channel === "browser:image-context").length, 1);
  assert.equal(sent.at(-1).payload.linkURL, "https://example.test/image?id=1");
});

test("所有敏感权限默认拒绝", async () => {
  const { controller, persistentSession } = harness();
  await controller.open();
  assert.equal(persistentSession.checkPermission(), false);
  let granted = true;
  persistentSession.requestPermission(null, "media", (value) => { granted = value; });
  assert.equal(granted, false);
});

test("target=_blank被拦截并安排在当前View导航", async () => {
  const { controller } = harness();
  await controller.open();
  const result = controller.view.webContents.windowOpenHandler({ url: "https://example.test/next" });
  assert.deepEqual(result, { action: "deny" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.view.webContents.url, "https://example.test/next");
});

test('正常分页期间的新窗口不能把相册替换为无关广告',async()=>{
  const {controller}=harness();await controller.open('https://example.test/album?page=7');
  controller.pageNavigationTarget='https://example.test/album?page=3';
  assert.deepEqual(controller.view.webContents.windowOpenHandler({url:'https://ads.example/popup'}),{action:'deny'});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(controller.view.webContents.url,'https://example.test/album?page=7');
  controller.view.webContents.windowOpenHandler({url:controller.pageNavigationTarget});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(controller.view.webContents.url,'https://example.test/album?page=3');
});

test("第三方页面发起的非HTTP导航被阻止", async () => {
  const { controller, sent } = harness();
  await controller.open();
  let prevented = false;
  controller.view.webContents.emit("will-navigate", {
    url: "file:///C:/Users/admin/secret.txt",
    preventDefault: () => { prevented = true; }
  });
  assert.equal(prevented, true);
  assert.equal(sent.at(-1).payload.status, "failed");
});

test("Session对象在浏览器模式重新打开后保持Cookie状态", async () => {
  const value = harness();
  await value.controller.open();
  value.controller.close();
  await value.controller.open();
  assert.equal(value.controller.browserSession, value.persistentSession);
  assert.equal(value.controller.browserSession.cookie, "kept");
  assert.deepEqual(value.partitions, [BROWSER_PARTITION, BROWSER_PARTITION]);
});

test("URL和图片上下文只接受HTTP或HTTPS", () => {
  assert.equal(normalizeBrowserUrl("example.test"), "https://example.test/");
  assert.throws(() => normalizeBrowserUrl("file:///C:/secret.txt"));
  assert.equal(imageContextFromParams({ mediaType: "none", srcURL: "https://example.test/a.jpg" }), null);
  assert.equal(imageContextFromParams({ mediaType: "image", srcURL: "file:///C:/secret.jpg" }), null);
});

test("框选辅助脚本运行在1001隔离世界，页面导航后立即清理", async () => {
  const { controller, sent } = harness();
  await controller.open();
  await controller.startSelection();
  assert.equal(controller.assist.selectionActive, true);
  assert.equal(controller.view.webContents.executions[0].worldId, 1001);
  assert.equal(controller.view.options.webPreferences.preload, undefined);

  controller.view.webContents.emit("did-start-navigation", {}, "https://example.test/new", false, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.assist.selectionActive, false);
  assert.equal(sent.some((item) => item.channel === "browser:assist-state"), true);
});

test("右键采集前先结束全页采集，完成事件先于右键切换事件", async () => {
  const { controller, sent } = harness();
  await controller.open();
  await controller.startAutoScroll({ maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.assist.autoActive, true);
  controller.view.webContents.emit("context-menu", { preventDefault() {} }, {
    mediaType: "image", srcURL: "https://example.test/a.jpg", pageURL: "https://example.test/gallery"
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.assist.autoActive, false);
  assert.equal(sent.filter((item) => item.channel === "browser:image-context").length, 1);
  assert.equal(sent.filter((item) => item.channel === "browser:selection-result").length, 0);
  assert.ok(sent.findIndex((item) => item.payload?.phase === "finished")
    < sent.findIndex((item) => item.channel === "browser:image-context"));
});

test("WebContents意外销毁时立即清理自动滚动计时器", async () => {
  const { controller } = harness();
  await controller.open();
  await controller.startAutoScroll({ maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.assist.autoActive, true);
  controller.view.webContents.closed = true;
  controller.view.webContents.emit("destroyed");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(controller.assist.autoActive, false);
  assert.equal(controller.assist.autoTimer, null);
  assert.equal(controller.assist.autoWaitResolve, null);
});
