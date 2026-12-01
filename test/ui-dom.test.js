import './node-isolation-entry.cjs';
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

function mouseEvent(window, type, options = {}) {
  const event = new window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    button: { value: options.button ?? 0 },
    dataTransfer: { value: options.dataTransfer }
  });
  return event;
}

test('恢复任务顶部统计随暂停、进度及完成更新，新采集不保留旧任务统计',()=>{
  const {document,queue,ui}=createHarness();queue.replace([]);ui.clearDownloadResult();ui.setGallerySummary(null);ui.render();
  const task={taskId:'restored-a',galleryTask:true,status:'paused',total:35,successCount:4,failureCount:0,numberRange:{start:1,end:35}};
  ui.setRestoredGalleryTask(task);assert.match(document.querySelector('#statsText').textContent,/4\/35/);assert.match(document.querySelector('#gallerySummaryText').textContent,/4\/35/);assert.doesNotMatch(document.querySelector('#imageGrid').textContent,/没有识别到图片/);
  ui.showProgress({completed:9,total:35,success:8,failed:1,state:'downloading'});assert.match(document.querySelector('#statsText').textContent,/8\/35/);
  ui.setGalleryTaskStatus({...task,taskId:'other-task',successCount:20});assert.match(document.querySelector('#statsText').textContent,/8\/35/);
  ui.setGalleryTaskStatus({...task,status:'complete',successCount:35});ui.setBusy(false);ui.render();assert.match(document.querySelector('#statsText').textContent,/35\/35/);assert.match(document.querySelector('#gallerySummaryText').textContent,/下载完成.*35\/35/);assert.equal(document.querySelector('#galleryResumeBtn').classList.contains('hidden'),true);
  ui.clearDownloadResult();ui.setGallerySummary(null);queue.replace([createImageEntry({url:'https://example.com/new.jpg'})]);ui.render();assert.match(document.querySelector('#statsText').textContent,/共 1 张图片/);assert.doesNotMatch(document.querySelector('#statsText').textContent,/35/);
});

test("普通抓取验证失败明确引导打开浏览器，切换错误后不残留验证提示", () => {
  const { document, ui } = createHarness();
  ui.showCollectionFailure({ code: 'browser-verification', status: 403, message: '原始验证诊断' });
  assert.equal(document.querySelector('#collectionFailure strong').textContent, '需要网站验证');
  assert.equal(document.querySelector('#collectionBrowserBtn').textContent, '前往验证');
  assert.match(document.querySelector('#collectionFailureMessage').textContent, /亲自完成.*返回并继续/);
  assert.match(document.querySelector('#collectionFailureDetails').textContent, /原始验证诊断/);
  ui.hideCollectionFailure();
  assert.equal(document.querySelector('#collectionFailure').classList.contains('hidden'), true);
  ui.showCollectionFailure({ code: 'http-forbidden', status: 403, message: '普通拒绝' });
  assert.equal(document.querySelector('#collectionBrowserBtn').textContent, '打开浏览器查看网页');
  assert.match(document.querySelector('#collectionFailureMessage').textContent, /确认是否需要验证或存在访问限制/);
  ui.showCollectionFailure({ code: 'http-not-found', status: 404, message: '网页不存在' });
  assert.equal(document.querySelector('#collectionFailure strong').textContent, '网页读取失败');
  assert.equal(document.querySelector('#collectionBrowserBtn').textContent, '使用浏览器模式');
  assert.equal(document.querySelector('#collectionFailureMessage').textContent, '网页不存在');
});

test("新采集清除旧任务起始编号但保留用户手动设置", () => {
  const { document, window, ui } = createHarness();
  const input = document.querySelector('#startNumber');
  ui.setDirectory({ directory: 'test', nextNumber: 1 });
  ui.setGalleryTaskStatus({ status: 'cancelled', successCount: 2, total: 3, numberRange: { start: 1, end: 3 } });
  ui.setDirectory({ directory: 'test', nextNumber: 4 }, false);
  assert.equal(Number(input.value), 1);
  ui.resetFilters();
  ui.setDirectory({ directory: 'test', nextNumber: 4 }, false);
  assert.equal(Number(input.value), 4);
  input.value = 20;
  input.dispatchEvent(new window.Event('input'));
  ui.resetFilters();
  ui.setDirectory({ directory: 'test', nextNumber: 7 }, false);
  assert.equal(Number(input.value), 20);
});

function brushAcross(document, window, ids, repeatId = null) {
  document.querySelector(`.card[data-id="${ids[0]}"] .card-select-hit`).dispatchEvent(mouseEvent(window, "mousedown"));
  ids.slice(1).forEach((id) => document.querySelector(`.card[data-id="${id}"]`).dispatchEvent(mouseEvent(window, "mouseover")));
  if (repeatId) document.querySelector(`.card[data-id="${repeatId}"]`).dispatchEvent(mouseEvent(window, "mouseover"));
}

test("开始新采集时隐藏旧结果和本地缩略图，空队列明确提示没有图片", () => {
  const { document, queue, ui } = createHarness();
  ui.showComplete({ successCount: 3, failureCount: 0, failures: [], directory: "test", numberRange: { start: 1, end: 3 } });
  ui.addGalleryThumbnail({ filename: "001.jpg" });
  assert.equal(document.querySelector("#downloadComplete").classList.contains("hidden"), false);
  ui.clearDownloadResult();
  queue.replace([]);
  ui.render();
  assert.equal(document.querySelector("#downloadComplete").classList.contains("hidden"), true);
  assert.equal(document.querySelector("#galleryRecent").classList.contains("hidden"), true);
  assert.match(document.querySelector("#imageGrid").textContent, /没有识别到图片/);
});

test("限流后暂停相关主机远程卡片请求，重新渲染仍遵守等待期", () => {
  const { document, ui } = createHarness();
  ui.blockRateLimitedImages('example.com', Date.now() + 30000);
  assert.equal(document.querySelector('.card[data-id="a"] .thumb').hasAttribute('src'), false);
  ui.render();
  assert.equal(document.querySelector('.card[data-id="b"] .thumb').hasAttribute('src'), false);
});

test("像素过滤使用已验证原图尺寸并保留未知项与原始选择", () => {
  const { document, window, queue, ui } = createHarness();
  const update = (id, width, height) => { const item = queue.getById(id); queue.applyProbeResult({ ok: true, url: item.url, width, height, format: id === 'b' ? 'webp' : 'jpg' }); };
  update('a', 800, 600); update('b', 1600, 2400);
  document.querySelector('#pixelEnabled').checked = true;
  document.querySelector('#pixelEnabled').dispatchEvent(new window.Event('input'));
  assert.deepEqual(ui.getDownloadSelection().map(x => x.id), ['b', 'c']);
  assert.equal(queue.getById('a').selected, true);
  assert.match(document.querySelector('#pixelStats').textContent, /符合 1 · 过滤 1 · 未知 1/);
  document.querySelector('[data-format="WEBP"]').click();
  assert.deepEqual(ui.getDownloadSelection().map(x => x.id), ['b']);
  document.querySelector('[data-format="all"]').click();
  assert.deepEqual(ui.getDownloadSelection().map(x => x.id), ['b', 'c']);
  document.querySelector('[data-pixel="1500"]').click();
  assert.equal(document.querySelector('#pixelWidth').value, '1500');
  document.querySelector('[data-pixel="none"]').click();
  assert.deepEqual(ui.getDownloadSelection().map(x => x.id), ['a', 'b', 'c']);
});

test("详情页关联失败时不能将缩略图探测尺寸冒充原图尺寸", () => {
  const { document, window, queue } = createHarness();
  const item = queue.getById('a'); item.detailUnresolved = true;
  queue.applyProbeResult({ ok: true, url: item.url, width: 333, height: 500, format: 'png' });
  document.querySelector('#pixelEnabled').checked = true;
  document.querySelector('#pixelEnabled').dispatchEvent(new window.Event('input'));
  assert.ok(document.querySelector('.card[data-id="a"]'));
  assert.match(document.querySelector('.card[data-id="a"]').textContent, /尺寸未知/);
});

test("普通下载和相册任务有失败时均显示部分完成", () => {
  const { document, ui } = createHarness();
  const result = { successCount: 2, failureCount: 1, failures: [{ originalNumber: 2 }], directory: "test", numberRange: { start: 1, end: 3 }, preserveGaps: true };
  ui.showComplete(result);
  assert.equal(document.querySelector("#downloadComplete h3").textContent, "部分完成：2/3张");
  ui.showComplete({ ...result, galleryTask: true, status: "partial", total: 3 });
  assert.equal(document.querySelector("#downloadComplete h3").textContent, "部分完成：2/3张");
  ui.showComplete({ ...result, successCount: 3, failureCount: 0, failures: [] });
  assert.equal(document.querySelector("#downloadComplete h3").textContent, "下载完成");
});

test("图片卡片主体而非仅拖动手柄可以发起排序", () => {
  const { document, window, queue } = createHarness();
  const source = document.querySelector('.card[data-id="a"]');
  const target = document.querySelector('.card[data-id="c"]');
  const dataTransfer = { setData() {}, effectAllowed: "", dropEffect: "" };
  source.querySelector('.card-body').dispatchEvent(mouseEvent(window, "mousedown"));
  const start = mouseEvent(window, "dragstart", { dataTransfer });
  source.dispatchEvent(start);
  assert.equal(start.defaultPrevented, false);
  target.dispatchEvent(mouseEvent(window, "dragover", { dataTransfer }));
  target.dispatchEvent(mouseEvent(window, "drop", { dataTransfer }));
  assert.notDeepEqual(queue.getAll().map(item => item.id), ["a", "b", "c"]);
});

test("套图摘要显示分页与候选实测状态，后台探测只更新文本不重建卡片", () => {
  const { document, queue, ui } = createHarness();
  const first = queue.getById("a");
  first.candidates.push({ ...first.candidates[0], url: "https://example.com/a-full.jpg", sourceType: "data-full", probeStatus: "pending" });
  const card = document.querySelector('.card[data-id="a"]');
  ui.setGallerySummary({ complete: true, confidence: "high", pages: [{ number: 1 }], expectedPageCount: 1, images: queue.getAll(), warnings: [], failures: [] });
  assert.match(document.querySelector("#gallerySummaryText").textContent, /1\/1 页 · 3 张图片/);
  assert.match(document.querySelector("#galleryCandidates").textContent, /1 张可比较/);
  queue.applyProbeResult({ ok: true, url: first.candidates[0].url, width: 600, height: 400, format: "jpeg" });
  queue.applyProbeResult({ ok: true, url: first.candidates[1].url, width: 2400, height: 1600, format: "jpeg" });
  ui.refreshGalleryCandidateSummary();
  assert.match(document.querySelector("#galleryCandidates").textContent, /1 张已验证选用较大版本/);
  assert.equal(document.querySelector('.card[data-id="a"]'), card);
});

test("checkbox视觉尺寸为17px且实际命中区域为30px", () => {
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const { document } = createHarness();
  assert.match(css, /\.card-select-hit\s*\{[^}]*width:\s*30px;[^}]*height:\s*30px;/s);
  assert.match(css, /\.card-select\s*\{[^}]*width:\s*17px;[^}]*height:\s*17px;/s);
  assert.ok(document.querySelector('.card[data-id="a"] .card-select-hit .card-select'));
});

test("单击选择区按第一张原状态选择或取消并实时更新数量", () => {
  const { document, window, queue } = createHarness();
  const hit = document.querySelector('.card[data-id="a"] .card-select-hit');
  hit.dispatchEvent(mouseEvent(window, "mousedown"));
  document.dispatchEvent(mouseEvent(window, "mouseup"));
  hit.dispatchEvent(mouseEvent(window, "click"));
  assert.equal(queue.getById("a").selected, false);
  assert.equal(document.querySelector('.card[data-id="a"] .card-select').checked, false);
  assert.equal(document.querySelector("#selectedCount").textContent, "2 张");

  hit.dispatchEvent(mouseEvent(window, "mousedown"));
  document.dispatchEvent(mouseEvent(window, "mouseup"));
  assert.equal(queue.getById("a").selected, true);
  assert.equal(document.querySelector("#selectedCount").textContent, "3 张");
});

test("连续刷选统一应用目标状态，重复经过和卡片空隙不会反转或结束", () => {
  const { document, window, queue } = createHarness();
  brushAcross(document, window, ["a", "b", "c"], "b");
  document.querySelector("#imageGrid").dispatchEvent(mouseEvent(window, "mouseover"));
  document.querySelector('.card[data-id="a"]').dispatchEvent(mouseEvent(window, "mouseover"));
  assert.deepEqual(queue.getAll().map((item) => item.selected), [false, false, false]);
  document.dispatchEvent(mouseEvent(window, "mouseup"));
  document.querySelector('.card[data-id="c"]').dispatchEvent(mouseEvent(window, "mouseover"));
  assert.deepEqual(queue.getAll().map((item) => item.selected), [false, false, false]);

  brushAcross(document, window, ["a", "c", "b"], "a");
  document.dispatchEvent(mouseEvent(window, "mouseup"));
  assert.deepEqual(queue.getAll().map((item) => item.selected), [true, true, true]);
});

test("刷选、左上角排序把手和图片主体预览互不冲突", async () => {
  const { document, window, queue } = createHarness();
  const source = document.querySelector('.card[data-id="c"]');
  const dataTransfer = { effectAllowed: "", dropEffect: "", setData() {} };

  source.querySelector(".card-select-hit").dispatchEvent(mouseEvent(window, "mousedown"));
  const blockedDrag = mouseEvent(window, "dragstart", { dataTransfer });
  source.dispatchEvent(blockedDrag);
  source.querySelector(".thumb").dispatchEvent(mouseEvent(window, "click"));
  assert.equal(blockedDrag.defaultPrevented, true);
  assert.equal(document.querySelector("#imagePreview").classList.contains("hidden"), true);
  assert.equal(queue.getById("c").selected, false);
  document.dispatchEvent(mouseEvent(window, "mouseup"));

  source.querySelector(".drag-handle").dispatchEvent(mouseEvent(window, "mousedown"));
  const allowedDrag = mouseEvent(window, "dragstart", { dataTransfer });
  source.dispatchEvent(allowedDrag);
  assert.equal(allowedDrag.defaultPrevented, false);
  source.dispatchEvent(mouseEvent(window, "dragend", { dataTransfer }));
  await new Promise((resolve) => setTimeout(resolve, 0));

  source.querySelector(".thumb").dispatchEvent(mouseEvent(window, "click"));
  assert.equal(document.querySelector("#imagePreview").classList.contains("hidden"), false);
});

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
  assert.equal(document.querySelector("#previewDimensions").textContent, "尺寸未知");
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

  source.querySelector(".drag-handle").dispatchEvent(mouseEvent(window, "mousedown"));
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

test("120张图片跨行刷选后筛选、缩略图切换和后台更新均保持队列状态", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const { document, window } = parseHTML(html);
  window.scrollY = 0; window.scrollTo = () => {};
  globalThis.document = document; globalThis.window = window; globalThis.requestAnimationFrame = (callback) => callback();
  const queue = new ImageQueue(Array.from({ length: 120 }, (_, order) => createImageEntry({
    id: `brush-${order}`, order, selected: true, url: `https://example.com/${order}.${order % 2 ? "png" : "jpg"}`,
    format: order % 2 ? "PNG" : "JPG"
  })));
  const ui = createUI(queue);
  ui.bind({ onStart() {}, onDownload() {}, onChooseDirectory() {}, onOpenDirectory() {}, onRetryFailures() {}, onThumbnailSizeChange() {} });
  ui.render();

  const ids = Array.from({ length: 20 }, (_, index) => `brush-${9 + index}`);
  brushAcross(document, window, ids, "brush-12");
  document.dispatchEvent(mouseEvent(window, "mouseup"));
  assert.equal(queue.getSelected().length, 100);
  assert.ok(ids.every((id) => queue.getById(id).selected === false));

  document.querySelector('[data-format="PNG"]').dispatchEvent(new window.Event("click", { bubbles: true }));
  document.querySelector('[data-format="all"]').dispatchEvent(new window.Event("click", { bubbles: true }));
  ui.setThumbnailSize("large"); ui.setThumbnailSize("small");
  const target = queue.getById("brush-12");
  const [updated] = queue.applyProbeResult({ url: target.url, ok: true, width: 6000, height: 4000, format: "png" });
  ui.updateImageCard(updated);
  assert.equal(queue.getSelected().length, 100);
  assert.ok(ids.every((id) => queue.getById(id).selected === false));
  assert.equal(Boolean(document.querySelector('.card[data-id="brush-12"] .card-select').checked), false);
});
