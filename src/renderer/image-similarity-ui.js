import {groupSimilarImages,hashDistance,SIMILARITY_LEVELS} from './image-similarity.js';
export function createSimilarityUI(queue,ui,cache,getSource){
 const host=document.createElement('div');host.id='imageSimilarity';host.className='filter-group';
 host.innerHTML='<strong>相似图片</strong> <button id="similarStart" class="btn ghost compact">检查相似图片</button> <select id="similarLevel" aria-label="识别灵敏度"><option value="strict">严格</option><option value="standard" selected>标准</option><option value="loose">宽松</option></select> <button id="similarCancel" class="btn ghost compact">取消检查</button> <span id="similarStatus">仅提示，不自动改变选择</span><details><summary>查看相似组</summary><div id="similarGroups"></div></details>';
 document.querySelector('#contentDedup').after(host);
 let features=new Map(),active=false,generation=0,state='尚未检查',failed=0;
 const status=host.querySelector('#similarStatus'),groups=host.querySelector('#similarGroups');
 host.querySelector('details').style.cssText='flex-basis:100%;min-width:0;max-width:100%';
 const signature=()=>JSON.stringify(queue.getAll().map(i=>[i.id,i.url,i.sourcePage]));
 let checkedSignature=null;
 let currentGroups=[];
 function refreshSummary(){
  const items=queue.getAll(),limit=SIMILARITY_LEVELS[host.querySelector('#similarLevel').value];
  status.textContent=`候选 ${items.length} · 已检查 ${features.size} · 正在检查 ${active?Math.max(0,items.length-features.size):0} · 相似组 ${currentGroups.length} · 涉及 ${currentGroups.reduce((n,g)=>n+g.length,0)} · 失败 ${failed} · 已选 ${ui.getDownloadSelection().length} · ${state} · 距离阈值 p≤${limit.p}/d≤${limit.d}/灰度≤${limit.r}（不是概率）`;
  for(const input of groups.querySelectorAll('input[data-similar-id]'))input.checked=Boolean(queue.getById(input.dataset.similarId)?.selected);
 }
 ui.onSelectionSummary?.(refreshSummary);
 async function render(){
  const token=++generation;
  if(checkedSignature!==signature()){features.clear();failed=0;state='尚未检查';currentGroups=[];checkedSignature=signature();}
  const items=queue.getAll(),level=host.querySelector('#similarLevel').value;
  const result=await groupSimilarImages(items,features,level,()=>token!==generation);
  if(token!==generation)return;
  currentGroups=result;
  groups.replaceChildren();
  for(const group of result){
   const row=document.createElement('div');row.style.cssText='display:flex;flex-wrap:wrap;gap:12px;margin:12px 0';
   const all=document.createElement('button');all.className='btn ghost compact';all.textContent='本组全部保留';all.onclick=()=>{for(const item of group)queue.setSelected(item.id,true);ui.render();render();};row.append(all);
   for(const item of group){
    const box=document.createElement('div');box.style.width='160px';
    const image=document.createElement('img');const source=ui.imageSource(item.url,item.sourcePage);if(source)image.src=source;image.style.cssText='width:160px;height:120px;object-fit:contain;cursor:zoom-in';image.alt=`候选 #${item.order+1}`;
    image.onclick=()=>{
     const dialog=document.createElement('dialog'),large=document.createElement('img'),close=document.createElement('button');const src=ui.imageSource(item.url,item.sourcePage,'large');if(src)large.src=src;large.style.cssText='max-width:85vw;max-height:80vh;object-fit:contain';close.textContent='关闭';close.onclick=()=>{dialog.close();dialog.remove();};dialog.append(large,close);document.body.append(dialog);dialog.showModal();dialog.oncancel=()=>dialog.remove();
    };
    const label=document.createElement('label'),input=document.createElement('input');input.type='checkbox';input.checked=item.selected;input.dataset.similarId=item.id;input.onchange=()=>{queue.setSelected(item.id,input.checked);ui.render();render();};
    const f=features.get(item.id),base=features.get(group[0].id);
    label.append(input,document.createTextNode(`#${item.order+1} · ${f.width}×${f.height} · pHash距离 ${hashDistance(f.phash,base.phash)}`));box.append(image,label);row.append(box);
   }groups.append(row);
  }
  refreshSummary();
 }
 const prior=queue.beforeRender;queue.beforeRender=eligible=>{prior?.(eligible);if(!active)render();};
 window.tuxiaDesktop.onDownloadProgress(progress=>{if(active&&progress.state==='content-check')status.textContent=`正在检查 ${progress.completed}/${progress.total} · 已校验 ${progress.verified} · 失败 ${progress.failed}`;});
 host.querySelector('#similarStart').onclick=async()=>{
  if(active||ui.isBusy())return;
  const items=ui.getEligibleCandidates().map(i=>({id:i.id,url:i.url,sourcePage:i.sourcePage||getSource()}));if(!items.length)return;
  active=true;ui.setBusy(true);state='检查中';checkedSignature=signature();const original=checkedSignature;failed=0;
  try{
   const result=await window.tuxiaDesktop.prepareGalleryCache({galleryUrl:getSource(),items:items.map(({url,sourcePage})=>({url,sourcePage})),cacheId:cache.getCacheId(),similarity:true});
   if(!result.ok)throw new Error(result.error?.message||'相似检查失败');cache.setCacheId(result.cacheId);
   if(original!==signature()){features.clear();state='候选已变化，请重新检查';return;}
   features.clear();result.results.forEach((r,i)=>{if(r.ok&&r.features?.phash)features.set(items[i].id,{...r.features,url:items[i].url,width:r.width,height:r.height});else failed++;});
   state=result.cancelled?'已取消，选择保持不变':result.results.some(r=>r.code==='rate-limited')?'网站限流，检查已暂停':'检查完成';
  }catch(error){state=error.message;}finally{active=false;ui.setBusy(false);await render();}
 };
 host.querySelector('#similarLevel').onchange=render;
 host.querySelector('#similarCancel').onclick=()=>{generation++;window.tuxiaDesktop.cancelGalleryCache();};
 return{
  preserveCandidates:items=>{
   if(active||checkedSignature!==signature())return;
   const next=new Map(items.map(i=>[i.id,i]));
   if(!queue.getAll().every(old=>{const item=next.get(old.id);return item&&item.url===old.url&&item.sourcePage===old.sourcePage;}))return;
   const added=items.length-queue.getAll().length;
   checkedSignature=JSON.stringify([...items].sort((a,b)=>a.order-b.order).map(i=>[i.id,i.url,i.sourcePage]));
   if(added>0&&features.size)state='已保留已有检查，新增图片尚未检查';
  },
  reset:()=>{generation++;features.clear();currentGroups=[];failed=0;state='尚未检查';checkedSignature=null;groups.replaceChildren();refreshSummary();}
 };
}
