require('./test-isolation.cjs').install();
// Read-only audit of the already downloaded first three chapters.
const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { validateImageFile, sameValidation, safePagePath, hasExpectedPageSequence } = require("../src/main/comic-downloader.cjs");

async function main() {
  const directory = process.argv[2];
  if (!directory) throw new Error("请传入现有作品目录；此脚本只读，不下载");
  const taskPath = path.join(directory, ".tuxia-comic-task.json");
  const original = await fs.readFile(taskPath);
  const task = JSON.parse(original);
  const digest = createHash("sha256").update(original).digest("hex");
  const chapters = [];
  const orders = process.argv[3] === "selected" ? task.selectedOrders : [0, 1, 2];
  for (const order of orders) {
    const chapter = task.chapters[order];
    const chapterPath = path.join(directory, chapter.directory);
    const files = await fs.readdir(chapterPath);
    const expected = chapter.pages.length;
    const issues = [];
    if (!hasExpectedPageSequence(chapter)) issues.push({ page: null, error: "预期页数或页码顺序不连续" });
    const numbered = files.filter((file) => /^\d+\.(jpg|jpeg|png|webp|gif|bmp|tif|tiff)$/i.test(file));
    for (const page of chapter.pages) {
      try {
        if (page.status !== "success") throw new Error(`任务记录状态为${page.status}`);
        const actual = await validateImageFile(safePagePath(chapterPath, page));
        if (!sameValidation(page.validation, actual)) throw new Error("大小、尺寸、格式或SHA-256不符");
      } catch (error) { issues.push({ page: page.pageNumber, error: error.message }); }
    }
    if (numbered.length !== expected) issues.push({ page: null, error: `编号文件${numbered.length}个，应为${expected}个` });
    chapters.push({ order: order + 1, name: chapter.name, expected, numbered: numbered.length, verified: expected - issues.filter((item) => item.page !== null).length, issues });
  }
  const after = await fs.readFile(taskPath);
  console.log(JSON.stringify({ schemaVersion: task.schemaVersion, taskStatus: task.status, totalChapters: task.chapters.length, selectedOrders: task.selectedOrders, manifestSha256: digest, manifestUnchanged: original.equals(after), chapters }, null, 2));
  if (!original.equals(after) || chapters.some((chapter) => chapter.issues.length)) process.exitCode = 1;
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
