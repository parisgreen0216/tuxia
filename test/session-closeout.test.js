import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import sync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),{GalleryTaskService}=require('../src/main/gallery-task-service.cjs');
test('429确认后在磁盘写入完成前立即阻止请求，并发站点等待不会互相覆盖',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-rate-atomic-'));
 try{let release;const slowWrite=new Promise(r=>release=r);const service=new GalleryTaskService({rateLimitPath:path.join(root,'limits.json'),fs:{...fs,writeFile:async(...args)=>{await slowWrite;return fs.writeFile(...args);}}});
  const now=Date.now(),a=service.setRateLimit('a.example',now+30000),b=service.setRateLimit('b.example',now+60000);
  const memory=await service.rateLimits();assert.equal(memory['a.example'],now+30000);assert.equal(memory['b.example'],now+60000);
  release();await Promise.all([a,b]);const disk=JSON.parse(await fs.readFile(path.join(root,'limits.json')));assert.equal(disk['a.example'],now+30000);assert.equal(disk['b.example'],now+60000);
  await service.setRateLimit('a.example',now+1000);assert.equal((await service.rateLimits())['a.example'],now+30000);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
test('永久隔离拒绝正式配置、下载路径及缓存路径，所有Electron入口默认安装保护',()=>{
 const guard=require('./test-isolation.cjs').install();
 for(const file of [path.join(os.homedir(),'AppData/Roaming/tuxia/Network/Cookies'),path.join(os.homedir(),'Desktop/personal.jpg'),'F:\\泡泡桃\\Manga\\魯蛇社畜的金手指\\001.jpg'])assert.throws(()=>guard.check(file),e=>e.code==='test-isolation');
 for(const name of sync.readdirSync('test').filter(n=>/^electron-.*\.cjs$/.test(n)))assert.ok(sync.readFileSync(path.join('test',name),'utf8').startsWith("require('./test-isolation.cjs').install();"),name);
});
test('缓存批次登记期间取消不丢失，且不能并行启动另一内容校验',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'tuxia-cache-cancel-early-'));
 try{let release,requests=0;const gate=new Promise(r=>release=r),service=new GalleryTaskService({cacheRoot:path.join(root,'cache'),managerFactory:()=>({fetch:async()=>{requests++;throw Error('Cancelled check must not fetch');}})});
  const register=service.candidateCache.bind(service);service.candidateCache=async(...args)=>{await gate;return register(...args);};
  const params={galleryUrl:'https://album.example/',items:[{url:'https://cdn.example/image',sourcePage:'https://album.example/'}]};
  const active=service.prepareCache(params);assert.equal(service.cacheBusy,true);await assert.rejects(service.prepareCache(params),/当前无法/);service.cancelCache();release();
  const result=await active;assert.equal(result.cancelled,true);assert.equal(result.results.length,0);assert.equal(requests,0);assert.equal(service.cacheBusy,false);
 }finally{await fs.rm(root,{recursive:true,force:true});}
});
