require('./test-isolation.cjs').install();
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { app } = require('electron');
const {currentView,rightClickImage}=require('./native-image-click.cjs');
const {allowFixture}=require('./browser-session-fixture.cjs');
const mode = process.argv.find(x => x.startsWith('--mode='))?.split('=')[1] || 'plain';
const dedup = process.argv.includes('--dedup'), keep = process.argv.includes('--keep');
const failure=process.argv.includes('--failure');
const similar=process.argv.includes('--similar');
const cancelCheck=process.argv.includes('--cancel-check');
const cancelTask=process.argv.includes('--cancel-task');
const detailCase=process.argv.find(a=>a.startsWith('--detail-case='))?.slice(14);
const realPhotos=process.argv.includes('--real-photos');
const summaryTest=process.argv.includes('--selection-summary');
const sameWindowResume=process.argv.includes('--same-window-resume');
const abrupt=process.argv.includes('--abrupt');
const rateTest=process.argv.includes('--rate')||mode==='rate';
const restartTest=process.argv.includes('--restart')||mode==='restart'||sameWindowResume;
const root = path.resolve(process.argv.find(x=>x.startsWith('--root='))?.slice(7) || path.join('dist', `content-cache-acceptance-${mode}-${Date.now()}`));
const user = path.join(root, 'userdata'), output = path.join(root, 'output');
fs.mkdirSync(user, { recursive: true }); fs.mkdirSync(output, { recursive: true });
if (mode!=='resume') fs.writeFileSync(path.join(user, 'settings.json'), JSON.stringify({ lastDownloadDirectory: output, hasChosenDownloadDirectory: true, webpSaveMode: 'original' }));
app.setPath('userData', user);
app.setPath('sessionData', user);
const wait = ms => new Promise(r => setTimeout(r, ms));
let formalWindow;
app.on('browser-window-created',(_,win)=>{formalWindow=win;});
(async () => {
  const images = await Promise.all(Array.from({ length: 5 }, (_, i) => sharp({ create: { width: 800+i, height: 1000+i, channels: 3, background: { r: i*40, g: 100, b: 150 } } }).png().toBuffer()));
  if(summaryTest){images[1]=await sharp(images[1]).jpeg().toBuffer();images[2]=await sharp(images[2]).webp().toBuffer();images[3]=images[1];}
  if(dedup) { images[3]=images[1];images[4]=await sharp(images[1]).png({compressionLevel:0}).toBuffer(); }
  if(similar){const samples=await require('./similarity-samples.cjs').samples();for(let i=0;i<5;i++)images[i]=samples[[0,1,2,3,7][i]];}
  if(realPhotos){const base=fs.readFileSync(path.resolve('dist/real-photo-validation/originals/5903.jpg'));images[0]=base;images[1]=base;images[2]=fs.readFileSync(path.resolve('dist/real-photo-validation/variants/jpeg45.jpg'));images[3]=fs.readFileSync(path.resolve('dist/real-photo-validation/originals/5902.jpg'));images[4]=fs.readFileSync(path.resolve('dist/real-photo-validation/originals/S69-31742.jpg'));}
  const thumbs=detailCase?await Promise.all(images.map(bytes=>sharp(bytes).resize(80,80).png().toBuffer())):null;
  const requests = [];
  let limited = false;
  let slow=false;
  let failing=failure;
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, ua: req.headers['user-agent'], dest:req.headers['sec-fetch-dest'] });
    const image = /^\/image-(\d)\.png$/.exec(req.url);
    if (image) { if(slow&&(req.headers['user-agent']==='Tuxia/0.5'||req.headers['sec-fetch-dest']==='empty')){setTimeout(()=>{res.writeHead(200,{'content-type':'image/png'});res.end(images[Number(image[1])]);},800);return;} if(failing&&image[1]==='4'&&(req.headers['user-agent']==='Tuxia/0.5'||req.headers['sec-fetch-dest']==='empty')){res.writeHead(404);return res.end();} if(limited && (req.headers['user-agent']==='Tuxia/0.5'||req.headers['sec-fetch-dest']==='empty')) { res.writeHead(429,{'retry-after':'60'});return res.end(); } res.writeHead(200, { 'content-type': 'image/png' }); return res.end(images[Number(image[1])]); }
    const detail = /^\/detail\/(\d)$/.exec(req.url);
    const thumb=/^\/thumb\/(\d)\.png$/.exec(req.url);if(thumb){res.writeHead(200,{'content-type':'image/png'});return res.end(thumbs[Number(thumb[1])]);}
    res.writeHead(200, { 'content-type': 'text/html' });
    if (detail) {
      const n=detail[1],image=`/image-${n}.png`,thumb=`/thumb/${n}.png`;
      if(detailCase==='single')return res.end(`<article><img src='${image}'></article><aside><a href='/other-book'><img src='/ad.jpg'></a></aside>`);
      if(detailCase==='lazy')return res.end(`<article><picture><source srcset='${image} 1600w'><img src='/loading.jpg' data-src='${thumb}' data-original='${image}'></picture></article>`);
      if(detailCase==='ambiguous')return res.end(`<article><img src='${image}'><img src='/image-${(Number(n)+1)%5}.png'></article>`);
      if(detailCase==='unavailable')return res.end('<article><img src="/loading.jpg"></article>');
      return res.end(`<article><a href='${image}'><img src='${detailCase?thumb:image}'></a></article>`);
    }
    const page2 = req.url.includes('page=2');
    const indexes = mode === 'multi' ? (page2 ? [3,4] : [0,1,2]) : [0,1,2,3,4];
    res.end(`<title>Cache acceptance</title><style>p{display:inline-block;margin:8px}img{width:80px;height:80px}</style><article class='post-content'>${indexes.map(i => `<p>${mode==='detail' ? `<a href='/detail/${i}'>` : ''}<img src='/image-${i}.png'>${mode==='detail' ? '</a>' : ''}</p>`).join('')}</article>${mode==='multi' ? '<nav class="pagination"><a href="/work?page=1">1</a><a href="/work?page=2">2</a></nav>' : ''}`);
  });
  await require('./local-server.cjs').listen(server);
  const url = `http://127.0.0.1:${server.address().port}/work`;
  allowFixture(url);
  while(!formalWindow || formalWindow.webContents.isLoadingMainFrame()) await wait(30);
  const win=formalWindow;
  await wait(200);
  await (async () => {
    const exec = code => win.webContents.executeJavaScript(code);
    const until = async code => { for (let i=0;i<300;i++) { const error=await exec('window.__testAlert');if(error)throw new Error(`UI提示：${error}`);if (await exec(code)) return; await wait(100); } throw new Error(`UI timeout: ${code}`); };
    try {
      await exec(`window.alert=message=>{window.__testAlert=String(message)};window.confirm=message=>{if(${failure}&&message.includes('套图识别结果不完整')){window.__expectedConfirm=message;return true;}window.__testAlert='意外确认提示：'+message;return false};true`);
      if (mode==='resume') {
        await wait(1200);
        await exec("document.querySelector('#resumeSavedGalleryBtn').click()");
        await until("document.querySelector('dialog[open]')!==null");
        await exec("[...document.querySelectorAll('dialog[open] button')].find(x=>x.textContent==='继续此任务').click()");
        await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");
        const expected=similar?images.slice(1):dedup?[images[0],images[1],images[2],images[4]]:images;
        const actualFiles=fs.readdirSync(output).filter(name=>/^\d+\.(png|jpg|webp)$/.test(name)).sort();if(actualFiles.length!==expected.length)throw new Error('restart count mismatch');
        for(let i=0;i<expected.length;i++) { const file=path.join(output,actualFiles[i]); if(!fs.readFileSync(file).equals(expected[i])) throw new Error('restart content mismatch'); }
        fs.writeFileSync(path.join(root,'restart-complete.png'),(await win.capturePage()).toPNG());
        fs.writeFileSync(path.join(root,'restart-result.json'),JSON.stringify({ok:true,offlineCacheRecovery:true,requests},null,2));
        console.log(JSON.stringify({ok:true,mode,root})); server.close(); app.quit(); return;
      }
      const browser = mode === 'browser' || mode === 'manual';
      await exec(`document.querySelector('#urlInput').value=${JSON.stringify(url)};document.querySelector('${browser ? '#browserModeHeroBtn' : mode==='plain' ? '#plainModeHeroBtn' : '#startBtn'}').click()`);
      if (browser) {
        await until("document.querySelector('#browserLoadStatus').textContent.includes('加载完成')");
        if (mode === 'manual') {
          const view = await currentView(win,url);
          for (let index=0;index<5;index++) {
            await rightClickImage(win,view,index,root,'formal-manual');
            await until(`document.querySelector('#browserSelectedCount').textContent.includes('${index+1} 张')`);
          }
        } else await exec("document.querySelector('#browserAutoScrollBtn').click()");
        await until("document.querySelector('#browserSelectedCount').textContent.includes('5 张')");
        await exec("document.querySelector('#browserFinishBtn').click()");
      }
      await until("document.querySelectorAll('#imageGrid .card').length===5");
      if(summaryTest){
        const checks=[];
        async function selected(label,count){await until(`document.querySelector('#selectedCount').textContent==='${count} 张'&&document.querySelector('#dedupStatus').textContent.includes('已选 ${count} ·')&&document.querySelector('#similarStatus').textContent.includes('已选 ${count} ·')`);checks.push({label,count,stats:await exec("({exact:document.querySelector('#dedupStatus').textContent,similar:document.querySelector('#similarStatus').textContent,pixels:document.querySelector('#pixelStats').textContent})")});await fs.promises.writeFile(path.join(root,'summary-checks.json'),JSON.stringify(checks,null,2));}
        async function mouse(selector){const point=await exec(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});el.scrollIntoView({block:'center'});const r=el.getBoundingClientRect();return{x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)}})()`);win.focus();win.webContents.sendInputEvent({type:'mouseMove',...point});win.webContents.sendInputEvent({type:'mouseDown',button:'left',clickCount:1,...point});win.webContents.sendInputEvent({type:'mouseUp',button:'left',clickCount:1,...point});}
        await until("document.querySelector('#statsText').textContent.includes('尺寸分析完成')");await selected('new-unchecked',5);
        await mouse('.card .card-select-hit');await selected('native-manual',4);
        await exec("document.querySelector('#pixelEnabled').checked=true;document.querySelector('#pixelWidth').value=804;document.querySelector('#pixelHeight').value=800;document.querySelector('#pixelEnabled').dispatchEvent(new Event('input'));true");await selected('pixel-on',1);
        await exec("document.querySelector('#pixelWidth').value=802;document.querySelector('#pixelWidth').dispatchEvent(new Event('input'));true");await selected('pixel-threshold',2);
        await exec("document.querySelector('#formatChips [data-format=WEBP]').click()");await selected('format-and-pixels',1);
        await exec("document.querySelector('#pixelEnabled').checked=false;document.querySelector('#pixelEnabled').dispatchEvent(new Event('input'));true");await selected('pixels-off-format-stays',1);
        await exec("document.querySelector('#formatChips [data-format=JPG]').click()");await selected('jpg-format',2);
        await exec("document.querySelector('#formatChips [data-format=all]').click()");await selected('filters-off-selection-retained',4);
        await mouse('.card .card-select-hit');await selected('manual-restore',5);
        await exec("document.querySelector('#dedupStart').click()");await until("document.querySelector('#dedupStatus').textContent.includes('校验完成')");await selected('exact-dedup',4);
        await exec("document.querySelector('#dedupKeepAll').click()");await selected('keep-all',5);
        await exec("document.querySelector('#dedupRestore').click()");await until("document.querySelector('#dedupStatus').textContent.includes('尚未校验')");await selected('undo-dedup',5);
        await exec("document.querySelector('#backBtn').click()");await until("!document.querySelector('#hero').classList.contains('hidden')");
        await exec(`document.querySelector('#urlInput').value=${JSON.stringify(url+'?fresh=1')};document.querySelector('#plainModeHeroBtn').click()`);await until("document.querySelectorAll('#imageGrid .card').length===5&&document.querySelector('#statsText').textContent.includes('尺寸分析完成')");await selected('switch-page-new-collection',5);
        if(!await exec("document.querySelector('#dedupStatus').textContent.includes('已校验 0')&&document.querySelector('#similarStatus').textContent.includes('已检查 0')"))throw Error('Old check state leaked');
        // A brush over the entire queue toggles all, using the real native mouse stream.
        for(let i=0;i<5;i++)await mouse(`.card:nth-child(${i+1}) .card-select-hit`);await selected('cancel-all',0);
        for(let i=0;i<5;i++)await mouse(`.card:nth-child(${i+1}) .card-select-hit`);await selected('select-all',5);
        await mouse('.card:nth-child(1) .card-select-hit');await mouse('.card:nth-child(3) .card-select-hit');await selected('final-effective-download',3);
        fs.writeFileSync(path.join(root,'selection-summary.png'),(await win.capturePage()).toPNG());
        await exec("document.querySelector('#downloadBtn').click()");await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");
        const files=fs.readdirSync(output).filter(n=>/^\d+\./.test(n)).sort(),expected=[images[1],images[3],images[4]];
        if(files.length!==3)throw Error('Wrong selected download count');const rows=await Promise.all(files.map(async(name,i)=>{const bytes=fs.readFileSync(path.join(output,name));if(!bytes.equals(expected[i]))throw Error('Downloaded queue differs from selection');const m=await sharp(bytes).metadata();return{name,width:m.width,height:m.height,format:m.format,sha256:crypto.createHash('sha256').update(bytes).digest('hex')};}));
        fs.writeFileSync(path.join(root,'complete.png'),(await win.capturePage()).toPNG());fs.writeFileSync(path.join(root,'summary-result.json'),JSON.stringify({ok:true,checks,rows,paths:{userData:app.getPath('userData'),sessionData:app.getPath('sessionData')}},null,2));console.log(JSON.stringify({ok:true,root,checks:checks.length,rows}));server.close();app.quit();return;
      }
      if(['ambiguous','unavailable'].includes(detailCase)){
        await exec("window.confirm=message=>{window.__manualChoiceNotice=message;return false};document.querySelector('#downloadBtn').click();true");await wait(300);
        const notice=await exec("window.__manualChoiceNotice||window.__testAlert||''");
        if(!/详情|识别|不完整|大图/.test(notice)||fs.existsSync(path.join(output,'.tuxia-gallery-task.json')))throw new Error('unresolved details accepted as complete');
        fs.writeFileSync(path.join(root,'detail-rejected.json'),JSON.stringify({ok:true,detailCase,candidates:5,notice,downloaded:0},null,2));fs.writeFileSync(path.join(root,'detail-rejected.png'),(await win.capturePage()).toPNG());console.log(JSON.stringify({ok:true,detailCase,root,manualCandidatesRetained:5}));server.close();app.quit();return;
      }
      const items = images.map((_,i) => ({ id: String(i), url: `${url.replace('/work','')}/image-${i}.png`, sourcePage: mode==='detail' ? `${url.replace('/work','')}/detail/${i}` : mode==='multi' && i>=3 ? `${url}?page=2` : url, order: i, format: 'png' }));
      if(process.argv.includes('--performance')){
        const {imageFeatures}=require('../src/main/image-similarity.cjs'),{performance,monitorEventLoopDelay}=require('node:perf_hooks');
        const fixtures=await require('./similarity-samples.cjs').samples(),bench=[];
        if(process.argv.includes('--settled-performance'))await until("document.querySelector('#statsText').textContent.includes('尺寸分析完成')");
        const probeStateBeforeBenchmark=await exec("document.querySelector('#statsText').textContent");
        await exec("window.__heartbeat={last:performance.now(),max:0,ticks:0};window.__beatTimer=setInterval(()=>{const n=performance.now();window.__heartbeat.max=Math.max(window.__heartbeat.max,n-window.__heartbeat.last);window.__heartbeat.last=n;window.__heartbeat.ticks++},16);true");
        for(const count of [100,300,600]){
          let profiler=null,post=null;
          if(count===100&&process.argv.includes('--profile-performance')){const {Session}=require('node:inspector');profiler=new Session();profiler.connect();post=(method)=>new Promise((resolve,reject)=>profiler.post(method,(error,result)=>error?reject(error):resolve(result)));await post('Profiler.enable');await post('Profiler.start');}
          const lag=monitorEventLoopDelay({resolution:10});lag.enable();let maxRss=0;const start=performance.now(),features=[];
          const featureTimings=[],lagPeaks=[];let highLag=0;
          for(let i=0;i<count;i++){const began=performance.now();features.push(await imageFeatures(fixtures[i%fixtures.length]));featureTimings.push({index:i,ms:performance.now()-began});maxRss=Math.max(maxRss,process.memoryUsage().rss);if(lag.max/1e6>Math.max(250,highLag)){highLag=lag.max/1e6;lagPeaks.push({index:i,elapsedMs:performance.now()-start,eventLoopDelayMs:highLag});}}
          const featureMs=performance.now()-start;lag.disable();
          if(profiler){const {profile}=await post('Profiler.stop');profiler.disconnect();fs.writeFileSync(path.join(root,'first-100.cpuprofile'),JSON.stringify(profile));}
          const grouping=await exec(`(async()=>{const {groupSimilarImages}=await import('./src/renderer/image-similarity.js');const values=${JSON.stringify(features)};const items=values.map((_,i)=>({id:String(i),url:String(i)})),map=new Map(values.map((v,i)=>[String(i),{...v,url:String(i)}]));const start=performance.now();const groups=await groupSimilarImages(items,map);return{ms:performance.now()-start,groups:groups.length,heartbeat:window.__heartbeat};})()`);
          const metrics=app.getAppMetrics().map(p=>({pid:p.pid,type:p.type,workingSetKiB:p.memory?.workingSetSize||0,privateKiB:p.memory?.privateBytes||0}));
          bench.push({count,featureMs,maxRssBytes:maxRss,mainEventLoopMaxMs:lag.max/1e6,probeStateBeforeBenchmark,settledProbe:process.argv.includes('--settled-performance'),profiled:!!profiler,slowestFeatures:featureTimings.sort((a,b)=>b.ms-a.ms).slice(0,5),lagPeaks,grouping,metrics,totalWorkingSetKiB:metrics.reduce((n,p)=>n+p.workingSetKiB,0)});
        }
        await exec('clearInterval(window.__beatTimer)');fs.writeFileSync(path.join(root,'performance.json'),JSON.stringify(bench,null,2));console.log(JSON.stringify({performance:bench,root}));
      }
      // Use the source contexts actually displayed by the production queue.
      const contexts = await exec("Array.from(document.querySelectorAll('#imageGrid .card')).map(c=>c.dataset)");
      if(browser&&(rateTest||cancelCheck)){
        await until("[...document.querySelectorAll('#imageGrid .thumb')].every(i=>i.complete&&i.naturalWidth>0)");
        const ownedCacheRoot=path.join(user,'gallery-content-cache');
        for(const id of fs.readdirSync(ownedCacheRoot))if(/^[0-9a-f-]{36}$/.test(id)){const dir=path.join(ownedCacheRoot,id);for(const file of fs.readdirSync(dir))if(/^[0-9a-f]{64}\.image$/.test(file))fs.unlinkSync(path.join(dir,file));}
      }
      if(rateTest) { await wait(800); limited=true; }
      let prepared;
      if(similar){
        if(cancelCheck)slow=true;
        let originalSelection=5,exactRequests=null;
        if(dedup){await exec("document.querySelector('#dedupStart').click()");await until("document.querySelector('#dedupStatus').textContent.includes('校验完成')");originalSelection=4;exactRequests=requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty')&&r.url.startsWith('/image-')).length;}
        await exec("document.querySelector('#similarStart').click()");
        if(cancelCheck){await wait(150);await exec("document.querySelector('#similarCancel').click()");await until("document.querySelector('#similarStatus').textContent.includes('已取消')");if(!(await exec("document.querySelector('#selectedCount').textContent.includes('5 张')")))throw new Error('cancel changed selection');fs.writeFileSync(path.join(root,'cancel-check.json'),JSON.stringify({ok:true,selection:5,requests},null,2));console.log(JSON.stringify({ok:true,mode:'cancel-check',root}));server.close();app.quit();return;}
        await until(`document.querySelector('#similarStatus').textContent.includes('${rateTest?'限流':'检查完成'}')`);
        if(!(await exec(`document.querySelector('#selectedCount').textContent.includes('${originalSelection} 张')`)))throw new Error('similarity changed selection');
        if(dedup&&exactRequests!==requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty')&&r.url.startsWith('/image-')).length)throw new Error('similarity refetched exact cache');
        if(!rateTest){
        const sensitivity={};
        for(const level of ['strict','loose','standard']){await exec(`document.querySelector('#similarLevel').value='${level}';document.querySelector('#similarLevel').dispatchEvent(new Event('change'))`);await wait(50);sensitivity[level]=await exec("document.querySelector('#similarStatus').textContent");}
        await exec("document.querySelector('#imageSimilarity details').open=true");
        fs.writeFileSync(path.join(root,'similar-groups.png'),(await win.capturePage()).toPNG());
        await exec("const input=[...document.querySelectorAll('#similarGroups input')].find(i=>i.checked);input.click()");
        await until(`document.querySelector('#selectedCount').textContent.includes('${originalSelection-1} 张')`);
        prepared={status:await exec("document.querySelector('#similarStatus').textContent"),sensitivity,exactRequests};
        }else prepared={status:await exec("document.querySelector('#similarStatus').textContent")};
      } else if(dedup) {
        await exec("document.querySelector('#dedupStart').click()");
        await until(`document.querySelector('#dedupStatus').textContent.includes('${mode==='rate'?'限流':'校验完成'}')`);
        if(mode!=='rate' && !(await exec("document.querySelector('#dedupStatus').textContent.includes('重复组 1')")))throw new Error('duplicate group mismatch');
        await exec("document.querySelector('#contentDedup details').open=true");
        fs.writeFileSync(path.join(root,'dedup-groups.png'),(await win.capturePage()).toPNG());
        if(keep) await exec("document.querySelector('#dedupGroups input:not(:checked)').click()");
        if(keep)fs.writeFileSync(path.join(root,'dedup-restored.png'),(await win.capturePage()).toPNG());
        if(mode!=='rate')await until(`document.querySelector('#selectedCount').textContent.includes('${keep?5:4} 张')`);
        prepared={status:await exec("document.querySelector('#dedupStatus').textContent")};
      } else prepared = await exec(`window.tuxiaDesktop.prepareGalleryCache({galleryUrl:${JSON.stringify(url)},items:${JSON.stringify(items)}})`);
      if(rateTest) {
        if(dedup||similar ? !prepared.status.includes('限流') : prepared.results[0]?.code!=='rate-limited') throw new Error('cache did not rate-limit');
        const before=requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty')&&r.url.startsWith('/image-')).length;
        await exec("document.querySelector('#downloadBtn').click()");
        await until("document.querySelector('#progressText').textContent.includes('暂停')");
        const after=requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty')&&r.url.startsWith('/image-')).length;
        if(before!==after) throw new Error('download ignored cache rate-limit');
        await exec(`(()=>{const image=document.createElement('img');image.src=${JSON.stringify(url.replace('/work','')+'/image-0.png?verify-after-limit=1')};document.body.append(image);return true})()`);
        await wait(250);
        if(requests.some(r=>r.url.includes('verify-after-limit')))throw new Error('new preview request escaped persisted rate limit');
        fs.writeFileSync(path.join(root,'rate-paused.png'),(await win.capturePage()).toPNG());
        fs.writeFileSync(path.join(root,'rate-result.json'),JSON.stringify({ok:true,prepared,before,after,requests},null,2));
        console.log(JSON.stringify({ok:true,mode,root,before,after})); server.close();app.quit();return;
      }
      if (!dedup && !similar && (!prepared.ok || prepared.results.filter(x=>x.ok).length!==5)) throw new Error(JSON.stringify(prepared));
      // End the preview phase (including error responses) before measuring the
      // formal-save phase. A previously issued preview is not a downloader retry.
      await until("[...document.querySelectorAll('#imageGrid .thumb')].every(i=>i.complete)");
      const before = requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty') && r.url.startsWith('/image-')).length;
      if (mode === 'damaged') {
        const cacheRoot = path.join(user, 'gallery-content-cache', prepared.cacheId);
        const entries = fs.readdirSync(cacheRoot).filter(x=>x.endsWith('.image'));
        fs.writeFileSync(path.join(cacheRoot,entries[0]),'damaged');
        fs.unlinkSync(path.join(cacheRoot,entries[1]));
      }
      if (restartTest||cancelTask) await exec("window.tuxiaDesktop.onDownloadProgress(p=>{if(p.state==='downloaded'&&p.success===1)window.tuxiaDesktop.pauseGalleryDownload()});true");
      if(abrupt){
        const send=win.webContents.send.bind(win.webContents);let ended=false;
        win.webContents.send=(channel,...args)=>{send(channel,...args);if(!ended&&channel==='downloads:progress'&&args[0]?.state==='gallery-thumbnail'){ended=true;fs.writeFileSync(path.join(root,'abrupt-info.json'),JSON.stringify({root,expectedExit:73,sourceClosedOnExit:true}));console.log(JSON.stringify({ok:true,abrupt:true,root,expectedExit:73}));setImmediate(()=>app.exit(73));}};
      }
      await exec("document.querySelector('#downloadBtn').click()");
      if(abrupt){await new Promise(()=>{});return;}
      if(restartTest||cancelTask) {
        await until("document.querySelector('#progressText').textContent.includes('暂停')");
        if(sameWindowResume){
          const healthy=fs.readdirSync(output).filter(n=>/^\d+\./.test(n)).map(name=>({name,sha256:crypto.createHash('sha256').update(fs.readFileSync(path.join(output,name))).digest('hex')}));
          await exec("document.querySelector('#galleryResumeBtn').click()");await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");
          const state=await exec("({exact:document.querySelector('#dedupStatus').textContent,similar:document.querySelector('#similarStatus').textContent,selected:document.querySelector('#selectedCount').textContent})");
          if(!state.exact.includes('候选 0 · 已校验 0')||!state.exact.includes('尚未校验')||state.selected!=='0 张')throw Error('Resume retained old candidate check state');
          const expected=[images[0],images[1],images[2],images[4]],files=fs.readdirSync(output).filter(n=>/^\d+\./.test(n)).sort();if(files.length!==4||files.some((name,i)=>!fs.readFileSync(path.join(output,name)).equals(expected[i])))throw Error('Recovery mapping changed');
          for(const old of healthy)if(crypto.createHash('sha256').update(fs.readFileSync(path.join(output,old.name))).digest('hex')!==old.sha256)throw Error('Recovery modified healthy file');
          fs.writeFileSync(path.join(root,'same-window-resume.png'),(await win.capturePage()).toPNG());fs.writeFileSync(path.join(root,'same-window-resume.json'),JSON.stringify({ok:true,state,healthy,files,requests},null,2));console.log(JSON.stringify({ok:true,root,sameWindowResume:true,files}));server.close();app.quit();return;
        }
        if(cancelTask){
          const before=fs.readdirSync(output).filter(n=>/^\d+\./.test(n)).map(name=>({name,hash:crypto.createHash('sha256').update(fs.readFileSync(path.join(output,name))).digest('hex')}));
          await exec("document.querySelector('#galleryCancelBtn').click()");await until("document.querySelector('#progressText').textContent.includes('取消')");
          for(const file of before)if(crypto.createHash('sha256').update(fs.readFileSync(path.join(output,file.name))).digest('hex')!==file.hash)throw new Error('cancel modified saved file');
          const task=JSON.parse(fs.readFileSync(path.join(output,'.tuxia-gallery-task.json'),'utf8'));
          if(task.status!=='cancelled'||fs.existsSync(path.join(user,'gallery-content-cache',task.cacheId)))throw new Error('cancel failed to clean own cache');
          fs.writeFileSync(path.join(root,'cancel-task.json'),JSON.stringify({ok:true,mode,before,taskStatus:task.status,cacheCleaned:true},null,2));console.log(JSON.stringify({ok:true,mode,cancelTask:true,root}));server.close();app.quit();return;
        }
        fs.writeFileSync(path.join(root,'restart-paused.png'),(await win.capturePage()).toPNG());
        console.log(JSON.stringify({ok:true,paused:true,root})); server.close(); app.quit(); return;
      }
      await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");
      const after = requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty') && r.url.startsWith('/image-')).length;
      const files = fs.readdirSync(output).filter(x=>/^\d+\.(png|jpg|webp)$/.test(x)).sort();
      if (files.length !== (similar?(dedup||failure?3:4):failure?3:dedup&&!keep?4:5) || after-before !== (failure?3:mode==='damaged' ? 2 : 0)) throw new Error(`cache reuse failed files=${files.length}, requests=${before}->${after}`);
      const expected=similar?(dedup?images.slice(2):images.slice(1)):dedup&&!keep?[images[0],images[1],images[2],images[4]]:images;
      const rows = files.map((file,i) => { const bytes = fs.readFileSync(path.join(output,file)); const hash = crypto.createHash('sha256').update(bytes).digest('hex'); if (hash!==crypto.createHash('sha256').update(expected[i]).digest('hex')) throw new Error('hash mismatch'); return { file, sha256: hash }; });
      fs.writeFileSync(path.join(root, 'complete.png'), (await win.capturePage()).toPNG());
      fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ mode, before, after, prepared, contexts, rows, requests },null,2));
      if(failure){
        failing=false;const count=requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty')&&r.url.startsWith('/image-')).length;
        await exec("document.querySelector('#retryFailuresBtn').click()");
        await until("document.querySelector('#downloadComplete h3').textContent==='下载完成'&&!document.querySelector('#downloadComplete').classList.contains('hidden')");
        for(let n=0;n<100&&!fs.existsSync(path.join(output,'004.png'));n++)await wait(50);
        if(!fs.readFileSync(path.join(output,'004.png')).equals(images[4]))throw new Error('failed image recovery mismatch');
        for(const row of rows)if(crypto.createHash('sha256').update(fs.readFileSync(path.join(output,row.file))).digest('hex')!==row.sha256)throw new Error('recovery changed healthy file');
        const next=requests.filter(r=>(r.ua==='Tuxia/0.5'||r.dest==='empty')&&r.url.startsWith('/image-')).length;if(next-count!==1)throw new Error('recovery repeated healthy downloads');
        fs.writeFileSync(path.join(root,'failure-recovered.json'),JSON.stringify({ok:true,mode,requestsBefore:count,requestsAfter:next},null,2));
      }
      console.log(JSON.stringify({ ok:true, mode, root, before, after, rows }));
    } catch(error) { console.error(error.stack); fs.writeFileSync(path.join(root,'requests-error.json'), JSON.stringify(requests,null,2)); fs.writeFileSync(path.join(root,'error.png'),(await win.capturePage()).toPNG()); process.exitCode=1; }
    server.close(); app.quit();
  })();
})().catch(error => { console.error(error); app.exit(1); });
require('../src/main/main.cjs');
