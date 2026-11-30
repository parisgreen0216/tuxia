import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSettingsStore, normalizeReaderWidth, normalizeScrollSettings, normalizeWebpSaveMode } from "../src/main/settings.cjs";

test("保存目录配置可读取并可重复更新", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-settings-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSettingsStore(directory);

  const defaults = { maxSteps: 500, stepDelayMs: 600, stableRounds: 8 };
  assert.deepEqual(await store.read(), { lastDownloadDirectory: null, hasChosenDownloadDirectory: false, thumbnailSize: "small", scrollSettings: defaults, webpSaveMode: "jpg", readerWidth: 900 });
  await store.write({ lastDownloadDirectory: "D:\\摄影\\东京", hasChosenDownloadDirectory: true, thumbnailSize: "large", scrollSettings: { maxSteps: 1200, stepDelayMs: 900, stableRounds: 12 }, webpSaveMode: "original" });
  assert.deepEqual(await store.read(), { lastDownloadDirectory: "D:\\摄影\\东京", hasChosenDownloadDirectory: true, thumbnailSize: "large", scrollSettings: { maxSteps: 1200, stepDelayMs: 900, stableRounds: 12 }, webpSaveMode: "original", readerWidth: 900 });
  await store.write({ lastDownloadDirectory: "E:\\图片", hasChosenDownloadDirectory: true, thumbnailSize: "medium" });
  assert.deepEqual(await store.read(), { lastDownloadDirectory: "E:\\图片", hasChosenDownloadDirectory: true, thumbnailSize: "medium", scrollSettings: defaults, webpSaveMode: "jpg", readerWidth: 900 });
});

test("旧设置路径没有明确选择标记时首页保持空状态，后续明确选择才恢复", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-legacy-settings-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSettingsStore(directory);
  await store.write({ lastDownloadDirectory: "D:\\开发测试", webpSaveMode: "original" });
  assert.equal((await store.read()).lastDownloadDirectory, null);
  assert.equal((await createSettingsStore(directory).read()).hasChosenDownloadDirectory, false);
  await store.write({ lastDownloadDirectory: "E:\\用户选择", hasChosenDownloadDirectory: true });
  assert.equal((await createSettingsStore(directory).read()).lastDownloadDirectory, "E:\\用户选择");
  await store.write({ lastDownloadDirectory: null, hasChosenDownloadDirectory: false });
  assert.equal((await createSettingsStore(directory).read()).lastDownloadDirectory, null);
});

test("漫画阅读宽度默认900并持久化，非法值受限", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-reader-settings-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSettingsStore(directory);
  assert.equal(normalizeReaderWidth(9999), 1400);
  assert.equal(normalizeReaderWidth(100), 500);
  await store.write({ readerWidth: 1150 });
  assert.equal((await createSettingsStore(directory).read()).readerWidth, 1150);
});

test("缩略图模式无效或缺失时回到小图", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-thumbnail-settings-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSettingsStore(directory);

  await store.write({ lastDownloadDirectory: null, thumbnailSize: "giant" });
  assert.equal((await store.read()).thumbnailSize, "small");
  await store.write({ lastDownloadDirectory: null });
  assert.equal((await store.read()).thumbnailSize, "small");
});

test("自动滚动参数按上下限标准化并持久化", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-scroll-settings-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSettingsStore(directory);
  assert.deepEqual(normalizeScrollSettings({ maxSteps: 20, stepDelayMs: 20, stableRounds: 1 }), {
    maxSteps: 50, stepDelayMs: 100, stableRounds: 2
  });
  await store.write({ scrollSettings: { maxSteps: 800, stepDelayMs: 750, stableRounds: 11 } });
  assert.deepEqual((await store.read()).scrollSettings, { maxSteps: 800, stepDelayMs: 750, stableRounds: 11 });
});

test("WEBP保存方式默认转JPG并可持久化恢复", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-webp-settings-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSettingsStore(directory);
  assert.equal(normalizeWebpSaveMode(), "jpg");
  assert.equal(normalizeWebpSaveMode("invalid"), "jpg");
  await store.write({ webpSaveMode: "original" });
  assert.equal((await createSettingsStore(directory).read()).webpSaveMode, "original");
  await store.write({ webpSaveMode: "jpg" });
  assert.equal((await store.read()).webpSaveMode, "jpg");
});
