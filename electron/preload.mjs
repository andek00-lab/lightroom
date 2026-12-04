import { contextBridge } from 'electron';

contextBridge.exposeInMainWorld('photoclipDesktop', {
  platform: process.platform,
  isDesktop: true,
});
