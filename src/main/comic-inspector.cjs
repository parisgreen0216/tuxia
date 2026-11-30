const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const sharp = require("sharp");
const { ComicTaskStore } = require("./comic-task-store.cjs");
const { safeChapterPath } = require("./comic-book-service.cjs");
const { validateImageFile, sameValidation } = require("./comic-downloader.cjs");
const { within } = require("./reader-library.cjs");
const { safeFetch, localProxyRoute } = require("./chapter-network.cjs");
const { ChapterSourceRegistry, roumanIdentity } = require("./chapter-sources.cjs");

const MARKS = new Set(["unchecked", "readable", "wanted", "severe"]);
const MAX_PREVIEW_BYTES = 12 * 1024 * 1024;
const MAX_PREVIEW_PIXELS = 60_000_000;
const MAX_PREVIEW_DECODED_BYTES = 24 * 1024 * 1024;
const MIME = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const hash = (value) => createHash("sha256").update(value).digest("hex");
const pageKey = (url, number) => `${hash(url).slice(0, 20)}-${number}`;

function proxyFakeIpForPreview(candidate, chapterUrl, resolveProxy) {
  if (typeof resolveProxy !== 'function') return null;
  const adapter = new ChapterSourceRegistry().tryAdapter(chapterUrl);
  if (adapter?.id !== 'rouman') return null;
  let host;
  try { roumanIdentity(candidate); host = new URL(candidate).hostname; }
  catch { return null; }
  return async (url) => {
    if (url.protocol !== 'https:' || url.hostname !== host) return false;
    try { roumanIdentity(url.href); } catch { return false; }
    return localProxyRoute(await resolveProxy(url.href));
  };
}

class ComicInspector {
  constructor({ userData, fetchImpl = globalThis.fetch, fsPromises = fs, taskStore = new ComicTaskStore(), previewTimeoutMs = 20_000, resolveProxy = null }) {
    this.fs = fsPromises;
    this.fetch = fetchImpl;
    this.publicNetwork = fetchImpl === globalThis.fetch;
    this.resolveProxy = resolveProxy;
    this.taskStore = taskStore;
    this.userData = userData;
    this.previewTimeoutMs = previewTimeoutMs;
    this.root = null;
    this.readerRoot = null;
    this.task = null;
    this.chapters = [];
    this.notes = { marks: {}, kept: {} };
    this.officialState = null;
    this.token = randomUUID();
    this.images = new Map();
    this.previewCache = new Map();
    this.activeRequest = null;
    this.batch = null;
    this.batchRunning = false;
    this.batchImageUrls = new Map();
    this.batchWrites = Promise.resolve();
  }
  notesDir(root) { return path.join(this.userData, "comic-inspector", hash(process.platform === "win32" ? root.toLowerCase() : root)); }
  async readNotes(root) {
    try {
      const data = JSON.parse(await this.fs.readFile(path.join(this.notesDir(root), "notes.json"), "utf8"));
      return { marks: data?.marks ?? {}, kept: data?.kept ?? {} };
    } catch (error) {
      if (error.code === "ENOENT") return { marks: {}, kept: {} };
      throw new Error(`缺页检查记录无法读取：${error.message}`);
    }
  }
  async writeNotes() {
    const directory = this.notesDir(this.root);
    await this.fs.mkdir(directory, { recursive: true });
    const temporary = path.join(directory, `notes-${randomUUID()}.tmp`);
    try {
      await this.fs.writeFile(temporary, JSON.stringify(this.notes), { flag: "wx" });
      await this.fs.rename(temporary, path.join(directory, "notes.json"));
    } finally { await this.fs.rm(temporary, { force: true }); }
  }
  async open(directory) {
    const root = await this.fs.realpath(directory);
    if (this.batchRunning && this.root && root !== this.root) throw new Error("请先暂停当前漫画的批量检查");
    if (!(await this.fs.stat(root)).isDirectory()) throw new Error("请选择漫画任务文件夹");
    const task = await this.taskStore.read(root);
    if (!task) { this.cancelPreview(); this.root = null; this.task = null; this.chapters = []; this.images.clear(); this.previewCache.clear(); return { ok: true, available: false, message: "该漫画没有图匣下载任务，仍可正常阅读。" }; }
    this.cancelPreview();
    if (this.root !== root) { this.token = randomUUID(); this.images.clear(); this.previewCache.clear(); this.batchImageUrls.clear(); }
    this.root = root;
    this.notes = await this.readNotes(root);
    if (!this.batchRunning) this.batch = await this.readBatch();
    await this.refresh(task);
    return this.overview();
  }
  async refresh(task = null) {
    if (!this.root) throw new Error("请先选择漫画任务");
    this.task = task ?? await this.taskStore.read(this.root);
    if (!this.task || !Array.isArray(this.task.chapters)) throw new Error("任务记录无法读取");
    this.officialState = await require('./official-chapters.cjs').readOfficialState(this.root);
    const appliedOrders = Object.keys(this.officialState.applied).map(Number);
    const appliedValidation = new Map();
    if (appliedOrders.length) {
      const official = new (require('./official-chapters.cjs').OfficialChapters)({ taskStore: this.taskStore });
      await official.open(this.root);
      for (const order of appliedOrders) appliedValidation.set(order, await official.verifyApplied(order));
    }
    const chapters = [];
    for (const chapter of this.task.chapters) {
      const directory = safeChapterPath(this.root, chapter.directory);
      let entries = [];
      try {
        if (!(await this.fs.lstat(directory)).isDirectory()) throw new Error("章节目录不可访问");
        entries = await this.fs.readdir(directory, { withFileTypes: true });
      } catch (error) { if (error.code !== "ENOENT") throw error; }
      const names = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
      const expected = Number.isSafeInteger(chapter.expectedPageCount) && chapter.expectedPageCount > 0
        ? chapter.expectedPageCount : Math.max(0, ...chapter.pages.map((page) => page.pageNumber));
      const byNumber = new Map(chapter.pages.map((page) => [page.pageNumber, page]));
      const pages = [];
      for (let number = 1; number <= expected; number += 1) {
        const record = byNumber.get(number);
        const stem = String(number).padStart(3, "0");
        const localNames = [...names].filter((name) => new RegExp(`^${stem}\\.(?:jpe?g|png|webp|gif|bmp|tiff?|avif)$`, "i").test(name));
        let filename = record?.savedFile && names.has(record.savedFile) ? record.savedFile : localNames.length === 1 ? localNames[0] : null;
        let localStatus = filename ? "present" : "missing";
        if (localNames.length > 1) { filename = null; localStatus = "conflict"; }
        if (filename) {
          const target = path.join(directory, filename);
          try {
            const stat = await this.fs.lstat(target);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 ||
              (record?.validation?.bytes && stat.size !== record.validation.bytes)) localStatus = "invalid";
          } catch { localStatus = "missing"; filename = null; }
        }
        pages.push({ number, record, filename, localStatus, directory });
      }
      chapters.push({ order: chapter.order, name: chapter.name, url: chapter.url, expected,
        taskStatus: chapter.status, applied: this.officialState.applied[chapter.order] ?? null,
        appliedValidation: appliedValidation.get(chapter.order) ?? null, directory, pages });
    }
    this.chapters = chapters;
    return this.overview();
  }
  overview() {
    if (!this.task) throw new Error("请先选择漫画任务");
    const chapters = this.chapters.map((chapter) => {
      const missing = chapter.pages.filter((page) => chapter.applied ? page.record?.status !== "success" :
        page.localStatus !== "present" || page.record?.status !== "success")
        .map((page) => page.number);
      const acceptedPages = new Set(chapter.pages.filter((page) => page.localStatus === "present" &&
        this.officialState.partial[chapter.order]?.[page.number]?.status === "accepted-partial").map((page) => page.number));
      const accepted = acceptedPages.size;
      const formalComplete = chapter.applied ? Boolean(chapter.appliedValidation?.complete) : chapter.expected > 0 && missing.length === 0;
      const unresolvedCount = chapter.applied ? (formalComplete ? 0 : 1) : chapter.expected === 0 ? 1 : missing.filter((number) => !acceptedPages.has(number)).length;
      return { order: chapter.order, name: chapter.name, expected: chapter.expected,
        present: chapter.applied ? chapter.pages.filter((page) => page.record?.status === "success").length : chapter.pages.filter((page) => page.localStatus === "present").length,
        taskStatus: chapter.taskStatus, applied: chapter.applied, appliedValidation: chapter.appliedValidation,
        acceptedPartial: accepted, formalCount: formalComplete ? (chapter.applied?.count ?? chapter.expected) : Math.max(0, chapter.expected - missing.length + accepted),
        formalComplete, unresolvedCount, directory: chapter.directory,
        missing, status: formalComplete ? "complete" : "incomplete" };
    });
    return { ok: true, available: true, title: this.task.work.title, directory: this.root,
      taskStatus: this.task.status, total: chapters.length,
      complete: chapters.filter((chapter) => chapter.status === "complete").length,
      incomplete: chapters.filter((chapter) => chapter.status !== "complete").length,
      formalComplete: chapters.filter((chapter) => chapter.formalComplete).length,
      unresolvedChapters: chapters.filter((chapter) => chapter.unresolvedCount > 0).length,
      acceptedPartial: chapters.reduce((sum, chapter) => sum + chapter.acceptedPartial, 0),
      missing: chapters.reduce((sum, chapter) => sum + chapter.missing.length, 0), chapters,
      note: "本地文件已核对存在和大小；打开缺页详情时会严格校验对照图片。" };
  }
  chapter(order) {
    const chapter = this.chapters.find((item) => item.order === order);
    if (!chapter) throw new Error("章节不存在");
    return { order, name: chapter.name, expected: chapter.expected,
      pages: chapter.pages.map((page) => this.publicPage(chapter, page)) };
  }
  publicPage(chapter, page) {
    const key = pageKey(chapter.url, page.number);
    return { number: page.number, localStatus: page.localStatus,
      taskStatus: page.record?.status ?? "not-recorded", error: page.record?.error ?? null,
      filename: page.filename, mark: this.notes.marks[key] ?? "unchecked",
      hasReference: Boolean(this.notes.kept[key]), acceptedPartial: Boolean(this.officialState?.partial[chapter.order]?.[page.number]),
      appliedVariant: this.officialState?.applied[chapter.order] ?? null,
      candidateCount: page.record?.candidates?.length ?? 0 };
  }
  findPage(order, number) {
    const chapter = this.chapters.find((item) => item.order === order);
    const page = chapter?.pages[number - 1];
    if (!chapter || !page || page.number !== number) throw new Error("页位不存在");
    return { chapter, page, key: pageKey(chapter.url, number) };
  }
  registerImage(source) {
    const id = randomUUID();
    this.images.set(id, source);
    return `tuxia-inspector://${this.token}/${id}`;
  }
  async localImage(order, number) {
    const { page } = this.findPage(order, number);
    if (page.localStatus !== "present") return null;
    const file = path.join(page.directory, page.filename);
    const real = await this.fs.realpath(file);
    if (!within(this.root, real) || real !== file) return null;
    const actual = await validateImageFile(real);
    if (page.record?.validation && !sameValidation(page.record.validation, actual)) throw new Error("本地文件与任务校验记录不一致");
    return this.registerImage({ file: real, mime: MIME[path.extname(real).slice(1).toLowerCase()] ?? "image/jpeg" });
  }
  async detail(order, number) {
    const { chapter, page, key } = this.findPage(order, number);
    const nearest = async (direction) => {
      for (let index = number - 1 + direction; index >= 0 && index < chapter.pages.length; index += direction) {
        const candidate = chapter.pages[index];
        if (candidate.localStatus !== "present") continue;
        try { const url = await this.localImage(order, candidate.number); if (url) return { number: candidate.number, url }; }
        catch { /* Try the next existing page. */ }
      }
      return null;
    };
    const kept = await this.referenceUrl(this.root, chapter.url, number);
    return { ok: true, title: this.task.work.title, chapter: chapter.name, order, page: this.publicPage(chapter, page),
      previous: await nearest(-1), next: await nearest(1), referenceUrl: kept,
      preview: this.previewCache.get(`${key}:0`) ?? null };
  }
  cancelPreview() { this.activeRequest?.abort(); this.activeRequest = null; }
  batchFile() { return path.join(this.notesDir(this.root), "batch.json"); }
  async readBatch() {
    try {
      const value = JSON.parse(await this.fs.readFile(this.batchFile(), "utf8"));
      if (!Array.isArray(value?.items)) throw new Error("批量记录结构无效");
      if (value.status === "running") value.status = "paused";
      return value;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw new Error(`批量检查记录无法读取：${error.message}`);
    }
  }
  async writeBatch() {
    const directory = this.notesDir(this.root);
    const snapshot = JSON.stringify(this.batch);
    this.batchWrites = this.batchWrites.catch(() => {}).then(async () => {
      await this.fs.mkdir(directory, { recursive: true });
      const temporary = path.join(directory, `batch-${randomUUID()}.tmp`);
      try { await this.fs.writeFile(temporary, snapshot, { flag: "wx" }); await this.fs.rename(temporary, path.join(directory, "batch.json")); }
      finally { await this.fs.rm(temporary, { force: true }); }
    });
    return this.batchWrites;
  }
  batchPlan(orders) {
    if (!Array.isArray(orders) || !orders.length || orders.length > this.chapters.length ||
      orders.some((order) => !Number.isSafeInteger(order) || !this.chapters.some((chapter) => chapter.order === order))) throw new Error("检查章节范围无效");
    const unique = new Set(orders);
    const missing = this.chapters.filter((chapter) => unique.has(chapter.order)).flatMap((chapter) => chapter.pages
      .filter((page) => page.localStatus !== "present" || page.record?.status !== "success"));
    const items = this.chapters.filter((chapter) => unique.has(chapter.order)).flatMap((chapter) => chapter.pages
      .filter((page) => (page.localStatus !== "present" || page.record?.status !== "success") && page.record?.candidates?.length)
      .map((page) => ({ order: chapter.order, number: page.number, key: pageKey(chapter.url, page.number) })));
    const cached = new Set(this.batch?.items?.filter((item) => ["valid", "partial", "unreadable"].includes(item.state)).map((item) => item.key) ?? []);
    return { items, total: items.length, withoutCandidates: missing.length - items.length,
      cached: items.filter((item) => cached.has(item.key)).length,
      requests: items.filter((item) => !cached.has(item.key)).length, saveDirectory: this.notesDir(this.root) };
  }
  async startBatch(orders) {
    if (this.batchRunning) throw new Error("批量检查正在进行");
    const plan = this.batchPlan(orders);
    const previous = new Map(this.batch?.items?.filter((item) => ["valid", "partial", "unreadable"].includes(item.state)).map((item) => [item.key, item]) ?? []);
    this.batch = { status: "running", items: plan.items.map((item) => previous.get(item.key) ?? { ...item, state: "pending" }), startedAt: new Date().toISOString() };
    await this.writeBatch();
    void this.runBatch();
    return this.batchState();
  }
  batchState() {
    if (!this.batch) return { status: "idle", total: 0, done: 0, items: [] };
    return { status: this.batch.status, total: this.batch.items.length,
      done: this.batch.items.filter((item) => item.state !== "pending").length,
      items: this.batch.items.map(({ order, number, key, state, sha256, bytes, error, hasReference, duplicateSha }) => {
        let imageUrl = null;
        if (state === "partial") {
          if (!this.batchImageUrls.has(key)) this.batchImageUrls.set(key, this.registerImage({ file: path.join(this.notesDir(this.root), "batch-previews", `${key}.png`), mime: "image/png" }));
          imageUrl = this.batchImageUrls.get(key);
        }
        return { order, number, state, sha256, bytes, error, hasReference, duplicateSha, imageUrl };
      }) };
  }
  async runBatch() {
    if (this.batchRunning || !this.batch || this.batch.status !== "running") return;
    this.batchRunning = true;
    try {
      for (const item of this.batch.items) {
        if (this.batch.status !== "running") break;
        if (item.state !== "pending") continue;
        try {
          const result = await this.preview(item.order, item.number);
          item.state = result.state; item.sha256 = result.sha256; item.bytes = result.bytes;
          item.duplicateSha = this.batch.items.some((other) => other !== item && other.sha256 === result.sha256);
          if (result.state === "partial" && result.imageUrl) {
            const image = this.images.get(new URL(result.imageUrl).pathname.slice(1));
            const directory = path.join(this.notesDir(this.root), "batch-previews");
            await this.fs.mkdir(directory, { recursive: true });
            await this.fs.writeFile(path.join(directory, `${item.key}.png`), image.buffer);
          }
        } catch (error) {
          if (this.batch.status === "running") { item.state = "error"; item.error = error.message; }
          else { item.state = "pending"; delete item.error; }
        }
        await this.writeBatch();
        if (this.batch.status !== "running") break;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      if (this.batch.status === "running") { this.batch.status = "done"; await this.writeBatch(); }
    } catch (error) {
      this.batch.status = "failed"; this.batch.error = error.message;
      await this.writeBatch().catch(() => {});
    } finally {
      this.batchRunning = false;
      if (this.batch?.status === "running" && this.batch.items.some((item) => item.state === "pending")) void this.runBatch();
    }
  }
  async pauseBatch() {
    if (!this.batch) throw new Error("没有检查任务");
    this.batch.status = "paused"; this.cancelPreview(); await this.writeBatch();
    return this.batchState();
  }
  async resumeBatch() {
    if (!this.batch || this.batch.status !== "paused") throw new Error("没有可恢复的检查任务");
    this.batch.status = "running"; await this.writeBatch();
    if (!this.batchRunning) void this.runBatch();
    return this.batchState();
  }
  async cancelBatch() {
    if (!this.batch) return this.batchState();
    this.batch.status = "canceled"; this.cancelPreview(); await this.writeBatch();
    return this.batchState();
  }
  async keepBatch(order, number) {
    const { chapter, key } = this.findPage(order, number);
    const item = this.batch?.items.find((entry) => entry.key === key && entry.state === "partial");
    if (!item) throw new Error("该页没有可保留的残缺参考图");
    const source = path.join(this.notesDir(this.root), "batch-previews", `${key}.png`);
    const target = path.join(this.notesDir(this.root), "kept", `${key}.png`);
    await this.fs.mkdir(path.dirname(target), { recursive: true });
    await this.fs.copyFile(source, target);
    this.notes.kept[key] = { filename: `${key}.png`, chapterUrl: chapter.url, pageNumber: number };
    await this.writeNotes(); item.hasReference = true; await this.writeBatch();
    return { ok: true };
  }
  async preview(order, number, candidateIndex = 0) {
    const { chapter, page, key } = this.findPage(order, number);
    if (page.localStatus === "present" && page.record?.status === "success") throw new Error("该页已有正式图片");
    const candidates = page.record?.candidates ?? [];
    if (!Number.isSafeInteger(candidateIndex) || candidateIndex < 0 || candidateIndex >= candidates.length) throw new Error("没有可用图片地址");
    const cacheKey = `${key}:${candidateIndex}`;
    if (this.previewCache.has(cacheKey)) return { ok: true, ...this.previewCache.get(cacheKey), cached: true };
    this.cancelPreview();
    const controller = new AbortController();
    this.activeRequest = controller;
    const timeout = setTimeout(() => controller.abort(), this.previewTimeoutMs);
    try {
      const candidate = candidates[candidateIndex];
      const proxyFakeIp = proxyFakeIpForPreview(candidate, chapter.url, this.resolveProxy);
      const response = await safeFetch(candidate, { signal: controller.signal,
        headers: { Accept: "image/jpeg,image/png,image/webp,image/*;q=0.8", "User-Agent": "Tuxia/0.5", Referer: chapter.url } }, this.fetch,
      { resolveDns: this.publicNetwork, proxyFakeIp });
      if (!response.ok) throw new Error(`图片服务器返回 HTTP ${response.status}`);
      if (!response.body) throw new Error("图片服务器未返回内容");
      const chunks = []; let length = 0;
      for await (const chunk of response.body) {
        length += chunk.length;
        if (length > MAX_PREVIEW_BYTES) { controller.abort(); throw new Error("预览图片超过12MB限制"); }
        chunks.push(chunk);
      }
      if (controller.signal.aborted) throw new Error("预览已取消或超时");
      const bytes = Buffer.concat(chunks);
      const digest = hash(bytes);
      let strict = false; let image = null; let state = "unreadable";
      try {
        const metadata = await sharp(bytes, { failOn: "error", limitInputPixels: MAX_PREVIEW_PIXELS }).metadata();
        await sharp(bytes, { failOn: "error", limitInputPixels: MAX_PREVIEW_PIXELS }).stats();
        if (!metadata.width || !metadata.height) throw new Error("无法读取图片尺寸");
        strict = true;
        const format = metadata.format === "jpeg" ? "jpg" : metadata.format;
        image = { buffer: bytes, mime: MIME[format] ?? "application/octet-stream" };
        state = "valid";
      } catch {
        if (bytes[0] === 0xff && bytes[1] === 0xd8) {
          try {
            const png = await sharp(bytes, { failOn: "none", limitInputPixels: MAX_PREVIEW_PIXELS }).png().toBuffer();
            if (png.length > MAX_PREVIEW_DECODED_BYTES) throw new Error("残缺预览解码结果过大");
            image = { buffer: png, mime: "image/png" };
            state = "partial";
          } catch { /* No safe preview available. */ }
        }
      }
      const previous = [...this.previewCache.values()].find((item) => item.sha256 === digest);
      const result = { state, sha256: digest, bytes: bytes.length, strict, imageUrl: image ? this.registerImage(image) : null,
        sameAsEarlierCandidate: Boolean(previous), missingPercent: null,
        message: state === "partial" ? "残缺预览；缺失比例未知，不能作为完整下载" : state === "valid" ? "图片可完整解码；仅供检查，不改变任务状态" : "无法解码为可预览图片" };
      this.previewCache.set(cacheKey, result);
      if (this.previewCache.size > 8) {
        const oldest = this.previewCache.keys().next().value;
        const evicted = this.previewCache.get(oldest);
        if (evicted?.imageUrl) this.images.delete(new URL(evicted.imageUrl).pathname.slice(1));
        this.previewCache.delete(oldest);
      }
      return { ok: true, ...result, cached: false };
    } finally { clearTimeout(timeout); if (this.activeRequest === controller) this.activeRequest = null; }
  }
  async mark(order, number, value) {
    if (!MARKS.has(value)) throw new Error("检查标记无效");
    const { key } = this.findPage(order, number);
    this.notes.marks[key] = value;
    await this.writeNotes();
    return { ok: true, mark: value };
  }
  async saveAcceptedPartial(order, number) {
    const { chapter, key } = this.findPage(order, number);
    if (this.notes.marks[key] !== 'readable') throw new Error('请先将此页人工标记为“不影响阅读”');
    const reference = this.notes.kept[key];
    if (reference?.filename !== `${key}.png`) throw new Error('请先预览并保留残缺参考图片');
    const notesRoot = this.notesDir(this.root);
    const official = new (require('./official-chapters.cjs').OfficialChapters)({ taskStore: this.taskStore });
    await official.open(this.root);
    const result = await official.savePartial(order, number, path.join(notesRoot, 'kept', reference.filename), {
      allowedRoot: path.join(notesRoot, 'kept'), source: chapter.url, error: this.findPage(order, number).page.record?.error
    });
    await this.refresh();
    return result;
  }
  async replaceAcceptedPartial(order, number, candidateIndex = 0) {
    const { chapter, page, key } = this.findPage(order, number);
    const preview = this.previewCache.get(`${key}:${candidateIndex}`);
    if (preview?.state !== 'valid' || !preview.imageUrl) throw new Error('请先预览通过严格校验的完整图片');
    const image = this.images.get(new URL(preview.imageUrl).pathname.slice(1));
    if (!image?.buffer) throw new Error('完整图片预览已过期，请重新预览');
    const source = page.record?.candidates?.[candidateIndex];
    if (!source) throw new Error('图片来源无效');
    const official = new (require('./official-chapters.cjs').OfficialChapters)({ taskStore: this.taskStore });
    await official.open(this.root);
    const result = await official.replacePartialWithComplete(order, number, image.buffer, source);
    const task = await this.taskStore.read(this.root);
    const record = task.chapters.find((item) => item.order === order)?.pages.find((item) => item.pageNumber === number);
    if (!record) throw new Error('正式图片已保存，但原任务页位不存在；请运行复核文件');
    Object.assign(record, { status: 'success', savedFile: path.basename(result.file), validation: result.validation, sourceUrl: source, error: null });
    const target = task.chapters.find((item) => item.order === order);
    if (require('./comic-downloader.cjs').hasExpectedPageSequence(target) && target.pages.every((item) => item.status === 'success')) {
      target.status = 'complete'; target.error = null;
    }
    task.status = task.selectedOrders?.every((value) => task.chapters.find((item) => item.order === value)?.status === 'complete') ? 'complete' : 'partial';
    await this.taskStore.write(this.root, task);
    await this.refresh(task);
    return result;
  }
  async keep(order, number, candidateIndex = 0) {
    const { chapter, key } = this.findPage(order, number);
    if (!Number.isSafeInteger(candidateIndex) || candidateIndex < 0) throw new Error("图片来源无效");
    const preview = this.previewCache.get(`${key}:${candidateIndex}`);
    if (preview?.state !== "partial" || !preview.imageUrl) throw new Error("请先预览当前残缺图片");
    const image = this.images.get(new URL(preview.imageUrl).pathname.slice(1));
    if (!image?.buffer) throw new Error("残缺预览已过期，请重新预览");
    const directory = path.join(this.notesDir(this.root), "kept");
    await this.fs.mkdir(directory, { recursive: true });
    const filename = `${key}.png`;
    await this.fs.writeFile(path.join(directory, filename), image.buffer);
    this.notes.kept[key] = { filename, chapterUrl: chapter.url, pageNumber: number };
    await this.writeNotes();
    return { ok: true, referenceUrl: await this.referenceUrl(this.root, chapter.url, number) };
  }
  async unkeep(order, number) {
    const { key } = this.findPage(order, number);
    const item = this.notes.kept[key];
    if (item) {
      delete this.notes.kept[key];
      await this.writeNotes();
      if (item.filename === `${key}.png`) await this.fs.rm(path.join(this.notesDir(this.root), "kept", item.filename), { force: true });
    }
    return { ok: true };
  }
  async referenceUrl(root, chapterUrl, number) {
    const key = pageKey(chapterUrl, number);
    const notes = this.root === root ? this.notes : await this.readNotes(root);
    if (notes.kept[key]?.filename !== `${key}.png`) return null;
    const file = path.join(this.notesDir(root), "kept", `${key}.png`);
    try {
      if (!(await this.fs.lstat(file)).isFile()) return null;
      return this.registerImage({ file, mime: "image/png", kept: true, authorizedRoot: root });
    } catch { return null; }
  }
  async exportKept(parentDirectory) {
    if (!this.root || !this.task) throw new Error("请先打开漫画任务");
    const parent = await this.fs.realpath(parentDirectory);
    if (!(await this.fs.stat(parent)).isDirectory()) throw new Error("导出位置不可用");
    if (within(this.root, parent)) throw new Error("不能导出到原漫画目录内");
    const destination = path.join(parent, `图匣残缺参考-${new Date().toISOString().replace(/[:.]/g, "-")}`);
    await this.fs.mkdir(destination);
    let count = 0;
    try {
      for (const [key, item] of Object.entries(this.notes.kept)) {
        if (item.filename !== `${key}.png`) continue;
        const chapter = this.chapters.find((entry) => entry.url === item.chapterUrl);
        if (!chapter || !Number.isSafeInteger(item.pageNumber)) continue;
        const source = path.join(this.notesDir(this.root), "kept", `${key}.png`);
        const validation = await validateImageFile(source);
        if (validation.format !== "png") throw new Error("残缺参考图片格式异常");
        const name = `第${String(chapter.order + 1).padStart(3, "0")}话-${String(item.pageNumber).padStart(3, "0")}-残缺参考.png`;
        await this.fs.copyFile(source, path.join(destination, name), require("node:fs").constants.COPYFILE_EXCL);
        count += 1;
      }
      await this.fs.writeFile(path.join(destination, "说明.txt"), "这些是残缺图片的阅读参考，不代表原始章节下载完整。\r\n");
      return { ok: true, destination, count };
    } catch (error) { throw new Error(`已导出 ${count} 张至 ${destination}，随后失败：${error.message}`); }
  }
  async imageResponse(rawUrl) {
    try {
      const url = new URL(rawUrl);
      if (url.hostname !== this.token || !/^\/[0-9a-f-]{36}$/.test(url.pathname)) throw new Error("地址无效");
      const item = this.images.get(url.pathname.slice(1));
      if (!item) throw new Error("图片不存在");
      if (item.buffer) return new Response(item.buffer, { headers: { "Content-Type": item.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
      const real = await this.fs.realpath(item.file);
      const selectedRoot = item.authorizedRoot ?? this.root;
      if (!selectedRoot || (selectedRoot !== this.root && selectedRoot !== this.readerRoot) ||
        (!within(selectedRoot, real) && !within(this.notesDir(selectedRoot), real))) throw new Error("图片越界");
      const bytes = await this.fs.readFile(real);
      return new Response(bytes, { headers: { "Content-Type": item.mime, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
    } catch { return new Response("Not found", { status: 404 }); }
  }
}

module.exports = { ComicInspector, pageKey, MARKS, proxyFakeIpForPreview };
