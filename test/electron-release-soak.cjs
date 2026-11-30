require('./test-isolation.cjs').install();
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto');
const {app,powerSaveBlocker,powerMonitor}=require('electron');
const {currentView,rightClickImage}=require('./native-image-click.cjs');
const minutes=Number(process.argv.find(a=>a.startsWith('--minutes='))?.slice(10)||120);
const cycleDelay=Math.max(250,Number(process.argv.find(a=>a.startsWith('--cycle-delay='))?.slice(14)||30000));
const root=path.resolve('dist',`release-soak-${Date.now()}`),data=path.join(root,'userdata'),out=path.join(root,'output');
fs.mkdirSync(data,{recursive:true});fs.mkdirSync(out);app.setPath('userData',data);
fs.writeFileSync(path.join(data,'settings.json'),JSON.stringify({lastDownloadDirectory:out,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
const wait=ms=>new Promise(r=>setTimeout(r,ms));const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
let win,images,server,start,finished=false,cycle=Number(process.argv.find(a=>a.startsWith('--start-cycle='))?.slice(14)||0),sampling=false,failures=[],cycles=[],maxHeartbeatMs=0;
function sourceHashes(){const result={};const walk=dir=>{for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else if(/\.(?:c?js)$/.test(entry.name))result[file]=digest(fs.readFileSync(file));}};walk('src');for(const file of ['index.html','style.css','package.json'])result[file]=digest(fs.readFileSync(file));return result;}
let initialSources;
let lastSampleWall=0,activeElapsedMs=0,largestSamplingGapMs=0,awakeBlocker=null;
const failing=new Set(),saved=new Map();
async function disk(dir){let bytes=0,files=0,tmp=0;try{for(const e of await fsp.readdir(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory()){const c=await disk(p);bytes+=c.bytes;files+=c.files;tmp+=c.tmp;}else if(e.isFile()){const s=await fsp.stat(p);bytes+=s.size;files++;if(/\.(part|tmp)$/.test(e.name))tmp++;}}}catch{}return{bytes,files,tmp};}
const ex=code=>win.webContents.executeJavaScript(code);
async function until(code){for(let n=0;n<350;n++){const err=await ex('window.__soakError');if(err)throw Error(err);if(await ex(code))return;await wait(100);}throw Error(`UI timeout: ${code}`);}
async function sample(){if(sampling||finished||!win||win.isDestroyed())return;sampling=true;try{const metrics=app.getAppMetrics().map(p=>({pid:p.pid,type:p.type,workingSetKiB:p.memory?.workingSetSize||0,privateKiB:p.memory?.privateBytes||0}));const heartbeat=await ex('window.__soakHeartbeat||null');if(heartbeat)maxHeartbeatMs=Math.max(maxHeartbeatMs,heartbeat.max);const cache=await disk(path.join(data,'gallery-content-cache')),output=await disk(out),now=Date.now(),gap=now-lastSampleWall;largestSamplingGapMs=Math.max(largestSamplingGapMs,gap);if(gap>30000||gap<0){failures.push({environment:'sampling-gap',gapMs:gap,at:new Date(now).toISOString()});fs.appendFileSync(path.join(root,'failures.jsonl'),JSON.stringify(failures.at(-1))+'\n');}activeElapsedMs+=Math.max(0,Math.min(gap,15000));lastSampleWall=now;fs.appendFileSync(path.join(root,'samples.jsonl'),JSON.stringify({at:new Date(now).toISOString(),elapsedMs:now-start,activeElapsedMs,cycle,metrics,totalWorkingSetKiB:metrics.reduce((n,p)=>n+p.workingSetKiB,0),heartbeat,cache,output})+'\n');}catch(e){failures.push({environment:'sample-error',error:String(e)});fs.appendFileSync(path.join(root,'sample-errors.log'),String(e)+'\n');}finally{sampling=false;}}
async function install(){await ex("window.alert=m=>{window.__soakError=String(m)};window.confirm=m=>{window.__soakError='unexpected confirmation: '+m;return false};window.__soakHeartbeat={last:performance.now(),max:0,ticks:0};window.__soakBeat=setInterval(()=>{const n=performance.now();window.__soakHeartbeat.max=Math.max(window.__soakHeartbeat.max,n-window.__soakHeartbeat.last);window.__soakHeartbeat.last=n;window.__soakHeartbeat.ticks++},50);true");}
async function runCycle(){
 const mode=['plain','multi','browser','manual','detail'][cycle%5],base=`http://127.0.0.1:${server.address().port}`,url=`${base}/work?cycle=${cycle}&mode=${mode}`;
 const action=cycle%10===3?'pause-resume':cycle%10===7?'cancel':cycle%10===5?'failure-recovery':'normal';if(action==='failure-recovery')failing.add(cycle);
 const began=Date.now();await ex(`window.__soakError=null;document.querySelector('#urlInput').value=${JSON.stringify(url)};document.querySelector('${['browser','manual'].includes(mode)?'#browserModeHeroBtn':mode==='plain'?'#plainModeHeroBtn':'#startBtn'}').click()`);
 if(['browser','manual'].includes(mode)){
  await until("document.querySelector('#browserLoadStatus').textContent.includes('加载完成')");
  if(mode==='manual'){
   const view=await currentView(win,url);
   for(let i=0;i<4;i++){await rightClickImage(win,view,i,root,`cycle-${cycle}`);await until(`document.querySelector('#browserSelectedCount').textContent.includes('${i+1} 张')`);}
  }else await ex("document.querySelector('#browserAutoScrollBtn').click()");
  await until("document.querySelector('#browserSelectedCount').textContent.includes('4 张')");await ex("document.querySelector('#browserFinishBtn').click()");
 }
 await until(`!document.querySelector('#results').classList.contains('hidden')&&document.querySelector('#pageTitle').textContent===${JSON.stringify(['browser','manual'].includes(mode)?'浏览器采集结果':`Soak ${cycle}`)}`);
 await until("document.querySelectorAll('#imageGrid .card').length===4");
 await ex("document.querySelector('#dedupStart').click()");await until("document.querySelector('#dedupStatus').textContent.includes('校验完成')");
 await until("document.querySelector('#selectedCount').textContent.includes('3 张')");
 await ex("document.querySelector('#similarStart').click()");await until("document.querySelector('#similarStatus').textContent.includes('检查完成')");
 if(!await ex("document.querySelector('#selectedCount').textContent.includes('3 张')"))throw Error('similarity changed selection');
 if(['pause-resume','cancel'].includes(action))await ex("(()=>{let stopped=false;window.__pauseOff=window.tuxiaDesktop.onDownloadProgress(p=>{if(!stopped&&p.state==='downloaded'&&p.success===1){stopped=true;window.tuxiaDesktop.pauseGalleryDownload()}});return true})()");
 await ex("document.querySelector('#downloadBtn').click()");
 if(['pause-resume','cancel'].includes(action)){
  await until("document.querySelector('#progressText').textContent.includes('暂停')");await ex('window.__pauseOff();true');
  if(action==='cancel'){await ex("document.querySelector('#galleryCancelBtn').click()");await until("document.querySelector('#progressText').textContent.includes('取消')");}
  else{await ex("document.querySelector('#galleryResumeBtn').click()");await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");}
 }else{
  await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");
  if(action==='failure-recovery'){failing.delete(cycle);await ex("document.querySelector('#retryFailuresBtn').click()");await until("document.querySelector('#downloadComplete h3').textContent==='下载完成'&&!document.querySelector('#downloadComplete').classList.contains('hidden')");}
 }
 const records=fs.readdirSync(out).filter(n=>/^\.tuxia-gallery-task(?:-[a-f0-9-]+)?\.json$/.test(n)).map(n=>JSON.parse(fs.readFileSync(path.join(out,n),'utf8')));const task=records.find(r=>r.galleryUrl===url);if(!task)throw Error('formal task missing');
 if(task.status!==(action==='cancel'?'cancelled':'complete'))throw Error('unexpected final task status '+task.status);
 for(const row of task.rows.filter(r=>r.status==='complete')){const imageIndex=Number(new URL(row.url).pathname.split('/').at(-1)),bytes=fs.readFileSync(path.join(out,row.filename));if(!bytes.equals(images[imageIndex]))throw Error('saved file mismatch');saved.set(row.filename,digest(bytes));}
 for(const [file,hash]of saved)if(digest(fs.readFileSync(path.join(out,file)))!==hash)throw Error('existing saved file changed');
 const cache=await disk(path.join(data,'gallery-content-cache'));if(cache.tmp)throw Error('temporary cache file remains after task');
 await ex("document.querySelector('#homeBrandBtn').click()");await until("!document.querySelector('#hero').classList.contains('hidden')");
 const record={cycle,mode,action,taskId:task.id,status:task.status,durationMs:Date.now()-began,savedFiles:saved.size,cache};cycles.push(record);fs.appendFileSync(path.join(root,'cycles.jsonl'),JSON.stringify(record)+'\n');
 if(cycle%10===0)fs.writeFileSync(path.join(root,`cycle-${cycle}.png`),(await win.capturePage()).toPNG());
}
(async()=>{
 const s=await require('./similarity-samples.cjs').samples();images=[s[0],s[0],s[2],s[7]];
 server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://local.test'),c=Number(u.searchParams.get('cycle')||u.pathname.split('/')[2]),mode=u.searchParams.get('mode')||'plain';
  if(u.pathname.startsWith('/image/')){const i=Number(u.pathname.split('/').at(-1));if(failing.has(c)&&i===3&&req.headers['user-agent']==='Tuxia/0.5'){res.writeHead(404);return res.end();}res.writeHead(200,{'content-type':'image/png','cache-control':'no-store'});return res.end(images[i]);}
  res.writeHead(200,{'content-type':'text/html'});
  if(u.pathname.startsWith('/detail/')){const i=Number(u.pathname.split('/').at(-1));return res.end(`<article><a href='/image/${i}?cycle=${c}'><img src='/image/${i}?cycle=${c}'></a></article>`);}
  const page=Number(u.searchParams.get('page')||1),ids=mode==='multi'?(page===1?[0,1]:[2,3]):[0,1,2,3];
  res.end(`<title>Soak ${c}</title><style>p{display:inline-block;margin:8px}img{width:80px;height:80px}</style><article class='post-content'>${ids.map(i=>`<p>${mode==='detail'?`<a href='/detail/${c}/${i}'>`:''}<img src='/image/${i}?cycle=${c}'>${mode==='detail'?'</a>':''}</p>`).join('')}</article>${mode==='multi'?`<nav class='pagination'><a href='/work?cycle=${c}&mode=multi&page=1'>1</a><a href='/work?cycle=${c}&mode=multi&page=2'>2</a></nav>`:''}`);
 });await require('./local-server.cjs').listen(server);
 while(!win||win.webContents.isLoadingMainFrame())await wait(30);await wait(400);await install();initialSources=sourceHashes();
 awakeBlocker=powerSaveBlocker.start('prevent-display-sleep');
 if(!powerSaveBlocker.isStarted(awakeBlocker))throw Error('Cannot keep isolated long test awake');
 for(const event of ['suspend','resume'])powerMonitor.on(event,()=>{const value={event,at:new Date().toISOString()};fs.appendFileSync(path.join(root,'power-events.jsonl'),JSON.stringify(value)+'\n');if(event==='suspend')failures.push({environment:'system-suspend',...value});});
 start=Date.now();lastSampleWall=start;const deadline=start+minutes*60000;const timer=setInterval(()=>sample(),10000);
 fs.writeFileSync(path.join(root,'started.json'),JSON.stringify({root,start:new Date(start).toISOString(),deadline:new Date(deadline).toISOString(),minutes,pid:process.pid,profile:data,output:out,sourceHashes:initialSources},null,2));console.log(JSON.stringify({started:true,root,minutes,pid:process.pid}));
 try{
  while(Date.now()<deadline){try{await runCycle();}catch(error){failures.push({cycle,error:error.stack,elapsedMs:Date.now()-start});fs.appendFileSync(path.join(root,'failures.jsonl'),JSON.stringify(failures.at(-1))+'\n');fs.writeFileSync(path.join(root,`error-${cycle}.png`),(await win.capturePage()).toPNG());try{await ex('window.tuxiaDesktop.cancelGalleryCache();window.tuxiaDesktop.cancelGalleryDownload();true');await wait(200);win.webContents.reload();await new Promise(r=>win.webContents.once('did-finish-load',r));await wait(400);await install();}catch{}if(failures.length>=10)throw Error('too many cycle failures');}
   cycle++;await sample();console.log(JSON.stringify({elapsedMinutes:(Date.now()-start)/60000,cycle,failures:failures.length,saved:saved.size}));await wait(Math.min(cycleDelay,Math.max(0,deadline-Date.now())));
  }
 }catch(error){failures.push({fatal:String(error)});}finally{
  clearInterval(timer);while(sampling)await wait(10);await sample();finished=true;const report={ok:failures.length===0&&activeElapsedMs>=minutes*60000,root,start:new Date(start).toISOString(),end:new Date().toISOString(),elapsedMs:Date.now()-start,activeElapsedMs,largestSamplingGapMs,temporaryAwakeBlocker:true,requiredMs:minutes*60000,cycles:cycles.length,failures,savedFiles:saved.size,maxHeartbeatMs,cache:await disk(path.join(data,'gallery-content-cache')),output:await disk(out)};
  if(awakeBlocker!==null)powerSaveBlocker.stop(awakeBlocker);
  report.sourceUnchanged=JSON.stringify(initialSources)===JSON.stringify(sourceHashes());if(!report.sourceUnchanged)report.ok=false;fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));server.close();app.quit();
 }
})().catch(error=>{console.error(error);app.exit(1);});
app.on('browser-window-created',(_,w)=>{win=w;});require('../src/main/main.cjs');
