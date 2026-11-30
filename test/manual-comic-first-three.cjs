require('./test-isolation.cjs').install();
const { ComicBookService } = require("../src/main/comic-book-service.cjs");

const catalogUrl = process.argv[2];
const rootDirectory = process.argv[3];
if (!catalogUrl || !rootDirectory) throw new Error("用法：node test/manual-comic-first-three.cjs <目录网址> <保存根目录>");
const service = new ComicBookService({
  onProgress(progress) {
    if (["chapter-settled", "paused", "complete", "partial"].includes(progress.phase)) {
      console.log(JSON.stringify({
        phase: progress.phase,
        chapter: progress.currentChapter?.name,
        chapterStatus: progress.currentChapter?.status,
        chapterSuccess: progress.currentChapter?.successCount,
        chapterExpected: progress.currentChapter?.expectedPageCount,
        completeCount: progress.completeCount,
        incompleteCount: progress.incompleteCount
      }));
    }
  }
});

(async () => {
  const result = await service.startBook({ catalogUrl, rootDirectory, selectedOrders: [0, 1, 2] });
  console.log("FINAL", JSON.stringify(result));
})().catch((error) => { console.error(error); process.exitCode = 1; });
