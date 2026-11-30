export const SIMILARITY_LEVELS={strict:{p:4,d:6,r:2},standard:{p:8,d:12,r:4},loose:{p:12,d:20,r:7}};
export function gridDistance(a,b){if(!a||!b||a.length!==256||b.length!==256)return 0;return Math.sqrt(a.reduce((n,v,i)=>n+(v-b[i])**2,0)/256);}
export function hashDistance(a,b){let n=BigInt(`0x${a}`)^BigInt(`0x${b}`),count=0;while(n){n&=n-1n;count++;}return count;}
// Every pair in a group must pass: no transitive A~B~C merging.
export async function groupSimilarImages(items,features,level='standard',cancelled=()=>false){
 const threshold=SIMILARITY_LEVELS[level]||SIMILARITY_LEVELS.standard,groups=[];
 const valid=items.filter(item=>{const f=features.get(item.id);return f?.url===item.url&&/^[0-9a-f]{16}$/.test(f.phash||'')&&/^[0-9a-f]{16}$/.test(f.dhash||'');});
 let operations=0;
 const matches=(a,b)=>{const x=features.get(a.id),y=features.get(b.id);return hashDistance(x.phash,y.phash)<=threshold.p&&hashDistance(x.dhash,y.dhash)<=threshold.d&&gridDistance(x.grid,y.grid)<=threshold.r;};
 for(const item of valid){
  if(cancelled())return [];
  let target=null;
  for(const group of groups){let match=true;for(const member of group){if(++operations%1000===0){await new Promise(r=>setTimeout(r,0));if(cancelled())return [];}if(!matches(item,member)){match=false;break;}}if(match){target=group;break;}}
  if(target)target.push(item);else groups.push([item]);
 }
 return groups.filter(group=>group.length>1);
}
