import { getFormatFromUrl } from "./url-utils.js";

export const IMAGE_STATUS = Object.freeze({
  IDLE: "idle",
  WAITING: "waiting",
  DOWNLOADING: "downloading",
  RETRYING: "retrying",
  DOWNLOADED: "downloaded",
  FAILED: "failed"
});

export const ORIGINAL_CONFIDENCE = Object.freeze({
  UNKNOWN: "unknown",
  LIKELY: "likely",
  CONFIRMED: "confirmed"
});

let nextImageId = 0;

function createImageId() {
  nextImageId += 1;
  return `image-${Date.now().toString(36)}-${nextImageId.toString(36)}`;
}
function normalizeCandidate(candidate) {
  if (typeof candidate === "string") {
    return { url: candidate, width: null, height: null };
  }

  return {
    url: candidate.url,
    width: candidate.width ?? null,
    height: candidate.height ?? null
  };
}

export function createImageEntry(input) {
  if (!input?.url) throw new Error("图片条目必须包含 URL");

  const candidates = input.candidates?.length
    ? input.candidates.map(normalizeCandidate)
    : [{ url: input.url, width: null, height: null }];

  return {
    id: input.id ?? createImageId(),
    url: input.url,
    candidates,
    width: input.width ?? null,
    height: input.height ?? null,
    format: input.format ?? getFormatFromUrl(input.url),
    selected: input.selected ?? true,
    order: Number.isFinite(input.order) ? input.order : 0,
    originalConfidence: input.originalConfidence ?? ORIGINAL_CONFIDENCE.UNKNOWN,
    mayNotBeOriginal: input.mayNotBeOriginal ?? true,
    status: input.status ?? IMAGE_STATUS.IDLE,
    error: input.error ?? null,
    alt: input.alt ?? ""
  };
}

export function getImageCategory(item) {
  return /logo|brand|favicon|icon/i.test(`${item.alt} ${item.url}`)
    ? "图标 / Logo"
    : "内容图片";
}
