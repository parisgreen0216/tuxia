require('./test-isolation.cjs').install();
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const {app,BrowserWindow,ipcMain}=require('electron');
const isolatedProfile=require('node:fs').mkdtempSync(path.join(os.tmpdir(),'tuxia-gallery-profile-'));
app.setPath('userData',isolatedProfile);app.setPath('sessionData',isolatedProfile);
const {PageFetcher}=require('../src/main/page-fetcher.cjs');
const {ImageProbeService}=require('../src/main/image-probe.cjs');
const {DownloadManager}=require('../src/main/download-manager.cjs');
const {GalleryTaskService}=require('../src/main/gallery-task-service.cjs');
const reportArgument=process.argv.find(value=>value.startsWith('--report-path='));
const reportPath=reportArgument?.slice('--report-path='.length);

app.commandLine.appendSwitch('disable-gpu');
app.on('window-all-closed',()=>{});
const keepAlive=setInterval(()=>{},1000);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitFor(window,condition){
  for(let n=0;n<150;n++){
    if(await window.webContents.executeJavaScript(condition))return;
    await wait(80);
  }
  const state=await window.webContents.executeJavaScript(`({cards:document.querySelectorAll('#imageGrid .card').length,loading:document.querySelector('#loading')?.className,results:document.querySelector('#results')?.className,failure:document.querySelector('#collectionFailureMessage')?.textContent,summary:document.querySelector('#gallerySummaryText')?.textContent,hint:document.querySelector('#loadingHint')?.textContent})`);
  throw new Error(`套图界面未达到预期：${condition}；${JSON.stringify(state)}`);
}

async function run(){
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-gallery-electron-'));
  const imageBytes=new Map();
  for(let n=1;n<=6;n++){
    imageBytes.set(n,await sharp({create:{width:48+n,height:48+n,channels:3,background:{r:n*30,g:90,b:140}}}).jpeg().toBuffer());
  }
  const gallery=(start,end)=>Array.from({length:end-start+1},(_,offset)=>{
    const n=start+offset;
    return `<p><img src="/thumb/${n}.jpg" data-full="/full/${n}.jpg" alt="正文${n}"></p>`;
  }).join('');
  const server=http.createServer((request,response)=>{
    const url=new URL(request.url,'http://localhost');
    if(url.pathname==='/work'){
      const second=url.searchParams.get('page')==='2';
      response.writeHead(200,{'content-type':'text/html; charset=utf-8'});
      response.end(`<title>作品 ( Page ${second?2:1} / 2 )</title><h1>作品</h1>
        <article class="post-content">${gallery(second?4:1,second?5:3)}</article>
        <aside class="related-posts"><img src="/thumb/6.jpg"></aside>
        <nav class="pagination"><a href="/work?page=1">1</a><a href="/work?page=2">2</a></nav>`);
      return;
    }
    const match=/^\/(?:full|thumb)\/(\d+)\.jpg$/.exec(url.pathname);
    if(match){
      response.writeHead(200,{'content-type':'image/jpeg'});
      response.end(imageBytes.get(Number(match[1])));
      return;
    }
    response.writeHead(404);response.end();
  });
  await require('./local-server.cjs').listen(server);
  const url=`http://127.0.0.1:${server.address().port}/work`;
  const fetcher=new PageFetcher();
  let window;
  let downloadResult;
  let downloadItems;
  let pasteCalls=0;
  try{
    const probe=new ImageProbeService({onProgress:progress=>{ if(window && !window.isDestroyed()) window.webContents.send('images:probe-progress',progress); }});
    const manager=new DownloadManager({concurrency:2,maxAttempts:2});
    const galleryTasks=new GalleryTaskService({onProgress:p=>window?.webContents.send('downloads:progress',p)});
    const directory=()=>({ok:true,directory:root,available:true,nextNumber:1,hasNonstandardFiles:false});
    const handlers={
      'pagination:diagnostic':()=>({ok:true}),
      'browser:preview-register':()=>({ok:true,browserSession:false,sources:[]}),
      'app:version':()=>require('../package.json').version,
      'editing:paste':()=>{pasteCalls++;window.webContents.insertText(url);},
      'pages:fetch-html':(_event,payload)=>fetcher.fetchHtml(payload.url),
      'images:probe':(_event,payload)=>probe.probeBatch(payload.requests,payload.requestId),
      'gallery-download:list':async(_event,payload)=>({ok:true,tasks:await galleryTasks.list(root,payload.galleryUrl)}),
      'gallery-download:start':async(_event,payload)=>{ downloadItems=payload.items; downloadResult=await galleryTasks.start({...payload,directory:root,webpSaveMode:'jpg'}); return downloadResult; },
      'folders:get-current':directory,
      'downloads:start':async(_event,payload)=>{
        downloadItems=payload.items;
        downloadResult=await manager.start({directory:root,startNumber:payload.startNumber,items:payload.items,webpSaveMode:'jpg'});
        return downloadResult;
      },
      'preferences:get-thumbnail-size':()=> 'small',
      'preferences:get-webp-save-mode':()=> 'jpg',
      'preferences:get-scroll-settings':()=>({maxSteps:500,stepDelayMs:600,stableRounds:8})
    };
    for(const [channel,handler] of Object.entries(handlers))ipcMain.handle(channel,handler);
    window=new BrowserWindow({show:false,width:1200,height:800,webPreferences:{
      preload:path.join(__dirname,'../src/main/preload.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true
    }});
    const errors=[];
    window.webContents.on('console-message',(_event,level,message)=>{if(level>=3)errors.push(message);});
    await window.loadFile(path.join(__dirname,'../index.html'));
    await waitFor(window,`document.querySelector('#appVersion').textContent === 'v${require('../package.json').version}'`);
    const evaluate=expression=>window.webContents.executeJavaScript(expression);
    await evaluate("document.querySelector('#pasteUrlBtn').click()");
    await waitFor(window,`document.querySelector('#urlInput').value===${JSON.stringify(url)}`);
    assert.equal(pasteCalls,1);
    await evaluate(`document.querySelector('#urlInput').value=${JSON.stringify(url)};document.querySelector('#startBtn').click()`);
    await waitFor(window,"document.querySelectorAll('#imageGrid .card').length===5");
    const galleryText=await evaluate("document.querySelector('#gallerySummaryText').textContent");
    assert.match(galleryText,/已成功2\/2页/);
    assert.match(galleryText,/已识别5张/);
    assert.equal(await evaluate("document.querySelector('#selectedCount').textContent"),'5 张');
    assert.equal(await evaluate("typeof require"),'undefined');
    await evaluate("document.querySelector('#downloadBtn').click();document.querySelector('#homeBrandBtn').click()");
    assert.equal(await evaluate("!document.querySelector('#results').classList.contains('hidden')"),true);
    await waitFor(window,"!document.querySelector('#downloadComplete').classList.contains('hidden')");
    assert.equal(downloadResult.successCount,5);
    assert.deepEqual((await fs.readdir(root)).filter(name=>/^\d+\.jpg$/.test(name)).sort(),
      ['001.jpg','002.jpg','003.jpg','004.jpg','005.jpg']);
    assert.deepEqual(downloadItems.map(entry=>new URL(entry.url).pathname),
      [1,2,3,4,5].map(n=>`/full/${n}.jpg`));
    await evaluate("document.querySelector('#homeBrandBtn').click()");
    await waitFor(window,"!document.querySelector('#hero').classList.contains('hidden')");
    assert.equal(await evaluate("document.querySelector('#downloadComplete').classList.contains('hidden') || document.querySelector('#results').classList.contains('hidden')"),true);
    await evaluate(`document.querySelector('#urlInput').value=${JSON.stringify(url)};document.querySelector('#startBtn').click()`);
    await waitFor(window,"document.querySelectorAll('#imageGrid .card').length===5");
    await evaluate("document.querySelector('#plainModeResultsBtn').click()");
    await waitFor(window,"document.querySelector('#gallerySummary').classList.contains('hidden')");
    assert.equal(errors.length,0,errors.join('\n'));
    const summary={autoPages:2,autoImages:5,downloaded:downloadResult.successCount,ordinaryFallback:true,rendererNodeDisabled:true};
    if(reportPath)await fs.writeFile(reportPath,JSON.stringify(summary),'utf8');
    process.stdout.write(JSON.stringify(summary)+'\n');
  }finally{
    window?.destroy();
    await new Promise(resolve=>server.close(resolve));
    await fs.rm(root,{recursive:true,force:true});
  }
}

app.whenReady().then(run).then(()=>{clearInterval(keepAlive);app.quit();}).catch(async error=>{
  if(reportPath)await fs.writeFile(`${reportPath}.error`,error.stack||String(error),'utf8').catch(()=>{});
  process.stderr.write(`${error.stack||error}\n`);
  clearInterval(keepAlive);
  app.exit(1);
});
