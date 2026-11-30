import { collectImageGroupsFromDocument } from './collector.js';
import { normalizeGalleryTitle } from './gallery-detector.js';

export function isTuzacAlbumUrl(value) {
  try{const u=new URL(value);return u.protocol==='https:'&&/^(?:www\.)?tuzac\.com$/i.test(u.hostname)&&/^\/file\/[^/]+\/\d+\/?$/.test(u.pathname);}catch{return false;}
}
export function analyzeTuzacPage(html,pageUrl,{parser=new DOMParser(),pageNumber}={}) {
  const doc=parser.parseFromString(html,'text/html'),roots=[...doc.querySelectorAll('article.file .file-detail')];
  if(roots.length!==1||!roots[0].querySelector('.image-loading-box img'))throw new Error('相册正文结构已变化，无法确认图片范围，请手动选择');
  const root=roots[0],body=root.cloneNode(false);for(const box of root.querySelectorAll('.image-loading-box'))body.append(box.cloneNode(true));
  const collected=collectImageGroupsFromDocument(body,pageUrl,{preserveImagePositions:true}),current=new URL(pageUrl),links=new Map();
  for(const a of doc.querySelectorAll('#pager a[href]')){
    const number=Number(a.textContent.trim());if(!Number.isSafeInteger(number)||number<1||number>50)continue;
    const url=new URL(a.getAttribute('href'),pageUrl);url.hash='';
    if(url.origin!==current.origin||url.pathname!==current.pathname)continue;
    if(!links.has(number))links.set(number,url.href);
  }
  const pagination=[...links].map(([number,url])=>({number,url})).sort((a,b)=>a.number-b.number);
  let inferred=null;for(const [key,value]of current.searchParams){if(!/^\d+$/.test(value))continue;const agreeing=pagination.filter(p=>new URL(p.url).searchParams.get(key)===String(p.number));if(agreeing.length>=2){inferred=Number(value);break;}}
  if(!inferred)inferred=pagination.find(p=>p.url===current.href)?.number||1;
  const title=normalizeGalleryTitle(doc.querySelector('h1')?.textContent||doc.title),declaredImages=Number(/\b(\d+)\s*(?:P\b|张|images?|photos?)/i.exec(title)?.[1])||null;
  return {title,fullTitle:normalizeGalleryTitle(doc.title),pageUrl,pageNumber:pageNumber??inferred,inferredPageNumber:inferred,images:collected.images,pagination,declaredPages:Math.max(inferred,...pagination.map(p=>p.number)),declaredImages,externalResources:0,confidence:'high',group:{tag:root.tagName,identity:'article.file .file-detail .image-loading-box',count:collected.images.length,branches:body.children.length},warnings:[]};
}
