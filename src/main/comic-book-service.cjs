const fs = require("node:fs/promises");
const path = require("node:path");
const { ComicService, publicAnalysis } = require("./comic-service.cjs");
const { ComicChapterDownloader, safePagePath, sameValidation, validateImageFile, hasExpectedPageSequence } = require("./comic-downloader.cjs");
const { chapterDirectoryName, parseComicCatalog, parseComicChapter, sanitizeWindowsName } = require("./comic-parser.cjs");
const { createHash } = require('node:crypto');
const { ChapterSourceRegistry, isRoumanLoadingImage } = require('./chapter-sources.cjs');

const TASK_VERSION = 2;
const DEFAULT_MIN_FREE_BYTES = 256 * 1024 * 1024;
async function officialStateForTask(root) {
  const { OfficialChapters, readOfficialState } = require('./official-chapters.cjs');
  // Test services may use an in-memory task directory. Real interrupted swaps recover first.
  const journal = await fs.lstat(path.join(root, '.tuxia-official-swap.json')).then(() => true,
    (error) => error.code === 'ENOENT' ? false : Promise.reject(error));
  if (journal) return new OfficialChapters().open(root);
  return readOfficialState(root);
}

function selectedOrdersFrom(value, count) {
  if (!Array.isArray(value) || !value.length) throw Object.assign(new Error("请选择至少一个章节"), { code: "invalid-chapter-selection" });
  const orders = [...new Set(value.map(Number))].sort((a, b) => a - b);
  if (orders.some((order) => !Number.isSafeInteger(order) || order < 0 || order >= count)) {
    throw Object.assign(new Error("章节范围无效"), { code: "invalid-chapter-selection" });
  }
  return orders;
}

function safeChapterPath(workDirectory, directoryName) {
  if (!directoryName || directoryName !== path.basename(directoryName) || directoryName === "." || directoryName === "..") {
    throw Object.assign(new Error("章节目录名不安全"), { code: "unsafe-chapter-directory" });
  }
  const root = path.resolve(workDirectory);
  const target = path.resolve(root, directoryName);
  if (path.dirname(target).toLowerCase() !== root.toLowerCase()) {
    throw Object.assign(new Error("章节目录超出保存位置"), { code: "unsafe-chapter-directory" });
  }
  return target;
}

function chapterSummary(chapter) {
  const failedPages = [...new Set([
    ...(chapter.missingPages ?? []),
    ...chapter.pages.filter((page) => page.status !== "success").map((page) => page.pageNumber)
  ])].sort((a, b) => a - b);
  return {
    order: chapter.order,
    name: chapter.name,
    status: chapter.status,
    expectedPageCount: chapter.expectedPageCount,
    pageCountConfirmed: chapter.pageCountConfirmed,
    discoveredPageCount: chapter.pages.length,
    successCount: chapter.pages.filter((page) => page.status === "success").length,
    failedPages,
    failedCandidateCount: chapter.pages.filter((page) => page.status !== "success").reduce((sum, page) => sum + (page.candidates?.length ?? 0), 0),
    duplicatePages: chapter.duplicatePages ?? [],
    error: chapter.error ?? null,
    directory: chapter.directory
  };
}

function summarizeTask(task) {
  const selected = task.selectedOrders.map((order) => task.chapters[order]);
  const chapters = selected.map(chapterSummary);
  const completeCount = chapters.filter((chapter) => chapter.status === "complete").length;
  const incompleteCount = chapters.filter((chapter) => ["incomplete", "failed"].includes(chapter.status)).length;
  return {
    ok: true,
    workTitle: task.work.title,
    catalogUrl: task.work.catalogUrl,
    workDirectory: task.work.directory,
    selectedCount: selected.length,
    completeCount,
    incompleteCount,
    pendingCount: selected.length - completeCount - incompleteCount,
    status: task.status,
    pauseReason: task.pauseReason ?? null,
    chapters,
    taskPath: path.join(task.work.directory, ".tuxia-comic-task.json")
  };
}

class ComicBookService extends ComicService {
  constructor(options = {}) {
    super(options);
    this.minFreeBytes = options.minFreeBytes ?? DEFAULT_MIN_FREE_BYTES;
    this.diskSpace = options.diskSpace ?? (async (directory) => {
      const stat = await this.fs.statfs(directory);
      return Number(stat.bavail) * Number(stat.bsize);
    });
    this.downloaderFactory = options.downloaderFactory ?? ((progress) => new ComicChapterDownloader({
      fsPromises: this.fs,
      concurrency: 3,
      attemptsPerCandidate: 2,
      onProgress: progress
    }));
    this.sourceRegistry = options.sourceRegistry ?? new ChapterSourceRegistry();
    this.activeBook = null;
    this.pauseRequested = false;
    this.pauseReason = null;
  }

  async identify(catalogUrl) {
    const page = await this.fetchHtmlWithRetries(catalogUrl);
    const catalog = await parseComicCatalog(page.html, page.finalUrl);
    if (!catalog.workTitle || !catalog.chapters.length) {
      throw Object.assign(new Error("未识别到漫画目录章节"), { code: "comic-catalog-not-found" });
    }
    if (catalog.duplicateNumbers.length) {
      throw Object.assign(new Error(`目录中存在重复章节编号：${catalog.duplicateNumbers.join("、")}`), { code: "duplicate-chapters" });
    }
    return catalog;
  }

  async resolveBookDirectory(rootDirectory, catalog) {
    const root = path.resolve(rootDirectory);
    const rootTask = await this.taskStore.read(root);
    if (rootTask) {
      if (rootTask.work.catalogUrl !== catalog.catalogUrl) throw Object.assign(new Error("所选任务目录属于另一部作品"), { code: "comic-task-conflict" });
      return { workDirectory: root, existingTask: rootTask };
    }
    const workName = sanitizeWindowsName(catalog.workTitle, "漫画");
    const preferred = path.basename(root).toLowerCase() === workName.toLowerCase() ? root : path.join(root, workName);
    const existingTask = await this.taskStore.read(preferred);
    if (existingTask && existingTask.work.catalogUrl !== catalog.catalogUrl) {
      throw Object.assign(new Error("目标作品目录已有另一部漫画的任务文件，请更换保存位置"), { code: "comic-task-conflict" });
    }
    try {
      const stat = await this.fs.stat(preferred);
      if (!stat.isDirectory()) throw new Error("目标作品位置不是文件夹");
      if (!existingTask && !this.sourceRegistry.supportsCatalog(catalog.catalogUrl)) {
        throw Object.assign(new Error("目标作品文件夹已存在，但没有可恢复的图匣任务文件"), { code: "comic-directory-conflict" });
      }
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    return { workDirectory: preferred, existingTask,
      recoveringPlaceholderDirectory: !existingTask && await this.fs.stat(preferred).then(() => true, (error) => error.code === 'ENOENT' ? false : Promise.reject(error)) };
  }

  async checkPlaceholderRecovery(directory, catalog, selectedOrders) {
    for (const order of selectedOrdersFrom(selectedOrders, catalog.chapters.length)) {
      const chapter = catalog.chapters[order];
      const chapterPath = safeChapterPath(directory, chapterDirectoryName(chapter));
      let entries;
      try { entries = await this.fs.readdir(chapterPath, { withFileTypes: true }); }
      catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      for (const entry of entries) {
        if (!/^\d{3,}\.(?:jpe?g|png|webp)$/i.test(entry.name)) continue;
        if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`章节存在非普通图片文件：${entry.name}`);
        const bytes = await this.fs.readFile(path.join(chapterPath, entry.name));
        if (!isRoumanLoadingImage({ sha256: createHash('sha256').update(bytes).digest('hex') })) {
          throw new Error(`第${order + 1}話已有非 Loading 图片且任务记录缺失；为保护文件，请另选目录`);
        }
      }
    }
  }

  async prepare(catalogUrl, rootDirectory) {
    const catalog = await this.identify(catalogUrl);
    const root = path.resolve(String(rootDirectory || ""));
    if (!(await this.fs.stat(root)).isDirectory()) throw new Error("漫画保存位置不是文件夹");
    const { workDirectory, existingTask, recoveringPlaceholderDirectory } = await this.resolveBookDirectory(root, catalog);
    return {
      ok: true,
      ...publicAnalysis(catalog, null),
      workDirectory,
      existingTask: Boolean(existingTask),
      recoveringPlaceholderDirectory,
      existingStatus: existingTask?.status ?? null,
      existingSelectedOrders: existingTask?.selectedOrders ?? null,
      completedChapters: existingTask?.chapters?.filter((chapter) => chapter.status === "complete").length ?? 0,
      existingSummary: existingTask ? await this.inspectTask(workDirectory) : null
    };
  }

  createTask(catalog, workDirectory, existingTask, selectedOrders) {
    if (existingTask && existingTask.work.catalogUrl !== catalog.catalogUrl) {
      throw Object.assign(new Error("任务文件与漫画目录不匹配"), { code: "comic-task-conflict" });
    }
    const previousByUrl = new Map((existingTask?.chapters ?? []).map((chapter) => [chapter.url, chapter]));
    const usedDirectories = new Set();
    const chapters = catalog.chapters.map((chapter) => {
      const old = previousByUrl.get(chapter.url);
      const oldDirectory = old?.directory && old.directory === path.basename(old.directory) ? old.directory : null;
      const base = oldDirectory || chapterDirectoryName(chapter);
      let directory = base;
      for (let suffix = 2; usedDirectories.has(directory.toLowerCase()); suffix += 1) directory = `${base} (${suffix})`;
      usedDirectories.add(directory.toLowerCase());
      return {
        order: chapter.order,
        name: chapter.name,
        title: chapter.title,
        kind: chapter.kind,
        number: chapter.number,
        url: chapter.url,
        directory,
        expectedPageCount: old?.expectedPageCount ?? null,
        pageCountConfirmed: old?.pageCountConfirmed ?? false,
        missingPages: old?.missingPages ?? [],
        duplicatePages: old?.duplicatePages ?? [],
        status: old?.status === "complete" ? "complete" : old?.status === "incomplete" ? "incomplete" : "pending",
        error: old?.error ?? null,
        pages: old?.pages ?? []
      };
    });
    return {
      schemaVersion: TASK_VERSION,
      createdAt: existingTask?.createdAt ?? new Date().toISOString(),
      work: { title: catalog.workTitle, catalogUrl: catalog.catalogUrl, directory: workDirectory },
      selectedOrders: selectedOrdersFrom(selectedOrders, chapters.length),
      status: "pending",
      pauseReason: null,
      chapters
    };
  }

  async checkDiskSpace(directory) {
    const available = await this.diskSpace(directory);
    if (available < this.minFreeBytes) {
      const error = Object.assign(new Error(`磁盘剩余空间不足（约 ${Math.floor(available / 1024 / 1024)} MB），任务已暂停`), { code: "disk-space-low" });
      this.pauseReason = error.message;
      this.pauseRequested = true;
      throw error;
    }
  }

  async parseChapter(chapter) {
    const sourceAdapter = this.sourceRegistry.tryAdapter(chapter.url);
    let parsed;
    if (sourceAdapter) {
      const source = await sourceAdapter.probe(chapter.url);
      parsed = {
        expectedPageCount: source.pageCount, discoveredPageCount: source.pageCount, pageCountConfirmed: true,
        missingPages: [], duplicatePages: [], pages: source.pages.map((page) => ({
          pageNumber: page.number, sourcePosition: page.number - 1, candidates: [page.url],
          sourceKey: page.key, scrambled: page.scrambled, sourceAdapterId: source.adapterId
        }))
      };
    } else {
      const page = await this.fetchHtmlWithRetries(chapter.url);
      parsed = await parseComicChapter(page.html, page.finalUrl, chapter.name);
    }
    if (!parsed.pages.length) throw Object.assign(new Error("没有识别到正文图片页位"), { code: "comic-pages-not-found" });
    chapter.expectedPageCount = parsed.expectedPageCount;
    chapter.pageCountConfirmed = parsed.pageCountConfirmed;
    chapter.missingPages = parsed.missingPages;
    chapter.duplicatePages = parsed.duplicatePages;
    const previous = new Map(chapter.pages.map((item) => [item.pageNumber, item]));
    chapter.pages = parsed.pages.map((item) => ({
      ...item,
      ...(previous.get(item.pageNumber) ?? {}),
      candidates: item.candidates,
      sourcePosition: item.sourcePosition,
      sourceKey: item.sourceKey ?? null,
      scrambled: item.scrambled ?? false,
      sourceAdapterId: item.sourceAdapterId ?? null,
      status: previous.get(item.pageNumber)?.status ?? "waiting",
      retryCount: previous.get(item.pageNumber)?.retryCount ?? 0
    }));
  }

  async auditRoumanPlaceholders(task) {
    let changed = false;
    for (const order of task.selectedOrders) {
      const chapter = task.chapters[order];
      if (!this.sourceRegistry.tryAdapter(chapter.url)) continue;
      const directory = safeChapterPath(task.work.directory, chapter.directory);
      for (const page of chapter.pages) {
        if (page.status !== 'success' || !page.savedFile) continue;
        let bytes;
        try { bytes = await this.fs.readFile(safePagePath(directory, page)); }
        catch { continue; }
        if (!isRoumanLoadingImage({ sha256: createHash('sha256').update(bytes).digest('hex') })) continue;
        page.status = 'failed';
        page.error = '已保存的是 ROUMAN Loading 占位图，需重新获取';
        chapter.status = 'incomplete';
        chapter.error = '存在 Loading 占位图片';
        changed = true;
      }
    }
    if (changed) {
      task.status = 'partial';
      await this.taskStore.write(task.work.directory, task);
    }
  }

  emit(task, phase, chapter = null, pageProgress = null) {
    this.onProgress({ phase, ...summarizeTask(task), currentChapter: chapter ? chapterSummary(chapter) : null, pageProgress });
  }

  async runTask(task, options = {}) {
    if (this.activeBook) throw Object.assign(new Error("已有漫画任务正在运行"), { code: "comic-download-active" });
    const officialState = await officialStateForTask(task.work.directory);
    await this.auditRoumanPlaceholders(task);
    this.activeBook = task;
    this.pauseRequested = false;
    this.pauseReason = null;
    task.status = "running";
    try {
      await this.taskStore.write(task.work.directory, task);
      this.emit(task, "started");
      for (const order of task.selectedOrders) {
        if (this.pauseRequested) break;
        const chapter = task.chapters[order];
        const sourceAdapter = this.sourceRegistry.tryAdapter(chapter.url);
        if (officialState.applied[order]) {
          // An applied cross-site chapter is not part of the original-source retry job.
          this.emit(task, "chapter-applied-skipped", chapter);
          continue;
        }
        if (options.retryIncomplete && !["incomplete", "failed"].includes(chapter.status)) continue;
        const chapterDirectory = safeChapterPath(task.work.directory, chapter.directory);
        try {
          try {
            const existingDirectory = await this.fs.lstat(chapterDirectory);
            if (!existingDirectory.isDirectory() || existingDirectory.isSymbolicLink()) {
              throw Object.assign(new Error("章节保存位置不是普通文件夹"), { code: "unsafe-chapter-directory" });
            }
          } catch (error) {
            if (error?.code !== "ENOENT") throw error;
          }
          await this.checkDiskSpace(task.work.directory);
          if (this.pauseRequested) break;
          if (sourceAdapter || !chapter.pages.length || !chapter.pageCountConfirmed) {
            chapter.status = "parsing";
            this.emit(task, "parsing", chapter);
            await this.parseChapter(chapter);
            await this.taskStore.write(task.work.directory, task);
          }
          chapter.status = "downloading";
          chapter.error = null;
          await this.taskStore.write(task.work.directory, task);
          this.emit(task, "downloading", chapter);
          const downloader = this.downloaderFactory((progress) => this.emit(task, "page", chapter, progress));
          const result = await downloader.download({
            chapter,
            directory: chapterDirectory,
            sourceAdapter,
            shouldPause: () => this.pauseRequested,
            skipPage: (page) => Boolean(officialState.partial[order]?.[page.pageNumber]),
            beforePage: () => this.checkDiskSpace(task.work.directory),
            onPageSettled: async (page) => {
              await this.taskStore.write(task.work.directory, task);
              this.emit(task, "page", chapter, { state: page.status, pageNumber: page.pageNumber,
                savedFile: page.status === "success" ? page.savedFile : null, error: page.error ?? null });
            }
          });
          chapter.status = result.stopped ? "paused" : "verifying";
          this.emit(task, "verifying", chapter);
          if (!result.stopped) {
            chapter.status = result.complete ? "complete" : "incomplete";
            chapter.error = result.complete ? null : chapter.pageCountConfirmed ? "存在缺失或无效页位" : "页数或页码未确认";
          }
          chapter.report = { ...result, checkedAt: new Date().toISOString() };
          await this.taskStore.write(task.work.directory, task);
          this.emit(task, "chapter-settled", chapter);
        } catch (error) {
          if (error?.code === "disk-space-low") {
            chapter.status = "paused";
            chapter.error = error.message;
            this.pauseRequested = true;
            this.pauseReason = error.message;
          } else {
            chapter.status = "failed";
            chapter.error = error?.message || "章节处理失败";
          }
          await this.taskStore.write(task.work.directory, task);
          this.emit(task, "chapter-settled", chapter);
        }
      }
      const summary = summarizeTask(task);
      task.status = this.pauseRequested ? "paused" : summary.incompleteCount || summary.pendingCount ? "partial" : "complete";
      task.pauseReason = this.pauseReason;
      await this.taskStore.write(task.work.directory, task);
      this.emit(task, task.status);
      return summarizeTask(task);
    } finally {
      this.activeBook = null;
    }
  }

  async startBook({ catalogUrl, rootDirectory, selectedOrders }) {
    if (this.activeBook) throw Object.assign(new Error("已有漫画任务正在运行"), { code: "comic-download-active" });
    const catalog = await this.identify(catalogUrl);
    const root = path.resolve(String(rootDirectory || ""));
    if (!(await this.fs.stat(root)).isDirectory()) throw new Error("漫画保存位置不是文件夹");
    const { workDirectory, existingTask, recoveringPlaceholderDirectory } = await this.resolveBookDirectory(root, catalog);
    if (recoveringPlaceholderDirectory) await this.checkPlaceholderRecovery(workDirectory, catalog, selectedOrders);
    return this.runTask(this.createTask(catalog, workDirectory, existingTask, selectedOrders));
  }

  async readTask(workDirectory) {
    const root = path.resolve(workDirectory);
    const task = await this.taskStore.read(root);
    if (!task) throw Object.assign(new Error("该文件夹没有图匣漫画任务文件"), { code: "comic-task-not-found" });
    if (task.schemaVersion === 1) {
      const catalog = { workTitle: task.work.title, catalogUrl: task.work.catalogUrl, chapters: task.chapters };
      return this.createTask(catalog, root, task, task.chapters.map((chapter) => chapter.order));
    }
    task.work.directory = root;
    task.selectedOrders = selectedOrdersFrom(task.selectedOrders, task.chapters.length);
    return task;
  }

  async inspectTask(workDirectory) { return summarizeTask(await this.readTask(workDirectory)); }

  async verifyBook(workDirectory) {
    if (this.activeBook) throw Object.assign(new Error("请先暂停当前漫画下载"), { code: "comic-download-active" });
    const task = await this.readTask(workDirectory);
    const officialState = await officialStateForTask(task.work.directory);
    const checker = new ComicChapterDownloader({ fsPromises: this.fs });
    task.status = "verifying";
    await this.taskStore.write(task.work.directory, task);
    for (const order of task.selectedOrders) {
      const chapter = task.chapters[order];
      if (officialState.applied[order]) {
        // Keep historical original-source status. The formal replacement has its own record.
        this.emit(task, "chapter-applied-skipped", chapter);
        continue;
      }
      const directory = safeChapterPath(task.work.directory, chapter.directory);
      try {
        const stat = await this.fs.lstat(directory);
        if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("章节保存位置不是普通文件夹");
        for (const page of chapter.pages) {
          if (officialState.partial[order]?.[page.pageNumber]) {
            page.status = "failed";
            page.error = "用户已接受残缺图片；原始完整页仍未取得";
            continue;
          }
          try {
            if (!page.savedFile) {
              const existing = await checker.findExistingPageFiles(directory, page.pageNumber);
              if (existing.length !== 1) throw new Error(existing.length ? "同一页存在多个编号文件" : "图片文件缺失");
              page.savedFile = existing[0];
            }
            const actual = await validateImageFile(safePagePath(directory, page));
            if (this.sourceRegistry.tryAdapter(chapter.url) && isRoumanLoadingImage(actual)) {
              throw new Error('已保存的是 ROUMAN Loading 占位图');
            }
            if (!sameValidation(page.validation, actual)) throw new Error("文件与任务记录的大小、格式、尺寸或SHA-256不一致");
            page.validation = actual;
            page.status = "success";
            page.error = null;
          } catch (error) {
            page.status = "failed";
            page.error = error?.message || "图片完整性校验失败";
          }
        }
        const valid = hasExpectedPageSequence(chapter) &&
          chapter.pages.every((page) => page.status === "success");
        chapter.status = valid ? "complete" : "incomplete";
        chapter.error = valid ? null : !hasExpectedPageSequence(chapter)
          ? "预期页数未确认，或页码清单存在缺失、重复、错序"
          : "存在缺失或损坏的图片";
      } catch (error) {
        chapter.status = "failed";
        chapter.error = error?.message || "章节复核失败";
      }
      await this.taskStore.write(task.work.directory, task);
      this.emit(task, "chapter-verified", chapter);
    }
    task.status = task.selectedOrders.every((order) => task.chapters[order].status === "complete") ? "complete" : "partial";
    task.pauseReason = null;
    await this.taskStore.write(task.work.directory, task);
    this.emit(task, "verified");
    return summarizeTask(task);
  }

  async resumeBook(workDirectory, retryIncomplete = false) {
    return this.runTask(await this.readTask(workDirectory), { retryIncomplete });
  }

  pause() {
    if (!this.activeBook) return false;
    this.pauseRequested = true;
    this.pauseReason = "用户暂停";
    this.activeBook.status = "paused";
    this.activeBook.pauseReason = this.pauseReason;
    this.emit(this.activeBook, "pausing");
    return true;
  }

  async pauseAndPersist() {
    const task = this.activeBook;
    if (!task) return false;
    this.pause();
    await this.taskStore.write(task.work.directory, task);
    return true;
  }

  stop() { return this.pause(); }
}

module.exports = { ComicBookService, DEFAULT_MIN_FREE_BYTES, safeChapterPath, selectedOrdersFrom, summarizeTask };
