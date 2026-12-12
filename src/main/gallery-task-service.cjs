const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { ContentCache } = require('./content-cache.cjs');
const { imageFeatures } = require('./image-similarity.cjs');
const { DownloadManager } = require('./download-manager.cjs');
const { validateImageFile, sameValidation } = require('./comic-downloader.cjs');

const TASK_NAME = '.tuxia-gallery-task.json';
const fileFor = (directory) => path.join(directory, TASK_NAME);
const extraFileFor = (directory, id) => path.join(directory, `.tuxia-gallery-task-${id}.json`);
const numberedFile = (name, number) => typeof name === 'string'
  && new RegExp(`^${String(number).padStart(3, '0')}\\.(?:jpe?g|png|webp|gif|bmp|tiff?|avif|svg|ico)$`, 'i').test(name);
async function decodeIco(bytes) {
  if (bytes.length < 22 || bytes.readUInt16LE(0) !== 0 || bytes.readUInt16LE(2) !== 1 || bytes.readUInt16LE(4) < 1) throw new Error('无效ICO图片');
  const count = bytes.readUInt16LE(4);
  if (count > 256 || 6 + count * 16 > bytes.length) throw new Error('ICO目录无效');
  let best = null;
  for (let i = 0; i < count; i++) {
    const pos = 6 + i * 16, length = bytes.readUInt32LE(pos + 8), offset = bytes.readUInt32LE(pos + 12);
    if (!length || offset < 6 + count * 16 || offset + length > bytes.length) throw new Error('ICO图像数据不完整');
    const frame = bytes.subarray(offset, offset + length);
    if (!frame.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) throw new Error('暂不支持非PNG编码的ICO图像');
    const meta = await sharp(frame, { failOn: 'error' }).metadata();
    await sharp(frame, { failOn: 'error' }).stats();
    if (!meta.width || !meta.height) throw new Error('ICO图片尺寸无效');
    if (!best || meta.width * meta.height > best.width * best.height) best = { width: meta.width, height: meta.height, frame };
  }
  return best;
}
async function galleryActualExtension(file) {
  const bytes = await fs.readFile(file);
  if (bytes.length >= 4 && bytes.readUInt16LE(0) === 0 && bytes.readUInt16LE(2) === 1) { await decodeIco(bytes); return 'ico'; }
  const meta = await sharp(bytes, { failOn: 'error', animated: true }).metadata();
  const format = meta.format === 'jpeg' ? 'jpg' : meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : meta.format;
  if (!['jpg','png','webp','gif','bmp','tiff','avif','svg'].includes(format) || !meta.width || !meta.height) throw new Error('图片格式无法识别');
  return format;
}
async function validateGalleryFile(file) {
  const extension = path.extname(file).toLowerCase();
  if (extension === '.avif') {
    const stat = await fs.lstat(file); if (!stat.isFile() || !stat.size) throw new Error('图片不是普通文件或内容为空');
    const bytes = await fs.readFile(file), meta = await sharp(bytes, { failOn: 'error', animated: true }).metadata();
    if (meta.format !== 'heif' || meta.compression !== 'av1' || !meta.width || !meta.height) throw new Error('文件扩展名与实际格式不符');
    await sharp(bytes, { failOn: 'error', animated: true }).stats();
    return { ok: true, bytes: stat.size, format: 'avif', width: meta.width, height: meta.height, pages: meta.pages ?? 1, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
  }
  if (extension !== '.ico') return validateImageFile(file);
  const stat = await fs.lstat(file);
  if (!stat.isFile() || !stat.size) throw new Error('图片不是普通文件或内容为空');
  const bytes = await fs.readFile(file), decoded = await decodeIco(bytes);
  return { ok: true, bytes: stat.size, format: 'ico', width: decoded.width, height: decoded.height, pages: 1, sha256: crypto.createHash('sha256').update(bytes).digest('hex') };
}
const ensureHttp = (value) => {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('相册任务包含无效网址');
  return url.href;
};

class GalleryTaskService {
  constructor(options = {}) {
    this.fs = options.fs ?? fs;
    this.managerFactory = options.managerFactory ?? ((onProgress, _url, resolveCached) => new DownloadManager({
      concurrency: 1, maxAttempts: 3, stopOnRateLimit: true, onProgress, detectActualExtension: galleryActualExtension, resolveCached
    }));
    this.validate = options.validate ?? validateGalleryFile;
    this.onProgress = options.onProgress ?? (() => {});
    this.running = false;
    this.pauseRequested = false;
    this.cancelRequested = false;
    this.task = null;
    this.lastTaskId = null;
    this.writeChain = Promise.resolve();
    this.thumbnailTasks = new Set();
    this.rateLimitPath = options.rateLimitPath || null;
    this.liveRateLimits = new Map();
    this.rateLimitWrites = Promise.resolve();
    this.cacheRoot = options.cacheRoot || null;
    this.cacheContext = options.cacheContext || (async () => 'node-default');
    this.networkFor = options.networkFor || (() => null);
    this.pendingCaches = new Map();
    this.candidateCacheIds = new Set();
    this.previewPins = new Set();
    this.cacheRegistration = Promise.resolve();
    this.cacheBusy = false;
    this.observe = options.observe || (() => {});
  }

  cacheSignature(galleryUrl, items) {
    const candidates = items.map(item => [item.url, item.sourcePage || galleryUrl]).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    return crypto.createHash('sha256').update(JSON.stringify([galleryUrl, candidates])).digest('hex');
  }

  async cacheFor(id, galleryUrl, taskId = null, stage = 'content-check') {
    if (!this.cacheRoot || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id || '')) return null;
    const root = path.join(this.cacheRoot, id);
    const manifest = JSON.parse(await fs.readFile(path.join(root, 'owner.json'), 'utf8'));
    if (manifest.owner !== 'tuxia-content-cache-v1' || manifest.id !== id || manifest.galleryUrl !== galleryUrl) return null;
    if (taskId && manifest.taskId !== taskId) return null;
    if (manifest.context !== await this.cacheContext(galleryUrl,manifest.network)) return null;
    const manager = this.managerFactory(() => {}, galleryUrl, null, manifest.network, stage);
    return new ContentCache(root, { fetchImpl: manager.fetch, observe:event=>this.observe({...event,stage}), rateLimits: () => this.rateLimits(), setRateLimit: (host, until) => this.setRateLimit(host, until) });
  }

  async candidateCache(galleryUrl, items, {create=true,preview=false,extend=false,reuseId=null}={}) {
    if(!this.cacheRoot)return null;
    const operation=this.cacheRegistration.catch(()=>{}).then(async()=>{
      const normalized=items.map(item=>({url:ensureHttp(item.url),sourcePage:ensureHttp(item.sourcePage||galleryUrl)}));
      const matches=(owner)=>normalized.every(item=>(owner.items||[]).some(old=>old.url===item.url&&old.sourcePage===item.sourcePage));
      for(const id of new Set([...this.pendingCaches.values(),...this.candidateCacheIds])) {
        try {const owner=JSON.parse(await fs.readFile(path.join(this.cacheRoot,id,'owner.json'),'utf8'));
          const expandable=preview&&extend&&owner.kind==='preview-candidates';
          const retarget=expandable&&id===reuseId&&new URL(owner.galleryUrl).origin===new URL(galleryUrl).origin&&owner.context===await this.cacheContext(galleryUrl,this.networkFor(galleryUrl));
          if(!owner.taskId&&(owner.galleryUrl===galleryUrl||retarget)&&(matches(owner)||expandable)&&(!create||preview||owner.kind==='preview-candidates')&&await this.cacheFor(id,owner.galleryUrl)) {
            if(preview&&(owner.galleryUrl!==galleryUrl||owner.kind!=='preview-candidates'||!matches(owner))){owner.kind='preview-candidates';owner.galleryUrl=galleryUrl;owner.network=this.networkFor(galleryUrl);owner.items=[...new Map([...(owner.items||[]),...normalized].map(item=>[JSON.stringify([item.url,item.sourcePage]),item])).values()];owner.signature=this.cacheSignature(galleryUrl,owner.items);const file=path.join(this.cacheRoot,id,'owner.json'),tmp=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(tmp,JSON.stringify(owner),{flag:'wx'});await fs.rename(tmp,file);}
            this.pendingCaches.set(this.cacheSignature(galleryUrl,items),id);return id;
          }
        }catch{}
      }
      if(!create)return null;
      const id=crypto.randomUUID(),root=path.join(this.cacheRoot,id),network=this.networkFor(galleryUrl);
      await fs.mkdir(root,{recursive:true});
      await fs.writeFile(path.join(root,'owner.json'),JSON.stringify({owner:'tuxia-content-cache-v1',kind:preview?'preview-candidates':'content-check',id,galleryUrl,signature:this.cacheSignature(galleryUrl,normalized),items:normalized,network,createdAt:Date.now(),context:await this.cacheContext(galleryUrl,network)}),{flag:'wx'});
      this.candidateCacheIds.add(id);this.pendingCaches.set(this.cacheSignature(galleryUrl,normalized),id);return id;
    });
    this.cacheRegistration=operation;return operation;
  }

  async previewOriginal(cacheId,galleryUrl,item,{fetch=true,signal}={}) {
    const root=path.join(this.cacheRoot,cacheId),owner=JSON.parse(await fs.readFile(path.join(root,'owner.json'),'utf8'));
    if(!(owner.items||[]).some(old=>old.url===item.url&&old.sourcePage===item.sourcePage))throw new Error('预览图片不属于当前采集队列');
    const cache=await this.cacheFor(cacheId,galleryUrl,null,'preview');if(!cache)throw Object.assign(new Error('预览会话已变化，请重新采集'),{code:'browser-verification'});
    const cached=await cache.lookup(item.url,item.sourcePage);if(cached){this.observe({event:'cache-hit',stage:'preview',url:item.url,sourcePage:item.sourcePage});return cached;}
    if(!fetch||this.running)throw Object.assign(new Error('预览暂不可用，请等待当前操作完成'),{code:'preview-busy'});
    if(signal?.aborted)throw Object.assign(new Error('预览已取消'),{name:'AbortError'});
    const abort=()=>cache.cancel();signal?.addEventListener('abort',abort,{once:true});
    try {const result=await cache.get(item.url,item.sourcePage,{signal});if(!result.ok)throw Object.assign(new Error('网站限流，预览已暂停'),{code:result.code,retryAt:result.retryAt});return await cache.lookup(item.url,item.sourcePage);}
    finally {signal?.removeEventListener('abort',abort);}
  }

  async attachResumeCache(task) {
    if(task.cacheId||task.network)return;
    const items=task.rows.map(row=>({url:row.url,sourcePage:row.sourcePage||task.galleryUrl}));
    const id=await this.candidateCache(task.galleryUrl,items,{create:false});if(!id)return;
    const file=path.join(this.cacheRoot,id,'owner.json'),owner=JSON.parse(await fs.readFile(file,'utf8'));
    // Adopting public bytes must never change the original task's Session.
    if(owner.taskId||owner.network||!(['node-default','node-global-fetch-v1'].includes(owner.context)||/^public-session-fetch-v1:[a-f0-9]{64}$/.test(owner.context))||!await this.cacheFor(id,task.galleryUrl))return;
    if(!items.every(item=>(owner.items||[]).some(old=>old.url===item.url&&old.sourcePage===item.sourcePage)))return;
    owner.taskId=task.id;await fs.writeFile(file+'.tmp',JSON.stringify(owner));await fs.rename(file+'.tmp',file);
    task.cacheId=id;task.contentDecision={cacheId:id,candidates:owner.items,checks:owner.checks||[],selected:items};
    await this.save(task);
  }

  async prepareCache({ galleryUrl, items, cacheId = null, similarity = false }) {
    if (!this.cacheRoot || this.running || this.cacheBusy) throw new Error('当前无法进行原图内容校验');
    galleryUrl = ensureHttp(galleryUrl);
    if (!Array.isArray(items) || !items.length || items.length > 10000) throw new Error('图片清单无效');
    items = items.map(item => ({ url: ensureHttp(item.url), sourcePage: ensureHttp(item.sourcePage || galleryUrl) }));
    const signature = this.cacheSignature(galleryUrl, items);
    const implicit = !cacheId;
    this.cacheBusy = true; this.cacheCancelled = false;
    try {
      const id = cacheId || await this.candidateCache(galleryUrl,items);
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw new Error('缓存身份无效');
      const root = path.join(this.cacheRoot, id);
      {
        const manifest = JSON.parse(await fs.readFile(path.join(root, 'owner.json'), 'utf8'));
        if ((!similarity && manifest.signature !== signature && !((implicit||manifest.kind==='preview-candidates')&&items.every(item=>(manifest.items||[]).some(old=>old.url===item.url&&old.sourcePage===item.sourcePage)))) || manifest.taskId) throw new Error('缓存图片清单不一致或已归属正式任务');
        if(similarity){
          if(!await this.cacheFor(id,galleryUrl))throw new Error('缓存请求上下文已经变化');
          manifest.items=[...new Map([...(manifest.items||[]),...items].map(item=>[JSON.stringify([item.url,item.sourcePage]),item])).values()];
          manifest.signature=this.cacheSignature(galleryUrl,manifest.items);
          await fs.writeFile(`${path.join(root,'owner.json')}.tmp`,JSON.stringify(manifest));await fs.rename(`${path.join(root,'owner.json')}.tmp`,path.join(root,'owner.json'));
        }
      }
      for (const name of await fs.readdir(root)) {
        if (/^[0-9a-f]{64}-[0-9a-f-]{36}\.part$|^[0-9a-f]{64}\.json\.[0-9a-f-]{36}\.part$/i.test(name)) await fs.unlink(path.join(root,name));
      }
      const cache = await this.cacheFor(id, galleryUrl, null, similarity?'similarity':'content-check');
      if (!cache) throw new Error('缓存请求上下文已经变化，请创建新的校验任务');
      this.activeCache = cache;
      const results = [];
      for (const item of items) {
        if (this.cacheCancelled) break;
        try {
          const result = await cache.get(item.url, item.sourcePage);
          const { file, ...safe } = result;
          if(similarity && result.ok){
            const verified=await cache.lookup(item.url,item.sourcePage);
            if(!verified)throw new Error('原图缓存校验失败');
            const featureFile=path.join(root,`${verified.sha256}.features.json`);
            let features;
            try{features=JSON.parse(await fs.readFile(featureFile,'utf8'));if(features.version!==2||features.sha256!==verified.sha256||!Array.isArray(features.grid)||features.grid.length!==256||features.grid.some(v=>!Number.isFinite(v))||!/^[0-9a-f]{16}$/.test(features.phash||'')||!/^[0-9a-f]{16}$/.test(features.dhash||''))features=null;}catch{}
            if(!features){features={...await imageFeatures(await fs.readFile(verified.file)),sha256:verified.sha256};await fs.writeFile(`${featureFile}.tmp`,JSON.stringify(features));await fs.rename(`${featureFile}.tmp`,featureFile);}
            Object.assign(safe,{features});
          }
          results.push(safe);
          this.onProgress({state:'content-check',cacheId:id,completed:results.length,total:items.length,verified:results.filter(r=>r.ok).length,failed:results.filter(r=>!r.ok).length});
          if (result.code === 'rate-limited') { this.onProgress({state:'content-limit',rateLimitHost:new URL(item.url).host,retryAt:result.retryAt});break; }
          if (result.code === 'browser-verification') break;
        } catch (error) { results.push({ ok: false, code:error.code||null,error: error.code || error.name || 'cache-failed', message: String(error.message).replace(/https?:\/\/\S+/g, '[URL]').slice(0,160) });
          this.onProgress({state:'content-check',cacheId:id,completed:results.length,total:items.length,verified:results.filter(r=>r.ok).length,failed:results.filter(r=>!r.ok).length});
          if(error.code==='browser-verification')break; }
      }
      this.pendingCaches.set(signature, id);
      const ownerFile=path.join(root,'owner.json');
      const owner=JSON.parse(await fs.readFile(ownerFile,'utf8'));
      owner.checks=results;
      await fs.writeFile(`${ownerFile}.tmp`,JSON.stringify(owner));await fs.rename(`${ownerFile}.tmp`,ownerFile);
      return { ok: true, cacheId: id, results, cancelled: this.cacheCancelled };
    } finally { this.cacheBusy = false; this.activeCache = null; }
  }

  cancelCache() { this.cacheCancelled = true; this.activeCache?.cancel(); return { ok: true }; }

  async discardCache(id) {
    if(this.previewPins.has(id))return {ok:true,retainedForPreview:true};
    if (this.cacheBusy || !this.cacheRoot || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id || '')) return { ok:false };
    const root = path.join(this.cacheRoot,id);
    try { const owner=JSON.parse(await fs.readFile(path.join(root,'owner.json'),'utf8'));
      if(owner.owner!=='tuxia-content-cache-v1'||owner.id!==id||owner.taskId) return {ok:false};
      await fs.rm(root,{recursive:true});
      for(const [key,value] of this.pendingCaches) if(value===id) this.pendingCaches.delete(key);
      this.candidateCacheIds.delete(id);
      return {ok:true};
    } catch(error) { if(error.code==='ENOENT') return {ok:true}; throw error; }
  }

  async releasePreviewCache(id) {
    this.previewPins.delete(id);
    if(!this.cacheRoot||!/^[0-9a-f-]{36}$/.test(id||''))return;
    const root=path.join(this.cacheRoot,id);
    try{const owner=JSON.parse(await fs.readFile(path.join(root,'owner.json'),'utf8'));
      if(owner.owner==='tuxia-content-cache-v1'&&owner.id===id&&owner.retireWhenUnpinned&&['complete','cancelled'].includes(owner.taskEndState)){
        await fs.rm(root,{recursive:true});this.candidateCacheIds.delete(id);for(const [signature,value]of this.pendingCaches)if(value===id)this.pendingCaches.delete(signature);return;
      }
    }catch(error){if(error.code==='ENOENT')return;throw error;}
    await this.discardCache(id);
  }

  async expireCaches() {
    if(!this.cacheRoot) return;
    await fs.mkdir(this.cacheRoot,{recursive:true});
    for(const id of await fs.readdir(this.cacheRoot)) {
      if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) continue;
      try { const owner=JSON.parse(await fs.readFile(path.join(this.cacheRoot,id,'owner.json'),'utf8'));
        if(owner.owner==='tuxia-content-cache-v1'&&owner.id===id&&owner.retireWhenUnpinned&&['complete','cancelled'].includes(owner.taskEndState)&&!this.previewPins.has(id)){await this.releasePreviewCache(id);continue;}
        if(owner.owner==='tuxia-content-cache-v1'&&owner.id===id&&!owner.taskId)this.candidateCacheIds.add(id);
        if(!owner.taskId && Number.isFinite(owner.createdAt) && Date.now()-owner.createdAt>7*86400000) await this.discardCache(id);
      }catch { /* Unrecognized files are never removed. */ }
    }
  }

  async abandonCandidates() {
    this.cancelCache();
    for(let i=0;this.cacheBusy&&i<40;i++) await new Promise(resolve=>setTimeout(resolve,50));
    if(this.cacheBusy)return;
      for(const id of new Set([...this.pendingCaches.values(),...this.candidateCacheIds])) await this.discardCache(id);
  }

  async cleanCache(task) {
    if (!task.cacheId || !this.cacheRoot) return;
    try {
      const root = path.join(this.cacheRoot, task.cacheId);
      if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(task.cacheId)) return;
      const marker = JSON.parse(await fs.readFile(path.join(root, 'owner.json'), 'utf8'));
      if (marker.owner !== 'tuxia-content-cache-v1' || marker.id !== task.cacheId || marker.taskId !== task.id) return;
      if(this.previewPins.has(task.cacheId)&&task.status==='complete'){
        marker.retireWhenUnpinned=true;marker.taskEndState=task.status;const file=path.join(root,'owner.json'),temporary=file+'.'+crypto.randomUUID()+'.tmp';await fs.writeFile(temporary,JSON.stringify(marker),{flag:'wx'});await fs.rename(temporary,file);return;
      }
      await fs.rm(root, { recursive: true });
      this.candidateCacheIds.delete(task.cacheId);for(const [signature,value]of this.pendingCaches)if(value===task.cacheId)this.pendingCaches.delete(signature);
    } catch (error) { if (error.code !== 'ENOENT') task.cacheCleanupPending = true; }
  }

  async save(task) {
    const target = task._recordFile || fileFor(task.directory);
    this.writeChain = this.writeChain.catch(()=>{}).then(async () => {
      const temporary = `${target}.${crypto.randomUUID()}.tmp`;
      try {
        await this.fs.writeFile(temporary, JSON.stringify(task, null, 2));
        for(let attempt=0;;attempt++) {
          try{await this.fs.rename(temporary,target);break;}
          catch(error){if(!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt>=7)throw error;await new Promise(resolve=>setTimeout(resolve,50*(attempt+1)));}
        }
      }finally{await this.fs.unlink(temporary).catch(()=>{});}
    });
    await this.writeChain;
  }

  async readFile(directory, filename) {
    let task;
    try { task = JSON.parse(await this.fs.readFile(filename, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw new Error(`相册任务文件无法读取：${error.message}`); }
    if (task.version !== 1 || task.directory !== directory || !Array.isArray(task.rows)
      || task.rows.length < 1 || task.rows.length > 10000
      || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(task.id)) {
      throw new Error('相册任务文件结构无效');
    }
    ensureHttp(task.galleryUrl);
    for (const [index, row] of task.rows.entries()) {
      if (!Number.isSafeInteger(row.number) || row.number < 1 || !Number.isSafeInteger(row.order)
        || row.order !== index || row.number !== task.rows[0].number + index
        || !['waiting', 'downloading', 'complete', 'failed'].includes(row.status)
        || (row.filename && !numberedFile(row.filename, row.number))) throw new Error('相册任务页位记录无效');
      ensureHttp(row.url);
      ensureHttp(row.sourcePage);
    }
    Object.defineProperty(task, '_recordFile', { value: filename, writable: true, enumerable: false });
    return task;
  }

  async all(directory) {
    const names = await this.fs.readdir(directory);
    const paths = names.filter(name => name === TASK_NAME || /^\.tuxia-gallery-task-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.json$/i.test(name))
      .sort().map(name => path.join(directory, name));
    const tasks = [];
    for (const filename of paths) {
      const task = await this.readFile(directory, filename);
      if (task) tasks.push(task);
    }
    if (new Set(tasks.map(task => task.id)).size !== tasks.length) throw new Error('相册任务ID重复，请检查任务记录');
    return tasks;
  }

  async read(directory, taskId = null) {
    const tasks = await this.all(directory);
    return taskId ? tasks.find(task => task.id === taskId) || null : tasks[0] || null;
  }

  async existingFile(directory, number) {
    const names = (await this.fs.readdir(directory)).filter(name => numberedFile(name, number));
    if (names.length > 1) throw new Error(`第 ${number} 张有多个同编号文件`);
    return names[0] || null;
  }

  async reservedMaximum(directory) {
    const tasks = await this.all(directory);
    return Math.max(0, ...tasks.map(task => task.rows.at(-1).number));
  }

  async rateLimits() {
    let value={};
    if(this.rateLimitPath)try { value = JSON.parse(await this.fs.readFile(this.rateLimitPath, 'utf8')); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid'); }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('网站限流记录无法读取，已停止请求'); }
    for(const [host,until]of this.liveRateLimits)value[host]=Math.max(Number(value[host])||0,until);
    return value;
  }

  async setRateLimit(host, retryAt) {
    this.liveRateLimits.set(host,Math.max(this.liveRateLimits.get(host)||0,retryAt));
    if (!this.rateLimitPath) return;
    const write=this.rateLimitWrites.catch(()=>{}).then(async()=>{
      const records=await this.rateLimits(),temporary = `${this.rateLimitPath}.${crypto.randomUUID()}.tmp`;
      try { await this.fs.mkdir(path.dirname(this.rateLimitPath), { recursive: true }); await this.fs.writeFile(temporary, JSON.stringify(records), { flag: 'wx' }); await this.fs.rename(temporary, this.rateLimitPath); }
      finally { await this.fs.unlink(temporary).catch(() => {}); }
    });this.rateLimitWrites=write;await write;
  }

  async reconcile(task) {
    const names = await this.fs.readdir(task.directory);
    const ownPrefix = `.tuxia-${task.id}-`;
    for (const name of names) {
      if (name.startsWith(ownPrefix) && name.endsWith('.part')) await this.fs.unlink(path.join(task.directory, name));
    }
    for (const row of task.rows) {
      const existing = await this.existingFile(task.directory, row.number);
      if (row.status === 'complete') {
        if (!existing || existing !== row.filename) { row.status = 'failed'; row.error = '已完成文件缺失或文件名变化'; continue; }
        try {
          const actual = await this.validate(path.join(task.directory, existing));
          if (!sameValidation(row.validation, actual)) throw new Error('文件校验值与任务记录不符');
        } catch (error) { row.status = 'failed'; row.error = error.message; }
      } else if (existing && row.status === 'downloading') {
        // A process may stop after the atomic file rename but before the task JSON update.
        try {
          row.validation = await this.validate(path.join(task.directory, existing));
          row.filename = existing; row.status = 'complete'; row.error = null;
        } catch (error) { row.status = 'failed'; row.error = `中断后文件无效：${error.message}`; }
      } else if (existing) {
        row.status = 'failed'; row.error = `第 ${row.number} 张已有未归属的文件：${existing}`;
      }
    }
    if (task.rows.every(row => row.status === 'complete')) task.status = 'complete';
    else if (task.status === 'running') task.status = 'paused';
    else if (task.status === 'complete') task.status = 'partial';
    await this.save(task);
    return task;
  }

  summary(task) {
    const complete = task.rows.filter(row => row.status === 'complete');
    const failures = task.rows.filter(row => row.status === 'failed').map(row => ({
      originalNumber: row.number, error: row.error, url: row.url
    }));
    return {
      ok: true, galleryTask: true, taskId: task.id, galleryUrl: task.galleryUrl, title: task.title, createdAt: task.createdAt, status: task.status, directory: task.directory,
      total: task.rows.length, successCount: complete.length, failureCount: failures.length,
      failures, retryAt: task.retryAt || null, rateLimitHost: task.rateLimitHost || null, pauseReason: task.pauseReason || null, preserveGaps: true, dynamicWebpPreservedCount: 0,
      numberRange: { start: task.rows[0].number, end: task.rows.at(-1).number },
      browserSession:task.network?.type==='browser-session',verificationUrl:task.pauseReason==='browser-verification'?task.galleryUrl:null
    };
  }

  async list(directory, galleryUrl = null) {
    return (await this.all(directory)).filter(task => task.status !== 'complete' && (!galleryUrl || task.galleryUrl === galleryUrl)).map(task => this.summary(task));
  }

  async resume(directory, taskId, requestId = null) {
    const task = await this.read(directory, taskId);
    if (!task) throw new Error('指定的相册任务不存在');
    return this.start({ directory, galleryUrl: task.galleryUrl, title: task.title, startNumber: task.rows[0].number,
      items: task.rows.map(row => ({ url: row.url, sourcePage: row.sourcePage, format: row.format, order: row.order })),
      webpSaveMode: task.webpSaveMode, taskId, requestId });
  }

  async status(directory, galleryUrl = null, requestId = null, taskId = null) {
    const tasks = await this.all(directory);
    const matches = tasks.filter(item => !galleryUrl || item.galleryUrl === galleryUrl);
    if (!taskId && matches.filter(item => item.status !== 'complete').length > 1) throw new Error('此网址有多个未完成任务，请指定任务ID');
    const task = taskId ? matches.find(item => item.id === taskId) : matches.find(item => item.status !== 'complete') || matches.at(-1);
    if (!task || (galleryUrl && task.galleryUrl !== galleryUrl)) return null;
    this.lastTaskId = task.id;
    const result = await this.reconcile(task);
    for (const row of result.rows.filter(item => item.status === 'complete').slice(-6)) this.emitThumbnail(result, row, requestId);
    await Promise.all([...this.thumbnailTasks]);
    return this.summary(result);
  }

  async start({ directory, galleryUrl, title, startNumber, items, webpSaveMode = 'jpg', requestId = null, taskId = null, cacheId = null }) {
    if (this.running || this.cacheBusy) throw new Error('相册下载或内容校验正在进行');
    if (!Number.isSafeInteger(startNumber) || startNumber < 1 || !Array.isArray(items) || items.length < 1 || items.length > 10000) throw new Error('相册任务参数无效');
    galleryUrl = ensureHttp(galleryUrl);
    this.running = true;
    this.pauseRequested = false;
    this.cancelRequested = false;
    try {
      const tasks = await this.all(directory);
      let task = taskId ? tasks.find(item => item.id === taskId) : tasks.find(item => item.galleryUrl === galleryUrl && item.rows[0].number === startNumber);
      if (taskId && !task) throw new Error('指定的相册任务不存在');
      if (task && (task.galleryUrl !== galleryUrl || task.rows.length !== items.length || task.rows[0].number !== startNumber)) {
        throw new Error('当前文件夹已有另一套相册任务，请选择独立文件夹');
      }
      if (task && task.rows.some((row, i) => row.url !== ensureHttp(items[i].url) || row.sourcePage !== ensureHttp(items[i].sourcePage || galleryUrl))) {
        throw new Error('图片清单或顺序与原任务不一致，已停止恢复以保护原有编号');
      }
      if (!task) {
        const endNumber = startNumber + items.length - 1;
        if (!Number.isSafeInteger(endNumber) || tasks.some(item => startNumber <= item.rows.at(-1).number && endNumber >= item.rows[0].number)) throw new Error('编号与已有任务预留范围冲突');
        for (let i = 0; i < items.length; i++) {
          if (await this.existingFile(directory, startNumber + i)) throw new Error('目标目录已有同编号图片，请选择空文件夹');
        }
        task = {
          version: 1, id: crypto.randomUUID(), directory, galleryUrl, network:this.networkFor(galleryUrl),
          cacheId: cacheId || await this.candidateCache(galleryUrl,items,{create:false}),
          title: String(title || ''), webpSaveMode, status: 'paused', createdAt: new Date().toISOString(),
          rows: items.map((item, i) => ({ order: i, number: startNumber + i,
            url: ensureHttp(item.url), sourcePage: ensureHttp(item.sourcePage || galleryUrl), format: item.format || null,
            status: 'waiting', filename: null, validation: null, attempts: 0, error: null }))
        };
        if (tasks.length) Object.defineProperty(task, '_recordFile', { value: extraFileFor(directory, task.id), writable: true, enumerable: false });
        if (task.cacheId) {
          if(!await this.cacheFor(task.cacheId,galleryUrl)) throw new Error('缓存来源或上下文不一致');
          const ownerFile = path.join(this.cacheRoot, task.cacheId, 'owner.json');
          const owner = JSON.parse(await fs.readFile(ownerFile, 'utf8'));
          if (owner.taskId) throw new Error('缓存已关联其他下载任务');
          if(cacheId && items.some(item=>!owner.items?.some(old=>old.url===item.url&&old.sourcePage===(item.sourcePage||galleryUrl)))) throw new Error('选择的图片不属于该缓存批次');
          task.contentDecision = { cacheId: task.cacheId, candidates: owner.items || [], checks:owner.checks||[], selected: items.map(item=>({url:item.url,sourcePage:item.sourcePage||galleryUrl})) };
          owner.taskId = task.id;
          const temporary = `${ownerFile}.tmp`;
          await fs.writeFile(temporary, JSON.stringify(owner)); await fs.rename(temporary, ownerFile);
        }
        await this.save(task);
        this.pendingCaches.delete(this.cacheSignature(galleryUrl, items));
      } else {
        task = await this.reconcile(task);
        await this.attachResumeCache(task);
        if(task.retryAt)this.observe({event:'resume',stage:'download',url:task.rows[0].url,reason:task.retryAt>Date.now()?'waiting':'wait-ended'});
        // Preserve legacy task waits, but permit verified local bytes to save.
        if(task.retryAt>Date.now()&&task.rateLimitHost)await this.setRateLimit(task.rateLimitHost,task.retryAt);
        task.retryAt = null; task.rateLimitHost = null; task.pauseReason = null;
        for (let i = 0; i < items.length; i++) {
          const row = task.rows[i];
          if (row.status !== 'complete') {
            row.url = ensureHttp(items[i].url);
            row.sourcePage = ensureHttp(items[i].sourcePage || galleryUrl);
          }
        }
      }
      this.task = task;
      this.lastTaskId = task.id;
      task.status = 'running';
      await this.save(task);
      for (const row of task.rows) {
        if (this.pauseRequested) break;
        if (row.status === 'complete') continue;
        const host = new URL(row.url).host;
        const retryAt = Number((await this.rateLimits())[host]) || 0;
        const cachedForWait = retryAt>Date.now()?await this.cacheFor(task.cacheId,task.galleryUrl,task.id,'download').then(c=>c?.lookup(row.url,row.sourcePage)).catch(()=>null):null;
        if (retryAt > Date.now() && !cachedForWait) { this.observe({event:'rate-block',stage:'download',url:row.url,retryAt,reason:'waiting'});task.retryAt = retryAt; task.rateLimitHost = host; task.pauseReason = 'rate-limited'; this.pauseRequested = true; await this.save(task); break; }
        if (await this.existingFile(directory, row.number)) {
          row.status = 'failed'; row.error ||= '已有同编号文件，未覆盖';
          await this.save(task); continue;
        }
        row.status = 'downloading'; row.error = null;
        await this.save(task);
        const manager = this.managerFactory(progress => this.onProgress({
          ...progress, requestId, state: progress.state === 'downloaded' ? 'validating' : progress.state,
          completed: task.rows.filter(item => ['complete', 'failed'].includes(item.status)).length,
          total: task.rows.length, success: task.rows.filter(item => item.status === 'complete').length,
          failed: task.rows.filter(item => item.status === 'failed').length,
          number: row.number
        }), task.galleryUrl, async entry => {
          try { const cache = await this.cacheFor(task.cacheId, task.galleryUrl, task.id,'download');const hit=cache?await cache.lookup(entry.url,entry.sourcePage):null;if(hit)this.observe({event:'cache-hit',stage:'download',url:entry.url,sourcePage:entry.sourcePage});return hit; }
          catch { return null; }
        }, task.network);
        try {
          const result = await manager.start({ directory, startNumber: row.number, webpSaveMode: task.webpSaveMode,
            jobId: `${task.id}-${row.number}`,
            items: [{ id: String(row.number), order: row.order, url: row.url, sourcePage: row.sourcePage, format: row.format }] });
          row.attempts += result.entries[0].attempts;
          if (result.failureCount) {
            const failure = result.failures[0] || {};
            throw Object.assign(new Error(failure.error || '图片下载失败'), { code: failure.errorCode, retryAfterMs: failure.retryAfterMs });
          }
          row.filename = result.entries[0].filename;
          try { row.validation = await this.validate(path.join(directory, row.filename)); }
          catch (error) {
            const invalid = `.tuxia-gallery-invalid-${task.id}-${row.number}-${crypto.randomUUID()}${path.extname(row.filename)}`;
            await this.fs.rename(path.join(directory, row.filename), path.join(directory, invalid));
            row.filename = null;
            throw new Error(`图片未通过完整解码，已隔离为 ${invalid}：${error.message}`);
          }
          row.status = 'complete'; row.error = null;
        } catch (error) {
          row.status = 'failed'; row.error = error.message;
          if (error.code === 'rate-limited') {
            task.retryAt = Date.now() + (error.retryAfterMs ?? 60_000);
            task.rateLimitHost = host;
            await this.setRateLimit(host, task.retryAt);
            task.pauseReason = 'rate-limited';
            this.pauseRequested = true;
          }
          if(error.code==='browser-verification'){task.pauseReason='browser-verification';this.pauseRequested=true;}
        }
        await this.save(task);
        this.onProgress({ requestId, state: task.pauseReason === 'rate-limited' ? 'rate-limited' : row.status === 'complete' ? 'downloaded' : 'failed', itemId: String(row.number),
          completed: task.rows.filter(item => ['complete', 'failed'].includes(item.status)).length,
          total: task.rows.length, success: task.rows.filter(item => item.status === 'complete').length,
          failed: task.rows.filter(item => item.status === 'failed').length, number: row.number,
          ...(task.pauseReason === 'rate-limited' ? { rateLimitHost: host, retryAt: task.retryAt } : {}) });
        if (row.status === 'complete') this.emitThumbnail(task, row, requestId);
      }
      task.status = this.cancelRequested ? 'cancelled' : this.pauseRequested ? 'paused' : task.rows.every(row => row.status === 'complete') ? 'complete' : 'partial';
      await this.save(task);
      await Promise.all([...this.thumbnailTasks]);
      if (task.status === 'complete' || task.status === 'cancelled') { await this.cleanCache(task); await this.save(task); }
      return this.summary(task);
    } finally { this.running = false; this.task = null; }
  }

  pause() {
    if (!this.running) throw new Error('没有正在进行的相册下载');
    this.pauseRequested = true;
    return { ok: true, status: 'pausing' };
  }

  async cancel(directory, taskId = null) {
    if (!this.running) {
      const tasks = directory ? await this.all(directory) : [];
      const selected = taskId || this.lastTaskId;
      if (!selected && tasks.length > 1) throw new Error('存在多个相册任务，请指定要取消的任务');
      const task = selected ? tasks.find(item => item.id === selected) : tasks[0];
      if (!task || task.status === 'complete') throw new Error('没有可取消的相册任务');
      task.status = 'cancelled'; await this.cleanCache(task); await this.save(task);
      return this.summary(task);
    }
    this.cancelRequested = true; this.pauseRequested = true;
    return { ok: true, status: 'cancelling' };
  }

  emitThumbnail(task, row, requestId = null) {
    const filename = row.filename;
    if (!numberedFile(filename, row.number)) return;
    if (this.thumbnailTasks.size >= 6) return;
    const pending = this.fs.stat(path.join(task.directory, filename)).then(stat => {
      if (stat.size > 50 * 1024 * 1024) throw new Error('图片过大，暂不生成缩略图');
      return this.fs.readFile(path.join(task.directory, filename));
    }).then(async bytes => filename.toLowerCase().endsWith('.ico') ? (await decodeIco(bytes)).frame : bytes)
      .then(bytes => sharp(bytes, { failOn: 'error', limitInputPixels: 100_000_000 })
        .resize(160, 120, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 70 }).toBuffer())
      .then(buffer => this.onProgress({ requestId, state: 'gallery-thumbnail', number: row.number, filename,
        imageUrl: `data:image/jpeg;base64,${buffer.toString('base64')}` }))
      .catch(() => this.onProgress({ requestId, state: 'gallery-thumbnail-error', number: row.number, filename }))
      .finally(() => this.thumbnailTasks.delete(pending));
    this.thumbnailTasks.add(pending);
  }
}

module.exports = { GalleryTaskService, TASK_NAME, galleryActualExtension };
