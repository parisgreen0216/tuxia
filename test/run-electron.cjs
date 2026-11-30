require('./test-isolation.cjs').install();
const path=require('node:path'),{spawnSync}=require('node:child_process');
const name=process.argv[2];if(!/^electron-[a-z0-9-]+\.cjs$/.test(name||''))throw Error('Specify an Electron acceptance test');
const result=spawnSync(path.resolve(__dirname,'../node_modules/electron/dist/electron.exe'),[path.join(__dirname,'electron-isolated-entry.cjs'),'--isolated-test='+name,...process.argv.slice(3)],{stdio:'inherit',windowsHide:true});process.exitCode=result.status??1;
