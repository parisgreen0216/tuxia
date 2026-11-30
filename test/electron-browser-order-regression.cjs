require('./test-isolation.cjs').install();
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const sharp = require('sharp');
const { app, BrowserWindow, ipcMain } = require('electron');
const { DownloadManager } = require('../src/main/download-manager.cjs');
const { GalleryTaskService } = require('../src/main/gallery-task-service.cjs');
const { PageFetcher } = require('../src/main/page-fetcher.cjs');
const { ImageProbeService } = require('../src/main/image-probe.cjs');

const output = path.resolve(__dirname, '../dist/browser-order-regression');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor(win, condition) {
  for (let i = 0; i < 200; i++) {
    if (await win.webContents.executeJavaScript(condition)) return;
    await sleep(50);
  }
  throw new Error(`等待界面超时：${condition}`);
}
async function run() {
  await fs.mkdir(output, { recursive: true });
  const downloadDir = await fs.mkdtemp(path.join(output, 'download-'));
  const images = await Promise.all(['#aa2222', '#22aa22', '#2222aa'].map(background =>
    sharp({ create: { width: 400, height: 300, channels: 3, background } }).png().toBuffer()));
  const server = http.createServer((req, res) => {
    if (req.url === '/gallery') { res.setHeader('content-type', 'text/html'); return res.end(`<title>排序测试</title><article>${images.map((_, i) => `<img src="/image-${i}.png" alt="image-${i}">`).join('')}</article>`); }
    if (req.url === '/empty') { res.setHeader('content-type', 'text/html'); return res.end('<title>空页面</title>没有图片'); }
    const match = /^\/image-(\d)\.png$/.exec(req.url);
    if (match && images[match[1]]) { res.setHeader('content-type', 'image/png'); return res.end(images[match[1]]); }
    res.writeHead(404); res.end();
  });
  await require('./local-server.cjs').listen(server);
  const base = `http://127.0.0.1:${server.address().port}`;
  let win;
  try {
    const fetcher = new PageFetcher();
    const probe = new ImageProbeService({ onProgress: p => win?.webContents.send('images:probe-progress', p) });
    const manager = new DownloadManager({ onProgress: p => win?.webContents.send('downloads:progress', p) });
    const galleryTasks = new GalleryTaskService({ onProgress: p => win?.webContents.send('downloads:progress', p) });
    const handlers = {
      'app:version': () => require('../package.json').version,
      'folders:get-current': () => ({ ok: true, directory: downloadDir, available: true, nextNumber: 1, hasNonstandardFiles: false }),
      'preferences:get-thumbnail-size': () => 'small', 'preferences:set-thumbnail-size': (_e, size) => size,
      'preferences:get-webp-save-mode': () => 'jpg', 'preferences:get-scroll-settings': () => ({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 }),
      'pages:fetch-html': (_e, p) => fetcher.fetchHtml(p.url),
      'images:probe': (_e, p) => probe.probeBatch(p.requests, p.requestId),
      'gallery-download:list': async (_e,p) => ({ok:true,tasks:await galleryTasks.list(downloadDir,p.galleryUrl)}),
      'gallery-download:start': (_e,p) => galleryTasks.start({...p,directory:downloadDir,webpSaveMode:'original'}),
      'downloads:start': (_e, p) => manager.start({ directory: downloadDir, startNumber: p.startNumber, items: p.items, jobId: p.requestId })
    };
    for (const [channel, handler] of Object.entries(handlers)) ipcMain.handle(channel, handler);
    win = new BrowserWindow({ show: true, width: 1280, height: 900, webPreferences: { preload: path.join(__dirname, '../src/main/preload.cjs'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await win.loadFile(path.join(__dirname, '../index.html'));
    await win.webContents.executeJavaScript(`document.querySelector('#urlInput').value=${JSON.stringify(base + '/gallery')};document.querySelector('#startBtn').click()`);
    await waitFor(win, "document.querySelectorAll('#imageGrid .card').length===3");
    await win.webContents.executeJavaScript(`window.__dragEvents=[]; for (const type of ['mousedown','dragstart','dragover','drop','dragend','mouseup']) document.querySelector('#imageGrid').addEventListener(type, e=>window.__dragEvents.push({type, id:e.target.closest('.card')?.dataset.id, x:e.clientX, y:e.clientY}), true)`);
    if (process.argv.includes('--manual')) { console.log(`独立测试目录：${downloadDir}`); await new Promise(resolve => win.once('closed', resolve)); return; }
    if (process.argv.includes('--interactive')) { console.log('READY_FOR_MANUAL_DRAG'); await sleep(300000); }
    async function dragFirstAfterLast() {
      if (process.argv.includes('--dom-drag')) {
        await win.webContents.executeJavaScript(`(() => {
          const cards = [...document.querySelectorAll('#imageGrid .card')];
          const source = cards[0].querySelector('.card-body'), target = cards[2];
          const rect = target.getBoundingClientRect(), dataTransfer = new DataTransfer();
          source.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
          source.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer }));
          for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: rect.right - 2, clientY: rect.top + rect.height / 2 }));
          source.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer }));
        })()`);
        await sleep(300);
        return;
      }
      const bounds = await win.webContents.executeJavaScript(`(() => { const cards=[...document.querySelectorAll('#imageGrid .card')]; cards[0].scrollIntoView({block:'center'}); const a=cards[0].querySelector('.card-body').getBoundingClientRect(), b=cards[2].getBoundingClientRect(); return {x:Math.round(a.left+a.width/2),y:Math.round(a.top+15),tx:Math.round(b.right-8),ty:Math.round(b.top+b.height/2)} })()`);
      console.log('drag coordinates', bounds);
      const input = event => win.webContents.sendInputEvent(event);
      input({ type: 'mouseMove', x: bounds.x, y: bounds.y });
      input({ type: 'mouseDown', x: bounds.x, y: bounds.y, button: 'left', clickCount: 1 });
      for (let i = 1; i <= 20; i++) { input({ type: 'mouseMove', x: Math.round(bounds.x + (bounds.tx-bounds.x)*i/20), y: Math.round(bounds.y + (bounds.ty-bounds.y)*i/20), modifiers: ['leftButtonDown'] }); await sleep(12); }
      input({ type: 'mouseUp', x: bounds.tx, y: bounds.ty, button: 'left', clickCount: 1 });
      await sleep(300);
    }
    const changes = [];
    for (const size of process.argv.includes('--skip-drag') ? [] : (process.argv.includes('--dom-drag') ? ['small', 'medium', 'large', 'small'] : ['small', 'medium', 'large'])) {
      await win.webContents.executeJavaScript(`document.querySelector('[data-thumbnail-size="${size}"]').click()`);
      const before = await win.webContents.executeJavaScript("[...document.querySelectorAll('#imageGrid .card-name')].map(x=>x.textContent)");
      await dragFirstAfterLast();
      const after = await win.webContents.executeJavaScript("[...document.querySelectorAll('#imageGrid .card-name')].map(x=>x.textContent)");
      console.log('events', await win.webContents.executeJavaScript('window.__dragEvents'));
      changes.push({ size, before, after });
      if (JSON.stringify(after) === JSON.stringify(before)) await fs.writeFile(path.join(output, `拖动未生效-${size}.png`), (await win.capturePage()).toPNG());
      assert.notDeepEqual(after, before, `${size} 拖动后顺序未改变`);
    }
    const order = await win.webContents.executeJavaScript("[...document.querySelectorAll('#imageGrid .card-name')].map(x=>x.textContent)");
    await fs.writeFile(path.join(output, '排序后界面.png'), (await win.capturePage()).toPNG());
    await win.webContents.executeJavaScript("document.querySelector('#downloadBtn').click()");
    try { await waitFor(win, "!document.querySelector('#downloadComplete').classList.contains('hidden')"); }
    catch (error) { await fs.writeFile(path.join(output, '下载未完成.png'), (await win.capturePage()).toPNG()); throw error; }
    for (let i = 0; i < 3; i++) assert.deepEqual(await fs.readFile(path.join(downloadDir, `${String(i+1).padStart(3, '0')}.png`)), images[Number(order[i].match(/\d+$/)[0])]);
    await fs.writeFile(path.join(output, '下载完成.png'), (await win.capturePage()).toPNG());
    await win.webContents.executeJavaScript(`document.querySelector('#backBtn').click();document.querySelector('#urlInput').value=${JSON.stringify(base + '/empty')};document.querySelector('#startBtn').click()`);
    await waitFor(win, "!document.querySelector('#results').classList.contains('hidden') && document.querySelector('#imageGrid').textContent.includes('没有识别到图片')");
    assert.equal(await win.webContents.executeJavaScript("document.querySelector('#downloadComplete').classList.contains('hidden')"), true);
    await fs.writeFile(path.join(output, '新空任务.png'), (await win.capturePage()).toPNG());
    console.log(JSON.stringify({ changes, order, downloadDir, emptyCleared: true }));
  } finally { if (win && !win.isDestroyed()) win.destroy(); await new Promise(resolve => server.close(resolve)); }
}
app.whenReady().then(run).then(() => app.quit()).catch(error => { console.error(error); app.exit(1); });
