const { contextBridge, ipcRenderer } = require("electron");

const api = {
  isDesktop: true,
  platform: process.platform,
  electronVersion: process.versions.electron,
  getAppVersion: () => ipcRenderer.invoke("app:version"),
  pasteIntoFocusedInput: () => ipcRenderer.invoke("editing:paste"),
  chooseReaderDirectory: () => ipcRenderer.invoke("reader:choose-directory"),
  getReaderCatalog: () => ipcRenderer.invoke("reader:get-catalog"),
  openReaderChapter: (order, versionId) => ipcRenderer.invoke("reader:open-chapter", order, versionId),
  closeReaderChapter: () => ipcRenderer.invoke("reader:close-chapter"),
  saveReaderProgress: (position) => ipcRenderer.invoke("reader:save-progress", position),
  getReaderWidth: () => ipcRenderer.invoke("reader:get-width"),
  setReaderWidth: (width) => ipcRenderer.invoke("reader:set-width", width),
  setReaderFullscreen: (value) => ipcRenderer.invoke("reader:set-fullscreen", value),
  getReaderFullscreen: () => ipcRenderer.invoke("reader:get-fullscreen"),
  prepareReaderExport: (includeReferences) => ipcRenderer.invoke("reader:export-prepare", { includeReferences }),
  startReaderExport: () => ipcRenderer.invoke("reader:export-start"),
  getReaderExport: () => ipcRenderer.invoke("reader:export-status"),
  pauseReaderExport: () => ipcRenderer.invoke("reader:export-pause"),
  resumeReaderExport: () => ipcRenderer.invoke("reader:export-resume"),
  openComicInspector: () => ipcRenderer.invoke("inspector:open-comic"),
  openReaderInspector: () => ipcRenderer.invoke("inspector:open-reader"),
  refreshInspector: () => ipcRenderer.invoke("inspector:refresh"),
  getInspectorChapter: (order) => ipcRenderer.invoke("inspector:chapter", order),
  getInspectorDetail: (order, number) => ipcRenderer.invoke("inspector:detail", { order, number }),
  previewInspectorPage: (order, number, candidateIndex = 0) => ipcRenderer.invoke("inspector:preview", { order, number, candidateIndex }),
  cancelInspectorPreview: () => ipcRenderer.invoke("inspector:cancel-preview"),
  markInspectorPage: (order, number, mark) => ipcRenderer.invoke("inspector:mark", { order, number, mark }),
  keepInspectorPage: (order, number, candidateIndex = 0) => ipcRenderer.invoke("inspector:keep", { order, number, candidateIndex }),
  saveInspectorPartial: (order, number) => ipcRenderer.invoke("inspector:save-partial", { order, number }),
  replaceInspectorPartial: (order, number, candidateIndex) => ipcRenderer.invoke("inspector:replace-partial", { order, number, candidateIndex }),
  saveInspectorPartialBatch: (pages) => ipcRenderer.invoke("inspector:save-partial-batch", { pages }),
  unkeepInspectorPage: (order, number) => ipcRenderer.invoke("inspector:unkeep", { order, number }),
  planInspectorBatch: (orders) => ipcRenderer.invoke("inspector:batch-plan", { orders }),
  startInspectorBatch: (orders) => ipcRenderer.invoke("inspector:batch-start", { orders }),
  getInspectorBatch: () => ipcRenderer.invoke("inspector:batch-state"),
  pauseInspectorBatch: () => ipcRenderer.invoke("inspector:batch-pause"),
  resumeInspectorBatch: () => ipcRenderer.invoke("inspector:batch-resume"),
  cancelInspectorBatch: () => ipcRenderer.invoke("inspector:batch-cancel"),
  keepInspectorBatchPage: (order, number) => ipcRenderer.invoke("inspector:batch-keep", { order, number }),
  openInspectorReferences: () => ipcRenderer.invoke("inspector:open-references"),
  exportInspectorReferences: () => ipcRenderer.invoke("inspector:export-references"),
  getChapterVariants: () => ipcRenderer.invoke("variants:list"),
  chooseLocalChapterVariant: (order) => ipcRenderer.invoke("variants:choose-local", { order }),
  confirmLocalChapterVariant: (token) => ipcRenderer.invoke("variants:confirm-local", { token }),
  activateChapterVariant: (order, id) => ipcRenderer.invoke("variants:activate", { order, id }),
  reassociateChapterVariant: (fromOrder, id, toOrder) => ipcRenderer.invoke("variants:reassociate", { fromOrder, id, toOrder }),
  planApplyChapterVariant: (order, id) => ipcRenderer.invoke("variants:plan-apply", { order, id }),
  applyChapterVariantOfficial: (order, id, token) => ipcRenderer.invoke("variants:apply-official", { order, id, token }),
  probeChapterVariantUrl: (url, order) => ipcRenderer.invoke("variants:probe-url", { url, order }),
  startOnlineChapterVariant: (order, token) => ipcRenderer.invoke("variants:start-online", { order, token }),
  getOnlineChapterVariant: (id) => ipcRenderer.invoke("variants:online-status", { id }),
  getOnlineChapterThumbnail: (id, number, size = "small") => ipcRenderer.invoke("variants:online-thumbnail", { id, number, size }),
  pauseOnlineChapterVariant: () => ipcRenderer.invoke("variants:pause-online"),
  cancelOnlineChapterVariant: () => ipcRenderer.invoke("variants:cancel-online"),
  resumeOnlineChapterVariant: (id) => ipcRenderer.invoke("variants:resume-online", { id }),
  onReaderClosing: (callback) => {
    const listener = () => callback();
    ipcRenderer.on("reader:request-close-position", listener);
    return () => ipcRenderer.removeListener("reader:request-close-position", listener);
  },
  sendReaderClosingPosition: (position) => ipcRenderer.send("reader:closing-position", position),
  fetchPageHtml: (url) => ipcRenderer.invoke("pages:fetch-html", { url }),
  fetch8sePageHtml: (url) => ipcRenderer.invoke("pages:fetch-8se-html", { url }),
  identifyComic: (url) => ipcRenderer.invoke("comics:identify", { url }),
  chooseComicDirectory: () => ipcRenderer.invoke("comics:choose-directory"),
  prepareComic: (url) => ipcRenderer.invoke("comics:prepare", { url }),
  startComicBook: (url, selectedOrders) => ipcRenderer.invoke("comics:start", { url, selectedOrders }),
  resumeComicBook: (retryIncomplete) => ipcRenderer.invoke("comics:resume", { retryIncomplete }),
  verifyComicBook: () => ipcRenderer.invoke("comics:verify"),
  pauseComicDownload: () => ipcRenderer.invoke("comics:stop"),
  openComicOutput: () => ipcRenderer.invoke("comics:open-output"),
  getComicThumbnail: (order, number, size = "small") => ipcRenderer.invoke("comics:thumbnail", { order, number, size }),
  openComicChapterFolder: (order) => ipcRenderer.invoke("comics:open-chapter-folder", { order }),
  getComicOutcome: () => ipcRenderer.invoke("comics:outcome"),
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
  snapshotBrowserPage: () => ipcRenderer.invoke('browser:snapshot'),
  readBrowserPage: (url,context={}) => ipcRenderer.invoke('browser:read-page',{url,pageNumber:context.pageNumber,collectionId:context.collectionId}),
  recordPaginationDiagnostic: record => ipcRenderer.invoke('pagination:diagnostic',record),
  cancelPagination: id => ipcRenderer.invoke('pagination:cancel',id),
  registerBrowserPreviews: payload=>ipcRenderer.invoke('browser:preview-register',payload),
  onBrowserPreviewState: callback=>{const listener=(_event,state)=>callback(state);ipcRenderer.on('browser:preview-state',listener);return ()=>ipcRenderer.removeListener('browser:preview-state',listener);},
  getDownloadDirectory: () => ipcRenderer.invoke("folders:get-current"),
  chooseDownloadDirectory: () => ipcRenderer.invoke("folders:choose"),
  startDownload: (payload) => ipcRenderer.invoke("downloads:start", payload),
  startGalleryDownload: (payload) => ipcRenderer.invoke("gallery-download:start", payload),
  prepareGalleryCache: payload => ipcRenderer.invoke('gallery-cache:prepare', payload),
  cancelGalleryCache: () => ipcRenderer.invoke('gallery-cache:cancel'),
  discardGalleryCache: id => ipcRenderer.invoke('gallery-cache:discard', id),
  listGalleryDownloads: (galleryUrl = null) => ipcRenderer.invoke("gallery-download:list", { galleryUrl }),
  resumeGalleryDownload: (taskId, requestId) => ipcRenderer.invoke("gallery-download:resume", { taskId, requestId }),
  pauseGalleryDownload: () => ipcRenderer.invoke("gallery-download:pause"),
  cancelGalleryDownload: () => ipcRenderer.invoke("gallery-download:cancel"),
  getGalleryDownloadStatus: (galleryUrl, requestId, taskId = null) => ipcRenderer.invoke("gallery-download:status", { galleryUrl, requestId, taskId }),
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
