function desktopApi() {
  if (!window.tuxiaDesktop?.isDesktop) throw new Error("浏览器模式只能在图匣桌面版中使用");
  return window.tuxiaDesktop;
}

export const openBrowserMode = (url) => desktopApi().openBrowserMode({ url });
export const navigateBrowser = (url) => desktopApi().navigateBrowser({ url });
export const browserBack = () => desktopApi().browserBack();
export const browserForward = () => desktopApi().browserForward();
export const browserReload = () => desktopApi().browserReload();
export const setBrowserBounds = (bounds) => desktopApi().setBrowserBounds(bounds);
export const stopBrowserCapture = () => desktopApi().stopBrowserCapture();
export const startBrowserSelection = () => desktopApi().startBrowserSelection();
export const cancelBrowserSelection = () => desktopApi().cancelBrowserSelection();
export const startBrowserAutoScroll = () => desktopApi().startBrowserAutoScroll();
export const stopBrowserAutoScroll = () => desktopApi().stopBrowserAutoScroll();
export const getScrollSettings = () => desktopApi().getScrollSettings();
export const setScrollSettings = (value) => desktopApi().setScrollSettings(value);
export const closeBrowserMode = () => desktopApi().closeBrowserMode();
export const onBrowserState = (callback) => desktopApi().onBrowserState(callback);
export const onBrowserImageContext = (callback) => desktopApi().onBrowserImageContext(callback);
export const onBrowserSelectionResult = (callback) => desktopApi().onBrowserSelectionResult(callback);
export const onBrowserFullPageCapture = (callback) => desktopApi().onBrowserFullPageCapture(callback);
export const onBrowserAssistState = (callback) => desktopApi().onBrowserAssistState(callback);
