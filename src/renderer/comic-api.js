function desktop() {
  if (!window.tuxiaDesktop?.isDesktop) throw new Error("漫画下载需要在图匣桌面版中运行");
  return window.tuxiaDesktop;
}

export function identifyComic(url) { return desktop().identifyComic(url); }
export function chooseComicDirectory() { return desktop().chooseComicDirectory(); }
export function prepareComic(url) { return desktop().prepareComic(url); }
export function startComicBook(url, selectedOrders) { return desktop().startComicBook(url, selectedOrders); }
export function resumeComicBook(retryIncomplete = false) { return desktop().resumeComicBook(retryIncomplete); }
export function verifyComicBook() { return desktop().verifyComicBook(); }
export function pauseComicDownload() { return desktop().pauseComicDownload(); }
export function openComicOutput() { return desktop().openComicOutput(); }
export function getComicThumbnail(order, number, size = "small") { return desktop().getComicThumbnail(order, number, size); }
export function openComicChapterFolder(order) { return desktop().openComicChapterFolder(order); }
export function getComicOutcome() { return desktop().getComicOutcome(); }
export function onComicProgress(callback) { return desktop().onComicProgress(callback); }
