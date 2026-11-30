require('./test-isolation.cjs').install();
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
const root=path.resolve('dist/session-closeout-final-'+Date.now());fs.mkdirSync(root,{recursive:true});const rows=[],hashes={};
function scan(dir){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isDirectory())scan(file);else hashes[file]=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');}}
scan('src');scan('test');for(const file of ['index.html','package.json','scripts/run-final-gallery-matrix.cjs'])hashes[file]=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');fs.writeFileSync(path.join(root,'source-before.json'),JSON.stringify(hashes,null,2));
const electron=path.resolve('node_modules/electron/dist/electron.exe');
function run(label,exe,args,timeout=180000){
 const start=Date.now(),result=spawnSync(exe,args,{encoding:'utf8',windowsHide:true,timeout,maxBuffer:16*1024*1024}),log=(result.stdout||'')+(result.stderr||'');fs.writeFileSync(path.join(root,label+'.log'),log);
 const row={label,ok:result.status===0&&!/(?:^|\n)(?:Error:|TypeError:|AssertionError|✖)/.test(log),code:result.status,error:result.error?.message,elapsedMs:Date.now()-start};
 const reportFile=args.find(arg=>arg.startsWith('--report-path='))?.slice(14);let reportProof=false;
 try{reportProof=!!reportFile&&JSON.parse(fs.readFileSync(reportFile,'utf8')).ok===true;}catch{}
 if(exe===electron&&!reportProof&&!log.split(/\r?\n/).some(l=>l.startsWith('{')&&!l.includes('"ok":false')))row.ok=false;
 rows.push(row);fs.writeFileSync(path.join(root,'progress.json'),JSON.stringify({root,rows},null,2));console.log(JSON.stringify(row));return row.ok;
}
const ui=(label,name,args=[])=>run(label,electron,['test/electron-isolated-entry.cjs','--isolated-test='+name,...args]);
run('automatic',process.execPath,['test/run-tests.cjs']);run('matrix',process.execPath,['scripts/run-final-gallery-matrix.cjs'],900000);
ui('isolation-negative','electron-isolation-selftest.cjs');ui('session-preview','electron-session-preview.cjs');
ui('account-A','electron-session-account.cjs',['--variant=A']);ui('account-B','electron-session-account.cjs',['--variant=B']);
for(const name of ['cookie-cache','gallery-smoke','comic-smoke','inspector-smoke','reader-smoke','browser-smoke']){
 const ok=run(name,electron,['test/electron-isolated-entry.cjs',`--isolated-test=electron-${name}.cjs`,`--report-path=${path.join(root,name+'.json')}`],240000);
 // These legacy tests return a summary rather than {ok:true}; their output is
 // checked by run(), and failures/logs are retained without automatic retries.
}
for(const scenario of ['direct','detail']){const folder=path.join(root,'browser-session-fixture-'+scenario);if(ui(scenario+'-initial','electron-browser-session.cjs',[`--scenario=${scenario}`,`--root=${folder}`]))ui(scenario+'-resume','electron-browser-session.cjs',[`--scenario=${scenario}`,`--root=${folder}`,`--phase=${scenario==='direct'?'resume':'expired'}`]);}
for(let i=0;i<10;i++)ui('rate-'+i,'electron-browser-session.cjs',['--scenario=rate',`--root=${path.join(root,'browser-session-fixture-rate-'+i)}`,...(i%2?['--retry-date']:[])]);
const restart=path.join(root,'browser-session-fixture-rate-restart');if(ui('rate-restart-pause','electron-browser-session.cjs',['--scenario=rate','--stop-after-rate',`--root=${restart}`]))ui('rate-restart-resume','electron-browser-session.cjs',['--scenario=rate','--phase=rate-resume',`--root=${restart}`]);
const changed=Object.entries(hashes).filter(([file,hash])=>crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==hash).map(([file])=>file);const result={ok:rows.every(row=>row.ok)&&!changed.length,root,rows,changed};fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));process.exitCode=result.ok?0:1;
