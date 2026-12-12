const fs=require('node:fs/promises'),crypto=require('node:crypto');
// No URLs, query parameters, headers, Cookie or session values are persisted.
class ImageRequestDiagnostics {
  constructor(){this.file=null;this.chain=Promise.resolve();this.salt=crypto.randomBytes(32);this.seen=new Map();}
  record(input){
    if(!this.file)return;
    const events=['request','response','cache-hit','joined','rate-limit','rate-block','resume','error'];
    const stages=['page','probe','preview','content-check','similarity','download','native-preview'];
    if(!events.includes(input.event))return;
    const row={time:new Date().toISOString(),event:input.event,stage:stages.includes(input.stage)?input.stage:'download'};
    if(input.url)try{const u=new URL(input.url);row.host=u.host;row.resource=crypto.createHmac('sha256',this.salt).update(JSON.stringify([u.href,input.sourcePage||null,input.context||null])).digest('hex').slice(0,24);}catch{return;}
    if(row.event==='request'){row.attempt=(this.seen.get(row.resource)||0)+1;row.repeated=row.attempt>1;this.seen.set(row.resource,row.attempt);if(this.seen.size>10000)this.seen.delete(this.seen.keys().next().value);}
    if(Number.isInteger(input.status)&&input.status>=100&&input.status<=599)row.status=input.status;
    if(Number.isSafeInteger(input.retryAt))row.retryAt=input.retryAt;
    if(['request','headers','body'].includes(input.phase))row.phase=input.phase;
    if(Number.isSafeInteger(input.durationMs)&&input.durationMs>=0)row.durationMs=input.durationMs;
    for(const key of ['code','causeCode'])if(typeof input[key]==='string'&&/^[A-Za-z0-9_-]{2,64}$/.test(input[key]))row[key]=input[key];
    if(typeof input.retryAfter==='string')row.retryAfter=/^\d{1,12}$|^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(input.retryAfter.trim())?input.retryAfter.trim():'unrecognized';
    if(['retry-after','default-wait','waiting','wait-ended'].includes(input.reason))row.reason=input.reason;
    this.chain=this.chain.catch(()=>{}).then(async()=>{const size=await fs.stat(this.file).then(s=>s.size,()=>0);if(size>2*1024*1024)await fs.rename(this.file,this.file+'.1').catch(()=>{});await fs.appendFile(this.file,JSON.stringify(row)+'\n');}).catch(()=>{});
  }
  async flush(){await this.chain;}
}
module.exports={ImageRequestDiagnostics};
