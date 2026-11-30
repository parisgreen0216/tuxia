import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { GalleryTaskService, galleryActualExtension } = require('../src/main/gallery-task-service.cjs');
const { DownloadManager } = require('../src/main/download-manager.cjs');
test('正式任务复用缓存、暂停重建服务后恢复、健康文件跳过及完成清理', async () => {
 const root = await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-cache-integrated-'));
 try {
  const out=path.join(root,'out'); await fs.mkdir(out);
  const bytes=await sharp({create:{width:32,height:40,channels:3,background:'#456'}}).png().toBuffer();
  let requests=0, service;
  const make=()=>new GalleryTaskService({cacheRoot:path.join(root,'cache'),rateLimitPath:path.join(root,'limits.json'),managerFactory:(onProgress,_url,resolveCached)=>new DownloadManager({onProgress,resolveCached,detectActualExtension:galleryActualExtension,stopOnRateLimit:true,fetchImpl:async()=>{requests++;return new Response(bytes,{headers:{'content-type':'image/png'}});}}),onProgress:p=>{if(p.state==='downloaded' && p.success===1 && service?.running) service.pause();}});
  service=make(); const items=[1,2,3].map(n=>({url:`https://example.test/${n}.png`,sourcePage:'https://example.test/book'}));
  const prepared=await service.prepareCache({galleryUrl:'https://example.test/book',items});
  assert.equal(prepared.results.filter(r=>r.ok).length,3); assert.equal(requests,3);
  const first=await service.start({directory:out,galleryUrl:'https://example.test/book',items,startNumber:1,webpSaveMode:'original'});
  assert.equal(first.status,'paused'); assert.equal(requests,3);
  service=make(); const result=await service.resume(out,first.taskId);
  assert.equal(result.status,'complete'); assert.equal(requests,3);
  for(const name of ['001.png','002.png','003.png']) assert.deepEqual(await fs.readFile(path.join(out,name)),bytes);
  await assert.rejects(fs.access(path.join(root,'cache',prepared.cacheId)));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('缓存与正式任务共用持久限流，提前恢复零网络请求',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-cache-rate-'));
 try{
  const out=path.join(root,'out');await fs.mkdir(out);let requests=0;
  const make=()=>new GalleryTaskService({cacheRoot:path.join(root,'cache'),rateLimitPath:path.join(root,'limits.json'),managerFactory:(onProgress,_url,resolveCached)=>new DownloadManager({onProgress,resolveCached,stopOnRateLimit:true,fetchImpl:async()=>{requests++;return new Response('',{status:429,headers:{'retry-after':'60'}});}})});
  const items=[{url:'https://example.test/image',sourcePage:'https://example.test/book'}];
  const first=await make().prepareCache({galleryUrl:'https://example.test/book',items});assert.equal(first.results[0].code,'rate-limited');
  const result=await make().start({directory:out,galleryUrl:'https://example.test/book',items,startNumber:1});assert.equal(result.pauseReason,'rate-limited');assert.equal(requests,1);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('两个缓存批次互不覆盖，取消暂停任务只清理自身缓存并保留已保存文件',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-cache-isolation-'));
 try {
  const out=path.join(root,'out');await fs.mkdir(out);
  const bytes=await sharp({create:{width:12,height:16,channels:3,background:'#abc'}}).png().toBuffer();
  let service;
  service=new GalleryTaskService({cacheRoot:path.join(root,'cache'),managerFactory:(onProgress,_url,resolveCached)=>new DownloadManager({onProgress,resolveCached,detectActualExtension:galleryActualExtension,fetchImpl:async()=>new Response(bytes,{headers:{'content-type':'image/png'}})}),onProgress:p=>{if(p.state==='downloaded'&&p.success===1)service.pause();}});
  const galleryUrl='https://example.test/book',items=[1,2].map(n=>({url:`https://example.test/${n}.png`,sourcePage:galleryUrl}));
  const first=await service.prepareCache({galleryUrl,items});
  const second=await service.prepareCache({galleryUrl,items});
  assert.notEqual(first.cacheId,second.cacheId);
  const result=await service.start({directory:out,galleryUrl,items,startNumber:1,webpSaveMode:'original'});
  assert.equal(result.status,'paused');await service.cancel(out,result.taskId);
  assert.deepEqual(await fs.readFile(path.join(out,'001.png')),bytes);
  await assert.rejects(fs.access(path.join(root,'cache',second.cacheId)));
  await fs.access(path.join(root,'cache',first.cacheId));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('未绑定缓存过期清理，已归属任务的缓存即使很旧也保留',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-cache-expire-'));
 try {
  const bytes=await sharp({create:{width:8,height:8,channels:3,background:'#abc'}}).png().toBuffer();
  const service=new GalleryTaskService({cacheRoot:path.join(root,'cache'),managerFactory:()=>({fetch:async()=>new Response(bytes)})});
  const params={galleryUrl:'https://example.test/book',items:[{url:'https://example.test/a',sourcePage:'https://example.test/book'}]};
  const first=await service.prepareCache(params),second=await service.prepareCache(params);
  for(const batch of [first,second]) {
   const ownerFile=path.join(root,'cache',batch.cacheId,'owner.json'),owner=JSON.parse(await fs.readFile(ownerFile,'utf8'));owner.createdAt=Date.now()-8*86400000;
   if(batch===second)owner.taskId='kept-for-resume';await fs.writeFile(ownerFile,JSON.stringify(owner));
  }
  await service.expireCaches();
  await assert.rejects(fs.access(path.join(root,'cache',first.cacheId)));
  await fs.access(path.join(root,'cache',second.cacheId));
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('必要会话上下文改变时拒绝把原缓存关联到新正式任务',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-cache-context-'));
 try{
  const out=path.join(root,'out');await fs.mkdir(out);let context='session-one';
  const bytes=await sharp({create:{width:8,height:8,channels:3,background:'#abc'}}).png().toBuffer();
  const service=new GalleryTaskService({cacheRoot:path.join(root,'cache'),cacheContext:async()=>context,managerFactory:()=>({fetch:async()=>new Response(bytes)})});
  const galleryUrl='https://example.test/book',items=[{url:'https://example.test/a',sourcePage:galleryUrl}];
  const prepared=await service.prepareCache({galleryUrl,items});context='session-two';
  await assert.rejects(service.start({directory:out,galleryUrl,items,startNumber:1,cacheId:prepared.cacheId}),/上下文/);
  assert.deepEqual(await fs.readdir(out),[]);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('Windows短暂文件锁有限重试，持续失败保留旧任务且后续保存可恢复',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-task-atomic-'));
 try{
  let remaining=2,permanent=false,calls=0;
  const service=new GalleryTaskService({fs:{...fs,rename:async(...args)=>{calls++;if(permanent||remaining-->0)throw Object.assign(new Error('locked'),{code:'EPERM'});return fs.rename(...args);}}});
  await service.save({directory:root,value:1});assert.equal(calls,3);
  permanent=true;await assert.rejects(service.save({directory:root,value:2}),/locked/);
  assert.equal(JSON.parse(await fs.readFile(path.join(root,'.tuxia-gallery-task.json'),'utf8')).value,1);
  permanent=false;await service.save({directory:root,value:3});
  assert.equal(JSON.parse(await fs.readFile(path.join(root,'.tuxia-gallery-task.json'),'utf8')).value,3);
  assert.deepEqual(await fs.readdir(root),['.tuxia-gallery-task.json']);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
