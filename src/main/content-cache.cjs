const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const sharp = require('sharp');
// Task-owned root plus exact source identity; never coalesce across cache owners.
const pendingOriginals = new Map();

async function decodeFully(input) {
  const stream = sharp(input, { failOn: 'error', limitInputPixels: 100000000, animated: true }).raw();
  for await (const _chunk of stream) { /* Drain decoded pixels without retaining them. */ }
}

// The caller owns the cache root; filenames are derived only from generated IDs.
class ContentCache {
  constructor(root, options = {}) {
    this.root = path.resolve(root);
    if (typeof options.fetchImpl !== 'function') throw new Error('缓存校验必须使用经过安全验证的网络接口');
    this.fetch = options.fetchImpl;
    this.maximumBytes = options.maximumBytes || 50 * 1024 * 1024;
    this.timeoutMs = options.timeoutMs || 30000;
    this.retryAt = new Map();
    this.rateLimits = options.rateLimits || (async () => Object.fromEntries(this.retryAt));
    this.setRateLimit = options.setRateLimit || (async (host, until) => this.retryAt.set(host, until));
    this.active = false;
    this.controller = null;
    this.observe = options.observe || (() => {});
  }

  cancel() { this.controller?.abort(); }

  async lookup(url, sourcePage = null) {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('无效图片地址');
    let referer = null;
    if (sourcePage) {
      const ref = new URL(sourcePage);
      if (!['http:', 'https:'].includes(ref.protocol) || ref.username || ref.password) throw new Error('无效来源地址');
      referer = ref.href;
    }
    const key = crypto.createHash('sha256').update(JSON.stringify([parsed.href, referer])).digest('hex');
    const file = path.join(this.root, `${key}.image`);
    try {
      const old = JSON.parse(await fs.readFile(path.join(this.root, `${key}.json`), 'utf8'));
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > this.maximumBytes || stat.size !== old.bytes) return null;
      const hash = crypto.createHash('sha256');
      const stream = require('node:fs').createReadStream(file);
      for await (const chunk of stream) hash.update(chunk);
      if (old.url !== parsed.href || (old.sourcePage ?? null) !== referer || old.sha256 !== hash.digest('hex')) return null;
      await decodeFully(await fs.readFile(file));
      return { ...old, cacheHit: true, file };
    } catch { return null; }
  }

  async get(url, sourcePage = null, {signal} = {}) {
    const key = JSON.stringify([this.root, url, sourcePage]);
    if (signal?.aborted) throw Object.assign(new Error('内容读取已取消'), {name:'AbortError'});
    if (pendingOriginals.has(key)) {
      this.observe({event:'joined',url,sourcePage});
      return pendingOriginals.get(key);
    }
    const operation = this.readOriginal(url, sourcePage, {signal});
    pendingOriginals.set(key, operation);
    try { return await operation; }
    finally { if (pendingOriginals.get(key) === operation) pendingOriginals.delete(key); }
  }

  async readOriginal(url, sourcePage = null, {signal} = {}) {
    if(signal?.aborted)throw Object.assign(new Error('内容读取已取消'),{name:'AbortError'});
    if (this.active) throw new Error('内容校验正在进行');
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) throw new Error('无效图片地址');
    let referer = null;
    if (sourcePage) {
      const ref = new URL(sourcePage);
      if (!['http:', 'https:'].includes(ref.protocol) || ref.username || ref.password) throw new Error('无效来源地址');
      referer = ref.href;
    }
    const key = crypto.createHash('sha256').update(JSON.stringify([parsed.href, referer])).digest('hex');
    const file = path.join(this.root, `${key}.image`);
    const meta = path.join(this.root, `${key}.json`);
    await fs.mkdir(this.root, { recursive: true });
    const cached = await this.lookup(parsed.href, referer);
    if (cached) { this.observe({event:'cache-hit',url,sourcePage}); return cached; }
    const retryAt = Number((await this.rateLimits())[parsed.host]) || 0;
    if (Date.now() < retryAt) return { ok: false, code: 'rate-limited', retryAt };
    const space = await fs.statfs(this.root);
    if (space.bavail * space.bsize < this.maximumBytes) throw Object.assign(new Error('缓存磁盘空间不足'), { code: 'ENOSPC' });
    this.active = true;
    const controller = new AbortController(); this.controller = controller;
    const externalAbort=()=>controller.abort();signal?.addEventListener('abort',externalAbort,{once:true});if(signal?.aborted)controller.abort();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const temporary = path.join(this.root, `${key}-${crypto.randomUUID()}.part`);
    try {
      const headers = { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.1', 'User-Agent': 'Tuxia/0.5' };
      if (referer) headers.Referer = referer;
      const response = await this.fetch(parsed.href, { headers, signal: controller.signal, redirect: 'follow' });
      if (response.status === 429) {
        const value = response.headers.get('retry-after');
        const delta = value && /^\d+$/.test(value.trim()) ? Number(value) * 1000 : null;
        const date = value && delta === null ? Date.parse(value) : NaN;
        const delay = delta !== null ? delta : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 60000;
        const until = Date.now() + Math.min(Math.max(delay, 1000), Number.MAX_SAFE_INTEGER - Date.now());
        await this.setRateLimit(parsed.host, until);
        return { ok: false, code: 'rate-limited', retryAt: until };
      }
      if(response.status===206||response.headers.has('content-range')){await response.body?.cancel();throw new Error('服务器仅返回部分图片，未建立原图缓存');}
      if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
      const handle = await fs.open(temporary, 'wx');
      let length = 0; const digest = crypto.createHash('sha256');
      try {
        for await (const chunk of response.body) {
          length += chunk.length;
          if (length > this.maximumBytes) throw new Error('图片超过校验大小限制');
          digest.update(chunk); await handle.writeFile(chunk);
        }
      } finally { await handle.close(); }
      const bytes = await fs.readFile(temporary);
      const image = sharp(bytes, { failOn: 'error', limitInputPixels: 100000000 });
      const info = await image.metadata();
      await decodeFully(bytes);
      const result = { ok: true, url: parsed.href, sourcePage: referer, sha256: digest.digest('hex'), width: info.width, height: info.height, format: info.format, bytes: length };
      await fs.rename(temporary, file);
      const metaTemp = `${meta}.${crypto.randomUUID()}.part`;
      try { await fs.writeFile(metaTemp, JSON.stringify(result), { flag: 'wx' }); await fs.rename(metaTemp, meta); }
      finally { await fs.unlink(metaTemp).catch(() => {}); }
      return { ...result, cacheHit: false };
    } finally {
      clearTimeout(timer); this.controller = null; this.active = false;
      signal?.removeEventListener('abort',externalAbort);
      await fs.unlink(temporary).catch(() => {});
    }
  }
}

module.exports = { ContentCache };
