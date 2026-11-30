import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { ImageQueue } from '../src/renderer/image-queue.js';
import { createContentDedupUI } from '../src/renderer/content-dedup-ui.js';

test('正式去重控件保留失败项，允许恢复重复项，过滤切换重新选择代表，撤销恢复原选择',async()=>{
 const dom=parseHTML('<html><body><div id="pixelFilter"></div></body></html>');const oldWindow=globalThis.window,oldDocument=globalThis.document;
 globalThis.window=dom.window;globalThis.document=dom.window.document;
 try{
  let discarded=0;
  const items=[1,2,3,4].map(n=>({id:String(n),url:`https://example.test/${n}`,selected:true,order:n-1}));
  const queue=new ImageQueue(items);let hidden=null;
  const ui={imageSource:url=>url,openPreview:()=>{},isBusy:()=>false,setBusy:()=>{},getEligibleCandidates:()=>queue.getAll().filter(i=>i.id!==hidden),getDownloadSelection:()=>queue.getSelected().filter(i=>i.id!==hidden),render:()=>queue.beforeRender?.(i=>i.id!==hidden)};
  window.tuxiaDesktop={onDownloadProgress:()=>{},prepareGalleryCache:async()=>({ok:true,cacheId:'batch',results:[{ok:true,url:items[0].url,sha256:'a'.repeat(64)},{ok:true,url:items[1].url,sha256:'a'.repeat(64)},{ok:true,url:items[2].url,sha256:'b'.repeat(64)},{ok:false}]}),discardGalleryCache:async()=>{discarded++;return{ok:true};},cancelGalleryCache:async()=>{}};
  createContentDedupUI(queue,ui,()=> 'https://example.test');
  await document.querySelector('#dedupStart').onclick();
  assert.deepEqual(queue.getSelected().map(i=>i.id),['1','3','4']);
  assert.match(document.querySelector('#dedupStatus').textContent,/失败 1/);
  hidden='1';ui.render();assert.equal(queue.getById('2').selected,true);
  hidden=null;ui.render();assert.equal(queue.getById('2').selected,false);
  const input=[...document.querySelectorAll('#dedupGroups input')].find(i=>i.dataset.duplicateId==='2');input.checked=true;input.onchange();
  assert.equal(queue.getById('2').selected,true);
  await document.querySelector('#dedupRestore').onclick();assert.equal(queue.getSelected().length,4);assert.equal(discarded,1);
 }finally{await new Promise(r=>setTimeout(r,10));globalThis.window=oldWindow;globalThis.document=oldDocument;}
});

test('撤销去重等待缓存清理时禁止交叉启动，完成后重新校验仍排除精确重复',async()=>{
 const dom=parseHTML('<html><body><div id="pixelFilter"></div></body></html>'),oldWindow=globalThis.window,oldDocument=globalThis.document;
 globalThis.window=dom.window;globalThis.document=dom.window.document;
 try {
  const items=[1,2].map(n=>({id:String(n),url:`https://example.test/${n}`,selected:true,order:n-1})),queue=new ImageQueue(items);
  const ui={imageSource:url=>url,openPreview:()=>{},isBusy:()=>false,setBusy:()=>{},getEligibleCandidates:()=>queue.getAll(),getDownloadSelection:()=>queue.getSelected(),render:()=>queue.beforeRender?.(()=>true)};
  let release,prepares=0;
  window.tuxiaDesktop={onDownloadProgress:()=>{},prepareGalleryCache:async()=>{prepares++;return{ok:true,cacheId:'batch',results:items.map(i=>({ok:true,url:i.url,sha256:'a'.repeat(64)}))};},discardGalleryCache:()=>new Promise(r=>release=r),cancelGalleryCache:async()=>{}};
  createContentDedupUI(queue,ui,()=> 'https://example.test');const start=document.querySelector('#dedupStart');await start.onclick();assert.equal(queue.getSelected().length,1);
  document.querySelector('#dedupKeepAll').onclick();const reset=document.querySelector('#dedupRestore').onclick();assert.equal(start.disabled,true);await start.onclick();assert.equal(prepares,1,'清理结束前不能开始另一轮');
  release({ok:true});await reset;assert.equal(start.disabled,false);assert.equal(queue.getSelected().length,2);await start.onclick();assert.equal(prepares,2);assert.equal(queue.getSelected().length,1);
 }finally{globalThis.window=oldWindow;globalThis.document=oldDocument;}
});
