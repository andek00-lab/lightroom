import crypto from "crypto";
import type { Express, NextFunction, Request, Response } from "express";
import fs from "fs";
import os from "os";
import path from "path";
import {
  MCP_TOOL_NAMES,
  McpBridgeCommandRequest,
  McpBridgeCommandResponse,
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
}

export interface McpBridgeHubHandle {
  cleanup: () => void;
  setEnabled: (enabled: boolean) => void;
  getStatus: () => {
    bridgeEnabled: boolean;
    connectedClients: number;
    boundPort: number;
    host: string;
    discoveryPath: string;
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
  return path.join(os.homedir(), ".photoclip-pro", "mcp-bridge.json");
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

export function attachMcpBridgeHub(
  app: Express,
  opts: McpBridgeHubOptions
): McpBridgeHubHandle {
  let bridgeEnabled = false;
  let bridgeSecret = crypto.randomBytes(24).toString("hex");
  const discoveryPath = resolveMcpDiscoveryPath();

  const activeStreams = new Map<string, Response>();
  const pendingCalls = new Map<string, PendingBridgeCall>();

  const removeDiscoveryFile = () => {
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
    } catch (err) {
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

  // UI Routes (called by running PhotoClip Pro React window)
  app.get("/api/mcp/ui/status", (_req, res) => {
    const port = opts.getPort();
    return res.json({
      bridgeEnabled,
      connectedClients: activeStreams.size,
      boundPort: port,
      host: "127.0.0.1",
      discoveryPath,
      bridgeUrl: `http://127.0.0.1:${port}`,
    });
  });

  app.post("/api/mcp/ui/config", (req, res) => {
    const body = (req.body ?? {}) as { enabled?: unknown };
    if (typeof body.enabled !== "boolean") {
      return res.status(400).json({ error: "Wymagane pole boolean: enabled." });
    }
    setEnabled(body.enabled);
    const port = opts.getPort();
    return res.json({
      bridgeEnabled,
      connectedClients: activeStreams.size,
      boundPort: port,
      host: "127.0.0.1",
      discoveryPath,
      bridgeUrl: `http://127.0.0.1:${port}`,
    });
  });

  app.get("/api/mcp/ui/stream", (req, res) => {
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
  });

  app.post("/api/mcp/ui/result", (req, res) => {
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
  });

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
    getStatus: () => ({
      bridgeEnabled,
      connectedClients: activeStreams.size,
      boundPort: opts.getPort(),
      host: "127.0.0.1",
      discoveryPath,
    }),
  };
}
