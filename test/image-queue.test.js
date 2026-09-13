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
