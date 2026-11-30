import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import editMenu from "../src/main/edit-menu.cjs";

const { editMenuTemplate } = editMenu;

test("文本框菜单包含剪切、复制、粘贴和全选，按选区与剪贴板状态启用", () => {
  const empty = editMenuTemplate({ isEditable: true, editFlags: {
    canCut: false, canCopy: false, canPaste: true, canSelectAll: true
  } }, false);
  assert.deepEqual(empty.filter((item) => item.role).map((item) => item.label), ["剪切", "复制", "粘贴", "全选"]);
  assert.deepEqual(empty.filter((item) => item.role).map((item) => item.enabled), [false, false, false, true]);
  const selected = editMenuTemplate({ isEditable: true, editFlags: {
    canCut: true, canCopy: true, canPaste: true, canSelectAll: true
  } }, true);
  assert.deepEqual(selected.filter((item) => item.role).map((item) => item.enabled), [true, true, true, true]);
});

test("非文本区域不产生编辑菜单", () => {
  assert.equal(editMenuTemplate({ isEditable: false }, true), null);
});
