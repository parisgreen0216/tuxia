require('./test-isolation.cjs').install();
// Live UI acceptance: run explicitly; never included in the offline unit-test suite.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const sharp = require('sharp');
const crypto = require('node:crypto');
const { app, BrowserWindow, ipcMain } = require('electron');
const { PageFetcher } = require('../src/main/page-fetcher.cjs');
const { ImageProbeService } = require('../src/main/image-probe.cjs');
const { DownloadManager } = require('../src/main/download-manager.cjs');
const { GalleryTaskService } = require('../src/main/gallery-task-service.cjs');

const root = path.join(__dirname, '..', 'dist', 'eporner-rebecca-acceptance', 'ui-task-download');
const url = 'https://www.eporner.com/gallery/ZFfFB7xnM2f/Cuckold-wife-rebecca/';
app.commandLine.appendSwitch('disable-gpu');
const userData = path.join(__dirname, '..', 'dist', 'eporner-rebecca-acceptance', 'electron-user-data');
require('node:fs').mkdirSync(userData, { recursive: true });
app.setPath('userData', userData);
app.on('window-all-closed', () => {});
const keepAlive = setInterval(() => {}, 1000);

async function waitFor(window, expression, timeoutMs = 180000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await window.webContents.executeJavaScript(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`界面等待超时：${expression}; ${JSON.stringify(await window.webContents.executeJavaScript(`({loading:document.querySelector('#loading')?.className,hint:document.querySelector('#loadingHint')?.textContent,cards:document.querySelectorAll('#imageGrid .card').length,failure:document.querySelector('#collectionFailureMessage')?.textContent,summary:document.querySelector('#gallerySummaryText')?.textContent})`))}`);
}

async function run() {
  await fs.mkdir(root, { recursive: true });
  const previous = await fs.readdir(root);
  if (previous.length) throw new Error(`验收目录非空：${root}`);
  let window;
  const fetcher = new PageFetcher();
  const states = [];
  let pauseTriggered = false;
  const galleryTask = new GalleryTaskService({ onProgress: progress => {
    states.push(progress);
    if (window && !window.isDestroyed()) window.webContents.send('downloads:progress', progress);
    if (!pauseTriggered && progress.state === 'downloaded' && progress.success >= 10) {
      pauseTriggered = true;
      setImmediate(() => window?.webContents.executeJavaScript(`document.querySelector('#galleryPauseBtn').click()`));
    }
  } });
  const probe = new ImageProbeService({ concurrency: 6, onProgress: progress => {
    if (window && !window.isDestroyed()) window.webContents.send('images:probe-progress', progress);
  } });
  let downloadItems;
  let downloadResult;
  const runs = [];
  const handlers = {
    'app:version': () => require('../package.json').version,
    'pages:fetch-html': (_event, payload) => fetcher.fetchHtml(payload.url),
    'images:probe': (_event, payload) => probe.probeBatch(payload.requests, payload.requestId),
    'folders:get-current': () => ({ ok: true, directory: root, available: true, nextNumber: 1, hasNonstandardFiles: false }),
    'gallery-download:start': async (_event, payload) => {
      downloadItems = payload.items;
      downloadResult = await galleryTask.start({ directory: root, galleryUrl: payload.galleryUrl,
        title: payload.title, startNumber: payload.startNumber, items: payload.items, webpSaveMode: 'original' });
      runs.push(downloadResult);
      return downloadResult;
    },
    'gallery-download:pause': () => galleryTask.pause(),
    'gallery-download:status': async (_event, payload) => ({ ok: true, task: await galleryTask.status(root, payload.galleryUrl) }),
    'preferences:get-thumbnail-size': () => 'small',
    'preferences:get-webp-save-mode': () => 'original',
    'preferences:get-scroll-settings': () => ({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 })
  };
  for (const [name, handler] of Object.entries(handlers)) ipcMain.handle(name, handler);
  try {
    window = new BrowserWindow({ show: true, width: 1200, height: 800, webPreferences: {
      preload: path.join(__dirname, '..', 'src', 'main', 'preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true
    } });
    await window.loadFile(path.join(__dirname, '..', 'index.html'));
    await waitFor(window, `document.querySelector('#appVersion').textContent === 'v0.8.0'`, 15000);
    await window.webContents.executeJavaScript(`document.querySelector('#urlInput').value=${JSON.stringify(url)};document.querySelector('#startBtn').click()`);
    await waitFor(window, `document.querySelectorAll('#imageGrid .card').length===91`, 240000);
    const before = await window.webContents.executeJavaScript(`({summary:document.querySelector('#gallerySummaryText').textContent,selected:document.querySelector('#selectedCount').textContent,warning:document.querySelector('#galleryWarnings').textContent})`);
    assert.match(before.summary, /91 张/);
    assert.match(before.selected, /91 张/);
    await window.webContents.executeJavaScript(`document.querySelector('#downloadBtn').click()`);
    await waitFor(window, `!document.querySelector('#galleryResumeBtn').classList.contains('hidden')`, 240000);
    assert.equal(runs[0].status, 'paused');
    assert.ok(runs[0].successCount >= 10 && runs[0].successCount < 91);
    await window.webContents.executeJavaScript(`document.querySelector('#galleryResumeBtn').click()`);
    await waitFor(window, `!document.querySelector('#downloadComplete').classList.contains('hidden')`, 240000);
    assert.equal(downloadResult?.successCount, 91);
    assert.equal(downloadResult?.failureCount, 0);
    assert.equal(downloadItems?.length, 91);
    assert.ok(downloadItems.every(item => !/_296x\d+\./.test(item.url)));
    assert.ok(downloadItems.every(item => item.sourcePage?.includes('/photo/')));
    const names = (await fs.readdir(root)).filter(name => /^\d+\.jpg$/.test(name)).sort();
    assert.deepEqual(names, Array.from({ length: 91 }, (_, i) => `${String(i + 1).padStart(3, '0')}.jpg`));
    const rows = [];
    for (const name of names) {
      const bytes = await fs.readFile(path.join(root, name));
      const metadata = await sharp(bytes, { failOn: 'error' }).metadata();
      await sharp(bytes, { failOn: 'error' }).toBuffer();
      assert.equal(metadata.format, 'jpeg');
      rows.push({ name, width: metadata.width, height: metadata.height, bytes: bytes.length, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
    }
    const report = { url, ui: before, discovered: downloadItems.length, downloaded: rows.length, failures: 0,
      pausedAt: runs[0].successCount, resumed: runs.length === 2, bytes: rows.reduce((sum, r) => sum + r.bytes, 0), progressEvents: states.length, rows };
    await fs.writeFile(path.join(root, '..', 'ui-acceptance.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ discovered: report.discovered, downloaded: report.downloaded, bytes: report.bytes, pausedAt: report.pausedAt, resumed: report.resumed, progressEvents: states.length, summary: before.summary }));
  } finally {
    window?.destroy();
  }
}
app.whenReady().then(run).then(() => { clearInterval(keepAlive); app.quit(); }).catch(error => {
  console.error(error.stack || String(error)); clearInterval(keepAlive); app.exit(1);
});
