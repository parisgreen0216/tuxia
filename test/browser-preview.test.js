import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{BrowserPreview}=require('../src/main/browser-preview.cjs'),{GalleryTaskService}=require('../src/main/gallery-task-service.cjs'),{DownloadManager}=require('../src/main/download-manager.cjs');
async function fixture(){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-preview-security-'));let identity='A',requests=0;
 const bytes=await sharp({create:{width:800,height:1000,channels:3,background:'#bc4764'}}).png().toBuffer();
 const context={type:'browser-session',partition:'persist:tuxia-browser',sourceOrigin:'https://album.example'};
 const network={forSource:url=>new URL(url).origin===context.sourceOrigin?context:null,validContext:(_context,url)=>assert.equal(new URL(url).origin,context.sourceOrigin)};
 const gallery=new GalleryTaskService({cacheRoot:path.join(root,'cache'),networkFor:network.forSource,cacheContext:async()=>identity,managerFactory:()=>new DownloadManager({fetchImpl:async()=>{requests++;return new Response(bytes);}})});
 const preview=new BrowserPreview({network,gallery});
 const items=[{url:'https://cdn.example/original.png',sourcePage:'https://album.example/page'}];
 const register=()=>preview.register('https://album.example/page',items);
 return {root,preview,gallery,register,requests:()=>requests,change:()=>identity='B',close:async()=>{await preview.clear();await fs.rm(root,{recursive:true,force:true});}};
}
test('同一候选缩略图和放大预览合并原图请求，并优先复用严格校验磁盘缓存',async()=>{
 const f=await fixture();try{const scope=await f.register(),token=new URL(scope.sources[0].previewUrl).pathname.slice(1);
  const [small,large]=await Promise.all([f.preview.image(token,'small'),f.preview.image(token,'large')]);assert.equal(f.requests(),1);assert.equal((await sharp(small).metadata()).height,480);assert.equal((await sharp(large).metadata()).height,1000);
  f.preview.memory.clear();f.preview.memoryBytes=0;await f.preview.image(token,'small');assert.equal(f.requests(),1);
  const owner=JSON.parse(await fs.readFile(path.join(f.gallery.cacheRoot,[...f.preview.cacheIds][0],'owner.json')));assert.equal(owner.kind,'preview-candidates');assert.ok(!JSON.stringify(scope).includes('cookie'));
 }finally{await f.close();}
});
test('已选条逐张增加、移除及同站分页切换保留有效原图，不触碰已绑定任务',async()=>{
 const f=await fixture();try{
  const galleryUrl='https://album.example/page',a={url:'https://cdn.example/a.png',sourcePage:galleryUrl},b={url:'https://cdn.example/b.png',sourcePage:'https://album.example/page2'};
  const first=await f.preview.register(galleryUrl,[a]),token=new URL(first.sources[0].previewUrl).pathname.slice(1);await f.preview.image(token,'small');const cacheId=[...f.preview.cacheIds][0];
  const next=await f.preview.register(galleryUrl,[a,b]);assert.equal(next.sources[0].previewUrl,first.sources[0].previewUrl);await f.preview.image(token,'small');await f.preview.image(new URL(next.sources[1].previewUrl).pathname.slice(1),'small');assert.equal(f.requests(),2);assert.equal(f.preview.cacheIds.size,1);
  const paged=await f.preview.register('https://album.example/page2',[a,b]);await f.preview.image(token,'large');assert.equal(f.requests(),2);assert.equal([...f.preview.cacheIds][0],cacheId);
  await f.preview.register('https://album.example/page2',[b]);assert.equal((await f.preview.response({url:first.sources[0].previewUrl})).status,503);
  const restored=await f.preview.register('https://album.example/page2',[a,b]);await f.preview.image(new URL(restored.sources[0].previewUrl).pathname.slice(1),'small');assert.equal(f.requests(),2);
 }finally{await f.close();}
});
test('Cookie上下文改变时即使内存已有预览也拒绝旧标识，重新登记产生新缓存身份',async()=>{
 const f=await fixture();try{const first=await f.register(),token=new URL(first.sources[0].previewUrl).pathname.slice(1);await f.preview.image(token,'small');const id=[...f.preview.cacheIds][0];f.change();await assert.rejects(f.preview.image(token,'small'),e=>e.code==='browser-verification');assert.equal(f.requests(),1);
  const next=await f.register();assert.notEqual(first.sources[0].previewUrl,next.sources[0].previewUrl);assert.notEqual(id,[...f.preview.cacheIds][0]);assert.equal(await f.gallery.cacheFor(id,'https://album.example/page').catch(()=>null),null);
 }finally{await f.close();}
});
test('预览固定入口拒绝过期标识、任意路径和跨来源Referer；清理不操作用户文件',async()=>{
 const f=await fixture();try{const first=await f.register();const invalid=await f.preview.response({url:'tuxia-preview://image/../../Cookies'});assert.equal(invalid.status,503);assert.equal(f.requests(),0);
  await assert.rejects(f.preview.register('https://album.example/page',[{url:'https://cdn.example/img',sourcePage:'https://other.example/'}]));assert.equal((await f.preview.response({url:first.sources[0].previewUrl})).status,503);assert.equal(f.requests(),0);
 }finally{await f.close();}
});
test('预览完整队列经过过滤后可重复内容校验，仍只复用当前批次内已验证内容',async()=>{
 const f=await fixture();try{
  const galleryUrl='https://album.example/page',items=[{url:'https://cdn.example/a.png',sourcePage:galleryUrl},{url:'https://cdn.example/b.png',sourcePage:galleryUrl}];
  await f.preview.register(galleryUrl,items);
  const first=await f.gallery.prepareCache({galleryUrl,items:items.slice(0,1)}),again=await f.gallery.prepareCache({galleryUrl,items:items.slice(0,1),cacheId:first.cacheId});
  assert.equal(again.cacheId,first.cacheId);assert.equal(f.requests(),1);
  await assert.rejects(f.gallery.prepareCache({galleryUrl,items:[{url:'https://other.example/injected.png',sourcePage:galleryUrl}],cacheId:first.cacheId}),/清单/);
 }finally{await f.close();}
});
test('新任务不占用已绑定预览缓存，旧任务保留原编号并可恢复',async()=>{
 const f=await fixture();try{
  const galleryUrl='https://album.example/page',items=[{url:'https://cdn.example/a.png',sourcePage:galleryUrl},{url:'https://cdn.example/b.png',sourcePage:galleryUrl}],directory=path.join(f.root,'out');await fs.mkdir(directory);
  const scope=await f.preview.register(galleryUrl,items);for(const source of scope.sources)await f.preview.image(new URL(source.previewUrl).pathname.slice(1),'small');
  let pause=true;f.gallery.onProgress=p=>{if(pause&&p.state==='downloaded'&&p.success===1)f.gallery.pause();};
  const a=await f.gallery.start({directory,galleryUrl,items,startNumber:1});assert.equal(a.status,'paused');
  pause=false;const b=await f.gallery.start({directory,galleryUrl,items,startNumber:3});assert.equal(b.status,'complete');assert.notEqual(a.taskId,b.taskId);
  const resumed=await f.gallery.resume(directory,a.taskId);assert.equal(resumed.status,'complete');assert.deepEqual((await fs.readdir(directory)).filter(n=>/^\d+\./.test(n)).sort(),['001.png','002.png','003.png','004.png']);
 }finally{await f.close();}
});
