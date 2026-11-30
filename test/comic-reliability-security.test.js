import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { safeChapterPath } from "../src/main/comic-book-service.cjs";
import { safePagePath, validateImageFile } from "../src/main/comic-downloader.cjs";

test("章节名和任务文件页名不得越过选定作品目录", () => {
  const workDirectory = path.resolve("C:/ComicTest/作品");
  assert.equal(safeChapterPath(workDirectory, "第001話 - 测试"), path.join(workDirectory, "第001話 - 测试"));
  for (const name of ["..", "../outside", "..\\outside", "C:\\outside", ""]) {
    assert.throws(() => safeChapterPath(workDirectory, name), { code: "unsafe-chapter-directory" });
  }
  const chapterDirectory = path.join(workDirectory, "第001話 - 测试");
  assert.equal(safePagePath(chapterDirectory, { pageNumber: 17, savedFile: "017.jpg" }), path.join(chapterDirectory, "017.jpg"));
  for (const savedFile of ["../017.jpg", "..\\017.jpg", "018.jpg", "017.jpg.exe", "017", "C:\\outside\\017.jpg"]) {
    assert.throws(() => safePagePath(chapterDirectory, { pageNumber: 17, savedFile }), { code: "unsafe-page-file" });
  }
});

test("完整性复核只接受普通文件，并使用不跟随链接的lstat", async (context) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "tuxia-comic-link-"));
  context.after(() => fs.rm(directory, { recursive: true, force: true }));
  await assert.rejects(validateImageFile(directory), /不是普通文件/);
  const source = await fs.readFile(new URL("../src/main/comic-downloader.cjs", import.meta.url), "utf8");
  assert.match(source, /async function validateImageFile\(filePath\)\s*\{\s*const stat = await fs\.lstat\(filePath\)/);
});
