import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from 'linkedom';
import { analyzeGalleryPage } from '../src/renderer/gallery-detector.js';
import { collectGallery } from '../src/renderer/gallery-service.js';
import { applyCandidateProbe } from '../src/renderer/candidate-utils.js';
import { ImageQueue } from '../src/renderer/image-queue.js';

const base='https://example.test/work';
const parser=new DOMParser();
const images=(prefix,count,extra='')=>Array.from({length:count},(_,i)=>`<p><img src="/images/${prefix}${i+1}.webp" ${extra}></p>`).join('');
const page=(html,url=base)=>({html,finalUrl:url});

test('单张查看链接仅包装正文图片地址时不重复抓取详情页',async()=>{
  const html=`<title>作品</title><article class="gallery">${Array.from({length:3},(_,i)=>{
    const src=`https://images.test/${i}.jpg`;
    return `<a href="/view?url=${encodeURIComponent(src)}"><img src="${src}"></a>`;
  }).join('')}</article>`;
  const result=await collectGallery(page(html),{parser,fetchPage:async()=>{throw Error('不应读取单张查看页')}});
  assert.equal(result.complete,true,JSON.stringify(result.failures));
  assert.equal(result.images.length,3);
  assert.equal(result.detailPages,0);
});

for(const start of [1,2,3]) test(`从第${start}页开始按真实导航合并完整相册`,async()=>{
  const build=n=>page(`<title>作品 | Page ${n}/3</title><article class="gallery">${images(`page-${n}-`,3)}</article>
    <nav class="pagination">${n>1?`<a href="?page=${n-1}#top">&lt; Previous</a>`:''}<span class="current">${n}</span>${n<3?`<a href="?page=${n+1}">Next &gt;</a>`:''}</nav>`,`${base}?page=${n}`);
  const seen=[];
  const result=await collectGallery(build(start),{parser,fetchPage:async url=>{seen.push(url);return build(Number(new URL(url).searchParams.get('page')))}});
  assert.equal(result.complete,true,JSON.stringify(result.failures));
  assert.deepEqual(result.pages.map(p=>p.number),[1,2,3]);
  assert.deepEqual(result.images.map(i=>i.sourcePageOrder),[1,1,1,2,2,2,3,3,3]);
  assert.equal(seen.length,2);
  assert.ok(seen.every(url=>!url.includes('#')));
});

test('当前页没有标题页码时，根据真实数字导航一致的参数识别输入页',async()=>{
  const build=n=>page(`<title>作品</title><article class="gallery">${images(`n-${n}-`,3)}</article><nav class="pagination"><a href="?part=1">1</a><a href="?part=3">3</a></nav>`,`${base}?part=${n}`);
  const result=await collectGallery(build(2),{parser,fetchPage:async url=>build(Number(new URL(url).searchParams.get('part')))});
  assert.equal(result.complete,true,JSON.stringify(result.failures));
  assert.deepEqual(result.pages.map(p=>p.number),[1,2,3]);
});

test('正文重复结构优先于推荐图，选择状态与顺序由统一条目表示',()=>{
  const html=`<title>作品 4 photos</title><header><img src="/logo.png"></header>
    <article class="post-content">${images('body-',4)}</article>
    <aside class="related-posts">${images('related-',7)}</aside>`;
  const result=analyzeGalleryPage(html,base,{parser});
  assert.equal(result.confidence,'high');
  assert.equal(result.images.length,4);
  assert.deepEqual(result.images.map(item=>item.order),[0,1,2,3]);
  assert.ok(result.images.every(item=>item.selected));
  assert.ok(result.images.every(item=>item.url.includes('/body-')));
});

test('推荐图先出现且与正文同CDN时，不得用页面首图代替相册正文',()=>{
 const html=`<title>冬装相册 | Page 1/3</title><div class="fullcontent">
 <ul class="popular-posts">${Array.from({length:12},(_,i)=>`<li><a href="/other-album/${i}"><img src="https://cdn.example/recommend-${i}.jpg"></a></li>`).join('')}</ul>
 <div class="video_block"><div class="contentme">${Array.from({length:12},(_,i)=>`<a href="https://cdn.example/body-${i}.jpg"><img src="https://cdn.example/body-${i}.jpg?w=640"></a>`).join('')}</div></div></div>`;
 const doc=parser.parseFromString(html,'text/html');assert.match(doc.querySelector('img').src,/recommend-/);
 const result=analyzeGalleryPage(html,base,{parser});assert.equal(result.images.length,12);assert.equal(result.confidence,'high');
 assert.ok(result.images.every(i=>i.url.includes('/body-')));assert.ok(result.images.every(i=>!i.url.includes('/recommend-')));
});

test('data-full、srcset、picture/source与图片父链接进入同一候选集',()=>{
  const html=`<article class="photo-content"><div class="gallery">
    ${Array.from({length:4},(_,i)=>`<a href="/large/${i+1}.jpg"><picture><source srcset="/sizes/${i+1}-large.webp 2000w"><img src="/thumb/${i+1}.webp" data-full="/full/${i+1}.jpg" data-original="/original/${i+1}.jpg"></picture></a>`).join('')}
    </div></article>`;
  const result=analyzeGalleryPage(html,base,{parser});
  assert.equal(result.images.length,4);
  const sources=new Set(result.images[0].candidates.map(candidate=>candidate.sourceType));
  for(const source of ['src','data-full','data-original','picture-source','anchor-image']) assert.ok(sources.has(source),source);
  const first=result.images[0];
  for(const candidate of first.candidates){
    applyCandidateProbe(first,{ok:true,url:candidate.url,width:candidate.sourceType==='data-full'?6000:800,height:candidate.sourceType==='data-full'?4000:600,format:'jpeg'});
  }
  assert.match(first.url,/\/full\/1\.jpg$/);
  assert.equal(first.width,6000);
});

test('较大候选访问失败时回退到已验证的展示图',()=>{
  const html=`<article class="gallery">${Array.from({length:4},(_,i)=>`<img src="/preview/${i}.jpg" data-full="/full/${i}.jpg">`).join('')}</article>`;
  const first=analyzeGalleryPage(html,base,{parser}).images[0];
  const larger=first.candidates.find(candidate=>candidate.sourceType==='data-full');
  const preview=first.candidates.find(candidate=>candidate.sourceType==='src');
  applyCandidateProbe(first,{ok:false,url:larger.url});
  applyCandidateProbe(first,{ok:true,url:preview.url,width:1200,height:1600,format:'jpeg'});
  assert.equal(first.url,preview.url);
  assert.equal(first.mayNotBeOriginal,true);
});

test('只从真实分页链接发现页面，隐藏中间页可从后页发现并按页序合并',async()=>{
  const first=page(`<title>作品 ( Page 1 / 3 )</title><h1>作品</h1><article class="article-content">${images('a-',3)}</article>
    <nav class="pagination"><a href="?page=1">1</a><a href="?page=3">3</a></nav>`);
  const second=page(`<title>作品 ( Page 2 / 3 )</title><h1>作品</h1><article class="article-content">${images('b-',4)}</article>`,`${base}?page=2`);
  const third=page(`<title>作品 ( Page 3 / 3 )</title><h1>作品</h1><article class="article-content">${images('c-',2)}</article>
    <nav class="pagination"><a href="?page=2">2</a></nav>`,`${base}?page=3`);
  const requested=[];
  const result=await collectGallery(first,{parser,fetchPage:async url=>{
    requested.push(url);
    return url.endsWith('page=3')?third:second;
  }});
  assert.equal(result.complete,true);
  assert.deepEqual(requested,[`${base}?page=3`,`${base}?page=2`]);
  assert.deepEqual(result.pages.map(item=>item.count),[3,4,2]);
  assert.deepEqual(result.images.map(item=>item.sourcePageOrder),[1,1,1,2,2,2,2,3,3]);
  assert.deepEqual(result.images.map(item=>item.order),Array.from({length:9},(_,i)=>i));
});

test('缺页、失败页和跳到另一篇文章不能伪装完整',async()=>{
  const html=`<title>作品 ( Page 1 / 3 )</title><h1>作品</h1><article class="gallery">${images('a-',3)}</article>
    <nav class="pagination"><a href="?page=2">2</a><a href="?page=3">3</a></nav>`;
  const result=await collectGallery(page(html),{parser,fetchPage:async url=>{
    if(url.endsWith('page=2'))throw new Error('HTTP 403');
    return page(`<title>另一篇</title><h1>另一篇</h1><article class="gallery">${images('wrong-',4)}</article>`,url);
  }});
  assert.equal(result.complete,false);
  assert.deepEqual(result.failures.map(item=>item.number),[2,3]);
  assert.equal(result.images.length,3);
});

test('分页重定向回首页不能被当作新的一页',async()=>{
  const html=`<title>作品</title><h1>作品</h1><article class="gallery">${images('a-',3)}</article><nav class="pagination"><a href="?page=2">2</a></nav>`;
  const result=await collectGallery(page(html),{parser,fetchPage:async()=>page(html)});
  assert.equal(result.complete,false);
  assert.match(result.failures[0].error,/跳回/);
});

test('跨页重复源地址保留原位置并提示，外部资源只提示不请求',async()=>{
  const html=`<title>作品</title><h1>作品</h1><article class="gallery">${images('a-',3)}</article>
    <nav class="pagination"><a href="?page=2">2</a></nav><a href="https://files.example/album.rar">Download</a>`;
  const next=page(`<title>作品</title><h1>作品</h1><article class="gallery"><img src="/images/a-3.webp">${images('b-',3)}</article>`,`${base}?page=2`);
  const result=await collectGallery(page(html),{parser,fetchPage:async()=>next});
  assert.equal(result.images.length,7);
  assert.equal(result.duplicateSources.length,1);
  assert.equal(result.externalResources,1);
  assert.ok(result.warnings.some(note=>note.includes('外部下载入口')));
});

test('保留图片数量上限，但第31页不会因固定页数限制被跳过',async()=>{
  const html=`<title>作品 ( Page 1 / 31 )</title><h1>作品</h1><article class="gallery">${images('a-',5)}</article>
    <nav class="pagination"><a href="?page=31">31</a></nav>`;
  let requests=0;const result=await collectGallery(page(html),{parser,fetchPage:async()=>{requests++;throw new Error('模拟分页失败');},maxImages:3});assert.equal(requests,1);
  assert.equal(result.complete,false);
  assert.equal(result.images.length,3);
  assert.ok(result.warnings.some(note=>note.includes('安全上限')));
});

test('共同父容器包含正文与同尺寸推荐图时选择独立重复正文组',()=>{
  const html=`<title>作品 5 photos</title><main class="main-content"><div class="container set-detail-page">
    <div class="gallery-grid">${images('body-',5)}</div>
    <div class="related-sets">${images('other-',4)}</div>
  </div></main>`;
  const result=analyzeGalleryPage(html,base,{parser});
  assert.equal(result.images.length,5);
  assert.ok(result.images.every(item=>item.url.includes('body-')));
  assert.match(result.group.identity,/gallery-grid/);
});

test('文章正文内的画廊与末尾推荐图分组，候选图不额外占位',()=>{
  const body=Array.from({length:12},(_,index)=>`<dl><dt><img src="/thumb/${index}.webp" data-full="/full/${index}.webp"></dt></dl>`).join('');
  const html=`<title>作品 12 photos</title><article class="post"><div class="entry-content single-page">
    <div class="gallery">${body}</div><div class="suggestions">${images('related-',4)}</div>
  </div></article>`;
  const result=analyzeGalleryPage(html,base,{parser});
  assert.equal(result.images.length,12);
  assert.match(result.group.identity,/gallery/);
  assert.equal(result.images[0].candidates.length,2);
});

test('页脚推荐图数量超过正文末页时仍选择正文组',()=>{
  const html=`<title>作品 ( Page 4 / 4 )</title><h1>作品</h1><div class="main-body container view-item">
    <div class="article content"><div class="article-fulltext">${images('page4-',6)}</div></div>
    <div class="bottom-articles"><div class="blog">${images('unrelated-',20)}</div></div>
  </div>`;
  const result=analyzeGalleryPage(html,`${base}?page=4`,{parser,pageNumber:4});
  assert.equal(result.images.length,6);
  assert.ok(result.images.every(item=>item.url.includes('page4-')));
});

test('同一分页链接多次出现只读取一次，末页6张按原页位合并',async()=>{
  const first=page(`<title>作品 ( Page 1 / 2 )</title><h1>作品</h1><article class="article-fulltext">${images('first-',20)}</article>
    <nav class="pagination"><a href="?page=2">2</a><a href="?page=2">Next</a></nav>`);
  const second=page(`<title>作品 ( Page 2 / 2 )</title><h1>作品</h1><article class="article-fulltext">${images('last-',6)}</article>`,`${base}?page=2`);
  let requests=0;
  const result=await collectGallery(first,{parser,fetchPage:async()=>{requests++;return second;}});
  assert.equal(requests,1);
  assert.deepEqual(result.pages.map(item=>item.count),[20,6]);
  assert.deepEqual(result.images.slice(-6).map(item=>item.sourcePageOrder),[2,2,2,2,2,2]);
  assert.deepEqual(result.images.slice(-6).map(item=>item.sourceIndex),[0,1,2,3,4,5]);
});

test('不同分页URL返回相同正文时标记失败，不凭URL当成新页',async()=>{
  const body=images('same-',3);
  const first=page(`<title>作品</title><h1>作品</h1><article class="gallery">${body}</article><nav class="pagination"><a href="?page=2">2</a></nav>`);
  const repeated=page(`<title>作品</title><h1>作品</h1><article class="gallery">${body}</article>`,`${base}?page=2`);
  const result=await collectGallery(first,{parser,fetchPage:async()=>repeated});
  assert.equal(result.complete,false);
  assert.equal(result.images.length,3);
  assert.match(result.failures[0].error,/正文图片.*完全相同/);
});

test('正文中合法的相同图片URL保留两个原始页位并提示核查',async()=>{
  const html=`<title>作品</title><article class="gallery">
    <p><img src="/same.jpg"></p><p><img src="/same.jpg"></p><p><img src="/other.jpg"></p>
  </article>`;
  const result=await collectGallery(page(html),{parser,fetchPage:async()=>{throw Error('不应翻页');}});
  assert.equal(result.images.length,3);
  assert.deepEqual(result.images.map(item=>item.sourceIndex),[0,1,2]);
  assert.equal(result.duplicateSources.length,1);
});

test('重新识别写入统一队列时替换旧结果，不追加上一次的图片',async()=>{
  const queue=new ImageQueue();
  const html=`<title>作品</title><article class="gallery">${images('body-',4)}</article>`;
  const fetchPage=async()=>{throw Error('不应翻页');};
  queue.replace((await collectGallery(page(html),{parser,fetchPage})).images);
  queue.replace((await collectGallery(page(html),{parser,fetchPage})).images);
  assert.equal(queue.getAll().length,4);
  assert.deepEqual(queue.getAll().map(item=>item.order),[0,1,2,3]);
});
