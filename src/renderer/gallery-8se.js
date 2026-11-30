import { createCandidate, deduplicateCandidates, resolveEntryCandidates } from "./candidate-utils.js";
import { createImageEntry } from "./image-model.js";

// The site's listing uses CSS background images; its detail pages expose the
// larger image in an ordinary img element. Keep this layout-specific rule here.
export function is8seListingUrl(value) {
  try {
    const url = new URL(value);
    return ["tw.8se.me", "8se.me"].includes(url.hostname.toLowerCase())
      && /^\/photo\/id-[a-z0-9]+(?:\/\d+)?\.html$/i.test(url.pathname);
  } catch { return false; }
}

function listingRoot(url) {
  return new URL(url).pathname.replace(/(?:\/\d+)?\.html$/i, "");
}

export function analyze8sePage(html, pageUrl, { parser = new DOMParser(), pageNumber = 1 } = {}) {
  const doc = parser.parseFromString(html, "text/html");
  const root = doc.querySelector(".photo-items");
  if (!root) throw new Error("未找到相册正文图片区域");
  const cards = [...root.querySelectorAll(".photo-image")];
  const images = cards.map((card, order) => {
    const anchor = card.querySelector("a[href]");
    const background = card.querySelector("[style*='background-image']");
    const match = /background-image\s*:\s*url\(\s*['"]?([^'"\)]+)['"]?\s*\)/i.exec(background?.getAttribute("style") || "");
    if (!anchor || !match) throw new Error(`第 ${order + 1} 张缺少预览图或详情页链接`);
    const detailUrl = new URL(anchor.getAttribute("href"), pageUrl);
    if (detailUrl.origin !== new URL(pageUrl).origin || !/^\/photoShow\.html$/i.test(detailUrl.pathname))
      throw new Error(`第 ${order + 1} 张详情页地址无效`);
    const preview = createCandidate({ url: match[1], sourceType: "background" }, pageUrl);
    if (!preview) throw new Error(`第 ${order + 1} 张预览图地址无效`);
    const entry = resolveEntryCandidates(createImageEntry({
      url: preview.url, alt: anchor.getAttribute("title") || "", order,
      sourcePage: pageUrl, candidates: [preview]
    }));
    entry.detailUrl = detailUrl.href;
    return entry;
  });
  if (!images.length) throw new Error("相册正文没有可识别的图片");
  const pagination = new Map();
  for (const anchor of doc.querySelectorAll(".pager a[href]")) {
    const label = (anchor.textContent || "").trim();
    if (!/^\d+$/.test(label)) continue;
    const number = Number(label);
    const url = new URL(anchor.getAttribute("href"), pageUrl);
    if (number < 1 || number > 30 || url.origin !== new URL(pageUrl).origin
      || listingRoot(url.href) !== listingRoot(pageUrl)) continue;
    pagination.set(number, url.href);
  }
  const pageMatch = /第\s*(\d+)\s*頁/i.exec(doc.title);
  const selectedPage = [...doc.querySelectorAll('.pager .current, .pager [aria-current="page"]')]
    .map(node => Number((node.textContent || '').trim())).find(value => Number.isSafeInteger(value) && value > 0);
  const inferredPageNumber = selectedPage || (pageMatch ? Number(pageMatch[1]) : null);
  const rawTitle = doc.title.replace(/\s*-\s*第\s*\d+\s*頁\s*$/i, "").trim();
  return {
    title: rawTitle, fullTitle: rawTitle, pageUrl, pageNumber, inferredPageNumber,
    confidence: "high", selectedCount: images.length,
    group: { tag: root.tagName, identity: String(root.className), count: images.length, branches: cards.length, mixed: false },
    allImageCount: doc.querySelectorAll("img").length + images.length,
    images, pagination: [...pagination].map(([number, url]) => ({ number, url })).sort((a, b) => a.number - b.number),
    declaredPages: pagination.size ? Math.max(...pagination.keys()) : null,
    declaredImages: null, externalResources: 0, warnings: []
  };
}

export function extract8seDetailCandidates(html, detailUrl, previewUrl, parser = new DOMParser()) {
  const doc = parser.parseFromString(html, "text/html");
  const preview = new URL(previewUrl);
  const albumPath = preview.pathname.split("/").slice(0, 3).join("/") + "/";
  const matches = [...doc.querySelectorAll("img[zoomin]")].filter((img) => {
    try {
      const url = new URL(img.getAttribute("src"), detailUrl);
      return url.pathname.startsWith(albumPath) && /\.(?:jpe?g|png|webp)$/i.test(url.pathname);
    } catch { return false; }
  });
  if (matches.length !== 1) return [];
  const image = matches[0];
  const candidate = createCandidate({ url: image.getAttribute("src"), sourceType: "detail-image",
    declaredWidth: Number(image.getAttribute("w")), declaredHeight: Number(image.getAttribute("h")),
    confidence: "explicit-link" }, detailUrl);
  return deduplicateCandidates([candidate]);
}
