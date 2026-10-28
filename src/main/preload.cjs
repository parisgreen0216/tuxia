const { contextBridge, ipcRenderer } = require("electron");

const api = {
  isDesktop: true,
  platform: process.platform,
  electronVersion: process.versions.electron,
  getAppVersion: () => ipcRenderer.invoke("app:version"),
  pasteIntoFocusedInput: () => ipcRenderer.invoke("editing:paste"),
  chooseReaderDirectory: () => ipcRenderer.invoke("reader:choose-directory"),
  getReaderCatalog: () => ipcRenderer.invoke("reader:get-catalog"),
  openReaderChapter: (order) => ipcRenderer.invoke("reader:open-chapter", order),
  closeReaderChapter: () => ipcRenderer.invoke("reader:close-chapter"),
  saveReaderProgress: (position) => ipcRenderer.invoke("reader:save-progress", position),
  getReaderWidth: () => ipcRenderer.invoke("reader:get-width"),
  setReaderWidth: (width) => ipcRenderer.invoke("reader:set-width", width),
  setReaderFullscreen: (value) => ipcRenderer.invoke("reader:set-fullscreen", value),
  getReaderFullscreen: () => ipcRenderer.invoke("reader:get-fullscreen"),
  onReaderClosing: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("reader:request-close-position", listener);
    return () => ipcRenderer.removeListener("reader:request-close-position", listener);
  },
  sendReaderClosingPosition: (position) => ipcRenderer.send("reader:closing-position", position),
  fetchPageHtml: (url) => ipcRenderer.invoke("pages:fetch-html", { url }),
  identifyComic: (url) => ipcRenderer.invoke("comics:identify", { url }),
  chooseComicDirectory: () => ipcRenderer.invoke("comics:choose-directory"),
  prepareComic: (url) => ipcRenderer.invoke("comics:prepare", { url }),
  startComicBook: (url, selectedOrders) => ipcRenderer.invoke("comics:start", { url, selectedOrders }),
  resumeComicBook: (retryIncomplete) => ipcRenderer.invoke("comics:resume", { retryIncomplete }),
  verifyComicBook: () => ipcRenderer.invoke("comics:verify"),
  pauseComicDownload: () => ipcRenderer.invoke("comics:stop"),
  openComicOutput: () => ipcRenderer.invoke("comics:open-output"),
  probeImageCandidates: (payload) => ipcRenderer.invoke("images:probe", payload),
  getThumbnailSize: () => ipcRenderer.invoke("preferences:get-thumbnail-size"),
  setThumbnailSize: (value) => ipcRenderer.invoke("preferences:set-thumbnail-size", value),
  getScrollSettings: () => ipcRenderer.invoke("preferences:get-scroll-settings"),
  setScrollSettings: (value) => ipcRenderer.invoke("preferences:set-scroll-settings", value),
  getWebpSaveMode: () => ipcRenderer.invoke("preferences:get-webp-save-mode"),
  setWebpSaveMode: (value) => ipcRenderer.invoke("preferences:set-webp-save-mode", value),
  openBrowserMode: (payload) => ipcRenderer.invoke("browser:open", payload),
  navigateBrowser: (payload) => ipcRenderer.invoke("browser:navigate", payload),
  browserBack: () => ipcRenderer.invoke("browser:back"),
  browserForward: () => ipcRenderer.invoke("browser:forward"),
  browserReload: () => ipcRenderer.invoke("browser:reload"),
  setBrowserBounds: (bounds) => ipcRenderer.invoke("browser:set-bounds", bounds),
  stopBrowserCapture: () => ipcRenderer.invoke("browser:stop-capture"),
  startBrowserSelection: () => ipcRenderer.invoke("browser:start-selection"),
  cancelBrowserSelection: () => ipcRenderer.invoke("browser:cancel-selection"),
  startBrowserAutoScroll: () => ipcRenderer.invoke("browser:start-auto-scroll"),
  stopBrowserAutoScroll: () => ipcRenderer.invoke("browser:stop-auto-scroll"),
  closeBrowserMode: () => ipcRenderer.invoke("browser:close"),
  getDownloadDirectory: () => ipcRenderer.invoke("folders:get-current"),
  chooseDownloadDirectory: () => ipcRenderer.invoke("folders:choose"),
  startDownload: (payload) => ipcRenderer.invoke("downloads:start", payload),
  resolveDownloadFailures: (payload) => ipcRenderer.invoke("downloads:resolve-failures", payload),
  retryDownloadFailures: (payload) => ipcRenderer.invoke("downloads:retry-failures", payload),
  openDownloadDirectory: () => ipcRenderer.invoke("folders:open-current"),
  onDownloadProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("downloads:progress", listener);
    return () => ipcRenderer.removeListener("downloads:progress", listener);
  },
  onComicProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("comics:progress", listener);
    return () => ipcRenderer.removeListener("comics:progress", listener);
  },
  onImageProbeProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("images:probe-progress", listener);
    return () => ipcRenderer.removeListener("images:probe-progress", listener);
  },
  onBrowserState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("browser:state", listener);
    return () => ipcRenderer.removeListener("browser:state", listener);
  },
  onBrowserImageContext: (callback) => {
    const listener = (_event, context) => callback(context);
    ipcRenderer.on("browser:image-context", listener);
    return () => ipcRenderer.removeListener("browser:image-context", listener);
  },
  onBrowserSelectionResult: (callback) => {
    const listener = (_event, result) => callback(result);
    ipcRenderer.on("browser:selection-result", listener);
    return () => ipcRenderer.removeListener("browser:selection-result", listener);
  },
  onBrowserFullPageCapture: (callback) => {
    const listener = (_event, result) => callback(result);
    ipcRenderer.on("browser:full-page-capture", listener);
    return () => ipcRenderer.removeListener("browser:full-page-capture", listener);
  },
  onBrowserAssistState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on("browser:assist-state", listener);
    return () => ipcRenderer.removeListener("browser:assist-state", listener);
  }
};

contextBridge.exposeInMainWorld("tuxiaDesktop", Object.freeze(api));
