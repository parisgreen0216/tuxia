require('./test-isolation.cjs').install();
// Formal-main IPC acceptance using synthetic, non-authenticating local pages.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http');
const {app}=require('electron');
const {allowFixture}=require('./browser-session-fixture.cjs');
const root=path.resolve('dist/browser-navigation-'+Date.now()),profile=path.join(root,'userdata');
fs.mkdirSync(profile,{recursive:true});app.setPath('userData',profile);app.setPath('sessionData',profile);
fs.writeFileSync(path.join(profile,'settings.json'),JSON.stringify({lastDownloadDirectory:root,hasChosenDownloadDirectory:true}));
let win,server;app.on('browser-window-created',(_,w)=>{win=w;});
require('../src/main/main.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await app.whenReady();
  const requests=[];
  server=http.createServer((req,res)=>{
    requests.push(req.url);res.setHeader('Content-Type','text/html');
    const page=new URL(req.url,'http://localhost').searchParams.get('page')||'1';
    res.end(`<title>Local navigation ${page}</title><main><h1>Page ${page}</h1><img width="80" height="80" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='80' height='80'%3E%3Crect width='80' height='80' fill='blue'/%3E%3C/svg%3E"><a href="?page=2">2</a><a href="?page=3">3</a></main>${page==='3'?'<div role="dialog" style="position:fixed;inset:5%;background:white">Synthetic fixture: confirm your age (not a real verification)<button id="neverClick" onclick="fetch(\'/unexpected-submit\')">Do not submit</button></div>':''}`);
  });
  await require('./local-server.cjs').listen(server);const base=`http://127.0.0.1:${server.address().port}`;allowFixture(base);
  while(!win||win.webContents.isLoadingMainFrame())await wait(50);
  const ex=s=>win.webContents.executeJavaScript(s);
  await ex(`document.querySelector('#urlInput').value=${JSON.stringify(base+'/?page=1')};document.querySelector('#browserModeHeroBtn').click();true`);
  let ready=false;for(let n=0;n<300;n++){const view=win.contentView.children.find(v=>v.webContents?.getURL().startsWith(base));if(view&&!view.webContents.isLoadingMainFrame()){ready=true;break;}await wait(50);}if(!ready)throw Error('Fixture browser did not load');
  const first=await ex('window.tuxiaDesktop.snapshotBrowserPage()');if(!first.ok)throw Error(JSON.stringify(first));
  const second=await ex(`window.tuxiaDesktop.readBrowserPage(${JSON.stringify(base+'/?page=2')})`);
  if(!second.ok||!second.html.includes('Page 2'))throw Error('Identical-image next page was not returned: '+JSON.stringify(second));
  const blocked=await ex(`window.tuxiaDesktop.readBrowserPage(${JSON.stringify(base+'/?page=3')})`);
  if(blocked.ok||blocked.error?.code!=='browser-verification')throw Error('Visible verification was not blocked: '+JSON.stringify(blocked));
  if(requests.some(u=>u.includes('unexpected-submit')))throw Error('Verification control was submitted');
  fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({ok:true,identicalImageNavigation:true,verificationBlocked:true,verificationSubmitted:false,requests,paths:{userData:app.getPath('userData'),sessionData:app.getPath('sessionData')}},null,2));
  console.log(JSON.stringify({ok:true,root}));win.close();server.close();
})().catch(e=>{fs.writeFileSync(path.join(root,'failure.json'),JSON.stringify({error:e.stack}));console.error(e);server?.close();app.exit(1);});
