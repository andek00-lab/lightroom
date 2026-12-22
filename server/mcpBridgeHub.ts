import crypto from "crypto";
import { execFileSync } from "child_process";
import type { Express, NextFunction, Request, Response } from "express";
import fs from "fs";
import os from "os";
import path from "path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  MCP_TOOL_NAMES,
  McpBridgeCommandRequest,
  McpBridgeCommandResponse,
  McpDiagnosticsResult,
  McpToolName,
} from "../src/shared/mcpContract";

interface PendingBridgeCall {
  requestId: string;
  tool: McpToolName;
  clientId: string;
  resolve: (resp: McpBridgeCommandResponse) => void;
  timer: ReturnType<typeof setTimeout>;
}

export interface McpBridgeHubOptions {
  getPort: () => number;
  getAppRoot?: () => string;
  uiTokenOverride?: string;
}

export interface McpBridgeHubHandle {
  cleanup: () => void;
  setEnabled: (enabled: boolean) => void;
  getUiToken: () => string;
  uiAuthMiddlewares: Array<(req: Request, res: Response, next: NextFunction) => unknown>;
  getStatus: () => {
    bridgeEnabled: boolean;
    connectedClients: number;
    boundPort: number;
    host: string;
    discoveryPath: string;
    discoveryFileExists: boolean;
    aclVerified: boolean;
  };
}

export function isLoopbackAddress(remoteAddress?: string | null): boolean {
  if (!remoteAddress) return false;
  return (
    remoteAddress === "127.0.0.1" ||
    remoteAddress === "::1" ||
    remoteAddress === "::ffff:127.0.0.1"
  );
}

export function resolveMcpDiscoveryPath(): string {
  if (process.env.PHOTOCLIP_MCP_DISCOVERY_PATH) {
    return path.resolve(process.env.PHOTOCLIP_MCP_DISCOVERY_PATH);
  }
  if (process.env.PHOTOCLIP_CACHE_DIR) {
    return path.join(path.dirname(path.resolve(process.env.PHOTOCLIP_CACHE_DIR)), "mcp-bridge.json");
  }
  if (process.platform === "win32" && process.env.APPDATA) {
    return path.join(process.env.APPDATA, "photoclip-pro", "mcp-bridge.json");
  }
  return path.join(os.homedir(), ".photoclip-pro", "mcp-bridge.json");
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function hardenDiscoveryFilePermissions(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;

    if (process.platform !== "win32") {
      fs.chmodSync(filePath, 0o600);
      const mode = fs.statSync(filePath).mode & 0o777;
      return (mode & 0o077) === 0;
    }

    // Windows ACL hardening: disable inheritance and grant Full Control ONLY to current user SID
    const whoamiOut = execFileSync("whoami", ["/user", "/fo", "csv", "/nh"], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    });
    const sidMatch = whoamiOut.match(/S-1-\d+(?:-\d+)+/);
    if (!sidMatch) return false;
    const sid = sidMatch[0];

    execFileSync(
      "icacls",
      [filePath, "/inheritance:r", "/grant:r", `*${sid}:F`],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 3000,
      }
    );

    const aclOut = execFileSync("icacls", [filePath], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    });
    const forbiddenPrincipals = /(Everyone|Wszyscy|BUILTIN\\Users|NT AUTHORITY\\Authenticated Users)/i;
    return !forbiddenPrincipals.test(aclOut);
  } catch {
    return false;
  }
}

export function verifyDiscoveryFilePermissions(filePath: string): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    if (process.platform !== "win32") {
      const mode = fs.statSync(filePath).mode & 0o777;
      return (mode & 0o077) === 0;
    }
    const aclOut = execFileSync("icacls", [filePath], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 3000,
    });
    const forbiddenPrincipals = /(Everyone|Wszyscy|BUILTIN\\Users|NT AUTHORITY\\Authenticated Users)/i;
    return !forbiddenPrincipals.test(aclOut);
  } catch {
    return false;
  }
}

function isSameOriginHeader(req: Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsedOrigin = new URL(origin);
    const forwardedHost = Array.isArray(req.headers["x-forwarded-host"])
      ? req.headers["x-forwarded-host"][0]
      : req.headers["x-forwarded-host"];
    const expectedHost = ((process.env.PHOTOCLIP_EMBEDDED === "1" ? undefined : forwardedHost) || req.headers.host || "").split(",")[0].trim();
    if (!expectedHost) return false;
    return parsedOrigin.host === expectedHost;
  } catch {
    return false;
  }
}

export function attachMcpBridgeHub(
  app: Express,
  opts: McpBridgeHubOptions
): McpBridgeHubHandle {
  let bridgeEnabled = false;
  let bridgeSecret = crypto.randomBytes(24).toString("hex");
  const uiSessionToken =
    opts.uiTokenOverride && opts.uiTokenOverride.length >= 24
      ? opts.uiTokenOverride
      : crypto.randomBytes(24).toString("hex");
  let lastAclVerified = false;
  const discoveryPath = resolveMcpDiscoveryPath();

  const activeStreams = new Map<string, Response>();
  const pendingCalls = new Map<string, PendingBridgeCall>();

  const removeDiscoveryFile = () => {
    lastAclVerified = false;
    try {
      if (fs.existsSync(discoveryPath)) {
        fs.unlinkSync(discoveryPath);
      }
    } catch {
      // ignore cleanup error
    }
  };

  const writeDiscoveryFile = () => {
    try {
      const dir = path.dirname(discoveryPath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const port = opts.getPort();
      const payload = {
        url: `http://127.0.0.1:${port}`,
        token: bridgeSecret,
        pid: process.pid,
        enabled: true,
        updatedAt: new Date().toISOString(),
      };
      fs.writeFileSync(discoveryPath, JSON.stringify(payload, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      lastAclVerified = hardenDiscoveryFilePermissions(discoveryPath);
    } catch (err) {
      lastAclVerified = false;
      console.error("[Lumina MCP Bridge] Nie udało się zapisać pliku odkrywania bridge:", err);
    }
  };

  // Ensure stale discovery files from previous crashes are cleared on boot
  removeDiscoveryFile();

  const cancelAllPending = (code: "MCP_DISABLED" | "BRIDGE_UNAVAILABLE", message: string) => {
    for (const [reqId, pending] of pendingCalls.entries()) {
      clearTimeout(pending.timer);
      pendingCalls.delete(reqId);
      pending.resolve({
        requestId: reqId,
        ok: false,
        error: { code, message },
        durationMs: 0,
      });
    }
  };

  const setEnabled = (enabled: boolean) => {
    const next = Boolean(enabled);
    if (next && !bridgeEnabled) {
      bridgeSecret = crypto.randomBytes(24).toString("hex");
      bridgeEnabled = true;
      writeDiscoveryFile();
    } else if (!next) {
      bridgeEnabled = false;
      bridgeSecret = crypto.randomBytes(24).toString("hex");
      removeDiscoveryFile();
      cancelAllPending(
        "MCP_DISABLED",
        "Integracja MCP została wyłączona w Ustawieniach aplikacji Lumina."
      );
    } else if (next && bridgeEnabled) {
      writeDiscoveryFile();
    }
  };

  // Strict UI Route Protection: loopback in embedded mode, Same-Origin check, custom header + UI token
  const requireUiOriginAndLoopback = (req: Request, res: Response, next: NextFunction) => {
    if (process.env.PHOTOCLIP_EMBEDDED === "1" && !isLoopbackAddress(req.socket.remoteAddress)) {
      return res.status(403).json({
        error: "Dostęp do panelu sterowania UI bridge jest ograniczony do localhost (127.0.0.1).",
      });
    }
    if (!isSameOriginHeader(req)) {
      return res.status(403).json({
        error: "Odrzucono żądanie cross-origin do endpointu UI MCP.",
      });
    }
    return next();
  };

  const requireUiHeaderAndToken = (req: Request, res: Response, next: NextFunction) => {
    if (req.headers["x-lumina-ui"] !== "1") {
      return res.status(403).json({
        error: "Brak wymaganego nagłówka uwierzytelniającego sesji UI.",
      });
    }
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!constantTimeTokenMatch(token, uiSessionToken)) {
      return res.status(401).json({
        error: "Nieprawidłowy lub brakujący token sesji UI MCP.",
      });
    }
    return next();
  };

  const requireUiStreamToken = (req: Request, res: Response, next: NextFunction) => {
    const queryToken = typeof req.query.token === "string" ? req.query.token.trim() : "";
    const authHeader = req.headers.authorization || "";
    const headerToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const token = queryToken || headerToken;
    if (!constantTimeTokenMatch(token, uiSessionToken)) {
      return res.status(401).json({
        error: "Nieprawidłowy token strumienia UI MCP.",
      });
    }
    return next();
  };

  // Strict loopback + Bearer token middleware for external local MCP server calls
  const requireLoopbackAndToken = (req: Request, res: Response, next: NextFunction) => {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      return res.status(403).json({
        ok: false,
        error: {
          code: "BRIDGE_UNAVAILABLE",
          message: "Dostęp do Lumina MCP Bridge jest dozwolony wyłącznie z localhost (127.0.0.1).",
        },
      });
    }
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!constantTimeTokenMatch(token, bridgeSecret)) {
      return res.status(401).json({
        ok: false,
        error: {
          code: "BRIDGE_UNAVAILABLE",
          message: "Nieprawidłowy lub wygasły token sesji Lumina MCP Bridge.",
        },
      });
    }
    return next();
  };

  const buildUiStatusPayload = () => {
    const port = opts.getPort();
    const discoveryFileExists = fs.existsSync(discoveryPath);
    return {
      bridgeEnabled,
      connectedClients: activeStreams.size,
      boundPort: port,
      host: "127.0.0.1",
      discoveryPath,
      discoveryFileExists,
      aclVerified: discoveryFileExists ? lastAclVerified : false,
      bridgeUrl: `http://127.0.0.1:${port}`,
    };
  };

  // Web-mode session token bootstrap (disabled when Electron Desktop IPC provides the token directly)
  app.get("/api/mcp/ui/session", requireUiOriginAndLoopback, (req, res) => {
    if (process.env.PHOTOCLIP_DESKTOP_IPC === "1") {
      return res.status(403).json({
        error: "W trybie desktopowym token sesji UI jest przekazywany wyłącznie przez IPC Electron.",
      });
    }
    if (req.headers["x-lumina-ui"] !== "1") {
      return res.status(403).json({
        error: "Wymagany nagłówek X-Lumina-UI.",
      });
    }
    return res.json({ uiToken: uiSessionToken });
  });

  // UI Routes (protected by loopback/origin + X-Lumina-UI + uiSessionToken)
  app.get(
    "/api/mcp/ui/status",
    requireUiOriginAndLoopback,
    requireUiHeaderAndToken,
    (_req, res) => {
      return res.json(buildUiStatusPayload());
    }
  );

  app.post(
    "/api/mcp/ui/config",
    requireUiOriginAndLoopback,
    requireUiHeaderAndToken,
    (req, res) => {
      const body = (req.body ?? {}) as { enabled?: unknown };
      if (typeof body.enabled !== "boolean") {
        return res.status(400).json({ error: "Wymagane pole boolean: enabled." });
      }
      setEnabled(body.enabled);
      return res.json(buildUiStatusPayload());
    }
  );

  app.get(
    "/api/mcp/ui/stream",
    requireUiOriginAndLoopback,
    requireUiStreamToken,
    (req, res) => {
      const clientId =
        typeof req.query.clientId === "string" && req.query.clientId.trim()
          ? req.query.clientId.trim().slice(0, 64)
          : `ui-${crypto.randomBytes(6).toString("hex")}`;

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.flushHeaders?.();

      const prevStream = activeStreams.get(clientId);
      if (prevStream && prevStream !== res) {
        try {
          prevStream.end();
        } catch {
          // ignore
        }
      }
      activeStreams.set(clientId, res);

      res.write(
        `data: ${JSON.stringify({ type: "connected", clientId, bridgeEnabled })}\n\n`
      );

      const keepAlive = setInterval(() => {
        if (!res.writableEnded) {
          res.write(`: keepalive\n\n`);
        }
      }, 15000);

      req.on("close", () => {
        clearInterval(keepAlive);
        if (activeStreams.get(clientId) === res) {
          activeStreams.delete(clientId);
        }
        for (const [reqId, pending] of pendingCalls.entries()) {
          if (pending.clientId === clientId) {
            clearTimeout(pending.timer);
            pendingCalls.delete(reqId);
            pending.resolve({
              requestId: reqId,
              ok: false,
              error: {
                code: "BRIDGE_UNAVAILABLE",
                message: "Okno edytora rozłączyło się przed zakończeniem operacji.",
              },
              durationMs: 0,
            });
          }
        }
      });
    }
  );

  app.post(
    "/api/mcp/ui/result",
    requireUiOriginAndLoopback,
    requireUiHeaderAndToken,
    (req, res) => {
      const body = req.body as McpBridgeCommandResponse | undefined;
      if (!body || typeof body.requestId !== "string") {
        return res.status(400).json({ error: "Brak poprawnego requestId w odpowiedzi bridge." });
      }
      const pending = pendingCalls.get(body.requestId);
      if (!pending) {
        return res.status(200).json({ accepted: false, reason: "expired-or-cancelled" });
      }
      clearTimeout(pending.timer);
      pendingCalls.delete(body.requestId);
      pending.resolve(body);
      return res.json({ accepted: true });
    }
  );

  app.post(
    "/api/mcp/ui/diagnostics",
    requireUiOriginAndLoopback,
    requireUiHeaderAndToken,
    async (_req, res) => {
      const started = Date.now();
      const appRoot = opts.getAppRoot ? opts.getAppRoot() : process.cwd();
      const bundledScript = path.join(appRoot, "dist-electron", "lumina-mcp-server.mjs");
      const devScript = path.join(appRoot, "mcp", "lumina-mcp-server.ts");
      const scriptExists = fs.existsSync(bundledScript);
      const discoveryExists = fs.existsSync(discoveryPath);

      const client = new Client({ name: "lumina-web-diagnostics", version: "1.0.0" });
      let transport: StdioClientTransport | null = null;
      try {
        const useBundled = scriptExists;
        const command = useBundled
          ? process.execPath
          : path.join(appRoot, "node_modules", ".bin", process.platform === "win32" ? "tsx.cmd" : "tsx");
        const args = useBundled ? [bundledScript] : [devScript];

        transport = new StdioClientTransport({
          command,
          args,
          env: {
            ...process.env,
            PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
          },
          stderr: "pipe",
        });

        await client.connect(transport);
        const toolsRes = await client.listTools();
        const toolsFound = toolsRes.tools
          .map((t) => t.name)
          .filter((n): n is McpToolName =>
            (MCP_TOOL_NAMES as readonly string[]).includes(n)
          );
        const missingTools = MCP_TOOL_NAMES.filter((t) => !toolsFound.includes(t));

        let capabilitiesOk = false;
        if (bridgeEnabled && activeStreams.size > 0) {
          const cap = await client.callTool({ name: "get_capabilities", arguments: {} });
          capabilitiesOk = !cap.isError;
        }

        const result: McpDiagnosticsResult = {
          ok: missingTools.length === 0 && (!bridgeEnabled || capabilitiesOk),
          checkedAt: new Date().toISOString(),
          durationMs: Date.now() - started,
          transport: "stdio",
          runtimeExecutable: process.execPath,
          usingBundledElectronNode: Boolean(process.versions.electron),
          serverScriptPath: useBundled ? bundledScript : devScript,
          serverScriptExists: scriptExists || fs.existsSync(devScript),
          discoveryPath,
          discoveryFileExists: discoveryExists,
          aclVerified: discoveryExists ? verifyDiscoveryFilePermissions(discoveryPath) : false,
          bridgeEnabled,
          uiConnected: activeStreams.size > 0,
          toolsCount: toolsFound.length,
          expectedToolsCount: MCP_TOOL_NAMES.length,
          toolsFound,
          missingTools,
          capabilitiesOk,
          summary:
            missingTools.length === 0
              ? `Wykryto ${toolsFound.length}/${MCP_TOOL_NAMES.length} narzędzi MCP.${bridgeEnabled ? (capabilitiesOk ? " Połączenie z bridge aktywne." : " Bridge nie odpowiedział.") : " Włącz MCP, aby przetestować komunikację z projektem."}`
              : `Brakuje narzędzi MCP: ${missingTools.join(", ")}`,
        };
        return res.json(result);
      } catch (err) {
        const result: McpDiagnosticsResult = {
          ok: false,
          checkedAt: new Date().toISOString(),
          durationMs: Date.now() - started,
          transport: "stdio",
          runtimeExecutable: process.execPath,
          usingBundledElectronNode: Boolean(process.versions.electron),
          serverScriptPath: bundledScript,
          serverScriptExists: scriptExists,
          discoveryPath,
          discoveryFileExists: discoveryExists,
          aclVerified: discoveryExists ? verifyDiscoveryFilePermissions(discoveryPath) : false,
          bridgeEnabled,
          uiConnected: activeStreams.size > 0,
          toolsCount: 0,
          expectedToolsCount: MCP_TOOL_NAMES.length,
          toolsFound: [],
          missingTools: [...MCP_TOOL_NAMES],
          capabilitiesOk: false,
          summary: "Błąd diagnostyki serwera MCP.",
          error: err instanceof Error ? err.message : String(err),
        };
        return res.status(500).json(result);
      } finally {
        await client.close().catch(() => {});
        await transport?.close().catch(() => {});
      }
    }
  );

  // External Local MCP Server Routes (Loopback + Bearer token required)
  app.get("/api/mcp/bridge/health", requireLoopbackAndToken, (_req, res) => {
    return res.json({
      ok: true,
      bridgeEnabled,
      uiConnected: activeStreams.size > 0,
      connectedClients: activeStreams.size,
      boundPort: opts.getPort(),
    });
  });

  app.post("/api/mcp/bridge/invoke", requireLoopbackAndToken, async (req, res) => {
    const body = (req.body ?? {}) as Partial<McpBridgeCommandRequest>;
    const tool = body.tool;
    const requestId =
      typeof body.requestId === "string" && body.requestId.trim()
        ? body.requestId.trim()
        : `req-${crypto.randomUUID()}`;

    if (!tool || !(MCP_TOOL_NAMES as readonly string[]).includes(tool)) {
      return res.status(400).json({
        requestId,
        ok: false,
        error: {
          code: "VALIDATION_ERROR",
          message: `Nieznane narzędzie MCP: ${String(tool)}`,
        },
        durationMs: 0,
      });
    }

    if (!bridgeEnabled) {
      return res.status(403).json({
        requestId,
        ok: false,
        error: {
          code: "MCP_DISABLED",
          message: "Integracja MCP jest wyłączona w Ustawieniach aplikacji Lumina.",
        },
        durationMs: 0,
      });
    }

    const entries = Array.from(activeStreams.entries());
    if (entries.length === 0) {
      return res.status(503).json({
        requestId,
        ok: false,
        error: {
          code: "BRIDGE_UNAVAILABLE",
          message:
            "Uruchomione okno edytora PhotoClip Pro nie jest połączone z lokalnym bridge MCP.",
        },
        durationMs: 0,
      });
    }

    const [targetClientId, targetStream] = entries[entries.length - 1];

    const result = await new Promise<McpBridgeCommandResponse>((resolve) => {
      const timer = setTimeout(() => {
        pendingCalls.delete(requestId);
        if (!targetStream.writableEnded) {
          targetStream.write(
            `data: ${JSON.stringify({ type: "cancel", requestId })}\n\n`
          );
        }
        resolve({
          requestId,
          ok: false,
          error: {
            code: "CANCELLED",
            message: "Przekroczono czas oczekiwania na odpowiedź lub zatwierdzenie użytkownika (90s).",
          },
          durationMs: 90000,
        });
      }, 90000);

      pendingCalls.set(requestId, {
        requestId,
        tool,
        clientId: targetClientId,
        resolve,
        timer,
      });

      const onHttpClose = () => {
        if (!res.writableEnded && pendingCalls.has(requestId)) {
          const p = pendingCalls.get(requestId);
          if (p) {
            clearTimeout(p.timer);
            pendingCalls.delete(requestId);
          }
          if (!targetStream.writableEnded) {
            targetStream.write(
              `data: ${JSON.stringify({ type: "cancel", requestId })}\n\n`
            );
          }
          resolve({
            requestId,
            ok: false,
            error: {
              code: "CANCELLED",
              message: "Klient MCP przerwał połączenie przed zakończeniem operacji.",
            },
            durationMs: 0,
          });
        }
      };

      req.on("aborted", onHttpClose);
      res.on("close", onHttpClose);

      try {
        targetStream.write(
          `data: ${JSON.stringify({
            type: "command",
            requestId,
            tool,
            args: body.args ?? {},
            actor: body.actor || "Klient MCP",
          })}\n\n`
        );
      } catch (writeErr) {
        clearTimeout(timer);
        pendingCalls.delete(requestId);
        resolve({
          requestId,
          ok: false,
          error: {
            code: "BRIDGE_UNAVAILABLE",
            message:
              writeErr instanceof Error
                ? writeErr.message
                : "Nie udało się przekazać polecenia do okna edytora.",
          },
          durationMs: 0,
        });
      }
    });

    if (res.writableEnded) return;
    return res.status(result.ok ? 200 : 400).json(result);
  });

  const cleanup = () => {
    bridgeEnabled = false;
    removeDiscoveryFile();
    cancelAllPending("BRIDGE_UNAVAILABLE", "Serwer Lumina został zatrzymany.");
    for (const stream of activeStreams.values()) {
      try {
        stream.end();
      } catch {
        // ignore
      }
    }
    activeStreams.clear();
  };

  return {
    cleanup,
    setEnabled,
    getUiToken: () => uiSessionToken,
    uiAuthMiddlewares: [requireUiOriginAndLoopback, requireUiHeaderAndToken],
    getStatus: () => {
      const discoveryFileExists = fs.existsSync(discoveryPath);
      return {
        bridgeEnabled,
        connectedClients: activeStreams.size,
        boundPort: opts.getPort(),
        host: "127.0.0.1",
        discoveryPath,
        discoveryFileExists,
        aclVerified: discoveryFileExists ? lastAclVerified : false,
      };
    },
  };
}
