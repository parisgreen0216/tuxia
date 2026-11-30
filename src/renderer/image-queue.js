import { getImageCategory } from "./image-model.js";
import { applyCandidateProbe } from "./candidate-utils.js";

export function pixelClassification(item, minWidth, minHeight) {
  if (item.detailUnresolved) return 'unknown';
  const source = item.candidates?.find(candidate => candidate.url === item.url && candidate.probeStatus === 'resolved');
  if (!source || !Number.isFinite(source.actualWidth) || !Number.isFinite(source.actualHeight) || source.actualWidth <= 0 || source.actualHeight <= 0) return 'unknown';
  return source.actualWidth >= minWidth && source.actualHeight >= minHeight ? 'matched' : 'filtered';
}

export class ImageQueue {
  constructor(entries = []) {
    this.items = [];
    this.replace(entries);
  }

  replace(entries) {
    this.items = entries.map((entry, index) => ({
      ...entry,
      order: Number.isFinite(entry.order) ? entry.order : index
    }));
  }

  getAll() {
    return [...this.items].sort((left, right) => left.order - right.order);
  }

  getById(id) {
    return this.items.find((item) => item.id === id) ?? null;
  }

  setSelected(id, selected) {
    const item = this.getById(id);
    if (item) item.selected = Boolean(selected);
    if (item) this.onManualSelect?.(item);
    return item;
  }

  setStatus(id, status, error = null) {
    const item = this.getById(id);
    if (item) {
      item.status = status;
      item.error = error;
    }
    return item;
  }

  applyProbeResult(result) {
    const updated = [];
    for (const item of this.items) {
      if (item.candidates.some((candidate) => candidate.url === result.url)) {
        applyCandidateProbe(item, result);
        updated.push(item);
      }
    }
    return updated;
  }

  getCandidateUrls() {
    return [...new Set(this.items.flatMap((item) => item.candidates.map((candidate) => candidate.url)))];
  }

  getCandidateRequests() {
    const requests = new Map();
    for (const item of this.getAll()) {
      for (const candidate of item.candidates) {
        if (candidate.probeStatus !== "pending") continue;
        if (!requests.has(candidate.url)) {
          requests.set(candidate.url, { url: candidate.url, sourcePage: item.sourcePage ?? null });
        }
      }
    }
    return [...requests.values()];
  }

  hasSelected() {
    return this.items.some((item) => item.selected);
  }

  getSelected() {
    return this.getAll().filter((item) => item.selected);
  }

  moveById(sourceId, targetId, placement = "before") {
    if (sourceId === targetId) return false;
    const ordered = this.getAll();
    const sourceIndex = ordered.findIndex((item) => item.id === sourceId);
    if (sourceIndex < 0) return false;

    const [source] = ordered.splice(sourceIndex, 1);
    const targetIndex = ordered.findIndex((item) => item.id === targetId);
    if (targetIndex < 0) return false;
    const insertionIndex = targetIndex + (placement === "after" ? 1 : 0);
    ordered.splice(insertionIndex, 0, source);
    ordered.forEach((item, index) => { item.order = index; });
    this.items = ordered;
    return true;
  }

  filter({ format = "all", mode = "format" } = {}) {
    return this.getAll().filter((item) => {
      if (format !== "all" && item.format !== format) return false;
      if (mode === "type" && getImageCategory(item) !== "图标 / Logo") return false;
      return true;
    });
  }
}
