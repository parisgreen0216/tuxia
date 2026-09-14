const { app, BrowserWindow, session, WebContentsView } = require("electron");
const fs = require("node:fs/promises");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { BrowserModeController } = require("../src/main/browser-mode.cjs");
const { DownloadManager } = require("../src/main/download-manager.cjs");
const { ImageProbeService } = require("../src/main/image-probe.cjs");
const { PageFetcher } = require("../src/main/page-fetcher.cjs");
const { DOMParser } = require("linkedom");
const sharp = require("sharp");
const reportArgument = process.argv.find((value) => value.startsWith("--report-path="));
const reportPath = reportArgument ? reportArgument.slice("--report-path=".length) : null;

function pngHeader(width, height) {
  const header = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "ascii");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

async function run() {
  const waitFor = async (predicate, message, attempts = 200) => {
    for (let index = 0; index < attempts; index += 1) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(message);
  };
  const webpFixture = await sharp({ create: { width: 48, height: 32, channels: 4, background: { r: 50, g: 120, b: 190, alpha: 1 } } })
    .webp({ lossless: true }).toBuffer();
  const server = http.createServer((request, response) => {
    if (request.url === "/redirect") {
      response.writeHead(302, { Location: "/gallery" });
      response.end();
      return;
    }
    if (request.url === "/gallery") {
      const images = Array.from({ length: 40 }, (_, index) => `<a href="/original/${index}"><img src="/thumb/${index}.png" alt="图${index}"></a>`).join("");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>图匣5B测试页</title><style>
        body{margin:0}.grid{display:grid;grid-template-columns:repeat(4,180px);gap:12px;padding:10px;width:756px}
        .grid img{display:block;width:180px;height:120px;object-fit:cover}.hidden-test{display:none}
      </style><body><div class="grid" id="grid">${images}</div><img class="hidden-test" src="/thumb/98.png" alt="隐藏图">
      <button id="reveal">显示点击后大图</button><div id="lazySentinel" style="height:2px"></div><script>
        reveal.onclick=()=>{const image=new Image();image.id='revealed';image.src='/original/99';image.style='width:300px;height:200px';document.body.append(image)};
        let lazyAdded=false;const addLazy=()=>{if(lazyAdded)return;lazyAdded=true;const target=document.getElementById('grid');
          for(let index=40;index<45;index+=1){const a=document.createElement('a');a.href='/original/'+index;const img=new Image();img.src='/thumb/'+index+'.png';img.alt='图'+index;a.append(img);target.append(a)}};
        addEventListener('scroll',()=>{if(scrollY>=100)addLazy()});
        new IntersectionObserver(entries=>{if(entries.some(entry=>entry.isIntersecting))addLazy()}).observe(document.getElementById('lazySentinel'));
      </script></body>`);
      return;
    }
    if (request.url === "/webp-gallery") {
      const images = Array.from({ length: 20 }, (_, index) => `<img src="/webp/${index}.webp" alt="WebP ${index}">`).join("");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>WebP验收页</title>${images}`);
      return;
    }
    if (/^\/webp\/\d+\.webp$/.test(request.url)) {
      response.writeHead(200, { "Content-Type": "image/webp", "Content-Length": webpFixture.length });
      response.end(webpFixture);
      return;
    }
    const match = request.url.match(/^\/(thumb|original)\/(\d+)(?:\.png)?$/);
    if (match) {
      const large = match[1] === "original";
      const body = pngHeader(large ? 6000 : 300, large ? 4000 : 200);
      response.writeHead(200, { "Content-Type": "image/png", "Content-Length": body.length });
      response.end(body);
      return;
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const hostWindow = new BrowserWindow({ show: true, width: 1000, height: 700 });
  await hostWindow.loadFile(path.join(__dirname, "..", "index.html"));
  const browserUiModuleUrl = pathToFileURL(path.join(__dirname, "../src/renderer/browser-ui.js")).href;
  const initialLayout = await hostWindow.webContents.executeJavaScript(`(async () => {
    const { createBrowserUI } = await import(${JSON.stringify(browserUiModuleUrl)});
    const reports = [];
    const ui = createBrowserUI({
      onBounds: (bounds) => reports.push(bounds), onBack() {}, onForward() {}, onReload() {}, onNavigate() {},
      onFinish() {}, onReturn() {}, onStartSelection() {}, onCancelSelection() {}, onStartAutoScroll() {},
      onStopAutoScroll() {}, onSaveScrollSettings: async (value) => value
    });
    globalThis.__tuxiaLayoutSmoke = { reports, ui };
    ui.show(${JSON.stringify(`${baseUrl}/gallery`)});
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const panel = document.querySelector('#browserScrollSettingsPanel');
    const viewport = document.querySelector('#browserViewport');
    const rect = viewport.getBoundingClientRect();
    return { panelHidden: panel.classList.contains('hidden'), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, lastReport: reports.at(-1) };
  })()`);
  if (!initialLayout.panelHidden || initialLayout.rect.width <= 0 || initialLayout.rect.height <= 0
    || JSON.stringify(initialLayout.rect) !== JSON.stringify(initialLayout.lastReport)) {
    throw new Error(`设置面板隐藏时真实网页布局无效：${JSON.stringify(initialLayout)}`);
  }
  const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-5a-download-"));
  const normalOutputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-normal-download-"));
  const webpOriginalDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-webp-original-"));
  const webpJpgDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-webp-jpg-"));
  const sentContexts = [];
  const sentSelections = [];
  const assistStates = [];
  const controller = new BrowserModeController({
    WebContentsView,
    session,
    hostWindow,
    send: (channel, payload) => {
      if (channel === "browser:image-context") sentContexts.push(payload);
      if (channel === "browser:selection-result") sentSelections.push(payload);
      if (channel === "browser:assist-state") assistStates.push(payload);
    }
  });

  try {
    const page = await new PageFetcher({ userAgent: "Mozilla/5.0 Chrome/ElectronSmoke" }).fetchHtml(`${baseUrl}/redirect`);
    const { collectImagesFromHtml } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/collector.js")).href);
    const normalCollected = collectImagesFromHtml(page.html, page.finalUrl, { parser: new DOMParser() });
    if (page.finalUrl !== `${baseUrl}/gallery` || normalCollected.images.length !== 41
      || normalCollected.images.some((item) => item.sourcePage !== page.finalUrl)) {
      throw new Error("主进程HTML直取、重定向或来源页传递错误");
    }
    const normalProbe = new ImageProbeService({ concurrency: 6 });
    const normalProbeResult = await normalProbe.probeBatch(
      normalCollected.images.map((item) => ({ url: item.url, sourcePage: item.sourcePage })),
      "normal-smoke"
    );
    const normalManager = new DownloadManager({ concurrency: 3, maxAttempts: 1 });
    const normalDownload = await normalManager.start({
      directory: normalOutputDirectory,
      startNumber: 1,
      items: normalCollected.images.slice(0, 3)
    });
    if (normalProbeResult.results.filter((item) => item.ok).length !== 41 || normalDownload.successCount !== 3) {
      throw new Error("普通模式尺寸探测或下载链路错误");
    }

    const webpPage = await new PageFetcher({ userAgent: "Mozilla/5.0 Chrome/ElectronSmoke" }).fetchHtml(`${baseUrl}/webp-gallery`);
    const webpCollected = collectImagesFromHtml(webpPage.html, webpPage.finalUrl, { parser: new DOMParser() });
    if (webpCollected.images.length !== 20 || webpCollected.images.some((item) => item.format !== "WEBP")) {
      throw new Error("WebP验收页抓取结果错误");
    }
    const webpManager = new DownloadManager({ concurrency: 4, maxAttempts: 1 });
    const webpOriginalResult = await webpManager.start({
      directory: webpOriginalDirectory, startNumber: 1, items: webpCollected.images, webpSaveMode: "original"
    });
    const webpJpgResult = await webpManager.start({
      directory: webpJpgDirectory, startNumber: 1, items: webpCollected.images, webpSaveMode: "jpg"
    });
    const webpOriginalFiles = (await fs.readdir(webpOriginalDirectory)).sort();
    const webpJpgFiles = (await fs.readdir(webpJpgDirectory)).sort();
    const convertedMetadata = await sharp(path.join(webpJpgDirectory, "001.jpg")).metadata();
    if (webpOriginalResult.successCount !== 20 || webpJpgResult.successCount !== 20
      || !webpOriginalFiles.every((name) => name.endsWith(".webp"))
      || !webpJpgFiles.every((name) => name.endsWith(".jpg"))
      || webpOriginalFiles.some((name) => name.endsWith(".part"))
      || webpJpgFiles.some((name) => name.endsWith(".part"))
      || convertedMetadata.width !== 48 || convertedMetadata.height !== 32) {
      throw new Error("Electron内WebP保持原格式或转JPG验收失败");
    }

    controller.setBounds(initialLayout.rect);
    await controller.open(`${baseUrl}/gallery`);
    if (controller.view.getBounds().height <= 0 || JSON.stringify(controller.view.getBounds()) !== JSON.stringify(initialLayout.rect)) {
      throw new Error("真实Renderer bounds没有写入WebContentsView");
    }
    const renderedPage = await controller.view.webContents.capturePage();
    if (renderedPage.getSize().width <= 0 || renderedPage.getSize().height <= 0 || renderedPage.toPNG().length < 100) {
      throw new Error("真实网页区域未能产生有效WebContents截图");
    }

    const panelLayouts = await hostWindow.webContents.executeJavaScript(`(async () => {
      const state = globalThis.__tuxiaLayoutSmoke; const panel = document.querySelector('#browserScrollSettingsPanel');
      const viewport = document.querySelector('#browserViewport');
      const read = () => { const rect = viewport.getBoundingClientRect(); state.ui.reportBounds(); return { hidden: panel.classList.contains('hidden'), rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, report: state.reports.at(-1) }; };
      panel.classList.remove('hidden');
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); const shown = read();
      panel.classList.add('hidden');
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); const hiddenAgain = read();
      return { shown, hiddenAgain };
    })()`);
    if (panelLayouts.shown.hidden || !panelLayouts.hiddenAgain.hidden
      || panelLayouts.shown.rect.height >= panelLayouts.hiddenAgain.rect.height) {
      throw new Error(`设置面板显隐状态或空间分配错误：${JSON.stringify(panelLayouts)}`);
    }
    for (const layout of [panelLayouts.shown, panelLayouts.hiddenAgain]) {
      if (layout.rect.width <= 0 || layout.rect.height <= 0 || JSON.stringify(layout.rect) !== JSON.stringify(layout.report)) {
        throw new Error(`设置面板显隐后的真实网页布局无效：${JSON.stringify(panelLayouts)}`);
      }
    }
    controller.setBounds(panelLayouts.hiddenAgain.rect);

    hostWindow.setSize(1120, 760);
    await waitFor(async () => {
      const value = await hostWindow.webContents.executeJavaScript(`globalThis.__tuxiaLayoutSmoke.reports.at(-1)`);
      return value?.width > initialLayout.rect.width && value?.height > 0;
    }, "窗口缩放后没有上报新的网页区域");
    const resizedBounds = await hostWindow.webContents.executeJavaScript(`globalThis.__tuxiaLayoutSmoke.reports.at(-1)`);
    controller.setBounds(resizedBounds);
    if (JSON.stringify(controller.view.getBounds()) !== JSON.stringify(resizedBounds)) throw new Error("窗口缩放后View bounds不同步");

    hostWindow.maximize();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const maximizedBounds = await hostWindow.webContents.executeJavaScript(`(() => { globalThis.__tuxiaLayoutSmoke.ui.reportBounds(); return globalThis.__tuxiaLayoutSmoke.reports.at(-1); })()`);
    controller.setBounds(maximizedBounds);
    if (maximizedBounds.width <= 0 || maximizedBounds.height <= 0 || JSON.stringify(controller.view.getBounds()) !== JSON.stringify(maximizedBounds)) {
      throw new Error("窗口最大化后View bounds不同步");
    }
    hostWindow.unmaximize();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const restoredBounds = await hostWindow.webContents.executeJavaScript(`(() => { globalThis.__tuxiaLayoutSmoke.ui.reportBounds(); return globalThis.__tuxiaLayoutSmoke.reports.at(-1); })()`);
    controller.setBounds(restoredBounds);
    if (restoredBounds.width <= 0 || restoredBounds.height <= 0 || JSON.stringify(controller.view.getBounds()) !== JSON.stringify(restoredBounds)) {
      throw new Error("窗口恢复后View bounds不同步");
    }
    const security = await controller.view.webContents.executeJavaScript(`({
      nodeRequire: typeof require,
      nodeProcess: typeof process,
      tuxiaApi: typeof window.tuxiaDesktop,
      imageCount: document.images.length,
      lazyType: typeof addLazy
    })`);
    if (security.nodeRequire !== "undefined" || security.nodeProcess !== "undefined" || security.tuxiaApi !== "undefined") {
      throw new Error(`第三方页面隔离失败：${JSON.stringify(security)}`);
    }
    if (security.imageCount !== 41 || security.lazyType !== "function") throw new Error(`测试页初始化错误：${JSON.stringify(security)}`);

    const isolatedSecurity = await controller.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `({
      nodeRequire: typeof require, nodeProcess: typeof process, tuxiaApi: typeof globalThis.tuxiaDesktop
    })` }]);
    if (isolatedSecurity.nodeRequire !== "undefined" || isolatedSecurity.nodeProcess !== "undefined" || isolatedSecurity.tuxiaApi !== "undefined") {
      throw new Error(`框选隔离世界安全边界失败：${JSON.stringify(isolatedSecurity)}`);
    }

    await controller.startSelection();
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`Boolean(document.querySelector('[aria-label="图匣框选区域"]'))`),
      "框选覆盖层未出现"
    );
    await controller.view.webContents.executeJavaScript(`(() => {
      const overlay=document.querySelector('[aria-label="图匣框选区域"]');
      const images=[...document.querySelectorAll('#grid img')].slice(0,12);
      const first=images[0].getBoundingClientRect();const last=images[11].getBoundingClientRect();
      const fire=(type,x,y)=>overlay.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y}));
      fire('mousedown',first.left+2,first.top+2);fire('mousemove',last.right-2,last.bottom-2);fire('mouseup',last.right-2,last.bottom-2);
    })()`);
    await waitFor(() => sentSelections.length === 1, "框选结果未返回");
    if (sentSelections[0].items.length !== 12
      || sentSelections[0].items.map((item) => item.altText).join() !== Array.from({ length: 12 }, (_, index) => `图${index}`).join()) {
      throw new Error("多行框选数量或视觉顺序错误");
    }
    if (sentSelections[0].items.some((item) => item.altText === "隐藏图")) throw new Error("隐藏图片被错误框选");

    await controller.startSelection();
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`Boolean(document.querySelector('[aria-label="图匣框选区域"]'))`),
      "Esc测试覆盖层未出现"
    );
    await controller.view.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
    await waitFor(() => !controller.assist.selectionActive, "Esc未退出框选");
    if (sentSelections.length !== 1) throw new Error("Esc取消仍然产生了框选结果");

    const selectionCountBeforeEmpty = sentSelections.length;
    await controller.startSelection();
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`Boolean(document.querySelector('[aria-label="图匣框选区域"]'))`),
      "空框选覆盖层未出现"
    );
    await controller.view.webContents.executeJavaScript(`(() => {
      const overlay=document.querySelector('[aria-label="图匣框选区域"]');
      const fire=(type,x,y)=>overlay.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y}));
      fire('mousedown',850,50);fire('mousemove',950,100);fire('mouseup',950,100);
    })()`);
    await waitFor(() => sentSelections.length === selectionCountBeforeEmpty + 1, "空框选没有返回结果");
    if (sentSelections.at(-1).items.length !== 0) throw new Error("空区域框选错误加入图片");

    const selectionCountBeforeZoom = sentSelections.length;
    controller.view.webContents.setZoomFactor(1.25);
    await controller.startSelection();
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`Boolean(document.querySelector('[aria-label="图匣框选区域"]'))`),
      "125%缩放框选覆盖层未出现"
    );
    await controller.view.webContents.executeJavaScript(`(() => {
      const overlay=document.querySelector('[aria-label="图匣框选区域"]');
      const images=[...document.querySelectorAll('#grid img')].slice(0,4);
      const first=images[0].getBoundingClientRect();const last=images[3].getBoundingClientRect();
      const fire=(type,x,y)=>overlay.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y}));
      fire('mousedown',first.left+2,first.top+2);fire('mousemove',last.right-2,last.bottom-2);fire('mouseup',last.right-2,last.bottom-2);
    })()`);
    await waitFor(() => sentSelections.length === selectionCountBeforeZoom + 1, "125%缩放框选结果未返回");
    if (sentSelections.at(-1).items.map((item) => item.altText).join() !== "图0,图1,图2,图3") {
      throw new Error("125%页面缩放下框选坐标或视觉顺序错误");
    }
    controller.view.webContents.setZoomFactor(1);

    const capturesBeforeScroll = sentContexts.length + sentSelections.length;
    hostWindow.focus();
    await controller.startAutoScroll({ maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
    await waitFor(() => !controller.assist.autoActive, "自动滚动未按稳定规则停止", 600);
    const afterScroll = await controller.view.webContents.executeJavaScript(`({scrollY,imageCount:document.images.length,lazyAdded:typeof lazyAdded==='boolean'?lazyAdded:null})`);
    if (afterScroll.scrollY <= 0 || afterScroll.imageCount !== 46) throw new Error(`懒加载滚动结果错误：${JSON.stringify(afterScroll)}`);
    if (sentContexts.length + sentSelections.length !== capturesBeforeScroll) throw new Error("自动滚动错误地自动选择了图片");
    if (!assistStates.some((state) => state.autoScroll?.reason === "stable")) throw new Error("自动滚动没有稳定结束状态");

    await controller.browserSession.cookies.set({ url: baseUrl, name: "tuxia_session_test", value: "kept" });
    controller.close();
    await controller.open(`${baseUrl}/gallery`);
    const cookies = await controller.browserSession.cookies.get({ url: baseUrl, name: "tuxia_session_test" });
    if (cookies[0]?.value !== "kept") throw new Error("持久Session重新打开后Cookie丢失");

    const revealed = await controller.view.webContents.executeJavaScript(`(async()=>{
      document.querySelector('#reveal').click();
      for(let index=0;index<50&&!document.querySelector('#revealed').complete;index+=1){await new Promise(resolve=>setTimeout(resolve,20))}
      return {srcURL:document.querySelector('#revealed').src};
    })()`);
    controller.view.webContents.emit("context-menu", { preventDefault() {} }, {
      mediaType: "image", srcURL: revealed.srcURL, linkURL: "", pageURL: `${baseUrl}/gallery`,
      frameURL: `${baseUrl}/gallery`, hasImageContents: true, altText: "点击后大图"
    });
    if (sentContexts.length !== 1 || !sentContexts[0].srcURL.endsWith("/original/99")) {
      throw new Error("点击后显示的大图未能通过真实右键事件采集");
    }
    sentContexts.length = 0;

    for (let index = 0; index < 40; index += 1) {
      controller.view.webContents.emit("context-menu", { preventDefault() {} }, {
        mediaType: "image",
        srcURL: `${baseUrl}/thumb/${index}.png`,
        linkURL: `${baseUrl}/original/${index}`,
        pageURL: `${baseUrl}/gallery`,
        frameURL: `${baseUrl}/gallery`,
        hasImageContents: true,
        altText: `图${index}`
      });
    }
    controller.view.webContents.emit("context-menu", { preventDefault() {} }, {
      mediaType: "image", srcURL: `${baseUrl}/thumb/2.png`, linkURL: `${baseUrl}/original/2`,
      pageURL: `${baseUrl}/gallery`, frameURL: `${baseUrl}/gallery`, hasImageContents: true, altText: "图2"
    });
    if (sentContexts.length !== 41) throw new Error(`右键上下文数量错误：${sentContexts.length}`);

    const { BrowserCaptureQueue, BrowserCaptureResolver } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/browser-capture.js")).href);
    const { ImageQueue } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/image-queue.js")).href);
    const mixed = new BrowserCaptureQueue();
    mixed.toggle({ srcURL: `${baseUrl}/thumb/0.png`, linkURL: `${baseUrl}/original/0`, pageURL: `${baseUrl}/gallery` });
    mixed.toggle({ srcURL: `${baseUrl}/thumb/1.png`, linkURL: `${baseUrl}/original/1`, pageURL: `${baseUrl}/gallery` });
    const mixedSelection = mixed.addMany(sentSelections[0].items);
    mixed.toggle({ srcURL: `${baseUrl}/thumb/12.png`, linkURL: `${baseUrl}/original/12`, pageURL: `${baseUrl}/gallery` });
    if (mixed.getAll().length !== 13 || mixedSelection.duplicates.length !== 2
      || !mixed.getAll().every((item, index) => item.captureKey.endsWith(`/thumb/${index}.png`))) {
      throw new Error("右键+框选混合顺序或重复处理错误");
    }
    mixed.toggle({ srcURL: `${baseUrl}/thumb/0.png`, pageURL: `${baseUrl}/gallery` });
    if (mixed.getAll().length !== 12) throw new Error("框选图片无法通过再次右键取消");

    const captures = new BrowserCaptureQueue();
    sentContexts.forEach((context) => captures.toggle(context));
    const probeService = new ImageProbeService({ concurrency: 6 });
    const resolver = new BrowserCaptureResolver(captures, (urls, requestId) => probeService.probeBatch(urls, requestId));
    await resolver.schedule();
    const captured = captures.getAll();
    if (captured.length !== 39 || captured.some((item) => item.width !== 6000 || !item.url.includes("/original/"))) {
      throw new Error("右键取消或大图候选解析结果错误");
    }

    const queue = new ImageQueue(captured);
    for (let index = 0; index < 5; index += 1) queue.moveById(queue.getAll().at(-1).id, queue.getAll()[index].id, "before");
    queue.setSelected(queue.getAll()[1].id, false);
    queue.setSelected(queue.getAll()[4].id, false);
    const expectedIds = queue.getSelected().map((item) => item.id);
    const manager = new DownloadManager({ concurrency: 4, maxAttempts: 3 });
    const result = await manager.start({ directory: outputDirectory, startNumber: 1, items: queue.getSelected() });
    const files = (await fs.readdir(outputDirectory)).sort();
    if (result.successCount !== 37 || files.length !== 37 || result.entries.map((item) => item.id).join() !== expectedIds.join()) {
      throw new Error("浏览器采集后的筛选、排序或编号下载不一致");
    }

    const finalContents = controller.view.webContents;
    controller.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const summary = {
      webContentsViewCreated: true,
      isolated: true,
      persistentCookie: true,
      pageImages: security.imageCount,
      rightClicks: sentContexts.length,
      clickedThenRightClicked: true,
      capturedAfterToggle: captured.length,
      resolvedOriginals: captured.filter((item) => item.width === 6000).length,
      downloaded: result.successCount,
      firstFilename: files[0],
      lastFilename: files.at(-1),
      viewDestroyed: finalContents.isDestroyed(),
      normalPageImages: normalCollected.images.length,
      normalProbed: normalProbeResult.results.filter((item) => item.ok).length,
      normalDownloaded: normalDownload.successCount,
      webpOriginalDownloaded: webpOriginalResult.successCount,
      webpJpgDownloaded: webpJpgResult.successCount,
      webpJpgDimensions: `${convertedMetadata.width}x${convertedMetadata.height}`,
      boxSelected: sentSelections[0].items.length,
      mixedSelected: 13,
      lazyImagesAfterScroll: afterScroll.imageCount,
      autoScrollFinalY: afterScroll.scrollY,
      layoutHiddenHeight: initialLayout.rect.height,
      layoutPanelShownHeight: panelLayouts.shown.rect.height,
      layoutHiddenAgainHeight: panelLayouts.hiddenAgain.rect.height,
      layoutResized: `${resizedBounds.width}x${resizedBounds.height}`,
      layoutMaximized: `${maximizedBounds.width}x${maximizedBounds.height}`,
      layoutRestored: `${restoredBounds.width}x${restoredBounds.height}`,
      capturedPage: `${renderedPage.getSize().width}x${renderedPage.getSize().height}`
    };
    if (reportPath) await fs.writeFile(reportPath, JSON.stringify(summary), "utf8");
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    controller.close();
    hostWindow.destroy();
    await fs.rm(outputDirectory, { recursive: true, force: true });
    await fs.rm(normalOutputDirectory, { recursive: true, force: true });
    await fs.rm(webpOriginalDirectory, { recursive: true, force: true });
    await fs.rm(webpJpgDirectory, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
}

app.whenReady().then(run).then(() => app.quit()).catch(async (error) => {
  if (reportPath) await fs.writeFile(`${reportPath}.error`, error.stack || error.message, "utf8").catch(() => {});
  process.stderr.write(`${error.stack || error.message}\n`);
  await new Promise((resolve) => setTimeout(resolve, 200));
  app.exit(1);
});
