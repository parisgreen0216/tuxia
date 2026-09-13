import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseHTML } from "linkedom";
import { createImageEntry } from "../src/renderer/image-model.js";
import { createBrowserUI } from "../src/renderer/browser-ui.js";

test("浏览器工具栏、加载状态和已选缩略图区正确更新", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const { document, window } = parseHTML(html);
  globalThis.document = document;
  globalThis.window = window;
  globalThis.requestAnimationFrame = (callback) => callback();
  globalThis.ResizeObserver = undefined;
  const calls = [];
  const viewport = document.querySelector("#browserViewport");
  viewport.getBoundingClientRect = () => ({ x: 0, y: 191, width: 1280, height: 521 });
  const ui = createBrowserUI({
    onBounds: (value) => calls.push(["bounds", value]),
    onBack: () => calls.push(["back"]), onForward() {}, onReload() {}, onNavigate() {}, onFinish() {}, onReturn() {}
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
  assert.equal(calls[0][0], "bounds");
  assert.deepEqual(calls[0][1], { x: 0, y: 191, width: 1280, height: 521 });
});
