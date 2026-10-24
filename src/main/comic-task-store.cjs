const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const TASK_FILENAME = ".tuxia-comic-task.json";

function assertNoSensitiveUrl(task) {
  const urls = [
    task.work?.catalogUrl,
    ...task.chapters.flatMap((chapter) => [chapter.url, ...chapter.pages.flatMap((page) => [page.sourceUrl, ...(page.candidates ?? [])])])
  ];
  for (const value of urls) {
    if (!value) continue;
    const url = new URL(value);
    if ([...url.searchParams.keys()].some((name) => /^(?:token|auth|authorization|session|password|secret|api[_-]?key|signature|sig|jwt|bearer|access[_-]?token|auth[_-]?token|x-amz-(?:signature|credential|security-token)|x-goog-(?:signature|credential))$/i.test(name))) {
      throw Object.assign(new Error("漫画地址包含认证参数，不能安全保存任务文件"), { code: "comic-sensitive-url" });
    }
  }
}

class ComicTaskStore {
  constructor(options = {}) {
    this.fs = options.fsPromises ?? fs;
    this.pending = Promise.resolve();
  }

  taskPath(workDirectory) {
    return path.join(workDirectory, TASK_FILENAME);
  }

  async read(workDirectory) {
    try {
      const value = JSON.parse(await this.fs.readFile(this.taskPath(workDirectory), "utf8"));
      if (![1, 2].includes(value?.schemaVersion)) throw Object.assign(new Error("漫画任务文件版本不受支持"), { code: "comic-task-version" });
      return value;
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      if (error instanceof SyntaxError) {
        throw Object.assign(new Error("漫画任务文件JSON已损坏，请保留原文件以便恢复"), { code: "comic-task-corrupt", cause: error });
      }
      throw error;
    }
  }

  async write(workDirectory, task) {
    const operation = async () => {
      assertNoSensitiveUrl(task);
      await this.fs.mkdir(workDirectory, { recursive: true });
      const target = this.taskPath(workDirectory);
      const temporary = `${target}.${randomUUID()}.tmp`;
      const payload = `${JSON.stringify({ ...task, updatedAt: new Date().toISOString() }, null, 2)}\n`;
      try {
        const file = await this.fs.open(temporary, "wx");
        try { await file.writeFile(payload, "utf8"); await file.sync(); }
        finally { await file.close(); }
        await this.fs.rename(temporary, target);
      } finally {
        await this.fs.unlink(temporary).catch(() => {});
      }
      return target;
    };
    const result = this.pending.then(operation);
    this.pending = result.catch(() => {});
    return result;
  }
}

module.exports = { ComicTaskStore, TASK_FILENAME, assertNoSensitiveUrl };
