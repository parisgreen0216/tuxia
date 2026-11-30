import { collectImageGroupsFromDocument, imageCandidates } from "./collector.js";
import { discoverDetailLinks } from "./gallery-detail.js";

const POSITIVE = /gallery|article|post|entry|fulltext|content|photo|image|figure|set-detail/i;
const NEGATIVE = /related|recommend|sidebar|footer|header|popular|advert|banner|avatar|nav-menu/i;
const PAGINATION = /pagination|pager|page-numbers|page-nav|paging/i;
const PAGE_LABEL = /^(?:\d+|next|previous|prev|first|last|end|下一页|上一页|首页|末页|»|«|›|‹)$/i;
const pageLabel = (value) => String(value || "").trim().replace(/^[<>«»‹›\s]+|[<>«»‹›\s]+$/g, "").trim();

function identity(node) {
  return `${node.id || ""} ${typeof node.className === "string" ? node.className : ""} ${node.getAttribute?.("aria-label") || ""}`;
}

function countBranches(node) {
  return [...node.children].filter((child) => child.querySelector?.("img")).length;
}

function mixedBranches(node, count) {
  const sizes = [...node.children].map((child) => child.querySelectorAll?.("img").length || (child.tagName === "IMG" ? 1 : 0));
  const largest = Math.max(0, ...sizes);
  return sizes.filter((size) => size > 0).length >= 2 && largest > count / 2 && largest < count;
}

function groupScore(node, count, depth) {
  const label = identity(node);
  const branches = countBranches(node);
  const semantic = POSITIVE.test(label);
  const excluded = NEGATIVE.test(label) || ["HEADER", "FOOTER", "NAV", "ASIDE"].includes(node.tagName);
  const repeated = branches >= 2;
  const mixed = mixedBranches(node, count);
  return {
    node, count, branches, semantic, excluded, mixed,
    score: Math.log2(count + 1) * 2 + (8 - Math.min(depth, 8)) + (semantic ? 9 : 0)
      + (repeated ? 8 : 0) - (mixed ? 7 : 0) - (excluded ? 18 : 0)
      - (["HTML", "BODY"].includes(node.tagName) ? 12 : 0)
  };
}

function chooseContentGroup(doc, baseUrl) {
  const qualifying = [...doc.querySelectorAll("img")].filter((img) => imageCandidates(img, baseUrl).length);
  const groups = new Map();
  for (const img of qualifying) {
    let depth = 0;
    for (let node = img.parentElement; node && depth < 10; node = node.parentElement, depth += 1) {
      const value = groups.get(node) || { count: 0, depth };
      value.count += 1;
      groups.set(node, value);
    }
  }
  const ranked = [...groups].filter(([, value]) => value.count >= 2)
    .map(([node, value]) => groupScore(node, value.count, value.depth))
    .filter((group) => !group.excluded)
    .sort((left, right) => right.score - left.score || right.branches - left.branches || left.count - right.count);
  const best = ranked[0] || null;
  const confidence = best?.semantic && best.branches >= 2 ? "high"
    : best?.branches >= 3 && best.count >= 8 && best.count / Math.max(1, qualifying.length) >= 0.6 ? "medium"
      : "low";
  return { best, confidence, allImageCount: qualifying.length };
}

function pageNumberFromLink(link, target, currentNumber) {
  const raw = (link.textContent || "").trim();
  const label = pageLabel(raw) || raw;
  if (/^\d+$/.test(label)) return Number(label);
  const url = new URL(target);
  for (const key of ["page", "p", "pg"]) {
    const value = Number(url.searchParams.get(key));
    if (Number.isSafeInteger(value) && value > 0) return value;
  }
  const pathMatch = url.pathname.match(/(?:\/page\/|[-_])([1-9]\d*)(?:\/|\.html?)?$/i);
  if (pathMatch) return Number(pathMatch[1]);
  if (/^(?:next|下一页|»|›)$/i.test(label)) return currentNumber + 1;
  if (/^(?:previous|prev|上一页|«|‹)$/i.test(label) && currentNumber > 1) return currentNumber - 1;
  return null;
}

function paginationLinks(doc, baseUrl, currentNumber) {
  const containers = [...doc.querySelectorAll("nav, div, ul")].filter((node) => {
    if (PAGINATION.test(identity(node))) return true;
    return node.tagName === "NAV" && [...node.querySelectorAll("a[href]")]
      .filter((link) => /^\d+$/.test((link.textContent || "").trim())).length >= 2;
  });
  const result = new Map();
  for (const container of containers) {
    for (const link of container.querySelectorAll("a[href]")) {
      const rawLabel = (link.textContent || "").trim();
      if (!PAGE_LABEL.test(pageLabel(rawLabel) || rawLabel)) continue;
      let target;
      try { target = new URL(link.getAttribute("href"), baseUrl); } catch { continue; }
      target.hash = "";
      if (!["http:", "https:"].includes(target.protocol)) continue;
      const number = pageNumberFromLink(link, target.href, currentNumber);
      if (!Number.isSafeInteger(number) || number < 1 || number > 50) continue;
      if (!result.has(number)) result.set(number, target.href);
    }
  }
  return [...result].map(([number, url]) => ({ number, url })).sort((a, b) => a.number - b.number);
}

function currentPageFromNavigation(pageUrl, links) {
  const current = new URL(pageUrl);
  for (const [key, value] of current.searchParams) {
    const currentNumber = Number(value);
    if (!Number.isSafeInteger(currentNumber) || currentNumber < 1) continue;
    const agreeing = links.filter((link) => {
      const candidate = new URL(link.url);
      return candidate.origin === current.origin && candidate.pathname === current.pathname
        && Number(candidate.searchParams.get(key)) === link.number;
    });
    const numbers = new Set(agreeing.map(link => link.number));
    if (numbers.size >= 2 || (numbers.size === 1 && !numbers.has(currentNumber))) return currentNumber;
  }
  return null;
}

export function normalizeGalleryTitle(value) {
  return String(value || "").replace(/\s*[-–|]?\s*\(\s*page\s+\d+\s*\/\s*\d+\s*\)\s*$/i, "")
    .replace(/\s*[-–|]\s*page\s+\d+\s*\/\s*\d+\s*$/i, "")
    .replace(/\s+/g, " ").trim();
}

export function analyzeGalleryPage(html, pageUrl, options = {}) {
  const parser = options.parser ?? new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const selected = chooseContentGroup(doc, pageUrl);
  const useGroup = selected.confidence !== "low";
  const collected = collectImageGroupsFromDocument(useGroup ? selected.best.node : doc, pageUrl, { preserveImagePositions: true });
  const detailLinks = useGroup && selected.confidence !== "low"
    ? discoverDetailLinks(selected.best.node, collected.images, pageUrl) : [];
  detailLinks.forEach((url, index) => { if (url) collected.images[index].detailUrl = url; });
  const heading = [...doc.querySelectorAll("h1")].find((node) => !/logo|brand/i.test(identity(node)) && !node.closest("header, nav"));
  const title = normalizeGalleryTitle(heading?.textContent || doc.title || "套图结果");
  const fullTitle = normalizeGalleryTitle(doc.title || title);
  const selectedPage = [...doc.querySelectorAll('[aria-current="page"], .pagination .current, .pager .current, .page-numbers.current')]
    .map((node) => Number((node.textContent || "").trim())).find((value) => Number.isSafeInteger(value) && value > 0);
  const titlePage = /page\s*(\d+)\s*\/\s*\d+/i.exec(doc.title || "");
  const initialLinks = paginationLinks(doc, pageUrl, 1);
  const inferredPage = selectedPage || (titlePage ? Number(titlePage[1]) : null) || currentPageFromNavigation(pageUrl, initialLinks);
  const currentPage = options.pageNumber ?? inferredPage ?? 1;
  const pages = paginationLinks(doc, pageUrl, currentPage);
  const declaredPages = Number(/page\s*\d+\s*\/\s*(\d+)/i.exec(doc.title || "")?.[1]) || null;
  const declaredImages = Number(/\b(\d{1,4})\s*(?:photos?|images?|pictures?|P\b|张)/i.exec(`${title} ${doc.title}`)?.[1]) || null;
  const externalResources = [...doc.querySelectorAll("a[href]")].filter((link) => {
    const label = (link.textContent || "").trim();
    let url;
    try { url = new URL(link.getAttribute("href"), pageUrl); } catch { return false; }
    return ["http:", "https:"].includes(url.protocol)
      && (/\.(?:zip|rar|7z)(?:$|[?#])/i.test(url.href)
        || (/download|下载/i.test(label) && url.origin !== new URL(pageUrl).origin));
  }).length;
  return {
    title, fullTitle, pageUrl, pageNumber: currentPage, inferredPageNumber: inferredPage,
    confidence: selected.confidence, selectedCount: collected.images.length,
    group: selected.best ? {
      tag: selected.best.node.tagName, identity: identity(selected.best.node).trim(),
      count: selected.best.count, branches: selected.best.branches, mixed: selected.best.mixed
    } : null,
    allImageCount: selected.allImageCount, images: collected.images,
    pagination: pages, declaredPages, declaredImages, externalResources,
    warnings: useGroup ? [] : ["正文区域无法可靠区分，已保留全部候选供人工筛选"]
  };
}
