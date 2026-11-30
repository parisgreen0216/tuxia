const sharp = require('sharp');
// 63 low-frequency AC coefficients; DC (average brightness) is excluded.
async function imageFeatures(bytes) {
  const {data}=await sharp(bytes,{failOn:'error',limitInputPixels:100000000}).rotate().flatten({background:'#fff'}).greyscale().resize(32,32,{fit:'fill'}).raw().toBuffer({resolveWithObject:true});
  const mean=data.reduce((a,b)=>a+b,0)/data.length;
  if(data.reduce((a,b)=>a+(b-mean)**2,0)/data.length<4)return {version:1,unsupported:'low-detail'};
  const values=[];
  for(let v=0;v<8;v++)for(let u=0;u<8;u++){
    if(!u&&!v)continue;let sum=0;
    for(let y=0;y<32;y++)for(let x=0;x<32;x++)sum+=data[y*32+x]*Math.cos((2*x+1)*u*Math.PI/64)*Math.cos((2*y+1)*v*Math.PI/64);
    values.push(sum);
  }
  const median=[...values].sort((a,b)=>a-b)[31];
  let bits=0n;for(const value of values)bits=(bits<<1n)|BigInt(value>median);
  const small=await sharp(bytes,{failOn:'error',limitInputPixels:100000000}).rotate().flatten({background:'#fff'}).greyscale().resize(9,8,{fit:'fill'}).raw().toBuffer();
  let difference=0n;for(let y=0;y<8;y++)for(let x=0;x<8;x++)difference=(difference<<1n)|BigInt(small[y*9+x]>small[y*9+x+1]);
  const grid=await sharp(bytes,{failOn:'error',limitInputPixels:100000000}).rotate().flatten({background:'#fff'}).greyscale().resize(16,16,{fit:'fill'}).raw().toBuffer();
  const average=grid.reduce((a,b)=>a+b,0)/grid.length;
  return {version:2,phash:bits.toString(16).padStart(16,'0'),dhash:difference.toString(16).padStart(16,'0'),grid:[...grid].map(v=>Math.round(v-average))};
}
module.exports={imageFeatures};
