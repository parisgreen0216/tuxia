import { getImageCategory } from "./image-model.js";
import { applyCandidateProbe } from "./candidate-utils.js";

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

  hasSelected() {
    return this.items.some((item) => item.selected);
  }

  getSelected() {
    return this.getAll().filter((item) => item.selected);
  }

  filter({ format = "all", mode = "format" } = {}) {
    return this.getAll().filter((item) => {
      if (format !== "all" && item.format !== format) return false;
      if (mode === "type" && getImageCategory(item) !== "图标 / Logo") return false;
      return true;
    });
  }
}
