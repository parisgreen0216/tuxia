const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld("tuxiaDesktop", Object.freeze({
  isDesktop: true,
  platform: process.platform,
  electronVersion: process.versions.electron
}));
