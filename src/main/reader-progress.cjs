const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

function normalizePosition(value) {
  const chapter = Number(value?.chapter);
  const page = Number(value?.page);
  const fraction = Number(value?.fraction);
  if (!Number.isInteger(chapter) || chapter < 0 || !Number.isInteger(page) || page < 0) throw new Error("阅读位置无效");
  const version = value?.version == null ? "original" : value.version;
  if (version !== "original" && !/^[0-9a-f-]{36}$/i.test(version)) throw new Error("阅读版本无效");
  return { chapter, page, version, fraction: Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : 0,
    read: value?.read === true, updatedAt: new Date().toISOString() };
}
function createReaderProgressStore(userDataDirectory) {
  const directory = path.join(userDataDirectory, "reader-progress");
  const fileFor = (root) => path.join(directory, `${createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root).digest("hex")}.json`);
  let writes = Promise.resolve();
  async function read(root) {
    try {
      const data = JSON.parse(await fs.readFile(fileFor(root), "utf8"));
      return data && typeof data === "object" && data.chapters && typeof data.chapters === "object" ? data : { chapters: {}, recent: null };
    } catch (error) {
      if (error.code === "ENOENT") return { chapters: {}, recent: null };
      throw new Error(`阅读进度无法读取：${error.message}`);
    }
  }
  async function save(root, value) {
    const position = normalizePosition(value);
    writes = writes.catch(() => {}).then(async () => {
      const data = await read(root);
      if (position.version === "original") data.chapters[position.chapter] = position;
      else { data.variants ??= {}; data.variants[`${position.chapter}:${position.version}`] = position; }
      data.recent = position;
      await fs.mkdir(directory, { recursive: true });
      const destination = fileFor(root);
      const temporary = `${destination}.${randomUUID()}.tmp`;
      try {
        await fs.writeFile(temporary, JSON.stringify(data), { flag: "wx" });
        await fs.rename(temporary, destination);
      } finally { await fs.rm(temporary, { force: true }); }
    });
    await writes;
    return position;
  }
  return { read, save, flush: () => writes, fileFor };
}

module.exports = { createReaderProgressStore, normalizePosition };
