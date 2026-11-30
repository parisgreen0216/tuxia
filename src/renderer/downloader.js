function desktopApi() {
  if (!window.tuxiaDesktop?.isDesktop) throw new Error("本地下载只能在图匣桌面版中使用");
  return window.tuxiaDesktop;
}

export function getDownloadDirectory() {
  return desktopApi().getDownloadDirectory();
}

export function chooseDownloadDirectory() {
  return desktopApi().chooseDownloadDirectory();
}

export function getWebpSaveMode() {
  return desktopApi().getWebpSaveMode();
}

export function setWebpSaveMode(value) {
  return desktopApi().setWebpSaveMode(value);
}

export function startFolderDownload(items, startNumber, requestId) {
  return desktopApi().startDownload({
    startNumber, requestId,
    items: items.map(({ id, url, sourcePage, format, order }) => ({ id, url, sourcePage, format, order }))
  });
}

export function startGalleryDownload(galleryUrl, title, items, startNumber, requestId, cacheId = null) {
  return desktopApi().startGalleryDownload({ galleryUrl, title, startNumber, requestId, cacheId,
    items: items.map(({ id, url, sourcePage, format, order }) => ({ id, url, sourcePage, format, order })) });
}

export function pauseGalleryDownload() { return desktopApi().pauseGalleryDownload(); }
export function cancelGalleryDownload() { return desktopApi().cancelGalleryDownload(); }
export function getGalleryDownloadStatus(galleryUrl, requestId) { return desktopApi().getGalleryDownloadStatus(galleryUrl, requestId); }

export function resolveDownloadFailures(jobId, preserveGaps) {
  return desktopApi().resolveDownloadFailures({ jobId, preserveGaps });
}

export function retryDownloadFailures(jobId) {
  return desktopApi().retryDownloadFailures({ jobId });
}

export function openDownloadDirectory() {
  return desktopApi().openDownloadDirectory();
}

export function onDownloadProgress(callback) {
  return desktopApi().onDownloadProgress(callback);
}
