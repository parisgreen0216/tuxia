import './node-isolation-entry.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import network from '../src/main/gallery-8se-network.cjs';

const { gallery8sePageUrl, gallery8seImageUrl, create8seFetch } = network;

test('相册代理请求只接受明确的公开网页与图片地址', async () => {
  assert.equal(gallery8sePageUrl('https://tw.8se.me/photo/id-abc123/2.html'), true);
  assert.equal(gallery8seImageUrl('https://img.xchina.io/photos/abc123/0001.jpg'), true);
  for (const url of [
    'http://127.0.0.1/photo/id-abc123.html',
    'https://tw.8se.me.evil.test/photo/id-abc123.html',
    'https://tw.8se.me/admin',
    'file:///C:/Windows/win.ini'
  ]) {
    assert.equal(gallery8sePageUrl(url), false);
    assert.equal(gallery8seImageUrl(url), false);
  }
  const fetch = create8seFetch({ fetch: () => { throw new Error('不应发起网络请求'); } });
  await assert.rejects(fetch('http://127.0.0.1/private'), /不属于受支持/);
  await assert.rejects(fetch('https://img.xchina.io/photos/abc123/0001.jpg', {
    headers: { Referer: 'http://127.0.0.1/private' }
  }), /来源页不属于当前网站/);
});
