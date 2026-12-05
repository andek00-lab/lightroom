import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createMcpExpressApp } from "@modelcontextprotocol/sdk/server/express.js";
import {
  ApplyAdjustmentsInputSchema,
  EmptyInputSchema,
  GetImagePreviewInputSchema,
  McpBridgeCommandResponse,
  McpImagePreviewOutput,
  McpToolName,
} from "../src/shared/mcpContract";

export interface BridgeConnectionConfig {
  url: string;
  token: string;
}

export type BridgeInvoker = (
  tool: McpToolName,
  args: unknown,
  signal?: AbortSignal
) => Promise<McpBridgeCommandResponse>;

export function findBridgeConnection(): BridgeConnectionConfig {
  const envUrl = process.env.LUMINA_BRIDGE_URL?.trim();
  const envToken = process.env.LUMINA_BRIDGE_TOKEN?.trim();
  if (envUrl && envToken) {
    const parsed = new URL(envUrl);
    if (
      parsed.hostname !== "127.0.0.1" &&
      parsed.hostname !== "localhost" &&
      parsed.hostname !== "::1"
    ) {
      throw new Error(
        `Odrzucono adres bridge spoza localhost (${parsed.hostname}). Lumina MCP akceptuje wyłącznie połączenia lokalne.`
      );
    }
    return { url: envUrl.replace(/\/$/, ""), token: envToken };
  }

  const candidatePaths = [
    process.env.PHOTOCLIP_MCP_DISCOVERY_PATH,
    process.env.APPDATA
      ? path.join(process.env.APPDATA, "photoclip-pro", "mcp-bridge.json")
      : undefined,
    process.env.APPDATA
      ? path.join(process.env.APPDATA, "PhotoClip Pro", "mcp-bridge.json")
      : undefined,
    path.join(os.homedir(), ".config", "photoclip-pro", "mcp-bridge.json"),
    path.join(os.homedir(), "Library", "Application Support", "photoclip-pro", "mcp-bridge.json"),
    path.join(os.homedir(), ".photoclip-pro", "mcp-bridge.json"),
  ].filter((p): p is string => Boolean(p));

  for (const filePath of candidatePaths) {
    if (!fs.existsSync(filePath)) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
        url?: string;
        token?: string;
        enabled?: boolean;
      };
      if (raw.enabled && raw.url && raw.token) {
        const parsed = new URL(raw.url);
        if (
          parsed.hostname !== "127.0.0.1" &&
          parsed.hostname !== "localhost" &&
          parsed.hostname !== "::1"
        ) {
          continue;
        }
        return { url: raw.url.replace(/\/$/, ""), token: raw.token };
      }
    } catch {
      // skip malformed discovery file
    }
  }

  throw new Error(
    "Integracja Lumina MCP Bridge jest wyłączona lub aplikacja PhotoClip Pro nie jest uruchomiona. Włącz „Lumina AI Bridge (MCP)” w Ustawieniach aplikacji."
  );
}

export function createHttpBridgeInvoker(
  resolveConfig: () => BridgeConnectionConfig = findBridgeConnection
): BridgeInvoker {
  return async (tool, args, signal) => {
    const cfg = resolveConfig();
    const requestId = `mcp-${crypto.randomUUID()}`;
    const resp = await fetch(`${cfg.url}/api/mcp/bridge/invoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${cfg.token}`,
      },
      body: JSON.stringify({
        requestId,
        tool,
        args: args ?? {},
        actor: "MCP Client",
      }),
      signal,
    });

    const data = (await resp.json()) as McpBridgeCommandResponse;
    return data;
  };
}

function formatToolError(response: McpBridgeCommandResponse) {
  const code = response.error?.code || "EXECUTION_ERROR";
  const msg = response.error?.message || "Nieznany błąd wykonania polecenia Lumina MCP.";
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(
          {
            ok: false,
            error: {
              code,
              message: msg,
              details: response.error?.details,
            },
          },
          null,
          2
        ),
      },
    ],
  };
}

export function createLuminaMcpServer(
  invoker: BridgeInvoker = createHttpBridgeInvoker()
): McpServer {
  const server = new McpServer({
    name: "lumina-studio-pro",
    version: "1.0.0",
  });

  const runTool = async (
    tool: McpToolName,
    args: unknown,
    extra: { signal?: AbortSignal }
  ) => {
    try {
      const resp = await invoker(tool, args, extra.signal);
      if (!resp.ok) {
        return formatToolError(resp);
      }
      return {
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(resp.result, null, 2),
          },
        ],
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [
          {
            type: "text" as const,
            text: JSON.stringify(
              {
                ok: false,
                error: {
                  code: "BRIDGE_UNAVAILABLE",
                  message: msg,
                },
              },
              null,
              2
            ),
          },
        ],
      };
    }
  };

  server.registerTool(
    "get_capabilities",
    {
      title: "Pobierz możliwości Lumina",
      description:
        "Zwraca listę obsługiwanych narzędzi MCP, dozwolone zakresy parametrów korekcji oraz aktywną politykę bezpieczeństwa Lumina Studio Pro.",
      inputSchema: EmptyInputSchema,
    },
    async (args, extra) => runTool("get_capabilities", args, extra)
  );

  server.registerTool(
    "get_active_project",
    {
      title: "Pobierz aktywny projekt",
      description:
        "Zwraca rzeczywisty stan aktywnego projektu w uruchomionej aplikacji Lumina (wymiary płótna, warstwy, stan Undo/Redo).",
      inputSchema: EmptyInputSchema,
    },
    async (args, extra) => runTool("get_active_project", args, extra)
  );

  server.registerTool(
    "get_image_preview",
    {
      title: "Pobierz podgląd zdjęcia",
      description:
        "Pobiera pomniejszony podgląd aktualnie wyrenderowanego zdjęcia (wymaga zgody użytkownika w Ustawieniach MCP).",
      inputSchema: GetImagePreviewInputSchema,
    },
    async (args, extra) => {
      try {
        const resp = await invoker("get_image_preview", args, extra.signal);
        if (!resp.ok || !resp.result) {
          return formatToolError(resp);
        }
        const preview = resp.result as McpImagePreviewOutput;
        return {
          content: [
            {
              type: "image" as const,
              data: preview.dataBase64,
              mimeType: preview.mimeType,
            },
            {
              type: "text" as const,
              text: JSON.stringify(
                {
                  width: preview.width,
                  height: preview.height,
                  mimeType: preview.mimeType,
                  byteLength: preview.byteLength,
                },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: JSON.stringify(
                { ok: false, error: { code: "BRIDGE_UNAVAILABLE", message: msg } },
                null,
                2
              ),
            },
          ],
        };
      }
    }
  );

  server.registerTool(
    "get_editor_settings",
    {
      title: "Pobierz ustawienia korekcji",
      description:
        "Zwraca bieżące parametry wywoływania zdjęcia (ekspozycja, kontrast, balans bieli, kolory, szczegóły).",
      inputSchema: EmptyInputSchema,
    },
    async (args, extra) => runTool("get_editor_settings", args, extra)
  );

  server.registerTool(
    "get_histogram",
    {
      title: "Pobierz histogram obrazu",
      description:
        "Zwraca rzeczywisty 64-kubelkowy histogram RGB i luminancji wyliczony z aktualnego renderu zdjęcia.",
      inputSchema: EmptyInputSchema,
    },
    async (args, extra) => runTool("get_histogram", args, extra)
  );

  server.registerTool(
    "apply_adjustments",
    {
      title: "Zastosuj korekcje fotograficzne",
      description:
        "Atomowo modyfikuje parametry korekcji zdjęcia w rzeczywistym edytorze Lumina i zapisuje dokładnie 1 krok Undo.",
      inputSchema: ApplyAdjustmentsInputSchema,
    },
    async (args, extra) => runTool("apply_adjustments", args, extra)
  );

  server.registerTool(
    "undo",
    {
      title: "Cofnij (Undo)",
      description: "Cofa ostatni krok w historii edytora Lumina.",
      inputSchema: EmptyInputSchema,
    },
    async (args, extra) => runTool("undo", args, extra)
  );

  server.registerTool(
    "redo",
    {
      title: "Ponów (Redo)",
      description: "Ponawia ostatnio cofnięty krok w historii edytora Lumina.",
      inputSchema: EmptyInputSchema,
    },
    async (args, extra) => runTool("redo", args, extra)
  );

  return server;
}

async function main() {
  const useHttp =
    process.argv.includes("--http") || process.env.LUMINA_MCP_TRANSPORT === "http";

  if (!useHttp) {
    const server = createLuminaMcpServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);
    console.error("[Lumina MCP] Uruchomiono lokalny serwer MCP (transport stdio).");
    return;
  }

  const httpPort = Number(process.env.LUMINA_MCP_HTTP_PORT || "41741");
  const httpAuthToken =
    process.env.LUMINA_MCP_HTTP_TOKEN?.trim() || crypto.randomBytes(24).toString("hex");
  const expressApp = createMcpExpressApp({ host: "127.0.0.1" });

  const isLoopbackRemote = (addr?: string | null): boolean =>
    addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1";

  const isLoopbackOrigin = (originHeader?: string): boolean => {
    if (!originHeader) return true;
    try {
      const u = new URL(originHeader);
      return u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1";
    } catch {
      return false;
    }
  };

  const constantTimeMatch = (provided: string, expected: string): boolean => {
    const a = Buffer.from(provided, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length === 0 || a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  };

  expressApp.use("/mcp", (req, res, next) => {
    if (!isLoopbackRemote(req.socket.remoteAddress)) {
      return res.status(403).json({
        jsonrpc: "2.0",
        error: { code: -32003, message: "Lumina MCP HTTP akceptuje wyłącznie połączenia z 127.0.0.1." },
        id: null,
      });
    }
    if (!isLoopbackOrigin(req.headers.origin)) {
      return res.status(403).json({
        jsonrpc: "2.0",
        error: { code: -32003, message: "Odrzucono nagłówek Origin spoza localhost." },
        id: null,
      });
    }
    const authHeader = req.headers.authorization || "";
    const providedToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!constantTimeMatch(providedToken, httpAuthToken)) {
      return res.status(401).json({
        jsonrpc: "2.0",
        error: { code: -32001, message: "Wymagana autoryzacja Bearer token dla endpointu Lumina MCP HTTP." },
        id: null,
      });
    }
    return next();
  });

  expressApp.post("/mcp", async (req, res) => {
    const server = createLuminaMcpServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on("close", () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error("[Lumina MCP HTTP Error]", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal MCP server error" },
          id: null,
        });
      }
    }
  });

  expressApp.get("/mcp", (_req, res) => {
    res.status(405).json({ error: "Method Not Allowed (use POST /mcp)" });
  });

  expressApp.listen(httpPort, "127.0.0.1", () => {
    console.error(
      `[Lumina MCP] Lokalny serwer Streamable HTTP działa wyłącznie pod http://127.0.0.1:${httpPort}/mcp (uwierzytelnianie Bearer aktywne)`
    );
  });
}

// Run CLI entrypoint only when executed directly
const isDirectEntry =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("lumina-mcp-server.ts") ||
    process.argv[1].endsWith("lumina-mcp-server.mjs"));

if (isDirectEntry) {
  main().catch((err) => {
    console.error("[Lumina MCP Fatal]", err);
    process.exit(1);
  });
}
