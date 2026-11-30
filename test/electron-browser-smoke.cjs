require('./test-isolation.cjs').install();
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
const isolatedProfile=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'tuxia-browser-profile-'));
app.setPath('userData',isolatedProfile);app.setPath('sessionData',isolatedProfile);
app.on('window-all-closed',()=>{});
const testKeepAlive=setInterval(()=>{},1000);
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");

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
  let controller,edgeSampling=null;const edgeTrace=[];
  const waitFor = async (predicate, message, attempts = 200) => {
    for (let index = 0; index < attempts; index += 1) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    let diagnostic;
    try{if(controller?.view&&!controller.view.webContents.isDestroyed())diagnostic=await controller.view.webContents.executeJavaScriptInIsolatedWorld(1001,[{code:"JSON.stringify({scrollY,innerHeight,height:document.documentElement.scrollHeight,hidden:document.hidden,focus:document.hasFocus(),state:globalThis.__tuxiaBoxSelectionV1?.snapshot?.(),frames:globalThis.__boxDiagnostics})"}]);}catch{}
    throw new Error(`${message}；${diagnostic||'no view diagnostic'}`);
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
    if (request.url === "/tall-gallery") {
      const tallImage = (index) => `<img src="/thumb/${index}.png" alt="纵图${index}">`;
      const images = Array.from({ length: 20 }, (_, index) => tallImage(index)).join("");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>图匣跨屏框选测试页</title><style>
        html,body{margin:0}.stack{padding:20px;width:760px}.stack img{display:block;width:720px;height:200px;object-fit:cover;margin:0 0 16px}
      </style><body><div class="stack" id="stack">${images}</div><script>
        let tallLazyAdded=false;const addTallLazy=()=>{if(tallLazyAdded)return;tallLazyAdded=true;const target=document.getElementById('stack');
          for(let index=20;index<100;index+=1){const img=new Image();img.src='/thumb/'+index+'.png';img.alt='纵图'+index;target.append(img)}};
        addEventListener('scroll',()=>{if(scrollY>=1000)addTallLazy()});
      </script></body>`);
      return;
    }
    if (request.url === "/scroll-container-gallery") {
      const images = Array.from({ length: 30 }, (_, index) => `<img src="/thumb/${index}.png" alt="容器图${index}">`).join("");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>图匣内部滚动容器测试页</title><style>
        html,body{margin:0;width:100%;height:100%;overflow:hidden}#innerScroll{position:fixed;inset:24px 36px;overflow-y:auto;padding:12px}
        #innerScroll img{display:block;width:720px;height:200px;object-fit:cover;margin:0 0 16px}
      </style><body><div id="innerScroll">${images}</div></body>`);
      return;
    }
    if (request.url === "/full-page-document") {
      const images = Array.from({ length: 100 }, (_, index) => `<img src="/thumb/${index}.png" alt="全页图${index}">`).join("");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>全页文档滚动测试</title><style>
        html,body{margin:0}.stack{width:720px;padding:12px}.stack img{display:block;width:680px;height:120px;margin-bottom:8px;object-fit:cover}
      </style><div class="stack">${images}</div>`);
      return;
    }
    if (request.url === "/full-page-lazy") {
      const images = Array.from({ length: 6 }, (_, index) => `<img src="/thumb/${index}.png" alt="懒图${index}">`).join("");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>全页懒加载测试</title><style>
        html,body{margin:0}.stack{width:720px;padding:12px}.stack img{display:block;width:680px;height:220px;margin-bottom:8px;object-fit:cover}
      </style><div class="stack" id="lazyStack">${images}</div><script>
        let lazyCount=6;let adding=false;addEventListener('scroll',()=>{if(adding||lazyCount>=24)return;
          const nearBottom=scrollY+innerHeight>=document.documentElement.scrollHeight-300;if(!nearBottom)return;adding=true;
          setTimeout(()=>{for(let end=Math.min(24,lazyCount+6);lazyCount<end;lazyCount+=1){const image=new Image();image.src='/thumb/'+lazyCount+'.png';image.alt='懒图'+lazyCount;lazyStack.append(image)}adding=false},30)});
      </script>`);
      return;
    }
    if (request.url === "/full-page-empty") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>无图片全页测试</title><div style="height:3000px">没有图片</div>`);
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
  await require('./local-server.cjs').listen(server);
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  const hostWindow = new BrowserWindow({ show: true, width: 1000, height: 700, webPreferences: { backgroundThrottling: false } });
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
  const fullPageCaptures = [];
  const assistStates = [];
  controller = new BrowserModeController({
    WebContentsView,
    session,
    hostWindow,
    send: (channel, payload) => {
      if (channel === "browser:image-context") sentContexts.push(payload);
      if (channel === "browser:selection-result") sentSelections.push(payload);
      if (channel === "browser:full-page-capture") fullPageCaptures.push(payload);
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
    controller.view.webContents.setBackgroundThrottling(false);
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
    await controller.view.webContents.executeJavaScript(`(() => {
      scrollTo(0,0);const overlay=document.querySelector('[aria-label="图匣框选区域"]');
      const fire=(type,x,y)=>overlay.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y}));
      fire('mousedown',10,100);fire('mousemove',750,innerHeight-2);
    })()`);
    await waitFor(() => controller.view.webContents.executeJavaScript(`scrollY > 30`), "Esc测试没有启动边缘滚动");
    await controller.view.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);
    await waitFor(() => !controller.assist.selectionActive, "Esc未退出框选");
    if (sentSelections.length !== 1) throw new Error("Esc取消仍然产生了框选结果");
    const scrollAfterEscape = await controller.view.webContents.executeJavaScript(`scrollY`);
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (await controller.view.webContents.executeJavaScript(`scrollY`) !== scrollAfterEscape) throw new Error("Esc后边缘滚动仍在运行");
    await controller.view.webContents.executeJavaScript(`scrollTo(0,0)`);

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

    const selectionCountBeforeCrossScreen = sentSelections.length;
    await controller.navigate(`${baseUrl}/tall-gallery`);
    await controller.view.webContents.executeJavaScript("window.__boxDiagnostics={frames:0,moves:[],visibility:[]};const tick=()=>{window.__boxDiagnostics.frames++;requestAnimationFrame(tick)};requestAnimationFrame(tick);addEventListener('mousemove',e=>{window.__boxDiagnostics.moves.push({at:performance.now(),x:e.clientX,y:e.clientY,trusted:e.isTrusted});window.__boxDiagnostics.moves=window.__boxDiagnostics.moves.slice(-12)},true);document.addEventListener('visibilitychange',()=>window.__boxDiagnostics.visibility.push({at:performance.now(),hidden:document.hidden}));true");
    edgeSampling=setInterval(()=>controller.view.webContents.executeJavaScriptInIsolatedWorld(1001,[{code:"JSON.stringify({at:performance.now(),scrollY,innerHeight,height:document.documentElement.scrollHeight,hidden:document.hidden,state:globalThis.__tuxiaBoxSelectionV1?.snapshot?.()})"}]).then(raw=>edgeTrace.push(JSON.parse(raw))).catch(()=>{}),250);
    await controller.view.webContents.executeJavaScript(`scrollTo(0,0)`);
    await controller.startSelection();
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`Boolean(document.querySelector('[aria-label="图匣框选区域"]'))`),
      "跨屏框选覆盖层未出现"
    );
    hostWindow.show();hostWindow.focus();controller.view.webContents.focus();
    const nativeEdgeMove=async(position)=>{const h=await controller.view.webContents.executeJavaScript('innerHeight');controller.view.webContents.sendInputEvent({type:'mouseMove',x:750,y:position==='bottom'?h-2:position==='top'?2:Math.floor(h/2),modifiers:['leftButtonDown']});};
    controller.view.webContents.sendInputEvent({type:'mouseMove',x:10,y:100});
    controller.view.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,x:10,y:100});
    await nativeEdgeMove('bottom');
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`scrollY > innerHeight * 3`),
      "鼠标停在底部时没有持续跨屏滚动", 600
    );
    const scrollingSnapshot = JSON.parse(await controller.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `JSON.stringify((() => {
      const state=globalThis.__tuxiaBoxSelectionV1?.snapshot?.();
      const rectangle=document.querySelector('[aria-label="图匣框选区域"]')?.firstElementChild;
      const box=rectangle?.getBoundingClientRect();
      return {state,box:box?{top:box.top,bottom:box.bottom,height:box.height}:null,
        drawnHeight:Number(rectangle?.dataset.selectionHeight),viewportHeight:innerHeight,scrollY};
    })())` }]));
    if (scrollingSnapshot.state?.start?.y !== 100
      || scrollingSnapshot.state.current.y <= scrollingSnapshot.viewportHeight * 3
      || scrollingSnapshot.state.selection.height <= scrollingSnapshot.viewportHeight * 3
      || Math.abs(scrollingSnapshot.drawnHeight - scrollingSnapshot.state.selection.height) > 1
      || !scrollingSnapshot.state.edgeActive || scrollingSnapshot.box?.height <= 0
      || scrollingSnapshot.box.height > scrollingSnapshot.viewportHeight) {
      throw new Error(`跨屏框选文档坐标或选择框错误：${JSON.stringify(scrollingSnapshot)}`);
    }

    await nativeEdgeMove('center');
    const stoppedAtCenter = await controller.view.webContents.executeJavaScript(`scrollY`);
    await new Promise((resolve) => setTimeout(resolve, 220));
    const afterCenterWait = await controller.view.webContents.executeJavaScript(`scrollY`);
    if (Math.abs(afterCenterWait - stoppedAtCenter) > 2) throw new Error("鼠标离开边缘后框选滚动没有立即停止");

    await nativeEdgeMove('top');
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`${afterCenterWait} - scrollY > 120`),
      "进入顶部触发区后没有向上滚动"
    );

    await nativeEdgeMove('bottom');
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`scrollY > innerHeight * 20 && tallLazyAdded && document.images.length === 100`),
      "100张大图页没有持续框选超过20个viewport", 1400
    );
    const expandedSnapshot = JSON.parse(await controller.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `JSON.stringify((() => {
      const state=globalThis.__tuxiaBoxSelectionV1?.snapshot?.();
      const rectangle=document.querySelector('[aria-label="图匣框选区域"]')?.firstElementChild;
      return {state,scrollY,viewportHeight:innerHeight,drawnHeight:Number(rectangle?.dataset.selectionHeight)};
    })())` }]));
    const expectedCurrentY = expandedSnapshot.state.pointer.y + expandedSnapshot.scrollY;
    if (Math.abs(expandedSnapshot.state.current.y - expectedCurrentY) > 2
      || expandedSnapshot.state.selection.height <= expandedSnapshot.viewportHeight * 20
      || expandedSnapshot.state.selection.height <= scrollingSnapshot.state.selection.height
      || Math.abs(expandedSnapshot.drawnHeight - expandedSnapshot.state.selection.height) > 1) {
      throw new Error(`滚动20屏后框选高度没有同步扩大：${JSON.stringify(expandedSnapshot)}`);
    }
    try { await waitFor(
      () => controller.view.webContents.executeJavaScript(`scrollY + innerHeight >= document.documentElement.scrollHeight - 2`),
      "100张大图页没有自动滚动到第100张附近", 1800
    ); } catch(error) {
      const actual=await controller.view.webContents.executeJavaScriptInIsolatedWorld(1001,[{code:"JSON.stringify({scrollY,innerHeight,scrollHeight:document.documentElement.scrollHeight,hidden:document.hidden,focus:document.hasFocus(),selection:globalThis.__tuxiaBoxSelectionV1?.snapshot?.()})"}]);
      throw new Error(`${error.message}；${actual}`);
    }
    const crossScreenAutoScrollY = await controller.view.webContents.executeJavaScript(`scrollY`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const bottomState = JSON.parse(await controller.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `JSON.stringify((() => {
      const state=globalThis.__tuxiaBoxSelectionV1?.snapshot?.();
      const rectangle=document.querySelector('[aria-label="图匣框选区域"]')?.firstElementChild;
      return {scrollY,maximum:Math.max(0,document.documentElement.scrollHeight-innerHeight),state,
        active:Boolean(globalThis.__tuxiaBoxSelectionV1),edgeActive:Boolean(state?.edgeActive),
        drawnHeight:Number(rectangle?.dataset.selectionHeight)};
    })())` }]));
    const expectedBottomCurrentY = bottomState.state.pointer.y + bottomState.scrollY;
    if (!bottomState.active || !bottomState.edgeActive || Math.abs(bottomState.scrollY - bottomState.maximum) > 2
      || Math.abs(bottomState.state.current.y - expectedBottomCurrentY) > 2
      || bottomState.state.selection.height <= bottomState.maximum
      || Math.abs(bottomState.drawnHeight - bottomState.state.selection.height) > 1) {
      throw new Error(`到达页面底部时框选状态错误：${JSON.stringify(bottomState)}`);
    }
    const nativePointer=await controller.view.webContents.executeJavaScript('window.__boxDiagnostics');
    if(!nativePointer.moves.some(event=>event.trusted))throw Error('Native pointer evidence missing');
    controller.view.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,x:750,y:await controller.view.webContents.executeJavaScript('innerHeight-2')});
    await waitFor(() => sentSelections.length === selectionCountBeforeCrossScreen + 1, "跨屏框选结果未返回");
    const crossScreenItems = sentSelections.at(-1).items;
    if (crossScreenItems.length !== 100
      || crossScreenItems.map((item) => item.altText).join() !== Array.from({ length: 100 }, (_, index) => `纵图${index}`).join()) {
      throw new Error(`跨屏框选命中或文档顺序错误：${crossScreenItems.map((item) => item.altText).join()}`);
    }
    const scrollAfterMouseUp = await controller.view.webContents.executeJavaScript(`scrollY`);
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (await controller.view.webContents.executeJavaScript(`scrollY`) !== scrollAfterMouseUp) {
      throw new Error("mouseup后框选边缘滚动仍在运行");
    }

    const selectionCountBeforeInnerRoot = sentSelections.length;
    clearInterval(edgeSampling);edgeSampling=null;
    await controller.navigate(`${baseUrl}/scroll-container-gallery`);
    await controller.startSelection();
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`Boolean(document.querySelector('[aria-label="图匣框选区域"]'))`),
      "内部滚动容器框选覆盖层未出现"
    );
    const innerGeometry = await controller.view.webContents.executeJavaScript(`(() => {
      const root=document.querySelector('#innerScroll');const image=root.querySelector('img');
      const r=root.getBoundingClientRect();const i=image.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom,height:root.clientHeight,imageTop:i.top};
    })()`);
    await controller.view.webContents.executeJavaScript(`(() => {
      const overlay=document.querySelector('[aria-label="图匣框选区域"]');
      const fire=(type,x,y)=>overlay.dispatchEvent(new MouseEvent(type,{bubbles:true,cancelable:true,button:0,clientX:x,clientY:y}));
      fire('mousedown',${innerGeometry.left + 2},${innerGeometry.imageTop + 20});
      fire('mousemove',${innerGeometry.right - 2},${innerGeometry.bottom - 2});
    })()`);
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`document.querySelector('#innerScroll').scrollTop > document.querySelector('#innerScroll').clientHeight * 3 && scrollY === 0`),
      "框选没有滚动实际内部容器", 800
    );
    const innerSnapshot = JSON.parse(await controller.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `JSON.stringify((() => {
      const root=document.querySelector('#innerScroll');const state=globalThis.__tuxiaBoxSelectionV1?.snapshot?.();
      return {state,rootScrollTop:root.scrollTop,rootHeight:root.clientHeight,windowScrollY:scrollY};
    })())` }]));
    if (innerSnapshot.state?.scrollRoot?.id !== "innerScroll" || innerSnapshot.windowScrollY !== 0
      || innerSnapshot.state.selection.height <= innerSnapshot.rootHeight * 3) {
      throw new Error(`内部滚动根或坐标换算错误：${JSON.stringify(innerSnapshot)}`);
    }
    await waitFor(
      () => controller.view.webContents.executeJavaScript(`(() => { const root=document.querySelector('#innerScroll'); return root.scrollTop + root.clientHeight >= root.scrollHeight - 2; })()`),
      "内部滚动容器没有跨屏滚动到底", 1200
    );
    await controller.view.webContents.executeJavaScript(`(() => {
      const root=document.querySelector('#innerScroll');const rect=root.getBoundingClientRect();
      const overlay=document.querySelector('[aria-label="图匣框选区域"]');
      overlay.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:0,clientX:rect.right-2,clientY:rect.bottom-2}));
    })()`);
    await waitFor(() => sentSelections.length === selectionCountBeforeInnerRoot + 1, "内部滚动容器框选结果未返回");
    const innerRootItems = sentSelections.at(-1).items;
    if (innerRootItems.length !== 30
      || innerRootItems.map((item) => item.altText).join() !== Array.from({ length: 30 }, (_, index) => `容器图${index}`).join()) {
      throw new Error(`内部滚动容器框选数量或顺序错误：${innerRootItems.map((item) => item.altText).join()}`);
    }

    const captureFullPage = async (url, prepare = null) => {
      await controller.navigate(url);
      if (prepare) await controller.view.webContents.executeJavaScript(prepare);
      const eventStart = fullPageCaptures.length;
      await controller.startAutoScroll({ maxSteps: 100, stepDelayMs: 100, stableRounds: 2 });
      await waitFor(() => !controller.assist.autoActive && !controller.assist.fullPageFinalizing,
        `采集全页未按稳定规则停止：${url}`, 1000);
      const events = fullPageCaptures.slice(eventStart);
      const finished = events.findLast((event) => event.phase === "finished");
      if (!finished) throw new Error(`采集全页缺少完成事件：${url}`);
      return { events, finished, state: controller.assist.lastScroll };
    };

    await controller.view.webContents.setZoomFactor(1.25);
    const documentCapture = await captureFullPage(`${baseUrl}/full-page-document`, `scrollTo(0,960)`);
    const restoredDocumentY = await controller.view.webContents.executeJavaScript(`scrollY`);
    if (documentCapture.finished.items.length !== 100
      || documentCapture.finished.items[0].altText !== "全页图0"
      || documentCapture.finished.items.at(-1).altText !== "全页图99") {
      throw new Error(`普通文档全页采集数量或顺序错误：${documentCapture.finished.items.length}`);
    }
    if (Math.abs(restoredDocumentY - 960) > 4 || documentCapture.state.scrollRoot?.type !== "document") {
      throw new Error(`普通文档滚动根或原位置恢复错误：${restoredDocumentY}`);
    }
    await controller.view.webContents.setZoomFactor(1);

    const innerCapture = await captureFullPage(`${baseUrl}/scroll-container-gallery`, `document.querySelector('#innerScroll').scrollTop=900`);
    const restoredInner = await controller.view.webContents.executeJavaScript(`document.querySelector('#innerScroll').scrollTop`);
    if (innerCapture.finished.items.length !== 30
      || innerCapture.finished.items[0].altText !== "容器图0"
      || innerCapture.finished.items.at(-1).altText !== "容器图29"
      || innerCapture.state.scrollRoot?.type !== "element" || Math.abs(restoredInner - 900) > 4) {
      throw new Error(`内部容器全页采集或恢复错误：${JSON.stringify({ count: innerCapture.finished.items.length, restoredInner, root: innerCapture.state.scrollRoot })}`);
    }

    const lazyCapture = await captureFullPage(`${baseUrl}/full-page-lazy`);
    if (lazyCapture.finished.items.length !== 24
      || lazyCapture.events.filter((event) => event.phase === "batch").length < 2) {
      throw new Error(`Lazy Load全页采集错误：${lazyCapture.finished.items.length}`);
    }

    const emptyCapture = await captureFullPage(`${baseUrl}/full-page-empty`);
    if (emptyCapture.finished.items.length !== 0) throw new Error("无图片页面不应产生采集结果");
    if (!assistStates.some((state) => state.autoScroll?.reason === "stable")) throw new Error("采集全页没有稳定结束状态");

    await controller.navigate(`${baseUrl}/gallery`);
    const afterScroll = await controller.view.webContents.executeJavaScript(`({scrollY,imageCount:document.images.length})`);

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
      fullPageDocumentImages: documentCapture.finished.items.length,
      fullPageDocumentRestoredY: Math.round(restoredDocumentY),
      fullPageInnerImages: innerCapture.finished.items.length,
      fullPageInnerRestoredY: Math.round(restoredInner),
      fullPageLazyImages: lazyCapture.finished.items.length,
      fullPageEmptyImages: emptyCapture.finished.items.length,
      crossScreenSelected: crossScreenItems.length,
      nativeCrossScreenPointer: nativePointer,
      crossScreenAutoScrollY: Math.round(crossScreenAutoScrollY),
      crossScreenSelectionHeightAt20Viewports: Math.round(expandedSnapshot.state.selection.height),
      crossScreenFinalSelectionHeight: Math.round(bottomState.state.selection.height),
      crossScreenLazyImages: 100,
      edgeAtBottomStayedActive: bottomState.active,
      innerScrollRootSelected: innerRootItems.length,
      innerScrollRootDistance: Math.round(innerSnapshot.rootScrollTop),
      innerScrollKeptWindowAtZero: innerSnapshot.windowScrollY === 0,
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
    if(edgeSampling)clearInterval(edgeSampling);
    if(reportPath&&edgeTrace.length)await fs.writeFile(`${reportPath}.edge-trace.json`,JSON.stringify(edgeTrace));
    controller.close();
    hostWindow.destroy();
    await fs.rm(outputDirectory, { recursive: true, force: true });
    await fs.rm(normalOutputDirectory, { recursive: true, force: true });
    await fs.rm(webpOriginalDirectory, { recursive: true, force: true });
    await fs.rm(webpJpgDirectory, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
}

app.whenReady().then(run).then(() => {clearInterval(testKeepAlive);app.quit();}).catch(async (error) => {
  clearInterval(testKeepAlive);
  if (reportPath) await fs.writeFile(`${reportPath}.error`, error.stack || error.message, "utf8").catch(() => {});
  process.stderr.write(`${error.stack || error.message}\n`);
  await new Promise((resolve) => setTimeout(resolve, 200));
  app.exit(1);
});
