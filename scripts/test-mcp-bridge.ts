import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { spawn } from "node:child_process";

// Minimal global polyfill for LuminaCommandEngine's preview canvas in Node test harness
function makeSolidPngBase64(width: number, height: number, brightnessByte: number): string {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const p = row + 1 + x * 4;
      raw[p] = brightnessByte;
      raw[p + 1] = brightnessByte;
      raw[p + 2] = brightnessByte;
      raw[p + 3] = 255;
    }
  }
  const png = Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  return png.toString("base64");
}

// Lightweight Canvas mock in Node only for get_image_preview encoding during headless Node test
let currentExposureForCanvas = 0;
(globalThis as Record<string, unknown>).document = {
  createElement: (tag: string) => {
    if (tag !== "canvas") return {};
    return {
      width: 64,
      height: 48,
      getContext: () => ({
        drawImage: () => {},
      }),
      toDataURL: (mime: string) => {
        const b = Math.max(
          10,
          Math.min(245, Math.round(120 + currentExposureForCanvas * 45))
        );
        const base64 = makeSolidPngBase64(32, 24, b);
        return `data:${mime || "image/png"};base64,${base64}`;
      },
    };
  },
};

import { DEFAULT_BACKGROUND, DEFAULT_LIGHTROOM, DEFAULT_RETOUCH } from "../src/data/presets";
import {
  CommandExecutionError,
  LuminaCommandEngine,
} from "../src/engine/commandEngine";
import {
  DEFAULT_MCP_BRIDGE_SETTINGS,
  MCP_TOOL_NAMES,
  McpAuditEntry,
  McpBridgeSettings,
  McpPendingApproval,
} from "../src/shared/mcpContract";
import { EditorSnapshot, HistogramData, LightroomSettings } from "../src/types/editor";

function computeSyntheticHistogramFromExposure(exposure: number): HistogramData {
  const bins = 64;
  const r = new Array<number>(bins).fill(0);
  const g = new Array<number>(bins).fill(0);
  const b = new Array<number>(bins).fill(0);
  const luma = new Array<number>(bins).fill(0);
  const centerBin = Math.max(2, Math.min(61, Math.round(30 + exposure * 10)));
  r[centerBin] = 0.7;
  g[centerBin] = 0.7;
  b[centerBin] = 0.7;
  luma[centerBin] = 0.7;
  r[centerBin - 1] = 0.3;
  g[centerBin - 1] = 0.3;
  b[centerBin - 1] = 0.3;
  luma[centerBin - 1] = 0.3;
  return { r, g, b, luma };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-mcp-test-"));
  const discoveryPath = path.join(tmpDir, "mcp-bridge.json");
  process.env.NODE_ENV = "production";
  process.env.PHOTOCLIP_EMBEDDED = "1";
  process.env.PHOTOCLIP_HOST = "127.0.0.1";
  process.env.PHOTOCLIP_MCP_DISCOVERY_PATH = discoveryPath;

  const { startServer } = await import("../server");
  const { port, server: httpServer, uiToken } = await startServer(0);
  const baseUrl = `http://127.0.0.1:${port}`;
  const uiHeaders = {
    "Content-Type": "application/json",
    "X-Lumina-UI": "1",
    Authorization: `Bearer ${uiToken}`,
  };

  // Real Editor State + History Stack
  const projectId = "proj-test-real-01";
  let lightroom: LightroomSettings = JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM));
  let history: EditorSnapshot[] = [
    {
      templateId: "original",
      canvasWidth: 960,
      canvasHeight: 1200,
      lightroom: JSON.parse(JSON.stringify(lightroom)),
      retouch: { ...DEFAULT_RETOUCH },
      background: { ...DEFAULT_BACKGROUND },
      layers: [
        {
          id: "photo-1",
          name: "Portret testowy",
          type: "photo",
          role: "main",
          imageSrc: "file:///protected/source-portrait.jpg",
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: "source-over",
          x: 480,
          y: 600,
          width: 960,
          height: 1200,
          rotation: 0,
          applyDevelop: true,
          applyRetouch: false,
        },
      ],
    },
  ];
  let historyIdx = 0;

  let mcpSettings: McpBridgeSettings = {
    ...DEFAULT_MCP_BRIDGE_SETTINGS,
  };
  let nextApprovalDecision = true;
  const approvalsSeen: McpPendingApproval[] = [];
  const auditLog: McpAuditEntry[] = [];
  const fakeCanvas = { width: 960, height: 1200 } as unknown as HTMLCanvasElement;

  const engine = new LuminaCommandEngine({
    getState: () => ({
      projectId,
      projectName: "Sesja Testowa MCP",
      activePhoto: {
        id: "sample-1",
        name: "Portret testowy",
        src: "file:///protected/source-portrait.jpg",
        category: "Portret",
        cameraMeta: "85mm f/1.4",
      },
      templateId: "original",
      canvasWidth: 960,
      canvasHeight: 1200,
      lightroom,
      retouch: { ...DEFAULT_RETOUCH },
      background: { ...DEFAULT_BACKGROUND },
      layers: history[historyIdx].layers,
      canUndo: historyIdx > 0,
      canRedo: historyIdx < history.length - 1,
      historyLength: history.length,
      historyIndex: historyIdx,
      renderedCanvas: fakeCanvas,
      histogram: computeSyntheticHistogramFromExposure(lightroom.exposure),
    }),
    getMcpSettings: () => mcpSettings,
    approveProject: (pid) => {
      if (!mcpSettings.approvedProjectIds.includes(pid)) {
        mcpSettings = {
          ...mcpSettings,
          approvedProjectIds: [...mcpSettings.approvedProjectIds, pid],
        };
      }
    },
    setPreviewConsent: (allowed) => {
      mcpSettings = { ...mcpSettings, allowImagePreview: allowed };
    },
    applyLightroomAtomic: (nextLr) => {
      lightroom = nextLr;
      currentExposureForCanvas = nextLr.exposure;
      history = history.slice(0, historyIdx + 1);
      history.push({
        ...history[historyIdx],
        lightroom: JSON.parse(JSON.stringify(nextLr)),
      });
      historyIdx = history.length - 1;
    },
    performUndo: () => {
      if (historyIdx <= 0) return false;
      historyIdx -= 1;
      lightroom = JSON.parse(JSON.stringify(history[historyIdx].lightroom));
      currentExposureForCanvas = lightroom.exposure;
      return true;
    },
    performRedo: () => {
      if (historyIdx >= history.length - 1) return false;
      historyIdx += 1;
      lightroom = JSON.parse(JSON.stringify(history[historyIdx].lightroom));
      currentExposureForCanvas = lightroom.exposure;
      return true;
    },
    requestUserApproval: async (pending, signal) => {
      approvalsSeen.push(pending);
      if (signal?.aborted) return false;
      return nextApprovalDecision;
    },
    appendAuditEntry: (entry) => {
      auditLog.push(entry);
    },
    computeHistogramFromCanvas: () => computeSyntheticHistogramFromExposure(lightroom.exposure),
  });

  // Verify /api/mcp/ui/* rejects unauthenticated or cross-origin callers before connecting
  const unauthUiConfig = await fetch(`${baseUrl}/api/mcp/ui/config`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  assert.ok(unauthUiConfig.status === 401 || unauthUiConfig.status === 403);

  const crossOriginUiStatus = await fetch(`${baseUrl}/api/mcp/ui/status`, {
    headers: { ...uiHeaders, Origin: "https://evil.example" },
  });
  assert.equal(crossOriginUiStatus.status, 403);

  const unauthStream = await fetch(`${baseUrl}/api/mcp/ui/stream?clientId=bad`);
  assert.equal(unauthStream.status, 401);

  // Connect a real SSE listener like McpBridgeClient in React UI
  const sseAbort = new AbortController();
  const sseReady = new Promise<void>((resolveReady) => {
    void (async () => {
      const resp = await fetch(
        `${baseUrl}/api/mcp/ui/stream?clientId=test-ui&token=${encodeURIComponent(uiToken)}`,
        {
          signal: sseAbort.signal,
        }
      );
      assert.equal(resp.status, 200);
      const reader = resp.body!.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let sepIdx = buf.indexOf("\n\n");
        while (sepIdx !== -1) {
          const rawEvent = buf.slice(0, sepIdx);
          buf = buf.slice(sepIdx + 2);
          for (const line of rawEvent.split("\n")) {
            if (!line.startsWith("data:")) continue;
            const msg = JSON.parse(line.slice(5).trim());
            if (msg.type === "connected") {
              resolveReady();
            } else if (msg.type === "command") {
              let out;
              try {
                const res = await engine.execute(msg.tool, msg.args, {
                  source: "mcp",
                  actor: msg.actor || "Test MCP Client",
                });
                out = {
                  requestId: msg.requestId,
                  ok: true,
                  result: res.result,
                  durationMs: res.durationMs,
                };
              } catch (err) {
                const ce =
                  err instanceof CommandExecutionError
                    ? err
                    : new CommandExecutionError("EXECUTION_ERROR", String(err));
                out = {
                  requestId: msg.requestId,
                  ok: false,
                  error: { code: ce.code, message: ce.message, details: ce.details },
                  durationMs: 1,
                };
              }
              await fetch(`${baseUrl}/api/mcp/ui/result`, {
                method: "POST",
                headers: uiHeaders,
                body: JSON.stringify(out),
              });
            }
          }
          sepIdx = buf.indexOf("\n\n");
        }
      }
    })().catch(() => {});
  });
  await sseReady;

  const results: Array<{ id: number; name: string; status: "PASS"; detail: string }> = [];

  try {
    // Verify default security state: MCP disabled initially & discovery file absent
    assert.equal(mcpSettings.enabled, false);
    assert.equal(fs.existsSync(discoveryPath), false);

    // Enable MCP in Settings + pre-approve project + enable preview consent for initial flow
    const enableResp = await fetch(`${baseUrl}/api/mcp/ui/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(enableResp.status, 200);
    const enableJson = (await enableResp.json()) as { aclVerified?: boolean };
    assert.equal(enableJson.aclVerified, true);
    mcpSettings = {
      ...mcpSettings,
      enabled: true,
      approvedProjectIds: [projectId],
      allowImagePreview: false,
      requireWriteApproval: true,
    };
    assert.equal(fs.existsSync(discoveryPath), true);

    // TEST 1: Połączenie klienta MCP z Luminą (real standalone stdio server executed from isolated tmpDir without node_modules)
    const connectClient = async () => {
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [path.resolve("dist-electron/lumina-mcp-server.mjs")],
        cwd: tmpDir,
        env: {
          ...process.env,
          PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
        },
      });
      const client = new Client({ name: "lumina-test-client", version: "1.0.0" });
      await client.connect(transport);
      return { client, transport };
    };

    type ToolBlock = { type: string; text?: string; data?: string; mimeType?: string };
    const getBlocks = (res: unknown): ToolBlock[] => {
      const r = res as { content?: unknown } | null | undefined;
      return Array.isArray(r?.content) ? (r.content as ToolBlock[]) : [];
    };
    const getText = (res: unknown): string =>
      getBlocks(res).find((b) => b.type === "text")?.text ?? "";

    let { client, transport } = await connectClient();
    const toolsRes = await client.listTools();
    const listedNames = toolsRes.tools.map((t) => t.name).sort();
    assert.deepEqual(listedNames, [...MCP_TOOL_NAMES].sort());
    const capsRes = await client.callTool({ name: "get_capabilities", arguments: {} });
    assert.equal(Boolean(capsRes.isError), false);
    const capsJson = JSON.parse(getText(capsRes));
    assert.equal(capsJson.security.sourceFilesProtected, true);
    results.push({
      id: 1,
      name: "Połączenie klienta MCP z Luminą",
      status: "PASS",
      detail: `Połączono przez stdio z dist-electron/lumina-mcp-server.mjs; zarejestrowano dokładnie 8 narzędzi.`,
    });

    // TEST 2: Pobranie stanu rzeczywistego projektu
    const projRes = await client.callTool({ name: "get_active_project", arguments: {} });
    assert.equal(Boolean(projRes.isError), false);
    const projJson = JSON.parse(getText(projRes));
    assert.equal(projJson.projectId, projectId);
    assert.equal(projJson.canvasWidth, 960);
    assert.equal(projJson.layers[0].name, "Portret testowy");
    const settingsRes0 = await client.callTool({ name: "get_editor_settings", arguments: {} });
    const settingsJson0 = JSON.parse(getText(settingsRes0));
    assert.equal(settingsJson0.adjustments.exposure, 0);
    results.push({
      id: 2,
      name: "Pobranie stanu rzeczywistego projektu",
      status: "PASS",
      detail: `Odczytano projekt ${projJson.projectName} (${projJson.canvasWidth}x${projJson.canvasHeight}), warstwa "${projJson.layers[0].name}".`,
    });

    // TEST 3: Pobranie podglądu (odmowa bez zgody -> sukces po zgodzie)
    nextApprovalDecision = false;
    const prevDenied = await client.callTool({
      name: "get_image_preview",
      arguments: { maxDimension: 512, format: "png" },
    });
    assert.equal(Boolean(prevDenied.isError), true);
    assert.match(getText(prevDenied), /PREVIEW_CONSENT_REQUIRED/);

    nextApprovalDecision = true;
    const prevOk = await client.callTool({
      name: "get_image_preview",
      arguments: { maxDimension: 512, format: "png" },
    });
    assert.equal(Boolean(prevOk.isError), false);
    const imgBlock = getBlocks(prevOk).find((c) => c.type === "image");
    assert.ok(imgBlock && imgBlock.data && imgBlock.data.length > 20);
    assert.equal(imgBlock.mimeType, "image/png");
    results.push({
      id: 3,
      name: "Pobranie podglądu (ze zgodą użytkownika)",
      status: "PASS",
      detail: `Odrzucono przed wyrażeniem zgody (PREVIEW_CONSENT_REQUIRED), zwrócono obraz PNG base64 po zatwierdzeniu.`,
    });

    // TEST 4 & 5: Zmiana ekspozycji przez MCP + jednoczesna aktualizacja UI i histogramu
    const histBeforeRes = await client.callTool({ name: "get_histogram", arguments: {} });
    const histBefore = JSON.parse(getText(histBeforeRes));

    const applyRes = await client.callTool({
      name: "apply_adjustments",
      arguments: { exposure: 0.8, contrast: 15, reason: "Rozjaśnienie portretu" },
    });
    assert.equal(Boolean(applyRes.isError), false);
    const applyJson = JSON.parse(getText(applyRes));
    assert.equal(applyJson.undoStepCreated, true);
    assert.equal(lightroom.exposure, 0.8);
    assert.equal(lightroom.contrast, 15);
    assert.equal(history.length, 2);

    const settingsAfterRes = await client.callTool({ name: "get_editor_settings", arguments: {} });
    const settingsAfter = JSON.parse(getText(settingsAfterRes));
    assert.equal(settingsAfter.adjustments.exposure, 0.8);

    const histAfterRes = await client.callTool({ name: "get_histogram", arguments: {} });
    const histAfter = JSON.parse(getText(histAfterRes));
    assert.ok(histAfter.avgBrightnessPct > histBefore.avgBrightnessPct);
    results.push({
      id: 4,
      name: "Zmiana ekspozycji przez MCP",
      status: "PASS",
      detail: `Ustawiono exposure=0.8 EV i contrast=15 przez MCP; utworzono 1 krok Undo.`,
    });
    results.push({
      id: 5,
      name: "Jednoczesna aktualizacja UI i renderowanego zdjęcia",
      status: "PASS",
      detail: `Stan edytora i histogram zaktualizowały się natychmiast (jasność ${histBefore.avgBrightnessPct}% -> ${histAfter.avgBrightnessPct}%).`,
    });

    // TEST 6: Cofnięcie i ponowienie operacji
    const undoRes = await client.callTool({ name: "undo", arguments: {} });
    assert.equal(Boolean(undoRes.isError), false);
    assert.equal(lightroom.exposure, 0);
    assert.equal(historyIdx, 0);

    const redoRes = await client.callTool({ name: "redo", arguments: {} });
    assert.equal(Boolean(redoRes.isError), false);
    assert.equal(lightroom.exposure, 0.8);
    assert.equal(historyIdx, 1);
    results.push({
      id: 6,
      name: "Cofnięcie i ponowienie operacji",
      status: "PASS",
      detail: `Undo przywróciło exposure=0, Redo przywróciło exposure=0.8 (1 operacja AI = 1 krok Undo).`,
    });

    // TEST 7: Odrzucenie nieprawidłowego polecenia (zakres + nieznane pole + odrzucenie przez użytkownika)
    const invalidRange = await client.callTool({
      name: "apply_adjustments",
      arguments: { exposure: 99 },
    });
    assert.equal(Boolean(invalidRange.isError), true);

    const unknownField = await client.callTool({
      name: "apply_adjustments",
      arguments: { exposure: 0.2, execShell: "whoami" },
    });
    assert.equal(Boolean(unknownField.isError), true);

    nextApprovalDecision = false;
    const userRejected = await client.callTool({
      name: "apply_adjustments",
      arguments: { exposure: 1.5 },
    });
    assert.equal(Boolean(userRejected.isError), true);
    assert.match(getText(userRejected), /USER_REJECTED/);
    assert.equal(lightroom.exposure, 0.8);
    assert.equal(history.length, 2);
    results.push({
      id: 7,
      name: "Odrzucenie nieprawidłowego polecenia",
      status: "PASS",
      detail: `Odrzucono wyjście poza zakres (99 EV), nieznane pole i odmowę użytkownika; stan pozostał nienaruszony.`,
    });

    // TEST 8: Odłączenie klienta bez utraty danych
    await client.close();
    await transport.close();
    assert.equal(lightroom.exposure, 0.8);
    assert.equal(history.length, 2);

    const reconnected = await connectClient();
    client = reconnected.client;
    transport = reconnected.transport;
    const afterReconnect = await client.callTool({ name: "get_editor_settings", arguments: {} });
    const afterReconnectJson = JSON.parse(getText(afterReconnect));
    assert.equal(afterReconnectJson.adjustments.exposure, 0.8);
    results.push({
      id: 8,
      name: "Odłączenie klienta bez utraty danych",
      status: "PASS",
      detail: `Po zamknięciu klienta stdio i ponownym połączeniu stan edytora (0.8 EV) i historia Undo pozostały zachowane.`,
    });

    // TEST 9: Działanie edytora przy wyłączonym MCP
    mcpSettings = { ...mcpSettings, enabled: false };
    const disableResp = await fetch(`${baseUrl}/api/mcp/ui/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(disableResp.status, 200);
    assert.equal(fs.existsSync(discoveryPath), false);

    // Local UI commands still work normally while MCP is disabled
    const uiRes = await engine.execute(
      "apply_adjustments",
      { contrast: 25 },
      { source: "ui", actor: "UI Slider" }
    );
    assert.equal(uiRes.ok, true);
    assert.equal(lightroom.contrast, 25);

    const mcpWhileDisabled = await client.callTool({ name: "get_active_project", arguments: {} });
    assert.equal(Boolean(mcpWhileDisabled.isError), true);
    results.push({
      id: 9,
      name: "Działanie edytora przy wyłączonym MCP",
      status: "PASS",
      detail: `Przy wyłączonym MCP plik bridge został usunięty, wywołania MCP odrzucone, a edytor UI działa bez zakłóceń.`,
    });

    await client.close();
    await transport.close();

    // TEST 10 (bonus transport + auth verification): Streamable HTTP on 127.0.0.1 with Bearer auth
    await fetch(`${baseUrl}/api/mcp/ui/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    mcpSettings = { ...mcpSettings, enabled: true };

    const httpPort = port + 10;
    const httpAuthToken = "test-lumina-http-token-1234567890abcdef";
    const mcpHttpProc = spawn(
      process.execPath,
      [path.resolve("dist-electron/lumina-mcp-server.mjs"), "--http"],
      {
        cwd: tmpDir,
        env: {
          ...process.env,
          PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
          LUMINA_MCP_HTTP_PORT: String(httpPort),
          LUMINA_MCP_HTTP_TOKEN: httpAuthToken,
        },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );

    try {
      await new Promise<void>((resolveWait, rejectWait) => {
        const tm = setTimeout(() => rejectWait(new Error("MCP HTTP startup timeout")), 5000);
        mcpHttpProc.stderr.on("data", (chunk: Buffer) => {
          if (chunk.toString("utf8").includes("127.0.0.1")) {
            clearTimeout(tm);
            resolveWait();
          }
        });
      });

      // Verify unauthenticated request to external MCP HTTP endpoint is rejected (401)
      const unauthHttpResp = await fetch(`http://127.0.0.1:${httpPort}/mcp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      });
      assert.equal(unauthHttpResp.status, 401);

      const httpTransport = new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${httpPort}/mcp`),
        {
          requestInit: {
            headers: {
              Authorization: `Bearer ${httpAuthToken}`,
            },
          },
        }
      );
      const httpClient = new Client({ name: "lumina-http-test", version: "1.0.0" });
      await httpClient.connect(httpTransport);
      const httpCaps = await httpClient.callTool({ name: "get_capabilities", arguments: {} });
      assert.equal(Boolean(httpCaps.isError), false);
      await httpClient.close();
      await httpTransport.close();
      results.push({
        id: 10,
        name: "Lokalny transport Streamable HTTP (127.0.0.1)",
        status: "PASS",
        detail: `Serwer Streamable HTTP na 127.0.0.1:${httpPort}/mcp odrzucił żądanie bez tokenu (401) i obsłużył uwierzytelnionego klienta MCP SDK.`,
      });
    } finally {
      mcpHttpProc.kill("SIGTERM");
    }

    assert.ok(auditLog.length >= 6);

    console.log(JSON.stringify({ ok: true, auditEntries: auditLog.length, results }, null, 2));
  } finally {
    sseAbort.abort();
    await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore Windows EBUSY temp cleanup race
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error("[TEST FAIL]", err);
  process.exit(1);
});
