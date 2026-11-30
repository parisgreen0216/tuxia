const path = require("node:path");

const EXTENSION_ALIASES = Object.freeze({
  jpeg: "jpg",
  jpg: "jpg",
  png: "png",
  webp: "webp",
  gif: "gif",
  bmp: "bmp",
  tif: "tif",
  tiff: "tiff",
  avif: "avif",
  svg: "svg",
  ico: "ico"
});

const CONTENT_TYPE_EXTENSIONS = Object.freeze({
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/x-icon": "ico",
  "image/vnd.microsoft.icon": "ico"
});

function normalizeExtension(value) {
  const extension = String(value ?? "").trim().toLowerCase().replace(/^\./, "");
  return EXTENSION_ALIASES[extension] ?? null;
}

function extensionFromContentType(value) {
  const contentType = String(value ?? "").split(";", 1)[0].trim().toLowerCase();
  return CONTENT_TYPE_EXTENSIONS[contentType] ?? null;
}

function extensionFromUrl(value) {
  try {
    return normalizeExtension(path.extname(new URL(value).pathname));
  } catch {
    return null;
  }
}

function fallbackExtension(item) {
  return normalizeExtension(item?.format) ?? extensionFromUrl(item?.url);
}

function formatNumber(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error("起始编号必须是大于 0 的整数");
  return String(value).padStart(3, "0");
}

function inspectDirectoryEntries(entries) {
  let maximumNumber = 0;
  const numberedFiles = [];
  const nonstandardFiles = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (/^\.tuxia-gallery-task(?:-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})?\.json$/i.test(entry.name)) continue;

    const extension = normalizeExtension(path.extname(entry.name));
    const stem = path.basename(entry.name, path.extname(entry.name));

    if (extension && /^\d+$/.test(stem)) {
      const number = Number(stem);
      if (Number.isSafeInteger(number)) {
        maximumNumber = Math.max(maximumNumber, number);
        numberedFiles.push(entry.name);
        continue;
      }
    }

    nonstandardFiles.push(entry.name);
  }

  return {
    maximumNumber,
    nextNumber: Math.max(1, maximumNumber + 1),
    numberedFiles,
    nonstandardFiles,
    hasNonstandardFiles: nonstandardFiles.length > 0
  };
}

async function inspectDirectory(directory, fsPromises = require("node:fs/promises")) {
  const entries = await fsPromises.readdir(directory, { withFileTypes: true });
  return { directory, ...inspectDirectoryEntries(entries) };
}

function createDownloadPlan(items, startNumber, options = {}) {
  formatNumber(startNumber);
  const webpSaveMode = options.webpSaveMode === "original" ? "original" : "jpg";
  return [...items]
    .sort((left, right) => left.order - right.order)
    .map((item, queueIndex) => {
      const assignedNumber = startNumber + queueIndex;
      const sourceExtension = fallbackExtension(item);
      const expectedExtension = sourceExtension === "webp" && webpSaveMode === "jpg" ? "jpg" : sourceExtension;
      return {
        id: item.id,
        url: item.url,
        sourcePage: item.sourcePage ?? null,
        order: item.order,
        queueIndex,
        assignedNumber,
        originalNumber: assignedNumber,
        sourceExtension,
        expectedExtension,
        filename: expectedExtension ? `${formatNumber(assignedNumber)}.${expectedExtension}` : null
      };
    });
}

function findFilenameConflicts(plan, existingNames) {
  const assignedNumbers = new Set(plan.map((item) => item.assignedNumber));
  return [...existingNames].filter((name) => {
    const extension = normalizeExtension(path.extname(name));
    const stem = path.basename(name, path.extname(name));
    return extension && /^\d+$/.test(stem) && assignedNumbers.has(Number(stem));
  });
}

function compactSuccessfulNumbers(entries, startNumber) {
  let nextNumber = startNumber;
  return entries.map((entry) => {
    if (entry.status !== "downloaded") return { ...entry };
    const assignedNumber = nextNumber;
    nextNumber += 1;
    return {
      ...entry,
      assignedNumber,
      filename: `${formatNumber(assignedNumber)}.${entry.extension}`
    };
  });
}

module.exports = {
  compactSuccessfulNumbers,
  createDownloadPlan,
  extensionFromContentType,
  fallbackExtension,
  findFilenameConflicts,
  formatNumber,
  inspectDirectory,
  inspectDirectoryEntries,
  normalizeExtension
};
