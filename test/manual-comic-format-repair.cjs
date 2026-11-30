require('./test-isolation.cjs').install();
// Narrow, explicitly invoked repair for three confirmed format-mismatch pages.
// Preflight is read-only. --repair never resumes the full-book scheduler.
const fs = require("node:fs/promises");
const path = require("node:path");
const { ComicService } = require("../src/main/comic-service.cjs");
const { parseComicChapter } = require("../src/main/comic-parser.cjs");
const { ComicChapterDownloader, hasExpectedPageSequence, sameValidation, validateImageFile, safePagePath } = require("../src/main/comic-downloader.cjs");
const { ComicTaskStore } = require("../src/main/comic-task-store.cjs");

const TARGETS = [[52, 22], [60, 40], [62, 43]];

async function main() {
  const root = path.resolve(process.argv[2] || "");
  const repair = process.argv[3] === "--repair";
  if (!process.argv[2] || (process.argv[3] && !repair)) throw new Error("用法：node test/manual-comic-format-repair.cjs <现有作品目录> [--repair]");
  const store = new ComicTaskStore();
  const task = await store.read(root);
  if (task?.schemaVersion !== 2 || task.chapters?.length !== 130 || task.status !== "paused" || path.resolve(task.work.directory) !== root) {
    throw new Error("仅允许操作现有130章、状态为paused的v2任务");
  }
  const service = new ComicService();
  const checked = [];
  for (const [chapterNumber, pageNumber] of TARGETS) {
    const chapter = task.chapters[chapterNumber - 1];
    const page = chapter?.pages?.[pageNumber - 1];
    if (chapter?.status !== "incomplete" || page?.pageNumber !== pageNumber || page.status === "success" || page.savedFile ||
        !hasExpectedPageSequence(chapter) || chapter.directory !== path.basename(chapter.directory)) {
      throw new Error(`第${chapterNumber}话第${pageNumber}页任务状态与预期不符，停止`);
    }
    const directory = path.join(root, chapter.directory);
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`第${chapterNumber}话目录不安全`);
    const downloader = new ComicChapterDownloader();
    const conflicts = await downloader.findExistingPageFiles(directory, pageNumber);
    if (conflicts.length) throw new Error(`第${chapterNumber}话第${pageNumber}页已有编号文件：${conflicts.join("、")}`);
    const response = await service.fetchHtmlWithRetries(chapter.url);
    const parsed = await parseComicChapter(response.html, response.finalUrl, chapter.name);
    const current = parsed.pages.find((item) => item.pageNumber === pageNumber);
    if (parsed.expectedPageCount !== chapter.expectedPageCount || !parsed.pageCountConfirmed ||
        current?.sourcePosition !== page.sourcePosition || current?.candidates?.[0] !== page.candidates?.[0]) {
      throw new Error(`第${chapterNumber}话第${pageNumber}页与原始网页页位或首选图源不一致，停止`);
    }
    checked.push({ chapterNumber, pageNumber, expectedPageCount: chapter.expectedPageCount, chapterUrl: chapter.url,
      primaryUrl: page.candidates[0], directory, page, chapter });
  }
  console.log(JSON.stringify({ stage: "preflight", targets: checked.map(({ chapterNumber, pageNumber, expectedPageCount, chapterUrl, primaryUrl }) =>
    ({ chapterNumber, pageNumber, expectedPageCount, chapterUrl, primaryUrl })) }));
  if (!repair) return;

  for (const item of checked) {
    const { chapter, page, directory, chapterNumber, pageNumber } = item;
    const mini = { url: chapter.url, expectedPageCount: 1, pageCountConfirmed: true, pages: [page] };
    const downloader = new ComicChapterDownloader({ concurrency: 1, attemptsPerCandidate: 2 });
    const result = await downloader.download({ chapter: mini, directory });
    if (result.successCount !== 1 || page.status !== "success" || page.validation?.format !== "png" || page.savedFile !== `${String(pageNumber).padStart(3, "0")}.png`) {
      await store.write(root, task);
      throw new Error(`第${chapterNumber}话第${pageNumber}页未补成PNG：${page.error || "状态异常"}`);
    }
    let valid = 0;
    for (const existing of chapter.pages) {
      if (existing.status !== "success" || !existing.savedFile) throw new Error(`第${chapterNumber}话仍有缺页：${existing.pageNumber}`);
      const actual = await validateImageFile(safePagePath(directory, existing));
      if (!sameValidation(existing.validation, actual)) throw new Error(`第${chapterNumber}话校验不符：${existing.pageNumber}`);
      valid += 1;
    }
    chapter.status = "complete";
    chapter.error = null;
    chapter.report = { successCount: valid, failureCount: 0, failedPages: [], complete: true, stopped: false, checkedAt: new Date().toISOString() };
    task.status = "paused";
    await store.write(root, task);
    console.log(JSON.stringify({ stage: "repaired", chapterNumber, pageNumber, savedFile: page.savedFile,
      validation: page.validation, verified: valid, expected: chapter.expectedPageCount, taskStatus: task.status }));
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
