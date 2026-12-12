function desktopApi() {
  if (!window.tuxiaDesktop?.isDesktop) throw new Error("网页读取只能在图匣桌面版中使用");
  return window.tuxiaDesktop;
}

export async function fetchPageHtml(url) {
  const result = await desktopApi().fetchPageHtml(url);
  if (!result?.ok) {
    const error = new Error(result?.error?.message || "页面读取失败");
    error.code = result?.error?.code || "read-failed";
    error.status = result?.error?.status;
    error.retryAt = result?.error?.retryAt;
    error.phase = result?.error?.phase;
    error.durationMs = result?.error?.durationMs;
    throw error;
  }
  return result;
}

export async function fetch8sePageHtml(url) {
  const result = await desktopApi().fetch8sePageHtml(url);
  if (!result?.ok) {
    const error = new Error(result?.error?.message || "相册页面读取失败");
    error.code = result?.error?.code || "read-failed";
    error.status = result?.error?.status;
    throw error;
  }
  return result;
}
