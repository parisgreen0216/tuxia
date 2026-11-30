const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function audit(root){
 root=path.resolve(root);const read=name=>JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
 const start=read('started.json'),result=fs.existsSync(path.join(root,'result.json'))?read('result.json'):null;
 const samples=fs.readFileSync(path.join(root,'samples.jsonl'),'utf8').trim().split('\n').filter(Boolean).map(l=>JSON.parse(l));
 const gaps=[],segments=[];let left=Date.parse(start.start),previous=left;
 for(const s of samples){const t=Date.parse(s.at),delta=t-previous;if(delta>30000||delta<0){segments.push({start:new Date(left).toISOString(),end:new Date(previous).toISOString(),ms:previous-left});gaps.push({from:new Date(previous).toISOString(),to:s.at,ms:delta});left=t;}previous=t;}
 segments.push({start:new Date(left).toISOString(),end:new Date(previous).toISOString(),ms:previous-left});
 const codeDifferences=[];for(const [file,expected]of Object.entries(start.sourceHashes||{})){try{const actual=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');if(actual!==expected)codeDifferences.push({file,expected,actual});}catch(error){codeDifferences.push({file,error:error.code});}}
 const longest=Math.max(0,...segments.map(s=>s.ms)),active=segments.reduce((n,s)=>n+s.ms,0);
 const report={root,reportedElapsedMs:result?.elapsedMs,observedActiveMs:active,longestContinuousMs:longest,gaps,segments,currentCodeMatches:codeDifferences.length===0,codeDifferences,cycles:result?.cycles,savedFiles:result?.savedFiles,failures:result?.failures,maxObservedHeartbeatMs:Math.max(0,...samples.map(s=>s.heartbeat?.max||0)),memoryMiB:{first:samples[0]?.totalWorkingSetKiB/1024,last:samples.at(-1)?.totalWorkingSetKiB/1024,peak:Math.max(...samples.map(s=>s.totalWorkingSetKiB))/1024},finalCache:samples.at(-1)?.cache,finalOutput:samples.at(-1)?.output};
 report.canReuseFor2HourAcceptance=!!(result?.ok&&result.sourceUnchanged&&report.currentCodeMatches&&gaps.length===0&&longest>=7200000&&result.failures.length===0);
 return report;
}
module.exports={audit};
if(require.main===module){const report=audit(process.argv[2]);fs.writeFileSync(path.join(report.root,'validity-audit.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report));}
