require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),sharp=require('sharp'),{app}=require('electron');
const {allowFixture}=require('./browser-session-fixture.cjs');
const scenario=process.argv.find(a=>a.startsWith('--scenario='))?.slice(11)||'automatic',round=process.argv.find(a=>a.startsWith('--round='))?.slice(8)||'1';
const root=path.resolve('dist/scheduler-'+scenario+'-'+round+'-'+Date.now()),profile=path.join(root,'profile'),out=path.join(root,'images');fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(out,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);
fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({lastDownloadDirectory:out,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
let win,server,base,fail=true,held=null,rateTime=0;const requests=[],checks=[],hash=b=>crypto.createHash('sha256').update(b).digest('hex'),wait=ms=>new Promise(r=>setTimeout(r,ms));
app.on('browser-window-created',(_,w)=>{win=w});require('../src/main/main.cjs');setTimeout(()=>{fs.writeFileSync(path.join(root,'deadline.json'),JSON.stringify({scenario,requests}));app.exit(1)},240000).unref();
(async()=>{
 await app.whenReady();const png=scenario==='failure'?await sharp(Buffer.from('<svg width="900" height="1000"><rect width="900" height="1000" fill="#cbd6e0"/><rect x="60" y="80" width="260" height="400" fill="#203050"/><circle cx="600" cy="300" r="160" fill="#c04326"/><path d="M0 1000L500 500L900 1000Z" fill="#346830"/></svg>')).png().toBuffer():await sharp({create:{width:900,height:1000,channels:3,background:'#5280aa'}}).png().toBuffer(),total=scenario==='seven'?7:38;
 const linksFor=n=>{
  if(scenario==='legacy')return n===1?[1,2,3,38]:n===2?[1,2,3,4,5,6,7,8,38]:n===3?[1,2,3,9,10,38]:n===4?[1,2,3,4,11,38]:[1,n,Math.min(38,n+1),38];
  return [1,...Array.from({length:Math.min(5,total)},(_,i)=>Math.max(1,Math.min(total-4,n-2))+i),Math.min(total,n+1),total];
 };
 const body=n=>`<title>Scheduler ${scenario} - Page ${n}/${total}</title><h1>Scheduler ${scenario}</h1><nav class="pagination">${[...new Set(linksFor(n))].map(p=>p===n?`<span class="current">${p}</span>`:`<a href="?page=${p}">${p}</a>`).join('')}</nav><article class="post-content">${Array.from({length:5},(_,i)=>`<div><img width="90" height="100" src="/image.png?p=${n}&i=${i}" alt="合成${n}-${i}"></div>`).join('')}</article>${['advert','cancel-advert'].includes(scenario)&&n===1&&fail?`<script>window.blockedClicks=0;document.querySelectorAll('a').forEach(a=>a.addEventListener('click',e=>{window.blockedClicks++;window.open(location.href,'fixture-popup');e.preventDefault();e.stopPropagation()}));</script>`:''}`;
 server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost');if(u.pathname==='/image.png'){res.setHeader('Content-Type','image/png');return res.end(png)}if(u.pathname==='/favicon.ico'){res.writeHead(404);return res.end()}
  const n=Number(u.searchParams.get('page')||1);requests.push({page:n,at:Date.now()});res.setHeader('Content-Type','text/html;charset=utf-8');res.setHeader('Cache-Control','no-store');
  if(scenario==='failure'&&n===12&&fail){res.writeHead(503);return res.end('<title>Unavailable</title>')}
  if(scenario==='legacy'&&n===2&&fail){res.writeHead(403);return res.end('<title>Restricted synthetic fixture</title>')}
  if(scenario==='verify'&&n===2&&fail){res.writeHead(403);return res.end('<title>Restricted synthetic fixture</title>')}
  if(scenario==='rate'&&n===2&&fail){rateTime=Date.now();res.writeHead(429,{'Retry-After':'2'});return res.end('wait')}
  if(scenario==='cancel'&&n===3&&fail){held=()=>res.end(body(n));return}
  res.end(body(n));
 });await require('./local-server.cjs').listen(server);base='http://127.0.0.1:'+server.address().port;allowFixture(base);
 while(!win||win.webContents.isLoadingMainFrame())await wait(30);win.show();win.focus();
 const ex=code=>{fs.appendFileSync(path.join(root,'steps.log'),code+'\n');return win.webContents.executeJavaScript(code)},until=async(code,ms=150000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await ex(code))return;await wait(50)}throw Error('UI timeout '+code)};
 const click=async selector=>{await until(`!!document.querySelector(${JSON.stringify(selector)})&&!document.querySelector(${JSON.stringify(selector)}).disabled`);await ex(`document.querySelector(${JSON.stringify(selector)}).click();true`)};
 const shot=async name=>{await ex("new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");fs.writeFileSync(path.join(root,name+'.png'),(await win.capturePage()).toPNG())};
 const start=['legacy','rate','cancel','advert','cancel-advert','verify'].includes(scenario)?1:total;
 await ex(`document.querySelector('#urlInput').value=${JSON.stringify(base+'/?page='+start)};document.querySelector('#browserModeHeroBtn').click();true`);
 await until("document.querySelector('#browserLoadStatus').textContent==='页面加载完成'");await click('#browserAlbumBtn');
 if(scenario==='cancel'){
  const deadline=Date.now()+30000;while(!held&&Date.now()<deadline)await wait(20);if(!held)throw Error('Held page not requested');
  await click('#browserFinishBtn');fail=false;held();await until("document.querySelector('#gallerySummaryText').textContent.includes('用户已取消')&&!document.querySelector('#results').classList.contains('hidden')");
  if(requests.some(r=>r.page>3))throw Error('Cancelled queue continued');checks.push('cancel-keeps-partial-results');await shot('cancelled');
  await click('#galleryPageTasks>button:last-child');
 }
 if(scenario==='cancel-advert'){
  const deadline=Date.now()+30000;let observed=false;while(Date.now()<deadline){const view=win.contentView.children.find(v=>v.webContents?.getURL()===base+'/?page=1');if(view&&await view.webContents.executeJavaScript('window.blockedClicks>0')){observed=true;break;}await wait(20)}if(!observed)throw Error('Advert click not observed');
  await click('#browserFinishBtn');await until("document.querySelector('#gallerySummaryText').textContent.includes('用户已取消')&&!document.querySelector('#results').classList.contains('hidden')");
  if(requests.length!==1)throw Error('Cancelled click issued a fallback request');checks.push('cancel-during-click-wait-prevents-fallback');fail=false;await click('#galleryPageTasks>button:last-child');
 }
 if(scenario==='rate'){
  await until("document.querySelector('#gallerySummaryText').textContent.includes('网站限流等待')&&!document.querySelector('#results').classList.contains('hidden')");
  const before=requests.length;await ex("window.alert=message=>{window.__rateMessage=message};true");await click('[data-page-action="retry"][data-page="2"]');await wait(50);if(requests.length!==before)throw Error('Early rate retry requested page');checks.push('retry-after-blocks-early-request');
  fail=false;while(Date.now()<rateTime+2200)await wait(40);await click('[data-page-action="retry"][data-page="2"]');
 }
 if(scenario==='verify'){
  await until("document.querySelector('#gallerySummaryText').textContent.includes('需要网站验证')&&!document.querySelector('#results').classList.contains('hidden')");
  if(requests.some(r=>r.page>2))throw Error('Restriction did not pause queue');fail=false;await click('[data-page-action="retry"][data-page="2"]');checks.push('restriction-cleared-retry-resumes-all-pending-pages');
 }
 if(scenario==='legacy'){
  await until("document.querySelector('#gallerySummaryText').textContent.includes('需要网站验证')&&!document.querySelector('#results').classList.contains('hidden')");fail=false;
  for(const n of [2,3,4]){const before=requests.length;await click(`[data-page-action="retry-only"][data-page="${n}"]`);await until(`document.querySelectorAll('#imageGrid .card').length===${n*5}&&document.querySelector('#browserMode').classList.contains('hidden')`);if(requests.slice(before).some(r=>r.page!==n))throw Error('Single-page request unexpectedly drained queue');}
  const summary=await ex("document.querySelector('#gallerySummaryText').textContent"),warnings=await ex("document.querySelector('#galleryWarnings').textContent");
  if(!summary.includes('已成功4/38')||!summary.includes('已知待处理8')||!summary.includes('未发现链接26')||warnings.includes('null'))throw Error('Legacy state counts wrong: '+summary);
  await shot('legacy-4-success-explicitly-partial');checks.push('legacy-state-explicit-single-page-only');const before=requests.length;await click('#galleryPageTasks>button:last-child');
  await until("document.querySelectorAll('#imageGrid .card').length===190&&document.querySelector('#browserMode').classList.contains('hidden')");if(requests[before]?.page!==5)throw Error('Continue did not choose scheduler page5');checks.push('continue-starts-page5-and-drains-new-links');
 }
 let savedHash=null,selection=null,dedupBefore=null,similarBefore=null;
 if(scenario==='failure'){
  await until("document.querySelector('#gallerySummaryText').textContent.includes('已成功37/38')&&document.querySelectorAll('#imageGrid .card').length===185");
  await ex("(()=>{document.querySelector('#imageGrid input').dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0}));document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,button:0}));return true})()");
  if(!await ex("document.querySelector('#selectedCount').textContent.includes('184')"))throw Error('Manual deselection not applied');
  await click('#dedupStart');await until("document.querySelector('#dedupStatus').textContent.includes('校验完成')");await click('#similarStart');await until("document.querySelector('#similarStatus').textContent.includes('检查完成')");
  selection=await ex("[...document.querySelectorAll('#imageGrid input')].map(i=>({id:i.dataset.id,checked:i.checked}))");dedupBefore=await ex("document.querySelector('#dedupStatus').textContent");similarBefore=await ex("document.querySelector('#similarStatus').textContent");
  if(Number(/已检查 (\d+)/.exec(similarBefore)?.[1])<1)throw Error('Fixture did not produce valid similarity features');
  await ex("window.confirm=message=>{if(message.startsWith('套图识别结果不完整'))return true;throw Error('Unexpected confirmation')};true");await click('#downloadBtn');await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");savedHash=hash(fs.readFileSync(path.join(out,'001.png')));const originalTask=fs.readFileSync(path.join(out,'.tuxia-gallery-task.json'),'utf8');
  const before=requests.length;fail=false;await click('[data-page-action="retry"][data-page="12"]');await until("document.querySelector('#gallerySummaryText').textContent.includes('已成功38/38')&&document.querySelectorAll('#imageGrid .card').length===190");
  if(requests.slice(before).some(r=>r.page!==12))throw Error('Retry reread successful pages');if(hash(fs.readFileSync(path.join(out,'001.png')))!==savedHash)throw Error('Saved file changed');
  if(fs.readFileSync(path.join(out,'.tuxia-gallery-task.json'),'utf8')!==originalTask)throw Error('Existing download task/numbering changed');
  const after=await ex("[...document.querySelectorAll('#imageGrid input')].map(i=>({id:i.dataset.id,checked:i.checked}))");if(!selection.every(b=>after.some(a=>a.id===b.id&&a.checked===b.checked)))throw Error('Old selection changed');
  const dedupAfter=await ex("document.querySelector('#dedupStatus').textContent"),similarAfter=await ex("document.querySelector('#similarStatus').textContent");fs.writeFileSync(path.join(root,'check-preservation.json'),JSON.stringify({dedupBefore,dedupAfter,similarBefore,similarAfter},null,2));
  if(/已校验 (\d+)/.exec(dedupBefore)?.[1]!==/已校验 (\d+)/.exec(dedupAfter)?.[1]||/已检查 (\d+)/.exec(similarBefore)?.[1]!==/已检查 (\d+)/.exec(similarAfter)?.[1])throw Error('Dedup/similarity results reset');checks.push('single-page-failure-keeps-other37','retry-preserves-selection-check-results-and-file');
 }
 await until(`document.querySelector('#gallerySummaryText').textContent.includes('采集完成')&&document.querySelectorAll('#imageGrid .card').length===${total*5}&&document.querySelector('#browserMode').classList.contains('hidden')`);
 const summary=await ex("document.querySelector('#gallerySummaryText').textContent");if(!summary.includes('已知待处理0')||!summary.includes('未发现链接0')||summary.includes('null'))throw Error('Final summary wrong');
 const count={};for(const r of requests)count[r.page]=(count[r.page]||0)+1;
 for(let n=1;n<=total;n++){if(scenario==='cancel'&&n===3){if(![1,2].includes(count[n]))throw Error('Cancelled in-flight page retry count');continue;}const expected=(scenario==='failure'&&n===12||['legacy','rate','verify'].includes(scenario)&&n===2)?2:1;if(count[n]!==expected)throw Error('Request count '+n+': '+count[n]+' expected '+expected)}
 await shot('complete');const logFile=path.join(profile,'pagination-diagnostics.jsonl'),diagnostics=fs.readFileSync(logFile,'utf8').trim().split('\n').map(JSON.parse);
 if(!diagnostics.some(e=>e.event==='end'&&e.reason==='complete'))throw Error('Missing complete diagnostic');if(scenario==='advert'&&!diagnostics.some(e=>e.event==='navigation'&&e.fallback&&e.outcome==='success'))throw Error('Missing fallback evidence');
 const result={ok:true,root,scenario,round,totalPages:total,candidates:total*5,documentRequests:requests.length,requestCount:count,unexpectedDuplicates:0,summary,checks,requests,diagnostics,savedHash,selectionCount:selection?.length||null,dedupBefore,similarBefore};fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:true,root,scenario,documentRequests:requests.length}));win.close();server.close();
})().catch(async e=>{console.error(e.stack);fs.writeFileSync(path.join(root,'failure.json'),JSON.stringify({error:e.stack,requests},null,2));try{fs.writeFileSync(path.join(root,'failure.png'),(await win.capturePage()).toPNG())}catch{}win?.destroy();server?.close();app.exit(1)});
