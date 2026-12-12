require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),dns=require('node:dns/promises'),crypto=require('node:crypto'),sharp=require('sharp'),{app,session}=require('electron');
const root=path.resolve('dist/page-flow-'+Date.now()),profile=path.join(root,'profile'),out=path.join(root,'downloads');
fs.mkdirSync(out,{recursive:true});fs.mkdirSync(profile,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);
fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({lastDownloadDirectory:out,hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
const pageHost='gallery.flow.test',imageHost='images.flow.test',base='http://'+pageHost,cdn='http://'+imageHost;
const requests=[],checks=[],wait=ms=>new Promise(r=>setTimeout(r,ms)),hash=b=>crypto.createHash('sha256').update(b).digest('hex');
let win,proxy,phase='setup',dohCalls=0,nodeCalls=0;
{
 const lookup=dns.lookup;dns.lookup=(host,options)=>[pageHost,imageHost].includes(host)?Promise.resolve([{address:'198.18.0.33',family:4}]):lookup(host,options);
 const original=globalThis.fetch;globalThis.fetch=(value,options)=>{if([pageHost,imageHost].includes(new URL(value).hostname)){nodeCalls++;return Promise.reject(Object.assign(new Error('Synthetic Node path unavailable'),{code:'ECONNRESET'}));}return original(value,options);};
}
app.on('browser-window-created',(_,w)=>win=w);require('../src/main/main.cjs');setTimeout(()=>app.exit(1),240000).unref();
(async()=>{
 await app.whenReady();while(!win||win.webContents.isLoadingMainFrame())await wait(40);win.show();win.focus();
 const ex=code=>win.webContents.executeJavaScript(code),until=async(code,ms=90000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await ex(code))return;await wait(50)}throw Error('UI timeout: '+code);};
 const click=async s=>{await until(`!!document.querySelector(${JSON.stringify(s)})&&!document.querySelector(${JSON.stringify(s)}).disabled`);await ex(`document.querySelector(${JSON.stringify(s)}).click();true`);};
 const shot=async n=>fs.writeFileSync(path.join(root,n+'.png'),(await win.capturePage()).toPNG());
 const bytes=[];for(let i=0;i<115;i++)bytes.push(await sharp(Buffer.from(`<svg width="900" height="1100"><rect width="900" height="1100" fill="hsl(${i*31%360},45%,70%)"/><circle cx="${120+i*7%600}" cy="350" r="${90+i%30}" fill="#205a80"/><path d="M0 1000L450 ${450+i}L900 1100Z" fill="#ad3a48"/><text x="100" y="900" font-size="90">Legal fixture ${i+1}</text></svg>`)).webp({lossless:true}).toBuffer());
 proxy=http.createServer((req,res)=>{
  const u=new URL(req.url,base),row={phase,host:u.host,path:u.pathname,query:u.search,status:200,at:Date.now(),cookiePresent:!!req.headers.cookie,range:!!req.headers.range};requests.push(row);res.setHeader('Cache-Control','no-store');
  if(![pageHost,imageHost].includes(u.hostname)){row.status=403;res.writeHead(403);return res.end();}
  if(u.hostname===pageHost&&u.pathname==='/work'){
   const p=Number(u.searchParams.get('page')||1),start=(p-1)*12,end=Math.min(start+12,115);
   res.setHeader('Content-Type','text/html;charset=utf-8');
   return res.end(`<title>Legal flow album (Page ${p} / 10)</title><h1>Legal flow album</h1><article class="post-content">${bytes.slice(start,end).map((_,i)=>`<p><img src="${cdn}/img/${start+i}.jpg" alt="Synthetic ${start+i+1}"></p>`).join('')}</article><aside class="related-posts"><img src="${cdn}/advert.png"></aside><nav class="pagination">${Array.from({length:10},(_,i)=>`<a href="/work?page=${i+1}">${i+1}</a>`).join('')}</nav>`);
  }
  const match=/^\/img\/(\d+)\.jpg$/.exec(u.pathname);
  if(match&&bytes[+match[1]]){res.setHeader('Content-Type','image/webp');return res.end(bytes[+match[1]]);}
  row.status=404;res.writeHead(404);res.end();
 });await require('./local-server.cjs').listen(proxy);
 const s=session.fromPartition('persist:tuxia-browser'),native=s.fetch.bind(s);
 s.fetch=async(value,options)=>{const u=new URL(value);if(u.origin==='https://cloudflare-dns.com'&&u.pathname==='/dns-query'&&[pageHost,imageHost].includes(u.searchParams.get('name'))){dohCalls++;if(options.credentials!=='omit')throw Error('Resolver used credentials');const type=+u.searchParams.get('type');return Response.json({Status:0,Question:[{name:u.searchParams.get('name'),type}],Answer:type===1?[{type:1,data:'1.1.1.1',TTL:600}]:[]});}return native(value,options);};
 await s.setProxy({mode:'fixed_servers',proxyRules:'127.0.0.1:'+proxy.address().port});
 await s.cookies.set({url:base,name:'fixture_private_session',value:'must_not_be_borrowed'});
 phase='collection';await ex(`document.querySelector('#urlInput').value=${JSON.stringify(base+'/work?page=2')};document.querySelector('#startBtn').click();true`);
 await until("!document.querySelector('#results').classList.contains('hidden')&&document.querySelectorAll('#imageGrid .card').length===115&&document.querySelector('#statsText').textContent.includes('尺寸分析完成')");
 const summary=await ex("document.querySelector('#gallerySummaryText').textContent");if(!summary.includes('已成功10/10页'))throw Error('Incomplete pagination: '+summary);
 const height=await ex('document.body.scrollHeight');for(let y=0;y<height;y+=500){await ex(`window.scrollTo({top:${y},behavior:'instant'});true`);await wait(25)}
 await until("[...document.querySelectorAll('#imageGrid .thumb')].every(i=>i.complete&&i.naturalWidth>0)");await shot('01-candidates');
 if(requests.filter(r=>r.host===pageHost).length!==10||new Set(requests.filter(r=>r.host===pageHost).map(r=>r.query)).size!==10)throw Error('Page missing or read twice');
 if(nodeCalls||requests.some(r=>r.cookiePresent)||requests.some(r=>r.path==='/advert.png'))throw Error('Wrong transport, authorization or image scope');
 checks.push('10 real pagination links from page 2; anonymous Chromium proxy; zero Node requests; no sidebar image');
 const afterCollection=requests.length;phase='checks';await click('#dedupStart');await until("document.querySelector('#dedupStatus').textContent.includes('校验完成')");await click('#similarStart');await until("document.querySelector('#similarStatus').textContent.includes('检查完成')");
 if(requests.length!==afterCollection)throw Error('Content checks refetched cached originals');
 phase='save';await click('#downloadBtn');await until("!document.querySelector('#downloadComplete').classList.contains('hidden')&&document.querySelector('#downloadComplete h3').textContent==='下载完成'");
 if(requests.length!==afterCollection)throw Error('Formal save refetched original');checks.push('exact/similar checks and formal save: zero new original requests');
 await until("document.querySelectorAll('#galleryRecentItems img').length===6&&[...document.querySelectorAll('#galleryRecentItems img')].every(i=>i.complete&&i.naturalWidth>0&&i.src.startsWith('data:image/jpeg;base64,'))");
 const recent=await ex("[...document.querySelectorAll('#galleryRecentItems figcaption')].map(i=>i.textContent)");
 if(recent.join(',')!==Array.from({length:6},(_,i)=>String(115-i).padStart(3,'0')+'.webp').join(','))throw Error('Saved thumbnail numbering differs');
 await ex("document.querySelector('#downloadComplete').scrollIntoView({behavior:'instant',block:'center'});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");await wait(150);await shot('02-complete');checks.push('six real local saved-file thumbnails and original filenames');
 const files=[];for(const [i,b]of bytes.entries()){const name=String(i+1).padStart(3,'0')+'.webp',saved=fs.readFileSync(path.join(out,name)),metadata=await sharp(saved,{failOn:'warning'}).metadata();await sharp(saved,{failOn:'warning'}).raw().toBuffer();if(hash(b)!==hash(saved)||metadata.format!=='webp'||metadata.width!==900||metadata.height!==1100)throw Error('File verification failed: '+name);files.push({name,format:metadata.format,width:metadata.width,height:metadata.height,bytes:saved.length,sha256:hash(saved)});}
 const entries=fs.readdirSync(out);if(entries.filter(n=>/^\d+\./.test(n)).length!==115||entries.some(n=>/\.(part|tmp)$/.test(n)))throw Error('Wrong file count or temporary files');
 const task=JSON.parse(fs.readFileSync(path.join(out,'.tuxia-gallery-task.json')));if(task.status!=='complete'||task.rows.length!==115||task.network)throw Error('Wrong task status or public-session authorization');
 await ex("document.querySelector('#downloadComplete').scrollIntoView({behavior:'instant',block:'center'});new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))");await wait(150);await shot('03-summary');
 const diagnosticFile=path.join(profile,'image-requests.jsonl');
 await wait(150);const diagnostics=fs.existsSync(diagnosticFile)?fs.readFileSync(diagnosticFile,'utf8').trim().split('\n').map(JSON.parse):[];
 const result={ok:true,root,checks,files,requests,nodeCalls,dohCalls,summary,networkCounts:{pages:requests.filter(r=>r.host===pageHost).length,images:requests.filter(r=>r.host===imageHost).length,contentChecksAndSave:requests.filter(r=>['checks','save'].includes(r.phase)).length},diagnosticCounts:Object.fromEntries([...new Set(diagnostics.map(r=>r.stage))].map(stage=>[stage,Object.fromEntries(['request','response','cache-hit','joined'].map(event=>[event,diagnostics.filter(r=>r.stage===stage&&r.event===event).length]))])),fixture:'Fake-IP DNS plus explicit isolated Chromium proxy and controlled public DoH; anonymous ordinary path; Node fixture path deliberately ECONNRESET; no Windows settings changed'};
 fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({ok:true,root,files:files.length,networkCounts:result.networkCounts,nodeCalls,dohCalls}));win.close();proxy.closeAllConnections();proxy.close();
})().catch(async error=>{fs.writeFileSync(path.join(root,'failure.json'),JSON.stringify({error:error.stack,phase,requests,nodeCalls},null,2));console.error(error);try{fs.writeFileSync(path.join(root,'failure.png'),(await win.capturePage()).toPNG())}catch{}proxy?.closeAllConnections();proxy?.close();win?.destroy();app.exit(1)});
