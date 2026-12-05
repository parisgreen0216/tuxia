require('./test-isolation.cjs').install();
// Formal-main acceptance with a synthetic, non-authentication fixture only.
// DNS answers and the authoritative DoH response are controlled test inputs.
// Page/image traffic uses a real loopback HTTP proxy and Electron Session.fetch.

const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),dns=require('node:dns/promises'),crypto=require('node:crypto'),sharp=require('sharp');
const {app,session}=require('electron');
const root=path.resolve('dist/fakeip-session-'+Date.now()),profile=path.join(root,'profile'),out=path.join(root,'images');
fs.mkdirSync(out,{recursive:true});fs.mkdirSync(profile,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);
fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({lastDownloadDirectory:out,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
const host='gallery.fixture.test',base='http://'+host,requests=[],checks=[];
const realLookup=dns.lookup;dns.lookup=(name,options)=>name===host?Promise.resolve([{address:'198.18.0.22',family:4},{address:'2606:4700:4700::1111',family:6}]):realLookup(name,options);
let win,server,originalFetch=globalThis.fetch,local,localProxy,dohCalls=0,stage='start';
globalThis.fetch=async(url,options)=>{
 if(new URL(url).origin!==base)return originalFetch(url,options);
 const response=await originalFetch(local+new URL(url).pathname,options);
 Object.defineProperty(response,'finalUrl',{value:String(url)});return response;
};
app.on('browser-window-created',(_,w)=>{win=w;});require('../src/main/main.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
setTimeout(()=>{console.error('Acceptance deadline',root);app.exit(1);},120000).unref();
(async()=>{
 await app.whenReady();
 const png=await sharp({create:{width:1000,height:1200,channels:3,background:'#3377bb'}}).png().toBuffer();
 server=http.createServer((req,res)=>{
  const u=new URL(req.url,base);requests.push({path:u.pathname,stage,authorized:/fixture=ok/.test(req.headers.cookie||'')});
  res.setHeader('Cache-Control','no-store');
  if(u.hostname!==host&&u.hostname!=='localhost'){res.writeHead(403);return res.end();}
  if(u.pathname==='/grant'){res.writeHead(302,{'Set-Cookie':'fixture=ok; HttpOnly; SameSite=Lax; Path=/','Location':base+'/album'});return res.end();}
  if(!/fixture=ok/.test(req.headers.cookie||'')){res.setHeader('Content-Type','text/html;charset=utf-8');return res.end('<title>Just a moment</title><div id="challenge-form">合法合成会话测试，没有实际年龄验证或验证码</div><button id="fixtureAllow" onclick="location=\'/grant\'">允许合成测试继续</button>');}
  if(u.pathname==='/image.png'){res.setHeader('Content-Type','image/png');return res.end(png);}
  res.setHeader('Content-Type','text/html;charset=utf-8');res.end('<title>合法合成相册</title><h1>合法合成相册</h1><article><img src="/image.png" alt="蓝色方块"></article>');
 });await require('./local-server.cjs').listen(server);local='http://localhost:'+server.address().port;localProxy='127.0.0.1:'+server.address().port;
 const s=session.fromPartition('persist:tuxia-browser'),fetchSession=s.fetch.bind(s);
 const {validateSessionUrl}=require('../src/main/browser-session-network.cjs');
 const actual={proxy:await s.resolveProxy('https://www.tuzac.com/'),dns:await realLookup('www.tuzac.com',{all:true})};
 try{await validateSessionUrl('https://www.tuzac.com/',s,new Map(),undefined,{resourceKind:'page'});actual.accepted=true;}catch(e){actual.accepted=false;actual.code=e.code;actual.message=e.message;}
 fs.writeFileSync(path.join(root,'actual-tun.json'),JSON.stringify(actual,null,2));
 s.fetch=async(url,options)=>{
  const u=new URL(url);
  if(u.origin==='https://cloudflare-dns.com'&&u.pathname==='/dns-query'&&u.searchParams.get('name')===host){dohCalls++;if(options.credentials!=='omit')throw Error('Resolver credentials');const type=+u.searchParams.get('type');return Response.json({Status:0,Question:[{name:host,type}],Answer:type===1?[{type:1,data:'1.1.1.1',TTL:30}]:[]});}
  return fetchSession(url,options);
 };
 await s.setProxy({mode:'fixed_servers',proxyRules:localProxy});
 const route=await s.resolveProxy(base);if(!route.startsWith('PROXY 127.0.0.1:'))throw Error('Fixture proxy route not explicit');
 while(!win||win.webContents.isLoadingMainFrame())await wait(40);
 const ex=code=>win.webContents.executeJavaScript(code),until=async(code,ms=45000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await ex(code))return;await wait(50);}throw Error('UI timeout: '+code);};
 const click=async selector=>{await until(`!!document.querySelector(${JSON.stringify(selector)})&&!document.querySelector(${JSON.stringify(selector)}).disabled`);await ex(`document.querySelector(${JSON.stringify(selector)}).click();true`);};
 const shot=async name=>fs.writeFileSync(path.join(root,name+'.png'),(await win.capturePage()).toPNG());
 await ex(`document.querySelector('#urlInput').value=${JSON.stringify(base+'/album')};document.querySelector('#plainModeHeroBtn').click();true`);
 await until("!document.querySelector('#collectionFailure').classList.contains('hidden')&&document.querySelector('#collectionBrowserBtn').textContent==='前往验证'");await shot('01-verification-prompt');checks.push('ordinary-verification-prompt');
 await click('#collectionBrowserBtn');let view;
 for(let i=0;i<500;i++){view=win.contentView.children.find(v=>v.webContents?.getURL().startsWith(base));if(view&&!view.webContents.isLoadingMainFrame()&&await view.webContents.executeJavaScript("!!document.querySelector('#fixtureAllow')"))break;await wait(30);}
 if(!view)throw Error('Browser absent');await view.webContents.executeJavaScript("document.querySelector('#fixtureAllow').click();true");
 for(let i=0;i<500;i++){if(!view.webContents.isLoadingMainFrame()&&await view.webContents.executeJavaScript("!!document.querySelector('article img')"))break;await wait(30);}
 checks.push('synthetic-session-granted-in-browser');
 // Same loaded DOM, but an unverifiable DIRECT route must not pass authorize.
 await s.setProxy({mode:'direct'});stage='direct-blocked';const count=requests.length;
 await click('#browserReturnBtn');
 await until("document.querySelector('#browserAssistStatus').textContent.includes('DIRECT')&&!document.querySelector('#browserReturnBtn').disabled");
 if(await ex("document.querySelector('#browserResolveStatus').textContent.includes('正在完成')"))throw Error('Stale parsing indicator');
 if(requests.length!==count)throw Error('Unverified route sent a new request');
 if(fs.existsSync(path.join(out,'.tuxia-gallery-task.json')))throw Error('Blocked route created a download task');
 await shot('02-direct-stopped-retry-enabled');checks.push('direct-blocked-without-request-or-stale-loading');
 await s.setProxy({mode:'fixed_servers',proxyRules:localProxy});stage='explicit-proxy';await click('#browserReturnBtn');
 await until("!document.querySelector('#results').classList.contains('hidden')&&document.querySelectorAll('#imageGrid .card').length===1");
 await until("document.querySelector('#statsText').textContent.includes('尺寸分析完成')");
 await until("document.querySelector('#imageGrid .thumb').complete&&document.querySelector('#imageGrid .thumb').naturalWidth>0");
 await ex("document.querySelector('#imageGrid').scrollIntoView();true");await shot('03-candidates');checks.push('mixed-fake-public-explicit-proxy-candidates-and-preview');
 stage='download';await click('#downloadBtn');await until("!document.querySelector('#downloadComplete').classList.contains('hidden')");
 const task=JSON.parse(fs.readFileSync(path.join(out,'.tuxia-gallery-task.json'),'utf8'));if(task.status!=='complete'||task.rows.length!==1)throw Error('Incomplete task');
 const row=task.rows[0],bytes=fs.readFileSync(path.join(out,row.filename)),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
 await sharp(bytes,{failOn:'warning'}).raw().toBuffer();if(hash(bytes)!==hash(png)||row.filename!=='001.png')throw Error('Saved bytes/number differ');
 await ex("document.querySelector('#downloadComplete').scrollIntoView();true");await shot('04-complete');checks.push('formal-download-original-bytes');
 fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({ok:true,root,checks,route,dohCalls,actualTUN:actual,filename:row.filename,validation:row.validation,requests,fixtureOverrides:{dns:'exact gallery.fixture.test only',doh:'controlled public answer; no real DNS resolver traffic',proxy:'isolated Session only; Windows settings unchanged'}},null,2));
 console.log(JSON.stringify({ok:true,root,checks:checks.length}));win.close();server.close();
})().catch(async e=>{console.error(e.stack);fs.writeFileSync(path.join(root,'failure.json'),JSON.stringify({stage,error:e.stack,requests},null,2));try{fs.writeFileSync(path.join(root,'failure.png'),(await win.capturePage()).toPNG());}catch{}server?.close();win?.destroy();app.exit(1);});
