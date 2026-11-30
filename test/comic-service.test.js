import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { ComicService } from "../src/main/comic-service.cjs";

test("漫画目录和章节HTML遇到短暂连接失败会有限重试", async () => {
  let attempts = 0;
  const service = new ComicService({
    pageFetcher: {
      async fetchHtml(url) {
        attempts += 1;
        if (attempts < 3) throw Object.assign(new Error("temporary"), { code: "connection-failed" });
        return { ok: true, finalUrl: url, html: "<title>ok</title>" };
      }
    }
  });
  const result = await service.fetchHtmlWithRetries("https://example.test/comic", 3);
  assert.equal(result.ok, true);
  assert.equal(attempts, 3);
});

test("章节任务清单保留全部章节和每个页位恢复信息，不保存Cookie", () => {
  const service = new ComicService();
  const catalog = {
    workTitle: "测试漫画", catalogUrl: "https://example.test/comic",
    chapters: [
      { order: 0, name: "第1話-开始", title: "开始", kind: "numbered", number: 1, url: "https://example.test/1" },
      { order: 1, name: "最終話-结束", title: "结束", kind: "final", number: null, url: "https://example.test/final" }
    ]
  };
  const analyzed = {
    ...catalog.chapters[0], expectedPageCount: 1, pageCountConfirmed: true,
    pages: [{ pageNumber: 1, sourcePosition: 5, candidates: ["https://img.example.test/1.jpg"] }]
  };
  const previous = {
    createdAt: "earlier", chapters: [{ pages: [{ pageNumber: 1, status: "success", savedFile: "001.jpg", retryCount: 2 }] }]
  };
  const task = service.buildTask(catalog, analyzed, path.join("C:\\", "漫画"), previous);
  assert.equal(task.chapters.length, 2);
  assert.equal(task.chapters[0].expectedPageCount, 1);
  assert.equal(task.chapters[0].pages[0].savedFile, "001.jpg");
  assert.equal(task.chapters[1].status, "pending");
  assert.equal(JSON.stringify(task).includes("cookie"), false);
});
