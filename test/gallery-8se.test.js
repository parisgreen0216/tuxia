import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { DOMParser } from 'linkedom';
import { analyze8sePage, is8seListingUrl } from '../src/renderer/gallery-8se.js';
import { collectGallery } from '../src/renderer/gallery-service.js';

const parser = new DOMParser();
const root = 'https://tw.8se.me/photo/id-ab12';
const listingUrl = `${root}.html`;
const page = (number, start, count) => `<title>测试套图${number > 1 ? ` - 第 ${number} 頁` : ''}</title>
  <header><img src="/logo.png"></header><aside><img src="/related.jpg"></aside>
  <div class="photo-items">${Array.from({ length: count }, (_, i) => {
    const n = start + i;
    return `<div class="photo-image"><a href="/photoShow.html?id=item${n}"><div role="img" style="background-image:url('https://img.xchina.io/photos/ab12/${String(n).padStart(4,'0')}_600x0.webp')"></div></a><div>No. ${n}</div></div>`;
  }).join('')}</div><div class="pager">${[1,2,3].map(n=>`<a href="${root}/${n}.html" class="pager-num${n===number?' current':''}">${n}</a>`).join('')}</div>`;

test('CSS背景图正文按实际分页链接合并，详情大图保持原页位', async () => {
  const requested = [];
  const result = await collectGallery({ html: page(1,1,18), finalUrl: listingUrl }, {
    parser, fetchPage: async url => {
      requested.push(url);
      if (url.includes('/photoShow.html')) {
        const n = Number(new URL(url).searchParams.get('id').replace('item',''));
        return { finalUrl: url, html: `<title>图片</title><img zoomin="true" w="2700" h="1797" src="https://img.xchina.io/photos/ab12/${String(n).padStart(4,'0')}.jpg"><aside><img src="https://img.xchina.io/photos/other/1.webp"></aside>` };
      }
      const n = Number(/\/(\d+)\.html$/.exec(url)?.[1]);
      return { finalUrl: url, html: page(n, n===2?19:37, n===2?18:10) };
    }
  });
  assert.equal(result.complete, true);
  assert.deepEqual(result.pages.map(x=>x.count),[18,18,10]);
  assert.equal(result.images.length,46);
  assert.equal(result.detailPages,46);
  assert.match(result.images[0].url,/\/0001\.jpg$/);
  assert.match(result.images.at(-1).url,/\/0046\.jpg$/);
  assert.deepEqual(result.images.map(x=>x.sourcePageOrder),[...Array(18).fill(1),...Array(18).fill(2),...Array(10).fill(3)]);
  assert.equal(requested.filter(x=>/\/2\.html$/.test(x)).length,1);
  assert.equal(requested.filter(x=>/\/3\.html$/.test(x)).length,1);
});

test('详情页受限时不把缩略图宣布为完整套图', async () => {
  let details = 0;
  const result = await collectGallery({ html: page(1,1,18), finalUrl: listingUrl }, {
    parser, fetchPage: async url => {
      if (url.includes('/photoShow.html')) {
        details++;
        throw Object.assign(new Error('网站请求过于频繁'),{status:429,code:'rate-limited'});
      }
      const n = Number(/\/(\d+)\.html$/.exec(url)?.[1]);
      return { finalUrl:url, html:page(n,n===2?19:37,n===2?18:10) };
    }
  });
  assert.equal(details,1);
  assert.equal(result.complete,false);
  assert.equal(result.failures.length,46);
  assert.ok(result.images.every(x=>x.url.endsWith('.webp')));
  assert.equal(result.requiresVerifiedDetails,true);
});

test('仅匹配该类相册列表地址，不把其他路径或域名接入适配器',()=>{
  assert.equal(is8seListingUrl(listingUrl),true);
  assert.equal(is8seListingUrl(`${root}/5.html`),true);
  assert.equal(is8seListingUrl('https://tw.8se.me/photoShow.html?id=x'),false);
  assert.equal(is8seListingUrl('https://other.test/photo/id-ab12.html'),false);
  const result=analyze8sePage(page(3,37,10),`${root}/3.html`,{parser,pageNumber:3});
  assert.equal(result.images.length,10);
  assert.equal(result.pagination.length,3);
});
