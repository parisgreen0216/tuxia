import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import {
  createDownloadPlan,
  extensionFromContentType,
  findFilenameConflicts,
  formatNumber,
  inspectDirectoryEntries
} from "../src/main/numbering.cjs";

const file = (name) => ({ name, isFile: () => true });

test("任务元数据不触发非标准图片提示，其他文件仍提示", () => {
  const result = inspectDirectoryEntries([file("001.jpg"), file(".tuxia-gallery-task.json"), file(".tuxia-gallery-task-12345678-1234-1234-1234-123456789abc.json"), file("说明.txt")]);
  assert.equal(result.nextNumber, 2);
  assert.deepEqual(result.nonstandardFiles, ["说明.txt"]);
});

test("空目录从 001 开始", () => {
  assert.equal(inspectDirectoryEntries([]).nextNumber, 1);
  assert.equal(formatNumber(1), "001");
});

test("目录存在 001、002、008 时从 009 开始且不填中间空号", () => {
  const result = inspectDirectoryEntries([file("001.jpg"), file("002.webp"), file("008.png")]);
  assert.equal(result.maximumNumber, 8);
  assert.equal(result.nextNumber, 9);
});

test("非数字文件不参与编号并只形成一次目录级提示信息", () => {
  const result = inspectDirectoryEntries([file("005.jpg"), file("封面.jpg"), file("abc.png"), file("说明.txt")]);
  assert.equal(result.nextNumber, 6);
  assert.equal(result.hasNonstandardFiles, true);
  assert.deepEqual(result.nonstandardFiles, ["封面.jpg", "abc.png", "说明.txt"]);
});

test("超过 999 后自然生成 1000", () => {
  assert.equal(formatNumber(999), "999");
  assert.equal(formatNumber(1000), "1000");
});

test("手动起始编号按队列 order 生效而非输入数组顺序", () => {
  const plan = createDownloadPlan([
    { id: "c", url: "https://x/c.png", format: "PNG", order: 2 },
    { id: "a", url: "https://x/a.jpg", format: "JPG", order: 0 },
    { id: "b", url: "https://x/b.webp", format: "WEBP", order: 1 }
  ], 150);
  assert.deepEqual(plan.map((item) => [item.id, item.filename]), [
    ["a", "150.jpg"], ["b", "151.jpg"], ["c", "152.png"]
  ]);
});

test("已存在的目标文件被识别为冲突", () => {
  const plan = createDownloadPlan([{ id: "a", url: "https://x/a.jpg", format: "JPG", order: 0 }], 1);
  assert.deepEqual(findFilenameConflicts(plan, ["001.jpg"]), ["001.jpg"]);
  assert.deepEqual(findFilenameConflicts(plan, ["001.png"]), ["001.png"]);
});

test("常见 Content-Type 映射到原始图片扩展名", () => {
  assert.equal(extensionFromContentType("image/jpeg; charset=binary"), "jpg");
  assert.equal(extensionFromContentType("image/png"), "png");
  assert.equal(extensionFromContentType("image/webp"), "webp");
  assert.equal(extensionFromContentType("image/gif"), "gif");
  assert.equal(extensionFromContentType("image/svg+xml"), "svg");
});

test("WEBP转JPG计划使用最终JPG扩展名且保持顺序和手动起始编号", () => {
  const items = [
    { id: "png", url: "https://x/b.png", format: "PNG", order: 1 },
    { id: "webp", url: "https://x/a.webp", format: "WEBP", order: 0 }
  ];
  const plan = createDownloadPlan(items, 37, { webpSaveMode: "jpg" });
  assert.deepEqual(plan.map((item) => [item.id, item.filename]), [["webp", "037.jpg"], ["png", "038.png"]]);
  assert.deepEqual(findFilenameConflicts(plan, ["037.jpg"]), ["037.jpg"]);
});

test("未指定WEBP保存方式时按最终JPG文件名预检冲突", () => {
  const items = [{ id: "webp", url: "https://x/a.webp", format: "WEBP", order: 0 }];
  const plan = createDownloadPlan(items, 1);
  assert.equal(plan[0].filename, "001.jpg");
  assert.deepEqual(findFilenameConflicts(plan, ["001.jpg"]), ["001.jpg"]);
  assert.equal(createDownloadPlan(items, 1, { webpSaveMode: "original" })[0].filename, "001.webp");
});
