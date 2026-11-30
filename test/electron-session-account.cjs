require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),crypto=require('node:crypto'),sharp=require('sharp'),{app,session}=require('electron');
const {allowFixture}=require('./browser-session-fixture.cjs');
const variant=process.argv.includes('--variant=B')?'B':'A',root=path.resolve('dist/session-account-'+variant+'-'+Date.now()),profile=path.join(root,'userdata'),output=path.join(root,'output'),base='http://127.0.0.1:19387';
fs.mkdirSync(profile,{recursive:true});fs.mkdirSync(output,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({lastDownloadDirectory:output,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
allowFixture(base);let win,server;const requests=[],wait=ms=>new Promise(r=>setTimeout(r,ms)),hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
app.on('browser-window-created',(_,w)=>win=w);require('../src/main/main.cjs');
(async()=>{
 await app.whenReady();const original=await sharp({create:{width:1600,height:1000,channels:3,background:variant==='A'?'#da3434':'#3454da'}}).png().toBuffer();
 server=http.createServer((req,res)=>{const authenticated=(req.headers.cookie||'').includes('account='+variant);requests.push({url:req.url,authenticated,referer:req.headers.referer||null});res.setHeader('Cache-Control','no-store');
  if(req.url==='/grant'){res.writeHead(302,{'Set-Cookie':`account=${variant}; Path=/; HttpOnly; SameSite=Lax; Max-Age=3600`,Location:'/album'});res.end();return;}
  if(!authenticated){res.writeHead(403,{'Content-Type':'text/html'});res.end('<button id="grant" onclick="location=\'/grant\'">建立独立合成会话</button>');return;}
  if(req.url==='/image.png'){if(req.headers.referer!==base+'/album'){res.writeHead(403);res.end('Referer required');return;}res.setHeader('Content-Type','image/png');res.end(original);return;}
  res.setHeader('Content-Type','text/html');res.end('<title>Independent Session fixture</title><article class="post-content"><img src="/image.png"></article>');
 });await new Promise(r=>server.listen(19387,'127.0.0.1',r));while(!win||win.webContents.isLoadingMainFrame())await wait(50);
 const ex=code=>win.webContents.executeJavaScript(code),until=async code=>{for(let i=0;i<600;i++){if(await ex(code))return;await wait(50);}throw Error('UI timeout '+code);};
 await ex(`document.querySelector('#urlInput').value=${JSON.stringify(base+'/album')};document.querySelector('#browserModeHeroBtn').click();true`);
 let view;for(let i=0;i<300;i++){view=win.contentView.children.find(v=>v.webContents?.getURL().startsWith(base));if(view&&!view.webContents.isLoadingMainFrame())break;await wait(50);}await view.webContents.executeJavaScript("document.querySelector('#grant').click();true");
 for(let i=0;i<300;i++){if(!view.webContents.isLoadingMainFrame()&&await view.webContents.executeJavaScript('!!document.querySelector("article img")'))break;await wait(50);}
 await ex("document.querySelector('#browserAlbumBtn').click();true");await until("!document.querySelector('#results').classList.contains('hidden')&&document.querySelectorAll('#imageGrid .thumb').length===1&&document.querySelector('#imageGrid .thumb').naturalWidth>0");
 const url=await ex("document.querySelector('#imageGrid .thumb').src");if(!url.startsWith('tuxia-preview:'))throw Error('Preview did not use Session route');
 const response=await session.defaultSession.fetch(url),preview=Buffer.from(await response.arrayBuffer()),expected=await sharp(original).rotate().resize(480,480,{fit:'inside',withoutEnlargement:true}).jpeg({quality:80}).toBuffer();if(hash(preview)!==hash(expected))throw Error('Wrong account preview');
 await until("document.querySelector('#statsText').textContent.includes('尺寸分析完成')");await ex("document.querySelector('#pixelEnabled').checked=true;document.querySelector('#pixelWidth').value=800;document.querySelector('#pixelHeight').value=800;document.querySelector('#pixelEnabled').dispatchEvent(new Event('input'));true");
 const before=requests.filter(r=>r.url==='/image.png').length;await ex("document.querySelector('#downloadBtn').click();true");await until("!document.querySelector('#downloadComplete').classList.contains('hidden')&&document.querySelector('#downloadComplete h3').textContent==='下载完成'");
 const saved=fs.readFileSync(path.join(output,'001.png'));await sharp(saved,{failOn:'warning'}).raw().toBuffer();if(hash(saved)!==hash(original))throw Error('Wrong account download');if(requests.filter(r=>r.url==='/image.png').length!==before)throw Error('Cached image re-requested');
 if(requests.some(r=>r.url==='/image.png'&&!r.authenticated))throw Error('Wrong request Session');
 fs.writeFileSync(path.join(root,'preview.png'),(await win.capturePage()).toPNG());const result={ok:true,root,variant,imageUrl:base+'/image.png',sessionStorage:session.fromPartition('persist:tuxia-browser').storagePath,sha256:hash(saved),previewSha256:hash(preview),width:1600,height:1000,filename:'001.png',formalSaveOriginalRequests:0,requests};fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:true,root,variant}));win.close();server.close();
})().catch(error=>{fs.writeFileSync(path.join(root,'failure.json'),JSON.stringify({error:error.stack,requests},null,2));console.error(error);server?.close();win?.destroy();app.exit(1);});
