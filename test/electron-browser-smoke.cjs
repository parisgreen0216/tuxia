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
  const server = http.createServer((request, response) => {
    if (request.url === "/redirect") {
      response.writeHead(302, { Location: "/gallery" });
      response.end();
      return;
    }
    if (request.url === "/gallery") {
      const images = Array.from({ length: 20 }, (_, index) => `<a href="/original/${index}"><img src="/thumb/${index}.png" alt="图${index}"></a>`).join("");
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(`<!doctype html><title>图匣5A测试页</title><body>${images}<button id="reveal">显示点击后大图</button><script>reveal.onclick=()=>{const image=new Image();image.id='revealed';image.src='/original/99';image.style='width:300px;height:200px';document.body.append(image)}</script></body>`);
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
  const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-5a-download-"));
  const normalOutputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-normal-download-"));
  const sentContexts = [];
  const hostWindow = new BrowserWindow({ show: false, width: 1000, height: 700 });
  const controller = new BrowserModeController({
    WebContentsView,
    session,
    hostWindow,
    send: (channel, payload) => { if (channel === "browser:image-context") sentContexts.push(payload); }
  });

  try {
    const page = await new PageFetcher({ userAgent: "Mozilla/5.0 Chrome/ElectronSmoke" }).fetchHtml(`${baseUrl}/redirect`);
    const { collectImagesFromHtml } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/collector.js")).href);
    const normalCollected = collectImagesFromHtml(page.html, page.finalUrl, { parser: new DOMParser() });
    if (page.finalUrl !== `${baseUrl}/gallery` || normalCollected.images.length !== 20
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
    if (normalProbeResult.results.filter((item) => item.ok).length !== 20 || normalDownload.successCount !== 3) {
      throw new Error("普通模式尺寸探测或下载链路错误");
    }

    controller.setBounds({ x: 0, y: 60, width: 1000, height: 520 });
    await controller.open(`${baseUrl}/gallery`);
    const security = await controller.view.webContents.executeJavaScript(`({
      nodeRequire: typeof require,
      nodeProcess: typeof process,
      tuxiaApi: typeof window.tuxiaDesktop,
      imageCount: document.images.length
    })`);
    if (security.nodeRequire !== "undefined" || security.nodeProcess !== "undefined" || security.tuxiaApi !== "undefined") {
      throw new Error(`第三方页面隔离失败：${JSON.stringify(security)}`);
    }
    if (security.imageCount !== 20) throw new Error(`测试页图片数量错误：${security.imageCount}`);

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

    for (let index = 0; index < 20; index += 1) {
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
    if (sentContexts.length !== 21) throw new Error(`右键上下文数量错误：${sentContexts.length}`);

    const { BrowserCaptureQueue, BrowserCaptureResolver } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/browser-capture.js")).href);
    const { ImageQueue } = await import(pathToFileURL(path.join(__dirname, "../src/renderer/image-queue.js")).href);
    const captures = new BrowserCaptureQueue();
    sentContexts.forEach((context) => captures.toggle(context));
    const probeService = new ImageProbeService({ concurrency: 6 });
    const resolver = new BrowserCaptureResolver(captures, (urls, requestId) => probeService.probeBatch(urls, requestId));
    await resolver.schedule();
    const captured = captures.getAll();
    if (captured.length !== 19 || captured.some((item) => item.width !== 6000 || !item.url.includes("/original/"))) {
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
    if (result.successCount !== 17 || files.length !== 17 || result.entries.map((item) => item.id).join() !== expectedIds.join()) {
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
      normalDownloaded: normalDownload.successCount
    };
    process.stdout.write(`${JSON.stringify(summary)}\n`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  } finally {
    controller.close();
    hostWindow.destroy();
    await fs.rm(outputDirectory, { recursive: true, force: true });
    await fs.rm(normalOutputDirectory, { recursive: true, force: true });
    await new Promise((resolve) => server.close(resolve));
  }
}

app.whenReady().then(run).then(() => app.quit()).catch((error) => {
  console.error(error.stack || error.message);
  app.exit(1);
});
