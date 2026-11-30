import './node-isolation-entry.cjs';
import test from "node:test";
import assert from "node:assert/strict";
import { createImageEntry, IMAGE_STATUS, ORIGINAL_CONFIDENCE } from "../src/renderer/image-model.js";

test("创建统一图片条目并填充第一阶段默认字段", () => {
  const item = createImageEntry({
    id: "image-1",
    url: "https://example.com/photo.webp",
    sourcePage: null,
    alt: "示例图片",
    order: 3
  });

  assert.deepEqual(item, {
    id: "image-1",
    url: "https://example.com/photo.webp",
    sourcePage: null,
    candidates: [{
      url: "https://example.com/photo.webp",
      sourceType: "src",
      declaredWidth: null,
      declaredHeight: null,
      density: null,
      actualWidth: null,
      actualHeight: null,
      format: "WEBP",
      confidence: "page-declared",
      probeStatus: "pending",
      byteLength: null
    }],
    width: null,
    height: null,
    format: "WEBP",
    selected: true,
    order: 3,
    originalConfidence: ORIGINAL_CONFIDENCE.UNKNOWN,
    mayNotBeOriginal: true,
    isSmall: false,
    status: IMAGE_STATUS.IDLE,
    error: null,
    alt: "示例图片"
  });
});
