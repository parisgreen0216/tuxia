const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { COPYFILE_EXCL } = require('node:fs').constants;
const { ComicTaskStore } = require('./comic-task-store.cjs');
const { validateImageFile } = require('./comic-downloader.cjs');
const { within } = require('./reader-library.cjs');
const { ChapterVariants } = require('./chapter-variants.cjs');

const STATE = '.tuxia-official-state.json';
const BACKUPS = '.tuxia-official-backups';
const JOURNAL = '.tuxia-official-swap.json';
const PARTIAL_JOURNAL = '.tuxia-partial-swap.json';
const numberName = (number, ext) => `${String(number).padStart(3, '0')}.${ext}`;
async function readOfficialState(root) {
  const value = await readJson(path.join(root, STATE), { version: 1, applied: {}, partial: {} });
  if (value?.version !== 1 || typeof value.applied !== 'object' || typeof value.partial !== 'object') throw new Error('正式章节记录结构无效');
  value.recovered ??= {};
  return value;
}

async function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await fs.open(temporary, 'wx');
    try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); }
    finally { await handle.close(); }
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }); }
}
async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw new Error(`正式章节记录无法读取：${error.message}`); }
}
async function safeDir(directory, create = false) {
  try {
    const stat = await fs.lstat(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== directory) throw new Error(`目录不安全：${directory}`);
  } catch (error) {
    if (!create || error.code !== 'ENOENT') throw error;
    await fs.mkdir(directory);
  }
}

class OfficialChapters {
  constructor({ taskStore = new ComicTaskStore(), variants = new ChapterVariants({ taskStore }) } = {}) {
    this.taskStore = taskStore; this.variants = variants; this.root = null; this.task = null;
  }
  async open(directory) {
    const root = await fs.realpath(directory); await safeDir(root);
    const task = await this.taskStore.read(root);
    if (!task?.chapters?.length) throw new Error('请选择已有漫画任务目录');
    this.root = root; this.task = task; await this.variants.open(root); await this.recover();
    return this.read();
  }
  file(name) { if (!this.root) throw new Error('请先打开漫画任务'); return path.join(this.root, name); }
  async read() {
    return readOfficialState(this.root);
  }
  async verifyApplied(order) {
    const applied = (await this.read()).applied[order];
    if (!applied) return { complete: false, reason: '本话尚未应用替代版本' };
    const item = (await this.variants.read()).variants.find((entry) => entry.id === applied.variantId && entry.chapterOrder === order);
    if (!item || item.status !== 'complete') return { complete: false, reason: '替代版本记录缺失或不完整' };
    const { directory } = this.chapter(order);
    try {
      const pages = item.pages;
      if (!Array.isArray(pages) || !pages.length || pages.length !== item.count) {
        return { complete: false, reason: '替代版本页位记录不完整' };
      }
      const names = (await fs.readdir(directory, { withFileTypes: true }))
        .filter((entry) => entry.isFile() && /^\d+\.(?:jpe?g|png|webp)$/i.test(entry.name)).map((entry) => entry.name);
      if (names.length !== pages.length) return { complete: false, reason: `正式目录现有 ${names.length} 张，预期 ${pages.length} 张` };
      for (const [index, page] of pages.entries()) {
        if (page.number !== index + 1 || !new RegExp(`^${String(index + 1).padStart(3, '0')}\\.(?:jpg|png|webp)$`, 'i').test(page.filename)) {
          return { complete: false, reason: `第 ${index + 1} 页编号记录无效` };
        }
        const actual = await validateImageFile(path.join(directory, page.filename));
        if (actual.sha256 !== page.sha256 || actual.bytes !== page.bytes) {
          return { complete: false, reason: `第 ${page.number} 页文件校验不一致` };
        }
      }
      return { complete: true, count: pages.length };
    } catch (error) { return { complete: false, reason: error.message }; }
  }
  async write(value) { await atomicJson(this.file(STATE), value); }
  chapter(order) {
    const chapter = this.task?.chapters?.find((item) => item.order === order);
    if (!chapter) throw new Error('目标章节不存在');
    const { safeChapterPath } = require('./comic-book-service.cjs');
    return { chapter, directory: safeChapterPath(this.root, chapter.directory) };
  }
  async recover() {
    await this.recoverPartial();
    const journal = await readJson(this.file(JOURNAL), null);
    if (!journal) return;
    const { directory } = this.chapter(journal.order);
    const backup = path.join(this.file(BACKUPS), journal.backupName);
    const stage = path.join(this.root, journal.stageName);
    if (!within(this.file(BACKUPS), backup) || !within(this.root, stage) || !/^chapter-\d+-[0-9a-f-]{36}$/.test(journal.backupName) ||
      !/^\.tuxia-stage-[0-9a-f-]{36}$/.test(journal.stageName)) throw new Error('正式章节恢复记录无效');
    const exists = async (file) => fs.lstat(file).then(() => true, (error) => error.code === 'ENOENT' ? false : Promise.reject(error));
    const state = await this.read();
    if (state.applied[journal.order]?.transactionId === journal.transactionId && await exists(directory)) {
      await fs.rm(this.file(JOURNAL));
      return;
    }
    if (await exists(backup)) {
      if (await exists(directory)) await fs.rename(directory, path.join(this.file(BACKUPS), `failed-${randomUUID()}`));
      await fs.rename(backup, directory);
    } else if (journal.hadOriginal && !(await exists(directory))) throw new Error('原章节与备份均缺失，请保留现场');
    else if (!journal.hadOriginal && await exists(directory)) await fs.rename(directory, path.join(this.file(BACKUPS), `failed-${randomUUID()}`));
    // A crash before the first rename leaves the original directory untouched.
    if (await exists(stage)) await fs.rm(stage, { recursive: true });
    await fs.rm(this.file(JOURNAL));
  }
  async recoverPartial() {
    const journal = await readJson(this.file(PARTIAL_JOURNAL), null);
    if (!journal) return;
    const { directory } = this.chapter(journal.order);
    const id = journal.transactionId;
    if (!/^[0-9a-f-]{36}$/.test(id) || !/^\d+\.(?:jpg|png|webp)$/.test(journal.oldFilename) ||
      !/^\d+\.(?:jpg|png|webp)$/.test(journal.newFilename) ||
      !/^partial-\d+-\d+-[0-9a-f-]{36}\.(?:jpg|png|webp)$/.test(journal.backupName)) throw new Error('残缺页恢复记录无效');
    const state = await this.read();
    const oldFile = path.join(directory, journal.oldFilename);
    const newFile = path.join(directory, journal.newFilename);
    const backup = path.join(this.file(BACKUPS), journal.backupName);
    const stage = path.join(directory, `.tuxia-full-${id}.${path.extname(newFile).slice(1)}`);
    const exists = async (file) => fs.lstat(file).then(() => true, (error) => error.code === 'ENOENT' ? false : Promise.reject(error));
    if (state.recovered[journal.order]?.[journal.number]?.transactionId === id && await exists(newFile)) {
      await fs.rm(this.file(PARTIAL_JOURNAL)); return;
    }
    if (await exists(backup)) {
      if (await exists(newFile) && newFile !== oldFile) await fs.rename(newFile, path.join(this.file(BACKUPS), `failed-${randomUUID()}`));
      if (newFile === oldFile && await exists(oldFile)) await fs.rename(oldFile, path.join(this.file(BACKUPS), `failed-${randomUUID()}`));
      await fs.rename(backup, oldFile);
    }
    if (await exists(stage)) await fs.rm(stage);
    await fs.rm(this.file(PARTIAL_JOURNAL));
  }
  async plan(order, id, transactionId = randomUUID()) {
    const { chapter, directory } = this.chapter(order);
    const manifest = await this.variants.read();
    const item = manifest.variants.find((entry) => entry.id === id && entry.chapterOrder === order && entry.status === 'complete');
    if (!item) throw new Error('请选择属于目标章节的完整替代版；错话版本请先安全重新关联');
    const pages = await this.variants.pages(item);
    const directoryStat = await fs.lstat(directory).catch((error) => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (directoryStat && (!directoryStat.isDirectory() || directoryStat.isSymbolicLink())) throw new Error('原章节目录不安全');
    const entries = directoryStat ? await fs.readdir(directory, { withFileTypes: true }) : [];
    if (entries.some((entry) => !entry.isFile())) throw new Error('原章节中存在子目录或链接，请先人工检查');
    const state = await this.read();
    return { ok: true, workTitle: this.task.work.title, order, chapterName: chapter.name,
      targetDirectory: directory, originalCount: entries.filter((entry) => /^\d+\.(?:jpe?g|png|webp)$/i.test(entry.name)).length,
      source: item.sourceHost || item.sourceDirectory || item.sourceUrl || item.title, variantTitle: item.title,
      variantId: id, count: pages.length, verified: true, transactionId,
      backupDirectory: directoryStat ? path.join(this.file(BACKUPS), `chapter-${order}-${transactionId}`) : '原章节文件夹不存在，无旧图片需要备份',
      structure: `${directory}\\001.${path.extname(pages[0].name).slice(1)} … ${numberName(pages.length, path.extname(pages.at(-1).name).slice(1))}`,
      previousApplied: state.applied[order] ?? null };
  }
  async apply(order, id, transactionId = randomUUID()) {
    const plan = await this.plan(order, id, transactionId);
    const item = (await this.variants.read()).variants.find((entry) => entry.id === id);
    const pages = await this.variants.pages(item);
    const { directory } = this.chapter(order);
    const base = this.file(BACKUPS); await safeDir(base, true);
    const uuid = transactionId;
    const stageName = `.tuxia-stage-${uuid}`;
    const stage = this.file(stageName);
    const backupName = `chapter-${order}-${uuid}`;
    const backup = path.join(base, backupName);
    const hadOriginal = await fs.lstat(directory).then((stat) => { if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('原章节目录不安全'); return true; }, (error) => error.code === 'ENOENT' ? false : Promise.reject(error));
    await fs.mkdir(stage);
    try {
      for (const page of pages) {
        const target = path.join(stage, page.name);
        await fs.copyFile(page.filePath, target, COPYFILE_EXCL);
        const actual = await validateImageFile(target);
        if (actual.sha256 !== item.pages[page.number - 1].sha256) throw new Error(`暂存图片校验失败：${page.name}`);
      }
      const journal = { order, transactionId: uuid, stageName, backupName, hadOriginal };
      await atomicJson(this.file(JOURNAL), journal);
      if (hadOriginal) await fs.rename(directory, backup);
      await fs.rename(stage, directory);
      for (const page of pages) await validateImageFile(path.join(directory, page.name));
      const state = await this.read();
      state.applied[order] = { variantId: id, source: plan.source, count: pages.length, backupName: hadOriginal ? backupName : null,
        transactionId: uuid, appliedAt: new Date().toISOString() };
      delete state.partial[order];
      await this.write(state);
      await fs.rm(this.file(JOURNAL));
      return { ok: true, ...plan, backupPath: hadOriginal ? backup : null };
    } catch (error) {
      await this.recover().catch((rollback) => { throw new Error(`${error.message}；回滚失败：${rollback.message}`); });
      if (!await fs.lstat(this.file(JOURNAL)).then(() => true, () => false)) await fs.rm(stage, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
  async savePartial(order, number, referenceFile, metadata = {}) {
    const { chapter, directory } = this.chapter(order);
    if (!Number.isSafeInteger(number) || number < 1 || number > chapter.expectedPageCount) throw new Error('页码无效');
    const state = await this.read();
    if (state.applied[order]) throw new Error('本话已经应用整话替代版，请在原始版本中处理缺页');
    await safeDir(directory);
    const real = await fs.realpath(referenceFile);
    if (!metadata.allowedRoot || !within(await fs.realpath(metadata.allowedRoot), real)) throw new Error('参考图片路径无效');
    const check = await validateImageFile(real);
    if (check.format !== 'png') throw new Error('残缺参考图必须是已验证的PNG');
    const existing = (await fs.readdir(directory)).filter((name) => new RegExp(`^${String(number).padStart(3, '0')}\\.[a-z0-9]+$`, 'i').test(name));
    if (existing.length) throw new Error(`页位已有文件：${existing.join('、')}，未覆盖`);
    const filename = numberName(number, 'png');
    const target = path.join(directory, filename);
    state.partial[order] ??= {};
    state.partial[order][number] = { filename, sha256: check.sha256, bytes: check.bytes,
      source: metadata.source || '用户接受的残缺参考图', error: metadata.error || null,
      acceptedAt: new Date().toISOString(), status: 'pending-partial' };
    await this.write(state);
    try {
      await fs.copyFile(real, target, COPYFILE_EXCL);
      const actual = await validateImageFile(target);
      if (actual.sha256 !== check.sha256) throw new Error('残缺图落地校验失败');
      state.partial[order][number].status = 'accepted-partial';
      await this.write(state);
      return { ok: true, order, number, file: target, status: 'accepted-partial' };
    } catch (error) {
      // A published file is preserved if metadata could not be committed; pending state protects it.
      throw error;
    }
  }
  async replacePartialWithComplete(order, number, bytes, source) {
    const { directory } = this.chapter(order);
    const state = await this.read();
    const accepted = state.partial[order]?.[number];
    if (!accepted || accepted.status !== 'accepted-partial') throw new Error('该页不是已接受的残缺版本');
    const oldFile = path.join(directory, accepted.filename);
    const current = await validateImageFile(oldFile);
    if (current.sha256 !== accepted.sha256) throw new Error('残缺文件已变化，请保留现场');
    const sharp = require('sharp');
    const metadata = await sharp(bytes, { failOn: 'error' }).metadata();
    await sharp(bytes, { failOn: 'error' }).stats();
    const format = metadata.format === 'jpeg' ? 'jpg' : metadata.format;
    if (!['jpg', 'png', 'webp'].includes(format)) throw new Error('完整图片格式不受支持');
    const newFilename = numberName(number, format);
    const newFile = path.join(directory, newFilename);
    const existing = (await fs.readdir(directory)).filter((name) => new RegExp(`^${String(number).padStart(3, '0')}\\.[a-z0-9]+$`, 'i').test(name));
    if (existing.length !== 1 || existing[0] !== accepted.filename) throw new Error('同编号图片发生冲突，未覆盖');
    const id = randomUUID();
    const stageName = `.tuxia-full-${id}.${format}`;
    const stage = path.join(directory, stageName);
    const base = this.file(BACKUPS); await safeDir(base, true);
    const backupName = `partial-${order}-${number}-${id}.${path.extname(oldFile).slice(1)}`;
    const backup = path.join(base, backupName);
    await fs.writeFile(stage, bytes, { flag: 'wx' });
    try {
      const actual = await validateImageFile(stage);
      const journal = { order, number, oldFilename: accepted.filename, newFilename, backupName, transactionId: id };
      await atomicJson(this.file(PARTIAL_JOURNAL), journal);
      await fs.rename(oldFile, backup);
      await fs.rename(stage, newFile);
      const saved = await validateImageFile(newFile);
      if (saved.sha256 !== actual.sha256) throw new Error('完整图片落地校验失败');
      state.recovered[order] ??= {};
      state.recovered[order][number] = { filename: newFilename, validation: saved, source, backupName, transactionId: id, replacedAt: new Date().toISOString() };
      delete state.partial[order][number];
      await this.write(state);
      await fs.rm(this.file(PARTIAL_JOURNAL));
      return { ok: true, file: newFile, backup, validation: saved };
    } catch (error) {
      await this.recoverPartial().catch((rollback) => { throw new Error(`${error.message}；回滚失败：${rollback.message}`); });
      await fs.rm(stage, { force: true }).catch(() => {});
      throw error;
    }
  }
}

module.exports = { OfficialChapters, readOfficialState, STATE, BACKUPS };
