const crypto=require('node:crypto'),sharp=require('sharp');

// Preview orchestration only: original bytes and disk ownership remain in
// GalleryTaskService/ContentCache; their existing Session transport owns requests.
class BrowserPreview {
  constructor({network,gallery,notify=()=>{}}){
    this.network=network;this.gallery=gallery;this.notify=notify;
    this.entries=new Map();this.memory=new Map();this.memoryBytes=0;this.failures=new Map();
    this.inflight=new Map();this.originals=new Map();this.controllers=new Set();this.fetching=0;this.paused=0;this.cacheIds=new Set();
    this.registration=Promise.resolve();
    this.scope=null;
  }
  async pause({abort=true}={}){this.paused++;if(abort)for(const controller of this.controllers)controller.abort();await Promise.allSettled([...this.inflight.values()]);}
  resume(){this.paused=Math.max(0,this.paused-1);}
  enqueue(action){const operation=this.registration.catch(()=>{}).then(action);this.registration=operation;return operation;}
  clear(){return this.enqueue(()=>this.clearNow());}
  async clearNow(){
    await this.pause();
    try{this.scope=null;this.entries.clear();this.memory.clear();this.memoryBytes=0;this.failures.clear();
      for(const id of this.cacheIds)await this.gallery.releasePreviewCache(id);this.cacheIds.clear();
    }finally{this.resume();}
  }
  register(galleryUrl,items){return this.enqueue(()=>this.registerNow(galleryUrl,items));}
  async registerNow(galleryUrl,items){
    const context=this.network.forSource(galleryUrl);
    const normalized=items.map(item=>({url:item.url,sourcePage:item.sourcePage||galleryUrl}));
    try{if(context)for(const item of normalized)this.network.validContext(context,item.sourcePage);}catch(error){await this.clearNow();throw error;}
    const fingerprint=await this.gallery.cacheContext(galleryUrl,context);
    const same=this.scope&&new URL(this.scope.galleryUrl).origin===new URL(galleryUrl).origin&&this.scope.fingerprint===fingerprint;
    if(!same)await this.clearNow();
    const retarget=same&&this.scope.galleryUrl!==galleryUrl;if(retarget)await this.pause();
    const previous=new Map([...this.entries].map(([token,item])=>[JSON.stringify([item.url,item.sourcePage]),{token,item}]));
    let cacheId;try{cacheId=await this.gallery.candidateCache(galleryUrl,normalized,{preview:true,extend:!!same,reuseId:previous.values().next().value?.item.cacheId});}finally{if(retarget)this.resume();}this.cacheIds.add(cacheId);this.gallery.previewPins.add(cacheId);
    const retained=new Set();
    const sources=normalized.map(item=>{
      const old=previous.get(JSON.stringify([item.url,item.sourcePage])),token=old?.token||crypto.randomUUID();retained.add(token);this.entries.set(token,old?Object.assign(old.item,{cacheId,galleryUrl,context}):{...item,context,fingerprint,galleryUrl,cacheId});
      return {...item,previewUrl:`tuxia-preview://image/${token}`};
    });
    for(const token of this.entries.keys())if(!retained.has(token)){this.entries.delete(token);this.failures.delete(token);for(const size of ['small','large']){const key=token+':'+size,bytes=this.memory.get(key);if(bytes){this.memoryBytes-=bytes.length;this.memory.delete(key);}}}
    this.scope={galleryUrl,fingerprint};return {browserSession:!!context,cachedPreviews:true,sources};
  }
  async cachedOriginal(url,sourcePage) {
    const item=[...this.entries.values()].find(i=>i.url===url&&i.sourcePage===sourcePage);
    if(!item)return null;
    if(await this.gallery.cacheContext(item.galleryUrl,item.context)!==item.fingerprint)throw Object.assign(new Error('会话已变化，请重新采集'),{code:'browser-verification'});
    const pending=this.originals.get(JSON.stringify([item.cacheId,url,sourcePage]));
    if(pending)await pending.catch(()=>{});
    const cache=await this.gallery.cacheFor(item.cacheId,item.galleryUrl,null,'probe');
    const cached=cache?await cache.lookup(url,sourcePage):null;
    if(cached)this.gallery.observe({event:'cache-hit',stage:'probe',url,sourcePage});
    return cached;
  }
  async image(token,size){
    if(!['small','large'].includes(size))throw new Error('无效预览尺寸');
    const item=this.entries.get(token);if(!item)throw new Error('预览已过期，请重新采集');
    const fingerprint=await this.gallery.cacheContext(item.galleryUrl,item.context);
    if(fingerprint!==item.fingerprint)throw Object.assign(new Error('会话已变化，请在浏览器确认后重新采集'),{code:'browser-verification'});
    const key=token+':'+size;
    const failed=this.failures.get(token);if(failed&&failed.until>Date.now())throw failed.error;
    if(this.memory.has(key)){const value=this.memory.get(key);this.memory.delete(key);this.memory.set(key,value);return value;}
    if(this.inflight.has(key))return this.inflight.get(key);
    const operation=(async()=>{
      while(this.fetching>=2){if(this.paused)throw Object.assign(new Error('预览已暂停'),{code:'preview-busy'});await new Promise(r=>setTimeout(r,25));}
      if(this.entries.get(token)!==item)throw new Error('预览已过期');
      this.fetching++;const controller=new AbortController();this.controllers.add(controller);
      try{
        const originalKey=JSON.stringify([item.cacheId,item.url,item.sourcePage]);
        let promise=this.originals.get(originalKey);
        if(!promise){promise=(async()=>{
          try{return await this.gallery.previewOriginal(item.cacheId,item.galleryUrl,item,{fetch:!this.paused,signal:controller.signal});}
          catch(error){
            if(error.code!=='ENOENT'||this.paused)throw error;
            const old=item.cacheId,items=[...this.entries.values()].filter(i=>i.galleryUrl===item.galleryUrl);
            const replacement=await this.gallery.candidateCache(item.galleryUrl,items,{preview:true});
            this.gallery.previewPins.delete(old);this.cacheIds.delete(old);this.gallery.previewPins.add(replacement);this.cacheIds.add(replacement);
            for(const entry of items)if(entry.cacheId===old)entry.cacheId=replacement;
            return this.gallery.previewOriginal(item.cacheId,item.galleryUrl,item,{fetch:true,signal:controller.signal});
          }
        })();this.originals.set(originalKey,promise);promise.finally(()=>{if(this.originals.get(originalKey)===promise)this.originals.delete(originalKey);}).catch(()=>{});}
        const original=await promise;
        if(!original)throw new Error('预览缓存不可用');
        if(this.entries.get(token)!==item||await this.gallery.cacheContext(item.galleryUrl,item.context)!==fingerprint)throw Object.assign(new Error('预览会话已变化'),{code:'browser-verification'});
        const bytes=await sharp(original.file,{failOn:'error',limitInputPixels:100000000}).rotate().resize(size==='large'?2560:480,size==='large'?2560:480,{fit:'inside',withoutEnlargement:true}).jpeg({quality:size==='large'?90:80}).toBuffer();
        if(this.entries.get(token)!==item||await this.gallery.cacheContext(item.galleryUrl,item.context)!==fingerprint)throw Object.assign(new Error('预览会话已变化'),{code:'browser-verification'});
        while(this.memoryBytes+bytes.length>24*1024*1024&&this.memory.size){const oldest=this.memory.keys().next().value;this.memoryBytes-=this.memory.get(oldest).length;this.memory.delete(oldest);}
        if(bytes.length<=24*1024*1024){this.memory.set(key,bytes);this.memoryBytes+=bytes.length;}
        return bytes;
      }finally{this.controllers.delete(controller);this.fetching--;}
    })();
    this.inflight.set(key,operation);
    try{return await operation;}catch(error){
      // Re-rendering selection/filter controls is not a user retry. Avoid a new
      // failing remote preview on every render; new collection/session clears it.
      if(error.name!=='AbortError'&&!['rate-limited','preview-busy','browser-verification'].includes(error.code))this.failures.set(token,{error,until:Date.now()+30000});
      this.notify({previewUrl:'tuxia-preview://image/'+token,url:item.url,sourcePage:item.sourcePage,code:error.code||'preview-failed',message:error.code==='rate-limited'?'网站限流，预览已暂停':error.code==='browser-verification'?'网站需要重新验证，请在浏览器确认':'预览暂不可用',retryAt:error.retryAt||null});throw error;
    }finally{this.inflight.delete(key);}
  }
  async response(request){
    try{
      const url=new URL(request.url);if(url.hostname!=='image'||!/^\/[0-9a-f-]{36}$/.test(url.pathname))throw new Error('无效预览');
      const bytes=await this.image(url.pathname.slice(1),url.searchParams.get('size')||'small');
      return new Response(bytes,{headers:{'Content-Type':'image/jpeg','Cache-Control':'no-store'}});
    }catch(error){let token;try{token=new URL(request.url).pathname.slice(1);}catch{}const item=this.entries.get(token);if(item)this.notify({previewUrl:'tuxia-preview://image/'+token,url:item.url,sourcePage:item.sourcePage,code:error.code||'preview-failed',message:error.code==='browser-verification'?'网站需要重新验证，请在浏览器确认':error.code==='rate-limited'?'网站限流，预览已暂停':'预览暂不可用',retryAt:error.retryAt||null});return new Response(error.code==='browser-verification'?'请重新验证':error.code==='rate-limited'?'网站限流':'预览不可用',{status:error.code==='browser-verification'?401:error.code==='rate-limited'?429:503,headers:{'Content-Type':'text/plain;charset=utf-8','Cache-Control':'no-store'}});}
  }
}
module.exports={BrowserPreview};
