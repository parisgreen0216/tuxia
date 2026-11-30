import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import {
  chapterDirectoryName,
  parseComicCatalog,
  parseComicChapter,
  sanitizeWindowsName
} from "../src/main/comic-parser.cjs";

test("漫画目录按章节数字排序并把最终话放在最后", async () => {
  const html = `<!doctype html><title>《测试漫画》全集</title><h1>测试漫画</h1>
    <a href="/comic/1/final">最終話-结束</a>
    <a href="/comic/1/ten">第10話-十</a>
    <a href="/comic/1/two">第2話-二</a>
    <a href="/comic/1/one">第1話-一</a>
    <a href="/comic/1/one">开始阅读 第1話</a>`;
  const result = await parseComicCatalog(html, "https://example.test/comic/1");
  assert.equal(result.workTitle, "测试漫画");
  assert.equal(result.chapterCount, 4);
  assert.deepEqual(result.chapters.map((chapter) => chapter.name), ["第1話-一", "第2話-二", "第10話-十", "最終話-结束"]);
  assert.deepEqual(result.chapters.map((chapter) => chapter.order), [0, 1, 2, 3]);
});

test("章节解析只收带明确页码的正文图并确认连续页位", async () => {
  const html = `<!doctype html><h1>测试漫画 - 第1話-开始</h1>
    <img src="/logo.png" alt="logo">
    <div class="img-wrap"><img data-src="https://img.nnpic.xyz/a/1.jpg" alt="测试 第1頁"></div>
    <div class="img-wrap"><img data-src="https://img.nnpic.xyz/a/2.jpg" alt="测试 第2頁"></div>
    <script>const host_pool = ['img.nnpic.xyz','p9.nnpic.xyz'];</script>`;
  const result = await parseComicChapter(html, "https://example.test/chapter", "第1話-开始");
  assert.equal(result.discoveredPageCount, 2);
  assert.equal(result.expectedPageCount, 2);
  assert.equal(result.pageCountConfirmed, true);
  assert.deepEqual(result.pages.map((page) => page.pageNumber), [1, 2]);
  assert.deepEqual(result.pages[0].candidates, ["https://img.nnpic.xyz/a/1.jpg", "https://p9.nnpic.xyz/a/1.jpg"]);
});

test("页码缺失或重复时不声称页数已确认", async () => {
  const html = `<img data-src="/1.jpg" alt="第1頁"><img data-src="/3a.jpg" alt="第3頁"><img data-src="/3b.jpg" alt="第3頁">`;
  const result = await parseComicChapter(html, "https://example.test/chapter", "第1話");
  assert.equal(result.pageCountConfirmed, false);
  assert.equal(result.expectedPageCount, null);
  assert.deepEqual(result.missingPages, [2]);
  assert.deepEqual(result.duplicatePages, [3]);
});

test("缺少懒加载属性时使用真实 src，不把 null 误解析为图片地址", async () => {
  const result = await parseComicChapter('<img alt="第1頁" src="/images/001.jpg">', "https://example.test/chapter/1", "第1話");
  assert.deepEqual(result.pages[0].candidates, ["https://example.test/images/001.jpg"]);
});

test("Windows目录名清理非法字符且章节编号至少三位", () => {
  assert.equal(sanitizeWindowsName("标题:<测试>?* "), "标题__测试___");
  assert.equal(chapterDirectoryName({ kind: "numbered", number: 1, title: "开/始", name: "第1話" }), "第001話 - 开_始");
  assert.equal(sanitizeWindowsName("CON"), "未命名");
});
