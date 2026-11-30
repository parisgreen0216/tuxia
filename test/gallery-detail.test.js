import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from 'linkedom';
import { collectGallery } from '../src/renderer/gallery-service.js';
import { analyzeGalleryPage } from '../src/renderer/gallery-detector.js';
import { extractDetailCandidates } from '../src/renderer/gallery-detail.js';

const parser = new DOMParser();
test('详情正文唯一直接图片可识别，多张不明确正文图片仍拒绝猜测',()=>{
 const result=extractDetailCandidates('<article><img src="/large.jpg"></article><aside><img src="/ad.jpg"></aside>',base,parser);
 assert.equal(result.length,1);assert.equal(result[0].url,'https://example.test/large.jpg');
 assert.deepEqual(extractDetailCandidates('<main><img src="/a.jpg"><img src="/b.jpg"></main>',base,parser),[]);
});
test('真实详情结构：推荐导航不干扰主体，picture/lazy/srcset保留大图候选',()=>{
 const html='<main><article><picture><source srcset="/large.webp 1600w"><img src="/loading.jpg" data-src="/preview.jpg" srcset="/preview.jpg 333w, /large.jpg 1600w"></picture></article><section><a href="/other-book/"><img src="/other.jpg"></a></section></main>';
 const result=extractDetailCandidates(html,base,parser);
 assert.ok(result.some(c=>c.url.endsWith('/large.webp')));assert.ok(result.some(c=>c.url.endsWith('/large.jpg')));
 assert.ok(!result.some(c=>c.url.endsWith('/loading.jpg')||c.url.endsWith('/other.jpg')));
 assert.ok(result.find(c=>c.sourceType==='detail-image').declaredWidth>=1600);
});
test('无扩展名但与已显示图片同URL的外层链接不是其他HTML导航',()=>{
 const result=extractDetailCandidates('<article><a href="/image/0?token=test"><img src="/image/0?token=test"></a></article>',base,parser);
 assert.equal(result.length,1);assert.equal(result[0].url,'https://example.test/image/0?token=test');
});
test('全页右侧栏布局不排除主体，实际侧栏内图片仍排除',()=>{
 const html='<html><body class="right-sidebar"><main><a href="/full.png"><img src="/thumb.png"></a><div class="sidebar"><a href="/ad.png"><img src="/ad.png"></a></div></main></body></html>';
 const result=extractDetailCandidates(html,base,parser);
 assert.ok(result.some(c=>c.url==='https://example.test/full.png'));
 assert.ok(!result.some(c=>c.url.endsWith('/ad.png')));
});
test('JSON与OpenGraph只在唯一主体且彼此印证时提供大图；歧义不靠OG猜测',()=>{
 const metadata='<meta property="og:image" content="/full.jpg"><script type="application/ld+json">{"@type":"Product","image":"/full.jpg"}</script>';
 const result=extractDetailCandidates(metadata+'<article><img src="/thumb.jpg" width="100"></article>',base,parser);
 assert.equal(result.find(c=>c.sourceType==='detail-image').url,'https://example.test/full.jpg');
 assert.deepEqual(extractDetailCandidates(metadata+'<main><img src="/one.jpg"><img src="/two.jpg"></main>',base,parser),[]);
 assert.deepEqual(extractDetailCandidates('<main><img src="/loading.jpg"></main>',base,parser),[]);
});
const base = 'https://example.test/album/one/';
const listing = `<title>Sample album</title><h1>Sample album</h1><div class="photosgrid gallerygrid">
  ${Array.from({ length: 4 }, (_, i) => `<div><a href="/photo/item-${i + 1}/"><img src="https://cdn.example.test/thumb/item-${i + 1}.jpg"></a></div>`).join('')}
</div><aside class="related"><img src="/other.jpg"></aside>`;
const detail = (n) => `<title>Sample album photo ${n}</title><a href="https://cdn.example.test/full/item-${n}.jpg"><img src="https://cdn.example.test/preview/item-${n}.jpg"></a>`;

test('相册条目进入详情页，保持原位并选择页面明确提供的较大图片', async () => {
  const requested = [];
  const result = await collectGallery({ html: listing, finalUrl: base }, {
    parser,
    fetchPage: async (url) => {
      requested.push(url);
      const n = Number(/item-(\d+)/.exec(url)?.[1]);
      return { html: detail(n), finalUrl: url };
    }
  });
  assert.equal(result.images.length, 4);
  assert.equal(result.detailPages, 4);
  assert.equal(result.complete, true);
  assert.deepEqual(result.images.map(x => x.url), [1,2,3,4].map(n => `https://cdn.example.test/full/item-${n}.jpg`));
  assert.deepEqual(result.images.map(x => x.sourcePage), [1,2,3,4].map(n => `${new URL(`/photo/item-${n}/`, base)}`));
  assert.equal(requested.length, 4);
  assert.equal(result.images[0].listingPage, base);
});

test('单张详情页失败不改变页位，也不能宣布相册完整', async () => {
  const result = await collectGallery({ html: listing, finalUrl: base }, {
    parser,
    fetchPage: async (url) => {
      if (url.includes('item-2')) throw Error('HTTP 503');
      const n = Number(/item-(\d+)/.exec(url)?.[1]);
      return { html: detail(n), finalUrl: url };
    }
  });
  assert.equal(result.images.length, 4);
  assert.equal(result.images[1].order, 1);
  assert.match(result.images[1].url, /\/thumb\/item-2\.jpg$/);
  assert.equal(result.complete, false);
  assert.equal(result.failures[0].number, 2);
});

test('直接图片链接继续作为同一页的候选，不请求详情页', async () => {
  const html = `<article class="gallery">${[1,2,3].map(n => `<p><a href="/large/${n}.jpg"><img src="/thumb/${n}.jpg"></a></p>`).join('')}</article>`;
  const analyzed = analyzeGalleryPage(html, base, { parser });
  assert.equal(analyzed.images.length, 3);
  assert.ok(analyzed.images.every(x => !x.detailUrl));
  const result = await collectGallery({ html, finalUrl: base }, { parser, fetchPage: async () => { throw Error('详情页不应请求'); } });
  assert.equal(result.detailPages, 0);
  assert.equal(result.images.length, 3);
});

test('不跟随跨站及混合链接，避免把导航和推荐区当成详情列表', () => {
  const html = `<div class="gallery">${[1,2,3].map(n => `<p><a href="https://other.test/page/${n}"><img src="/thumb/${n}.jpg"></a></p>`).join('')}</div>`;
  const result = analyzeGalleryPage(html, base, { parser });
  assert.ok(result.images.every(x => !x.detailUrl));
});
