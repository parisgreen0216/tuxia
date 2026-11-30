const crypto=require('node:crypto');
const transientIds=new WeakMap();
async function sessionCacheContext(browserSession,url){
 let identity=browserSession.storagePath;
 if(!identity){if(!transientIds.has(browserSession))transientIds.set(browserSession,crypto.randomUUID());identity=transientIds.get(browserSession);}
 const cookies=await browserSession.cookies.get({});
 const values=cookies.map(c=>[c.domain,c.path,c.name,c.value,c.secure,c.httpOnly,c.sameSite,c.partitionKey||null]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
 return crypto.createHash('sha256').update(JSON.stringify([identity,await browserSession.resolveProxy(url),values])).digest('hex');
}
module.exports={sessionCacheContext};
