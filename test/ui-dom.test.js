import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseHTML } from "linkedom";
import { createImageEntry } from "../src/renderer/image-model.js";
import { ImageQueue } from "../src/renderer/image-queue.js";
import { createUI } from "../src/renderer/ui.js";

function createHarness() {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const { document, window } = parseHTML(html);
  window.scrollY = 240;
  window.scrollTo = () => {};
  globalThis.document = document;
  globalThis.window = window;
  globalThis.requestAnimationFrame = (callback) => callback();

  const queue = new ImageQueue(["a", "b", "c"].map((id, order) => createImageEntry({
    id, order, selected: true, url: `https://example.com/${id}.${order === 1 ? "webp" : "jpg"}`,
    format: order === 1 ? "WEBP" : "JPG",
    width: 1200 + order, height: 800, originalConfidence: order === 1 ? "uncertain" : "likely",
    mayNotBeOriginal: order === 1, isSmall: order === 2
  })));
  const changes = [];
  const webpChanges = [];
  const ui = createUI(queue);
  ui.bind({
    onStart() {}, onDownload() {}, onChooseDirectory() {}, onOpenDirectory() {}, onRetryFailures() {},
    onThumbnailSizeChange: (size) => changes.push(size),
    onWebpSaveModeChange: async (mode) => { webpChanges.push(mode); return mode; }
  });
  ui.render();
  return { document, window, queue, ui, changes, webpChanges };
}

test("三档切换只改变网格布局并保持勾选、顺序和DOM卡片", () => {
  const { document, window, queue, changes } = createHarness();
  const initialCards = [...document.querySelectorAll(".card")];
  const initialData = queue.getAll().map((item) => ({ id: item.id, selected: item.selected, order: item.order }));

  document.querySelector('[data-thumbnail-size="medium"]').dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.equal(document.querySelector("#imageGrid").dataset.thumbnailSize, "medium");
  assert.deepEqual([...document.querySelectorAll(".card")], initialCards);
  assert.deepEqual(queue.getAll().map((item) => ({ id: item.id, selected: item.selected, order: item.order })), initialData);
  document.querySelector('[data-thumbnail-size="large"]').dispatchEvent(new window.Event("click", { bubbles: true }));
  document.querySelector('[data-thumbnail-size="small"]').dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.deepEqual(changes, ["medium", "large", "small"]);
});

test("WEBP处理选项默认转JPG、可切换且不改变图片原始格式", async () => {
  const { document, window, queue, ui, webpChanges } = createHarness();
  assert.equal(ui.getWebpSaveMode(), "jpg");
  assert.equal(document.querySelector('[data-webp-save-mode="jpg"]').classList.contains("active"), true);
  document.querySelector('[data-webp-save-mode="original"]').dispatchEvent(new window.Event("click", { bubbles: true }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ui.getWebpSaveMode(), "original");
  assert.deepEqual(webpChanges, ["original"]);
  assert.equal(queue.getById("b").format, "WEBP");
});

test("下载结果轻量提示动态WebP已保留原格式", () => {
  const { document, ui } = createHarness();
  ui.showComplete({
    successCount: 2, failureCount: 0, directory: "D:\\图片", numberRange: { start: 1, end: 2 },
    failures: [], preserveGaps: null, dynamicWebpPreservedCount: 1
  });
  assert.match(document.querySelector("#completeSummary").textContent, /动态WebP已保留原格式：1 张/);
});

test("预览显示当前队列图片、前后导航并同步取消选择", () => {
  const { document, window, queue } = createHarness();
  document.querySelector('.card[data-id="b"] .thumb').dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.equal(document.querySelector("#imagePreview").classList.contains("hidden"), false);
  assert.match(document.querySelector("#previewSequence").textContent, /#002/);
  assert.equal(document.querySelector("#previewDimensions").textContent, "1201 × 800");
  assert.match(document.querySelector("#previewFlags").textContent, /可能不是原图/);

  document.querySelector("#previewNextBtn").dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.match(document.querySelector("#previewSequence").textContent, /#003/);
  assert.match(document.querySelector("#previewFlags").textContent, /小图/);
  document.querySelector("#previewSelectionBtn").dispatchEvent(new window.Event("click", { bubbles: true }));
  assert.equal(queue.getById("c").selected, false);
  assert.equal(document.querySelector('.card[data-id="c"] .card-select').checked, false);

  const escapeEvent = new window.Event("keydown", { bubbles: true });
  Object.defineProperty(escapeEvent, "key", { value: "Escape" });
  document.dispatchEvent(escapeEvent);
  assert.equal(document.querySelector("#imagePreview").classList.contains("hidden"), true);
});

test("重新渲染后使用统一队列新顺序和序号", () => {
  const { document, queue, ui } = createHarness();
  queue.moveById("c", "a", "before");
  ui.render();
  assert.deepEqual([...document.querySelectorAll(".card")].map((card) => card.dataset.id), ["c", "a", "b"]);
  assert.deepEqual([...document.querySelectorAll(".card-index")].map((node) => node.textContent), ["#001", "#002", "#003"]);
});

test("卡片拖放事件显示插入反馈并将顺序写回队列", () => {
  const { document, window, queue } = createHarness();
  const source = document.querySelector('.card[data-id="c"]');
  const target = document.querySelector('.card[data-id="a"]');
  target.getBoundingClientRect = () => ({ top: 0, left: 0, width: 100, height: 100 });
  const dataTransfer = { effectAllowed: "", dropEffect: "", setData() {} };
  const event = (type, coordinates = {}) => {
    const value = new window.Event(type, { bubbles: true, cancelable: true });
    Object.defineProperties(value, {
      dataTransfer: { value: dataTransfer }, clientX: { value: coordinates.x ?? 0 }, clientY: { value: coordinates.y ?? 0 }
    });
    return value;
  };

  source.dispatchEvent(event("dragstart"));
  target.dispatchEvent(event("dragover", { x: 10, y: 10 }));
  assert.equal(target.classList.contains("drop-before"), true);
  target.dispatchEvent(event("drop", { x: 10, y: 10 }));
  source.dispatchEvent(event("dragend"));

  assert.deepEqual(queue.getAll().map((item) => item.id), ["c", "a", "b"]);
  assert.deepEqual([...document.querySelectorAll(".card-index")].map((node) => node.textContent), ["#001", "#002", "#003"]);
});

test("300张卡片切换三档并完成多次排序无明显异常", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const { document, window } = parseHTML(html);
  window.scrollY = 0; window.scrollTo = () => {};
  globalThis.document = document; globalThis.window = window; globalThis.requestAnimationFrame = (callback) => callback();
  const queue = new ImageQueue(Array.from({ length: 300 }, (_, order) => createImageEntry({
    id: `item-${order}`, order, selected: true, url: `https://example.com/${order}.jpg`
  })));
  const ui = createUI(queue);
  ui.bind({ onStart() {}, onDownload() {}, onChooseDirectory() {}, onOpenDirectory() {}, onRetryFailures() {}, onThumbnailSizeChange() {} });
  const startedAt = performance.now();
  ui.render();
  assert.equal(document.querySelector('[data-webp-save-mode="jpg"]').disabled, true);
  for (const size of ["medium", "large", "small"]) ui.setThumbnailSize(size);
  for (let index = 0; index < 5; index += 1) queue.moveById(`item-${299 - index}`, `item-${index}`, "before");
  ui.render();
  const elapsed = performance.now() - startedAt;

  assert.equal(document.querySelectorAll(".card").length, 300);
  assert.equal(document.querySelector("#imageGrid").dataset.thumbnailSize, "small");
  assert.deepEqual(queue.getAll().map((item) => item.order), Array.from({ length: 300 }, (_, index) => index));
  assert.ok(elapsed < 3000, `300张渲染和整理耗时 ${elapsed.toFixed(0)}ms`);
});
