require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),sharp=require('sharp');
const {allowFixture}=require('./browser-session-fixture.cjs');
const {app,session}=require('electron');
const phase=process.argv.find(v=>v.startsWith('--phase='))?.slice(8)||'initial',scenario=process.argv.find(v=>v.startsWith('--scenario='))?.slice(11)||'direct';
const root=path.resolve(process.argv.find(v=>v.startsWith('--root='))?.slice(7)||`dist/browser-session-fixture-${scenario}-${Date.now()}`),user=path.join(root,'userdata'),output=path.join(root,'output'),base='http://127.0.0.1:19385';
fs.mkdirSync(user,{recursive:true});fs.mkdirSync(output,{recursive:true});app.setPath('userData',user);app.setPath('sessionData',user);allowFixture(base);
if(phase==='initial')fs.writeFileSync(path.join(user,'settings.json'),JSON.stringify({lastDownloadDirectory:output,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
const wait=ms=>new Promise(r=>setTimeout(r,ms)),hash=b=>crypto.createHash('sha256').update(b).digest('hex'),records=[];let win,server,images=[],rate=false;
const gates=[],sent=[];
const {BrowserSessionNetwork}=require('../src/main/browser-session-network.cjs');
const waitAllowed=BrowserSessionNetwork.prototype.waitAllowed;
BrowserSessionNetwork.prototype.waitAllowed=async function(value){const row={url:String(value),at:Date.now()};gates.push(row);try{const result=await waitAllowed.call(this,value);row.allowed=true;return result;}catch(e){row.allowed=false;row.code=e.code;throw e;}};
app.on('browser-window-created',(_,w)=>{win=w;w.hide();fs.appendFileSync(path.join(root,'events.log'),'window-created\n');});
const save=(name,value)=>fs.writeFileSync(path.join(root,name+'.json'),JSON.stringify(value,null,2));
async function screen(name){fs.writeFileSync(path.join(root,name+'.png'),(await win.capturePage()).toPNG());}
const ex=async s=>{fs.appendFileSync(path.join(root,'steps.log'),s.slice(0,140)+'\n');return Promise.race([win.webContents.executeJavaScript(s),wait(15000).then(()=>{throw Error('UI evaluation stalled '+s.slice(0,140));})]);};
async function until(code,ms=60000){const end=Date.now()+ms;while(Date.now()<end){if(await ex(code))return;await wait(60);}throw Error('UI timeout '+code);}
async function click(selector){await until(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});return e&&!e.disabled&&e.getClientRects().length})()`);await ex(`document.querySelector(${JSON.stringify(selector)}).click();true`);}
function task(){return JSON.parse(fs.readFileSync(path.join(output,'.tuxia-gallery-task.json')));}
function requests(){return records.filter(r=>/^\/full\//.test(r.url));}
async function browserReady(){for(let n=0;n<500;n++){const v=win.contentView.children.find(v=>v.webContents?.getURL().startsWith(base));if(v&&!v.webContents.isLoadingMainFrame())return v;await wait(40);}throw Error('Browser view timeout');}
async function grant(){const view=await browserReady();fs.appendFileSync(path.join(root,'events.log'),'browser-ready\n');await Promise.race([view.webContents.executeJavaScript("document.querySelector('#fixtureAllow')?.click();true"),wait(10000).then(()=>{throw Error('Fixture button evaluation timeout');})]);for(let n=0;n<500;n++){if(!view.webContents.isLoadingMainFrame()&&await view.webContents.executeJavaScript("!!document.querySelector('article img')"))return;await wait(40);}throw Error('Fixture session not established');}
async function resume(){await click('#resumeSavedGalleryBtn');await until("document.querySelector('dialog[open]')!==null");await ex("[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='继续此任务').click();true");}
(async()=>{
await app.whenReady();fs.appendFileSync(path.join(root,'events.log'),'ready\n');
for(const target of [session.defaultSession,session.fromPartition('persist:tuxia-browser')])target.webRequest.onSendHeaders({urls:['http://127.0.0.1:19385/*']},details=>sent.push({url:details.url,type:details.resourceType,at:Date.now()}));
images=await Promise.all([[1600,2400],[800,600],[1200,1600],[799,1600],[800,800],[333,500]].map(([width,height],i)=>sharp({create:{width,height,channels:3,background:{r:30+i*30,g:70+i*8,b:160-i*10}}}).toFormat(['jpeg','png','webp'][i%3]).toBuffer()));
fs.appendFileSync(path.join(root,'events.log'),'images-ready\n');
server=http.createServer((req,res)=>{const url=new URL(req.url,base),authenticated=/fixture=granted/.test(req.headers.cookie||'');records.push({url:req.url,authenticated,referer:req.headers.referer||null,at:Date.now(),dest:req.headers['sec-fetch-dest']||null});res.setHeader('Cache-Control','no-store');
if(url.pathname==='/grant'){res.writeHead(302,{'Set-Cookie':'fixture=granted; Max-Age=86400; HttpOnly; SameSite=Lax; Path=/','Location':'/album?page=2'});res.end();return;}
if(!authenticated){res.writeHead(403,{'Content-Type':'text/html'});res.end(`<title>Fixture session required</title><button id="fixtureAllow" onclick="location='/grant'">建立测试会话（不是真实年龄验证）</button>`);return;}
const image=/^\/(full|thumb|preview)\/(\d+)\.jpg$/.exec(url.pathname);
if(image){
 const i=+image[2];
 if(image[1]==='full'&&req.headers['sec-fetch-dest']==='empty'&&!String(req.headers.referer||'').startsWith(base+'/')){res.writeHead(403);res.end();return;}
 if(rate&&image[1]==='full'){
  const seconds=process.argv.includes('--stop-after-rate')?10:3;
  const retryAfter=process.argv.includes('--retry-date')?new Date(Date.now()+seconds*1000).toUTCString():String(seconds);
  Object.assign(records.at(-1),{responseStatus:429,retryAfter});res.writeHead(429,{'Retry-After':retryAfter});res.end();return;
 }
 if(image[1]==='full'){res.setHeader('Content-Type',['image/jpeg','image/png','image/webp'][i%3]);res.end(images[i]);}
 else sharp(images[i]).resize(333,500).jpeg().toBuffer().then(b=>{res.setHeader('Content-Type','image/jpeg');res.end(b);});return;
}
const detail=/^\/detail\/(\d+)$/.exec(url.pathname);res.setHeader('Content-Type','text/html');if(detail){const i=+detail[1];res.end(`<title>Protected picture ${i}</title><main><a href='/full/${i}.jpg'><img src='/preview/${i}.jpg'></a></main>`);return;}
const page=Number(url.searchParams.get('page')||1),indices=[(page-1)*2,(page-1)*2+1];res.end(`<title>Protected album - Page ${page}/3</title><article class='post-content'>${indices.map(i=>scenario==='detail'?`<a href='/detail/${i}'><img src='/thumb/${i}.jpg'></a>`:`<p><img src='/full/${i}.jpg'></p>`).join('')}</article><nav class='pagination'>${[1,2,3].map(n=>n===page?`<span class='current'>${n}</span>`:`<a href='/album?page=${n}'>${n}</a>`).join('')}</nav>`);
});await new Promise(r=>server.listen(19385,'127.0.0.1',r));
while(!win||win.webContents.isLoadingMainFrame())await wait(50);fs.appendFileSync(path.join(root,'events.log'),'page-ready\n');win.showInactive();await until("document.querySelector('#saveDirectory').textContent.includes('browser-session-fixture')");
await ex("window.__errors=[];window.alert=m=>window.__errors.push(String(m));window.confirm=()=>true;true");
if(phase==='initial'){
await ex(`document.querySelector('#urlInput').value=${JSON.stringify(base+'/album?page=2')};true`);await click('#plainModeHeroBtn');await until("!document.querySelector('#collectionFailure').classList.contains('hidden')");await screen('ordinary-denied');
await click('#browserModeHeroBtn');await grant();await click('#browserAlbumBtn');await until("!document.querySelector('#results').classList.contains('hidden')");save('gallery-summary',await ex("({text:document.querySelector('#gallerySummary').textContent,cards:document.querySelectorAll('#imageGrid .card').length})"));if(await ex("document.querySelectorAll('#imageGrid .card').length")!==6)throw Error('Expected six gallery pictures; see gallery-summary.json');await until("document.querySelector('#statsText').textContent.includes('尺寸分析完成')");await screen('three-pages');
await ex("document.querySelector('#pixelEnabled').checked=true;document.querySelector('#pixelWidth').value=800;document.querySelector('#pixelHeight').value=800;document.querySelector('#pixelEnabled').dispatchEvent(new Event('input'));true");await until("document.querySelectorAll('#imageGrid .card').length===3");await screen('pixel-filter');
if(scenario!=='rate'){await click('#dedupStart');await until("document.querySelector('#dedupStatus').textContent.includes('校验完成')");await screen('cache-ready');}
const before=requests().length;
const beforeSavedFetches=requests().filter(r=>r.dest==='empty').length;
if(scenario==='rate'){
 await until("[...document.querySelectorAll('#imageGrid .thumb')].every(i=>i.complete&&i.naturalWidth>0)");
 // Invalidate one owned test original so the normal downloader must contact the
 // server; healthy preview caches must not hide the injected rate-limit case.
 const cacheRoot=path.join(user,'gallery-content-cache');let removed=false;
 for(const id of fs.readdirSync(cacheRoot)){const dir=path.join(cacheRoot,id);for(const name of fs.readdirSync(dir).filter(n=>/^[0-9a-f]{64}\.json$/.test(n))){const meta=JSON.parse(fs.readFileSync(path.join(dir,name)));if(meta.url===base+'/full/2.jpg'){fs.unlinkSync(path.join(dir,name.replace(/\.json$/,'.image')));removed=true;}}}
 if(!removed)throw Error('No owned cache was invalidated for 429 injection');rate=true;
}
else await ex("window.tuxiaDesktop.onDownloadProgress(p=>{if(!window.__paused&&p.state==='validating'){window.__paused=true;document.querySelector('#galleryPauseBtn').click();}});true");
await click('#downloadBtn');await until("document.querySelector('#progressText').textContent.includes('暂停')");await screen('paused');
const value=task();if(value.network?.type!=='browser-session'||value.status!=='paused')throw Error('Session task not persisted');
if(scenario==='rate'){
 const after=requests().length;await click('#galleryResumeBtn');await wait(250);if(requests().length!==after)throw Error('Early resume sent request');
 if(process.argv.includes('--stop-after-rate')){save('paused-record',{ok:true,task:value,healthy:value.rows.filter(r=>r.status==='complete').map(r=>({name:r.filename,sha256:hash(fs.readFileSync(path.join(output,r.filename)))})),requests:records});save('rate-paused',{ok:true,requests:records,task:task(),gates,sent});}
 else{rate=false;await wait(Math.max(0,value.retryAt-Date.now())+80);await click('#galleryResumeBtn');await until("!document.querySelector('#downloadComplete').classList.contains('hidden')&&document.querySelector('#downloadComplete h3').textContent==='下载完成'");save('rate-result',{ok:true,before,after,requests:records,task:task(),gates,sent});}
}else{
 if(value.rows.filter(r=>r.status==='complete').length>=3)throw Error('Pause happened too late');
 const savedFetches=requests().filter(r=>r.dest==='empty').length-beforeSavedFetches;
 if(savedFetches!==0)throw Error('Formal save repeated a verified original-image fetch');
 save('cache-reuse-proof',{ok:true,formalSaveOriginalFetches:savedFetches,remoteCandidatePreviewRequests:requests().slice(before).filter(r=>r.dest==='image').length,note:'Candidate previews use a separate renderer session; not counted as cache-backed formal saves.'});
 const healthy=value.rows.filter(r=>r.status==='complete').map(r=>({name:r.filename,sha256:hash(fs.readFileSync(path.join(output,r.filename)))}));save('paused-record',{ok:true,task:value,healthy,requests:records,before,after:requests().length});
}
}else{
 if(phase==='expired'){await session.fromPartition('persist:tuxia-browser').clearStorageData({storages:['cookies']});}
 await resume();await until("document.querySelector('#progressText').textContent.includes('暂停')||!document.querySelector('#downloadComplete').classList.contains('hidden')&&document.querySelector('#downloadComplete h3').textContent==='下载完成'");
 if(phase==='rate-resume'){
  if(task().pauseReason!=='rate-limited'||requests().length)throw Error('Restart bypassed persistent Retry-After');
  await wait(Math.max(0,task().retryAt-Date.now())+80);await click('#galleryResumeBtn');await until("!document.querySelector('#downloadComplete').classList.contains('hidden')&&document.querySelector('#downloadComplete h3').textContent==='下载完成'");
 }
 if(phase==='expired'){
  if(task().pauseReason!=='browser-verification')throw Error('Expired cookie did not pause for verification');if(requests().length!==1)throw Error('Expired session repeatedly requested');await screen('expired-paused');
  await click('#browserModeBtn');await grant();await click('#browserAlbumBtn');await until("!document.querySelector('#results').classList.contains('hidden')");await click('#downloadBtn');await until("document.querySelector('dialog[open]')!==null");await ex("[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='继续此任务').click();true");await until("!document.querySelector('#downloadComplete').classList.contains('hidden')&&document.querySelector('#downloadComplete h3').textContent==='下载完成'");
 }
 const value=task();if(value.status!=='complete')throw Error('Task did not complete');const rows=[];for(const [i,row]of value.rows.entries()){const b=fs.readFileSync(path.join(output,row.filename)),meta=await sharp(b,{failOn:'warning'}).metadata();await sharp(b,{failOn:'warning'}).raw().toBuffer();if(hash(b)!==hash(images[[0,2,4][i]]))throw Error('Bytes/order mismatch');rows.push({filename:row.filename,sha256:hash(b),width:meta.width,height:meta.height,format:meta.format});}
 const old=JSON.parse(fs.readFileSync(path.join(root,'paused-record.json')));for(const h of old.healthy)if(hash(fs.readFileSync(path.join(output,h.name)))!==h.sha256)throw Error('Healthy file changed');if(phase==='resume'&&requests().length!==0)throw Error('Healthy cache requested again');await screen('complete');save(phase+'-result',{ok:true,rows,requests:records,cookieValuesLogged:false,healthyUnchanged:true,task:value});
}
save('requests-'+phase,records);console.log(JSON.stringify({ok:true,root,phase,scenario}));await session.fromPartition('persist:tuxia-browser').cookies.flushStore();win.close();server.close();
})().catch(async e=>{save('failure-'+phase,{error:e.stack,records,gates,sent});console.error(e);try{await screen('failure-'+phase);}catch{}win?.close();server?.close();app.exit(1);});
require('../src/main/main.cjs');
