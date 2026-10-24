const fs = require("node:fs/promises");
const path = require("node:path");
const { PageFetcher } = require("./page-fetcher.cjs");
const { ComicChapterDownloader } = require("./comic-downloader.cjs");
const { chapterDirectoryName, parseComicCatalog, parseComicChapter, sanitizeWindowsName } = require("./comic-parser.cjs");
const { ComicTaskStore } = require("./comic-task-store.cjs");

function publicAnalysis(catalog, chapter) {
  return {
    workTitle: catalog.workTitle,
    catalogUrl: catalog.catalogUrl,
    chapterCount: catalog.chapterCount,
    chapters: catalog.chapters.map(({ order, name, title, kind, number, url }) => ({ order, name, title, kind, number, url })),
    firstChapter: chapter ? {
      order: chapter.order,
      name: chapter.name,
      url: chapter.url,
      expectedPageCount: chapter.expectedPageCount,
      discoveredPageCount: chapter.discoveredPageCount,
      pageCountConfirmed: chapter.pageCountConfirmed,
      missingPages: chapter.missingPages,
      duplicatePages: chapter.duplicatePages
    } : null
  };
}

async function pathExists(target) {
  try { await fs.access(target); return true; }
  catch (error) { if (error?.code === "ENOENT") return false; throw error; }
}

class ComicService {
  constructor(options = {}) {
    this.fs = options.fsPromises ?? fs;
    this.pageFetcher = options.pageFetcher ?? new PageFetcher();
    this.taskStore = options.taskStore ?? new ComicTaskStore({ fsPromises: this.fs });
    this.onProgress = options.onProgress ?? (() => {});
    this.activeController = null;
  }

  async fetchHtmlWithRetries(url, maximumAttempts = 3) {
    let lastError;
    for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
      try {
        return await this.pageFetcher.fetchHtml(url);
      } catch (error) {
        lastError = error;
        const retryable = ["connection-failed", "request-timeout", "read-failed"].includes(error?.code)
          || (error?.code === "http-error" && (error.status === 429 || error.status >= 500));
        if (!retryable || attempt === maximumAttempts) throw error;
        await new Promise((resolve) => setTimeout(resolve, attempt * 500));
      }
    }
    throw lastError;
  }

  async analyze(catalogUrl) {
    const catalogPage = await this.fetchHtmlWithRetries(catalogUrl);
    const catalog = await parseComicCatalog(catalogPage.html, catalogPage.finalUrl);
    if (!catalog.workTitle || catalog.chapters.length === 0) throw Object.assign(new Error("未识别到漫画目录章节"), { code: "comic-catalog-not-found" });
    const first = catalog.chapters[0];
    const chapterPage = await this.fetchHtmlWithRetries(first.url);
    const parsedChapter = await parseComicChapter(chapterPage.html, chapterPage.finalUrl, first.name);
    const chapter = { ...first, ...parsedChapter, url: chapterPage.finalUrl };
    if (!chapter.pages.length) throw Object.assign(new Error("第1话未识别到正文图片"), { code: "comic-pages-not-found" });
    return { catalog, chapter, public: publicAnalysis(catalog, chapter) };
  }

  async resolveWorkDirectory(rootDirectory, catalog) {
    const baseName = sanitizeWindowsName(catalog.workTitle, "漫画");
    const preferred = path.join(rootDirectory, baseName);
    const existing = await this.taskStore.read(preferred);
    if (existing?.work?.catalogUrl === catalog.catalogUrl) return { workDirectory: preferred, existingTask: existing };
    if (!await pathExists(preferred)) return { workDirectory: preferred, existingTask: null };
    for (let suffix = 2; suffix < 10_000; suffix += 1) {
      const candidate = path.join(rootDirectory, `${baseName} (${suffix})`);
      const task = await this.taskStore.read(candidate);
      if (task?.work?.catalogUrl === catalog.catalogUrl) return { workDirectory: candidate, existingTask: task };
      if (!await pathExists(candidate)) return { workDirectory: candidate, existingTask: null };
    }
    throw new Error("无法创建不重名的漫画目录");
  }

  buildTask(catalog, analyzedChapter, workDirectory, existingTask) {
    const existingPages = new Map((existingTask?.chapters?.[analyzedChapter.order]?.pages ?? []).map((page) => [page.pageNumber, page]));
    return {
      schemaVersion: 1,
      createdAt: existingTask?.createdAt ?? new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      work: { title: catalog.workTitle, catalogUrl: catalog.catalogUrl, directory: workDirectory },
      chapters: catalog.chapters.map((chapter) => {
        if (chapter.order !== analyzedChapter.order) {
          return {
            order: chapter.order,
            name: chapter.name,
            title: chapter.title,
            kind: chapter.kind,
            number: chapter.number,
            url: chapter.url,
            expectedPageCount: null,
            pageCountConfirmed: false,
            status: "pending",
            directory: null,
            pages: []
          };
        }
        return {
          order: chapter.order,
          name: chapter.name,
          title: chapter.title,
          kind: chapter.kind,
          number: chapter.number,
          url: analyzedChapter.url,
          expectedPageCount: analyzedChapter.expectedPageCount,
          pageCountConfirmed: analyzedChapter.pageCountConfirmed,
          status: "waiting",
          directory: chapterDirectoryName(chapter),
          pages: analyzedChapter.pages.map((page) => ({
            pageNumber: page.pageNumber,
            sourcePosition: page.sourcePosition,
            candidates: page.candidates,
            sourceUrl: existingPages.get(page.pageNumber)?.sourceUrl ?? null,
            savedFile: existingPages.get(page.pageNumber)?.savedFile ?? null,
            status: existingPages.get(page.pageNumber)?.status ?? "waiting",
            validation: existingPages.get(page.pageNumber)?.validation ?? null,
            retryCount: existingPages.get(page.pageNumber)?.retryCount ?? 0,
            error: existingPages.get(page.pageNumber)?.error ?? null
          }))
        };
      })
    };
  }

  async downloadFirstChapter(catalogUrl, rootDirectory) {
    if (this.activeController) throw Object.assign(new Error("已有漫画下载任务正在进行"), { code: "comic-download-active" });
    const root = path.resolve(String(rootDirectory ?? ""));
    const stat = await this.fs.stat(root);
    if (!stat.isDirectory()) throw new Error("漫画保存位置不是文件夹");
    const controller = new AbortController();
    this.activeController = controller;
    try {
      this.onProgress({ state: "analyzing" });
      const { catalog, chapter } = await this.analyze(catalogUrl);
      const { workDirectory, existingTask } = await this.resolveWorkDirectory(root, catalog);
      const task = this.buildTask(catalog, chapter, workDirectory, existingTask);
      const taskPath = await this.taskStore.write(workDirectory, task);
      const chapterTask = task.chapters[chapter.order];
      const chapterDirectory = path.join(workDirectory, chapterTask.directory);
      const downloader = new ComicChapterDownloader({
        fsPromises: this.fs,
        concurrency: 4,
        attemptsPerCandidate: 2,
        onProgress: (progress) => this.onProgress({
          ...progress,
          workTitle: task.work.title,
          chapterName: chapterTask.name,
          completed: chapterTask.pages.filter((page) => ["success", "failed"].includes(page.status)).length,
          success: chapterTask.pages.filter((page) => page.status === "success").length,
          failed: chapterTask.pages.filter((page) => page.status === "failed").length
        })
      });
      let saveChain = Promise.resolve();
      const result = await downloader.download({
        chapter: chapterTask,
        directory: chapterDirectory,
        signal: controller.signal,
        onPageSettled: () => {
          saveChain = saveChain.then(() => this.taskStore.write(workDirectory, task));
          return saveChain;
        }
      });
      await saveChain;
      chapterTask.status = result.complete ? "complete" : result.stopped ? "stopped" : "incomplete";
      chapterTask.report = { ...result, checkedAt: new Date().toISOString() };
      await this.taskStore.write(workDirectory, task);
      return {
        ok: true,
        workTitle: task.work.title,
        catalogUrl: task.work.catalogUrl,
        chapterCount: task.chapters.length,
        chapterName: chapterTask.name,
        chapterUrl: chapterTask.url,
        expectedPageCount: chapterTask.expectedPageCount,
        pageCountConfirmed: chapterTask.pageCountConfirmed,
        discoveredPageCount: chapterTask.pages.length,
        successCount: result.successCount,
        failureCount: result.failureCount,
        failedPages: result.failedPages,
        complete: result.complete,
        stopped: result.stopped,
        workDirectory,
        chapterDirectory,
        taskPath,
        pages: chapterTask.pages.map((page) => ({
          pageNumber: page.pageNumber,
          status: page.status,
          savedFile: page.savedFile,
          sourceUrl: page.sourceUrl,
          retryCount: page.retryCount,
          validation: page.validation,
          error: page.error
        }))
      };
    } finally {
      this.activeController = null;
    }
  }

  stop() {
    if (!this.activeController) return false;
    this.activeController.abort();
    return true;
  }
}

module.exports = { ComicService, publicAnalysis };
