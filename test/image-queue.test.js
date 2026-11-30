import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { createImageEntry } from "../src/renderer/image-model.js";
import { ImageQueue } from "../src/renderer/image-queue.js";

function makeQueue() {
  return new ImageQueue([
    createImageEntry({ id: "a", url: "https://example.com/a.jpg", order: 0, selected: false }),
    createImageEntry({ id: "b", url: "https://example.com/logo.png", order: 1, selected: false }),
    createImageEntry({ id: "c", url: "https://example.com/c.jpg", order: 2, selected: false })
  ]);
}

test("队列可以选中和取消图片", () => {
  const queue = makeQueue();

  queue.setSelected("b", true);
  assert.equal(queue.getById("b").selected, true);
  assert.deepEqual(queue.getSelected().map((item) => item.id), ["b"]);

  queue.setSelected("b", false);
  assert.equal(queue.hasSelected(), false);
});
test("队列始终按数据中的 order 返回图片", () => {
  const queue = makeQueue();
  queue.getById("a").order = 2;
  queue.getById("b").order = 0;
  queue.getById("c").order = 1;

  assert.deepEqual(queue.getAll().map((item) => item.id), ["b", "c", "a"]);
});

test("反复筛选不会破坏选中状态和顺序", () => {
  const queue = makeQueue();
  queue.setSelected("a", true);
  queue.setSelected("b", true);

  assert.deepEqual(queue.filter({ format: "JPG" }).map((item) => item.id), ["a", "c"]);
  assert.deepEqual(queue.filter({ format: "PNG" }).map((item) => item.id), ["b"]);
  assert.deepEqual(queue.getSelected().map((item) => item.id), ["a", "b"]);
  assert.deepEqual(queue.getAll().map((item) => item.id), ["a", "b", "c"]);
});

test("拖动排序写回统一队列并连续重算 order", () => {
  const queue = makeQueue();
  queue.setSelected("a", true);
  const originalCandidate = queue.getById("a").candidates[0];

  assert.equal(queue.moveById("c", "a", "before"), true);
  assert.deepEqual(queue.getAll().map((item) => item.id), ["c", "a", "b"]);
  assert.deepEqual(queue.getAll().map((item) => item.order), [0, 1, 2]);
  assert.equal(queue.getById("a").selected, true);
  assert.equal(queue.getById("a").candidates[0], originalCandidate);
});

test("筛选后恢复全部仍保留拖动后的顺序", () => {
  const queue = makeQueue();
  queue.moveById("c", "a", "before");

  assert.deepEqual(queue.filter({ format: "JPG" }).map((item) => item.id), ["c", "a"]);
  assert.deepEqual(queue.filter({ format: "all" }).map((item) => item.id), ["c", "a", "b"]);
});

test("排序后的尺寸回写只更新目标图片，不恢复旧顺序或选择", () => {
  const queue = makeQueue();
  queue.setSelected("a", true);
  queue.moveById("c", "a", "before");
  const candidateUrl = queue.getById("a").candidates[0].url;

  queue.applyProbeResult({ url: candidateUrl, ok: true, width: 2400, height: 1600, format: "jpg" });

  assert.deepEqual(queue.getAll().map((item) => item.id), ["c", "a", "b"]);
  assert.equal(queue.getById("a").selected, true);
  assert.equal(queue.getById("a").width, 2400);
  assert.equal(queue.getById("a").height, 1600);
});

test("300张队列可连续排序且顺序稳定", () => {
  const queue = new ImageQueue(Array.from({ length: 300 }, (_, index) => createImageEntry({
    id: `item-${index}`,
    url: `https://example.com/${index}.jpg`,
    order: index,
    selected: true
  })));

  for (let index = 0; index < 30; index += 1) {
    queue.moveById(`item-${299 - index}`, `item-${index}`, "before");
  }

  assert.equal(queue.getAll().length, 300);
  assert.deepEqual(queue.getAll().map((item) => item.order), Array.from({ length: 300 }, (_, index) => index));
  assert.equal(queue.getSelected().length, 300);
});

test("候选请求保留图片来源页且按URL去重", () => {
  const sourcePage = "https://example.com/article";
  const queue = new ImageQueue([
    createImageEntry({ id: "a", url: "https://img.example/a.jpg", sourcePage }),
    createImageEntry({ id: "b", url: "https://img.example/a.jpg", sourcePage })
  ]);
  assert.deepEqual(queue.getCandidateRequests(), [{ url: "https://img.example/a.jpg", sourcePage }]);
});
