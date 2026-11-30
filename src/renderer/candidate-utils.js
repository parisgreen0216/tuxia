import { ORIGINAL_CONFIDENCE } from "./image-model.js";
import { getFormatFromUrl, toAbsoluteUrl } from "./url-utils.js";

export const SMALL_IMAGE_MAX_LONG_EDGE = 800;

const SOURCE_PRIORITY = Object.freeze({
  "detail-image": 65,
  "anchor-image": 60,
  "picture-source": 50,
  srcset: 45,
  "data-srcset": 44,
  "data-original": 35,
  "data-full": 36,
  "data-lazy-src": 30,
  "data-src": 25,
  src: 20,
  meta: 10,
  background: 10
});

export function parseSrcset(value, sourceType = "srcset") {
  return String(value ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const [url, descriptor = ""] = part.split(/\s+/, 2);
      const widthMatch = descriptor.match(/^(\d+)w$/i);
      const densityMatch = descriptor.match(/^(\d*\.?\d+)x$/i);
      return {
        url,
        sourceType,
        declaredWidth: widthMatch ? Number(widthMatch[1]) : null,
        declaredHeight: null,
        density: densityMatch ? Number(densityMatch[1]) : null
      };
    });
}

export function createCandidate(input, baseUrl) {
  const url = toAbsoluteUrl(input?.url, baseUrl);
  if (!url) return null;
  return {
    url,
    sourceType: input.sourceType ?? "src",
    declaredWidth: Number.isFinite(input.declaredWidth) ? input.declaredWidth : null,
    declaredHeight: Number.isFinite(input.declaredHeight) ? input.declaredHeight : null,
    density: Number.isFinite(input.density) ? input.density : null,
    actualWidth: Number.isFinite(input.actualWidth) ? input.actualWidth : null,
    actualHeight: Number.isFinite(input.actualHeight) ? input.actualHeight : null,
    format: input.format ?? getFormatFromUrl(url),
    confidence: input.confidence ?? (input.sourceType === "anchor-image" ? "explicit-link" : "page-declared"),
    probeStatus: input.probeStatus ?? "pending",
    byteLength: Number.isFinite(input.byteLength) ? input.byteLength : null
  };
}

function mergeCandidate(left, right) {
  const rightPriority = SOURCE_PRIORITY[right.sourceType] ?? 0;
  const leftPriority = SOURCE_PRIORITY[left.sourceType] ?? 0;
  return {
    ...left,
    ...right,
    sourceType: rightPriority > leftPriority ? right.sourceType : left.sourceType,
    declaredWidth: Math.max(left.declaredWidth ?? 0, right.declaredWidth ?? 0) || null,
    declaredHeight: Math.max(left.declaredHeight ?? 0, right.declaredHeight ?? 0) || null,
    density: Math.max(left.density ?? 0, right.density ?? 0) || null,
    actualWidth: Math.max(left.actualWidth ?? 0, right.actualWidth ?? 0) || null,
    actualHeight: Math.max(left.actualHeight ?? 0, right.actualHeight ?? 0) || null
  };
}

export function deduplicateCandidates(candidates) {
  const byUrl = new Map();
  for (const candidate of candidates.filter(Boolean)) {
    const existing = byUrl.get(candidate.url);
    byUrl.set(candidate.url, existing ? mergeCandidate(existing, candidate) : candidate);
  }
  return [...byUrl.values()];
}

function candidateScore(candidate) {
  if (candidate.probeStatus === "failed") return [-1, 0, 0];
  const actualArea = (candidate.actualWidth ?? 0) * (candidate.actualHeight ?? 0);
  const declaredArea = candidate.declaredWidth
    ? candidate.declaredWidth * (candidate.declaredHeight ?? candidate.declaredWidth)
    : 0;
  const densityQuality = candidate.density ? candidate.density * candidate.density * 1_000_000 : 0;
  return [
    actualArea || declaredArea || densityQuality,
    actualArea > 0 ? 1 : 0,
    SOURCE_PRIORITY[candidate.sourceType] ?? 0
  ];
}

function compareScores(left, right) {
  const leftScore = candidateScore(left);
  const rightScore = candidateScore(right);
  for (let index = 0; index < leftScore.length; index += 1) {
    if (leftScore[index] !== rightScore[index]) return leftScore[index] - rightScore[index];
  }
  return 0;
}

export function selectBestCandidate(candidates) {
  return deduplicateCandidates(candidates).reduce((best, candidate) => (
    !best || compareScores(candidate, best) > 0 ? candidate : best
  ), null);
}

export function resolveEntryCandidates(entry) {
  entry.candidates = deduplicateCandidates(entry.candidates);
  const best = selectBestCandidate(entry.candidates);
  if (!best) return entry;

  entry.url = best.url;
  entry.width = best.actualWidth;
  entry.height = best.actualHeight;
  entry.format = best.format && best.format !== "OTHER" ? best.format : getFormatFromUrl(best.url);
  entry.isSmall = Number.isFinite(entry.width) && Number.isFinite(entry.height)
    ? Math.max(entry.width, entry.height) < SMALL_IMAGE_MAX_LONG_EDGE
    : false;

  const measured = entry.candidates.filter((candidate) => candidate.actualWidth && candidate.actualHeight);
  const bestArea = (best.actualWidth ?? 0) * (best.actualHeight ?? 0);
  const otherMaximum = Math.max(0, ...measured.filter((candidate) => candidate.url !== best.url)
    .map((candidate) => candidate.actualWidth * candidate.actualHeight));
  const declaredWidths = entry.candidates.map((candidate) => candidate.declaredWidth ?? 0).filter(Boolean);
  const clearlyLargestDeclared = declaredWidths.length > 1
    && (best.declaredWidth ?? 0) === Math.max(...declaredWidths)
    && (best.declaredWidth ?? 0) > Math.min(...declaredWidths);

  if (best.sourceType === "anchor-image" && best.probeStatus === "resolved") {
    entry.originalConfidence = ORIGINAL_CONFIDENCE.CONFIRMED;
  } else if ((bestArea > otherMaximum && measured.length > 1) || clearlyLargestDeclared || (best.density ?? 0) > 1) {
    entry.originalConfidence = ORIGINAL_CONFIDENCE.LIKELY;
  } else {
    entry.originalConfidence = ORIGINAL_CONFIDENCE.UNKNOWN;
  }
  entry.mayNotBeOriginal = entry.originalConfidence === ORIGINAL_CONFIDENCE.UNKNOWN;
  return entry;
}

export function applyCandidateProbe(entry, result) {
  const candidate = entry.candidates.find((item) => item.url === result.url);
  if (!candidate) return entry;
  Object.assign(candidate, result.ok ? {
    actualWidth: result.width,
    actualHeight: result.height,
    format: String(result.format || candidate.format || "OTHER").toUpperCase(),
    byteLength: result.byteLength ?? null,
    probeStatus: "resolved"
  } : {
    probeStatus: "failed"
  });
  return resolveEntryCandidates(entry);
}
