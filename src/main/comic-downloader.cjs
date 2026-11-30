const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");
const sharp = require("sharp");
const { DownloadManager } = require("./download-manager.cjs");
const { isRoumanLoadingUrl, isRoumanLoadingImage } = require("./chapter-sources.cjs");

const COMIC_IMAGE_FORMATS = new Set(["jpg", "png", "webp", "gif", "bmp", "tiff", "avif"]);

async function actualComicExtension(partPath) {
  // Sharp may keep Windows file handles open briefly; inspect bytes so .part can be removed.
  const bytes = await fs.readFile(partPath);
  const metadata = await sharp(bytes, { failOn: "error", animated: true }).metadata();
  const format = metadata.format === "jpeg" ? "jpg" : metadata.format;
  if (!COMIC_IMAGE_FORMATS.has(format) || !metadata.width || !metadata.height) {
    throw new Error(`不支持的漫画图片格式：${format || "未知"}`);
  }
  await sharp(bytes, { failOn: "error", animated: true }).stats();
  return format;
}

const OWN_PART_NAME = /^\.tuxia-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-\d+-\d+(?:-converted)?\.part$/i;

function safePagePath(directory, page) {
  const stem = String(page.pageNumber).padStart(3, "0");
  if (!Number.isSafeInteger(page.pageNumber) || page.pageNumber < 1 ||
      typeof page.savedFile !== "string" ||
      !new RegExp(`^${stem}\\.[a-z0-9]{2,5}$`, "i").test(page.savedFile)) {
    throw Object.assign(new Error("任务文件中的图片文件名不安全"), { code: "unsafe-page-file" });
  }
  return path.join(directory, page.savedFile);
}

async function validateImageFile(filePath) {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.size <= 0) throw new Error("图片不是普通文件或内容为空");
  const buffer = await fs.readFile(filePath);
  const metadata = await sharp(buffer, { failOn: "error", animated: true }).metadata();
  await sharp(buffer, { failOn: "error", animated: true }).stats();
  if (!metadata.format || !metadata.width || !metadata.height) throw new Error("无法确认图片格式或尺寸");
  const format = metadata.format === "jpeg" ? "jpg" : metadata.format;
  const extension = path.extname(filePath).slice(1).toLowerCase();
  if (extension !== format && !(format === "tiff" && ["tif", "tiff"].includes(extension))) {
    throw new Error(`文件扩展名与实际格式不符：${extension} / ${format}`);
  }
  return {
    ok: true,
    bytes: stat.size,
    format,
    width: metadata.width,
    height: metadata.height,
    pages: metadata.pages ?? 1,
    sha256: createHash("sha256").update(buffer).digest("hex")
  };
}

function sameValidation(previous, actual) {
  if (!previous) return true;
  for (const key of ["bytes", "format", "width", "height", "sha256"]) {
    if (previous[key] !== undefined && previous[key] !== actual[key]) return false;
  }
  return true;
}

function hasExpectedPageSequence(chapter) {
  return chapter.pageCountConfirmed === true &&
    Number.isSafeInteger(chapter.expectedPageCount) && chapter.expectedPageCount > 0 &&
    chapter.pages.length === chapter.expectedPageCount &&
    chapter.pages.every((page, index) => page.pageNumber === index + 1) &&
    !(chapter.missingPages?.length || chapter.duplicatePages?.length);
}

async function fetchWithCombinedSignal(fetchImpl, url, options, taskSignal) {
  const requestSignal = options.signal;
  if (!taskSignal) return fetchImpl(url, options);
  if (!requestSignal) return fetchImpl(url, { ...options, signal: taskSignal });
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (requestSignal.aborted || taskSignal.aborted) abort();
  else {
    requestSignal.addEventListener("abort", abort, { once: true });
    taskSignal.addEventListener("abort", abort, { once: true });
  }
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    requestSignal.removeEventListener("abort", abort);
    taskSignal.removeEventListener("abort", abort);
  }
}

class ComicChapterDownloader {
  constructor(options = {}) {
    this.fs = options.fsPromises ?? fs;
    this.fetch = options.fetchImpl ?? globalThis.fetch;
    this.concurrency = options.concurrency ?? 4;
    this.attemptsPerCandidate = options.attemptsPerCandidate ?? 2;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.onProgress = options.onProgress ?? (() => {});
  }

  async quarantineInvalidFile(filePath, pageNumber) {
    const extension = path.extname(filePath);
    const quarantine = path.join(path.dirname(filePath), `.tuxia-invalid-${String(pageNumber).padStart(3, "0")}-${Date.now()}-${randomUUID()}${extension}`);
    try {
      await this.fs.rename(filePath, quarantine);
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
  }

  async backupLoadingFile(filePath, pageNumber) {
    const backupDir = path.join(path.dirname(filePath), '.tuxia-placeholder-backup');
    await this.fs.mkdir(backupDir, { recursive: true });
    const backup = path.join(backupDir, `${String(pageNumber).padStart(3, '0')}-${randomUUID()}${path.extname(filePath)}`);
    await this.fs.rename(filePath, backup);
    return backup;
  }

  async findExistingPageFiles(directory, pageNumber) {
    const stem = String(pageNumber).padStart(3, "0");
    return (await this.fs.readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && new RegExp(`^${stem}\\.[a-z0-9]+$`, "i").test(entry.name))
      .map((entry) => entry.name);
  }

  async cleanupOrphanParts(directory) {
    const entries = await this.fs.readdir(directory, { withFileTypes: true });
    let removed = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !OWN_PART_NAME.test(entry.name)) continue;
      await this.fs.unlink(path.join(directory, entry.name));
      removed += 1;
    }
    if (removed) this.onProgress({ state: "orphan-parts-cleaned", count: removed });
    return removed;
  }

  async downloadPage(page, chapter, directory, signal, sourceAdapter = null) {
    let attempts = Number(page.retryCount ?? 0);
    let lastError = "没有可用图片地址";
    for (const candidateUrl of page.candidates) {
      if (sourceAdapter && isRoumanLoadingUrl(candidateUrl)) {
        lastError = '图片地址是 ROUMAN Loading 占位图';
        continue;
      }
      if (signal?.aborted) throw Object.assign(new Error("任务已停止"), { code: "aborted" });
      for (let validationRound = 0; validationRound < this.attemptsPerCandidate; validationRound += 1) {
        const manager = new DownloadManager({
          concurrency: 1,
          maxAttempts: 1,
          requestTimeoutMs: this.requestTimeoutMs,
          fetchImpl: (url, options = {}) => fetchWithCombinedSignal(
            sourceAdapter ? sourceAdapter.fetchResponse.bind(sourceAdapter) : this.fetch, url, options, signal),
          resolveDownloadedExtension: actualComicExtension
        });
        const result = await manager.start({
          directory,
          startNumber: page.pageNumber,
          webpSaveMode: "original",
          items: [{
            id: `page-${page.pageNumber}`,
            url: candidateUrl,
            sourcePage: chapter.url,
            format: path.extname(new URL(candidateUrl).pathname).slice(1),
            order: 0
          }]
        });
        const entry = result.entries[0];
        attempts += entry.attempts;
        if (entry.status !== "downloaded") {
          lastError = entry.error || "下载失败";
          if (validationRound + 1 < this.attemptsPerCandidate) {
            const delay = /HTTP 429/.test(lastError) ? 1000 : /HTTP 5\d\d/.test(lastError) ? 500 : 250;
            await new Promise((resolve) => setTimeout(resolve, Math.min(8000, delay * 2 ** validationRound)));
          }
          continue;
        }

        const filePath = path.join(directory, entry.filename);
        try {
          let validation = await validateImageFile(filePath);
          if (sourceAdapter && isRoumanLoadingImage(validation)) throw new Error('服务器返回 ROUMAN Loading 占位图');
          let transformed = false;
          if (sourceAdapter) {
            const restored = await sourceAdapter.restore(await this.fs.readFile(filePath), candidateUrl);
            if (restored.transformed) {
              const part = path.join(directory, `.tuxia-${randomUUID()}-${page.pageNumber}-0.part`);
              try {
                await this.fs.writeFile(part, restored.bytes, { flag: 'wx' });
                await this.fs.rename(part, filePath);
              } finally { await this.fs.rm(part, { force: true }); }
              validation = await validateImageFile(filePath);
              if (isRoumanLoadingImage(validation)) throw new Error('还原结果仍是 Loading 占位图');
              transformed = true;
            }
          }
          return {
            status: "success",
            retryCount: attempts,
            sourceUrl: candidateUrl,
            savedFile: entry.filename,
            validation,
            transformed,
            error: null
          };
        } catch (error) {
          lastError = `图片完整性校验失败：${error.message}`;
          await this.fs.unlink(filePath).catch(() => {});
          if (validationRound + 1 < this.attemptsPerCandidate) {
            await new Promise((resolve) => setTimeout(resolve, (validationRound + 1) * 250));
          }
        }
      }
    }
    return { status: "failed", retryCount: attempts, sourceUrl: null, savedFile: null, validation: null, error: lastError };
  }

  async download({ chapter, directory, signal, sourceAdapter = null, shouldPause = () => false, beforePage = async () => {}, skipPage = () => false, onPageSettled }) {
    await this.fs.mkdir(directory, { recursive: true });
    await this.cleanupOrphanParts(directory);
    const pages = chapter.pages;
    let cursor = 0;
    const worker = async () => {
      while (cursor < pages.length) {
        if (signal?.aborted || shouldPause()) return;
        const page = pages[cursor];
        cursor += 1;
        if (skipPage(page)) {
          // User-accepted partial files are readable but are never original-source successes.
          page.status = "failed";
          page.error = "用户已接受残缺图片；原始完整页仍未取得";
          await onPageSettled?.(page);
          continue;
        }
        try {
          await beforePage(page);
        } catch (error) {
          if (error?.code === "disk-space-low") {
            page.status = "waiting";
            page.error = error.message;
            await onPageSettled?.(page);
            return;
          }
          throw error;
        }
        if (signal?.aborted || shouldPause()) return;
        if (page.status !== "success" || !page.savedFile) {
          const existingFiles = await this.findExistingPageFiles(directory, page.pageNumber);
          if (existingFiles.length === 1) {
            const existingPath = path.join(directory, existingFiles[0]);
            let validation;
            try {
              const knownActualFormat = /文件扩展名与实际格式不符：[a-z0-9]+ \/ ([a-z0-9]+)/i.exec(page.error ?? "")?.[1];
              if (knownActualFormat && path.extname(existingPath).slice(1).toLowerCase() !== knownActualFormat) {
                throw new Error("现有文件扩展名与该页已确认的实际格式冲突");
              }
              validation = await validateImageFile(existingPath);
              if (!sameValidation(page.validation, validation)) throw new Error("现有文件与任务记录不一致");
            } catch {
              if (page.savedFile === existingFiles[0]) {
                await this.quarantineInvalidFile(existingPath, page.pageNumber);
                page.status = 'waiting'; page.savedFile = null; page.validation = null;
                validation = null;
              }
              else {
                page.status = "failed";
                page.error = `现有编号文件未通过校验：${existingFiles[0]}`;
                await onPageSettled?.(page);
                continue;
              }
            }
            if (validation && sourceAdapter && isRoumanLoadingImage(validation)) {
              await this.backupLoadingFile(existingPath, page.pageNumber);
              page.status = 'waiting'; page.savedFile = null; page.validation = null;
            } else if (validation && sourceAdapter && page.scrambled && page.status !== 'success' && !page.validation) {
              await this.quarantineInvalidFile(existingPath, page.pageNumber);
              page.status = 'waiting'; page.savedFile = null;
            } else if (validation) {
              page.validation = validation;
              page.status = "success";
              page.savedFile = existingFiles[0];
              page.error = null;
              this.onProgress({ state: "recovered", pageNumber: page.pageNumber, total: pages.length });
              await onPageSettled?.(page);
              continue;
            }
          } else if (existingFiles.length > 1) {
            page.status = "failed";
            page.error = `同一页存在多个编号文件：${existingFiles.join("、")}`;
            this.onProgress({ state: "failed", pageNumber: page.pageNumber, total: pages.length, error: page.error });
            await onPageSettled?.(page);
            continue;
          }
        }
        if (page.status === "success" && page.savedFile) {
          let actual;
          try {
            actual = await validateImageFile(safePagePath(directory, page));
            if (sourceAdapter && isRoumanLoadingImage(actual)) throw new Error('已保存的是 ROUMAN Loading 占位图');
            if (!sameValidation(page.validation, actual)) throw new Error("现有文件与任务记录不一致");
            page.validation = actual;
            this.onProgress({ state: "verified", pageNumber: page.pageNumber, total: pages.length });
            await onPageSettled?.(page);
            continue;
          } catch (error) {
            if (error?.code === "unsafe-page-file") {
              page.status = "failed";
              page.error = error.message;
              await onPageSettled?.(page);
              continue;
            }
            if (sourceAdapter && isRoumanLoadingImage(actual)) await this.backupLoadingFile(safePagePath(directory, page), page.pageNumber);
            else await this.quarantineInvalidFile(safePagePath(directory, page), page.pageNumber);
            page.status = "waiting";
            page.savedFile = null;
            page.validation = null;
          }
        }

        if (signal?.aborted || shouldPause()) return;
        page.status = "downloading";
        this.onProgress({ state: "downloading", pageNumber: page.pageNumber, total: pages.length });
        try {
          Object.assign(page, await this.downloadPage(page, chapter, directory, signal, sourceAdapter));
        } catch (error) {
          if (error?.code === "aborted" || signal?.aborted) {
            page.status = "waiting";
            page.error = "任务已停止";
          } else {
            page.status = "failed";
            page.error = error?.message || "下载失败";
          }
        }
        this.onProgress({
          state: page.status,
          pageNumber: page.pageNumber,
          total: pages.length,
          error: page.error
        });
        await onPageSettled?.(page);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, pages.length) }, worker));

    const successful = pages.filter((page) => page.status === "success");
    const failed = pages.filter((page) => page.status === "failed");
    return {
      successCount: successful.length,
      failureCount: failed.length,
      failedPages: failed.map((page) => page.pageNumber),
      complete: hasExpectedPageSequence(chapter) && successful.length === chapter.expectedPageCount && failed.length === 0,
      stopped: Boolean(signal?.aborted || shouldPause())
    };
  }
}

module.exports = { ComicChapterDownloader, sameValidation, validateImageFile, safePagePath, hasExpectedPageSequence, actualComicExtension, OWN_PART_NAME };
