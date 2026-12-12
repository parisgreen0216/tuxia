import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{ContentCache}=require('../src/main/content-cache.cjs'),{BrowserPreview}=require('../src/main/browser-preview.cjs'),{GalleryTaskService,galleryActualExtension}=require('../src/main/gallery-task-service.cjs'),{DownloadManager}=require('../src/main/download-manager.cjs'),{ImageRequestDiagnostics}=require('../src/main/image-request-diagnostics.cjs');
const png=()=>sharp({create:{width:900,height:1100,channels:3,background:'#367ca1'}}).png().toBuffer();
test('206部分响应即使能解码也不能登记为完整原图，截断图片同样拒绝',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-partial-cache-'));
 try{const bytes=await png(),partial=new ContentCache(root,{fetchImpl:async()=>new Response(bytes,{status:206,headers:{'content-range':`bytes 0-${bytes.length-1}/${bytes.length*2}`}})});
  await assert.rejects(partial.get('https://cdn.example/partial'),/部分图片/);assert.equal(await partial.lookup('https://cdn.example/partial'),null);
  const jpeg=await sharp(bytes).jpeg().toBuffer(),bad=new ContentCache(root,{fetchImpl:async()=>new Response(jpeg.subarray(0,Math.floor(jpeg.length/2)))});
  await assert.rejects(bad.get('https://cdn.example/truncated'));assert.equal(await bad.lookup('https://cdn.example/truncated'),null);
  assert.equal((await fs.readdir(root)).some(n=>n.endsWith('.image')||n.endsWith('.part')),false);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('同一缓存身份的并发完整读取只发送一次请求，来源或缓存任务不同不合并',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-original-join-'));let release,requests=0;
 try{const bytes=await png(),gate=new Promise(r=>release=r),fetchImpl=async()=>{requests++;await gate;return new Response(bytes)},options={fetchImpl};
  const a=new ContentCache(root,options),b=new ContentCache(root,options),first=a.get('https://cdn.example/a','https://album.example/1'),second=b.get('https://cdn.example/a','https://album.example/1');
  release();const [x,y]=await Promise.all([first,second]);assert.equal(requests,1);assert.equal(x.sha256,y.sha256);
  await b.get('https://cdn.example/a','https://album.example/2');assert.equal(requests,2);
  await new ContentCache(path.join(root,'other-task'),options).get('https://cdn.example/a','https://album.example/1');assert.equal(requests,3);
 }finally{release?.();await fs.rm(root,{recursive:true,force:true});}
});
test('普通预览不创建浏览器授权，复用原图并允许等待期内预览和正式保存',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-node-preview-'));let requests=0;
 try{const bytes=await png(),source='https://album.example/a',items=[{url:'https://cdn.example/a',sourcePage:source}],network={forSource:()=>null,validContext:()=>{throw Error('Must not invent browser authorization')}};
  const gallery=new GalleryTaskService({cacheRoot:path.join(root,'cache'),rateLimitPath:path.join(root,'limits.json'),managerFactory:(onProgress,_url,resolveCached)=>new DownloadManager({onProgress,resolveCached,detectActualExtension:galleryActualExtension,fetchImpl:async()=>{requests++;return new Response(bytes,{headers:{'content-type':'image/png'}})}})});
  const preview=new BrowserPreview({network,gallery}),scope=await preview.register(source,items);assert.equal(scope.browserSession,false);assert.equal(scope.cachedPreviews,true);
  const token=new URL(scope.sources[0].previewUrl).pathname.slice(1);await Promise.all([preview.image(token,'small'),preview.image(token,'large')]);assert.equal(requests,1);
  await gallery.setRateLimit('cdn.example',Date.now()+30000);assert.ok(await preview.cachedOriginal(items[0].url,source));
  const dir=path.join(root,'out');await fs.mkdir(dir);const result=await gallery.start({directory:dir,galleryUrl:source,items,startNumber:1});assert.equal(result.status,'complete');assert.equal(requests,1);
  await preview.clear();assert.equal((await fs.readdir(dir)).includes('001.png'),true);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('请求诊断只保存阶段、脱敏资源标识和安全状态，不保存凭据或敏感查询参数',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-image-diagnostics-'));
 try{const diag=new ImageRequestDiagnostics();diag.file=path.join(root,'events.jsonl');const url='https://cdn.example/a?token=DO_NOT_STORE',sourcePage='https://album.example/?auth=DO_NOT_STORE';
  diag.record({event:'request',stage:'probe',url,sourcePage,context:'session-A'});diag.record({event:'request',stage:'preview',url,sourcePage,context:'session-A'});diag.record({event:'request',stage:'preview',url,sourcePage,context:'session-B'});
  diag.record({event:'rate-limit',stage:'preview',url,status:429,retryAfter:'DO_NOT_STORE',retryAt:Date.now()+60000});await diag.flush();
  const text=await fs.readFile(diag.file,'utf8'),rows=text.trim().split('\n').map(JSON.parse);assert.ok(!text.includes('DO_NOT_STORE'));assert.ok(!text.includes('https://'));assert.equal(rows[0].repeated,false);assert.equal(rows[1].repeated,true);assert.equal(rows[2].repeated,false);assert.equal(rows[3].retryAfter,'unrecognized');
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
