const { contextBridge, ipcRenderer } = require("electron");

const api = {
  isDesktop: true,
  platform: process.platform,
  electronVersion: process.versions.electron,
  probeImageCandidates: (payload) => ipcRenderer.invoke("images:probe", payload),
  getThumbnailSize: () => ipcRenderer.invoke("preferences:get-thumbnail-size"),
  setThumbnailSize: (value) => ipcRenderer.invoke("preferences:set-thumbnail-size", value),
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
  onImageProbeProgress: (callback) => {
    const listener = (_event, progress) => callback(progress);
    ipcRenderer.on("images:probe-progress", listener);
    return () => ipcRenderer.removeListener("images:probe-progress", listener);
  }
};

contextBridge.exposeInMainWorld("tuxiaDesktop", Object.freeze(api));
