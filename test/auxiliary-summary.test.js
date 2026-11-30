import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {parseHTML} from 'linkedom';
import {ImageQueue} from '../src/renderer/image-queue.js';
import {createUI} from '../src/renderer/ui.js';
import {createContentDedupUI} from '../src/renderer/content-dedup-ui.js';
import {createSimilarityUI} from '../src/renderer/image-similarity-ui.js';

test('辅助面板随实际选择和组合筛选轻量同步，新队列不残留旧检查结果',async()=>{
 const previous={window:globalThis.window,document:globalThis.document,raf:globalThis.requestAnimationFrame};
 const {window,document}=parseHTML(fs.readFileSync(new URL('../index.html',import.meta.url),'utf8'));
 globalThis.window=window;globalThis.document=document;globalThis.requestAnimationFrame=fn=>fn();window.scrollTo=()=>{};
 try{
  const queue=new ImageQueue([['JPG',1600,2400],['PNG',800,600],['JPG',900,1000]].map(([format,width,height],i)=>({id:String(i),url:`https://example.test/${i}`,selected:true,order:i,format,width,height,candidates:[{url:`https://example.test/${i}`,probeStatus:'resolved',actualWidth:width,actualHeight:height}]})));
  const ui=createUI(queue);ui.bind({onDownload(){},onStart(){},onHome(){},onChooseDirectory(){},onOpenDirectory(){},onRetryFailures(){}});
  window.tuxiaDesktop={onDownloadProgress(){},cancelGalleryCache:async()=>{},discardGalleryCache:async()=>{},prepareGalleryCache:async({items})=>({ok:true,cacheId:'isolated',results:items.map((item,i)=>({...item,ok:true,sha256:(i===1?'b':'a').repeat(64)}))})};
  const dedup=createContentDedupUI(queue,ui,()=> 'https://example.test/album'),similar=createSimilarityUI(queue,ui,dedup,()=> 'https://example.test/album');
  const assertCount=n=>{assert.equal(document.querySelector('#selectedCount').textContent,`${n} 张`);assert.match(document.querySelector('#dedupStatus').textContent,new RegExp(`已选 ${n} ·`));assert.match(document.querySelector('#similarStatus').textContent,new RegExp(`已选 ${n} ·`));assert.equal(ui.getDownloadSelection().length,n);};
  ui.render();await new Promise(r=>setTimeout(r,1));assertCount(3);assert.match(document.querySelector('#dedupStatus').textContent,/未校验 3/);
  const first=document.querySelector('.card');queue.setSelected('0',false);ui.updateDownloadSummary();assertCount(2);assert.equal(document.querySelector('.card'),first);
  queue.setSelected('0',true);ui.updateDownloadSummary();assertCount(3);
  document.querySelector('#pixelEnabled').checked=true;document.querySelector('#pixelWidth').value=800;document.querySelector('#pixelHeight').value=800;document.querySelector('#pixelEnabled').dispatchEvent(new window.Event('input'));await new Promise(r=>setTimeout(r,1));assertCount(2);
  document.querySelector('[data-format="PNG"]').click();await new Promise(r=>setTimeout(r,1));assertCount(0);
  document.querySelector('#pixelEnabled').checked=false;document.querySelector('#pixelEnabled').dispatchEvent(new window.Event('input'));await new Promise(r=>setTimeout(r,1));assertCount(1);
  document.querySelector('[data-format="all"]').click();await new Promise(r=>setTimeout(r,1));assertCount(3);
  await document.querySelector('#dedupStart').onclick();await new Promise(r=>setTimeout(r,1));assertCount(2);
  queue.setSelected('2',true);ui.updateDownloadSummary();assertCount(3);assert.equal(document.querySelector('#dedupGroups input[data-duplicate-id="2"]').checked,true);
  await document.querySelector('#dedupRestore').onclick();await new Promise(r=>setTimeout(r,1));assertCount(3);
  for(const item of queue.getAll())queue.setSelected(item.id,false);ui.updateDownloadSummary();assertCount(0);
  for(const item of queue.getAll())queue.setSelected(item.id,true);ui.updateDownloadSummary();assertCount(3);
  await document.querySelector('#dedupStart').onclick();
  // Existing-task recovery can replace candidates directly, without reset().
  queue.replace([{id:'new',url:'https://example.test/new',selected:true,order:0,format:'PNG',candidates:[]}]);ui.resetFilters();ui.render();await new Promise(r=>setTimeout(r,1));assertCount(1);assert.match(document.querySelector('#dedupStatus').textContent,/候选 1 · 已校验 0/);assert.match(document.querySelector('#dedupStatus').textContent,/尚未校验/);assert.match(document.querySelector('#similarStatus').textContent,/已检查 0/);assert.match(document.querySelector('#similarStatus').textContent,/尚未检查/);
  await document.querySelector('#dedupStart').onclick();await new Promise(r=>setTimeout(r,1));assertCount(1);assert.match(document.querySelector('#dedupStatus').textContent,/已校验 1/);
 }finally{globalThis.window=previous.window;globalThis.document=previous.document;globalThis.requestAnimationFrame=previous.raf;}
});
