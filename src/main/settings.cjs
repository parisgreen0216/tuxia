const path = require("node:path");
const fs = require("node:fs/promises");

const THUMBNAIL_SIZES = new Set(["small", "medium", "large"]);
const WEBP_SAVE_MODES = new Set(["original", "jpg"]);
const DEFAULT_SCROLL_SETTINGS = Object.freeze({ maxSteps: 500, stepDelayMs: 600, stableRounds: 8 });

function normalizeThumbnailSize(value) {
  return THUMBNAIL_SIZES.has(value) ? value : "small";
}

function normalizeWebpSaveMode(value) {
  return WEBP_SAVE_MODES.has(value) ? value : "jpg";
}

function normalizeReaderWidth(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(1400, Math.max(500, Math.round(number / 50) * 50)) : 900;
}

function normalizeInteger(value, fallback, minimum, maximum) {
  const number = Math.round(Number(value));
  return Number.isFinite(number) ? Math.min(maximum, Math.max(minimum, number)) : fallback;
}

function normalizeScrollSettings(value = {}) {
  return {
    maxSteps: normalizeInteger(value.maxSteps, DEFAULT_SCROLL_SETTINGS.maxSteps, 50, 5000),
    stepDelayMs: normalizeInteger(value.stepDelayMs, DEFAULT_SCROLL_SETTINGS.stepDelayMs, 100, 5000),
    stableRounds: normalizeInteger(value.stableRounds, DEFAULT_SCROLL_SETTINGS.stableRounds, 2, 50)
  };
}

function createSettingsStore(userDataDirectory, fsPromises = fs) {
  const settingsPath = path.join(userDataDirectory, "settings.json");

  function emptySettings() {
    return { lastDownloadDirectory: null, hasChosenDownloadDirectory: false, thumbnailSize: "small", scrollSettings: normalizeScrollSettings(), webpSaveMode: "jpg", readerWidth: 900 };
  }

  async function read() {
    try {
      const value = JSON.parse(await fsPromises.readFile(settingsPath, "utf8"));
      const hasChosenDownloadDirectory = value.hasChosenDownloadDirectory === true
        && typeof value.lastDownloadDirectory === "string"
        && value.lastDownloadDirectory.trim().length > 0;
      return {
        lastDownloadDirectory: hasChosenDownloadDirectory ? value.lastDownloadDirectory : null,
        hasChosenDownloadDirectory,
        thumbnailSize: normalizeThumbnailSize(value.thumbnailSize),
        scrollSettings: normalizeScrollSettings(value.scrollSettings),
        webpSaveMode: normalizeWebpSaveMode(value.webpSaveMode),
        readerWidth: normalizeReaderWidth(value.readerWidth)
      };
    } catch (error) {
      if (error.code === "ENOENT" || error.name === "SyntaxError") {
        return emptySettings();
      }
      throw error;
    }
  }

  async function write(value) {
    await fsPromises.mkdir(userDataDirectory, { recursive: true });
    await fsPromises.writeFile(settingsPath, JSON.stringify(value, null, 2), "utf8");
  }

  return { read, write, settingsPath };
}

module.exports = { DEFAULT_SCROLL_SETTINGS, createSettingsStore, normalizeScrollSettings, normalizeThumbnailSize, normalizeWebpSaveMode, normalizeReaderWidth };
