import { analyzeGalleryPage, normalizeGalleryTitle } from "./gallery-detector.js";
import { expandDetailImages } from "./gallery-detail.js";
import { analyze8sePage, extract8seDetailCandidates, is8seListingUrl } from "./gallery-8se.js";
import {analyzeTuzacPage,isTuzacAlbumUrl,sameTuzacAlbum} from './gallery-tuzac.js';

// Compatibility export: traversal has no fixed page-count limit.
export const MAX_GALLERY_PAGES = Infinity;
export const MAX_GALLERY_IMAGES = 1500;

function sameArticleTitle(left, right) {
  const normalize = (value) => normalizeGalleryTitle(value).toLocaleLowerCase();
  return normalize(left) === normalize(right);
}

export async function collectGallery(firstPage, options = {}) {
  const fetchPage = options.fetchPage;
  if (typeof fetchPage !== "function") throw new Error("缺少网页读取函数");
  const parser = options.parser;

  const maxImages = Math.min(MAX_GALLERY_IMAGES, options.maxImages ?? MAX_GALLERY_IMAGES);
  const special = is8seListingUrl(firstPage.finalUrl);
  const analyze = special ? analyze8sePage : isTuzacAlbumUrl(firstPage.finalUrl) ? analyzeTuzacPage : analyzeGalleryPage;
  const first = analyze(firstPage.html, firstPage.finalUrl, { parser });
  const initialNumber = first.inferredPageNumber ?? first.pageNumber ?? 1;
  first.pageNumber = initialNumber;
  const origin = new URL(firstPage.finalUrl).origin;
  const canonical = (value) => { const url = new URL(value); url.hash = ""; return url.href; };
  const discovered = new Map([[initialNumber, canonical(firstPage.finalUrl)]]);
  const pages = new Map([[initialNumber, first]]);
  const failures = [];
  const warnings = [];
  let declaredPages = first.declaredPages ?? 1;
  let declaredImages = first.declaredImages;
  let externalResources = first.externalResources;
  const states=new Map([[initialNumber,{number:initialNumber,url:canonical(firstPage.finalUrl),status:"success"}]]);
  const detailed=new Set();let current=initialNumber,busy=false,cancelled=false;let retainedDetailFailures=[];
  const collectionId=globalThis.crypto.randomUUID();
  let stopReason=null,autoResumeAllowed=true;
  const nextPending=()=>[...states.values()].filter(s=>s.status==='pending').sort((a,b)=>a.number-b.number)[0];
  const blockedPage=()=>['browser-verification','rate-limited','safety-blocked'].includes(stopReason)&&states.get(current)?.status==='failed'?states.get(current):null;
  const counts=()=>({current,total:Math.max(declaredPages,...discovered.keys()),successful:pages.size,
    failed:[...states.values()].filter(s=>s.status==='failed').length,
    pending:[...states.values()].filter(s=>s.status==='pending').length,
    undiscovered:Math.max(0,Math.max(declaredPages,...discovered.keys())-discovered.size)});
  const diagnostic=async(event,extra={})=>{try{await options.onDiagnostic?.({collectionId,event,...counts(),...extra});}catch{}};
  const processed=new Set([initialNumber]),visited=new Set([canonical(firstPage.finalUrl)]);
  const failureType=e=>e?.code==='rate-limited'?'限流等待':e?.code==='browser-verification'?'网站验证':/timeout|超时/i.test(e?.code+' '+e?.message)?'网络超时':e?.status||/HTTP/i.test(e?.message)?'HTTP错误':/结构|正文范围/.test(e?.message)?'页面结构无法识别':/图片|图像/.test(e?.message)?'图片加载失败':/分页|导航|跳转|文章|网站|重复/.test(e?.message)?'分页导航失败':'其他异常';

  const discover = (page) => {
    let added=0;
    for (const link of page.pagination) {
      if (new URL(link.url).origin !== origin) {
        warnings.push(`第 ${page.pageNumber} 页有跨站分页链接，未自动跟随`);
        continue;
      }

      if(!Number.isSafeInteger(link.number)||link.number<1)continue;
      if(isTuzacAlbumUrl(firstPage.finalUrl)&&!sameTuzacAlbum(link.url,firstPage.finalUrl)){warnings.push('跨相册分页链接已拒绝');continue;}
      if (!discovered.has(link.number)){discovered.set(link.number, canonical(link.url));states.set(link.number,{number:link.number,url:canonical(link.url),status:'pending'});added++;}
    }
    if (page.declaredPages) declaredPages = Math.max(declaredPages, page.declaredPages);
    if (page.declaredImages) declaredImages = Math.max(declaredImages ?? 0, page.declaredImages);
    externalResources = Math.max(externalResources, page.externalResources);
    return added;
  };
  discover(first);

  async function execute(only=null,reader=fetchPage,resumeAfter=false){
  if(busy)throw new Error('分页采集正在进行');if(only!==-1&&Math.max(0,...[...states.values()].map(s=>s.retryAt||0))>Date.now())throw new Error('仍在网站要求的等待期内');busy=true;cancelled=false;
  const mode=only===null?'automatic':only===-1?'ignore':resumeAfter?'retry-and-continue':'single-page';
  stopReason=null;
  try{
  await diagnostic('start',{mode});
  while (!cancelled&&!options.signal?.aborted&&!options.shouldCancel?.()) {
    const number = only===null?nextPending()?.number:states.get(only)?.status==='pending'?only:null;
    if (!number || (only!==null&&number!==only)) break;
    processed.add(number);
    const url = discovered.get(number);
    current=number;const state=states.get(number);state.status='collecting';state.error=null;
    options.onProgress?.(counts());
    try {
      if(visited.has(canonical(url)))throw new Error('分页链接循环或重复地址');
      visited.add(canonical(url));
      const response = await reader(url,{pageNumber:number,collectionId});
      if(isTuzacAlbumUrl(firstPage.finalUrl)&&!sameTuzacAlbum(response.finalUrl,firstPage.finalUrl))throw new Error('分页跳到了其他相册');
      if ([...pages.values()].some((existing) => canonical(existing.pageUrl) === canonical(response.finalUrl))) {
        throw new Error("分页跳回已经读取的页面");
      }
      const page = analyze(response.html, response.finalUrl, { parser, pageNumber: number });
      if (page.inferredPageNumber && page.inferredPageNumber !== number) throw new Error("网页返回的页码与导航链接不一致");
      if (new URL(response.finalUrl).origin !== origin || !sameArticleTitle(first.fullTitle || first.title, page.fullTitle || page.title)) {
        throw new Error("分页跳到了另一篇文章或其他网站");
      }
      if (!page.images.length) throw new Error("该分页没有可识别的正文图片");
      const signature = page.images.map((item) => item.url).join("\n");
      if (page.images.length > 1 && [...pages.values()].some((existing) =>
        existing.images.length === page.images.length && existing.images.map((item) => item.url).join("\n") === signature
      )) throw new Error("该分页的正文图片与已读取分页完全相同，可能返回了重复页面");
      pages.set(number, page);state.status='success';state.error=null;state.reason=null;state.code=null;state.retryAt=null;
      const added=discover(page);
      await diagnostic('page',{mode,newLinks:added,fallback:!!response.navigationFallback,outcome:'success'});
    } catch (error) {
      if(error?.code==='pagination-cancelled'){
        state.status='pending';state.error=null;visited.delete(canonical(url));processed.delete(number);cancelled=true;stopReason='user-cancelled';
        await diagnostic('page',{mode,outcome:'cancelled'});break;
      }
      state.status='failed';state.error=error?.message||'分页读取失败';state.reason=failureType(error);state.code=error?.code;state.retryAt=error?.retryAt||null;
      const unsafe=['proxy-route-unverified','dns-verification-failed','forbidden'].includes(error?.code)||/内网|本机地址|安全核验|安全拦截|不允许访问|只允许普通 HTTP|其他相册|其他网站|其他站点|HTTPS资源降级/.test(error?.message||'');
      await diagnostic('page',{mode,outcome:'failed',code:unsafe?'safety-blocked':error?.code||'page-error'});
      if(['browser-verification','rate-limited'].includes(error?.code)||unsafe) {
        stopReason=unsafe?'safety-blocked':error.code;
        break;
      }
    }
    if(only!==null){if(resumeAfter)only=null;else break;}
  }

  const expectedPageCount = Math.max(declaredPages, ...discovered.keys());
  failures.length=0;failures.push(...[...states.values()].filter(s=>s.status==='failed').map(s=>({...s})));
  const missing=Math.max(0,expectedPageCount-discovered.size);

  const orderedPages = [...pages].sort((a, b) => a[0] - b[0]);
  const images = [];
  const sourceMap = new Map();
  for (const [pageNumber, page] of orderedPages) {
    if (page.confidence === "low") warnings.push(`第 ${pageNumber} 页正文定位不确定，已保留全部候选供人工筛选`);
    page.images.forEach((item, sourceIndex) => {
      if (images.length >= maxImages) return;
      item.order = images.length;
      item.sourcePageOrder = pageNumber;
      item.sourceIndex = sourceIndex;
      images.push(item);
      const seen = sourceMap.get(item.url) || [];
      seen.push({ page: pageNumber, index: sourceIndex + 1 });
      sourceMap.set(item.url, seen);
    });
  }
  const truncated = orderedPages.reduce((count, [, page]) => count + page.images.length, 0) > maxImages;
  const fresh=images.filter(item=>!detailed.has(item.id));
  const details = await expandDetailImages(fresh, {
    fetchPage:async(...args)=>{if(cancelled||options.signal?.aborted||options.shouldCancel?.())throw new Error('分页采集已取消');return reader(...args);}, parser, maxDetails: options.maxDetails, concurrency: special || options.browserSession ? 1 : 3,
    probeCandidates: special ? null : options.probeDetails,
    extractCandidates: special ? (html, detailUrl, item, selectedParser) =>
      extract8seDetailCandidates(html, detailUrl, item.candidates[0].url, selectedParser) : undefined,
    onProgress: (progress) => options.onDetailProgress?.(progress)
  });
  fresh.forEach(item=>detailed.add(item.id));retainedDetailFailures.push(...details.failures);
  if (details.attempted) {
    if (details.failures.length) warnings.push(`${details.failures.length} 张图片的详情页未能取得较大版本，已保留缩略图并标记待核对`);
    else warnings.push(special
      ? `已从 ${details.resolved} 个图片详情页取得明确的大图候选；尺寸以网页声明和实际下载校验为准，不保证网站没有隐藏的更大版本`
      : `已从 ${details.resolved} 个图片详情页取得明确的大图候选；抽查尺寸通过，逐张下载时继续校验，不能保证网站没有隐藏的更大版本`);
  }
  if (truncated) {
    warnings.push(`图片数量超过 ${maxImages} 张安全上限，结果不完整`);
  }
  const duplicateSources = [...sourceMap].filter(([, positions]) => positions.length > 1)
    .map(([url, positions]) => ({ url, positions }));
  if (duplicateSources.length) warnings.push(`发现 ${duplicateSources.length} 个跨页或页内重复图片地址，已保留各原始位置供核查`);
  if (declaredImages && declaredImages !== images.length) {
    warnings.push(`网页标称 ${declaredImages} 张，当前识别 ${images.length} 张，请人工核对`);
  }
  if (externalResources) warnings.push("页面还包含外部下载入口；当前队列仅为网页展示/预览图片，外部资源可能提供更高分辨率，未自动读取压缩包");
  let complete = failures.length === 0 && retainedDetailFailures.length === 0 && pages.size===expectedPageCount
    && !truncated && (!declaredImages || declaredImages === images.length);
  const wasCancelled=cancelled||!!options.signal?.aborted||!!options.shouldCancel?.();
  if(wasCancelled){stopReason='user-cancelled';autoResumeAllowed=false;complete=false;}
  stopReason ||= complete?'complete':['single-page','ignore'].includes(mode)?'single-page-complete':missing?'undiscovered-links':failures.length?'failed-pages':'incomplete-content';
  const status=wasCancelled?'cancelled':['browser-verification','rate-limited','safety-blocked'].includes(stopReason)?'paused':complete?'complete':'partial';
  await diagnostic('end',{mode,reason:stopReason,resumeEntry:status==='complete'?'none':status==='cancelled'?'continue':stopReason==='browser-verification'?'verify-and-resume':'retry-or-continue'});
  const result={
    collectionId,status,stopReason,knownPendingCount:counts().pending,undiscoveredPageCount:missing,
    rateLimitUntil:Math.max(0,...[...states.values()].map(s=>s.retryAt||0)), browserSession:!!options.browserSession, pageStates:[...states.values()].sort((a,b)=>a.number-b.number).map(s=>({...s})),currentPage:current,cancelled:wasCancelled,
    title: first.title, images, pages: orderedPages.map(([number, page]) => ({
      number, url: page.pageUrl, count: page.images.length, confidence: page.confidence, group: page.group
    })),
    expectedPageCount, declaredImages, externalResources,
    confidence: orderedPages.every(([, page]) => page.confidence === "high") ? "high" : "uncertain",
    complete, failures: [...failures, ...retainedDetailFailures], warnings: [...new Set([...warnings,...[...states.values()].filter(s=>s.status==='failed').map(s=>s.error)])], duplicateSources,
    detailPages: details.attempted ? details.resolved : 0,
    requiresVerifiedDetails: special
  };
  Object.defineProperties(result,{
    nextPage:{value:()=>{const s=blockedPage()||nextPending();return s?{number:s.number,url:s.url}:null;}},
    retryPage:{value:async(number,readerOverride,{onlyThisPage=false}={})=>{
      if(busy)throw new Error('分页采集正在进行');const s=states.get(number);if(!s||s.status==='success')return result;
      if(s.retryAt>Date.now())throw new Error('仍在网站要求的等待期内');visited.delete(canonical(s.url));processed.delete(number);s.status='pending';
      return execute(number,readerOverride||fetchPage,!onlyThisPage&&autoResumeAllowed);
    }},
    ignorePage:{value:async number=>{if(busy)throw new Error('分页采集正在进行');const s=states.get(number);if(s&&s.status!=='success'){s.status='ignored';processed.add(number);}return execute(-1);}},
    continuePages:{value:reader=>{
      const blocked=blockedPage();if(blocked&&(!blocked.retryAt||blocked.retryAt<=Date.now())){visited.delete(canonical(blocked.url));processed.delete(blocked.number);blocked.status='pending';}
      autoResumeAllowed=true;return execute(null,reader||fetchPage);
    }},cancel:{value:()=>{cancelled=true;}}
  });return result;
  }catch(error){await diagnostic('end',{mode,reason:'unexpected-error',code:error?.code||'page-error'});throw error;}finally{busy=false;}
  }
  return execute();
}
