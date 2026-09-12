import { getImageCategory } from "./image-model.js";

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
