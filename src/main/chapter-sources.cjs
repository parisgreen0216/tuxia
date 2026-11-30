const crypto = require('node:crypto');
const sharp = require('sharp');

const ROU_HOST = 'rouman5.com';
const IMAGE_HOSTS = new Set(['v1.rmcdn13.xyz', 'v2.rmcdn13.xyz', 'v3.rmcdn13.xyz']);
// Public /loading.jpg, verified against the site's response on 2026-11-02.
const ROU_LOADING_SHA256 = '65fc20ea07d499e93eeb52530522e2ffb086fd8d5af0207b4c8e45ba3809141e';
const MAX_HTML = 3 * 1024 * 1024;
const MAX_IMAGE = 20 * 1024 * 1024;

function allowedUrl(value, hosts) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts.has(url.hostname.toLowerCase()))
    throw new Error('章节资源不属于该来源允许的公开地址');
  return url;
}

async function restrictedFetch(value, options = {}, hosts, fetchImpl = globalThis.fetch) {
  let current = allowedUrl(value, hosts);
  for (let redirect = 0; redirect <= 4; redirect += 1) {
    const response = await fetchImpl(current.href, { ...options, redirect: 'manual' });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    if (redirect === 4 || !response.headers.get('location')) throw new Error('章节资源重定向过多');
    current = allowedUrl(new URL(response.headers.get('location'), current).href, hosts);
  }
  throw new Error('章节资源重定向过多');
}

async function limitedBytes(response, limit) {
  const length = Number(response.headers.get('content-length') || 0);
  if (length > limit) throw new Error('章节资源超过安全大小限制');
  const chunks = [];
  let total = 0;
  if (!response.body) throw new Error('章节资源为空');
  for await (const chunk of response.body) {
    total += chunk.length;
    if (total > limit) { await response.body.cancel().catch(() => {}); throw new Error('章节资源超过安全大小限制'); }
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

function roumanIdentity(url) {
  const parsed = allowedUrl(url, IMAGE_HOSTS);
  const match = /^\/m\/[^/]+\/wm:\d+\/sr:([01])\/([^/]+)\.([a-z0-9]+)$/i.exec(parsed.pathname);
  if (!match) throw new Error('ROUMAN 图片地址结构已变化，停止下载');
  const encoded = match[2];
  const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
  if (!decoded || Buffer.from(decoded).toString('base64url').replace(/=+$/, '') !== encoded.replace(/=+$/, ''))
    throw new Error('ROUMAN 图片页位标识无效');
  return { key: decoded, scrambled: match[1] === '1', formatHint: match[3].toLowerCase() };
}

function isRoumanLoadingUrl(value) {
  try { return new URL(value).pathname.toLowerCase() === '/loading.jpg'; }
  catch { return false; }
}

function isRoumanLoadingImage(validation) {
  return validation?.sha256?.toLowerCase() === ROU_LOADING_SHA256;
}

function parseRoumanChapter(html, url) {
  const pageUrl = allowedUrl(url, new Set([ROU_HOST]));
  if (!/^\/books\/[a-z0-9]+\/\d+\/?$/i.test(pageUrl.pathname)) throw new Error('请输入 ROUMAN 的具体章节网址');
  const match = /imagePaths:\$R\[\d+\]=(\[[^\]]*\])/.exec(String(html));
  if (!match) throw new Error('网页没有返回真实章节图片清单；可能需要验证或页面规则已变化');
  let urls;
  try { urls = JSON.parse(match[1]); } catch { throw new Error('章节图片清单无法解析'); }
  if (!Array.isArray(urls) || !urls.length || urls.length > 1000) throw new Error('章节页数无效');
  const title = /<title[^>]*>([^<]*)<\/title>/i.exec(String(html))?.[1]?.trim() || 'ROUMAN 章节';
  const workTitle = /<h1[^>]*>([^<]*)<\/h1>/i.exec(String(html))?.[1]?.trim() || '';
  const chapterTitle = /<p[^>]*>([^<]*第[^<]*話[^<]*)<\/p>/i.exec(String(html))?.[1]?.split('·')[0]?.trim() || title;
  const pages = urls.map((imageUrl, index) => {
    if (typeof imageUrl !== 'string' || isRoumanLoadingUrl(imageUrl)) throw new Error('章节包含占位图片');
    const identity = roumanIdentity(imageUrl);
    return { number: index + 1, url: imageUrl, ...identity };
  });
  return { adapterId: 'rouman', sourceHost: ROU_HOST, sourceUrl: pageUrl.href,
    title: chapterTitle, workTitle, pageCount: pages.length, pages };
}

function roumanStrips(url, width, height) {
  const identity = roumanIdentity(url);
  const digest = crypto.createHash('md5').update(identity.key).digest('hex');
  const count = (parseInt(digest.slice(-2), 16) % 10) + 5;
  const base = Math.floor(height / count);
  if (base < 1) throw new Error('重排图片高度过小，无法可靠还原');
  const remainder = height % count;
  return Array.from({ length: count }, (_, index) => ({
    sourceTop: height - base * (index + 1) - remainder,
    targetTop: base * index + (index ? remainder : 0),
    width, height: base + (index ? 0 : remainder)
  }));
}

async function restoreRoumanImage(buffer, url) {
  const identity = roumanIdentity(url);
  if (crypto.createHash('sha256').update(buffer).digest('hex') === ROU_LOADING_SHA256) {
    throw new Error('服务器返回 ROUMAN Loading 占位图');
  }
  const metadata = await sharp(buffer, { failOn: 'error' }).metadata();
  await sharp(buffer, { failOn: 'error' }).stats();
  if (!metadata.width || !metadata.height) throw new Error('图片没有可靠尺寸');
  if (!identity.scrambled) return { bytes: buffer, transformed: false };
  if (metadata.format !== 'jpeg') throw new Error('ROUMAN 重排图片不是 JPEG，无法安全还原');
  const layers = [];
  for (const strip of roumanStrips(url, metadata.width, metadata.height)) {
    layers.push({ input: await sharp(buffer).extract({ left: 0, top: strip.sourceTop, width: strip.width, height: strip.height }).toBuffer(),
      left: 0, top: strip.targetTop });
  }
  const bytes = await sharp({ create: { width: metadata.width, height: metadata.height, channels: 3, background: '#000000' } })
    .composite(layers).jpeg({ quality: 95 }).toBuffer();
  await sharp(bytes, { failOn: 'error' }).stats();
  return { bytes, transformed: true, transform: 'rouman-strips-v1' };
}

class RoumanSourceAdapter {
  constructor({ fetchImpl = globalThis.fetch } = {}) { this.fetch = fetchImpl; this.id = 'rouman'; }
  supportsCatalog(value) { try { const url = allowedUrl(value, new Set([ROU_HOST])); return /^\/books\/[a-z0-9]+\/?$/i.test(url.pathname); } catch { return false; } }
  supports(value) { try { const url = allowedUrl(value, new Set([ROU_HOST])); return /^\/books\/[a-z0-9]+\/\d+\/?$/i.test(url.pathname); } catch { return false; } }
  async probe(value) {
    if (!this.supports(value)) throw new Error('ROUMAN 网址不是具体章节');
    const response = await restrictedFetch(value, { signal: AbortSignal.timeout(30000), headers: { Accept: 'text/html' } }, new Set([ROU_HOST]), this.fetch);
    if (!response.ok) throw new Error(`章节网页 HTTP ${response.status}`);
    const html = (await limitedBytes(response, MAX_HTML)).toString('utf8');
    return parseRoumanChapter(html, value);
  }
  async fetchImage(url, referer, signal) {
    const response = await restrictedFetch(url, { signal, headers: { Referer: referer,
      Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8' } }, IMAGE_HOSTS, this.fetch);
    if (!response.ok) throw new Error(`图片 HTTP ${response.status}`);
    const type = response.headers.get('content-type') || '';
    if (!type.toLowerCase().startsWith('image/')) throw new Error(`响应不是图片：${type}`);
    return limitedBytes(response, MAX_IMAGE);
  }
  fetchResponse(url, options = {}) {
    return restrictedFetch(url, options, IMAGE_HOSTS, this.fetch);
  }
  async previewImage(page, referer) {
    const raw = await this.fetchImage(page.url, referer, AbortSignal.timeout(30000));
    const restored = await restoreRoumanImage(raw, page.url);
    const metadata = await sharp(restored.bytes).metadata();
    const thumb = await sharp(restored.bytes).resize({ width: 420, withoutEnlargement: true }).jpeg({ quality: 76 }).toBuffer();
    return { number: page.number, width: metadata.width, height: metadata.height, transformed: restored.transformed,
      image: `data:image/jpeg;base64,${thumb.toString('base64')}` };
  }
  restore(buffer, url) { return restoreRoumanImage(buffer, url); }
}

class ChapterSourceRegistry {
  constructor(adapters = [new RoumanSourceAdapter()]) { this.adapters = adapters; }
  tryAdapter(url) { return this.adapters.find(item => item.supports(url)) || null; }
  supportsCatalog(url) { return this.adapters.some(item => item.supportsCatalog?.(url)); }
  adapter(url) { const adapter = this.adapters.find(item => item.supports(url)); if (!adapter) throw new Error('此网站尚不支持在线整话解析；可导入本地章节文件夹'); return adapter; }
  byId(id) { const adapter = this.adapters.find(item => item.id === id); if (!adapter) throw new Error('原章节来源适配器已不可用'); return adapter; }
  async probe(url) { return this.adapter(url).probe(url); }
}

module.exports = { ChapterSourceRegistry, RoumanSourceAdapter, parseRoumanChapter, roumanIdentity,
  roumanStrips, restoreRoumanImage, restrictedFetch, limitedBytes,
  ROU_LOADING_SHA256, isRoumanLoadingUrl, isRoumanLoadingImage };
