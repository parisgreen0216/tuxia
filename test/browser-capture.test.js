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
