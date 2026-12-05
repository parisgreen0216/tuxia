import { collectImageGroupsFromDocument } from './collector.js';
import { normalizeGalleryTitle } from './gallery-detector.js';

export function isTuzacAlbumUrl(value) {
  try{const u=new URL(value);return u.protocol==='https:'&&/^(?:www\.)?tuzac\.com$/i.test(u.hostname)&&/^\/file\/[^/]+\/\d+\/?$/.test(u.pathname);}catch{return false;}
}
export function sameTuzacAlbum(left,right){try{return isTuzacAlbumUrl(left)&&isTuzacAlbumUrl(right)&&new URL(left).origin===new URL(right).origin&&/\/(\d+)\/?$/.exec(new URL(left).pathname)?.[1]===/\/(\d+)\/?$/.exec(new URL(right).pathname)?.[1];}catch{return false;}}
export function analyzeTuzacPage(html,pageUrl,{parser=new DOMParser(),pageNumber}={}) {
  const doc=parser.parseFromString(html,'text/html'),roots=[...doc.querySelectorAll('article.file .file-detail')];
  if(roots.length!==1||!roots[0].querySelector('.image-loading-box img'))throw new Error('相册正文结构已变化，无法确认图片范围，请手动选择');
  const root=roots[0],body=root.cloneNode(false);for(const box of root.querySelectorAll('.image-loading-box'))body.append(box.cloneNode(true));
  const collected=collectImageGroupsFromDocument(body,pageUrl,{preserveImagePositions:true}),current=new URL(pageUrl),links=new Map();
  const anchors=[...doc.querySelectorAll('#pager a[href]')], numeric=anchors.map(a=>({a,n:Number(a.textContent.trim())})).filter(x=>Number.isSafeInteger(x.n)&&x.n>0);
  let pageKey=null;
  for(const {a} of numeric){const u=new URL(a.getAttribute('href'),pageUrl);for(const [key]of u.searchParams){if(numeric.filter(x=>new URL(x.a.getAttribute('href'),pageUrl).searchParams.get(key)===String(x.n)).length>=2){pageKey=key;break;}}if(pageKey)break;}
  const marked=Number(doc.querySelector('#pager .page-curr')?.textContent.trim());
  let inferred=Number.isSafeInteger(marked)&&marked>0?marked:pageKey?Number(current.searchParams.get(pageKey)):null;
  for(const a of anchors){
    const raw=a.getAttribute('href');if(!raw||raw.startsWith('#'))continue;
    const url=new URL(raw,pageUrl);url.hash='';if(!['http:','https:'].includes(url.protocol)||!sameTuzacAlbum(url.href,current.href))continue;
    const label=a.textContent.trim();let number=Number(label);
    if(!Number.isSafeInteger(number)||number<1){if(!/首页|首[页頁]|前一[页頁]|上一[页頁]|下一[页頁]|末[页頁]|尾[页頁]|first|prev|next|last/i.test(label))continue;number=pageKey?Number(url.searchParams.get(pageKey)):null;}
    if(!Number.isSafeInteger(number)||number<1)continue;
    if(!links.has(number))links.set(number,url.href);
  }
  if(!inferred)inferred=[...links].find(([,u])=>u===current.href)?.[0]||1;
  const pagination=[...links].map(([number,url])=>({number,url})).sort((a,b)=>a.number-b.number);
  const title=normalizeGalleryTitle(doc.querySelector('h1')?.textContent||doc.title),declaredImages=Number(/\b(\d+)\s*(?:P\b|张|images?|photos?)/i.exec(title)?.[1])||null;
  return {title,fullTitle:normalizeGalleryTitle(doc.title),pageUrl,pageNumber:pageNumber??inferred,inferredPageNumber:inferred,images:collected.images,pagination,declaredPages:Math.max(inferred,...pagination.map(p=>p.number)),declaredImages,externalResources:0,confidence:'high',group:{tag:root.tagName,identity:'article.file .file-detail .image-loading-box',count:collected.images.length,branches:body.children.length},warnings:[]};
}
