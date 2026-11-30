const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const sharp = require('sharp');
const { ChapterVariants } = require('./chapter-variants.cjs');
const { ComicChapterDownloader, validateImageFile } = require('./comic-downloader.cjs');
const { ChapterSourceRegistry } = require('./chapter-sources.cjs');

const fileName = (number, format) => `${String(number).padStart(3, '0')}.${format}`;
const exists = (file) => fs.access(file).then(() => true, (error) => error.code === 'ENOENT' ? false : Promise.reject(error));

class ChapterVariantDownload {
  constructor({ registry = new ChapterSourceRegistry(), variants = new ChapterVariants(), concurrency = 3 } = {}) {
    this.registry = registry;
    this.variants = variants;
    this.concurrency = concurrency;
    this.running = null;
    this.controller = null;
    this.stopReason = null;
    this.lastError = null;
    this.writeChain = Promise.resolve();
  }
  async open(root) {
    const resolved = await fs.realpath(root);
    if (this.running && this.variants.root !== resolved) throw new Error('请等待当前在线章节下载结束或先暂停');
    await this.variants.open(resolved);
  }
  async probe(url) { return this.registry.probe(url); }
  async list() { return this.variants.list(); }
  async status(id = null) {
    const manifest = await this.variants.read();
    const item = id ? manifest.variants.find((entry) => entry.id === id) : manifest.variants.find((entry) => entry.id === this.running?.id);
    if (!item) return { active: Boolean(this.running), item: null, error: this.lastError };
    return { active: Boolean(this.running && this.running.id === item.id), item: {
      id: item.id, chapterOrder: item.chapterOrder, title: item.title, count: item.count, status: item.status,
      complete: item.pages.filter((page) => page.status === 'success').length,
      recent: item.pages.filter((page) => page.status === 'success' && page.savedAt && page.filename)
        .sort((a, b) => a.savedAt - b.savedAt).slice(-32).map((page) => ({ number: page.number, filename: page.filename })),
      failed: item.pages.filter((page) => page.status === 'failed').map((page) => ({ number: page.number, error: page.error })),
      transformed: item.pages.filter((page) => page.transformed).length
    }, error: this.lastError };
  }
  async thumbnail(id, number, size = 'small') {
    if (!/^[0-9a-f-]{36}$/i.test(String(id)) || !Number.isSafeInteger(number) || number < 1) throw new Error('图片预览编号无效');
    const item = (await this.variants.read()).variants.find((entry) => entry.id === id && entry.kind === 'online');
    const page = item?.pages.find((entry) => entry.number === number);
    if (!page || page.status !== 'success' || !new RegExp(`^${String(number).padStart(3, '0')}\\.(?:jpg|png|webp)$`, 'i').test(page.filename)) throw new Error('该页尚未完成保存');
    const directory = this.variants.variantPath(item);
    const parent = await fs.lstat(directory);
    if (!parent.isDirectory() || parent.isSymbolicLink()) throw new Error('图片目录不可用');
    const target = path.join(directory, page.filename);
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size !== page.bytes) throw new Error('图片文件已变化');
    const data = await sharp(target, { failOn: 'error' }).resize(size === 'large' ? 900 : 150, 900,
      { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer();
    return { ok: true, imageUrl: `data:image/jpeg;base64,${data.toString('base64')}`, filename: page.filename };
  }
  async persist(item) {
    const action = async () => {
      const manifest = await this.variants.read();
      const index = manifest.variants.findIndex((entry) => entry.id === item.id);
      if (index < 0) throw new Error('替代章节记录丢失，已停止下载');
      manifest.variants[index] = item;
      await this.variants.write(manifest);
    };
    this.writeChain = this.writeChain.then(action);
    return this.writeChain;
  }
  async start(root, chapterOrder, preview) {
    if (this.running) throw new Error('已有替代章节正在下载');
    await this.open(root);
    this.variants.chapter(chapterOrder);
    const fresh = await this.probe(preview.sourceUrl);
    if (fresh.adapterId !== preview.adapterId || fresh.pageCount !== preview.pageCount ||
      fresh.pages.some((page, index) => page.key !== preview.pages[index].key)) throw new Error('章节图片清单已变化，请重新预览');
    const item = { id: randomUUID(), chapterOrder, kind: 'online', adapterId: fresh.adapterId,
      sourceUrl: fresh.sourceUrl, sourceHost: fresh.sourceHost, title: fresh.title, count: fresh.pageCount,
      status: 'pending', addedAt: new Date().toISOString(), pages: fresh.pages.map((page) => ({
        number: page.number, key: page.key, imageHost: new URL(page.url).hostname, scrambled: page.scrambled, status: 'waiting',
        filename: null, error: null, retryCount: 0, transformed: false
      })) };
    await this.variants.prepareVariantDirectory(item);
    const manifest = await this.variants.read();
    manifest.variants.push(item);
    await this.variants.write(manifest);
    this.launch(item, fresh);
    return this.status(item.id);
  }
  async resume(root, id) {
    if (this.running) throw new Error('已有替代章节正在下载');
    await this.open(root);
    const manifest = await this.variants.read();
    const item = manifest.variants.find((entry) => entry.id === id && entry.kind === 'online');
    if (!item || item.status === 'complete') throw new Error('没有可恢复的在线章节任务');
    const fresh = await this.probe(item.sourceUrl);
    if (fresh.adapterId !== item.adapterId || fresh.pageCount !== item.count ||
      fresh.pages.some((page, index) => page.key !== item.pages[index].key)) throw new Error('章节页位已经变化，已保护原有下载记录');
    this.launch(item, fresh);
    return this.status(item.id);
  }
  launch(item, fresh) {
    this.controller = new AbortController();
    this.stopReason = null;
    this.lastError = null;
    this.running = item;
    void this.run(item, fresh).catch((error) => {
      this.lastError = error.message;
      item.status = 'incomplete';
      return this.persist(item).catch((writeError) => { this.lastError += `；状态保存失败：${writeError.message}`; });
    }).finally(() => { this.running = null; this.controller = null; });
  }
  async stop(reason) {
    if (!this.running) return this.status();
    const id = this.running.id;
    this.stopReason = reason;
    this.controller.abort();
    while (this.running) await new Promise((resolve) => setTimeout(resolve, 50));
    return this.status(id);
  }
  pause() { return this.stop('paused'); }
  cancel() { return this.stop('canceled'); }
  async run(item, fresh) {
    item.status = 'running';
    await this.persist(item);
    const adapter = this.registry.byId(item.adapterId);
    const destination = await this.variants.prepareVariantDirectory(item);
    const rawDir = path.join(destination, 'raw');
    try {
      const stat = await fs.lstat(rawDir);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('在线章节临时目录不是安全的普通目录');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await fs.mkdir(rawDir);
    }
    const downloader = new ComicChapterDownloader({ concurrency: 1, attemptsPerCandidate: 2,
      fetchImpl: (url, options) => adapter.fetchResponse(url, options) });
    await downloader.cleanupOrphanParts(rawDir);
    let cursor = 0;
    const worker = async () => {
      while (!this.controller.signal.aborted && cursor < item.pages.length) {
        const index = cursor++;
        const record = item.pages[index];
        const source = fresh.pages[index];
        try {
          if (record.status === 'success' && record.filename) {
            if (!new RegExp(`^${String(record.number).padStart(3, '0')}\\.(?:jpg|png|webp)$`, 'i').test(record.filename))
              throw new Error('版本记录中的图片文件名不安全');
            const previous = path.join(destination, record.filename);
            try {
              const result = await validateImageFile(previous);
              if (result.sha256 !== record.sha256 || result.bytes !== record.bytes) throw new Error('校验不一致');
              continue;
            } catch {
              if (await exists(previous)) await fs.rename(previous, path.join(destination, `.tuxia-invalid-${String(record.number).padStart(3, '0')}-${randomUUID()}${path.extname(record.filename)}`));
              record.status = 'waiting'; record.filename = null;
              await this.persist(item);
            }
          }
          // A crash after the exclusive publish but before the manifest write can be recovered.
          const existing = (await fs.readdir(destination)).filter((name) => new RegExp(`^${String(record.number).padStart(3, '0')}\\.(?:jpg|png|webp)$`, 'i').test(name));
          if (existing.length > 1) throw new Error('同一页存在多个格式文件，停止避免覆盖');
          if (existing.length === 1) {
            if (record.scrambled) {
              const rawName = (await fs.readdir(rawDir)).find((name) => new RegExp(`^${String(record.number).padStart(3, '0')}\\.(?:jpg|png|webp)$`, 'i').test(name));
              if (!rawName) throw new Error('已有未登记的重排图片，需人工核查');
              const expected = await adapter.restore(await fs.readFile(path.join(rawDir, rawName)), source.url);
              const actual = await fs.readFile(path.join(destination, existing[0]));
              if (!expected.bytes.equals(actual)) throw new Error('已有图片与重排结果不一致');
            }
            const result = await validateImageFile(path.join(destination, existing[0]));
            Object.assign(record, { status: 'success', filename: existing[0], ...result, transformed: record.scrambled, error: null, savedAt: Date.now() });
            continue;
          }
          record.status = 'downloading';
          await this.persist(item);
          let raw = (await fs.readdir(rawDir)).find((name) => new RegExp(`^${String(record.number).padStart(3, '0')}\\.(?:jpg|png|webp)$`, 'i').test(name));
          if (raw) {
            try { await validateImageFile(path.join(rawDir, raw)); }
            catch {
              await fs.rename(path.join(rawDir, raw), path.join(rawDir, `.tuxia-invalid-${randomUUID()}${path.extname(raw)}`));
              raw = null;
            }
          }
          else {
            const result = await downloader.downloadPage({ pageNumber: record.number, candidates: [source.url], retryCount: record.retryCount },
              { url: fresh.sourceUrl }, rawDir, this.controller.signal);
            record.retryCount = result.retryCount;
            if (result.status !== 'success') throw new Error(result.error || '图片下载失败');
            raw = result.savedFile;
          }
          if (this.controller.signal.aborted) return;
          const rawFile = path.join(rawDir, raw);
          const bytes = await fs.readFile(rawFile);
          const restored = await adapter.restore(bytes, source.url);
          const metadata = await sharp(restored.bytes, { failOn: 'error' }).metadata();
          const format = metadata.format === 'jpeg' ? 'jpg' : metadata.format;
          if (!['jpg', 'png', 'webp'].includes(format)) throw new Error('还原后图片格式不受支持');
          const filename = fileName(record.number, format);
          const target = path.join(destination, filename);
          const part = path.join(destination, `.tuxia-variant-${randomUUID()}.part`);
          try {
            await fs.writeFile(part, restored.bytes, { flag: 'wx' });
            await fs.link(part, target);
            let actual;
            try { actual = await validateImageFile(target); }
            catch (error) { await fs.rm(target, { force: true }); throw error; }
            Object.assign(record, { status: 'success', filename, ...actual, savedAt: Date.now(), transformed: restored.transformed,
              transform: restored.transform || null, error: null });
            await this.persist(item);
            await fs.rm(rawFile, { force: true });
          } finally { await fs.rm(part, { force: true }); }
        } catch (error) {
          record.status = this.controller.signal.aborted ? 'waiting' : 'failed';
          record.error = error.message;
        } finally { await this.persist(item); }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, item.pages.length) }, worker));
    item.status = this.stopReason || (item.pages.every((page) => page.status === 'success') ? 'complete' : 'incomplete');
    if (item.status === 'complete') await this.variants.pages(item);
    await this.persist(item);
  }
}

module.exports = { ChapterVariantDownload };
