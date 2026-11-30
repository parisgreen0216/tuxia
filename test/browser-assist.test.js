import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import {
  ASSIST_WORLD_ID,
  BrowserAssistController,
  FULL_PAGE_INITIALIZE_CODE,
  FULL_PAGE_RESTORE_CODE,
  FULL_PAGE_SCAN_CODE,
  FULL_PAGE_STEP_CODE,
  SELECTION_EDGE_MAX_SPEED,
  SELECTION_EDGE_ZONE_PX,
  SCROLL_SNAPSHOT_CODE,
  SCROLL_STEP_CODE,
  hasMeaningfulIntersection,
  normalizeScrollSettings,
  sanitizeSelectionItems,
  selectionEdgeVelocity,
  selectionStartCode,
  sortVisualItems
} from "../src/main/browser-assist.cjs";

const rect = (top, left, width = 100, height = 80) => ({
  top, left, width, height, right: left + width, bottom: top + height
});

async function settle(predicate, attempts = 200) {
  for (let index = 0; index < attempts; index += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("异步任务未在预期时间内结束");
}

test("框选命中需要明确交叠，擦过边缘1像素不会选中", () => {
  const selection = rect(0, 0, 100, 100);
  assert.equal(hasMeaningfulIntersection(selection, rect(20, 20, 80, 80)), true);
  assert.equal(hasMeaningfulIntersection(selection, rect(99, 30, 80, 80)), false);
  assert.equal(hasMeaningfulIntersection(selection, rect(120, 20, 80, 80)), false);
});

test("框选边缘滚动只在80px触发区生效，越靠近上下边缘速度越快且有限速", () => {
  assert.equal(SELECTION_EDGE_ZONE_PX, 80);
  assert.equal(SELECTION_EDGE_MAX_SPEED, 18);
  assert.equal(selectionEdgeVelocity(80, 600), 0);
  assert.equal(selectionEdgeVelocity(300, 600), 0);
  assert.equal(selectionEdgeVelocity(520, 600), 0);
  assert.ok(selectionEdgeVelocity(40, 600) < 0);
  assert.ok(selectionEdgeVelocity(5, 600) < selectionEdgeVelocity(40, 600));
  assert.ok(selectionEdgeVelocity(560, 600) > 0);
  assert.ok(selectionEdgeVelocity(595, 600) > selectionEdgeVelocity(560, 600));
  assert.ok(Math.abs(selectionEdgeVelocity(0, 600)) <= SELECTION_EDGE_MAX_SPEED);
  assert.ok(Math.abs(selectionEdgeVelocity(600, 600)) <= SELECTION_EDGE_MAX_SPEED);
});

test("框选注入脚本使用文档坐标、单一动画帧循环并在清理时取消", () => {
  const code = selectionStartCode();
  assert.match(code, /y: clientY - geometry\.originTop \+ scroll\.y/);
  assert.match(code, /rectValue\.top - geometry\.originTop \+ scroll\.y/);
  assert.match(code, /elementsFromPoint\(clientX, clientY\)/);
  assert.match(code, /element !== overlay && !overlay\.contains\(element\)/);
  assert.match(code, /activeScrollRoot\.contains\(image\)/);
  assert.match(code, /requestAnimationFrame\(runEdgeScroll\)/);
  assert.match(code, /cancelAnimationFrame\(edgeFrame\)/);
  assert.match(code, /root\.scrollTop \+= speed/);
  assert.match(code, /current = documentPoint\(pointer\.x, pointer\.y\)/);
  assert.match(code, /dataset\.selectionHeight/);
  assert.match(code, /scrollListenerTarget\.addEventListener\("scroll", onScroll, true\)/);
  assert.match(code, /scrollListenerTarget\?\.removeEventListener\("scroll", onScroll, true\)/);
  assert.doesNotMatch(code, /SCROLL_STEP_CODE/);
});

test("视觉排序按上到下、同行左到右，轻微上下错位仍归为同一行", () => {
  const items = [
    { id: "c", rect: rect(98, 240) },
    { id: "e", rect: rect(220, 130) },
    { id: "a", rect: rect(100, 10) },
    { id: "d", rect: rect(218, 5) },
    { id: "b", rect: rect(103, 125) }
  ];
  assert.deepEqual(sortVisualItems(items).map((item) => item.id), ["a", "b", "c", "d", "e"]);
});

test("300张图片按视觉位置稳定排序且不会丢项", () => {
  const items = Array.from({ length: 300 }, (_, index) => ({
    id: `image-${index}`,
    rect: rect(Math.floor(index / 10) * 92 + (index % 3), (index % 10) * 112)
  })).reverse();
  assert.deepEqual(
    sortVisualItems(items).map((item) => item.id),
    Array.from({ length: 300 }, (_, index) => `image-${index}`)
  );
});

test("框选返回值只保留必要字段、限制长度并按srcURL去重", () => {
  const result = sanitizeSelectionItems([
    { srcURL: "https://example.test/a.jpg", altText: "a", secret: "not-forwarded", rect: rect(0, 0) },
    { srcURL: "https://example.test/a.jpg", altText: "duplicate", rect: rect(0, 0) },
    { srcURL: "https://example.test/b.jpg", srcset: "x".repeat(9000), rect: rect(100, 0) }
  ]);
  assert.equal(result.length, 2);
  assert.equal("secret" in result[0], false);
  assert.equal(result[1].srcset.length, 8192);
});

test("框选运行在1001隔离世界，完成、空区域、Esc和失败均恢复状态", async () => {
  const sent = [];
  const results = [
    { status: "selected", items: [{ srcURL: "https://example.test/a.jpg", rect: rect(0, 0) }] },
    { status: "empty", items: [] },
    { status: "canceled", reason: "escape", items: [] },
    undefined
  ];
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (worldId, scripts) => {
      assert.equal(worldId, ASSIST_WORLD_ID);
      assert.equal(Array.isArray(scripts), true);
      return results.shift();
    }
  };
  const assist = new BrowserAssistController({ getWebContents: () => contents, send: (channel, payload) => sent.push({ channel, payload }) });

  for (let index = 0; index < 4; index += 1) {
    await assist.startSelection();
    await settle(() => !assist.selectionActive);
  }
  assert.equal(sent.filter((item) => item.channel === "browser:selection-result").length, 2);
  assert.equal(sent.some((item) => item.payload?.autoScroll?.reason === "selection-failed"), true);
  assert.equal(assist.selectionActive, false);
});

test("自动滚动默认参数较大并受到合理边界约束", () => {
  assert.deepEqual(normalizeScrollSettings(), { maxSteps: 500, stepDelayMs: 600, stableRounds: 8 });
  assert.deepEqual(normalizeScrollSettings({ maxSteps: 1, stepDelayMs: 10, stableRounds: 1 }), { maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
  assert.deepEqual(normalizeScrollSettings({ maxSteps: 9000, stepDelayMs: 9000, stableRounds: 90 }), { maxSteps: 5000, stepDelayMs: 5000, stableRounds: 50 });
});

test("采集全页逐步扫描，动态高度和图片变化会重置稳定计数，稳定多轮后停止并恢复位置", async () => {
  const sent = [];
  let snapshotIndex = 0;
  let stepCalls = 0;
  let restored = 0;
  const item = (index, top) => ({ srcURL: `https://example.test/${index}.jpg`, altText: String(index), rect: rect(top, 0) });
  const snapshots = [
    { scrollY: 0, scrollHeight: 2000, viewportHeight: 800, atBottom: false, items: [item(0, 0)] },
    { scrollY: 0, scrollHeight: 2000, viewportHeight: 800, atBottom: false, items: [item(0, 0)] },
    { scrollY: 800, scrollHeight: 2200, viewportHeight: 800, atBottom: false, items: [item(0, 0), item(1, 900)] },
    { scrollY: 1400, scrollHeight: 2200, viewportHeight: 800, atBottom: true, items: [item(0, 0), item(1, 900)] },
    { scrollY: 1400, scrollHeight: 2200, viewportHeight: 800, atBottom: true, items: [item(0, 0), item(1, 900)] },
    { scrollY: 1400, scrollHeight: 2200, viewportHeight: 800, atBottom: true, items: [item(0, 0), item(1, 900)] }
  ];
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
      if (code === FULL_PAGE_INITIALIZE_CODE) return snapshots[snapshotIndex++];
      if (code === FULL_PAGE_STEP_CODE) { stepCalls += 1; return {}; }
      if (code === FULL_PAGE_SCAN_CODE) return snapshots[Math.min(snapshotIndex++, snapshots.length - 1)];
      if (code === FULL_PAGE_RESTORE_CODE) { restored += 1; return { restored: true }; }
      return true;
    }
  };
  const assist = new BrowserAssistController({
    getWebContents: () => contents,
    send: (channel, payload) => sent.push({ channel, payload }),
    waitImpl: async () => {}
  });
  await assist.startAutoScroll({ maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
  await settle(() => !assist.autoActive);

  assert.equal(stepCalls, 4);
  assert.equal(restored, 1);
  assert.equal(sent.at(-1).payload.autoScroll.reason, "stable");
  assert.equal(sent.at(-1).payload.autoScroll.imageCount, 2);
  assert.equal(sent.filter((entry) => entry.channel === "browser:full-page-capture" && entry.payload.phase === "batch").length, 2);
  assert.deepEqual(sent.find((entry) => entry.payload?.phase === "finished").payload.items.map((entry) => entry.altText), ["0", "1"]);
  assert.match(SCROLL_STEP_CODE, /root\.scrollTop/);
  assert.doesNotMatch(SCROLL_STEP_CODE, /window\.scrollBy/);
});

test("无限加载模拟页面最终由默认最大500次强制停止且不积累历史", async () => {
  let steps = 0;
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
      if (code === FULL_PAGE_INITIALIZE_CODE) return { scrollY: 0, scrollHeight: 10000, viewportHeight: 800, atBottom: false, items: [] };
      if (code === FULL_PAGE_STEP_CODE) { steps += 1; return {}; }
      if (code === FULL_PAGE_RESTORE_CODE) return { restored: true };
      return { scrollY: steps * 500, scrollHeight: 10000 + steps * 500, viewportHeight: 800, atBottom: false, items: [] };
    }
  };
  const assist = new BrowserAssistController({ getWebContents: () => contents, send: () => {}, waitImpl: async () => {} });
  await assist.startAutoScroll({ maxSteps: 500, stepDelayMs: 100, stableRounds: 2 });
  await settle(() => !assist.autoActive);
  assert.equal(steps, 500);
  assert.equal(assist.snapshot().autoScroll.active, false);
  assert.equal(assist.autoTimer, null);
  assert.equal(Array.isArray(assist.lastScroll), false);
});

test("手动停止全页采集会保留已发现图片、发送最终顺序并恢复原位置", async () => {
  const sent = [];
  let restored = false;
  const first = { srcURL: "https://example.test/a.jpg", altText: "a", rect: rect(100, 0) };
  const second = { srcURL: "https://example.test/b.jpg", altText: "b", rect: rect(200, 0) };
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
      if (code === FULL_PAGE_INITIALIZE_CODE) return { scrollY: 0, scrollHeight: 5000, viewportHeight: 800, atBottom: false, items: [first] };
      if (code === FULL_PAGE_SCAN_CODE) return { scrollY: 0, scrollHeight: 5000, viewportHeight: 800, atBottom: false, items: [first, second] };
      if (code === FULL_PAGE_RESTORE_CODE) { restored = true; return { restored: true }; }
      return {};
    }
  };
  const assist = new BrowserAssistController({ getWebContents: () => contents, send: (channel, payload) => sent.push({ channel, payload }) });
  await assist.startAutoScroll({ maxSteps: 50, stepDelayMs: 5000, stableRounds: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  await assist.stopAutoScroll("manual");
  const finished = sent.find((entry) => entry.payload?.phase === "finished");
  assert.deepEqual(finished.payload.items.map((item) => item.altText), ["a", "b"]);
  assert.equal(restored, true);
  assert.equal(assist.autoTimer, null);
});

test("手动停止立即清理唯一计时器，开始框选也会先停止滚动", async () => {
  const contents = {
    isDestroyed: () => false,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
      if (code === SCROLL_STEP_CODE) return {};
      if (code.includes("isolatedSelectionTask")) return new Promise(() => {});
      return true;
    }
  };
  const assist = new BrowserAssistController({ getWebContents: () => contents, send: () => {} });
  await assist.startAutoScroll({ maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(assist.autoActive, true);
  await assist.stopAutoScroll("manual");
  assert.equal(assist.autoActive, false);
  assert.equal(assist.autoTimer, null);

  await assist.startAutoScroll({ maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  const startingSelection = assist.startSelection();
  assert.equal(assist.autoActive, false);
  await startingSelection;
  await assist.cancelSelection();
});

test("页面销毁时停止滚动、退出框选并清理计时器", async () => {
  let destroyed = false;
  const contents = {
    isDestroyed: () => destroyed,
    executeJavaScriptInIsolatedWorld: async (_world, [{ code }]) => {
      if (code === SCROLL_STEP_CODE) return {};
      if (code.includes("isolatedSelectionTask")) return new Promise(() => {});
      return true;
    }
  };
  const assist = new BrowserAssistController({ getWebContents: () => contents, send: () => {} });
  await assist.startAutoScroll({ maxSteps: 50, stepDelayMs: 100, stableRounds: 2 });
  await new Promise((resolve) => setImmediate(resolve));
  destroyed = true;
  await assist.stopAll("destroyed");
  assert.equal(assist.autoActive, false);
  assert.equal(assist.selectionActive, false);
  assert.equal(assist.autoTimer, null);
  assert.equal(assist.autoWaitResolve, null);
});
