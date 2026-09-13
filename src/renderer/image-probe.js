function desktopApi() {
  if (!window.tuxiaDesktop?.isDesktop) throw new Error("图片尺寸检测只能在图匣桌面版中使用");
  return window.tuxiaDesktop;
}

export function probeImageCandidates(urls, requestId) {
  return desktopApi().probeImageCandidates({ urls, requestId });
}

export function onImageProbeProgress(callback) {
  return desktopApi().onImageProbeProgress(callback);
}
