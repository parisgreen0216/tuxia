import { getImageCategory } from "./image-model.js";

const $ = (selector) => document.querySelector(selector);

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;"
}[char]));

export function createUI(queue) {
  const elements = {
    hero: $("#hero"),
    results: $("#results"),
    loading: $("#loading"),
    url: $("#urlInput"),
    start: $("#startBtn"),
    back: $("#backBtn"),
    download: $("#downloadBtn"),
    grid: $("#imageGrid"),
    title: $("#pageTitle"),
    stats: $("#statsText"),
    hint: $("#loadingHint"),
    chips: $("#formatChips")
  };

  let mode = "format";
  let format = "all";
  let handlers = {};

  function renderFormats() {
    const formats = [...new Set(queue.getAll().map((item) => item.format))].sort();
    elements.chips.innerHTML = [
      `<button class="chip ${format === "all" ? "active" : ""}" data-format="all">全部</button>`,
      ...formats.map((item) => `<button class="chip ${format === item ? "active" : ""}" data-format="${escapeHtml(item)}">${escapeHtml(item)}</button>`)
    ].join("");

    elements.chips.querySelectorAll(".chip").forEach((button) => {
      button.addEventListener("click", () => {
        format = button.dataset.format;
        render();
      });
    });
  }

  function render() {
    renderFormats();
    const visible = queue.filter({ format, mode });

    elements.stats.textContent = `共 ${queue.getAll().length} 张图片 · 当前显示 ${visible.length} 张`;
    elements.grid.innerHTML = visible.length
      ? visible.map((item) => `
        <article class="card">
          <img class="thumb" loading="lazy" src="${escapeHtml(item.url)}" alt="${escapeHtml(item.alt || "网页图片")}">
          <div class="card-body">
            <input class="card-select" type="checkbox" data-id="${escapeHtml(item.id)}" ${item.selected ? "checked" : ""}>
            <div class="card-name" title="${escapeHtml(item.url)}">${escapeHtml(item.alt || item.url.split("/").pop() || "网页图片")}</div>
            <div class="card-meta"><span>${escapeHtml(item.format)}</span><span>${escapeHtml(getImageCategory(item))}</span></div>
          </div>
        </article>`).join("")
      : `<div class="empty">没有符合条件的图片</div>`;

    elements.grid.querySelectorAll(".thumb").forEach((image) => {
      image.addEventListener("error", () => { image.classList.add("load-error"); });
    });

    elements.grid.querySelectorAll(".card-select").forEach((checkbox) => {
      checkbox.addEventListener("change", () => {
        queue.setSelected(checkbox.dataset.id, checkbox.checked);
        elements.download.disabled = !queue.hasSelected();
      });
    });

    elements.download.disabled = !queue.hasSelected();
  }

  function resetFilters() {
    mode = "format";
    format = "all";
    document.querySelectorAll(".tab").forEach((item) => {
      item.classList.toggle("active", item.dataset.mode === "format");
    });
  }

  function showHero() {
    elements.results.classList.add("hidden");
    elements.loading.classList.add("hidden");
    elements.hero.classList.remove("hidden");
  }

  function showLoading() {
    elements.hero.classList.add("hidden");
    elements.results.classList.add("hidden");
    elements.loading.classList.remove("hidden");
    elements.hint.textContent = "正在读取网页内容";
  }

  function showResults() {
    elements.hero.classList.add("hidden");
    elements.loading.classList.add("hidden");
    elements.results.classList.remove("hidden");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function bind(nextHandlers) {
    handlers = nextHandlers;

    elements.start.addEventListener("click", () => handlers.onStart(elements.url.value));
    elements.url.addEventListener("keydown", (event) => {
      if (event.key === "Enter") handlers.onStart(elements.url.value);
    });
    elements.back.addEventListener("click", showHero);
    elements.download.addEventListener("click", () => handlers.onDownload(queue.getSelected()));

    document.querySelectorAll(".example-btn").forEach((button) => {
      button.addEventListener("click", () => {
        elements.url.value = button.dataset.url;
        handlers.onStart(elements.url.value);
      });
    });

    document.querySelectorAll(".tab").forEach((button) => {
      button.addEventListener("click", () => {
        document.querySelectorAll(".tab").forEach((item) => item.classList.remove("active"));
        button.classList.add("active");
        mode = button.dataset.mode;
        render();
      });
    });
  }

  return {
    bind,
    render,
    resetFilters,
    showHero,
    showLoading,
    showResults,
    setTitle: (title) => { elements.title.textContent = title; },
    showError: (message) => window.alert(message)
  };
}
