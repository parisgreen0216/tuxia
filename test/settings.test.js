import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSettingsStore } from "../src/main/settings.cjs";

test("保存目录配置可读取并可重复更新", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-settings-test-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = createSettingsStore(directory);

  assert.deepEqual(await store.read(), { lastDownloadDirectory: null, thumbnailSize: "small" });
  await store.write({ lastDownloadDirectory: "D:\\摄影\\东京", thumbnailSize: "large" });
  assert.deepEqual(await store.read(), { lastDownloadDirectory: "D:\\摄影\\东京", thumbnailSize: "large" });
  await store.write({ lastDownloadDirectory: "E:\\图片", thumbnailSize: "medium" });
  assert.deepEqual(await store.read(), { lastDownloadDirectory: "E:\\图片", thumbnailSize: "medium" });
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
