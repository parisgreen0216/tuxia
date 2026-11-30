import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseHTML } from "linkedom";
import { createImageEntry } from "../src/renderer/image-model.js";
import { createBrowserUI } from "../src/renderer/browser-ui.js";

test("浏览器工具栏、加载状态和已选缩略图区正确更新", async () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const { document, window } = parseHTML(html);
  globalThis.document = document;
  globalThis.window = window;
  globalThis.requestAnimationFrame = (callback) => callback();
  globalThis.ResizeObserver = undefined;
  const calls = [];
  window.scrollTo = (x, y) => calls.push(["reposition", { x, y }]);
  const viewport = document.querySelector("#browserViewport");
  viewport.getBoundingClientRect = () => ({ x: 0, y: 191, width: 1280, height: 521 });
  const ui = createBrowserUI({
    onBounds: (value) => calls.push(["bounds", value]),
    onBack: () => calls.push(["back"]), onForward() {}, onReload() {}, onNavigate() {}, onFinish() {}, onReturn() {},
    onStartSelection: () => calls.push(["start-selection"]),
    onCancelSelection: () => calls.push(["cancel-selection"]),
    onStartAutoScroll: () => calls.push(["start-scroll"]),
    onStopAutoScroll: () => calls.push(["stop-scroll"]),
    onSaveScrollSettings: async (value) => { calls.push(["settings", value]); return value; }
  });

  ui.show("https://example.test/gallery");
  ui.setState({ status: "loaded", url: "https://example.test/gallery", canGoBack: true, canGoForward: false });
  const items = [0, 1, 2].map((index) => createImageEntry({
    id: `item-${index}`, url: `https://example.test/${index}.jpg`, order: index,
    status: index === 2 ? "probing" : "ready"
  }));
  ui.renderSelection(items);

  assert.equal(document.querySelector("#browserMode").classList.contains("hidden"), false);
  assert.equal(document.querySelector("#browserAddress").value, "https://example.test/gallery");
  assert.equal(document.querySelector("#browserLoadStatus").textContent, "页面加载完成");
  assert.equal(document.querySelector("#browserBackBtn").disabled, false);
  assert.equal(document.querySelector("#browserForwardBtn").disabled, true);
  assert.equal(document.querySelector("#browserSelectedCount").textContent, "已选 3 张");
  assert.deepEqual([...document.querySelectorAll(".browser-capture-thumb span")].map((node) => node.textContent), ["01", "02", "03"]);
  assert.deepEqual(calls[0], ["reposition", { x: 0, y: 0 }]);
  assert.equal(calls[1][0], "bounds");
  assert.deepEqual(calls[1][1], { x: 0, y: 191, width: 1280, height: 521 });

  ui.setAssistState({ selectionActive: false, autoScroll: { active: false, maxSteps: 500 } });
  document.querySelector("#browserSelectBtn").click();
  document.querySelector("#browserAutoScrollBtn").click();
  ui.setAssistState({ selectionActive: true, autoScroll: { active: false, maxSteps: 500 } });
  assert.equal(document.querySelector("#browserSelectBtn").textContent, "退出框选");
  document.querySelector("#browserSelectBtn").click();
  ui.setAssistState({ selectionActive: false, autoScroll: { active: true, step: 37, maxSteps: 500, imageCount: 186 } });
  assert.equal(document.querySelector("#browserAutoScrollBtn").textContent, "停止采集");
  assert.equal(document.querySelector("#browserAssistStatus").textContent, "正在采集全页 · 已发现 186 张");
  document.querySelector("#browserAutoScrollBtn").click();
  assert.deepEqual(calls.filter((item) => item[0].includes("selection") || item[0].includes("scroll")).map((item) => item[0]), [
    "start-selection", "start-scroll", "cancel-selection", "stop-scroll"
  ]);

  ui.setScrollSettings({ maxSteps: 900, stepDelayMs: 700, stableRounds: 10 });
  assert.deepEqual(ui.readScrollSettings(), { maxSteps: 900, stepDelayMs: 700, stableRounds: 10 });
  document.querySelector("#browserScrollSettingsBtn").click();
  assert.equal(document.querySelector("#browserScrollSettingsPanel").classList.contains("hidden"), false);
  document.querySelector("#browserSaveScrollSettingsBtn").click();
  await Promise.resolve();
  assert.deepEqual(calls.find((item) => item[0] === "settings")[1], { maxSteps: 900, stepDelayMs: 700, stableRounds: 10 });
});
