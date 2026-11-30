import { groupExactContent } from './content-dedup.js';

export function createContentDedupUI(queue, ui, getSource) {
  const host=document.createElement('div'); host.className='filter-group'; host.id='contentDedup';
  host.innerHTML='<strong>精确内容去重</strong> <button class="btn ghost compact" id="dedupStart">校验并去重</button> <button class="btn ghost compact" id="dedupCancel">取消校验</button> <button class="btn ghost compact" id="dedupKeepAll">保留全部重复项</button> <button class="btn ghost compact" id="dedupRestore">恢复原始选择</button> <span id="dedupStatus">尚未校验</span><details><summary>查看重复图片</summary><div id="dedupGroups"></div></details>';
  document.querySelector('#pixelFilter').after(host);
  let hashes=new Map(), snapshot=new Map(), overrides=new Map(), cacheId=null, active=false, resetting=false, generation=0, state='尚未校验';
  const status=host.querySelector('#dedupStatus'), groups=host.querySelector('#dedupGroups');
  host.querySelector('details').style.cssText='flex-basis:100%;min-width:0;max-width:100%';
  let currentGroups={groups:[],duplicateCount:0}, resetPromise=null;
  function refreshSummary() {
    const items=queue.getAll(),records=items.map(item=>hashes.get(item.id)).filter((record,index)=>record?.url===items[index].url);
    const checked=records.filter(h=>h.valid).length,failed=records.filter(h=>!h.valid).length;
    status.textContent=`候选 ${items.length} · 已校验 ${checked} · 正在校验 ${active?Math.max(0,snapshot.size-records.length):0} · 重复组 ${currentGroups.groups.length} · 重复 ${currentGroups.duplicateCount} · 失败 ${failed} · 未校验 ${Math.max(0,items.length-records.length)} · 已选 ${ui.getDownloadSelection().length} · ${state}`;
    for(const input of groups.querySelectorAll('input[data-duplicate-id]')) input.checked=Boolean(queue.getById(input.dataset.duplicateId)?.selected);
    host.querySelector('#dedupStart').disabled=active||resetting||ui.isBusy();
    host.querySelector('#dedupRestore').disabled=resetting;
    host.querySelector('#dedupKeepAll').disabled=resetting;
  }
  ui.onSelectionSummary?.(refreshSummary);
  window.tuxiaDesktop?.onDownloadProgress?.(progress=>{
    if(progress.state==='content-limit'){ui.blockRateLimitedImages(progress.rateLimitHost,progress.retryAt);return;}
    if(!active||progress.state!=='content-check')return;
    status.textContent=`候选 ${queue.getAll().length} · 已校验 ${progress.verified} · 正在校验 ${progress.total-progress.completed} · 失败 ${progress.failed} · 已选 ${ui.getDownloadSelection().length} · 校验 ${progress.completed}/${progress.total}`;
  });
  queue.onManualSelect=item=>{if(snapshot.has(item.id)) overrides.set(item.id,item.selected);};
  queue.beforeRender=eligible=>{
    // Resuming an existing task replaces the candidate queue without starting
    // a new collection. Old snapshot IDs must not survive that transition.
    if(!active&&snapshot.size&&!queue.getAll().some(item=>snapshot.has(item.id))){
      hashes.clear();snapshot.clear();overrides.clear();state='尚未校验';
    }
    const result=groupExactContent(queue.getAll().filter(item=>snapshot.get(item.id)),hashes,eligible);
    currentGroups=result;
    const excluded=new Set(result.groups.flatMap(g=>g.ids.slice(1)));
    for(const item of queue.getAll()) item.contentDuplicateLabel='';
    for(const group of result.groups) for(const id of group.ids) queue.getById(id).contentDuplicateLabel=`精确重复 · 默认保留 #${queue.getById(group.representative).order+1}`;
    for(const item of queue.getAll()) if(snapshot.has(item.id)) {
      const record=hashes.get(item.id);
      if(record?.url!==item.url) { item.selected=overrides.has(item.id)?overrides.get(item.id):snapshot.get(item.id);continue; }
      item.selected=overrides.has(item.id)?overrides.get(item.id):snapshot.get(item.id)&&!excluded.has(item.id);
    }
    groups.replaceChildren();
    for(const group of result.groups) {
      const row=document.createElement('div');
      row.style.cssText='display:flex;align-items:center;flex-wrap:wrap;gap:8px;max-width:100%';
      row.append(document.createTextNode(`重复组 · 默认保留 #${queue.getById(group.representative).order+1} `));
      for(const id of group.ids) {
        const item=queue.getById(id),label=document.createElement('label'),input=document.createElement('input');
        input.type='checkbox';input.checked=item.selected;input.dataset.duplicateId=id;
        input.onchange=()=>{overrides.set(id,input.checked);queue.setSelected(id,input.checked);ui.render({preserveScroll:true});};
        const image=document.createElement('img'),source=ui.imageSource(item.url,item.sourcePage);if(source)image.src=source;
        image.style.cssText='width:80px;height:80px;object-fit:contain;cursor:zoom-in';image.alt=`重复候选 #${item.order+1}`;image.onclick=()=>ui.openPreview(item.id);
        label.append(input,document.createTextNode(`#${item.order+1} `));row.append(image,label);
      }
      groups.append(row);
    }
    refreshSummary();
  };
  const discard=async()=>{const id=cacheId;cacheId=null;if(id) await window.tuxiaDesktop.discardGalleryCache(id);};
  function reset() {
    if(resetPromise)return resetPromise;
    resetting=true;refreshSummary();
    resetPromise=(async()=>{
    try {
      generation++;if(active) await window.tuxiaDesktop.cancelGalleryCache();
      for(const item of queue.getAll()) if(snapshot.has(item.id)) item.selected=snapshot.get(item.id);
      await discard(); hashes.clear();snapshot.clear();overrides.clear();state='尚未校验';active=false;
    } finally { resetting=false;resetPromise=null;refreshSummary(); }
    })();
    return resetPromise;
  }
  host.querySelector('#dedupStart').onclick=async()=>{
    if(active||resetting||ui.isBusy())return;
    const items=ui.getEligibleCandidates().filter(item=>snapshot.get(item.id) || item.selected);
    if(!items.length)return;
    if(!snapshot.size) snapshot=new Map(queue.getAll().map(item=>[item.id,item.selected]));
    const requests=items.map(item=>({id:item.id,url:item.url,sourcePage:item.sourcePage||getSource()}));
    const token=++generation; active=true;state='校验中';ui.setBusy(true);ui.render();
    try{
      const result=await window.tuxiaDesktop.prepareGalleryCache({galleryUrl:getSource(),items:requests.map(({url,sourcePage})=>({url,sourcePage})),cacheId});
      if(token!==generation){if(result.cacheId)await window.tuxiaDesktop.discardGalleryCache(result.cacheId);return;}
      if(!result.ok)throw new Error(result.error?.message||'内容校验失败');
      cacheId=result.cacheId;
      result.results.forEach((record,index)=>hashes.set(requests[index].id,{...record,valid:record.ok===true&&record.url===requests[index].url,url:requests[index].url}));
      state=result.cancelled?'已取消，已校验内容保留':result.results.some(r=>r.code==='browser-verification')?'网站需要验证，校验已暂停':result.results.some(r=>r.code==='rate-limited')?'网站限流，校验已暂停':'校验完成';
    }catch(error){state=error.message;}finally{if(token===generation){active=false;ui.setBusy(false);ui.render();}}
  };
  host.querySelector('#dedupCancel').onclick=()=>window.tuxiaDesktop.cancelGalleryCache();
  host.querySelector('#dedupKeepAll').onclick=()=>{for(const item of queue.getAll())if(snapshot.get(item.id))overrides.set(item.id,true);ui.render();};
  host.querySelector('#dedupRestore').onclick=async()=>{await reset();ui.render();};
  return {reset,getCacheId:()=>cacheId, setCacheId:id=>{cacheId=id;}, transferred:()=>{cacheId=null;},isActive:()=>active};
}
