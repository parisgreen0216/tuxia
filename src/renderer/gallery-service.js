import { analyzeGalleryPage, normalizeGalleryTitle } from "./gallery-detector.js";

export const MAX_GALLERY_PAGES = 30;
export const MAX_GALLERY_IMAGES = 1500;

function sameArticleTitle(left, right) {
  const normalize = (value) => normalizeGalleryTitle(value).toLocaleLowerCase();
  return normalize(left) === normalize(right);
}

export async function collectGallery(firstPage, options = {}) {
  const fetchPage = options.fetchPage;
  if (typeof fetchPage !== "function") throw new Error("缺少网页读取函数");
  const parser = options.parser;
  const maxPages = Math.min(MAX_GALLERY_PAGES, options.maxPages ?? MAX_GALLERY_PAGES);
  const maxImages = Math.min(MAX_GALLERY_IMAGES, options.maxImages ?? MAX_GALLERY_IMAGES);
  const first = analyzeGalleryPage(firstPage.html, firstPage.finalUrl, { parser, pageNumber: 1 });
  const origin = new URL(firstPage.finalUrl).origin;
  const discovered = new Map([[1, firstPage.finalUrl]]);
  const pages = new Map([[1, first]]);
  const failures = [];
  const warnings = [];
  let declaredPages = first.declaredPages ?? 1;
  let declaredImages = first.declaredImages;
  let externalResources = first.externalResources;
  let overLimit = false;

  const discover = (page) => {
    for (const link of page.pagination) {
      if (new URL(link.url).origin !== origin) {
        warnings.push(`第 ${page.pageNumber} 页有跨站分页链接，未自动跟随`);
        continue;
      }
      if (link.number > maxPages) {
        warnings.push(`分页超过 ${maxPages} 页安全上限，后续页面未自动读取`);
        overLimit = true;
        continue;
      }
      if (!discovered.has(link.number)) discovered.set(link.number, link.url);
    }
    if (page.declaredPages) declaredPages = Math.max(declaredPages, page.declaredPages);
    if (page.declaredImages) declaredImages = Math.max(declaredImages ?? 0, page.declaredImages);
    externalResources = Math.max(externalResources, page.externalResources);
  };
  discover(first);

  const processed = new Set([1]);
  while (processed.size < maxPages) {
    const number = [...discovered.keys()].filter((candidate) => !processed.has(candidate)).sort((a, b) => a - b)[0];
    if (!number) break;
    processed.add(number);
    const url = discovered.get(number);
    options.onProgress?.({ current: number, total: Math.max(declaredPages, ...discovered.keys()) });
    try {
      const response = await fetchPage(url);
      if (response.finalUrl === firstPage.finalUrl || [...pages.values()].some((existing) => existing.pageUrl === response.finalUrl)) {
        throw new Error("分页跳回已经读取的页面");
      }
      const page = analyzeGalleryPage(response.html, response.finalUrl, { parser, pageNumber: number });
      if (new URL(response.finalUrl).origin !== origin || !sameArticleTitle(first.title, page.title)) {
        throw new Error("分页跳到了另一篇文章或其他网站");
      }
      if (!page.images.length) throw new Error("该分页没有可识别的正文图片");
      const signature = page.images.map((item) => item.url).join("\n");
      if (page.images.length > 1 && [...pages.values()].some((existing) =>
        existing.images.length === page.images.length && existing.images.map((item) => item.url).join("\n") === signature
      )) throw new Error("该分页的正文图片与已读取分页完全相同，可能返回了重复页面");
      pages.set(number, page);
      discover(page);
    } catch (error) {
      failures.push({ number, url, error: error?.message || "分页读取失败" });
    }
  }

  const expectedPageCount = Math.max(declaredPages, ...discovered.keys());
  for (let number = 1; number <= Math.min(expectedPageCount, maxPages); number += 1) {
    if (!discovered.has(number)) failures.push({ number, url: null, error: "网页未提供该分页的可验证链接" });
  }

  const orderedPages = [...pages].sort((a, b) => a[0] - b[0]);
  const images = [];
  const sourceMap = new Map();
  for (const [pageNumber, page] of orderedPages) {
    if (page.confidence === "low") warnings.push(`第 ${pageNumber} 页正文定位不确定，已保留全部候选供人工筛选`);
    page.images.forEach((item, sourceIndex) => {
      if (images.length >= maxImages) return;
      item.order = images.length;
      item.sourcePageOrder = pageNumber;
      item.sourceIndex = sourceIndex;
      images.push(item);
      const seen = sourceMap.get(item.url) || [];
      seen.push({ page: pageNumber, index: sourceIndex + 1 });
      sourceMap.set(item.url, seen);
    });
  }
  const truncated = orderedPages.reduce((count, [, page]) => count + page.images.length, 0) > maxImages;
  if (truncated) {
    warnings.push(`图片数量超过 ${maxImages} 张安全上限，结果不完整`);
  }
  const duplicateSources = [...sourceMap].filter(([, positions]) => positions.length > 1)
    .map(([url, positions]) => ({ url, positions }));
  if (duplicateSources.length) warnings.push(`发现 ${duplicateSources.length} 个跨页或页内重复图片地址，已保留各原始位置供核查`);
  if (declaredImages && declaredImages !== images.length) {
    warnings.push(`网页标称 ${declaredImages} 张，当前识别 ${images.length} 张，请人工核对`);
  }
  if (externalResources) warnings.push("页面还包含外部下载入口；当前队列仅为网页展示/预览图片，外部资源可能提供更高分辨率，未自动读取压缩包");
  const complete = failures.length === 0 && !overLimit && expectedPageCount <= maxPages
    && !truncated && (!declaredImages || declaredImages === images.length);
  return {
    title: first.title, images, pages: orderedPages.map(([number, page]) => ({
      number, url: page.pageUrl, count: page.images.length, confidence: page.confidence, group: page.group
    })),
    expectedPageCount, declaredImages, externalResources,
    confidence: orderedPages.every(([, page]) => page.confidence === "high") ? "high" : "uncertain",
    complete, failures, warnings: [...new Set(warnings)], duplicateSources
  };
}
