const crypto = require("node:crypto");
const fs = require("node:fs");
const fsPromises = require("node:fs/promises");
const path = require("node:path");
const { Readable } = require("node:stream");
const { pipeline } = require("node:stream/promises");
const {
  compactSuccessfulNumbers,
  createDownloadPlan,
  extensionFromContentType,
  fallbackExtension,
  findFilenameConflicts,
  formatNumber
} = require("./numbering.cjs");
const { createWebpConverter } = require("./webp-converter.cjs");

class DownloadError extends Error {
  constructor(message, code, details = {}) {
    super(message);
    this.name = "DownloadError";
    this.code = code;
    Object.assign(this, details);
  }
}

function safeDownloadError(error) {
  const hidden = String(error?.message || "下载失败")
    .replace(/https?:\/\/\S+/g, "[URL已隐藏]").slice(0, 160);
  const first = error?.cause;
  const cause = first?.code ? first : first?.errors?.find?.((item) => item?.code) || first?.cause || first;
  const type = typeof cause?.name === "string" && /^[A-Za-z]+Error$/.test(cause.name) ? cause.name : null;
  const code = typeof cause?.code === "string" && /^[A-Z_0-9-]{2,48}$/.test(cause.code) ? cause.code : null;
  const syscall = typeof cause?.syscall === "string" && /^[A-Za-z0-9_]{2,48}$/.test(cause.syscall) ? cause.syscall : null;
  const details = [type, code, syscall].filter(Boolean).join("/");
  return `${hidden}${details ? ` [${details}]` : ""}`;
}

function publicEntry(entry) {
  return {
    id: entry.id,
    order: entry.order,
    assignedNumber: entry.assignedNumber,
    originalNumber: entry.originalNumber,
    filename: entry.filename,
    extension: entry.extension ?? entry.expectedExtension,
    status: entry.status,
    attempts: entry.attempts,
    error: entry.error,
    errorCode: entry.errorCode,
    retryAfterMs: entry.retryAfterMs,
    dynamicWebpPreserved: Boolean(entry.dynamicWebpPreserved)
  };
}

function summarize(job) {
  const successful = job.entries.filter((entry) => entry.status === "downloaded");
  const failed = job.entries.filter((entry) => entry.status === "failed");
  const numbers = successful.map((entry) => entry.assignedNumber);
  const numberRange = numbers.length
    ? job.preserveGaps === true
      ? { start: job.startNumber, end: job.startNumber + job.entries.length - 1 }
      : { start: Math.min(...numbers), end: Math.max(...numbers) }
    : null;

  return {
    ok: true,
    jobId: job.id,
    directory: job.directory,
    startNumber: job.startNumber,
    total: job.entries.length,
    successCount: successful.length,
    failureCount: failed.length,
    numberRange,
    failures: failed.map(publicEntry),
    entries: job.entries.map(publicEntry),
    dynamicWebpPreservedCount: successful.filter((entry) => entry.dynamicWebpPreserved).length,
    preserveGaps: job.preserveGaps
  };
}

function resolveResponseExtension(response, item) {
  const contentType = response.headers.get("content-type") ?? "";
  const fromContentType = extensionFromContentType(contentType);
  if (fromContentType) return fromContentType;

  const normalizedType = contentType.split(";", 1)[0].trim().toLowerCase();
  if (normalizedType.startsWith("image/")) {
    throw new DownloadError(`不支持的图片格式：${normalizedType}`, "unsupported-format");
  }
  if (normalizedType && normalizedType !== "application/octet-stream") {
    throw new DownloadError(`响应不是图片：${normalizedType}`, "not-an-image");
  }

  const fallback = fallbackExtension(item);
  if (!fallback) throw new DownloadError("无法可靠判断图片格式", "unknown-format");
  return fallback;
}

class DownloadManager {
  constructor(options = {}) {
    this.fetch = options.fetchImpl ?? globalThis.fetch;
    this.fs = options.fs ?? fs;
    this.fsPromises = options.fsPromises ?? fsPromises;
    this.concurrency = options.concurrency ?? 4;
    this.maxAttempts = options.maxAttempts ?? 3;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.onProgress = options.onProgress ?? (() => {});
    this.webpConverter = options.webpConverter ?? createWebpConverter();
    this.resolveDownloadedExtension = options.resolveDownloadedExtension ?? null;
    this.detectActualExtension = options.detectActualExtension ?? null;
    this.resolveCached = options.resolveCached ?? null;
    this.stopOnRateLimit = Boolean(options.stopOnRateLimit);
    this.jobs = new Map();
    this.active = false;
  }

  emit(job, entry, state, extra = {}) {
    const completed = job.entries.filter((item) => ["downloaded", "failed"].includes(item.status)).length;
    this.onProgress({
      jobId: job.id,
      itemId: entry?.id ?? null,
      state,
      completed,
      total: job.entries.length,
      success: job.entries.filter((item) => item.status === "downloaded").length,
      failed: job.entries.filter((item) => item.status === "failed").length,
      number: entry?.assignedNumber ?? null,
      attempt: entry?.attempts ?? 0,
      ...extra
    });
  }

  async assertNoKnownConflicts(directory, plan) {
    const existingNames = await this.fsPromises.readdir(directory);
    const conflicts = findFilenameConflicts(plan, existingNames);
    if (conflicts.length) {
      throw new DownloadError("目标编号文件已经存在", "filename-conflict", { conflicts });
    }
  }

  async start({ directory, startNumber, items, webpSaveMode = "jpg", jobId = null }) {
    if (this.active) throw new DownloadError("已有下载正在进行", "download-active");
    if (!directory || !Array.isArray(items) || items.length === 0) {
      throw new DownloadError("缺少保存目录或待下载图片", "invalid-request");
    }
    this.active = true;
    try {
      const normalizedWebpSaveMode = webpSaveMode === "original" ? "original" : "jpg";
      const plan = createDownloadPlan(items, startNumber, { webpSaveMode: normalizedWebpSaveMode });
      await this.assertNoKnownConflicts(directory, plan);
      const job = {
        id: jobId || crypto.randomUUID(),
        directory,
        startNumber,
        webpSaveMode: normalizedWebpSaveMode,
        preserveGaps: null,
        entries: plan.map((entry) => ({
          ...entry,
          status: "waiting",
          attempts: 0,
          extension: null,
          error: null,
          path: null,
          dynamicWebpPreserved: false
        }))
      };
      this.jobs.clear();
      this.jobs.set(job.id, job);
      job.entries.forEach((entry) => this.emit(job, entry, "waiting"));
      await this.runEntries(job, job.entries);
      return summarize(job);
    } finally {
      this.active = false;
    }
  }

  async runEntries(job, entries) {
    let cursor = 0;
    const worker = async () => {
      while (cursor < entries.length) {
        const entry = entries[cursor];
        cursor += 1;
        await this.downloadWithRetries(job, entry);
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, entries.length) }, worker));
  }

  async downloadWithRetries(job, entry) {
    entry.error = null;
    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      entry.attempts = attempt;
      entry.status = attempt === 1 ? "downloading" : "retrying";
      this.emit(job, entry, entry.status);

      try {
        await this.downloadOnce(job, entry, attempt);
        entry.status = "downloaded";
        entry.error = null;
        this.emit(job, entry, "downloaded");
        return;
      } catch (error) {
        entry.error = safeDownloadError(error);
        entry.errorCode = error?.code || null;
        entry.retryAfterMs = error?.retryAfterMs ?? null;
        if (this.stopOnRateLimit && error?.code === "rate-limited") break;
        if (error?.code === "browser-verification") break;
        if (error?.code === "filename-conflict") break;
        // Retrying the same denied route does not establish permission or make
        // a failed safety decision safe. User/network changes require a retry.
        if (["dns-verification-failed", "proxy-route-unverified", "forbidden", "unsafe-url"].includes(error?.code)) break;
        if (attempt < this.maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, attempt * 250));
        }
      }
    }

    entry.status = "failed";
    this.emit(job, entry, "failed", { error: entry.error });
  }

  async downloadOnce(job, entry, attempt) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    let partPath = null;
    let convertedPartPath = null;

    try {
      const cached = this.resolveCached ? await this.resolveCached(entry) : null;
      let response;
      partPath = path.join(job.directory, `.tuxia-${job.id}-${entry.queueIndex}-${attempt}.part`);
      if (cached) {
        await this.fsPromises.copyFile(cached.file, partPath, this.fs.constants.COPYFILE_EXCL);
        const digest = crypto.createHash('sha256');
        for await (const chunk of this.fs.createReadStream(partPath)) digest.update(chunk);
        if (digest.digest('hex') !== cached.sha256) {
          await this.fsPromises.unlink(partPath).catch(() => {});
          partPath = null;
        }
      }
      if (!partPath) partPath = path.join(job.directory, `.tuxia-${job.id}-${entry.queueIndex}-${attempt}.part`);
      if (!cached || !(await this.fsPromises.stat(partPath).then(() => true, () => false))) {
      response = await this.fetch(entry.url, {
        redirect: "follow",
        signal: controller.signal,
        headers: {
          Accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,image/*;q=0.8,*/*;q=0.1",
          "User-Agent": "Tuxia/0.5",
          ...(entry.sourcePage ? { Referer: entry.sourcePage } : {})
        }
      });
      if (response.status === 429 && this.stopOnRateLimit) {
        const raw = response.headers.get("retry-after");
        const seconds = raw && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) * 1000 : null;
        const date = raw && seconds === null ? Date.parse(raw) : NaN;
        const delay = seconds !== null ? seconds : Number.isFinite(date) ? Math.max(0, date - Date.now()) : 60_000;
        throw new DownloadError("网站请求过于频繁，已暂停下载", "rate-limited", { retryAfterMs: Math.min(Math.max(delay, 1000), Number.MAX_SAFE_INTEGER - Date.now()) });
      }
      if (!response.ok) throw new DownloadError(`HTTP ${response.status}`, "http-error");
      if (!response.body) throw new DownloadError("服务器未返回图片内容", "empty-response");

      await pipeline(
        Readable.fromWeb(response.body),
        this.fs.createWriteStream(partPath, { flags: "wx" })
      );
      }

      let responseExtension = this.resolveDownloadedExtension || this.detectActualExtension ? null : resolveResponseExtension(response, entry);

      if (this.detectActualExtension) responseExtension = await this.detectActualExtension(partPath);

      let completedPartPath = partPath;
      let extension = this.resolveDownloadedExtension
        ? await this.resolveDownloadedExtension(partPath)
        : responseExtension;
      entry.dynamicWebpPreserved = false;
      if (responseExtension === "webp" && job.webpSaveMode === "jpg") {
        convertedPartPath = path.join(job.directory, `.tuxia-${job.id}-${entry.queueIndex}-${attempt}-converted.part`);
        const conversion = await this.webpConverter.convert(partPath, convertedPartPath);
        if (conversion.animated) {
          entry.dynamicWebpPreserved = true;
        } else {
          completedPartPath = convertedPartPath;
          extension = "jpg";
        }
      }

      const filename = `${formatNumber(entry.assignedNumber)}.${extension}`;
      const finalPath = path.join(job.directory, filename);
      if (this.resolveDownloadedExtension || this.detectActualExtension) await this.assertNoKnownConflicts(job.directory, [entry]);
      try {
        await this.fsPromises.access(finalPath);
        throw new DownloadError(`文件已存在：${filename}`, "filename-conflict");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }

      try {
        await this.fsPromises.link(completedPartPath, finalPath);
      } catch (error) {
        if (error.code === "EEXIST") {
          throw new DownloadError(`文件已存在：${filename}`, "filename-conflict");
        }
        if (!["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV"].includes(error.code)) throw error;
        try {
          await this.fsPromises.access(finalPath);
          throw new DownloadError(`文件已存在：${filename}`, "filename-conflict");
        } catch (accessError) {
          if (accessError.code !== "ENOENT") throw accessError;
        }
        await this.fsPromises.rename(completedPartPath, finalPath);
        if (completedPartPath === partPath) partPath = null;
        if (completedPartPath === convertedPartPath) convertedPartPath = null;
      }
      await this.fsPromises.unlink(completedPartPath).catch(() => {});
      if (completedPartPath === partPath) partPath = null;
      if (completedPartPath === convertedPartPath) convertedPartPath = null;

      entry.extension = extension;
      entry.filename = filename;
      entry.path = finalPath;
    } finally {
      clearTimeout(timeout);
      if (partPath) await this.fsPromises.unlink(partPath).catch(() => {});
      if (convertedPartPath) await this.fsPromises.unlink(convertedPartPath).catch(() => {});
    }
  }

  async retryFailures(jobId) {
    if (this.active) throw new DownloadError("已有下载正在进行", "download-active");
    const job = this.jobs.get(jobId);
    if (!job) throw new DownloadError("下载任务已经失效", "job-not-found");
    if (job.preserveGaps === false) {
      throw new DownloadError("连续编号完成后不能按原空号重试", "retry-not-available");
    }

    this.active = true;
    try {
      const failed = job.entries.filter((entry) => entry.status === "failed");
      failed.forEach((entry) => {
        entry.status = "waiting";
        entry.attempts = 0;
        entry.error = null;
      });
      await this.runEntries(job, failed);
      return summarize(job);
    } finally {
      this.active = false;
    }
  }

  async resolveFailures(jobId, preserveGaps) {
    const job = this.jobs.get(jobId);
    if (!job) throw new DownloadError("下载任务已经失效", "job-not-found");
    if (!job.entries.some((entry) => entry.status === "failed")) return summarize(job);

    job.preserveGaps = Boolean(preserveGaps);
    if (job.preserveGaps) return summarize(job);

    const compacted = compactSuccessfulNumbers(job.entries, job.startNumber);
    const successfulPairs = job.entries
      .map((entry, index) => ({ current: entry, next: compacted[index] }))
      .filter(({ current }) => current.status === "downloaded");
    const sourcePaths = new Set(successfulPairs.map(({ current }) => current.path.toLowerCase()));

    for (const { next } of successfulPairs) {
      const targetPath = path.join(job.directory, next.filename);
      try {
        await this.fsPromises.access(targetPath);
        if (!sourcePaths.has(targetPath.toLowerCase())) {
          throw new DownloadError(`连续编号目标已存在：${next.filename}`, "filename-conflict");
        }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }

    const staged = [];
    for (const [index, pair] of successfulPairs.entries()) {
      const temporaryPath = path.join(job.directory, `.tuxia-compact-${job.id}-${index}.part`);
      await this.fsPromises.rename(pair.current.path, temporaryPath);
      staged.push({ ...pair, temporaryPath });
    }

    for (const item of staged) {
      const targetPath = path.join(job.directory, item.next.filename);
      await this.fsPromises.rename(item.temporaryPath, targetPath);
      Object.assign(item.current, {
        assignedNumber: item.next.assignedNumber,
        filename: item.next.filename,
        path: targetPath
      });
    }

    return summarize(job);
  }
}

module.exports = {
  DownloadError,
  DownloadManager,
  resolveResponseExtension,
  summarize,
  safeDownloadError
};
