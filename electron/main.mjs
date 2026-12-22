import { app, BrowserWindow, ipcMain, Menu, safeStorage, shell } from 'electron';
import { execFileSync, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const APP_NAME = 'PhotoClip Pro';
const PREFERRED_PORTS = [41731, 41732, 41733, 41734, 41735, 0];
const EXPECTED_MCP_TOOLS = [
  'get_capabilities',
  'get_active_project',
  'get_image_preview',
  'get_editor_settings',
  'get_histogram',
  'apply_adjustments',
  'undo',
  'redo',
];

let mainWindow = null;
let activeHttpServer = null;
let embeddedPort = 0;
let embeddedUiToken = '';
let cachedAppRoot = '';

// Managed local MCP server process state (kept strictly in Electron main process memory)
let managedMode = 'none'; // 'none' | 'stdio' | 'streamable-http'
let managedChild = null; // ChildProcess for streamable-http
let managedStdioClient = null;
let managedStdioTransport = null;
let managedStdioPid = null;
let managedHttpToken = '';
let managedHttpPort = 41741;
let managedStartedAt = null;
let managedLastError = null;
const managedRecentLogs = [];

function sanitizeLogLine(raw) {
  return String(raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/"token"\s*:\s*"[^"]*"/gi, '"token":"[REDACTED]"')
    .replace(/\b[a-f0-9]{32,}\b/gi, '[REDACTED_HEX]')
    .trim();
}

function pushManagedLog(line) {
  const clean = sanitizeLogLine(line);
  if (!clean) return;
  managedRecentLogs.unshift(`[${new Date().toLocaleTimeString('pl-PL')}] ${clean}`);
  if (managedRecentLogs.length > 25) {
    managedRecentLogs.length = 25;
  }
}

function getDiscoveryFilePath() {
  return path.join(app.getPath('userData'), 'mcp-bridge.json');
}

function resolveMcpServerScriptPath(appRoot) {
  const candidates = [
    process.resourcesPath
      ? path.join(process.resourcesPath, 'mcp', 'lumina-mcp-server.mjs')
      : null,
    process.resourcesPath
      ? path.join(process.resourcesPath, 'app.asar.unpacked', 'dist-electron', 'lumina-mcp-server.mjs')
      : null,
    appRoot ? path.join(appRoot, 'dist-electron', 'lumina-mcp-server.mjs') : null,
  ].filter(Boolean);

  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      // continue checking
    }
  }
  return candidates[0] || path.join(appRoot || process.cwd(), 'dist-electron', 'lumina-mcp-server.mjs');
}

function verifyDiscoveryAclQuick(filePath) {
  try {
    if (!fs.existsSync(filePath)) return false;
    if (process.platform !== 'win32') {
      const mode = fs.statSync(filePath).mode & 0o777;
      return (mode & 0o077) === 0;
    }
    const aclOut = execFileSync('icacls', [filePath], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 2500,
    });
    return !/(Everyone|Wszyscy|BUILTIN\\Users|NT AUTHORITY\\Authenticated Users)/i.test(aclOut);
  } catch {
    return false;
  }
}

function getManagedServerStatus() {
  const scriptPath = resolveMcpServerScriptPath(cachedAppRoot || app.getAppPath());
  const scriptExists = fs.existsSync(scriptPath);
  const discoveryPath = getDiscoveryFilePath();
  const discoveryFileExists = fs.existsSync(discoveryPath);

  const stdioAlive = Boolean(managedStdioTransport && managedStdioClient);
  const httpAlive = Boolean(managedChild && managedChild.exitCode === null && !managedChild.killed);
  const running =
    managedMode === 'stdio'
      ? stdioAlive
      : managedMode === 'streamable-http'
        ? httpAlive
        : false;

  const pid =
    managedMode === 'stdio'
      ? managedStdioPid
      : managedMode === 'streamable-http'
        ? managedChild?.pid ?? null
        : null;

  return {
    supported: true,
    running,
    transport: running ? managedMode : 'none',
    pid: running ? pid : null,
    serverScriptPath: scriptPath,
    serverScriptExists: scriptExists,
    discoveryPath,
    discoveryFileExists,
    aclVerified: discoveryFileExists ? verifyDiscoveryAclQuick(discoveryPath) : false,
    httpUrl:
      running && managedMode === 'streamable-http'
        ? `http://127.0.0.1:${managedHttpPort}/mcp`
        : null,
    lastError: managedLastError,
    startedAt: running ? managedStartedAt : null,
    recentLogs: [...managedRecentLogs],
  };
}

function emitManagedStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send('mcp:status-changed', getManagedServerStatus());
    } catch {
      // ignore if window closing
    }
  }
}

async function stopManagedMcpServer() {
  const prevChild = managedChild;
  const prevClient = managedStdioClient;
  const prevTransport = managedStdioTransport;

  managedMode = 'none';
  managedChild = null;
  managedStdioClient = null;
  managedStdioTransport = null;
  managedStdioPid = null;
  managedHttpToken = '';
  managedStartedAt = null;

  if (prevClient) {
    try {
      await prevClient.close();
    } catch {
      // ignore
    }
  }
  if (prevTransport) {
    try {
      await prevTransport.close();
    } catch {
      // ignore
    }
  }
  if (prevChild && prevChild.exitCode === null) {
    try {
      prevChild.kill('SIGTERM');
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (prevChild.exitCode === null) prevChild.kill('SIGKILL');
      } catch {
        // ignore
      }
    }, 1200);
  }

  pushManagedLog('Zatrzymano zarządzany proces serwera MCP.');
  emitManagedStatus();
  return getManagedServerStatus();
}

async function startManagedMcpServer(transportMode = 'stdio') {
  const mode = transportMode === 'streamable-http' ? 'streamable-http' : 'stdio';
  await stopManagedMcpServer();
  managedLastError = null;

  const scriptPath = resolveMcpServerScriptPath(cachedAppRoot || app.getAppPath());
  if (!fs.existsSync(scriptPath)) {
    managedLastError = `Nie znaleziono samodzielnego pliku serwera MCP poza app.asar: ${scriptPath}`;
    pushManagedLog(managedLastError);
    emitManagedStatus();
    throw new Error(managedLastError);
  }

  const discoveryPath = getDiscoveryFilePath();

  if (mode === 'stdio') {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [scriptPath],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
      },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'lumina-desktop-supervisor', version: '1.0.0' });

    if (transport.stderr) {
      transport.stderr.on('data', (chunk) => {
        for (const line of chunk.toString('utf8').split(/\r?\n/)) {
          pushManagedLog(line);
        }
        emitManagedStatus();
      });
    }

    transport.onclose = () => {
      if (managedStdioTransport === transport) {
        managedMode = 'none';
        managedStdioClient = null;
        managedStdioTransport = null;
        managedStdioPid = null;
        managedStartedAt = null;
        emitManagedStatus();
      }
    };

    try {
      await client.connect(transport);
      await client.listTools();
      managedStdioTransport = transport;
      managedStdioClient = client;
      managedStdioPid = transport.pid ?? null;
      managedMode = 'stdio';
      managedStartedAt = Date.now();
      pushManagedLog(`Uruchomiono serwer MCP (stdio, PID ${managedStdioPid ?? '?'}) w środowisku Electron Node.`);
      emitManagedStatus();
      return getManagedServerStatus();
    } catch (err) {
      managedLastError = err instanceof Error ? err.message : String(err);
      await client.close().catch(() => {});
      await transport.close().catch(() => {});
      pushManagedLog(`Błąd uruchamiania serwera MCP (stdio): ${managedLastError}`);
      emitManagedStatus();
      throw err;
    }
  }

  // Streamable HTTP mode (strictly 127.0.0.1 + per-session Bearer token in memory)
  managedHttpToken = crypto.randomBytes(24).toString('hex');
  const child = spawn(process.execPath, [scriptPath, '--http'], {
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
      LUMINA_MCP_HTTP_PORT: String(managedHttpPort),
      LUMINA_MCP_HTTP_TOKEN: managedHttpToken,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  managedChild = child;

  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(new Error('Przekroczono czas uruchamiania lokalnego serwera MCP HTTP.'));
      }
    }, 6000);

    const onOutput = (chunk) => {
      const text = chunk.toString('utf8');
      for (const line of text.split(/\r?\n/)) {
        pushManagedLog(line);
      }
      if (!settled && text.includes('127.0.0.1')) {
        settled = true;
        clearTimeout(timer);
        resolve();
      }
    };

    child.stdout?.on('data', onOutput);
    child.stderr?.on('data', onOutput);

    child.once('exit', (code) => {
      if (managedChild === child) {
        managedMode = 'none';
        managedChild = null;
        managedHttpToken = '';
        managedStartedAt = null;
        emitManagedStatus();
      }
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Serwer MCP HTTP zakończył działanie przedwcześnie (kod ${code}).`));
      }
    });
  }).catch(async (err) => {
    managedLastError = err instanceof Error ? err.message : String(err);
    await stopManagedMcpServer();
    throw err;
  });

  managedMode = 'streamable-http';
  managedStartedAt = Date.now();
  pushManagedLog(`Uruchomiono serwer MCP HTTP na 127.0.0.1:${managedHttpPort}/mcp (PID ${child.pid ?? '?'}).`);
  emitManagedStatus();
  return getManagedServerStatus();
}

async function runMcpDiagnostics() {
  const started = Date.now();
  const scriptPath = resolveMcpServerScriptPath(cachedAppRoot || app.getAppPath());
  const scriptExists = fs.existsSync(scriptPath);
  const discoveryPath = getDiscoveryFilePath();
  const discoveryFileExists = fs.existsSync(discoveryPath);
  const aclVerified = discoveryFileExists ? verifyDiscoveryAclQuick(discoveryPath) : false;

  let bridgeEnabled = false;
  let uiConnected = false;
  if (embeddedPort > 0 && embeddedUiToken) {
    try {
      const stResp = await fetch(`http://127.0.0.1:${embeddedPort}/api/mcp/ui/status`, {
        headers: {
          'X-Lumina-UI': '1',
          Authorization: `Bearer ${embeddedUiToken}`,
        },
      });
      if (stResp.ok) {
        const stJson = await stResp.json();
        bridgeEnabled = Boolean(stJson.bridgeEnabled);
        uiConnected = Number(stJson.connectedClients || 0) > 0;
      }
    } catch {
      // ignore status probe error
    }
  }

  const transportUsed =
    managedMode === 'streamable-http' && managedChild && managedChild.exitCode === null
      ? 'streamable-http'
      : 'stdio';

  if (!scriptExists) {
    return {
      ok: false,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      transport: transportUsed,
      runtimeExecutable: process.execPath,
      usingBundledElectronNode: true,
      serverScriptPath: scriptPath,
      serverScriptExists: false,
      discoveryPath,
      discoveryFileExists,
      aclVerified,
      bridgeEnabled,
      uiConnected,
      toolsCount: 0,
      expectedToolsCount: EXPECTED_MCP_TOOLS.length,
      toolsFound: [],
      missingTools: [...EXPECTED_MCP_TOOLS],
      capabilitiesOk: false,
      summary: 'Nie znaleziono spakowanego serwera MCP poza app.asar.',
      error: `Brak pliku: ${scriptPath}`,
    };
  }

  let tempClient = null;
  let tempTransport = null;
  try {
    let toolsList = [];
    let capabilitiesOk = false;

    if (transportUsed === 'stdio' && managedStdioClient && managedStdioTransport) {
      const listRes = await managedStdioClient.listTools();
      toolsList = listRes.tools.map((t) => t.name);
      if (bridgeEnabled && uiConnected) {
        const cap = await managedStdioClient.callTool({ name: 'get_capabilities', arguments: {} });
        capabilitiesOk = !cap.isError;
      }
    } else if (transportUsed === 'streamable-http' && managedHttpToken) {
      tempTransport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${managedHttpPort}/mcp`),
        {
          requestInit: {
            headers: {
              Authorization: `Bearer ${managedHttpToken}`,
            },
          },
        }
      );
      tempClient = new Client({ name: 'lumina-desktop-diagnostics', version: '1.0.0' });
      await tempClient.connect(tempTransport);
      const listRes = await tempClient.listTools();
      toolsList = listRes.tools.map((t) => t.name);
      if (bridgeEnabled && uiConnected) {
        const cap = await tempClient.callTool({ name: 'get_capabilities', arguments: {} });
        capabilitiesOk = !cap.isError;
      }
    } else {
      tempTransport = new StdioClientTransport({
        command: process.execPath,
        args: [scriptPath],
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
        },
        stderr: 'pipe',
      });
      tempClient = new Client({ name: 'lumina-desktop-diagnostics', version: '1.0.0' });
      await tempClient.connect(tempTransport);
      const listRes = await tempClient.listTools();
      toolsList = listRes.tools.map((t) => t.name);
      if (bridgeEnabled && uiConnected) {
        const cap = await tempClient.callTool({ name: 'get_capabilities', arguments: {} });
        capabilitiesOk = !cap.isError;
      }
    }

    const toolsFound = toolsList.filter((n) => EXPECTED_MCP_TOOLS.includes(n));
    const missingTools = EXPECTED_MCP_TOOLS.filter((n) => !toolsFound.includes(n));
    const ok =
      missingTools.length === 0 &&
      scriptExists &&
      (!bridgeEnabled || (discoveryFileExists && capabilitiesOk));

    const summary =
      missingTools.length > 0
        ? `Brakujące narzędzia MCP: ${missingTools.join(', ')}`
        : bridgeEnabled
          ? capabilitiesOk
            ? `Połączenie sprawne: ${toolsFound.length}/${EXPECTED_MCP_TOOLS.length} narzędzi aktywnych, plik odkrywania ${aclVerified ? 'zabezpieczony ACL' : 'istnieje'}.`
            : `Serwer MCP zarejestrował ${toolsFound.length}/${EXPECTED_MCP_TOOLS.length} narzędzi, ale bridge nie odpowiedział na get_capabilities.`
          : `Zweryfikowano ${toolsFound.length}/${EXPECTED_MCP_TOOLS.length} narzędzi przez wbudowany runtime Electron. Włącz bridge powyżej, aby połączyć projekt.`;

    return {
      ok,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      transport: transportUsed,
      runtimeExecutable: process.execPath,
      usingBundledElectronNode: true,
      serverScriptPath: scriptPath,
      serverScriptExists: true,
      discoveryPath,
      discoveryFileExists,
      aclVerified,
      bridgeEnabled,
      uiConnected,
      toolsCount: toolsFound.length,
      expectedToolsCount: EXPECTED_MCP_TOOLS.length,
      toolsFound,
      missingTools,
      capabilitiesOk,
      summary,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      checkedAt: new Date().toISOString(),
      durationMs: Date.now() - started,
      transport: transportUsed,
      runtimeExecutable: process.execPath,
      usingBundledElectronNode: true,
      serverScriptPath: scriptPath,
      serverScriptExists: scriptExists,
      discoveryPath,
      discoveryFileExists,
      aclVerified,
      bridgeEnabled,
      uiConnected,
      toolsCount: 0,
      expectedToolsCount: EXPECTED_MCP_TOOLS.length,
      toolsFound: [],
      missingTools: [...EXPECTED_MCP_TOOLS],
      capabilitiesOk: false,
      summary: `Test połączenia MCP nie powiódł się: ${msg}`,
      error: msg,
    };
  } finally {
    await tempClient?.close().catch(() => {});
    await tempTransport?.close().catch(() => {});
  }
}

function buildClientConfigSnippet(options = {}) {
  const mode = options?.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
  const scriptPath = resolveMcpServerScriptPath(cachedAppRoot || app.getAppPath());
  const discoveryPath = getDiscoveryFilePath();

  if (mode === 'streamable-http') {
    const snippet = {
      mcpServers: {
        'lumina-studio-pro': {
          url: `http://127.0.0.1:${managedHttpPort}/mcp`,
          headers: {
            Authorization: 'Bearer <USTAW_LUMINA_MCP_HTTP_TOKEN>',
          },
        },
      },
    };
    return {
      transport: 'streamable-http',
      json: JSON.stringify(snippet, null, 2),
      command: process.execPath,
      args: [scriptPath, '--http'],
      discoveryPath,
      note: 'Dla klientów wymagających HTTP (127.0.0.1). Ze względów bezpieczeństwa token sesji nie jest kopiowany automatycznie — zalecany jest transport stdio.',
    };
  }

  const snippet = {
    mcpServers: {
      'lumina-studio-pro': {
        command: process.execPath,
        args: [scriptPath],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
        },
      },
    },
  };

  return {
    transport: 'stdio',
    json: JSON.stringify(snippet, null, 2),
    command: process.execPath,
    args: [scriptPath],
    discoveryPath,
    note: 'Konfiguracja wykorzystuje wbudowany runtime Electron (bez osobnej instalacji Node.js) i rzeczywistą ścieżkę userData bez ujawniania tokenu sesyjnego.',
  };
}

function assertTrustedSender(event) {
  const frameUrl = event.senderFrame?.url || '';
  if (!embeddedPort || !frameUrl.startsWith(`http://127.0.0.1:${embeddedPort}/`)) {
    throw new Error('Odrzucono nieautoryzowane wywołanie IPC.');
  }
}

function registerMcpIpcHandlers() {
  ipcMain.handle('mcp:get-ui-token', (event) => {
    assertTrustedSender(event);
    return embeddedUiToken;
  });

  ipcMain.handle('mcp:get-server-status', (event) => {
    assertTrustedSender(event);
    return getManagedServerStatus();
  });

  ipcMain.handle('mcp:start-server', async (event, options) => {
    assertTrustedSender(event);
    const transport = options?.transport === 'streamable-http' ? 'streamable-http' : 'stdio';
    return await startManagedMcpServer(transport);
  });

  ipcMain.handle('mcp:stop-server', async (event) => {
    assertTrustedSender(event);
    return await stopManagedMcpServer();
  });

  ipcMain.handle('mcp:test-connection', async (event) => {
    assertTrustedSender(event);
    return await runMcpDiagnostics();
  });

  ipcMain.handle('mcp:get-client-config', (event, options) => {
    assertTrustedSender(event);
    return buildClientConfigSnippet(options);
  });
}

function resolveEnvFilePath(appRoot) {
  const candidates = [
    path.join(app.getPath('userData'), '.env'),
    path.join(path.dirname(process.execPath), '.env'),
    path.join(appRoot, '.env'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || candidates[0];
}

async function startEmbeddedBackend(appRoot) {
  cachedAppRoot = appRoot;
  process.env.NODE_ENV = 'production';
  process.env.PHOTOCLIP_EMBEDDED = '1';
  process.env.PHOTOCLIP_DESKTOP_IPC = '1';
  process.env.PHOTOCLIP_HOST = '127.0.0.1';
  process.env.PHOTOCLIP_APP_ROOT = appRoot;
  process.env.PHOTOCLIP_CACHE_DIR = path.join(app.getPath('userData'), 'models-cache');
  process.env.PHOTOCLIP_MCP_DISCOVERY_PATH = getDiscoveryFilePath();
  process.env.PHOTOCLIP_ANDY_AUTH_PATH = path.join(app.getPath('userData'), 'andy-engine-auth.json');
  process.env.PHOTOCLIP_SIWC_AUTH_PATH = path.join(app.getPath('userData'), 'siwc-auth.json');
  process.env.PHOTOCLIP_ENV_PATH = resolveEnvFilePath(appRoot);

  // Allowlisted system browser launcher for official OpenAI SIWC OAuth flow only
  globalThis.__luminaDesktopOpenExternalBridge = {
    openExternal: async (rawUrl) => {
      try {
        const parsed = new URL(String(rawUrl || ''));
        if (
          parsed.protocol === 'https:' &&
          (parsed.hostname === 'auth.openai.com' || parsed.hostname === 'chatgpt.com')
        ) {
          await shell.openExternal(parsed.toString());
          return true;
        }
      } catch {
        // ignore invalid url
      }
      return false;
    },
  };

  // In-process secret storage bridge for server/andyEngineClient.ts & server/siwcAuthClient.ts (never exposed to renderer)
  globalThis.__luminaAndySecretBridge = {
    isEncryptionAvailable: () => {
      try {
        return Boolean(safeStorage?.isEncryptionAvailable?.());
      } catch {
        return false;
      }
    },
    encryptString: (plainText) => {
      if (!safeStorage?.isEncryptionAvailable?.()) {
        throw new Error('Electron safeStorage encryption is unavailable');
      }
      return safeStorage.encryptString(String(plainText)).toString('base64');
    },
    decryptString: (cipherBase64) => {
      if (!safeStorage?.isEncryptionAvailable?.()) {
        throw new Error('Electron safeStorage encryption is unavailable');
      }
      const buf = Buffer.from(String(cipherBase64), 'base64');
      return safeStorage.decryptString(buf);
    },
  };

  const serverModulePath = path.join(appRoot, 'dist-electron', 'server.mjs');
  const { startServer } = await import(pathToFileURL(serverModulePath).href);

  let lastErr = null;
  for (const candidatePort of PREFERRED_PORTS) {
    try {
      const started = await startServer(candidatePort);
      activeHttpServer = started.server;
      embeddedPort = started.port;
      embeddedUiToken = started.uiToken || '';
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

  const localOrigin = `http://127.0.0.1:${port}`;
  function isEditorOrigin(url) {
    try { return new URL(url).origin === localOrigin; } catch { return false; }
  }
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isEditorOrigin(url)) event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isEditorOrigin(url)) return { action: 'allow' };
    try {
      if (new URL(url).protocol === 'https:') shell.openExternal(url).catch(() => {});
    } catch { /* malformed URL */ }
    return { action: 'deny' };
  });

  mainWindow.webContents.session.on('will-download', (_event, item) => {
    item.setSaveDialogOptions({
      title: 'Zapisz eksportowany plik — PhotoClip Pro',
    });
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
    void stopManagedMcpServer();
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
    registerMcpIpcHandlers();
    createMainWindow().catch((err) => {
      console.error('[PhotoClip Desktop Startup Error]', err);
      app.quit();
    });
  });

  app.on('before-quit', () => {
    void stopManagedMcpServer();
  });

  app.on('window-all-closed', () => {
    void stopManagedMcpServer();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('will-quit', () => {
    void stopManagedMcpServer();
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
