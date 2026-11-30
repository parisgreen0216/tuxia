import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { createImageEntry } from "../src/renderer/image-model.js";
import { ImageQueue } from "../src/renderer/image-queue.js";
import { imageStatusFlags, normalizeThumbnailSize, THUMBNAIL_SIZES } from "../src/renderer/ui.js";
import { createDownloadPlan } from "../src/main/numbering.cjs";

test("小中大三档标准化不接触图片数据或选择状态", () => {
  const queue = new ImageQueue([createImageEntry({ id: "a", url: "https://example.com/a.jpg", selected: false })]);
  const before = structuredClone(queue.getById("a"));

  assert.deepEqual(THUMBNAIL_SIZES, ["small", "medium", "large"]);
  assert.equal(normalizeThumbnailSize("small"), "small");
  assert.equal(normalizeThumbnailSize("medium"), "medium");
  assert.equal(normalizeThumbnailSize("large"), "large");
  assert.equal(normalizeThumbnailSize("other"), "small");
  assert.deepEqual(queue.getById("a"), before);
});

test("小图与可能不是原图提示读取第三阶段已有状态", () => {
  const item = createImageEntry({
    id: "a", url: "https://example.com/a.jpg", width: 320, height: 200,
    isSmall: true, mayNotBeOriginal: true, originalConfidence: "uncertain"
  });
  assert.deepEqual(imageStatusFlags(item), { small: true, uncertain: true, confidence: "可能不是原图" });
});

test("拖动后的统一队列顺序就是下载编号顺序", () => {
  const queue = new ImageQueue(["a", "b", "c"].map((id, order) => createImageEntry({
    id, order, selected: true, url: `https://example.com/${id}.jpg`, format: "JPG"
  })));
  queue.moveById("c", "a", "before");
  const plan = createDownloadPlan(queue.getSelected(), 1);

  assert.deepEqual(plan.map((item) => item.id), ["c", "a", "b"]);
  assert.deepEqual(plan.map((item) => item.assignedNumber), [1, 2, 3]);
});
