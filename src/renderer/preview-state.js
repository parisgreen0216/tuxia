export const MIN_PREVIEW_SCALE = 0.25;
export const MAX_PREVIEW_SCALE = 6;

const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

export class PreviewState {
  constructor(queue) {
    this.queue = queue;
    this.currentId = null;
    this.scale = 1;
  }

  get isOpen() {
    return this.currentId !== null;
  }

  open(id) {
    if (!this.queue.getById(id)) return null;
    this.currentId = id;
    this.scale = 1;
    return this.current();
  }

  close() {
    this.currentId = null;
    this.scale = 1;
  }

  current() {
    return this.currentId ? this.queue.getById(this.currentId) : null;
  }

  position() {
    const items = this.queue.getAll();
    const index = items.findIndex((item) => item.id === this.currentId);
    return { index, total: items.length };
  }

  move(offset) {
    const items = this.queue.getAll();
    const currentIndex = items.findIndex((item) => item.id === this.currentId);
    const nextIndex = currentIndex + offset;
    if (currentIndex < 0 || nextIndex < 0 || nextIndex >= items.length) return null;
    this.currentId = items[nextIndex].id;
    this.scale = 1;
    return items[nextIndex];
  }

  previous() { return this.move(-1); }
  next() { return this.move(1); }

  setSelected(selected) {
    if (!this.currentId) return null;
    return this.queue.setSelected(this.currentId, selected);
  }

  zoom(direction) {
    const factor = direction > 0 ? 1.2 : 1 / 1.2;
    this.scale = clamp(this.scale * factor, MIN_PREVIEW_SCALE, MAX_PREVIEW_SCALE);
    return this.scale;
  }

  handleKey(key) {
    if (key === "Escape") {
      this.close();
      return "close";
    }
    if (key === "ArrowLeft") return this.previous() ? "previous" : null;
    if (key === "ArrowRight") return this.next() ? "next" : null;
    return null;
  }
}
