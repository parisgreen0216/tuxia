const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { COPYFILE_EXCL } = require("node:fs").constants;
const { validateImageFile } = require("./comic-downloader.cjs");
const { imageOrder, within } = require("./reader-library.cjs");
const { ComicTaskStore } = require("./comic-task-store.cjs");

const IMAGE = /^.+\.(?:jpe?g|png|webp)$/i;
const VARIANT_DIR = ".tuxia-chapter-variants";

class ChapterVariants {
  constructor({ taskStore = new ComicTaskStore() } = {}) { this.taskStore = taskStore; this.root = null; this.task = null; }
  async open(directory) {
    const root = await fs.realpath(directory);
    const task = await this.taskStore.read(root);
    if (!task?.chapters?.length) throw new Error("请选择已有漫画任务目录");
    this.root = root; this.task = task;
    return this.list();
  }
  chapter(order) {
    if (!Number.isSafeInteger(order) || order < 0) throw new Error("章节编号无效");
    const chapter = this.task?.chapters?.find((item) => item.order === order);
    if (!chapter) throw new Error("章节不存在");
    return chapter;
  }
  base() { if (!this.root) throw new Error("请先打开漫画任务"); return path.join(this.root, VARIANT_DIR); }
  manifestFile() { return path.join(this.base(), "manifest.json"); }
  async read() {
    try {
      const value = JSON.parse(await fs.readFile(this.manifestFile(), "utf8"));
      if (value?.version !== 1 || !Array.isArray(value.variants) || typeof value.active !== "object") throw new Error("版本记录结构无效");
      return value;
    } catch (error) {
      if (error.code === "ENOENT") return { version: 1, variants: [], active: {} };
      throw new Error(`章节版本记录无法读取：${error.message}`);
    }
  }
  async write(value) {
    const base = this.base(); await this.ensureBase();
    const temporary = path.join(base, `manifest-${randomUUID()}.tmp`);
    try {
      const file = await fs.open(temporary, 'wx');
      try { await file.writeFile(JSON.stringify(value, null, 2)); await file.sync(); }
      finally { await file.close(); }
      for (let attempt = 0; attempt < 8; attempt++) {
        try { await fs.rename(temporary, this.manifestFile()); break; }
        catch (error) {
          if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt === 7) throw error;
          await new Promise((resolve) => setTimeout(resolve, 30 * (attempt + 1)));
        }
      }
    }
    finally { await fs.rm(temporary, { force: true }); }
  }
  async ensureBase() {
    const base = this.base();
    try {
      const stat = await fs.lstat(base);
      if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(base) !== base) throw new Error("替代版本目录不是安全的普通目录");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      await fs.mkdir(base, { recursive: true });
    }
  }
  variantPath(item) {
    if (!item || !Number.isSafeInteger(item.chapterOrder) || item.chapterOrder < 0 || !/^[0-9a-f-]{36}$/i.test(item.id)) throw new Error("版本记录路径无效");
    const result = path.join(this.base(), String(item.chapterOrder), item.id);
    if (!within(this.base(), result)) throw new Error("版本记录越界");
    return result;
  }
  async prepareVariantDirectory(item) {
    await this.ensureBase();
    const destination = this.variantPath(item);
    const orderDir = path.dirname(destination);
    for (const directory of [orderDir, destination]) {
      try {
        const stat = await fs.lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('替代章节目录不能是链接');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await fs.mkdir(directory);
      }
    }
    return destination;
  }
  async list() {
    const data = await this.read();
    return { variants: data.variants, active: data.active };
  }
  async inspectLocal(order, directory) {
    const chapter = this.chapter(order);
    const source = await fs.realpath(directory);
    if (within(this.root, source) || within(source, this.root)) throw new Error("请选择漫画任务目录之外的独立图片文件夹");
    const entries = await fs.readdir(source, { withFileTypes: true });
    const names = entries.filter((entry) => entry.isFile() && IMAGE.test(entry.name)).map((entry) => entry.name).sort(imageOrder);
    if (!names.length) throw new Error("文件夹中没有可导入的图片");
    if (names.length > 1000) throw new Error("单章图片超过1000张，请检查所选文件夹");
    const pages = [];
    for (const [index, name] of names.entries()) {
      const file = path.join(source, name);
      const real = await fs.realpath(file);
      if (!within(source, real) || real !== file) throw new Error(`图片路径越界：${name}`);
      const validation = await validateImageFile(real);
      pages.push({ index: index + 1, sourceName: name, format: validation.format, width: validation.width, height: validation.height, bytes: validation.bytes, sha256: validation.sha256 });
    }
    return { chapterOrder: order, originalChapter: chapter.name, originalCount: chapter.expectedPageCount,
      sourceDirectory: source, count: pages.length, pages, samples: [pages[0], pages[Math.floor((pages.length - 1) / 2)], pages.at(-1)] };
  }
  async importLocal(order, directory, expected) {
    const preview = await this.inspectLocal(order, directory);
    if (!expected || expected.sourceDirectory !== preview.sourceDirectory || expected.count !== preview.count ||
      expected.pages?.length !== preview.pages.length || preview.pages.some((page, index) => page.sha256 !== expected.pages[index].sha256)) {
      throw new Error("导入前图片已变化，请重新预览并确认");
    }
    const id = randomUUID();
    const item = { id, chapterOrder: order, kind: "local", sourceDirectory: preview.sourceDirectory,
      title: path.basename(preview.sourceDirectory), count: preview.count, status: "complete", addedAt: new Date().toISOString(), pages: [] };
    const destination = this.variantPath(item);
    await this.ensureBase();
    const orderDir = path.dirname(destination);
    if (await fs.lstat(orderDir).then((stat) => stat.isSymbolicLink(), (error) => error.code === "ENOENT" ? false : Promise.reject(error))) throw new Error("替代章节目录不能是链接");
    await fs.mkdir(destination, { recursive: true });
    try {
      for (const page of preview.pages) {
        const filename = `${String(page.index).padStart(3, "0")}.${page.format}`;
        const target = path.join(destination, filename);
        await fs.copyFile(path.join(preview.sourceDirectory, page.sourceName), target, COPYFILE_EXCL);
        const actual = await validateImageFile(target);
        if (actual.sha256 !== page.sha256 || actual.bytes !== page.bytes) throw new Error(`导入校验失败：${page.sourceName}`);
        item.pages.push({ number: page.index, filename, ...actual });
      }
      const manifest = await this.read();
      manifest.variants.push(item);
      await this.write(manifest);
      return item;
    } catch (error) { await fs.rm(destination, { recursive: true, force: true }); throw error; }
  }
  async setActive(order, id) {
    this.chapter(order);
    const data = await this.read();
    if (id !== "original") {
      const item = data.variants.find((variant) => variant.chapterOrder === order && variant.id === id && variant.status === "complete");
      if (!item) throw new Error("没有可用的完整替代版本");
      await this.pages(item);
    }
    data.active[order] = id;
    await this.write(data);
    return { chapterOrder: order, active: id };
  }
  async reassociate(fromOrder, id, toOrder) {
    this.chapter(fromOrder); this.chapter(toOrder);
    if (fromOrder === toOrder) throw new Error('请选择不同的目标章节');
    const manifest = await this.read();
    const source = manifest.variants.find((item) => item.id === id && item.chapterOrder === fromOrder && item.status === 'complete');
    if (!source) throw new Error('原章节没有该完整替代版本');
    const pages = await this.pages(source);
    const item = { ...source, id: randomUUID(), chapterOrder: toOrder, addedAt: new Date().toISOString(),
      reassociatedFrom: { chapterOrder: fromOrder, variantId: id }, pages: source.pages.map((page) => ({ ...page })) };
    const destination = await this.prepareVariantDirectory(item);
    try {
      for (const page of pages) {
        const target = path.join(destination, page.name);
        await fs.copyFile(page.filePath, target, COPYFILE_EXCL);
        const actual = await validateImageFile(target);
        if (actual.sha256 !== source.pages[page.number - 1].sha256) throw new Error(`重新关联校验失败：${page.name}`);
      }
      manifest.variants.push(item);
      await this.write(manifest);
      return item;
    } catch (error) { await fs.rm(destination, { recursive: true, force: true }); throw error; }
  }
  async pages(item) {
    const directory = this.variantPath(item);
    if (!Array.isArray(item.pages) || !item.pages.length || item.pages.length !== item.count) throw new Error("替代章节页位不完整");
    const result = [];
    for (const [index, page] of item.pages.entries()) {
      if (page.number !== index + 1 || !new RegExp(`^${String(page.number).padStart(3, "0")}\\.(?:jpg|png|webp)$`, "i").test(page.filename)) throw new Error("替代章节页位顺序无效");
      const filePath = path.join(directory, page.filename);
      const real = await fs.realpath(filePath);
      if (!within(directory, real) || real !== filePath) throw new Error("替代章节图片越界");
      const actual = await validateImageFile(real);
      if (actual.sha256 !== page.sha256 || actual.bytes !== page.bytes) throw new Error(`替代章节图片已变化：${page.filename}`);
      result.push({ name: page.filename, filePath: real, width: actual.width, height: actual.height, number: page.number });
    }
    return result;
  }
}

module.exports = { ChapterVariants, VARIANT_DIR };
