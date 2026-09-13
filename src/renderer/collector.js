import { createCandidate, deduplicateCandidates, parseSrcset, resolveEntryCandidates } from "./candidate-utils.js";
import { createImageEntry } from "./image-model.js";
import { normalizeUrl } from "./url-utils.js";

const ALL_ORIGINS_RAW = "https://api.allorigins.win/raw?url=";
const IMAGE_LINK_PATTERN = /\.(?:avif|bmp|gif|heic|heif|ico|jpe?g|png|svg|tiff?|webp)$/i;

const numericAttribute = (node, name) => {
  const value = Number(node.getAttribute(name));
  return Number.isFinite(value) && value > 0 ? value : null;
};

export function isConfirmedImageLink(value, baseUrl) {
  try {
    return IMAGE_LINK_PATTERN.test(new URL(value, baseUrl).pathname);
  } catch {
    return false;
  }
}

function imageCandidates(img, baseUrl) {
  const candidates = [];
  const declaredWidth = numericAttribute(img, "width");
  const declaredHeight = numericAttribute(img, "height");
  const addDirect = (attribute, sourceType = attribute) => {
    const value = img.getAttribute(attribute);
    if (value) candidates.push(createCandidate({
      url: value, sourceType, declaredWidth, declaredHeight
    }, baseUrl));
  };
  const addSrcset = (attribute, sourceType = attribute) => {
    const value = img.getAttribute(attribute);
    if (value) {
      candidates.push(...parseSrcset(value, sourceType)
        .map((candidate) => createCandidate(candidate, baseUrl)));
    }
  };

  const picture = img.closest("picture");
  if (picture) {
    picture.querySelectorAll("source").forEach((source) => {
      for (const attribute of ["srcset", "data-srcset"]) {
        const value = source.getAttribute(attribute);
        if (value) {
          candidates.push(...parseSrcset(value, "picture-source")
            .map((candidate) => createCandidate(candidate, baseUrl)));
        }
      }
    });
  }

  addDirect("src");
  addSrcset("srcset");
  addDirect("data-src");
  addSrcset("data-srcset");
  addDirect("data-original");
  addDirect("data-lazy-src");
  addSrcset("data-lazy-srcset", "data-srcset");

  const anchor = img.closest("a[href]");
  const href = anchor?.getAttribute("href");
  if (href && isConfirmedImageLink(href, baseUrl)) {
    candidates.push(createCandidate({
      url: href,
      sourceType: "anchor-image",
      confidence: "explicit-link"
    }, baseUrl));
  }
  return deduplicateCandidates(candidates);
}

export function collectImageGroupsFromDocument(doc, baseUrl) {
  const groups = [];
  let rawDiscoveredCount = 0;

  const addGroup = (candidates, alt = "") => {
    const validCandidates = deduplicateCandidates(candidates);
    rawDiscoveredCount += candidates.filter(Boolean).length;
    if (!validCandidates.length) return;

    groups.push({ candidates: validCandidates, alt });
  };

  doc.querySelectorAll("img").forEach((img) => {
    addGroup(imageCandidates(img, baseUrl), img.getAttribute("alt") || "");
  });

  doc.querySelectorAll("meta[property='og:image'], meta[name='twitter:image'], meta[property='twitter:image']").forEach((meta) => {
    addGroup([createCandidate({ url: meta.getAttribute("content"), sourceType: "meta" }, baseUrl)]);
  });

  doc.querySelectorAll("[style*='background-image']").forEach((node) => {
    const candidates = [];
    const style = node.getAttribute("style") || "";
    for (const match of style.matchAll(/url\(['"]?([^'")]+)['"]?\)/gi)) {
      candidates.push(createCandidate({ url: match[1], sourceType: "background" }, baseUrl));
    }
    addGroup(candidates);
  });

  const groupedEntries = groups.map((group, order) => {
    const best = group.candidates[0];
    return resolveEntryCandidates(createImageEntry({
      url: best.url,
      alt: group.alt,
      order,
      candidates: group.candidates
    }));
  });
  const images = [];
  for (const entry of groupedEntries) {
    const duplicate = images.find((item) => (
      item.url === entry.url
      || (entry.candidates.length === 1 && item.candidates.some((candidate) => candidate.url === entry.url))
    ));
    if (duplicate) {
      duplicate.candidates = deduplicateCandidates([...duplicate.candidates, ...entry.candidates]);
      if (!duplicate.alt && entry.alt) duplicate.alt = entry.alt;
      resolveEntryCandidates(duplicate);
    } else {
      entry.order = images.length;
      images.push(entry);
    }
  }

  return {
    images,
    diagnostics: {
      rawDiscoveredCount,
      uniqueCandidateCount: new Set(images.flatMap((item) => item.candidates.map((candidate) => candidate.url))).size,
      imageEntryCount: images.length
    }
  };
}

export function collectImagesFromDocument(doc, baseUrl) {
  return collectImageGroupsFromDocument(doc, baseUrl).images;
}

export async function collectImagesFromUrl(rawUrl, options = {}) {
  const targetUrl = normalizeUrl(rawUrl);
  const fetchImpl = options.fetchImpl ?? fetch;
  const parser = options.parser ?? new DOMParser();
  const response = await fetchImpl(`${ALL_ORIGINS_RAW}${encodeURIComponent(targetUrl)}`);
  if (!response.ok) throw new Error("网页读取失败");

  const html = await response.text();
  const doc = parser.parseFromString(html, "text/html");
  const collected = collectImageGroupsFromDocument(doc, targetUrl);
  return {
    targetUrl,
    title: doc.title || "图片结果",
    ...collected
  };
}
