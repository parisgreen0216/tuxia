import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {groupSimilarImages,hashDistance,gridDistance} from '../src/renderer/image-similarity.js';
const require=createRequire(import.meta.url),{samples}=require('./similarity-samples.cjs'),{imageFeatures}=require('../src/main/image-similarity.cjs');
test('完整原图pHash+dHash：压缩、缩放和格式变体，保留不同姿势与不同场景',async()=>{
 const images=await samples(),features=await Promise.all(images.map(imageFeatures));
 const distances=features.map(f=>({p:hashDistance(features[0].phash,f.phash),d:hashDistance(features[0].dhash,f.dhash),r:gridDistance(features[0].grid,f.grid)}));
 console.log(JSON.stringify({sampleDistances:distances}));
 for(const i of [1,2,3])assert.ok(distances[i].p<=8&&distances[i].d<=12);
 assert.ok(distances[6].p>8||distances[6].d>12||distances[6].r>4);assert.ok(distances[7].p>8||distances[7].d>12||distances[7].r>4);
});
test('相似分组不传递合并，也不改变选择与排序',async()=>{
 const items=[0,1,2].map(id=>({id,url:String(id),selected:id!==1,order:id}));
 const before=JSON.stringify(items),features=new Map([[0,{url:'0',phash:'0000000000000000',dhash:'0000000000000000'}],[1,{url:'1',phash:'000000000000000f',dhash:'0000000000000000'}],[2,{url:'2',phash:'00000000000000ff',dhash:'0000000000000000'}]]);
 const groups=await groupSimilarImages(items,features,'strict');assert.deepEqual(groups.map(g=>g.map(i=>i.id)),[[0,1]]);assert.equal(JSON.stringify(items),before);
});
test('大量不匹配候选仍让出执行并响应取消',async()=>{
 const {createHash}=require('node:crypto');
 const items=Array.from({length:300},(_,id)=>({id,url:String(id)}));
 const features=new Map(items.map(item=>{const hash=createHash('sha256').update(item.url).digest('hex');return[item.id,{url:item.url,phash:hash.slice(0,16),dhash:hash.slice(16,32),grid:Array(256).fill(0)}];}));
 let cancelled=false;const timer=setTimeout(()=>{cancelled=true;},0);
 await groupSimilarImages(items,features,'strict',()=>cancelled);
 clearTimeout(timer);assert.equal(cancelled,true);
});
