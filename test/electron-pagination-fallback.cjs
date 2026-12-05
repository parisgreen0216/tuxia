require('./test-isolation.cjs').install();
// Synthetic local pages, no real age/login verification or remote media.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),sharp=require('sharp'),crypto=require('node:crypto');
const {app}=require('electron'),{allowFixture}=require('./browser-session-fixture.cjs');
const root=path.resolve('dist/pagination-fallback-'+Date.now()),profile=path.join(root,'profile'),out=path.join(root,'images');
fs.mkdirSync(out,{recursive:true});fs.mkdirSync(profile,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);
fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({lastDownloadDirectory:out,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
let win,server,base,fail=true;const requests=[],navigation=[],checks=[];
const {BrowserModeController}=require('../src/main/browser-mode.cjs');
const navigate=BrowserModeController.prototype.navigate;BrowserModeController.prototype.navigate=function(url){navigation.push(url);return navigate.call(this,url);};
app.on('browser-window-created',(_,w)=>{win=w;});require('../src/main/main.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));setTimeout(()=>{console.error('Test deadline',root);app.exit(1)},180000).unref();
(async()=>{
 await app.whenReady();const png=await sharp({create:{width:900,height:1000,channels:3,background:'#6699bb'}}).png().toBuffer();
 server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost'),n=Number(u.searchParams.get('page')||1),scenario=u.searchParams.get('case')||'gallery';
  if(u.pathname==='/img.png'){res.setHeader('Content-Type','image/png');return res.end(png);}
  if(u.pathname==='/favicon.ico'){res.writeHead(404);return res.end();}
  requests.push({path:req.url,page:n,scenario,at:Date.now()});res.setHeader('Content-Type','text/html;charset=utf-8');res.setHeader('Cache-Control','no-store');
  if(scenario==='gallery'&&n===4&&fail){res.writeHead(503);return res.end('<title>Temporary failure</title>');}
  if(scenario==='limits'&&n===2){res.writeHead(429,{'Retry-After':'60'});return res.end('wait');}
  if(scenario==='permissions'&&n===2){res.writeHead(403);return res.end('Access denied');}
  if(scenario==='verification'&&n===2)return res.end('<title>Just a moment</title><div id="challenge-form">Synthetic verification</div>');
  if(scenario==='private'&&n===2){res.writeHead(302,{Location:'http://169.254.169.254/latest'});return res.end();}
  const count=scenario==='gallery'?5:3;
  res.end(`<title>Local fallback ${scenario} - Page ${n}/${count}</title><h1>Local fallback ${scenario}</h1><article class="post-content"><img src="/img.png?page=${n}" alt="测试图片${n}"></article><nav class="pagination">${Array.from({length:count},(_,i)=>`<a href="?case=${scenario}&page=${i+1}">${i+1}</a>`).join('')}</nav>${scenario==='gallery'&&n===2?`<script>document.querySelectorAll('a').forEach(a=>a.addEventListener('click',e=>{window.open(location.href,'fixture-popup');e.preventDefault();e.stopPropagation()}));</script>`:''}`);
 });await require('./local-server.cjs').listen(server);base='http://127.0.0.1:'+server.address().port;allowFixture(base);
 while(!win||win.webContents.isLoadingMainFrame())await wait(40);
 const ex=code=>win.webContents.executeJavaScript(code),until=async(code,ms=80000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await ex(code))return;await wait(40);}throw Error('UI timeout: '+code);};
 const click=async selector=>{await until(`!!document.querySelector(${JSON.stringify(selector)})&&!document.querySelector(${JSON.stringify(selector)}).disabled`);await ex(`document.querySelector(${JSON.stringify(selector)}).click();true`);};
 const shot=async name=>fs.writeFileSync(path.join(root,name+'.png'),(await win.capturePage()).toPNG());
 const open=async scenario=>{
  const u=base+'/?case='+scenario+'&page=1';
  await ex(`document.querySelector('#urlInput').value=${JSON.stringify(u)};document.querySelector('#browserModeHeroBtn').click();true`);
  await until("document.querySelector('#browserLoadStatus').textContent==='页面加载完成'");
  for(let i=0;i<1000;i++){const view=win.contentView.children.find(v=>v.webContents?.getURL()===u);if(view&&!view.webContents.isLoadingMainFrame())break;await wait(20);}
  const result=await ex('window.tuxiaDesktop.snapshotBrowserPage()');if(!result.ok)throw Error(JSON.stringify(result));return result;
 };
 await open('gallery');await click('#browserAlbumBtn');
 await until("!document.querySelector('#results').classList.contains('hidden')&&document.querySelectorAll('#imageGrid .card').length===4");
 const count=n=>requests.filter(r=>r.scenario==='gallery'&&r.page===n).length;
 for(const n of [1,2,3,4,5])if(count(n)!==1)throw Error('Unexpected duplicate/missing request for page '+n);
 if(!navigation.some(u=>u.includes('case=gallery&page=3')))throw Error('Fallback did not use existing navigate');
 if(navigation.some(u=>u.includes('case=gallery&page=2')))throw Error('Normal page had unnecessary direct navigation');
 const summary=await ex("document.querySelector('#gallerySummaryText').textContent");if(!summary.includes('4/5')||!summary.includes('失败1'))throw Error('Partial counts wrong: '+summary);
 checks.push('ad-cancelled-click-falls-back-once','normal-page-no-duplicate','503-page-does-not-stop-page5');await shot('01-four-success-one-failed');
 const before=requests.length,selected=await ex("[...document.querySelectorAll('#imageGrid input')].map(i=>({id:i.dataset.id,checked:i.checked}))");fail=false;
 await click('[data-page-action="retry"][data-page="4"]');
 await until("document.querySelectorAll('#imageGrid .card').length===5&&document.querySelector('#gallerySummaryText').textContent.includes('5/5')");
 if(requests.slice(before).some(r=>r.scenario==='gallery'&&r.page!==4)||count(4)!==2)throw Error('Retry reread other successful pages');
 const after=await ex("[...document.querySelectorAll('#imageGrid input')].map(i=>({id:i.dataset.id,checked:i.checked}))");if(!selected.every(b=>after.some(a=>a.id===b.id&&a.checked===b.checked)))throw Error('Selection changed');checks.push('single-retry-retains-success-and-selection');
 await until("!document.querySelector('#downloadBtn').disabled");await click('#downloadBtn');await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");
 const task=JSON.parse(fs.readFileSync(path.join(out,'.tuxia-gallery-task.json'),'utf8'));if(task.status!=='complete'||task.rows.length!==5)throw Error('Download incomplete');
 for(const row of task.rows){const b=fs.readFileSync(path.join(out,row.filename));await sharp(b,{failOn:'warning'}).raw().toBuffer();if(crypto.createHash('sha256').update(b).digest('hex')!==crypto.createHash('sha256').update(png).digest('hex'))throw Error('Saved image mismatch');}
 await ex("document.querySelector('#downloadComplete').scrollIntoView();true");await shot('02-five-downloaded');checks.push('five-images-strict-decode-hash-and-numbering');
 for(const scenario of ['permissions','verification','private','limits']){
  await click('#homeBrandBtn');await until("!document.querySelector('#hero').classList.contains('hidden')&&document.querySelector('#browserMode').classList.contains('hidden')");await open(scenario);
  const response=await ex(`window.tuxiaDesktop.readBrowserPage(${JSON.stringify(base+'/?case='+scenario+'&page=2')})`);
  if(response.ok)throw Error('Restriction not blocked: '+scenario);
  if(['permissions','verification'].includes(scenario)&&response.error.code!=='browser-verification')throw Error('Wrong verification result '+JSON.stringify(response));
  if(scenario==='limits'){
   if(response.error.code!=='rate-limited')throw Error('Wrong limit result');
   const prior=requests.length;const early=await ex(`window.tuxiaDesktop.readBrowserPage(${JSON.stringify(base+'/?case=limits&page=2')})`);
   if(early.ok||early.error.code!=='rate-limited'||requests.length!==prior)throw Error('Early limit retry sent request');
  }
  if(requests.some(r=>r.scenario===scenario&&r.page===3))throw Error('Restricted page continued');
  if(requests.filter(r=>r.scenario===scenario&&r.page===2).length!==1)throw Error('Restricted target retried');
  checks.push(scenario+'-no-fallback-request');
 }
 fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({ok:true,root,checks,requests,navigation,files:task.rows.map(r=>({filename:r.filename,validation:r.validation}))},null,2));console.log(JSON.stringify({ok:true,root,checks:checks.length}));win.close();server.close();
})().catch(async e=>{console.error(e.stack);fs.writeFileSync(path.join(root,'failure.json'),JSON.stringify({error:e.stack,requests,navigation},null,2));try{fs.writeFileSync(path.join(root,'failure.png'),(await win.capturePage()).toPNG())}catch{}server?.close();win?.destroy();app.exit(1)});
