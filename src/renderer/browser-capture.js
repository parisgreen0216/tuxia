import { applyCandidateProbe, createCandidate, deduplicateCandidates } from "./candidate-utils.js";
import { createImageEntry } from "./image-model.js";

let nextCaptureId = 0;

function captureId() {
  nextCaptureId += 1;
  return `browser-capture-${Date.now().toString(36)}-${nextCaptureId.toString(36)}`;
}

function normalizeCaptureUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export class BrowserCaptureQueue {
  constructor() {
    this.items = [];
  }

  clear() {
    this.items = [];
  }

  getAll() {
    return [...this.items].sort((left, right) => left.order - right.order);
  }

  getById(id) {
    return this.items.find((item) => item.id === id) ?? null;
  }

  toggle(context) {
    const srcURL = normalizeCaptureUrl(context?.srcURL);
    if (!srcURL) return { action: "ignored", item: null };
    const captureKey = srcURL;
    const existingIndex = this.items.findIndex((item) => item.captureKey === captureKey);
    if (existingIndex >= 0) {
      const [removed] = this.items.splice(existingIndex, 1);
      this.recalculateOrder();
      return { action: "removed", item: removed };
    }

    const linkURL = normalizeCaptureUrl(context?.linkURL);
    const candidates = deduplicateCandidates([
      createCandidate({ url: srcURL, sourceType: "src", confidence: "browser-context" }, context.pageURL || srcURL),
      linkURL && linkURL !== srcURL
        ? createCandidate({ url: linkURL, sourceType: "anchor-image", confidence: "explicit-link" }, context.pageURL || srcURL)
        : null
    ]);
    const item = createImageEntry({
      id: captureId(),
      url: srcURL,
      candidates,
      order: this.items.length,
      selected: true,
      originalConfidence: "unknown",
      mayNotBeOriginal: true,
      status: "probing",
      alt: context.altText || "浏览器采集图片"
    });
    Object.assign(item, {
      captureKey,
      sourcePage: normalizeCaptureUrl(context.pageURL) || normalizeCaptureUrl(context.frameURL),
      capturedAt: Date.now()
    });
    this.items.push(item);
    return { action: "added", item };
  }

  recalculateOrder() {
    this.items.forEach((item, index) => { item.order = index; });
  }

  pendingUrls() {
    return [...new Set(this.items.flatMap((item) => item.candidates
      .filter((candidate) => candidate.probeStatus === "pending")
      .map((candidate) => candidate.url)))];
  }

  markProbing(urls) {
    const targets = new Set(urls);
    this.items.forEach((item) => item.candidates.forEach((candidate) => {
      if (targets.has(candidate.url) && candidate.probeStatus === "pending") candidate.probeStatus = "probing";
    }));
  }

  applyProbe(result) {
    const updated = [];
    for (const item of this.items) {
      if (!item.candidates.some((candidate) => candidate.url === result.url)) continue;
      applyCandidateProbe(item, result);
      item.status = item.candidates.some((candidate) => ["pending", "probing"].includes(candidate.probeStatus)) ? "probing" : "ready";
      updated.push(item);
    }
    return updated;
  }

  failProbes(urls) {
    const targets = new Set(urls);
    for (const item of this.items) {
      item.candidates.forEach((candidate) => {
        if (targets.has(candidate.url) && candidate.probeStatus === "probing") candidate.probeStatus = "failed";
      });
      if (!item.candidates.some((candidate) => ["pending", "probing"].includes(candidate.probeStatus))) item.status = "ready";
    }
  }
}

export class BrowserCaptureResolver {
  constructor(queue, probeBatch, onUpdate = () => {}) {
    this.queue = queue;
    this.probeBatch = probeBatch;
    this.onUpdate = onUpdate;
    this.activeRun = null;
    this.requestCounter = 0;
  }

  schedule() {
    if (!this.activeRun) {
      this.activeRun = Promise.resolve().then(() => this.run()).finally(() => { this.activeRun = null; });
    }
    return this.activeRun;
  }

  async run() {
    while (true) {
      const urls = this.queue.pendingUrls();
      if (!urls.length) return;
      this.queue.markProbing(urls);
      this.onUpdate();
      try {
        this.requestCounter += 1;
        const result = await this.probeBatch(urls, `browser-probe-${this.requestCounter}`);
        if (!result?.ok) throw new Error("图片候选解析失败");
        result.results.forEach((item) => this.queue.applyProbe(item));
      } catch {
        this.queue.failProbes(urls);
      }
      this.onUpdate();
    }
  }

  async flush() {
    while (this.activeRun || this.queue.pendingUrls().length) {
      if (!this.activeRun) this.schedule();
      await this.activeRun;
    }
  }
}
