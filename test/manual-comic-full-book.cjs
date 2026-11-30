require('./test-isolation.cjs').install();
// Controlled, resumable real-site acceptance run. This is not product code.
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ComicBookService } = require("../src/main/comic-book-service.cjs");
const { ComicChapterDownloader, validateImageFile, sameValidation, safePagePath, hasExpectedPageSequence } = require("../src/main/comic-downloader.cjs");

const DIRECTORY = process.argv[3];
const GROUPS = [
  { name: "checkpoint-63-64", orders: [62, 63] },
  { name: "C", orders: Array.from({ length: 34 }, (_, i) => i + 65) },
  { name: "D", orders: Array.from({ length: 28 }, (_, i) => i + 100) }
];
const OLD_COMPLETED = new Set([0, 1, 2, 3, 4, 5, 29, 64, 99, 128, 129]);
const ALL_ORDERS = Array.from({ length: 130 }, (_, i) => i);
const log = (event, details = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), event, ...details }));

async function checkFreeSpace() {
  const stat = await fs.statfs(DIRECTORY);
  const free = Number(stat.bavail) * Number(stat.bsize);
  if (free < 1024 ** 3) throw new Error(`磁盘剩余空间不足1GB：${Math.floor(free / 1024 ** 2)}MB`);
  return free;
}

async function auditChapter(chapter) {
  if (!hasExpectedPageSequence(chapter)) throw new Error("预期页数或页码不连续");
  const directory = path.join(DIRECTORY, chapter.directory);
  const files = await fs.readdir(directory);
  const numbered = files.filter((name) => /^\d+\.(jpg|jpeg|png|webp|gif|bmp|tif|tiff)$/i.test(name));
  if (numbered.length !== chapter.expectedPageCount) throw new Error(`编号文件${numbered.length}个，预期${chapter.expectedPageCount}个`);
  if (files.some((name) => name.endsWith(".part"))) throw new Error("章节目录仍有.part文件");
  let bytes = 0;
  let fallbackPages = 0;
  let previousPosition = -1;
  for (const page of chapter.pages) {
    if (page.status !== "success" || !page.savedFile || !page.validation?.sha256) {
      throw new Error(`第${page.pageNumber}页未成功或缺少SHA-256`);
    }
    if (page.sourcePosition <= previousPosition) throw new Error(`第${page.pageNumber}页原网页顺序冲突`);
    previousPosition = page.sourcePosition;
    const actual = await validateImageFile(safePagePath(directory, page));
    if (!sameValidation(page.validation, actual)) throw new Error(`第${page.pageNumber}页校验不一致`);
    bytes += actual.bytes;
    if (page.sourceUrl && page.sourceUrl !== page.candidates?.[0]) fallbackPages += 1;
  }
  return { pages: chapter.expectedPageCount, bytes, fallbackPages };
}

async function setWholeBookState(store, reason = null) {
  const task = await store.read(DIRECTORY);
  if (!task || task.schemaVersion !== 2 || task.chapters.length !== 130) throw new Error("任务文件异常，不能写入整本状态");
  task.selectedOrders = ALL_ORDERS;
  const allComplete = task.chapters.every((chapter) => chapter.status === "complete");
  task.status = allComplete ? "complete" : reason ? "paused" : "partial";
  task.pauseReason = reason;
  await store.write(DIRECTORY, task);
  return { complete: task.chapters.filter((chapter) => chapter.status === "complete").length, allComplete };
}

async function writeStageReport(group, task, stopReason) {
  const chapters = group.orders.map((order) => {
    const chapter = task.chapters[order];
    return {
      order: order + 1,
      name: chapter.name,
      status: chapter.status,
      expected: chapter.expectedPageCount,
      success: chapter.pages.filter((page) => page.status === "success").length,
      missing: chapter.pages.filter((page) => page.status !== "success").map((page) => ({ page: page.pageNumber, error: page.error })),
      directory: chapter.directory
    };
  });
  const target = path.join(DIRECTORY, `阶段报告-${group.name}.json`);
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temporary, JSON.stringify({ checkedAt: new Date().toISOString(), group: group.name,
      complete: chapters.filter((chapter) => chapter.status === "complete").length,
      total: chapters.length, stopReason, chapters }, null, 2), { flag: "wx" });
    await fs.rename(temporary, target);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

async function main() {
  if (process.argv[2] !== "--run-full-book" || !DIRECTORY) throw new Error("用法：node test/manual-comic-full-book.cjs --run-full-book <已有任务目录>");
  await checkFreeSpace();
  let activeOrder = null;
  let failedPagesThisChapter = 0;
  let accessLimitResponses = 0;
  let previousReportedSuccess = 0;
  let stopReason = null;
  let lastProgressAt = Date.now();
  let service;
  service = new ComicBookService({
    onProgress(progress) {
      lastProgressAt = Date.now();
      if (progress.phase !== "page" || progress.currentChapter?.order !== activeOrder) return;
      if (progress.pageProgress?.state === "failed") {
        failedPagesThisChapter += 1;
        log("page-failed", { chapter: activeOrder + 1, page: progress.pageProgress.pageNumber, error: progress.pageProgress.error });
        if (failedPagesThisChapter >= 3 && !stopReason) {
          stopReason = "同一章连续出现至少3个最终失败页";
          service.pause();
        }
      }
      const success = progress.currentChapter.successCount;
      if (success >= previousReportedSuccess + 10) {
        previousReportedSuccess = success;
        log("chapter-progress", { chapter: activeOrder + 1, success, expected: progress.currentChapter.expectedPageCount });
      }
    },
    downloaderFactory(onProgress) {
      return new ComicChapterDownloader({
        concurrency: 3,
        attemptsPerCandidate: 2,
        onProgress,
        fetchImpl: async (url, options) => {
          const response = await fetch(url, options);
          if ([403, 429].includes(response.status)) {
            accessLimitResponses += 1;
            if (accessLimitResponses >= 12 && !stopReason) {
              stopReason = `持续HTTP ${response.status}访问限制（本章累计${accessLimitResponses}次）`;
              service.pause();
            }
          }
          return response;
        }
      });
    }
  });

  const store = service.taskStore;
  const initial = await store.read(DIRECTORY);
  if (!initial || initial.schemaVersion !== 2 || initial.chapters.length !== 130) throw new Error("现有v2任务不存在或章节数不符");
  if (initial.status !== "paused" || initial.chapters.filter((chapter) => chapter.status === "complete").length !== 66) {
    throw new Error("现有任务不是已核验的66章暂停状态，停止");
  }
  if ([...OLD_COMPLETED].some((order) => initial.chapters[order].status !== "complete")) throw new Error("原有11章状态变化，停止");
  const catalog = await service.identify(initial.work.catalogUrl);
  if (catalog.chapters.length !== 130 || catalog.chapters.some((chapter, index) => chapter.url !== initial.chapters[index].url || chapter.name !== initial.chapters[index].name)) {
    throw new Error("真实目录与现有130章任务不一致，停止");
  }
  const watchdog = setInterval(() => {
    if (activeOrder !== null && Date.now() - lastProgressAt > 10 * 60_000 && !stopReason) {
      stopReason = "超过10分钟没有章节进度";
      service.pause();
    }
  }, 15_000);
  watchdog.unref();
  log("started", { existingComplete: initial.chapters.filter((chapter) => chapter.status === "complete").length, freeBytes: await checkFreeSpace() });

  let consecutiveChapterFailures = 0;
  let consecutiveParseFailures = 0;
  try {
    for (const group of GROUPS) {
      const needsRepair = new Set();
      log("group-start", { group: group.name, chapters: group.orders.length });
      for (const order of group.orders) {
        if (stopReason) break;
        await checkFreeSpace();
        const existing = await store.read(DIRECTORY);
        if (!existing || existing.chapters.length !== 130) throw new Error("任务文件异常，停止");
        if (existing.chapters[order].status === "complete") {
          const audit = await auditChapter(existing.chapters[order]);
          log("chapter-already-complete", { chapter: order + 1, ...audit });
          continue;
        }
        activeOrder = order;
        failedPagesThisChapter = 0;
        accessLimitResponses = 0;
        previousReportedSuccess = 0;
        lastProgressAt = Date.now();
        const task = service.createTask(catalog, DIRECTORY, existing, [order]);
        const chapter = task.chapters[order];
        try {
          await service.parseChapter(chapter);
          consecutiveParseFailures = 0;
          if (!hasExpectedPageSequence(chapter) || chapter.pages.some((page, index) => index > 0 && page.sourcePosition <= chapter.pages[index - 1].sourcePosition)) {
            stopReason = `第${order + 1}章网页页码或顺序冲突`;
            break;
          }
          log("chapter-parsed", { chapter: order + 1, name: chapter.name, expected: chapter.expectedPageCount });
        } catch (error) {
          if (stopReason) break;
          chapter.status = "failed";
          chapter.error = error.message;
          await store.write(DIRECTORY, task);
          needsRepair.add(order);
          consecutiveParseFailures += 1;
          log("chapter-parse-failed", { chapter: order + 1, error: error.message });
          if (/HTTP (?:403|429)/.test(error.message) || consecutiveParseFailures >= 3) stopReason = "章节解析持续失败或遭访问限制";
          await setWholeBookState(store, stopReason);
          continue;
        }
        const result = await service.runTask(task);
        const settled = await store.read(DIRECTORY);
        const current = settled.chapters[order];
        if (result.status === "paused" || stopReason) {
          stopReason ||= `第${order + 1}章意外暂停：${result.pauseReason ?? "未知原因"}`;
          log("chapter-paused", { chapter: order + 1, success: current.pages.filter((page) => page.status === "success").length, reason: stopReason });
          break;
        }
        if (current.status === "complete") {
          const audit = await auditChapter(current);
          consecutiveChapterFailures = 0;
          log("chapter-verified", { chapter: order + 1, name: current.name, ...audit });
        } else {
          needsRepair.add(order);
          consecutiveChapterFailures += 1;
          log("chapter-incomplete", { chapter: order + 1, expected: current.expectedPageCount, success: current.pages.filter((page) => page.status === "success").length, errors: current.pages.filter((page) => page.status !== "success").map((page) => ({ page: page.pageNumber, error: page.error })) });
          if (consecutiveChapterFailures >= 2) stopReason = "连续两个章节未完成";
        }
        await setWholeBookState(store, stopReason);
        activeOrder = null;
        await new Promise((resolve) => setTimeout(resolve, 750));
      }
      if (!stopReason && needsRepair.size) {
        log("repair-start", { group: group.name, chapters: [...needsRepair].map((order) => order + 1) });
        for (const order of needsRepair) {
          const existing = await store.read(DIRECTORY);
          if (existing.chapters[order].status === "complete") continue;
          const task = service.createTask(catalog, DIRECTORY, existing, [order]);
          activeOrder = order;
          failedPagesThisChapter = 0;
          accessLimitResponses = 0;
          await service.parseChapter(task.chapters[order]);
          if (!hasExpectedPageSequence(task.chapters[order])) { stopReason = `补缺时第${order + 1}章页码冲突`; break; }
          await service.runTask(task);
          const current = await store.read(DIRECTORY);
          if (current.chapters[order].status === "complete") log("repair-verified", { chapter: order + 1, ...await auditChapter(current.chapters[order]) });
          else log("repair-incomplete", { chapter: order + 1 });
          await setWholeBookState(store, stopReason);
          if (stopReason) break;
        }
      }
      const current = await store.read(DIRECTORY);
      const completed = group.orders.filter((order) => current.chapters[order].status === "complete");
      const expectedPages = completed.reduce((sum, order) => sum + current.chapters[order].expectedPageCount, 0);
      const incomplete = group.orders.filter((order) => current.chapters[order].status !== "complete").map((order) => order + 1);
      if (!stopReason && incomplete.length) stopReason = `${group.name}未全部通过独立复核`;
      log("group-summary", { group: group.name, complete: completed.length, total: group.orders.length, verifiedPages: expectedPages, incomplete, stopReason });
      await writeStageReport(group, current, stopReason);
      if (stopReason) break;
    }
    const final = await setWholeBookState(store, stopReason);
    log("run-finished", { ...final, stopReason });
    if (!final.allComplete || stopReason) process.exitCode = 2;
  } catch (error) {
    stopReason ||= error.message;
    log("run-error", { chapter: activeOrder === null ? null : activeOrder + 1, error: error.stack || error.message });
    await setWholeBookState(store, stopReason).catch((saveError) => log("state-save-failed", { error: saveError.message }));
    process.exitCode = 2;
  } finally {
    clearInterval(watchdog);
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
