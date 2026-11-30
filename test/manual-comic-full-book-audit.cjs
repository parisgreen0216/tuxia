require('./test-isolation.cjs').install();
// Independent read-only integrity and content-risk audit for a v2 comic task.
const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");
const { validateImageFile, sameValidation, safePagePath, hasExpectedPageSequence } = require("../src/main/comic-downloader.cjs");

async function main() {
  const directory = process.argv[2];
  if (!directory) throw new Error("请传入作品目录");
  const task = JSON.parse(await fs.readFile(path.join(directory, ".tuxia-comic-task.json"), "utf8"));
  if (task.schemaVersion !== 2 || task.chapters.length !== 130) throw new Error("不是130章v2任务");
  const chapters = [];
  const issues = [];
  const hints = [];
  const byHash = new Map();
  let validImages = 0;
  let validBytes = 0;
  let fallbackPages = 0;
  let partFiles = 0;
  let partBytes = 0;
  for (const chapter of task.chapters) {
    const chapterPath = path.join(directory, chapter.directory);
    let files = [];
    try { files = await fs.readdir(chapterPath); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const numbered = files.filter((name) => /^\d+\.(jpg|jpeg|png|webp|gif|bmp|tif|tiff)$/i.test(name));
    for (const name of files.filter((name) => name.endsWith(".part"))) {
      partFiles += 1;
      partBytes += (await fs.stat(path.join(chapterPath, name))).size;
    }
    const sourceUrls = new Map();
    let valid = 0;
    let bytes = 0;
    let fallback = 0;
    let previousPosition = -1;
    const missing = [];
    if (chapter.pages.length && !hasExpectedPageSequence(chapter)) {
      issues.push({ chapter: chapter.order + 1, page: null, error: "预期页数或页码清单不连续" });
    }
    for (const page of chapter.pages) {
      if (page.sourcePosition <= previousPosition) issues.push({ chapter: chapter.order + 1, page: page.pageNumber, error: "源页面顺序错乱" });
      previousPosition = page.sourcePosition;
      if (page.sourceUrl) {
        const previous = sourceUrls.get(page.sourceUrl);
        if (previous) hints.push({ chapter: chapter.order + 1, page: page.pageNumber, kind: "同章重复原始URL", detail: `与第${previous}页相同` });
        else sourceUrls.set(page.sourceUrl, page.pageNumber);
      }
      if (page.status !== "success" || !page.savedFile || !page.validation?.sha256) {
        missing.push(page.pageNumber);
        continue;
      }
      try {
        const actual = await validateImageFile(safePagePath(chapterPath, page));
        if (!sameValidation(page.validation, actual)) throw new Error("格式、尺寸、字节数或SHA-256与任务记录不一致");
        valid += 1;
        bytes += actual.bytes;
        validImages += 1;
        validBytes += actual.bytes;
        if (page.sourceUrl !== page.candidates?.[0]) { fallback += 1; fallbackPages += 1; }
        const prior = byHash.get(actual.sha256);
        if (prior) hints.push({ chapter: chapter.order + 1, page: page.pageNumber, kind: prior.chapter === chapter.order + 1 ? "同章重复SHA-256" : "跨章重复SHA-256", detail: `与第${prior.chapter}章第${prior.page}页相同` });
        else byHash.set(actual.sha256, { chapter: chapter.order + 1, page: page.pageNumber });
        if (actual.width < 100 || actual.height < 200 || actual.width / actual.height > 6 || actual.height / actual.width > 10) {
          hints.push({ chapter: chapter.order + 1, page: page.pageNumber, kind: "异常尺寸", detail: `${actual.width}×${actual.height}` });
        }
        const stats = await sharp(safePagePath(chapterPath, page)).stats();
        const plainWhite = stats.channels.every((channel) => channel.mean > 245 && channel.stdev < 12);
        const plainDark = stats.channels.every((channel) => channel.mean < 12 && channel.stdev < 12);
        if (plainWhite || plainDark || stats.entropy < 1.2) {
          hints.push({ chapter: chapter.order + 1, page: page.pageNumber, kind: plainWhite ? "近纯白" : plainDark ? "近纯黑" : "低像素熵", detail: `entropy=${stats.entropy.toFixed(2)}` });
        }
      } catch (error) {
        issues.push({ chapter: chapter.order + 1, page: page.pageNumber, error: error.message });
      }
    }
    if (chapter.expectedPageCount && numbered.length !== valid) {
      const knownSuccess = new Set(chapter.pages.filter((page) => page.status === "success").map((page) => page.savedFile));
      const extra = numbered.filter((name) => !knownSuccess.has(name));
      if (extra.length) issues.push({ chapter: chapter.order + 1, page: null, error: `任务记录之外的编号文件：${extra.join("、")}` });
    }
    if (chapter.status === "complete" && (valid !== chapter.expectedPageCount || missing.length || numbered.length !== chapter.expectedPageCount)) {
      issues.push({ chapter: chapter.order + 1, page: null, error: "任务标为complete，但实际文件不完整" });
    }
    chapters.push({ order: chapter.order + 1, name: chapter.name, status: chapter.status, expected: chapter.expectedPageCount, valid, numbered: numbered.length, bytes, fallback, missing, directory: chapter.directory });
  }
  const summary = {
    schemaVersion: task.schemaVersion,
    taskStatus: task.status,
    taskPauseReason: task.pauseReason,
    catalogUrl: task.work.catalogUrl,
    totalChapters: chapters.length,
    completeChapters: chapters.filter((chapter) => chapter.status === "complete").length,
    validImages,
    validBytes,
    fallbackPages,
    partFiles,
    partBytes,
    issues,
    hints,
    chapters
  };
  console.log(JSON.stringify(summary));
  if (issues.length) process.exitCode = 2;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
