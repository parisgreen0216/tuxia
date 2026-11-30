import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
const { audit }=createRequire(import.meta.url)('../scripts/audit-soak-validity.cjs');

test('长测验收拒绝包含休眠空档或源码变化的伪通过结果',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'tuxia-soak-validator-'));
 try{
  const code=path.join(root,'fixture.cjs');fs.writeFileSync(code,'original');
  const expected=crypto.createHash('sha256').update('original').digest('hex'),start=Date.parse('2026-11-29T00:00:00Z');
  fs.writeFileSync(path.join(root,'started.json'),JSON.stringify({start:new Date(start).toISOString(),sourceHashes:{[code]:expected}}));
  fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({ok:true,sourceUnchanged:true,elapsedMs:7200000,cycles:240,savedFiles:700,failures:[]}));
  const samples=Array.from({length:721},(_,i)=>({at:new Date(start+i*10000).toISOString(),elapsedMs:i*10000,totalWorkingSetKiB:400000,heartbeat:{max:60},cache:{files:0},output:{tmp:0}}));
  fs.writeFileSync(path.join(root,'samples.jsonl'),samples.map(s=>JSON.stringify(s)).join('\n'));
  assert.equal(audit(root).canReuseFor2HourAcceptance,true);
  fs.writeFileSync(path.join(root,'samples.jsonl'),[samples[0],samples[1],samples.at(-1)].map(s=>JSON.stringify(s)).join('\n'));
  const interrupted=audit(root);assert.equal(interrupted.canReuseFor2HourAcceptance,false);assert.equal(interrupted.longestContinuousMs,10000);assert.equal(interrupted.gaps.length,1);
  fs.writeFileSync(path.join(root,'samples.jsonl'),samples.map(s=>JSON.stringify(s)).join('\n'));fs.writeFileSync(code,'changed');
  assert.equal(audit(root).canReuseFor2HourAcceptance,false);assert.equal(audit(root).currentCodeMatches,false);
 }finally{fs.rmSync(root,{recursive:true,force:true});}
});
