import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {ImageProbeService}=require('../src/main/image-probe.cjs');
test('窗口关闭取消图片探测后，不再发送延迟的探测消息',async()=>{
 let resolveProbe; const events=[];
 const service=new ImageProbeService({concurrency:1,probeImpl:()=>new Promise(resolve=>{resolveProbe=resolve}),onProgress:p=>events.push(p)});
 const pending=service.probeBatch(['https://example.test/a.jpg'],'a');
 service.cancel();resolveProbe({width:10,height:10,type:'jpg'});
 const result=await pending;
 assert.equal(result.canceled,true);assert.deepEqual(events,[]);
});
