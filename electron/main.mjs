import { app, BrowserWindow, Menu, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';

const APP_NAME = 'PhotoClip Pro';
const PREFERRED_PORTS = [41731, 41732, 41733, 41734, 41735, 0];

let mainWindow = null;
let activeHttpServer = null;

function resolveEnvFilePath(appRoot) {
  const candidates = [
    path.join(app.getPath('userData'), '.env'),
    path.join(path.dirname(process.execPath), '.env'),
    path.join(appRoot, '.env'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

async function startEmbeddedBackend(appRoot) {
  process.env.NODE_ENV = 'production';
  process.env.PHOTOCLIP_EMBEDDED = '1';
  process.env.PHOTOCLIP_HOST = '127.0.0.1';
  process.env.PHOTOCLIP_APP_ROOT = appRoot;
  process.env.PHOTOCLIP_CACHE_DIR = path.join(app.getPath('userData'), 'models-cache');
  process.env.PHOTOCLIP_MCP_DISCOVERY_PATH = path.join(app.getPath('userData'), 'mcp-bridge.json');
  process.env.PHOTOCLIP_ENV_PATH = resolveEnvFilePath(appRoot);

  const serverModulePath = path.join(appRoot, 'dist-electron', 'server.mjs');
  const { startServer } = await import(pathToFileURL(serverModulePath).href);

  let lastErr = null;
  for (const candidatePort of PREFERRED_PORTS) {
    try {
      const started = await startServer(candidatePort);
      activeHttpServer = started.server;
      return started.port;
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Nie udało się uruchomić lokalnego serwera PhotoClip Pro.');
}

function installPolishMenu(win) {
  const template = [
    {
      label: 'Plik',
      submenu: [
        {
          label: 'Otwórz folder modeli AI',
          click: () => {
            const dir = path.join(app.getPath('userData'), 'models-cache');
            fs.mkdirSync(dir, { recursive: true });
            shell.openPath(dir);
          },
        },
        {
          label: 'Otwórz folder konfiguracji (.env)',
          click: () => {
            shell.openPath(app.getPath('userData'));
          },
        },
        { type: 'separator' },
        { label: 'Zakończ', role: 'quit' },
      ],
    },
    {
      label: 'Widok',
      submenu: [
        { label: 'Odśwież', role: 'reload' },
        { label: 'Pełny ekran', role: 'togglefullscreen' },
        { type: 'separator' },
        { label: 'Narzędzia deweloperskie', role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Pomoc',
      submenu: [
        {
          label: 'PhotoClip Pro — Dokumentacja lokalna',
          click: () => {
            win.webContents.executeJavaScript(
              'console.info("PhotoClip Pro Desktop (Windows)")'
            ).catch(() => {});
          },
        },
      ],
    },
  ];
  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

async function createMainWindow() {
  const appRoot = app.getAppPath();
  const port = await startEmbeddedBackend(appRoot);
  const iconPath = path.join(appRoot, 'build', 'icon.png');

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 920,
    minWidth: 1080,
    minHeight: 700,
    title: APP_NAME,
    backgroundColor: '#121214',
    autoHideMenuBar: true,
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      preload: path.join(appRoot, 'electron', 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  installPolishMenu(mainWindow);

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:')) {
      return { action: 'allow' };
    }
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  mainWindow.webContents.session.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({
      title: 'Zapisz eksportowany plik — PhotoClip Pro',
    });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadURL(`http://127.0.0.1:${port}/`);
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    createMainWindow().catch((err) => {
      console.error('[PhotoClip Desktop Startup Error]', err);
      app.quit();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    if (activeHttpServer) {
      try {
        activeHttpServer.close();
      } catch {
        // ignore close error
      }
      activeHttpServer = null;
    }
  });
}
