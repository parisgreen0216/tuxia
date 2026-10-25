const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const { Readable } = require("node:stream");
const { randomUUID } = require("node:crypto");
const { scanLibrary, chapterPages, within } = require("./reader-library.cjs");

const MIME = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

class ReaderService {
  constructor(progressStore) {
    this.progressStore = progressStore;
    this.library = null;
    this.pages = null;
    this.activeOrder = null;
    this.token = randomUUID();
  }
  async openDirectory(directory) {
    const library = await scanLibrary(directory);
    this.library = library;
    this.pages = null;
    this.activeOrder = null;
    this.token = randomUUID();
    return this.catalog();
  }
  async catalog() {
    if (!this.library) throw new Error("请先选择漫画文件夹");
    const progress = await this.progressStore.read(this.library.root);
    return { title: this.library.title, directory: this.library.root, warnings: this.library.warnings,
      chapters: this.library.chapters.map(({ name, order, pageCount }) => ({ name, order, pageCount })), progress };
  }
  async openChapter(order) {
    if (!this.library || !Number.isInteger(order) || order < 0 || order >= this.library.chapters.length) throw new Error("章节不存在");
    const pages = await chapterPages(this.library, order);
    this.pages = pages;
    this.activeOrder = order;
    this.token = randomUUID();
    return { title: this.library.title, chapter: this.library.chapters[order].name, order,
      pages: pages.map((page, index) => ({ index, name: page.name, width: page.width, height: page.height,
        url: `tuxia-reader://${this.token}/${order}/${index}` })) };
  }
  async saveProgress(value) {
    if (!this.library || !Number.isInteger(value?.chapter) || !this.library.chapters[value.chapter]) throw new Error("阅读章节无效");
    const count = this.library.chapters[value.chapter].pageCount;
    if (!Number.isInteger(value.page) || value.page < 0 || value.page >= count) throw new Error("阅读页位无效");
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
      if (!page || !this.library) return new Response("Not found", { status: 404 });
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
