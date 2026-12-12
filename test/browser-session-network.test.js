import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url),{BrowserSessionNetwork}=require('../src/main/browser-session-network.cjs'),{publicUrl}=require('../src/main/chapter-network.cjs');
const {validateSessionUrl}=require('../src/main/browser-session-network.cjs');
function setup(handler){const requests=[],records={};const browser={getUserAgent:()=> 'Real Chromium',fetch:async(url,options)=>{requests.push({url,options});return handler(url,options);}};const network=new BrowserSessionNetwork({getSession:()=>browser,rateLimits:async()=>records,setRateLimit:async(host,time)=>records[host]=time,validateUrl:url=>publicUrl(url,{lookup:async()=>[{address:'8.8.8.8'}]})});return{network,requests,records};}

test('普通网页及图片复用安全Chromium代理路径，但不借用Cookie或创建授权',async()=>{
 const {network,requests}=setup(()=>new Response('<html>public</html>',{headers:{'Content-Type':'text/html'}}));
 await network.fetchPublic({stage:'page'})('https://album.example/page',{headers:{Cookie:'secret',Authorization:'secret'}});
 assert.equal(requests[0].options.credentials,'omit');assert.equal(requests[0].options.cache,'no-store');assert.equal(new Headers(requests[0].options.headers).get('cookie'),null);assert.equal(network.forSource('https://album.example/page'),null);
 const authorized=await network.authorize('https://album.example/page');
 await network.fetchPublic({stage:'page'})('https://album.example/page');assert.equal(requests[1].options.credentials,'omit');
 await network.fetchFor(authorized,'https://album.example/page',{stage:'page'})('https://album.example/page');assert.equal(requests[2].options.credentials,'include');
});
test('普通公开路径同样检查重定向目标、DNS及共享429，不生成内网例外',async()=>{
 const {network,requests,records}=setup(url=>new Response(null,{status:302,headers:{location:'http://127.0.0.1/private'}}));
 await assert.rejects(network.fetchPublic({stage:'page'})('https://album.example/page'));assert.equal(requests.length,1);
 records['album.example']=Date.now()+60000;await assert.rejects(network.fetchPublic()('https://album.example/image'),e=>e.code==='rate-limited');assert.equal(requests.length,1);
});
test('普通网页403交给网页分类器，公开图片403不污染已授权Session状态',async()=>{
 const {network,requests}=setup(()=>new Response(null,{status:403}));const context=await network.authorize('https://album.example/page');
 assert.equal((await network.fetchPublic({stage:'page'})('https://album.example/page')).status,403);
 await assert.rejects(network.fetchPublic()('https://album.example/image',{headers:{Accept:'image/png',Referer:'https://album.example/page'}}),e=>e.code==='browser-verification');
 assert.equal(network.verification.size,0);await assert.rejects(network.fetchFor(context,'https://album.example/page')('https://album.example/image'));assert.equal(requests.length,3);
});
test('浏览器会话只使用Session内Cookie，不转发调用者Cookie、鉴权或伪造UA',async()=>{const {network,requests}=setup(()=>new Response(new Uint8Array([1]),{headers:{'Content-Type':'image/jpeg'}}));const context=await network.authorize('https://album.example/a');await network.fetchFor(context,'https://album.example/a')('https://images.example/a.jpg',{headers:{Cookie:'not-forwarded',Authorization:'not-forwarded',Referer:'https://album.example/a','User-Agent':'Node UA',Accept:'image/jpeg'}});assert.equal(requests[0].options.credentials,'include');assert.equal(requests[0].options.referrer,'https://album.example/a');assert.equal(requests[0].options.headers['User-Agent'],'Real Chromium');assert.equal(new Headers(requests[0].options.headers).get('cookie'),null);assert.equal(new Headers(requests[0].options.headers).get('authorization'),null);assert.equal(requests[0].options.redirect,'manual');});
test('会话重定向仍阻止内网、本机、元数据及危险协议',async()=>{for(const target of ['http://127.0.0.1/x','http://10.0.0.1/x','http://169.254.169.254/latest','file:///C:/secret','https://user:pass@evil.example/x']){const {network,requests}=setup(()=>new Response(null,{status:302,headers:{location:target}}));const c=await network.authorize('https://album.example/a');await assert.rejects(()=>network.fetchFor(c,'https://album.example/a')('https://album.example/image'));assert.equal(requests.length,1);}});
test('会话访问不为Fake-IP或内网DNS创建通用白名单',async()=>{for(const address of ['198.18.0.2','192.168.0.2','::1']){let sent=0;const network=new BrowserSessionNetwork({getSession:()=>({getUserAgent:()=>'',fetch:()=>{sent++;}}),rateLimits:async()=>({}),setRateLimit:async()=>{},validateUrl:url=>publicUrl(url,{lookup:async()=>[{address}]})});await assert.rejects(()=>network.authorize('https://album.example/'));assert.equal(sent,0);}});
test('Session请求与其他任务共享429等待，提前恢复不产生请求',async()=>{const {network,requests,records}=setup(()=>new Response(null,{status:429,headers:{'Retry-After':'120'}}));const c=await network.authorize('https://album.example/a'),fetch=network.fetchFor(c,'https://album.example/a');await fetch('https://album.example/image');assert.ok(records['album.example']>Date.now()+110000);await assert.rejects(()=>fetch('https://album.example/next'),e=>e.code==='rate-limited');assert.equal(requests.length,1);});
test('403或图片返回验证HTML只请求一次，同源后续请求保持暂停',async()=>{for(const response of [()=>new Response(null,{status:403}),()=>new Response('<html>verify</html>',{headers:{'Content-Type':'text/html'}})]){const {network,requests}=setup(response);const c=await network.authorize('https://album.example/a'),fetch=network.fetchFor(c,'https://album.example/a');await assert.rejects(()=>fetch('https://images.example/a',{headers:{Accept:'image/jpeg'}}),e=>e.code==='browser-verification');await assert.rejects(()=>fetch('https://images.example/b'),e=>e.code==='browser-verification');assert.equal(requests.length,1);await network.authorize('https://album.example/a');await assert.rejects(()=>fetch('https://images.example/a',{headers:{Accept:'image/jpeg'}}));assert.equal(requests.length,2);}});
test('恢复的网络上下文不能被换到另一来源或任意分区',async()=>{const {network}=setup(()=>new Response('ok'));await assert.rejects(async()=>network.fetchFor({type:'browser-session',partition:'persist:other',sourceOrigin:'https://album.example'},'https://album.example/a'));await assert.rejects(async()=>network.fetchFor({type:'browser-session',partition:'persist:tuxia-browser',sourceOrigin:'https://album.example'},'https://other.example/a'));});
test('Fake-IP仅在已有本机代理与独立公开DNS都确认后使用Session，DNS核对不携带Cookie',async()=>{const seen=[],cache=new Map(),browser={resolveProxy:async()=> 'PROXY 127.0.0.1:7890',fetch:async(url,options)=>{seen.push({url,options});const u=new URL(url),type=Number(u.searchParams.get('type'));assert.equal(u.origin,'https://cloudflare-dns.com');return Response.json({Status:0,Question:[{name:'album.example',type}],Answer:type===1?[{type:1,data:'8.8.8.8',TTL:30}]:[]});}};const lookup=async()=>[{address:'198.18.0.22'}];await validateSessionUrl('https://album.example/a',browser,cache,lookup);await validateSessionUrl('https://album.example/b',browser,cache,lookup);assert.equal(seen.length,2);assert.ok(seen.every(r=>r.options.credentials==='omit'&&r.options.redirect==='error'));});
test('独立DNS为内网、空结果、失败或代理为DIRECT时仍拦截Fake-IP',async()=>{for(const variant of ['private','empty','failure','direct']){let sent=0;const browser={resolveProxy:async()=>variant==='direct'?'DIRECT':'PROXY 127.0.0.1:7890',fetch:async(url)=>{sent++;const type=Number(new URL(url).searchParams.get('type'));return Response.json({Status:variant==='failure'?2:0,Question:[{name:'album.example',type}],Answer:variant==='empty'?[]:[{type:1,data:'192.168.1.5',TTL:30}]});}};await assert.rejects(()=>validateSessionUrl('https://album.example/a',browser,new Map(),async()=>[{address:'198.18.0.8'}]));if(variant==='direct')assert.equal(sent,0);}});

test('混合Fake-IP与公网IPv6仅在明确本机代理及独立DNS核验后通过',async()=>{
 let sent=0;const browser={resolveProxy:async()=> 'PROXY 127.0.0.1:7890',fetch:async url=>{sent++;const type=Number(new URL(url).searchParams.get('type'));return Response.json({Status:0,Question:[{name:'album.example',type}],Answer:type===1?[{type:1,data:'8.8.8.8',TTL:30}]:[]});}};
 const lookup=async()=>[{address:'198.18.0.22'},{address:'2606:4700:4700::1111'}];
 await validateSessionUrl('https://album.example/a',browser,new Map(),lookup);assert.equal(sent,2);
 // Legacy callers do not inherit the new Session-only mixed-answer exception.
 await assert.rejects(publicUrl('https://album.example/a',{lookup,proxyFakeIp:async()=>true}));
});
test('混合DNS中的真实内网、异常代理及DIRECT不因TUN软件存在而放行',async()=>{
 for(const addresses of [['198.18.0.22','192.168.1.3'],['198.18.0.22','::1'],['198.18.0.22','169.254.169.254']]){
  let calls=0;const browser={resolveProxy:async()=>{calls++;return 'PROXY 127.0.0.1:7890'},fetch:()=>{throw Error('must not fetch')}};
  await assert.rejects(validateSessionUrl('https://album.example/',browser,new Map(),async()=>addresses.map(address=>({address}))),/内网/);assert.equal(calls,0);
 }
 for(const route of ['DIRECT','PROXY 192.168.1.3:7890','PROXY 127.0.0.1:7890; DIRECT']){
  let sent=0;await assert.rejects(validateSessionUrl('https://album.example/',{resolveProxy:async()=>route,fetch:()=>{sent++;}},new Map(),async()=>[{address:'198.18.0.22'},{address:'8.8.8.8'}],{resourceKind:'page'}),e=>e.code==='proxy-route-unverified'&&/网页域名/.test(e.message));assert.equal(sent,0);
 }
});
test('代理核验完成前路由发生变化时拒绝，不复用先前许可',async()=>{
 let calls=0;const browser={resolveProxy:async()=>++calls===1?'PROXY 127.0.0.1:7890':'DIRECT',fetch:async url=>Response.json({Status:0,Question:[{name:'album.example',type:+new URL(url).searchParams.get('type')}],Answer:[{type:1,data:'8.8.8.8',TTL:30}]})};
 await assert.rejects(validateSessionUrl('https://album.example/',browser,new Map(),async()=>[{address:'198.18.0.22'}]),/代理路径发生变化/);
});
test('普通公网不需要代理，网页与图片拒绝提示各自标明资源类型',async()=>{
 const browser={resolveProxy:()=>{throw Error('not needed')}};await validateSessionUrl('https://album.example/',browser,new Map(),async()=>[{address:'8.8.8.8'}]);
 for(const [resourceKind,label]of [['page','网页域名'],['image','图片域名']])await assert.rejects(validateSessionUrl('https://album.example/',{resolveProxy:async()=> 'DIRECT'},new Map(),async()=>[{address:'198.18.0.22'}],{resourceKind}),e=>e.message.startsWith(label)&&/DIRECT/.test(e.message));
});

test('主公开DNS传输失败才使用可信备用；备用完整核验两类地址并复用TTL',async()=>{
 const seen=[],cache=new Map(),browser={resolveProxy:async()=> 'PROXY 127.0.0.1:7890',fetch:async(value,options)=>{
  const u=new URL(value);seen.push(u.host);assert.equal(options.credentials,'omit');assert.equal(options.cache,'no-store');assert.equal(options.redirect,'error');
  if(u.host==='cloudflare-dns.com')throw new TypeError('synthetic connection failure');
  assert.equal(u.host,'dns.google');const type=+u.searchParams.get('type');return Response.json({Status:0,Question:[{name:'album.example.',type}],Answer:type===1?[{type:1,data:'8.8.8.8',TTL:60}]:[]});
 }};
 await validateSessionUrl('https://album.example/a',browser,cache,async()=>[{address:'198.18.0.7'}]);
 await validateSessionUrl('https://album.example/b',browser,cache,async()=>[{address:'198.18.0.7'}]);assert.equal(seen.length,4);assert.equal(cache.size,1);
});
test('公开DNS的明确拒绝、不完整或不安全结果不能通过备用服务洗白',async()=>{
 for(const variant of ['private','wrong-question','nxdomain','truncated','empty','disabled-validation','rate-limit']){
  const seen=[],browser={resolveProxy:async()=> 'PROXY 127.0.0.1:7890',fetch:async value=>{
   const u=new URL(value);seen.push(u.host);if(u.host!=='cloudflare-dns.com')throw Error('must not use backup');const type=+u.searchParams.get('type');
   if(variant==='rate-limit')return new Response(null,{status:429,headers:{'Retry-After':'60'}});
   return Response.json({Status:variant==='nxdomain'?3:0,TC:variant==='truncated',CD:variant==='disabled-validation',Question:[{name:variant==='wrong-question'?'other.example':'album.example',type}],Answer:variant==='empty'?[]:[{type,data:variant==='private'?'192.168.1.1':type===1?'8.8.8.8':'2606:4700:4700::1111',TTL:60}]});
  }};
  await assert.rejects(validateSessionUrl('https://album.example/a',browser,new Map(),async()=>[{address:'198.18.0.7'}]),e=>e.code==='dns-verification-failed');assert.ok(seen.every(h=>h==='cloudflare-dns.com'));
 }
});
test('所有可信公开DNS都不可达时有限失败并清除失败许可',async()=>{
 let sent=0;const cache=new Map(),browser={resolveProxy:async()=> 'PROXY 127.0.0.1:7890',fetch:async()=>{sent++;throw Object.assign(new Error('connection timed out'),{name:'TimeoutError'});}};
 await assert.rejects(validateSessionUrl('https://album.example/a',browser,cache,async()=>[{address:'198.18.0.7'}]),e=>e.code==='dns-verification-failed');assert.equal(sent,4);assert.equal(cache.size,0);
});

test('DNS请求共享每服务八秒预算，正文超时后只做一次备用核验',async()=>{
 const seen=[],signals=[],browser={resolveProxy:async()=> 'PROXY 127.0.0.1:7890',fetch:async(value,options)=>{
  const u=new URL(value),type=+u.searchParams.get('type');seen.push(u.host);
  if(u.host==='cloudflare-dns.com'){signals.push(options.signal);return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'));options.signal.addEventListener('abort',()=>c.error(new Error('aborted')),{once:true});}}));}
  return Response.json({Status:0,Question:[{name:'album.example',type}],Answer:type===1?[{type:1,data:'8.8.8.8',TTL:60}]:[]});
 }};
 await validateSessionUrl('https://album.example/a',browser,new Map(),async()=>[{address:'198.18.0.7'}]);assert.equal(seen.length,4);assert.equal(signals[0],signals[1]);assert.ok(signals.every(s=>s.aborted));
});

test('192.0.77.2公网CDN不被192.0.0/24误伤，保留特殊用途及内网拦截',async()=>{
 const {privateAddress}=require('../src/main/chapter-network.cjs');
 assert.equal(privateAddress('192.0.77.2'),false);assert.equal(privateAddress('::ffff:192.0.77.2'),false);
 for(const ip of ['192.0.0.1','192.0.2.1','192.168.1.1','198.18.0.1','127.0.0.1','169.254.169.254'])assert.equal(privateAddress(ip),true);
 const browser={resolveProxy:async()=> 'PROXY 127.0.0.1:7890',fetch:async value=>{const type=+new URL(value).searchParams.get('type');return Response.json({Status:0,Question:[{name:'i0.wp.com',type}],Answer:type===1?[{type:1,data:'192.0.77.2',TTL:60}]:[]});}};
 await validateSessionUrl('https://i0.wp.com/legal-fixture',browser,new Map(),async()=>[{address:'198.18.0.7'}],{resourceKind:'image'});
});
