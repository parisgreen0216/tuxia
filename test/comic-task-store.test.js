import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ComicTaskStore, TASK_FILENAME } from "../src/main/comic-task-store.cjs";

test("漫画任务文件安全写入且不包含临时文件", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-task-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ComicTaskStore();
  const task = { schemaVersion: 1, work: { title: "测试", catalogUrl: "https://example.test/comic" }, chapters: [] };
  const taskPath = await store.write(directory, task);
  assert.equal(path.basename(taskPath), TASK_FILENAME);
  assert.deepEqual((await fs.readdir(directory)).sort(), [TASK_FILENAME]);
  const restored = await store.read(directory);
  assert.equal(restored.work.title, "测试");
  assert.equal("cookie" in restored, false);
});

test("认证参数不会写入可恢复任务文件", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-secret-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const task = {
    schemaVersion: 2,
    work: { title: "测试", catalogUrl: "https://example.test/comic" },
    chapters: [{ url: "https://example.test/chapter", pages: [{ candidates: ["https://example.test/p.jpg?token=private"] }] }]
  };
  await assert.rejects(new ComicTaskStore().write(directory, task), /认证参数/);
  task.chapters[0].pages[0].candidates = ["https://example.test/p.jpg?X-Amz-Signature=private"];
  await assert.rejects(new ComicTaskStore().write(directory, task), /认证参数/);
  assert.deepEqual(await fs.readdir(directory), []);
});

test("写入中断保留上一份完整任务，临时文件不冒充正式任务", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-atomic-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const task = { schemaVersion: 2, work: { title: "旧状态", catalogUrl: "https://example.test/comic" }, chapters: [] };
  await new ComicTaskStore().write(directory, task);
  const previous = await fs.readFile(path.join(directory, TASK_FILENAME), "utf8");
  const interruptedTemp = path.join(directory, `${TASK_FILENAME}.12345678-1234-1234-1234-123456789abc.tmp`);
  await fs.writeFile(interruptedTemp, '{"schemaVersion":2,"chapters":[');
  assert.equal((await new ComicTaskStore().read(directory)).work.title, "旧状态", "上次进程遗留的半写入临时文件不得污染正式任务");
  await fs.unlink(interruptedTemp);
  const brokenFs = { ...fs, async rename() { throw Object.assign(new Error("模拟进程在替换任务文件之前终止"), { code: "EIO" }); } };
  await assert.rejects(new ComicTaskStore({ fsPromises: brokenFs }).write(directory, { ...task, work: { ...task.work, title: "未完成的新状态" } }), /模拟进程/);
  assert.equal(await fs.readFile(path.join(directory, TASK_FILENAME), "utf8"), previous);
  assert.deepEqual(await fs.readdir(directory), [TASK_FILENAME]);
});

test("并发任务写入串行化，损坏JSON明确报错", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-concurrent-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  const store = new ComicTaskStore();
  const task = { schemaVersion: 2, work: { title: "并发", catalogUrl: "https://example.test/comic" }, chapters: [], sequence: 0 };
  await Promise.all(Array.from({ length: 30 }, (_, sequence) => store.write(directory, { ...task, sequence })));
  assert.equal((await store.read(directory)).sequence, 29);
  assert.deepEqual(await fs.readdir(directory), [TASK_FILENAME]);
  await fs.writeFile(path.join(directory, TASK_FILENAME), '{"schemaVersion":2,');
  await assert.rejects(store.read(directory), (error) => error.code === "comic-task-corrupt" && /JSON已损坏/.test(error.message));
});
