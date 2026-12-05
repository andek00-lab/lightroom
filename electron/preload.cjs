const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('photoclipDesktop', {
  platform: process.platform,
  isDesktop: true,
  mcp: {
    getUiToken: () => ipcRenderer.invoke('mcp:get-ui-token'),
    getServerStatus: () => ipcRenderer.invoke('mcp:get-server-status'),
    startServer: (options) => ipcRenderer.invoke('mcp:start-server', options ?? {}),
    stopServer: () => ipcRenderer.invoke('mcp:stop-server'),
    testConnection: () => ipcRenderer.invoke('mcp:test-connection'),
    getClientConfig: (options) => ipcRenderer.invoke('mcp:get-client-config', options ?? {}),
    onStatusChanged: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, status) => callback(status);
      ipcRenderer.on('mcp:status-changed', listener);
      return () => {
        ipcRenderer.removeListener('mcp:status-changed', listener);
      };
    },
  },
});
