require('./test-isolation.cjs').install();
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const sharp = require('sharp');
const { app, BrowserWindow, ipcMain } = require('electron');
const { PageFetcher } = require('../src/main/page-fetcher.cjs');
const { GalleryTaskService } = require('../src/main/gallery-task-service.cjs');
const { ImageProbeService } = require('../src/main/image-probe.cjs');
const screenshot = process.argv.find(x => x.startsWith('--screenshot='))?.slice(13);
app.commandLine.appendSwitch('disable-gpu');
app.on('window-all-closed', () => {});
const keep = setInterval(() => {}, 1000);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(win, condition) {
  for (let i=0; i<300; i++) { if (await win.webContents.executeJavaScript(condition)) return; await wait(50); }
  throw new Error(`界面等待超时: ${condition}`);
}
async function run() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuxia-recent-'));
  const image = await sharp({create:{width:400,height:600,channels:3,background:'#925588'}}).jpeg().toBuffer();
  const server = http.createServer((req,res) => {
    const u = new URL(req.url,'http://localhost');
    if (u.pathname === '/work') return res.end('<title>模拟相册</title><article class="post-content"><a href="/detail/1"><img src="/thumb/1.jpg"></a><a href="/detail/2"><img src="/thumb/2.jpg"></a><a href="/detail/3"><img src="/thumb/3.jpg"></a></article>');
    if (u.pathname.startsWith('/detail/')) return res.end(`<html><a href="/full/${u.pathname.split('/').pop()}.jpg"><img src="/thumb/1.jpg"></a></html>`);
    if (/^\/(full|thumb)\/\d+\.jpg$/.test(u.pathname)) { res.writeHead(200,{'content-type':'image/jpeg'}); return setTimeout(()=>res.end(image),500); }
    res.writeHead(404); res.end();
  });
  await require('./local-server.cjs').listen(server);
  const base=`http://127.0.0.1:${server.address().port}`;
  let win;
  try {
    const fetcher=new PageFetcher();
    const probe=new ImageProbeService({onProgress:p=>win?.webContents.send('images:probe-progress',p)});
    const service=new GalleryTaskService({onProgress:p=>win?.webContents.send('downloads:progress',p)});
    const handlers={
      'app:version':()=>require('../package.json').version,
      'folders:get-current':()=>({ok:true,directory:dir,available:true,nextNumber:1,hasNonstandardFiles:false}),
      'preferences:get-thumbnail-size':()=> 'small', 'preferences:get-webp-save-mode':()=> 'jpg',
      'preferences:get-scroll-settings':()=>({maxSteps:500,stepDelayMs:600,stableRounds:8}),
      'pages:fetch-html':(_e,p)=>fetcher.fetchHtml(p.url),
      'images:probe':(_e,p)=>probe.probeBatch(p.requests,p.requestId),
      'gallery-download:status':async()=>({ok:true,task:null}),
      'gallery-download:list':async(_e,p)=>({ok:true,tasks:await service.list(dir,p.galleryUrl)}),
      'gallery-download:resume':(_e,p)=>service.resume(dir,p.taskId,p.requestId),
      'gallery-download:start':(_e,p)=>service.start({...p,directory:dir,webpSaveMode:'original'}),
      'gallery-download:pause':()=>service.pause(), 'gallery-download:cancel':()=>service.cancel(dir)
    };
    for (const [channel,handler] of Object.entries(handlers)) ipcMain.handle(channel,handler);
    win=new BrowserWindow({show:true,width:1266,height:813,webPreferences:{preload:path.join(__dirname,'../src/main/preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false,backgroundThrottling:false}});
    await win.loadFile(path.join(__dirname,'../index.html'));
    await win.webContents.executeJavaScript(`document.querySelector('#urlInput').value=${JSON.stringify(base+'/work')}; document.querySelector('#startBtn').click()`);
    await until(win, "document.querySelectorAll('#imageGrid .card').length===3");
    await win.webContents.executeJavaScript("document.querySelector('#downloadBtn').click()");
    await until(win,"document.querySelector('#galleryRecentItems img')?.src.startsWith('data:image/jpeg;base64,')");
    const state=await win.webContents.executeJavaScript(`({label:document.querySelector('#galleryRecentItems figcaption').textContent, progress:document.querySelector('#progressText').textContent, src:document.querySelector('#galleryRecentItems img').src.slice(0,23)})`);
    assert.equal(state.label,'001.jpg'); assert.match(state.progress,/正在下载/);
    if (screenshot) {
      await win.webContents.executeJavaScript("document.querySelector('#galleryRecent').scrollIntoView({block:'center'})");
      await until(win,"document.querySelector('#galleryRecentItems img')?.naturalWidth > 0");
      await wait(250);
      await fs.writeFile(screenshot,(await win.capturePage()).toPNG());
    }
    await until(win,"!document.querySelector('#downloadComplete').classList.contains('hidden')");
    assert.equal((await fs.readdir(dir)).filter(x=>/^\d+\.jpg$/.test(x)).length,3);
    console.log(JSON.stringify({localThumbnails:true,label:state.label,downloaded:3}));
  } finally { win?.destroy(); await new Promise(r=>server.close(r)); await fs.rm(dir,{recursive:true,force:true}); }
}
app.whenReady().then(run).then(()=>{clearInterval(keep);app.quit()}).catch(e=>{console.error(e);clearInterval(keep);app.exit(1)});
