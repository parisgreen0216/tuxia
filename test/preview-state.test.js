import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { createImageEntry } from "../src/renderer/image-model.js";
import { ImageQueue } from "../src/renderer/image-queue.js";
import { MAX_PREVIEW_SCALE, MIN_PREVIEW_SCALE, PreviewState } from "../src/renderer/preview-state.js";

function makePreview() {
  const queue = new ImageQueue(["a", "b", "c"].map((id, order) => createImageEntry({
    id, order, selected: true, url: `https://example.com/${id}.jpg`
  })));
  return { queue, preview: new PreviewState(queue) };
}

test("预览打开正确图片并严格按队列顺序前后切换", () => {
  const { queue, preview } = makePreview();
  queue.moveById("c", "a", "before");

  assert.equal(preview.open("c").id, "c");
  assert.deepEqual(preview.position(), { index: 0, total: 3 });
  assert.equal(preview.next().id, "a");
  assert.equal(preview.next().id, "b");
  assert.equal(preview.next(), null);
  assert.equal(preview.previous().id, "a");
});

test("预览取消选择直接同步统一队列且不移出查看序列", () => {
  const { queue, preview } = makePreview();
  preview.open("b");
  preview.setSelected(false);

  assert.equal(queue.getById("b").selected, false);
  assert.equal(preview.current().id, "b");
  assert.equal(preview.next().id, "c");
});

test("Esc关闭预览，方向键继续按队列导航", () => {
  const { preview } = makePreview();
  preview.open("b");
  assert.equal(preview.handleKey("ArrowRight"), "next");
  assert.equal(preview.current().id, "c");
  assert.equal(preview.handleKey("Escape"), "close");
  assert.equal(preview.isOpen, false);
});

test("滚轮缩放受最大和最小边界约束，切换图片恢复100%", () => {
  const { preview } = makePreview();
  preview.open("a");
  for (let index = 0; index < 100; index += 1) preview.zoom(1);
  assert.equal(preview.scale, MAX_PREVIEW_SCALE);
  for (let index = 0; index < 200; index += 1) preview.zoom(-1);
  assert.equal(preview.scale, MIN_PREVIEW_SCALE);
  preview.next();
  assert.equal(preview.scale, 1);
});
