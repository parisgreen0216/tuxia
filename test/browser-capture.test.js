import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { BrowserCaptureQueue, BrowserCaptureResolver } from "../src/renderer/browser-capture.js";
import { ImageQueue } from "../src/renderer/image-queue.js";
import { PreviewState } from "../src/renderer/preview-state.js";
import { createDownloadPlan } from "../src/main/numbering.cjs";

const context = (name, extra = {}) => ({
  srcURL: `https://example.test/${name}-thumb.jpg`,
  pageURL: "https://example.test/gallery",
  ...extra
});

test("浏览器尺寸探测保留各图片来源页，跨页采集不丢失Session及Referer上下文", () => {
  const captures = new BrowserCaptureQueue();
  captures.add(context("a", { pageURL: "https://example.test/album?page=1" }));
  captures.add(context("b", { pageURL: "https://example.test/album?page=2" }));
  assert.deepEqual(captures.probeRequests([
    "https://example.test/a-thumb.jpg", "https://example.test/b-thumb.jpg", "https://example.test/new.jpg"
  ], "https://example.test/current"), [
    { url: "https://example.test/a-thumb.jpg", sourcePage: "https://example.test/album?page=1" },
    { url: "https://example.test/b-thumb.jpg", sourcePage: "https://example.test/album?page=2" },
    { url: "https://example.test/new.jpg", sourcePage: "https://example.test/current" }
  ]);
});

test("图片右键按A/B/C顺序立即加入，再次右键B直接取消", () => {
  const captures = new BrowserCaptureQueue();
  captures.toggle(context("a"));
  captures.toggle(context("b"));
  captures.toggle(context("c"));
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/a-thumb.jpg", "https://example.test/b-thumb.jpg", "https://example.test/c-thumb.jpg"
  ]);
  assert.equal(captures.toggle(context("b")).action, "removed");
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/a-thumb.jpg", "https://example.test/c-thumb.jpg"
  ]);
  assert.deepEqual(captures.getAll().map((item) => item.order), [0, 1]);
});

test("同一URL出现在网页不同位置仍按第二次右键取消", () => {
  const captures = new BrowserCaptureQueue();
  captures.toggle(context("same", { pageURL: "https://example.test/one" }));
  captures.toggle(context("same", { pageURL: "https://example.test/two" }));
  assert.equal(captures.getAll().length, 0);
});

test("普通src和无扩展名linkURL组成候选，验证为更大图片后采用linkURL", async () => {
  const captures = new BrowserCaptureQueue();
  const srcURL = "https://example.test/thumb.jpg";
  const linkURL = "https://example.test/image?id=42";
  const added = captures.toggle({ srcURL, linkURL, pageURL: "https://example.test/gallery" }).item;
  assert.equal(added.url, srcURL);
  assert.deepEqual(added.candidates.map((item) => item.url), [srcURL, linkURL]);

  const resolver = new BrowserCaptureResolver(captures, async (urls, requestId) => ({
    ok: true, requestId, results: [
      { ok: true, url: srcURL, width: 300, height: 200, format: "jpg" },
      { ok: true, url: linkURL, width: 6000, height: 4000, format: "webp" }
    ].filter((item) => urls.includes(item.url))
  }));
  await resolver.schedule();

  assert.equal(captures.getAll()[0].url, linkURL);
  assert.equal(captures.getAll()[0].width, 6000);
  assert.equal(captures.getAll()[0].format, "WEBP");
});

test("linkURL验证不是图片时不会替代srcURL", async () => {
  const captures = new BrowserCaptureQueue();
  const srcURL = "https://example.test/thumb.jpg";
  const linkURL = "https://example.test/photo-page";
  captures.toggle({ srcURL, linkURL, pageURL: "https://example.test/gallery" });
  const resolver = new BrowserCaptureResolver(captures, async (_urls, requestId) => ({
    ok: true, requestId, results: [
      { ok: false, url: linkURL, error: "响应不是图片" },
      { ok: true, url: srcURL, width: 800, height: 600, format: "jpg" }
    ]
  }));
  await resolver.schedule();
  assert.equal(captures.getAll()[0].url, srcURL);
});

test("异步结果乱序不会改变右键顺序", async () => {
  const captures = new BrowserCaptureQueue();
  ["a", "b", "c"].forEach((name) => captures.toggle(context(name)));
  const resolver = new BrowserCaptureResolver(captures, async (urls, requestId) => ({
    ok: true,
    requestId,
    results: [urls[2], urls[0], urls[1]].map((url, index) => ({ ok: true, url, width: 1000 + index, height: 800, format: "jpg" }))
  }));
  await resolver.schedule();
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/a-thumb.jpg", "https://example.test/b-thumb.jpg", "https://example.test/c-thumb.jpg"
  ]);
});

test("取消中的图片不会被后台结果复活", async () => {
  const captures = new BrowserCaptureQueue();
  const target = context("b");
  captures.toggle(target);
  let release;
  const resolver = new BrowserCaptureResolver(captures, async (urls, requestId) => {
    await new Promise((resolve) => { release = resolve; });
    return { ok: true, requestId, results: [{ ok: true, url: urls[0], width: 5000, height: 3000, format: "jpg" }] };
  });
  const running = resolver.schedule();
  await Promise.resolve();
  captures.toggle(target);
  release();
  await running;
  assert.equal(captures.getAll().length, 0);
});

test("结束采集条目可直接进入统一ImageQueue并默认全选", () => {
  const captures = new BrowserCaptureQueue();
  ["a", "b", "c"].forEach((name) => captures.toggle(context(name)));
  const queue = new ImageQueue(captures.getAll());
  assert.deepEqual(queue.getAll().map((item) => item.order), [0, 1, 2]);
  assert.equal(queue.getSelected().length, 3);
});

test("浏览器采集进入主队列后可预览、拖动并按最终顺序下载", () => {
  const captures = new BrowserCaptureQueue();
  ["a", "b", "c"].forEach((name) => captures.toggle(context(name)));
  const queue = new ImageQueue(captures.getAll());
  const preview = new PreviewState(queue);
  assert.equal(preview.open(queue.getAll()[1].id).url, "https://example.test/b-thumb.jpg");

  const cId = queue.getAll()[2].id;
  const aId = queue.getAll()[0].id;
  queue.moveById(cId, aId, "before");
  const plan = createDownloadPlan(queue.getSelected(), 1);
  assert.deepEqual(plan.map((item) => item.url), [
    "https://example.test/c-thumb.jpg", "https://example.test/a-thumb.jpg", "https://example.test/b-thumb.jpg"
  ]);
  assert.deepEqual(plan.map((item) => item.assignedNumber), [1, 2, 3]);
});

test("框选批量加入沿用5A临时队列，重复图片不取消也不重复", () => {
  const captures = new BrowserCaptureQueue();
  captures.toggle(context("a"));
  const changes = captures.addMany([context("a"), context("b"), context("c")]);
  assert.equal(changes.added.length, 2);
  assert.equal(changes.duplicates.length, 1);
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/a-thumb.jpg",
    "https://example.test/b-thumb.jpg",
    "https://example.test/c-thumb.jpg"
  ]);
  assert.equal(captures.toggle(context("a")).action, "removed");
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/b-thumb.jpg", "https://example.test/c-thumb.jpg"
  ]);
});

test("先框选A/B再右键C仍严格保持A/B/C采集顺序", () => {
  const captures = new BrowserCaptureQueue();
  captures.addMany([context("a"), context("b")]);
  captures.toggle(context("c"));
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/a-thumb.jpg",
    "https://example.test/b-thumb.jpg",
    "https://example.test/c-thumb.jpg"
  ]);
});

test("框选证据中的srcset、懒加载和父链接进入同一候选集合", () => {
  const captures = new BrowserCaptureQueue();
  const item = captures.add({
    srcURL: "https://example.test/thumb-300.jpg",
    currentSrc: "https://example.test/thumb-600.jpg",
    src: "/thumb-300.jpg",
    srcset: "/photo-1200.jpg 1200w, /photo-2400.jpg 2400w",
    dataSrc: "/lazy.jpg",
    dataSrcset: "/lazy-3200.webp 3200w",
    dataOriginal: "/original.jpg",
    dataLazySrc: "/lazy-two.jpg",
    linkURL: "https://example.test/image?id=99",
    pageURL: "https://example.test/gallery/page"
  }).item;
  assert.deepEqual(new Set(item.candidates.map((candidate) => candidate.sourceType)), new Set([
    "src", "srcset", "data-src", "data-srcset", "data-original", "data-lazy-src", "anchor-image"
  ]));
  assert.equal(item.candidates.some((candidate) => candidate.url === "https://example.test/image?id=99"), true);
});

test("框选无扩展名父链接仅在尺寸验证成功后成为最佳候选，非图片链接被忽略", async () => {
  const captures = new BrowserCaptureQueue();
  const srcURL = "https://example.test/thumb.jpg";
  const linkURL = "https://example.test/image?id=100";
  captures.add({ srcURL, linkURL, pageURL: "https://example.test/gallery" });
  const resolver = new BrowserCaptureResolver(captures, async (_urls, requestId) => ({
    ok: true,
    requestId,
    results: [
      { ok: false, url: srcURL, error: "broken" },
      { ok: true, url: linkURL, width: 5000, height: 3000, format: "webp" }
    ]
  }));
  await resolver.flush();
  assert.equal(captures.getAll()[0].url, linkURL);

  const ignored = new BrowserCaptureQueue();
  ignored.add({ srcURL, linkURL: "https://example.test/article", pageURL: "https://example.test/gallery" });
  const ignoredResolver = new BrowserCaptureResolver(ignored, async (_urls, requestId) => ({
    ok: true,
    requestId,
    results: [
      { ok: true, url: srcURL, width: 800, height: 600, format: "jpg" },
      { ok: false, url: "https://example.test/article", error: "not image" }
    ]
  }));
  await ignoredResolver.flush();
  assert.equal(ignored.getAll()[0].url, srcURL);
});

test("框选候选异步乱序完成不会改变视觉入队顺序", async () => {
  const captures = new BrowserCaptureQueue();
  captures.addMany([context("a"), context("b"), context("c")]);
  const resolver = new BrowserCaptureResolver(captures, async (urls, requestId) => ({
    ok: true,
    requestId,
    results: [...urls].reverse().map((url, index) => ({ ok: true, url, width: 2000 + index, height: 1200, format: "jpg" }))
  }));
  await resolver.flush();
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/a-thumb.jpg",
    "https://example.test/b-thumb.jpg",
    "https://example.test/c-thumb.jpg"
  ]);
});

test("全页采集重复扫描只合并候选，picture/source候选进入现有解析链", () => {
  const captures = new BrowserCaptureQueue();
  captures.add({
    srcURL: "https://example.test/thumb.jpg",
    pictureSrcset: "/large-1600.webp 1600w, /large-3200.webp 3200w",
    pageURL: "https://example.test/gallery"
  });
  const duplicate = captures.add({
    srcURL: "https://example.test/thumb.jpg",
    dataOriginal: "/original.jpg",
    pageURL: "https://example.test/gallery"
  });
  assert.equal(duplicate.action, "duplicate");
  assert.equal(captures.getAll().length, 1);
  assert.equal(captures.getAll()[0].candidates.some((item) => item.sourceType === "picture-srcset"), true);
  assert.equal(captures.getAll()[0].candidates.some((item) => item.url.endsWith("/original.jpg")), true);
});

test("全页采集完成只校正本轮子集视觉顺序，不打乱既有右键条目", () => {
  const captures = new BrowserCaptureQueue();
  captures.toggle(context("manual"));
  captures.addMany([context("c"), context("a"), context("b")]);
  captures.reorderSubset([
    "https://example.test/a-thumb.jpg",
    "https://example.test/b-thumb.jpg",
    "https://example.test/c-thumb.jpg"
  ]);
  assert.deepEqual(captures.getAll().map((item) => item.captureKey), [
    "https://example.test/manual-thumb.jpg",
    "https://example.test/a-thumb.jpg",
    "https://example.test/b-thumb.jpg",
    "https://example.test/c-thumb.jpg"
  ]);
});
