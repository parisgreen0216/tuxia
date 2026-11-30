const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const root=path.resolve('dist',`final-matrix-${Date.now()}`);fs.mkdirSync(root,{recursive:true});
const electron=path.resolve('node_modules/electron/dist/electron.exe'),test=path.resolve('test/electron-content-cache-smoke.cjs'),rows=[];
const run=(mode,flags)=>{
 const args=[path.resolve('test/electron-isolated-entry.cjs'),'--isolated-test=electron-content-cache-smoke.cjs',`--mode=${mode}`,...flags];const result=spawnSync(electron,args,{encoding:'utf8',timeout:90000,windowsHide:true});
 const log=(result.stdout||'')+(result.stderr||'');fs.writeFileSync(path.join(root,`${rows.length}-${mode}.log`),log);
 const values=log.split(/\r?\n/).filter(l=>l.startsWith('{')).map(l=>{try{return JSON.parse(l);}catch{return null;}}).filter(Boolean);
 const passed=result.status===0&&values.some(v=>v.ok===true)&&!log.includes('Error:');
 const record={mode,flags,passed,exitCode:result.status,signal:result.signal,result:values.at(-1),error:result.error?.message};rows.push(record);fs.writeFileSync(path.join(root,'results.json'),JSON.stringify(rows,null,2));console.log(JSON.stringify(record));return record;
};
for(const mode of ['plain','multi','browser','manual','detail']){
 run(mode,['--dedup']);run(mode,['--similar']);run(mode,['--dedup','--cancel-task']);run(mode,['--similar','--failure']);run(mode,['--similar','--cancel-check']);run(mode,['--similar','--rate']);
 const paused=run(mode,['--similar','--restart']);if(paused.passed&&paused.result?.root)run('resume',['--similar',`--root=${paused.result.root}`]);
}
console.log(JSON.stringify({root,passed:rows.filter(r=>r.passed).length,total:rows.length}));process.exitCode=rows.every(r=>r.passed)?0:1;
