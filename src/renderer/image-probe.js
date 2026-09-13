function desktopApi() {
  if (!window.tuxiaDesktop?.isDesktop) throw new Error("图片尺寸检测只能在图匣桌面版中使用");
  return window.tuxiaDesktop;
}

export function probeImageCandidates(requests, requestId) {
  return desktopApi().probeImageCandidates({ requests, requestId });
}

export function onImageProbeProgress(callback) {
  return desktopApi().onImageProbeProgress(callback);
}
