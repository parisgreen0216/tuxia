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

export function startFolderDownload(items, startNumber) {
  return desktopApi().startDownload({
    startNumber,
    items: items.map(({ id, url, sourcePage, format, order }) => ({ id, url, sourcePage, format, order }))
  });
}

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
