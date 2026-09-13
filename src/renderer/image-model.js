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
    return {
      url: candidate, sourceType: "src", declaredWidth: null, declaredHeight: null,
      density: null, actualWidth: null, actualHeight: null, format: getFormatFromUrl(candidate),
      confidence: "page-declared", probeStatus: "pending", byteLength: null
    };
  }

  return {
    url: candidate.url,
    sourceType: candidate.sourceType ?? "src",
    declaredWidth: candidate.declaredWidth ?? candidate.width ?? null,
    declaredHeight: candidate.declaredHeight ?? candidate.height ?? null,
    density: candidate.density ?? null,
    actualWidth: candidate.actualWidth ?? null,
    actualHeight: candidate.actualHeight ?? null,
    format: candidate.format ?? getFormatFromUrl(candidate.url),
    confidence: candidate.confidence ?? "page-declared",
    probeStatus: candidate.probeStatus ?? "pending",
    byteLength: candidate.byteLength ?? null
  };
}

export function createImageEntry(input) {
  if (!input?.url) throw new Error("图片条目必须包含 URL");

  const candidates = input.candidates?.length
    ? input.candidates.map(normalizeCandidate)
    : [normalizeCandidate({ url: input.url })];

  return {
    id: input.id ?? createImageId(),
    url: input.url,
    sourcePage: input.sourcePage ?? null,
    candidates,
    width: input.width ?? null,
    height: input.height ?? null,
    format: input.format ?? getFormatFromUrl(input.url),
    selected: input.selected ?? true,
    order: Number.isFinite(input.order) ? input.order : 0,
    originalConfidence: input.originalConfidence ?? ORIGINAL_CONFIDENCE.UNKNOWN,
    mayNotBeOriginal: input.mayNotBeOriginal ?? true,
    isSmall: input.isSmall ?? false,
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
