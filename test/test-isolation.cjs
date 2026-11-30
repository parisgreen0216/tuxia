// Test-only bootstrap. Never imported by production.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto'),{fileURLToPath}=require('node:url');
const key=Symbol.for('tuxia.test-isolation');
function install(){
 if(globalThis[key])return globalThis[key];
 const dist=path.resolve(__dirname,'../dist'),temporary=new Set(),records=[],recordKeys=new Set();
 function addRecord(record){const key=JSON.stringify(record);if(!recordKeys.has(key)){recordKeys.add(key);records.push(record);}}
 const original={mkdirSync:fs.mkdirSync,writeFileSync:fs.writeFileSync,mkdtempSync:fs.mkdtempSync,mkdtemp:fsp.mkdtemp,mkdtempCallback:fs.mkdtemp,realpath:fs.realpathSync.native};
 original.mkdirSync(dist,{recursive:true});const reportRoot=path.join(dist,'guarded-tests',crypto.randomUUID());original.mkdirSync(reportRoot,{recursive:true});
 const inside=(root,file)=>{const relative=path.relative(root,file);return relative===''||!relative.startsWith('..')&&!path.isAbsolute(relative);};
 function resolved(value){let file=path.resolve(value instanceof URL?fileURLToPath(value):Buffer.isBuffer(value)?value.toString():value),parent=file,tail=[];
  while(true){try{return path.join(original.realpath(parent),...tail);}catch(e){if(!['ENOENT','ENOTDIR'].includes(e.code))throw e;const next=path.dirname(parent);if(next===parent)throw e;tail.unshift(path.basename(parent));parent=next;}}
 }
 const canonicalDist=resolved(dist);
 function allowed(value){if(typeof value==='number')return true;try{const file=resolved(value);return inside(canonicalDist,file)||[...temporary].some(root=>inside(root,file));}catch{return false;}}
 function check(value,label='write'){if(!allowed(value))throw Object.assign(new Error(`Test isolation blocked ${label} outside owned test storage`),{code:'test-isolation'});return value;}
 for(const argument of process.argv.slice(2)){const m=/^--(?:root|report-path|screenshots)=(.+)$/.exec(argument);if(m)check(m[1],'test argument');}
 const validatePrefix=prefix=>{const parent=resolved(path.dirname(String(prefix)));if(!inside(canonicalDist,parent)&&parent!==resolved(os.tmpdir()))throw Object.assign(new Error('Unsafe temporary-test prefix'),{code:'test-isolation'});};
 fs.mkdtempSync=(prefix,...args)=>{validatePrefix(prefix);const dir=original.mkdtempSync(prefix,...args);temporary.add(resolved(dir));return dir;};
 fsp.mkdtemp=async(prefix,...args)=>{validatePrefix(prefix);const dir=await original.mkdtemp(prefix,...args);temporary.add(resolved(dir));return dir;};
 fs.mkdtemp=(prefix,...args)=>{validatePrefix(prefix);const callback=args.pop();return original.mkdtempCallback(prefix,...args,(error,dir)=>{if(!error)temporary.add(resolved(dir));callback(error,dir);});};
 for(const name of ['writeFile','appendFile','mkdir','rm','rmdir','unlink','truncate','chmod','utimes']){
  const asyncOriginal=fsp[name];if(asyncOriginal)fsp[name]=async function(file,...args){check(file,name);return asyncOriginal.call(this,file,...args);};
  const syncOriginal=fs[name+'Sync'];if(syncOriginal)fs[name+'Sync']=function(file,...args){check(file,name);return syncOriginal.call(this,file,...args);};
  const callbackOriginal=fs[name];if(callbackOriginal)fs[name]=function(file,...args){check(file,name);return callbackOriginal.call(this,file,...args);};
 }
 for(const name of ['rename','link','copyFile','cp','symlink']){
  const verify=(from,to)=>{check(to,name);if(['rename','link'].includes(name))check(from,name);};
  const asyncOriginal=fsp[name];if(asyncOriginal)fsp[name]=async function(from,to,...args){verify(from,to);return asyncOriginal.call(this,from,to,...args);};
  const syncOriginal=fs[name+'Sync'];if(syncOriginal)fs[name+'Sync']=function(from,to,...args){verify(from,to);return syncOriginal.call(this,from,to,...args);};
  const callbackOriginal=fs[name];if(callbackOriginal)fs[name]=function(from,to,...args){verify(from,to);return callbackOriginal.call(this,from,to,...args);};
 }
 const mutating=flags=>typeof flags==='number'?Boolean(flags&(fs.constants.O_WRONLY|fs.constants.O_RDWR|fs.constants.O_CREAT|fs.constants.O_TRUNC|fs.constants.O_APPEND)):/[wa+]/.test(flags||'r');
 const open=fsp.open;fsp.open=async function(file,flags,...args){if(mutating(flags))check(file,'open');return open.call(this,file,flags,...args);};
 const openSync=fs.openSync;fs.openSync=function(file,flags,...args){if(mutating(flags))check(file,'open');return openSync.call(this,file,flags,...args);};
 const openCallback=fs.open;fs.open=function(file,flags,...args){if(mutating(flags))check(file,'open');return openCallback.call(this,file,flags,...args);};
 const createWriteStream=fs.createWriteStream;fs.createWriteStream=function(file,...args){check(file,'stream');return createWriteStream.call(this,file,...args);};
 function persist(){original.writeFileSync(path.join(reportRoot,'isolation.json'),JSON.stringify({ok:true,pid:process.pid,test:path.basename(process.argv[1]||''),records},null,2));}
 function auditService(service){for(const field of ['root','cacheRoot','rateLimitPath'])if(service[field]){check(service[field],field);addRecord({kind:field,path:service[field]});}persist();}
 function wrapService(moduleName,className,methods){const Type=require(moduleName)[className];for(const method of methods){const prior=Type.prototype[method];if(!prior)continue;Type.prototype[method]=function(...args){auditService(this);const value=args[0],directory=typeof value==='object'?value?.directory:typeof value==='string'&&['resume','status','list','cancel'].includes(method)?value:null;if(directory){check(directory,'download/task directory');addRecord({kind:'download-and-task-records',directory});persist();}return prior.apply(this,args);};}}
 if(process.versions.electron){
  const {app}=require('electron'),profile=path.join(reportRoot,'userdata');fs.mkdirSync(profile,{recursive:true});const setPath=app.setPath.bind(app);
  app.setPath=(name,value)=>{if(['userData','sessionData','appData','cache'].includes(name))check(value,name);const result=setPath(name,value);if(name==='userData')setPath('sessionData',value);return result;};
  app.setPath('userData',profile);app.setPath('sessionData',profile);
  const appendSwitch=app.commandLine.appendSwitch.bind(app.commandLine);app.commandLine.appendSwitch=(name,value)=>{if(['disk-cache-dir','media-cache-dir','user-data-dir'].includes(name))check(value,name);return appendSwitch(name,value);};
  function auditSession(session){const userData=app.getPath('userData'),sessionData=app.getPath('sessionData'),storagePath=session?.storagePath||null;check(userData,'userData');check(sessionData,'sessionData');if(storagePath)check(storagePath,'Session storage');
   const diskCache=app.commandLine.getSwitchValue('disk-cache-dir');if(diskCache)check(diskCache,'Chromium cache');
   const record={kind:'electron-session',userData,sessionData,storagePath,cookieDatabase:storagePath?path.join(storagePath,'Network','Cookies'):null,chromiumCache:diskCache||(storagePath?path.join(storagePath,'Cache'):null)};
   const settingsFile=path.join(userData,'settings.json');if(fs.existsSync(settingsFile)){const settings=JSON.parse(fs.readFileSync(settingsFile,'utf8'));if(settings.lastDownloadDirectory){check(settings.lastDownloadDirectory,'saved download directory');record.downloadDirectory=settings.lastDownloadDirectory;}}addRecord(record);persist();
  }
  app.once('ready',()=>auditSession());app.on('session-created',auditSession);app.on('before-quit',()=>auditSession());
  wrapService('../src/main/gallery-task-service.cjs','GalleryTaskService',['start','resume','status','list','cancel','save','prepareCache','candidateCache','previewOriginal','expireCaches']);
  wrapService('../src/main/download-manager.cjs','DownloadManager',['start']);wrapService('../src/main/content-cache.cjs','ContentCache',['get','lookup']);
 }
 require('node:module').syncBuiltinESMExports();
 const state={check,allowed,reportRoot,records};globalThis[key]=state;persist();return state;
}
module.exports={install};
