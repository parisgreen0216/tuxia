require('./test-isolation.cjs').install();
const fs=require('node:fs/promises'),sync=require('node:fs'),path=require('node:path'),http=require('node:http'),sharp=require('sharp');
const {app,session}=require('electron'),{GalleryTaskService,galleryActualExtension}=require('../src/main/gallery-task-service.cjs'),{DownloadManager}=require('../src/main/download-manager.cjs'),{sessionCacheContext}=require('../src/main/cache-context.cjs');
const root=path.resolve('dist',`cookie-cache-acceptance-${Date.now()}`);sync.mkdirSync(path.join(root,'userdata'),{recursive:true});app.setPath('userData',path.join(root,'userdata'));app.setPath('sessionData',path.join(root,'userdata'));
app.whenReady().then(async()=>{
 let server;
 try{
  const a=await sharp({create:{width:48,height:64,channels:3,background:'red'}}).png().toBuffer(),b=await sharp({create:{width:48,height:64,channels:3,background:'blue'}}).png().toBuffer(),requests=[];
  server=http.createServer((req,res)=>{const variant=/variant=A/.test(req.headers.cookie||'')?'A':'B';requests.push({url:req.url,variant});res.writeHead(200,{'content-type':'image/png','cache-control':'no-store'});res.end(variant==='A'?a:b);});await require('./local-server.cjs').listen(server);
  const url=`http://127.0.0.1:${server.address().port}/image.png`,galleryUrl=new URL('/gallery',url).href,items=[{url,sourcePage:galleryUrl}];
  const sa=session.fromPartition('cookie-isolation-A'),sb=session.fromPartition('cookie-isolation-B');
  await sa.cookies.set({url,name:'variant',value:'A'});await sb.cookies.set({url,name:'variant',value:'B'});
  const make=s=>new GalleryTaskService({cacheRoot:path.join(root,'cache'),cacheContext:u=>sessionCacheContext(s,u),managerFactory:(onProgress,_g,resolveCached)=>new DownloadManager({onProgress,resolveCached,detectActualExtension:galleryActualExtension,fetchImpl:(u,o)=>s.fetch(u,{...o,credentials:'include'})})});
  const as=make(sa),bs=make(sb),pa=await as.prepareCache({galleryUrl,items});if(!pa.results[0]?.ok)throw Error('session A cache failed');
  if(await bs.cacheFor(pa.cacheId,galleryUrl))throw Error('cross-session cache accepted');
  const pb=await bs.prepareCache({galleryUrl,items});if(pa.results[0].sha256===pb.results[0].sha256)throw Error('cookie variants have same hash');
  for(const [name,service,cached,bytes]of[['A',as,pa,a],['B',bs,pb,b]]){const out=path.join(root,name);await fs.mkdir(out);const r=await service.start({directory:out,galleryUrl,items,startNumber:1,webpSaveMode:'original',cacheId:cached.cacheId});if(r.status!=='complete'||!(await fs.readFile(path.join(out,'001.png'))).equals(bytes))throw Error('session output mismatch');}
  if(requests.length!==2)throw Error('cache save re-requested originals');
  const changed=await as.prepareCache({galleryUrl,items});await sa.cookies.set({url,name:'variant',value:'B'});if(await as.cacheFor(changed.cacheId,galleryUrl))throw Error('changed cookie accepted stale cache');
  const report={ok:true,sameUrl:url,sessionHashes:[pa.results[0].sha256,pb.results[0].sha256],requestsBeforeSave:2,requestsAfterSave:2,cookieMutationRejected:true,requests};await fs.writeFile(path.join(root,'result.json'),JSON.stringify(report,null,2));console.log(JSON.stringify({root,...report}));
 }catch(error){console.error(error);app.exitCode=1;await fs.writeFile(path.join(root,'error.txt'),String(error.stack));}
 finally{server?.close();app.exit(app.exitCode||0);}
}).catch(e=>{console.error(e);app.exit(1);});
