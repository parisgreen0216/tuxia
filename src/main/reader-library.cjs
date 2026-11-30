const fs = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");

const IMAGE_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp"]);
const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });

function isImage(name) { return IMAGE_EXTENSIONS.has(path.extname(name).toLowerCase()); }
function imageOrder(a, b) {
  const number = (name) => /^\d+$/.test(path.parse(name).name) ? Number(path.parse(name).name) : null;
  const aNumber = number(a); const bNumber = number(b);
  if (aNumber !== null && bNumber !== null && aNumber !== bNumber) return aNumber - bNumber;
  if (aNumber !== null && bNumber === null) return -1;
  if (aNumber === null && bNumber !== null) return 1;
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
function chapterOrder(a, b) {
  const final = (name) => /(?:最终|最終|完结|完結|final)/i.test(name);
  if (final(a) !== final(b)) return final(a) ? 1 : -1;
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}
function within(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}
async function imageNames(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  return entries.filter((entry) => entry.isFile() && isImage(entry.name)).map((entry) => entry.name).sort(imageOrder);
}
async function scanLibrary(selectedDirectory, { includeEmptyNames = new Set() } = {}) {
  const root = await fs.realpath(selectedDirectory);
  const rootStat = await fs.stat(root);
  if (!rootStat.isDirectory()) throw new Error("请选择漫画文件夹");
  const entries = await fs.readdir(root, { withFileTypes: true });
  const chapters = [];
  const warnings = [];
  for (const entry of entries.filter((item) => item.isDirectory() && !item.name.startsWith(".tuxia-")).sort((a, b) => chapterOrder(a.name, b.name))) {
    const directory = path.join(root, entry.name);
    const names = await imageNames(directory);
    if (names.length || includeEmptyNames.has(entry.name)) chapters.push({ name: entry.name, directory, pageCount: names.length });
    else warnings.push(`空章节或没有支持的图片：${entry.name}`);
  }
  const rootImages = await imageNames(root);
  if (!chapters.length && rootImages.length) chapters.push({ name: path.basename(root), directory: root, pageCount: rootImages.length });
  if (!chapters.length) throw new Error("所选文件夹没有可阅读的 JPG、PNG 或 WebP 图片；空章节不会显示");
  if (chapters.length > 1 && rootImages.length) warnings.push(`根目录还有 ${rootImages.length} 张图片，章节模式下未纳入阅读`);
  const numbered = chapters.map((chapter) => Number(/^第0*(\d+)(?:話|话|章|回)/.exec(chapter.name)?.[1])).filter(Number.isInteger);
  if (numbered.length > 1) {
    const present = new Set(numbered);
    const missing = [];
    for (let number = Math.min(...numbered); number <= Math.max(...numbered); number += 1) if (!present.has(number)) missing.push(number);
    if (missing.length) warnings.push(`章节序号存在空缺：${missing.slice(0, 20).join("、")}${missing.length > 20 ? "…" : ""}（请核对本地文件夹）`);
  }
  return { root, title: path.basename(root), warnings, chapters: chapters.map((chapter, index) => ({ ...chapter, order: index })) };
}
async function chapterPages(library, order) {
  const chapter = library.chapters[order];
  if (!chapter || !Number.isInteger(order)) throw new Error("章节不存在");
  const names = await imageNames(chapter.directory);
  if (!names.length) throw new Error("该章节没有可阅读的图片");
  const pages = [];
  for (const name of names) {
    const filePath = path.join(chapter.directory, name);
    const realPath = await fs.realpath(filePath);
    if (!within(library.root, realPath)) throw new Error("图片路径越过已选择的漫画目录");
    let width = null; let height = null;
    try {
      const metadata = await sharp(realPath, { limitInputPixels: 0 }).metadata();
      width = metadata.width || null; height = metadata.height || null;
    } catch { /* Broken pages retain their position and show a load error in the reader. */ }
    pages.push({ name, filePath: realPath, width, height });
  }
  return pages;
}

module.exports = { scanLibrary, chapterPages, imageOrder, chapterOrder, within };
