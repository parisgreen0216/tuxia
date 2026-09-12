import { createImageEntry } from "./image-model.js";
import { normalizeUrl, toAbsoluteUrl } from "./url-utils.js";

const ALL_ORIGINS_RAW = "https://api.allorigins.win/raw?url=";

export function collectImagesFromDocument(doc, baseUrl) {
  const found = new Map();

  const add = (candidateUrl, alt = "") => {
    const absoluteUrl = toAbsoluteUrl(candidateUrl, baseUrl);
    if (!absoluteUrl || found.has(absoluteUrl)) return;

    found.set(absoluteUrl, createImageEntry({
      url: absoluteUrl,
      alt,
      order: found.size,
      candidates: [{ url: absoluteUrl, width: null, height: null }]
    }));
  };

  doc.querySelectorAll("img").forEach((img) => {
    add(img.getAttribute("src") || img.getAttribute("data-src"), img.alt || "");
    (img.getAttribute("srcset") || "")
      .split(",")
      .forEach((part) => add(part.trim().split(/\s+/)[0], img.alt || ""));
  });

  doc.querySelectorAll("meta[property='og:image'], meta[name='twitter:image']")
    .forEach((meta) => add(meta.content));

  doc.querySelectorAll("[style*='background-image']").forEach((node) => {
    const match = node.getAttribute("style").match(/url\(['\"]?([^'\")]+)['\"]?\)/i);
    if (match) add(match[1]);
  });

  return [...found.values()];
}
export async function collectImagesFromUrl(rawUrl, options = {}) {
  const targetUrl = normalizeUrl(rawUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const parser = options.parser ?? new DOMParser();
  const response = await fetchImpl(`${ALL_ORIGINS_RAW}${encodeURIComponent(targetUrl)}`);

  if (!response.ok) throw new Error("网页读取失败");

  const html = await response.text();
  const doc = parser.parseFromString(html, "text/html");

  return {
    targetUrl,
    title: doc.title || "图片结果",
    images: collectImagesFromDocument(doc, targetUrl)
  };
}
