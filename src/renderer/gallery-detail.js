import { applyCandidateProbe, createCandidate, deduplicateCandidates, resolveEntryCandidates, selectBestCandidate } from "./candidate-utils.js";
import { isConfirmedImageLink, imageCandidates } from "./collector.js";

export const MAX_DETAIL_PAGES = 500;

function httpUrl(value, base) {
  try {
    const url = new URL(value, base);
    return ["http:", "https:"].includes(url.protocol) ? url : null;
  } catch { return null; }
}

export function discoverDetailLinks(group, images, pageUrl) {
  if (!group || !images.length) return [];
  const imageNodes = [...group.querySelectorAll("img")];
  if (imageNodes.length !== images.length) return [];
  const links = imageNodes.map((image, index) => {
    const anchor = image.closest("a[href]");
    if (!anchor || !group.contains(anchor)) return null;
    const url = httpUrl(anchor.getAttribute("href"), pageUrl);
    if (!url || url.origin !== new URL(pageUrl).origin || isConfirmedImageLink(url.href, pageUrl)) return null;
    // A viewer wrapping the already displayed URL is not evidence of a larger version.
    const existing = new Set((images[index]?.candidates || []).map(candidate => candidate.url));
    if ([...url.searchParams.values()].some(value => {
      const wrapped = httpUrl(value, pageUrl);
      return wrapped && existing.has(wrapped.href);
    })) return null;
    return url.href;
  });
  const found = links.filter(Boolean);
  if (found.length < 2 || found.length / links.length < 0.9 || new Set(found).size !== found.length) return [];
  const route = (value) => new URL(value).pathname.split("/").filter(Boolean)[0] || "";
  if (new Set(found.map(route)).size !== 1) return [];
  return links;
}

export function extractDetailCandidates(html, detailUrl, parser = new DOMParser()) {
  const doc = parser.parseFromString(html, "text/html");
  const scoped=[...doc.querySelectorAll('main img,article img,[role="main"] img')];
  const primary=(scoped.length?scoped:[...doc.querySelectorAll('img')]).filter(image=>{
    for(let node=image.parentElement;node;node=node.parentElement){
      if(['NAV','HEADER','FOOTER','ASIDE'].includes(node.tagName))return false;
      // BODY layout classes such as "right-sidebar" describe the whole page,
      // not an exclusion region containing every image on that page.
      if(!['BODY','HTML'].includes(node.tagName)&&/(?:^|[-_\s])(related|recommend(?:ed|ation)?|sidebar|advert(?:isement)?|banner)(?:$|[-_\s])/i.test(`${node.id} ${node.className}`))return false;
    }
    const anchor=image.closest('a[href]');if(!anchor)return true;
    const link=httpUrl(anchor.getAttribute('href'),detailUrl);
    return !!link&&(isConfirmedImageLink(link.href,detailUrl)||imageCandidates(image,detailUrl).some(candidate=>candidate.url===link.href)||(link.origin===new URL(detailUrl).origin&&link.pathname===new URL(detailUrl).pathname));
  });
  const groups=primary.map(image=>imageCandidates(image,detailUrl)).filter(c=>c.length);
  if(!groups.length)return [];
  const explicit=deduplicateCandidates(groups.flat().filter(c=>c.sourceType==='anchor-image'));
  if(explicit.length>1)return [];
  if(!explicit.length&&groups.length!==1)return [];
  let candidates=explicit.length?groups.find(group=>group.some(c=>c.url===explicit[0].url)):groups[0];
  // Metadata corroborates a single already identified subject; metadata alone is
  // not evidence that a social preview or logo is the page's original picture.
  const structured=[];let visited=0;
  const visit=(value,depth=0)=>{
    if(!value||typeof value!=='object'||depth>6||++visited>300)return;
    if(Array.isArray(value)){for(const child of value)visit(child,depth+1);return;}
    const type=String(value['@type']||'');
    if(/^(Product|Article|NewsArticle|Photograph|ImageObject)$/i.test(type)){
      const images=type==='ImageObject'?[value.contentUrl||value.url]:[value.image].flat();
      for(const image of images){const raw=typeof image==='string'?image:image?.contentUrl||image?.url;const url=httpUrl(raw,detailUrl);if(url)structured.push(url.href);}
    }
    for(const child of Object.values(value))if(typeof child==='object')visit(child,depth+1);
  };
  for(const script of doc.querySelectorAll('script[type="application/ld+json"]')){
    if(script.textContent.length>1024*1024)continue;try{visit(JSON.parse(script.textContent));}catch{}
  }
  const og=[...doc.querySelectorAll('meta[property="og:image"],meta[property="og:image:url"],meta[name="twitter:image"]')].map(m=>httpUrl(m.getAttribute('content'),detailUrl)?.href).filter(Boolean);
  const corroborated=[...new Set(structured)].filter(url=>og.includes(url)||candidates.some(c=>c.url===url));
  if(corroborated.length===1)candidates=deduplicateCandidates([...candidates,createCandidate({url:corroborated[0],sourceType:'data-full'},detailUrl)]);
  candidates=candidates.filter(c=>!/(?:^|\/)(?:loading|placeholder)\.(?:gif|jpe?g|png|svg|webp)(?:$|\?)/i.test(c.url));
  const best=!explicit.length&&corroborated.length===1?candidates.find(c=>c.url===corroborated[0]):selectBestCandidate(candidates);if(!best)return [];
  if(best.sourceType!=='anchor-image')best.sourceType='detail-image';
  return candidates;
}

export async function expandDetailImages(images, options = {}) {
  const fetchPage = options.fetchPage;
  if (typeof fetchPage !== "function") throw new Error("缺少详情页读取函数");
  const pending = images.filter((item) => item.detailUrl);
  if (!pending.length) return { attempted: false, resolved: 0, failures: [] };
  const limit = Math.min(MAX_DETAIL_PAGES, options.maxDetails ?? MAX_DETAIL_PAGES);
  if (pending.length > limit) return {
    attempted: true, resolved: 0,
    failures: [{ number: null, url: null, error: `详情页超过 ${limit} 页安全上限` }]
  };
  const failures = [];
  let resolved = 0;
  let cursor = 0;
  let stopped = false;
  const worker = async () => {
    while (cursor < pending.length && !stopped) {
      const index = cursor++;
      const item = pending[index];
      try {
        const page = await fetchPage(item.detailUrl,{type:'detail'});
        const final = httpUrl(page.finalUrl, item.detailUrl);
        if (!final || final.origin !== new URL(item.detailUrl).origin || final.href !== item.detailUrl) {
          throw new Error("详情页跳转到其他地址");
        }
        const candidates = options.extractCandidates
          ? options.extractCandidates(page.html, final.href, item, options.parser)
          : extractDetailCandidates(page.html, final.href, options.parser);
        if (!candidates.length) throw new Error("详情页没有唯一明确的较大图片链接");
        item.candidates = deduplicateCandidates([...item.candidates, ...candidates]);
        item.listingPage = item.sourcePage;
        item.sourcePage = final.href;
        resolveEntryCandidates(item);
        const explicit = item.candidates.find((candidate) => ["anchor-image", "detail-image"].includes(candidate.sourceType));
        if (explicit) {
          item.url = explicit.url;
          item.format = explicit.format;
          item.originalConfidence = "unknown";
          item.mayNotBeOriginal = true;
        }
        resolved++;
      } catch (error) {
        item.detailUnresolved = true;
        failures.push({ number: item.order + 1, url: item.detailUrl, error: error?.message || "详情页读取失败" });
        if (error?.status === 429 || ['rate-limited','browser-verification'].includes(error?.code)) stopped = true;
      }
      options.onProgress?.({ current: resolved + failures.length, total: pending.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 3, pending.length) }, worker));
  if (stopped) {
    for (const item of pending.slice(cursor)) failures.push({ number: item.order + 1, url: item.detailUrl, error: "网站限制访问，未再请求此详情页" });
  }
  if (resolved && options.probeCandidates) {
    const valid = pending.filter((item) => item.listingPage);
    const sampleIndexes = [...new Set([0, Math.floor((valid.length - 1) / 2), valid.length - 1])];
    const samples = sampleIndexes.map((index) => valid[index]);
    const requests = samples.flatMap((item) => item.candidates
      .map((candidate) => ({ url: candidate.url, sourcePage: item.sourcePage })));
    try {
      const results = await options.probeCandidates([...new Map(requests.map((request) => [request.url, request])).values()]);
      for (const item of samples) {
        for (const result of results) {
          if (item.candidates.some((candidate) => candidate.url === result.url)) applyCandidateProbe(item, result);
        }
        const original = item.candidates.find((candidate) => ["anchor-image", "detail-image"].includes(candidate.sourceType));
        if (original?.probeStatus !== "resolved") {
          failures.push({ number: item.order + 1, url: item.detailUrl, error: "详情页大图未通过尺寸探测" });
        }
      }
    } catch (error) {
      for (const item of samples) failures.push({ number: item.order + 1, url: item.detailUrl, error: `详情页大图探测失败：${error?.message || "未知错误"}` });
    }
  }
  return { attempted: true, resolved, failures: failures.sort((a, b) => a.number - b.number) };
}
