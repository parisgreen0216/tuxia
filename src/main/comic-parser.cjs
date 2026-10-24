const path = require("node:path");

let linkedomPromise = null;

function getLinkedom() {
  linkedomPromise ??= import("linkedom");
  return linkedomPromise;
}

function cleanText(value) {
  return String(value ?? "").replace(/\s+/g, " ").trim();
}

function absoluteHttpUrl(value, baseUrl) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value, baseUrl);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function parseChapterLabel(value) {
  const label = cleanText(value);
  const numbered = /^第\s*(\d+)\s*[話话](?:\s*[-－—:：]\s*(.*))?$/u.exec(label);
  if (numbered) {
    const number = Number(numbered[1]);
    return {
      kind: "numbered",
      number,
      title: cleanText(numbered[2]),
      label: `第${number}話${numbered[2] ? `-${cleanText(numbered[2])}` : ""}`
    };
  }
  const final = /^(最終話|最终话)(?:\s*[-－—:：]\s*(.*))?$/u.exec(label);
  if (final) {
    return { kind: "final", number: null, title: cleanText(final[2]), label };
  }
  return null;
}

function compareChapters(left, right) {
  if (left.kind === "numbered" && right.kind === "numbered") return left.number - right.number;
  if (left.kind === "numbered") return -1;
  if (right.kind === "numbered") return 1;
  return left.sourceIndex - right.sourceIndex;
}

function titleFromDocument(document) {
  const heading = [...document.querySelectorAll("h1, h2")]
    .map((node) => cleanText(node.textContent))
    .find((text) => text && !/^(章節|章节|目錄|目录)$/u.test(text));
  if (heading && !/[-－—].*(?:免費|免费|在線|在线)/u.test(heading)) return heading;

  const title = cleanText(document.title);
  const quoted = /《([^》]+)》/u.exec(title)?.[1];
  return cleanText(quoted || title.split(/[-－—|]/u)[0]);
}

async function parseComicCatalog(html, catalogUrl) {
  const { parseHTML } = await getLinkedom();
  const { document } = parseHTML(String(html ?? ""));
  const workTitle = titleFromDocument(document);
  const candidates = [];

  [...document.querySelectorAll("a[href]")].forEach((anchor, sourceIndex) => {
    const parsed = parseChapterLabel(anchor.textContent);
    const url = absoluteHttpUrl(anchor.getAttribute("href"), catalogUrl);
    if (!parsed || !url) return;
    candidates.push({ ...parsed, name: parsed.label, url, sourceIndex });
  });

  const uniqueByUrl = [...new Map(candidates.map((chapter) => [chapter.url, chapter])).values()];
  uniqueByUrl.sort(compareChapters);
  const chapters = uniqueByUrl.map((chapter, order) => ({
    order,
    name: chapter.name,
    title: chapter.title,
    kind: chapter.kind,
    number: chapter.number,
    url: chapter.url,
    sourceIndex: chapter.sourceIndex
  }));

  const duplicateNumbers = chapters
    .filter((chapter) => chapter.kind === "numbered")
    .filter((chapter, index, list) => list.findIndex((item) => item.number === chapter.number) !== index)
    .map((chapter) => chapter.number);

  return {
    workTitle,
    catalogUrl: absoluteHttpUrl(catalogUrl, catalogUrl),
    chapters,
    chapterCount: chapters.length,
    duplicateNumbers: [...new Set(duplicateNumbers)]
  };
}

function candidateHostsFromDocument(document) {
  const hosts = [];
  for (const script of document.querySelectorAll("script")) {
    for (const match of String(script.textContent ?? "").matchAll(/["']((?:[a-z0-9-]+\.)+[a-z]{2,})["']/gi)) {
      hosts.push(match[1].toLowerCase());
    }
  }
  return [...new Set(hosts)];
}

function imageCandidateUrls(primaryUrl, hosts) {
  const primary = new URL(primaryUrl);
  const suffix = primary.hostname.split(".").slice(-2).join(".");
  return [...new Set([
    primary.href,
    ...hosts.filter((host) => host === suffix || host.endsWith(`.${suffix}`)).map((host) => {
      const candidate = new URL(primary.href);
      candidate.hostname = host;
      return candidate.href;
    })
  ])];
}

async function parseComicChapter(html, chapterUrl, fallbackName = "") {
  const { parseHTML } = await getLinkedom();
  const { document } = parseHTML(String(html ?? ""));
  const hosts = candidateHostsFromDocument(document);
  const pageCandidates = [];

  [...document.querySelectorAll("img")].forEach((image, sourcePosition) => {
    const label = cleanText(image.getAttribute("alt") || image.getAttribute("title"));
    const pageMatch = /第\s*(\d+)\s*[頁页]/u.exec(label);
    if (!pageMatch) return;
    const primaryUrl = ["data-src", "data-original", "data-lazy-src", "src"]
      .map((attribute) => image.getAttribute(attribute))
      .map((value) => absoluteHttpUrl(value, chapterUrl))
      .find(Boolean);
    if (!primaryUrl) return;
    pageCandidates.push({
      pageNumber: Number(pageMatch[1]),
      sourcePosition,
      label,
      candidates: imageCandidateUrls(primaryUrl, hosts)
    });
  });

  pageCandidates.sort((left, right) => left.pageNumber - right.pageNumber || left.sourcePosition - right.sourcePosition);
  const duplicatePages = pageCandidates
    .filter((page, index, list) => list.findIndex((item) => item.pageNumber === page.pageNumber) !== index)
    .map((page) => page.pageNumber);
  const pages = [...new Map(pageCandidates.map((page) => [page.pageNumber, page])).values()];
  const maximumPage = pages.length ? Math.max(...pages.map((page) => page.pageNumber)) : 0;
  const missingPages = Array.from({ length: maximumPage }, (_value, index) => index + 1)
    .filter((number) => !pages.some((page) => page.pageNumber === number));
  const pageCountConfirmed = maximumPage > 0 && pages.length === maximumPage && missingPages.length === 0 && duplicatePages.length === 0;
  const heading = cleanText(document.querySelector("h1")?.textContent);
  const chapterName = cleanText(fallbackName || heading || document.title);

  return {
    chapterName,
    chapterUrl: absoluteHttpUrl(chapterUrl, chapterUrl),
    expectedPageCount: pageCountConfirmed ? maximumPage : null,
    discoveredPageCount: pages.length,
    pageCountConfirmed,
    missingPages,
    duplicatePages: [...new Set(duplicatePages)],
    imageHosts: hosts,
    pages
  };
}

function sanitizeWindowsName(value, fallback = "未命名") {
  const cleaned = cleanText(value)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/[. ]+$/g, "")
    .slice(0, 120);
  const reserved = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/i;
  return !cleaned || reserved.test(cleaned) ? fallback : cleaned;
}

function chapterDirectoryName(chapter) {
  if (chapter.kind === "numbered") {
    const prefix = `第${String(chapter.number).padStart(3, "0")}話`;
    return sanitizeWindowsName(chapter.title ? `${prefix} - ${chapter.title}` : prefix, prefix);
  }
  return sanitizeWindowsName(chapter.name, "最終話");
}

module.exports = {
  chapterDirectoryName,
  compareChapters,
  parseChapterLabel,
  parseComicCatalog,
  parseComicChapter,
  sanitizeWindowsName
};
