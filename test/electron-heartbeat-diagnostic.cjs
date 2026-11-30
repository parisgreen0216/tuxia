require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),{app}=require('electron'),{monitorEventLoopDelay}=require('node:perf_hooks');
const root=path.resolve('dist',`heartbeat-diagnostic-${Date.now()}`);fs.mkdirSync(path.join(root,'userdata'),{recursive:true});app.setPath('userData',path.join(root,'userdata'));
const hiddenMs=Math.min(600000,Number(process.argv.find(v=>v.startsWith('--hidden-ms='))?.slice(12)||3500));
fs.mkdirSync(path.join(root,'output'));fs.writeFileSync(path.join(root,'userdata','settings.json'),JSON.stringify({lastDownloadDirectory:path.join(root,'output'),hasChosenDownloadDirectory:true,webpSaveMode:'original'}));
const wait=ms=>new Promise(r=>setTimeout(r,ms));let handled=false;
app.on('browser-window-created',(_,win)=>{
 if(handled)return;handled=true;
 win.webContents.once('did-finish-load',async()=>{
  const lag=monitorEventLoopDelay({resolution:10});lag.enable();
  const ex=code=>win.webContents.executeJavaScript(code);
  try{
   await ex("window.__beats={last:performance.now(),rows:[]};setInterval(()=>{let n=performance.now();window.__beats.rows.push({dt:n-window.__beats.last,hidden:document.hidden,focus:document.hasFocus(),at:n});window.__beats.last=n},16);true");
   win.show();win.focus();await wait(2500);const active=await ex('window.__beats.rows.splice(0)');fs.writeFileSync(path.join(root,'active.png'),(await win.capturePage()).toPNG());
   win.minimize();const hiddenStart=Date.now(),probes=[];
   while(Date.now()-hiddenStart<hiddenMs){await wait(Math.min(5000,hiddenMs-(Date.now()-hiddenStart)));const began=performance.now(),value=await ex('({hidden:document.hidden,focus:document.hasFocus(),timerTicks:window.__beats.rows.length,now:performance.now()})');probes.push({elapsedMs:Date.now()-hiddenStart,responseMs:performance.now()-began,...value});}
   const minimized=await ex('window.__beats.rows.splice(0)');
   const restoreStart=performance.now();win.restore();win.focus();await Promise.race([ex('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>r(true))))'),wait(5000).then(()=>{throw Error('No restored foreground frame within 5 seconds')})]);const restoredFrameMs=performance.now()-restoreStart;await wait(2500);const restored=await ex('window.__beats.rows.splice(0)');
   lag.disable();const stats=rows=>({ticks:rows.length,maxMs:Math.max(0,...rows.map(r=>r.dt)),over200:rows.filter(r=>r.dt>200),hiddenTicks:rows.filter(r=>r.hidden).length});
   const result={ok:true,root,hiddenMs,active:stats(active),minimized:stats(minimized),restored:stats(restored),restoredFrameMs,restoredWindow:{focused:win.isFocused(),visible:win.isVisible(),minimized:win.isMinimized()},backgroundProbeMaxMs:Math.max(...probes.map(p=>p.responseMs)),backgroundProbes:probes,mainEventLoopMaxMs:lag.max/1e6,scope:'Formal main.cjs isolated app; minimize/restore only this test window; timer delay is not alone proof of UI thread blocking'};
   fs.writeFileSync(path.join(root,'restored.png'),(await win.capturePage()).toPNG());
   fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
  }catch(error){console.error(error);fs.writeFileSync(path.join(root,'error.txt'),String(error.stack));app.exit(1);return;}
  app.quit();
 });
});require('../src/main/main.cjs');
