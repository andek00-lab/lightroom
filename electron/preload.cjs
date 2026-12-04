const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('photoclipDesktop', {
  platform: process.platform,
  isDesktop: true,
});
