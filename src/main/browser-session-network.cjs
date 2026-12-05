const { publicUrl,privateAddress,localProxyRoute } = require('./chapter-network.cjs');

const PARTITION = 'persist:tuxia-browser';
const redirects = new Set([301,302,303,307,308]);
function sessionError(message='网站会话已失效或仍需验证，请在内置浏览器完成验证后继续') {
  return Object.assign(new Error(message),{code:'browser-verification'});
}
function retryDelay(value,now=Date.now()) {
  const text=String(value||'').trim(),date=Date.parse(text);
  return Math.max(1000,/^\d+$/.test(text)?Math.min(Number(text)*1000,Number.MAX_SAFE_INTEGER-now):Number.isFinite(date)?date-now:60000);
}
async function verifyPublicDns(host,browserSession) {
  const records=[];let ttl=60;
  for(const type of [1,28]) {
    // Fixed public DNS endpoint, normal TLS and the existing Chromium proxy.
    // Website cookies/headers are never sent to the resolver. No system DNS setting is changed.
    const response=await browserSession.fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`,{headers:{Accept:'application/dns-json'},credentials:'omit',redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error('无法独立核对代理域名的公开DNS记录');
    const reader=response.body.getReader(),chunks=[];let size=0;
    try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.length;if(size>32768)throw new Error('DNS响应过大');chunks.push(Buffer.from(part.value));}}finally{await reader.cancel().catch(()=>{});}
    const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if(data.Status!==0||!data.Question?.some(q=>q.name.replace(/\.$/,'').toLowerCase()===host&&q.type===type))throw new Error('DNS结果不属于当前域名');
    for(const row of data.Answer||[])if([1,28].includes(row.type)){records.push(row.data);ttl=Math.min(ttl,Number.isFinite(row.TTL)?row.TTL:0);}
  }
  if(!records.length||records.some(privateAddress))throw new Error('域名未能确认仅指向公开地址，继续保持安全拦截');
  return {records,until:Date.now()+Math.max(0,ttl)*1000};
}
async function validateSessionUrl(value,browserSession,dnsCache=new Map(),lookup,{resourceKind='resource'}={}) {
  const subject=resourceKind==='page'?'网页域名':resourceKind==='image'?'图片域名':'资源域名';
  const refused=message=>Object.assign(new Error(message),{code:'proxy-route-unverified'});
  return publicUrl(value,{lookup,allowMixedFakeIp:true,resourceKind,proxyFakeIp:async url=>{
    const route=await browserSession.resolveProxy(url.href);
    if(!localProxyRoute(route))throw refused(`${subject}使用了代理或测试专用地址（Fake-IP），但${String(route).trim()==='DIRECT'?'Electron 当前报告 DIRECT，无法可靠确认 TUN 的实际传输路径':'当前代理路径未通过安全核验'}。已停止解析；可检查代理的系统代理模式后重试，内网访问保护仍然开启。`);
    let entry=dnsCache.get(url.hostname);
    if(!entry||(!entry.then&&entry.until<=Date.now())) {
      entry=verifyPublicDns(url.hostname,browserSession);dnsCache.set(url.hostname,entry);
      try{entry=await entry;dnsCache.set(url.hostname,entry);}catch(e){dnsCache.delete(url.hostname);throw e;}
    } else entry=await entry;
    if(await browserSession.resolveProxy(url.href)!==route)throw refused(`${subject}核验期间代理路径发生变化，已停止请求，请稍后重试。`);
    return entry.records.length>0&&entry.records.every(address=>!privateAddress(address));
  }});
}
class BrowserSessionNetwork {
  constructor({getSession,rateLimits,setRateLimit,validateUrl}) {
    this.getSession=getSession;this.rateLimits=rateLimits;this.setRateLimit=setRateLimit;this.dnsCache=new Map();
    this.validateUrl=validateUrl||((value,options)=>validateSessionUrl(value,getSession(),this.dnsCache,undefined,options));
    this.sources=new Set();this.verification=new Set();this.strictContents=new Set();
  }
  async authorize(value) {
    const url=await this.validateUrl(value,{resourceKind:'page'});this.sources.add(url.origin);this.verification.delete(url.origin);
    return this.forSource(url.href);
  }
  forSource(value) {
    try { const origin=new URL(value).origin;return this.sources.has(origin)?{type:'browser-session',partition:PARTITION,sourceOrigin:origin}:null; }catch{return null;}
  }
  validContext(context,source) {
    if(context?.type!=='browser-session'||context.partition!==PARTITION||new URL(source).origin!==context.sourceOrigin)throw new Error('浏览器会话来源与任务不一致');
  }
  async waitAllowed(value) {
    const host=new URL(value).host,retryAt=Number((await this.rateLimits())[host])||0;
    if(retryAt>Date.now())throw Object.assign(new Error('网站请求过于频繁，等待时间未到，下载保持暂停'),{code:'rate-limited',retryAfterMs:retryAt-Date.now(),retryAt});
  }
  fetchFor(context,source) {
    this.validContext(context,source);
    return async (value,options={})=>{
      const browserSession=this.getSession();let current=new URL(value).href;
      if(this.verification.has(context.sourceOrigin))throw sessionError();
      const headers={};let referrer=source;
      for(const [key,item]of new Headers(options.headers||{})) {
        if(key==='referer')referrer=item;
        else if(['accept','accept-language','range'].includes(key))headers[key]=item;
      }
      await this.validateUrl(referrer,{resourceKind:'page'});
      headers['User-Agent']=browserSession.getUserAgent();
      for(let n=0;n<=5;n++) {
        await this.validateUrl(current,{resourceKind:/image\//i.test(headers.accept||'')?'image':'resource'});await this.waitAllowed(current);
        const referrerUrl=new URL(referrer);referrerUrl.hash='';
        headers.Referer=referrerUrl.origin===new URL(current).origin?referrerUrl.href:referrerUrl.origin+'/';
        if(options.signal?.aborted)throw Object.assign(new Error('请求已取消'),{name:'AbortError'});
        const response=await browserSession.fetch(current,{method:'GET',headers,referrer,referrerPolicy:'strict-origin-when-cross-origin',credentials:'include',redirect:'manual',signal:options.signal});
        if(redirects.has(response.status)) {
          const location=response.headers.get('location');await response.body?.cancel();
          if(!location||n===5)throw new Error('浏览器会话请求重定向次数过多');
          const next=new URL(location,current);if(new URL(current).protocol==='https:'&&next.protocol!=='https:')throw new Error('已阻止HTTPS资源降级跳转');
          current=next.href;continue;
        }
        Object.defineProperty(response,'finalUrl',{value:current});
        if(response.status===429)await this.setRateLimit(new URL(current).host,Date.now()+retryDelay(response.headers.get('retry-after')));
        const image=/image\//i.test(headers.accept||'');
        if([401,403].includes(response.status)||(response.ok&&image&&/text\/html|application\/xhtml/i.test(response.headers.get('content-type')||''))) {
          await response.body?.cancel();this.verification.add(context.sourceOrigin);throw sessionError();
        }
        return response;
      }
      throw new Error('浏览器会话请求重定向次数过多');
    };
  }
}
module.exports={BrowserSessionNetwork,PARTITION,sessionError,retryDelay,validateSessionUrl};
