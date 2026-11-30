const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const { Readable } = require("node:stream");
const { randomUUID } = require("node:crypto");
const { scanLibrary, chapterPages, within } = require("./reader-library.cjs");
const { ComicTaskStore } = require("./comic-task-store.cjs");
const { validateImageFile, sameValidation } = require("./comic-downloader.cjs");

const MIME = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

class ReaderService {
  constructor(progressStore, inspector = null, variants = null) {
    this.progressStore = progressStore;
    this.inspector = inspector;
    this.variants = variants;
    this.task = null;
    this.officialState = null;
    this.library = null;
    this.pages = null;
    this.activeOrder = null;
    this.token = randomUUID();
  }
  async openDirectory(directory) {
    const root = await fs.realpath(directory);
    const task = await new ComicTaskStore().read(root);
    const library = await scanLibrary(root, { includeEmptyNames: new Set(task?.chapters?.map((chapter) => chapter.directory) ?? []) });
    if (this.inspector) this.inspector.readerRoot = library.root;
    this.task = task;
    this.officialState = task ? await require('./official-chapters.cjs').readOfficialState(root) : null;
    if (task && this.variants) await this.variants.open(root);
    if (this.task) {
      const byDirectory = new Map(this.task.chapters.map((chapter) => [chapter.directory, chapter]));
      for (const chapter of library.chapters) {
        chapter.taskChapter = byDirectory.get(chapter.name) ?? null;
        if (chapter.taskChapter?.expectedPageCount > 0) chapter.pageCount = this.officialState?.applied[chapter.taskChapter.order]?.count ?? chapter.taskChapter.expectedPageCount;
      }
    }
    this.library = library;
    this.pages = null;
    this.activeOrder = null;
    this.token = randomUUID();
    return this.catalog();
  }
  async catalog() {
    if (!this.library) throw new Error("请先选择漫画文件夹");
    const progress = await this.progressStore.read(this.library.root);
    const versionData = this.task && this.variants ? await this.variants.list() : { variants: [], active: {} };
    return { title: this.library.title, directory: this.library.root, warnings: this.library.warnings,
      hasDownloadTask: Boolean(this.task),
      chapters: this.library.chapters.map(({ name, order, pageCount, taskChapter }) => ({ name, order, pageCount, taskOrder: taskChapter?.order ?? null,
        activeVersion: versionData.active[taskChapter?.order] ?? "original",
        variants: versionData.variants.filter((item) => item.chapterOrder === taskChapter?.order).map(({ id, title, count, status }) => ({ id, title, count, status })) })), progress };
  }
  async openChapter(order, versionId = null) {
    if (!this.library || !Number.isInteger(order) || order < 0 || order >= this.library.chapters.length) throw new Error("章节不存在");
    const taskChapter = this.library.chapters[order].taskChapter;
    const versionData = taskChapter && this.variants ? await this.variants.list() : { variants: [], active: {} };
    const activeVersion = versionId ?? versionData.active[taskChapter?.order] ?? "original";
    if (activeVersion !== "original") {
      const variant = versionData.variants.find((item) => item.chapterOrder === taskChapter?.order && item.id === activeVersion && item.status === "complete");
      if (!variant) throw new Error("替代章节不存在或尚未完成校验");
      const pages = await this.variants.pages(variant);
      this.pages = pages; this.activeOrder = order; this.token = randomUUID();
      return { title: this.library.title, chapter: this.library.chapters[order].name, order, taskOrder: taskChapter.order,
        version: activeVersion, versions: [{ id: "original", title: "原始版本" }, ...versionData.variants.filter((item) => item.chapterOrder === taskChapter.order && item.status === "complete").map((item) => ({ id: item.id, title: item.title }))],
        pages: pages.map((page, index) => ({ index, number: index + 1, name: page.name, width: page.width, height: page.height, missing: false,
          url: `tuxia-reader://${this.token}/${order}/${index}` })) };
    }
    let pages;
    try { pages = await chapterPages(this.library, order); }
    catch (error) {
      if (this.library.chapters[order].taskChapter?.expectedPageCount > 0 && /没有可阅读的图片/.test(error.message)) pages = [];
      else throw error;
    }
    if (taskChapter?.expectedPageCount > 0 && !this.officialState?.applied[taskChapter.order]) {
      const actual = new Map();
      for (const page of pages) {
        const stem = page.name.split(".")[0];
        if (!/^\d+$/.test(stem)) continue;
        const number = Number(stem);
        actual.set(number, [...(actual.get(number) ?? []), page]);
      }
      const records = new Map(taskChapter.pages.map((page) => [page.pageNumber, page]));
      pages = [];
      for (let number = 1; number <= taskChapter.expectedPageCount; number += 1) {
        const record = records.get(number);
        const files = actual.get(number) ?? [];
        const file = files.length === 1 ? files[0] : null;
        let valid = Boolean(file);
        if (file) {
          try {
            const stat = await fs.lstat(file.filePath);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0 ||
              (record?.status === "success" && record.savedFile && record.savedFile !== file.name) ||
              (record?.validation?.bytes && stat.size !== record.validation.bytes)) valid = false;
            if (valid && (record?.status !== "success" || !record.validation)) {
              const check = await validateImageFile(file.filePath);
              if (!sameValidation(record?.validation, check)) valid = false;
            }
          } catch { valid = false; }
        }
        pages.push(valid ? { ...file, number } : {
          name: `${String(number).padStart(3, "0")} 缺失`, number, filePath: null,
          width: null, height: null, missing: true,
          reason: files.length > 1 ? "同一页存在多个编号文件" : file ? "本地文件未通过校验" : record?.error ?? "本地图片文件缺失",
          referenceUrl: this.inspector ? await this.inspector.referenceUrl(this.library.root, taskChapter.url, number) : null
        });
      }
    }
    this.pages = pages;
    this.activeOrder = order;
    this.token = randomUUID();
    return { title: this.library.title, chapter: this.library.chapters[order].name, order, taskOrder: taskChapter?.order ?? null,
      version: "original", versions: [{ id: "original", title: "原始版本" }, ...versionData.variants.filter((item) => item.chapterOrder === taskChapter?.order && item.status === "complete").map((item) => ({ id: item.id, title: item.title }))],
      pages: pages.map((page, index) => ({ index, number: page.number ?? index + 1, name: page.name,
        width: page.width, height: page.height, missing: Boolean(page.missing), reason: page.reason ?? null,
        referenceUrl: page.referenceUrl ?? null,
        url: page.missing ? null : `tuxia-reader://${this.token}/${order}/${index}` })) };
  }
  async saveProgress(value) {
    if (!this.library || !Number.isInteger(value?.chapter) || !this.library.chapters[value.chapter]) throw new Error("阅读章节无效");
    const count = value.version && value.version !== "original"
      ? (await this.variants.list()).variants.find((item) => item.chapterOrder === this.library.chapters[value.chapter].taskChapter?.order && item.id === value.version)?.count
      : this.library.chapters[value.chapter].pageCount;
    if (!Number.isSafeInteger(count) || !Number.isInteger(value.page) || value.page < 0 || value.page >= count) throw new Error("阅读页位无效");
    return this.progressStore.save(this.library.root, value);
  }
  closeChapter() {
    this.pages = null;
    this.activeOrder = null;
    this.token = randomUUID();
  }
  async imageResponse(rawUrl) {
    try {
      const url = new URL(rawUrl);
      const match = /^\/(\d+)\/(\d+)$/.exec(url.pathname);
      if (url.hostname !== this.token || !match || !this.pages || Number(match[1]) !== this.activeOrder) return new Response("Not found", { status: 404 });
      const page = this.pages[Number(match[2])];
      if (!page?.filePath || !this.library) return new Response("Not found", { status: 404 });
      const realPath = await fs.realpath(page.filePath);
      if (!within(this.library.root, realPath) || realPath !== page.filePath) return new Response("Forbidden", { status: 403 });
      const stat = await fs.stat(realPath);
      if (!stat.isFile()) return new Response("Not found", { status: 404 });
      const extension = page.name.split(".").at(-1).toLowerCase();
      const mime = MIME[extension === "jpg" ? "jpeg" : extension];
      return new Response(Readable.toWeb(createReadStream(realPath)), {
        headers: { "Content-Type": mime, "Content-Length": String(stat.size), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" }
      });
    } catch { return new Response("Not found", { status: 404 }); }
  }
}

module.exports = { ReaderService };
