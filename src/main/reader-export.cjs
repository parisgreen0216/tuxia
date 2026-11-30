const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { scanLibrary, chapterPages, within } = require("./reader-library.cjs");
const { ComicTaskStore } = require("./comic-task-store.cjs");
const { validateImageFile, sameValidation } = require("./comic-downloader.cjs");
const { ChapterVariants } = require("./chapter-variants.cjs");

const safeName = (value) => String(value).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").replace(/[. ]+$/g, "").slice(0, 90) || "漫画";
const exists = async (name) => fs.lstat(name).then(() => true, (error) => { if (error.code === "ENOENT") return false; throw error; });

class ReaderExport {
  constructor(inspector = null) { this.inspector = inspector; this.job = null; this.running = false; this.context = null; }
  async prepare(rootInput, parentInput, { includeReferences = false } = {}) {
    const root = await fs.realpath(rootInput);
    const parent = await fs.realpath(parentInput);
    if (!(await fs.stat(parent)).isDirectory()) throw new Error("请选择导出位置");
    const task = await new ComicTaskStore().read(root);
    const library = await scanLibrary(root, { includeEmptyNames: new Set(task?.chapters?.map((item) => item.directory) ?? []) });
    const destination = path.join(parent, `${safeName(library.title)}-阅读副本`);
    if (within(root, destination)) throw new Error("导出位置不能位于原漫画目录内");
    if (await exists(destination)) throw new Error("导出目录已存在，请选择其他位置");
    const variants = task ? new ChapterVariants() : null;
    const variantData = variants ? await variants.open(root) : { variants: [], active: {} };
    return { root, destination, stage: `${destination}.tuxia-export-part`, library, task, variants, variantData, includeReferences: Boolean(includeReferences) };
  }
  status() { return this.job ? { status: this.job.status, destination: this.job.destination, chaptersDone: this.job.chaptersDone,
    chaptersTotal: this.job.chaptersTotal, filesCopied: this.job.filesCopied, error: this.job.error ?? null } : { status: "idle" }; }
  async start(plan) {
    if (this.running) throw new Error("导出正在进行");
    const { root, destination, stage, library, task, variants, variantData, includeReferences } = plan;
    if (await exists(destination)) throw new Error("导出目录已存在，不能覆盖");
    if (await exists(stage)) {
      const stat = await fs.lstat(stage);
      if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(stage) !== stage) throw new Error("未完成导出目录不是安全的普通目录");
    } else await fs.mkdir(stage);
    const stateFile = path.join(stage, ".tuxia-export-state.json");
    let state;
    if (await exists(stateFile)) {
      state = JSON.parse(await fs.readFile(stateFile, "utf8"));
      if (state.root !== root || state.includeReferences !== includeReferences ||
        JSON.stringify(state.activeVersions) !== JSON.stringify(variantData.active)) throw new Error("未完成的导出目录属于另一项任务或阅读版本已变化");
    } else {
      if ((await fs.readdir(stage)).length) throw new Error("暂存目录已有未知文件，不能覆盖");
      state = { root, includeReferences, activeVersions: variantData.active, completed: {}, filesCopied: 0, notes: [] };
      await this.writeState(stateFile, state);
    }
    this.job = { status: "running", destination, chaptersDone: Object.keys(state.completed).length,
      chaptersTotal: library.chapters.length, filesCopied: state.filesCopied };
    this.context = { root, destination, stage, library, task, variants, variantData, includeReferences, state, stateFile };
    this.running = true;
    void this.run(this.context);
    return this.status();
  }
  async writeState(file, state) {
    const temporary = `${file}.${randomUUID()}.tmp`;
    try { await fs.writeFile(temporary, JSON.stringify(state), { flag: "wx" }); await fs.rename(temporary, file); }
    finally { await fs.rm(temporary, { force: true }); }
  }
  pause() { if (this.job?.status === "running") this.job.status = "paused"; return this.status(); }
  resume() {
    if (this.job?.status !== "paused" || this.running || !this.context) throw new Error("导出尚未暂停完成");
    this.job.status = "running"; this.running = true; void this.run(this.context); return this.status();
  }
  async run(context) {
    const { root, destination, stage, library, task, variants, variantData, state, stateFile } = context;
    try {
      for (const chapter of library.chapters) {
        if (this.job.status !== "running") return;
        if (state.completed[chapter.order]) continue;
        const taskChapter = task?.chapters?.find((item) => item.directory === chapter.name);
        const selected = taskChapter ? variantData.active[taskChapter.order] ?? "original" : "original";
        const variant = selected === "original" ? null : variantData.variants.find((item) => item.chapterOrder === taskChapter?.order && item.id === selected && item.status === "complete");
        if (selected !== "original" && !variant) throw new Error(`章节替代版本不可用：${chapter.name}`);
        const sourcePages = variant ? await variants.pages(variant) : await chapterPages(library, chapter.order).catch((error) => {
          if (taskChapter && /没有可阅读的图片/.test(error.message)) return [];
          throw error;
        });
        const targetDir = path.join(stage, chapter.name);
        if (!within(stage, targetDir)) throw new Error("章节目录越界");
        if (await exists(targetDir)) {
          const stat = await fs.lstat(targetDir);
          if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(targetDir) !== targetDir) throw new Error("导出章节目录不是安全的普通目录");
        }
        await fs.mkdir(targetDir, { recursive: true });
        const missing = [];
        const expected = taskChapter && !variant ? taskChapter.expectedPageCount : sourcePages.length;
        const byNumber = new Map(sourcePages.map((page) => [Number(path.parse(page.name).name), page]));
        for (let number = 1; number <= expected; number += 1) {
          if (this.job.status !== "running") return;
          const source = variant ? sourcePages[number - 1] : taskChapter ? byNumber.get(number) : sourcePages[number - 1];
          if (!source) { missing.push(number); continue; }
          const record = taskChapter && !variant ? taskChapter.pages.find((page) => page.pageNumber === number) : null;
          try {
            const validation = await validateImageFile(source.filePath);
            if (record?.validation && !sameValidation(record.validation, validation)) throw new Error("与原任务哈希不符");
            const filename = taskChapter || variant ? `${String(number).padStart(3, "0")}.${validation.format}` : source.name;
            const target = path.join(targetDir, filename);
            if (!within(targetDir, target)) throw new Error("文件名越界");
            if (await exists(target)) {
              let copied;
              try { copied = await validateImageFile(target); }
              catch (error) { throw new Error(`导出目标文件冲突：${target}（${error.message}）`); }
              if (!sameValidation(validation, copied)) throw new Error(`导出目标文件冲突：${target}`);
            } else {
              try {
                await fs.copyFile(source.filePath, target, require("node:fs").constants.COPYFILE_EXCL);
                const copied = await validateImageFile(target);
                if (!sameValidation(validation, copied)) throw new Error(`导出校验失败：${target}`);
                state.filesCopied += 1; this.job.filesCopied = state.filesCopied;
              } catch (error) {
                if (error.code !== "EEXIST") await fs.rm(target, { force: true });
                throw error;
              }
            }
          } catch (error) {
            if (/导出目标文件冲突|导出校验失败/.test(error.message) || error.code === "EEXIST") throw error;
            missing.push(number);
          }
        }
        if (missing.length) {
          const note = `${chapter.name}：缺少或无效页 ${missing.map((value) => String(value).padStart(3, "0")).join("、")}`;
          state.notes.push(note);
          await fs.writeFile(path.join(targetDir, "缺页说明.txt"), `${note}\r\n原任务未修改；本章不能视为完整。\r\n`);
          if (context.includeReferences && taskChapter && this.inspector) {
            const notes = await this.inspector.readNotes(root);
            const referenceDir = path.join(targetDir, "残缺参考");
            for (const number of missing) {
              const { pageKey } = require("./comic-inspector.cjs");
              const key = pageKey(taskChapter.url, number);
              if (notes.kept[key]?.filename !== `${key}.png`) continue;
              const source = path.join(this.inspector.notesDir(root), "kept", `${key}.png`);
              if (!(await exists(source))) continue;
              await validateImageFile(source);
              await fs.mkdir(referenceDir, { recursive: true });
              const target = path.join(referenceDir, `${String(number).padStart(3, "0")}-残缺参考.png`);
              if (!(await exists(target))) await fs.copyFile(source, target, require("node:fs").constants.COPYFILE_EXCL);
            }
          }
        }
        state.completed[chapter.order] = { version: selected, expected, missing };
        this.job.chaptersDone += 1;
        await this.writeState(stateFile, state);
      }
      await fs.writeFile(path.join(stage, "来源与完整性说明.txt"), [
        `来源漫画：${library.title}`, `原目录：${root}`, `导出时间：${new Date().toISOString()}`,
        ...Object.entries(state.completed).map(([order, value]) => `${library.chapters[Number(order)]?.name ?? order}：${value.version === "original" ? "原始版本" : "替代版本 " + value.version}；预期 ${value.expected} 页；缺失 ${value.missing.length} 页`),
        "", ...state.notes
      ].join("\r\n"));
      await fs.rm(stateFile);
      if (await exists(destination)) throw new Error("导出目录已出现同名文件，不能覆盖");
      await fs.rename(stage, destination);
      this.job.status = "done";
    } catch (error) { this.job.status = "failed"; this.job.error = error.message; }
    finally { this.running = false; }
  }
}

module.exports = { ReaderExport, safeName };
