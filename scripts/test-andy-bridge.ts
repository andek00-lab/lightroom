import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DEFAULT_BACKGROUND, DEFAULT_LIGHTROOM, DEFAULT_RETOUCH } from "../src/data/presets";
import { CommandExecutionError, LuminaCommandEngine } from "../src/engine/commandEngine";
import {
  ANDY_CAPABILITY_ID,
  ANDY_CLIENT_APP,
  ANDY_CONTRACT_VERSION,
  ANDY_DEFAULT_MODEL_ID,
  buildAndyInterpretAppContext,
  compileAndyProposal,
} from "../src/shared/andyEngineContract";
import {
  DEFAULT_MCP_BRIDGE_SETTINGS,
  MCP_TOOL_NAMES,
  McpAuditEntry,
  McpBridgeSettings,
  McpPendingApproval,
} from "../src/shared/mcpContract";
import { EditorSnapshot, HistogramData, LightroomSettings } from "../src/types/editor";

function emptyHistogram(): HistogramData {
  const bins = new Array<number>(64).fill(0);
  return { r: [...bins], g: [...bins], b: [...bins], luma: [...bins] };
}

interface MockJobRecord {
  job_id: string;
  request_id: string;
  client_app: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed";
  polls: number;
  envelope: Record<string, unknown>;
  output?: unknown;
}

async function main() {
  console.log("=== LUMINA-ANDY-01 Test Suite [MOCK ENGINE / MOCK QWEN — NO LIVE GPU] ===");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-andy-test-"));
  const discoveryPath = path.join(tmpDir, "mcp-bridge.json");
  const authPath = path.join(tmpDir, "andy-engine-auth.json");
  const VALID_TOKEN = "andy_lumina_secret_token_test_9911";

  // Simulated Electron safeStorage bridge to verify DPAPI persistence path + non-plaintext disk storage
  const fakeEncryptPrefix = "ENC_V1:";
  (globalThis as Record<string, unknown>).__luminaAndySecretBridge = {
    isEncryptionAvailable: () => true,
    encryptString: (plain: string) =>
      fakeEncryptPrefix + Buffer.from(plain, "utf8").toString("base64"),
    decryptString: (cipher: string) => {
      if (!cipher.startsWith(fakeEncryptPrefix)) throw new Error("Bad cipher");
      return Buffer.from(cipher.slice(fakeEncryptPrefix.length), "base64").toString("utf8");
    },
  };

  // Start local Mock Andy AI Engine 0.7.0 HTTP server on 127.0.0.1:0
  const seenRequests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: unknown }> = [];
  const jobs = new Map<string, MockJobRecord>();
  // Pre-seed a foreign job owned by `kadra` for Scenario 11
  jobs.set("job-kadra-foreign-001", {
    job_id: "job-kadra-foreign-001",
    request_id: "kadra-req-001",
    client_app: "kadra",
    status: "running",
    polls: 0,
    envelope: {},
  });

  let mockMode: "normal" | "malformed_json" | "executed_true" | "hold_queued" | "forbidden" | "offline" =
    "normal";
  let nextMockOutput: unknown = null;
  let jobCounter = 0;

  const mockEngineServer = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const ch of req) chunks.push(ch as Buffer);
    const rawBody = Buffer.concat(chunks).toString("utf8");
    let parsedBody: unknown = null;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody;
      }
    }

    const url = req.url || "/";
    seenRequests.push({
      method: req.method || "GET",
      url,
      headers: req.headers,
      body: parsedBody,
    });

    const json = (code: number, payload: unknown) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    };

    if (url === "/health" && req.method === "GET") {
      return json(200, { status: "ok", service: "andy-ai-engine-mock" });
    }
    if (url === "/ready" && req.method === "GET") {
      return json(200, { ready: true, status: "ready" });
    }

    // All /api/v1/* endpoints enforce Bearer auth
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${VALID_TOKEN}`) {
      return json(401, { detail: "Invalid or missing Bearer token" });
    }
    if (mockMode === "forbidden") {
      return json(403, { detail: "RBAC permission denied for client lumina" });
    }

    if (url === "/api/v1/info" && req.method === "GET") {
      return json(200, { version: "0.7.0-mock", client_app: "lumina" });
    }

    if (url === "/api/v1/capabilities" && req.method === "GET") {
      return json(200, {
        capabilities: [
          {
            capability_id: ANDY_CAPABILITY_ID,
            available: true,
            allowed: true,
            status: "AVAILABLE",
          },
        ],
      });
    }

    if (url === "/api/v1/routing/resolve" && req.method === "POST") {
      const b = (parsedBody || {}) as Record<string, unknown>;
      return json(200, {
        contract_version: ANDY_CONTRACT_VERSION,
        capability_id: b.capability_id ?? ANDY_CAPABILITY_ID,
        resolved_model_id: b.requested_model_id ?? ANDY_DEFAULT_MODEL_ID,
        available: true,
        allowed: true,
        status: "available",
      });
    }

    if (url === "/api/v1/inference" && req.method === "POST") {
      const env = parsedBody as Record<string, unknown>;
      const output = nextMockOutput ?? {
        intent: "Rozjaśnienie cieni i lekkie ocieplenie",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          {
            name: "apply_adjustments",
            arguments: {
              mode: "delta",
              shadows: 25,
              temperature: 8,
              reason: "Rozjaśnij cienie i ociepl zdjęcie",
            },
          },
        ],
        executed: false,
      };
      return json(200, {
        success: true,
        contract_version: ANDY_CONTRACT_VERSION,
        request_id: env.request_id,
        capability_id: ANDY_CAPABILITY_ID,
        output,
      });
    }

    if (url === "/api/v1/jobs" && req.method === "POST") {
      const env = parsedBody as Record<string, unknown>;
      jobCounter += 1;
      const jobId = `job-lumina-${jobCounter}`;
      jobs.set(jobId, {
        job_id: jobId,
        request_id: String(env.request_id),
        client_app: ANDY_CLIENT_APP,
        status: "queued",
        polls: 0,
        envelope: env,
        output:
          mockMode === "malformed_json"
            ? "{not valid json"
            : mockMode === "executed_true"
              ? {
                  intent: "Nieprawidłowe executed=true",
                  needs_clarification: false,
                  clarification_question: null,
                  proposed_actions: [
                    { name: "apply_adjustments", arguments: { mode: "delta", exposure: 0.2 } },
                  ],
                  executed: true,
                }
              : nextMockOutput ?? {
                  intent: "Rozjaśnienie cieni i ocieplenie zdjęcia",
                  needs_clarification: false,
                  clarification_question: null,
                  proposed_actions: [
                    {
                      name: "apply_adjustments",
                      arguments: {
                        mode: "delta",
                        shadows: 25,
                        temperature: 8,
                        reason: "Rozjaśnij cienie i lekko ociepl",
                      },
                    },
                  ],
                  executed: false,
                },
      });
      return json(202, {
        job_id: jobId,
        request_id: env.request_id,
        status: "queued",
        queue_position: 1,
      });
    }

    const cancelMatch = url.match(/^\/api\/v1\/jobs\/([^/]+)\/cancel$/);
    if (cancelMatch && req.method === "POST") {
      const jid = decodeURIComponent(cancelMatch[1]);
      const job = jobs.get(jid);
      if (!job) return json(404, { detail: "Job not found" });
      if (job.client_app !== ANDY_CLIENT_APP) {
        return json(403, { detail: "Cannot cancel foreign job" });
      }
      job.status = "cancelled";
      return json(200, { job_id: jid, status: "cancelled" });
    }

    const resultMatch = url.match(/^\/api\/v1\/jobs\/([^/]+)\/result$/);
    if (resultMatch && req.method === "GET") {
      const jid = decodeURIComponent(resultMatch[1]);
      const job = jobs.get(jid);
      if (!job) return json(404, { detail: "Result not found" });
      return json(200, {
        success: true,
        contract_version: ANDY_CONTRACT_VERSION,
        request_id: job.request_id,
        capability_id: ANDY_CAPABILITY_ID,
        output: job.output,
      });
    }

    const statusMatch = url.match(/^\/api\/v1\/jobs\/([^/]+)$/);
    if (statusMatch && req.method === "GET") {
      const jid = decodeURIComponent(statusMatch[1]);
      const job = jobs.get(jid);
      if (!job) return json(404, { detail: "Job not found" });
      if (job.status === "cancelled") {
        return json(200, { job_id: jid, status: "cancelled" });
      }
      job.polls += 1;
      if (mockMode === "hold_queued") {
        job.status = "queued";
        return json(200, { job_id: jid, status: "queued", queue_position: 1 });
      }
      if (job.polls === 1) {
        job.status = "running";
        return json(200, { job_id: jid, status: "running", queue_position: 0 });
      }
      job.status = "completed";
      return json(200, { job_id: jid, status: "completed", result_available: true });
    }

    return json(404, { detail: "Not found" });
  });

  await new Promise<void>((resolve) => {
    mockEngineServer.listen(0, "127.0.0.1", () => resolve());
  });
  const engineAddr = mockEngineServer.address();
  assert.ok(engineAddr && typeof engineAddr === "object");
  const mockEngineUrl = `http://127.0.0.1:${engineAddr.port}`;

  // Configure Lumina server env BEFORE importing ../server
  process.env.NODE_ENV = "production";
  process.env.PHOTOCLIP_EMBEDDED = "1";
  process.env.PHOTOCLIP_HOST = "127.0.0.1";
  process.env.PHOTOCLIP_MCP_DISCOVERY_PATH = discoveryPath;
  process.env.PHOTOCLIP_ANDY_AUTH_PATH = authPath;
  process.env.ANDY_ENGINE_URL = mockEngineUrl;
  delete process.env.ANDY_ENGINE_TOKEN;

  const { startServer } = await import("../server");
  const { port: luminaPort, server: luminaServer, uiToken } = await startServer(0);
  const luminaBaseUrl = `http://127.0.0.1:${luminaPort}`;
  const uiHeaders = {
    "Content-Type": "application/json",
    "X-Lumina-UI": "1",
    Authorization: `Bearer ${uiToken}`,
  };

  // Real CommandEngine + History Stack (matching App.tsx)
  let projectId = "proj-andy-01";
  let stateRevision = 1;
  let lightroom: LightroomSettings = JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM));
  let history: EditorSnapshot[] = [
    {
      templateId: "original",
      canvasWidth: 960,
      canvasHeight: 1200,
      lightroom: JSON.parse(JSON.stringify(lightroom)),
      retouch: { ...DEFAULT_RETOUCH },
      background: { ...DEFAULT_BACKGROUND },
      layers: [],
    },
  ];
  let historyIdx = 0;
  let mcpSettings: McpBridgeSettings = {
    ...DEFAULT_MCP_BRIDGE_SETTINGS,
    enabled: false, // MCP strictly OFF for Scenario 18!
  };
  let nextApprovalDecision = true;
  let onApprovalRequestedHook: (() => void) | null = null;
  const approvalsSeen: McpPendingApproval[] = [];
  const auditLog: McpAuditEntry[] = [];

  const commandEngine = new LuminaCommandEngine({
    getState: () => ({
      projectId,
      projectName: "Sesja Andy Test",
      stateRevision,
      activePhoto: {
        id: "sample-1",
        name: "Portret_Test.jpg",
        src: "data:image/png;base64,iVBORw0KGgo=",
        category: "Portret",
        cameraMeta: "50mm f/1.8",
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
      renderedCanvas: null,
      histogram: emptyHistogram(),
    }),
    getMcpSettings: () => mcpSettings,
    approveProject: () => {},
    setPreviewConsent: () => {},
    applyLightroomAtomic: (nextLr) => {
      lightroom = nextLr;
      history = history.slice(0, historyIdx + 1);
      history.push({
        ...history[historyIdx],
        lightroom: JSON.parse(JSON.stringify(nextLr)),
      });
      historyIdx = history.length - 1;
      stateRevision += 1;
    },
    performUndo: () => {
      if (historyIdx <= 0) return false;
      historyIdx -= 1;
      lightroom = JSON.parse(JSON.stringify(history[historyIdx].lightroom));
      stateRevision += 1;
      return true;
    },
    performRedo: () => {
      if (historyIdx >= history.length - 1) return false;
      historyIdx += 1;
      lightroom = JSON.parse(JSON.stringify(history[historyIdx].lightroom));
      stateRevision += 1;
      return true;
    },
    requestUserApproval: async (pending, signal) => {
      approvalsSeen.push(pending);
      onApprovalRequestedHook?.();
      if (signal?.aborted) return false;
      return nextApprovalDecision;
    },
    appendAuditEntry: (entry) => {
      auditLog.push(entry);
    },
  });

  const makeContext = () => {
    const st = commandEngine.getState();
    return buildAndyInterpretAppContext({
      projectId: st.projectId,
      projectName: st.projectName,
      activePhotoName: st.activePhoto?.name ?? null,
      lightroom: st.lightroom,
      canUndo: st.canUndo,
      canRedo: st.canRedo,
      historyIndex: st.historyIndex,
      historyLength: st.historyLength,
    });
  };

  try {
    // Reject unauthenticated callers to /api/andy/*
    const unauthAndy = await fetch(`${luminaBaseUrl}/api/andy/status`);
    assert.ok(unauthAndy.status === 401 || unauthAndy.status === 403);

    // Scenario 1 + 17: Valid token config, routing/resolve readiness, zero token leak
    const statusInitialRes = await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders });
    assert.equal(statusInitialRes.status, 200);
    const statusInitial = (await statusInitialRes.json()) as Record<string, unknown>;
    assert.equal(statusInitial.connectionState, "unauthorized");
    assert.equal(statusInitial.tokenConfigured, false);

    const cfgRes = await fetch(`${luminaBaseUrl}/api/andy/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ engineUrl: mockEngineUrl, token: VALID_TOKEN }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgBody = (await cfgRes.json()) as Record<string, unknown>;
    assert.equal(cfgBody.connectionState, "ready");
    assert.equal(cfgBody.authValid, true);
    assert.equal(cfgBody.capabilityAllowed, true);
    assert.equal(cfgBody.modelReady, true);
    assert.equal(cfgBody.resolvedModelId, ANDY_DEFAULT_MODEL_ID);
    assert.equal(cfgBody.storageMode, "safeStorage");
    assert.ok(!JSON.stringify(cfgBody).includes(VALID_TOKEN), "Bearer token leaked in /api/andy/config response!");

    // Check auth file on disk has NO plaintext token
    const rawAuthFile = fs.readFileSync(authPath, "utf8");
    assert.ok(!rawAuthFile.includes(VALID_TOKEN), "Plaintext token written to disk!");
    assert.ok(rawAuthFile.includes(fakeEncryptPrefix), "Expected safeStorage-encrypted token on disk");
    console.log("[MOCK PASS] 1 & 17. Autoryzacja Bearer, routing/resolve, safeStorage i brak wycieku tokenu");

    // Scenario 2 & 3: Async job submission + polling + exact REST v1 envelope + sync diagnostic endpoint
    const startJobRes = await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({
        command: "Rozjaśnij cienie i lekko ociepl zdjęcie",
        appContext: makeContext(),
        timeoutSeconds: 45,
      }),
    });
    assert.equal(startJobRes.status, 200);
    const startedJob = (await startJobRes.json()) as { ok: true; jobId: string; requestId: string };
    assert.ok(startedJob.jobId.startsWith("job-lumina-"));

    // Inspect exact envelope received by Mock Andy Engine
    const postJobReq = seenRequests.find((r) => r.url === "/api/v1/jobs" && r.method === "POST");
    assert.ok(postJobReq);
    const envBody = postJobReq.body as Record<string, unknown>;
    assert.equal(envBody.contract_version, ANDY_CONTRACT_VERSION);
    assert.equal(envBody.client_app, ANDY_CLIENT_APP);
    assert.equal(envBody.capability_id, ANDY_CAPABILITY_ID);
    assert.equal(envBody.requested_model_id, ANDY_DEFAULT_MODEL_ID);
    assert.equal(postJobReq.headers["x-client-app"], "lumina");
    assert.equal(postJobReq.headers.authorization, `Bearer ${VALID_TOKEN}`);
    const payloadObj = envBody.payload as Record<string, unknown>;
    assert.equal(payloadObj.think, false);
    assert.equal(payloadObj.command, "Rozjaśnij cienie i lekko ociepl zdjęcie");
    const availActions = payloadObj.available_actions as Array<{ name: string; parameters?: { properties?: Record<string, unknown> } }>;
    const applyActionSchema = availActions.find((a) => a.name === "apply_adjustments");
    assert.ok(applyActionSchema && !("reset" in (applyActionSchema.parameters?.properties || {})), "reset must not be exposed in v1");

    // Poll until completed
    const poll1 = await (await fetch(`${luminaBaseUrl}/api/andy/jobs/${startedJob.jobId}`, { headers: uiHeaders })).json();
    assert.equal(poll1.status, "running");
    const poll2 = await (await fetch(`${luminaBaseUrl}/api/andy/jobs/${startedJob.jobId}`, { headers: uiHeaders })).json();
    assert.equal(poll2.status, "completed");
    assert.ok(poll2.output);

    // Also verify diagnostic sync endpoint (/api/v1/inference)
    const syncRes = await fetch(`${luminaBaseUrl}/api/andy/test-sync`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ command: "Rozjaśnij cienie", appContext: makeContext(), timeoutSeconds: 30 }),
    });
    assert.equal(syncRes.status, 200);
    const syncBody = await syncRes.json();
    assert.equal(syncBody.ok, true);
    assert.equal(syncBody.output.executed, false);
    console.log("[MOCK PASS] 2 & 3. Kontrakt REST v1 (think: false, bez reset) + async jobs + diagnostyczny /api/v1/inference");

    // Scenario 4: Reject malformed JSON & executed: true
    mockMode = "malformed_json";
    const badJsonJob = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Test", appContext: makeContext() }),
      })
    ).json();
    await fetch(`${luminaBaseUrl}/api/andy/jobs/${badJsonJob.jobId}`, { headers: uiHeaders });
    const badJsonPoll = await fetch(`${luminaBaseUrl}/api/andy/jobs/${badJsonJob.jobId}`, { headers: uiHeaders });
    assert.equal(badJsonPoll.status, 502);

    mockMode = "executed_true";
    const execTrueJob = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Test", appContext: makeContext() }),
      })
    ).json();
    await fetch(`${luminaBaseUrl}/api/andy/jobs/${execTrueJob.jobId}`, { headers: uiHeaders });
    const execTruePoll = await fetch(`${luminaBaseUrl}/api/andy/jobs/${execTrueJob.jobId}`, { headers: uiHeaders });
    assert.equal(execTruePoll.status, 502);
    mockMode = "normal";
    console.log("[MOCK PASS] 4. Odrzucenie niepoprawnego JSON oraz odpowiedzi z executed=true");

    // Scenario 5 & 6: Reject unknown tool, reset, NaN, out-of-bounds, mixed undo+adjustments, conflicting modes
    assert.throws(() =>
      compileAndyProposal(
        {
          intent: "Reset",
          needs_clarification: false,
          clarification_question: null,
          proposed_actions: [{ name: "reset_all", arguments: {} }],
          executed: false,
        },
        lightroom,
        { canUndo: false, canRedo: false }
      )
    );
    assert.throws(() =>
      compileAndyProposal(
        {
          intent: "Reset param",
          needs_clarification: false,
          clarification_question: null,
          proposed_actions: [{ name: "apply_adjustments", arguments: { reset: true, exposure: 0.5 } }],
          executed: false,
        },
        lightroom,
        { canUndo: false, canRedo: false }
      )
    );
    assert.throws(() =>
      compileAndyProposal(
        {
          intent: "Out of bounds",
          needs_clarification: false,
          clarification_question: null,
          proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "set", exposure: 99 } }],
          executed: false,
        },
        lightroom,
        { canUndo: false, canRedo: false }
      )
    );
    assert.throws(() =>
      compileAndyProposal(
        {
          intent: "NaN",
          needs_clarification: false,
          clarification_question: null,
          proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "set", exposure: Number.NaN } }],
          executed: false,
        },
        lightroom,
        { canUndo: false, canRedo: false }
      )
    );
    const mixedUndoCompiled = compileAndyProposal(
      {
        intent: "Mixed",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          { name: "undo", arguments: {} },
          { name: "apply_adjustments", arguments: { mode: "delta", shadows: 15 } },
        ],
        executed: false,
      },
      lightroom,
      { canUndo: true, canRedo: false }
    );
    assert.equal(mixedUndoCompiled.kind, "clarification");
    const conflictModesCompiled = compileAndyProposal(
      {
        intent: "Conflict",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          { name: "apply_adjustments", arguments: { mode: "set", exposure: 0.5 } },
          { name: "apply_adjustments", arguments: { mode: "delta", exposure: 0.2 } },
        ],
        executed: false,
      },
      lightroom,
      { canUndo: false, canRedo: false }
    );
    assert.equal(conflictModesCompiled.kind, "clarification");
    console.log("[MOCK PASS] 5 & 6. Odrzucenie nieznanych akcji, resetu, NaN, out-of-bounds i sprzecznych trybów");

    // Scenario 7: set vs delta + verified negative dark vignette
    const setCompiled = compileAndyProposal(
      {
        intent: "Ustaw ekspozycję na 0.5 i ciemną winietę -25",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          {
            name: "apply_adjustments",
            arguments: { mode: "set", exposure: 0.5, vignette: -25 },
          },
        ],
        executed: false,
      },
      lightroom,
      { canUndo: false, canRedo: false }
    );
    assert.equal(setCompiled.kind, "adjustments");
    assert.equal(setCompiled.compiledArgs.exposure, 0.5);
    assert.equal(setCompiled.compiledArgs.vignette, -25);
    const deltaCompiled = compileAndyProposal(
      {
        intent: "Zwiększ ekspozycję o 0.3",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          {
            name: "apply_adjustments",
            arguments: { mode: "delta", exposure: 0.3 },
          },
        ],
        executed: false,
      },
      { ...lightroom, exposure: 0.5 },
      { canUndo: false, canRedo: false }
    );
    assert.equal(deltaCompiled.kind, "adjustments");
    assert.equal(deltaCompiled.compiledArgs.exposure, 0.8);
    console.log("[MOCK PASS] 7. Rozróżnienie set vs delta oraz ujemna ciemna winieta (-25)");

    // Scenario 8 & 18: User rejects proposal (while MCP is OFF and even with skipApproval: true -> Andy NEVER bypasses!)
    const compiledForApprove = compileAndyProposal(poll2.output, lightroom, {
      canUndo: false,
      canRedo: false,
    });
    assert.equal(compiledForApprove.kind, "adjustments");

    nextApprovalDecision = false;
    await assert.rejects(
      () =>
        commandEngine.execute(compiledForApprove.tool, compiledForApprove.compiledArgs, {
          source: "andy",
          actor: "Andy AI (Qwen)",
          requestId: "req-reject-01",
          expectedState: { projectId, stateRevision, historyIndex: historyIdx },
          skipApproval: true, // must be ignored for source === 'andy'!
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "USER_REJECTED"
    );
    assert.equal(lightroom.shadows, 0);
    assert.equal(history.length, 1);
    assert.equal(auditLog[auditLog.length - 1]?.source, "andy");
    assert.equal(auditLog[auditLog.length - 1]?.status, "rejected");
    console.log("[MOCK PASS] 8 & 18. Odrzucenie bez zmian, ignorowanie skipApproval, praca przy MCP=OFF");

    // Scenario 9 & 15: Approve shadows + temperature -> 1 Undo step; duplicate requestId rejected
    nextApprovalDecision = true;
    const execRes = await commandEngine.execute(
      compiledForApprove.tool,
      compiledForApprove.compiledArgs,
      {
        source: "andy",
        actor: "Andy AI (Qwen)",
        requestId: startedJob.requestId,
        expectedState: { projectId, stateRevision, historyIndex: historyIdx },
      }
    );
    assert.equal(execRes.undoStepCreated, true);
    assert.equal(lightroom.shadows, 25);
    assert.equal(lightroom.temperature, 8);
    assert.equal(history.length, 2);
    assert.equal(historyIdx, 1);

    await assert.rejects(
      () =>
        commandEngine.execute(compiledForApprove.tool, compiledForApprove.compiledArgs, {
          source: "andy",
          actor: "Andy AI (Qwen)",
          requestId: startedJob.requestId,
          expectedState: { projectId, stateRevision, historyIndex: historyIdx },
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "DUPLICATE_REQUEST"
    );
    console.log("[MOCK PASS] 9 & 15. Atomowe zatwierdzenie (1 krok Undo) + ochrona przed duplikatem request_id");

    // Scenario 10: Undo and Redo move historyIndex cleanly without extra snapshots
    const undoRes = await commandEngine.execute("undo", {}, {
      source: "andy",
      requestId: "req-undo-01",
      expectedState: { projectId, stateRevision, historyIndex: historyIdx },
    });
    assert.equal(undoRes.undoStepCreated, false);
    assert.equal(historyIdx, 0);
    assert.equal(lightroom.shadows, 0);

    const redoRes = await commandEngine.execute("redo", {}, {
      source: "andy",
      requestId: "req-redo-01",
      expectedState: { projectId, stateRevision, historyIndex: historyIdx },
    });
    assert.equal(redoRes.undoStepCreated, false);
    assert.equal(historyIdx, 1);
    assert.equal(lightroom.shadows, 25);
    console.log("[MOCK PASS] 10. Undo i Redo przez CommandEngine bez nadmiarowych snapshotów");

    // Scenario 11 & 12: Real Engine job cancel + refusing foreign kadra job + late response ignored
    mockMode = "hold_queued";
    const cancelJobStart = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Zwiększ kontrast", appContext: makeContext() }),
      })
    ).json();
    const cancelRes = await fetch(
      `${luminaBaseUrl}/api/andy/jobs/${cancelJobStart.jobId}/cancel`,
      { method: "POST", headers: uiHeaders, body: JSON.stringify({}) }
    );
    assert.equal(cancelRes.status, 200);
    const cancelPoll = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs/${cancelJobStart.jobId}`, { headers: uiHeaders })
    ).json();
    assert.equal(cancelPoll.status, "cancelled");

    // Foreign job owned by kadra must be blocked by Lumina server (403 JOB_NOT_OWNED)
    const kadraCancelCallsBefore = seenRequests.filter((r) => r.url.includes("job-kadra-foreign-001")).length;
    const foreignCancelRes = await fetch(
      `${luminaBaseUrl}/api/andy/jobs/job-kadra-foreign-001/cancel`,
      { method: "POST", headers: uiHeaders, body: JSON.stringify({}) }
    );
    assert.equal(foreignCancelRes.status, 403);
    const foreignBody = await foreignCancelRes.json();
    assert.equal(foreignBody.error?.code, "JOB_NOT_OWNED");
    const kadraCancelCallsAfter = seenRequests.filter((r) => r.url.includes("job-kadra-foreign-001")).length;
    assert.equal(kadraCancelCallsAfter, kadraCancelCallsBefore, "Must never forward cancel for foreign kadra job!");
    mockMode = "normal";

    // Late response after abort controller cancelled
    const lateAc = new AbortController();
    lateAc.abort();
    await assert.rejects(
      () =>
        commandEngine.execute("apply_adjustments", { mode: "set", contrast: 30 }, {
          source: "andy",
          requestId: "req-late-cancelled-01",
          expectedState: { projectId, stateRevision, historyIndex: historyIdx },
          signal: lateAc.signal,
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "CANCELLED"
    );
    assert.equal(lightroom.contrast, 0);
    console.log("[MOCK PASS] 11 & 12. Realne anulowanie zadania Engine, blokada cudzych zadań kadry i ignorowanie spóźnionej odpowiedzi");

    // Scenario 13 & 14: Stale state on project switch AND mid-flight slider edit before approval resolves
    const expectedBeforeProjectChange = { projectId, stateRevision, historyIndex: historyIdx };
    projectId = "proj-switched-02";
    await assert.rejects(
      () =>
        commandEngine.execute("apply_adjustments", { mode: "set", exposure: 1.0 }, {
          source: "andy",
          requestId: "req-stale-project-01",
          expectedState: expectedBeforeProjectChange,
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "STALE_STATE"
    );

    const expectedBeforeManualEdit = { projectId, stateRevision, historyIndex: historyIdx };
    onApprovalRequestedHook = () => {
      // Simulate user manually moving exposure slider right before approving Andy!
      lightroom = { ...lightroom, exposure: -0.4 };
      stateRevision += 1;
    };
    await assert.rejects(
      () =>
        commandEngine.execute("apply_adjustments", { mode: "set", shadows: 50 }, {
          source: "andy",
          requestId: "req-stale-slider-01",
          expectedState: expectedBeforeManualEdit,
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "STALE_STATE"
    );
    onApprovalRequestedHook = null;
    assert.equal(lightroom.exposure, -0.4);
    assert.equal(lightroom.shadows, 25, "Stale Andy proposal must NOT overwrite manual edit!");
    console.log("[MOCK PASS] 13 & 14. Ochrona STALE_STATE przy zmianie projektu i ręcznej edycji przed zatwierdzeniem");

    // Scenario 16 & 20: Engine unreachable -> 503 ENGINE_UNREACHABLE (no Gemini fallback), UI commands still work
    await new Promise<void>((resolve) => mockEngineServer.close(() => resolve()));
    const offlineStatus = await (
      await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })
    ).json();
    assert.equal(offlineStatus.connectionState, "engine-unavailable");
    const offlineJob = await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ command: "Rozjaśnij cienie", appContext: makeContext() }),
    });
    assert.equal(offlineJob.status, 503);
    const offlineErr = await offlineJob.json();
    assert.equal(offlineErr.error?.code, "ENGINE_UNREACHABLE");
    assert.ok(!JSON.stringify(offlineErr).includes(VALID_TOKEN));

    // UI edit works offline without Andy Engine or MCP
    const uiEdit = await commandEngine.execute("apply_adjustments", { mode: "set", clarity: 18 }, {
      source: "ui",
      actor: "Użytkownik",
    });
    assert.equal(uiEdit.ok, true);
    assert.equal(lightroom.clarity, 18);
    console.log("[MOCK PASS] 16 & 20. Offline Engine (503 bez fallbacku do Gemini) i pełna sprawność ręcznego UI");

    // Scenario 19: Existing MCP Bridge untouched (8 tools, bridgeEnabled=false by default)
    const mcpStatus = await (
      await fetch(`${luminaBaseUrl}/api/mcp/ui/status`, { headers: uiHeaders })
    ).json();
    assert.equal(mcpStatus.bridgeEnabled, false);
    const caps = await commandEngine.execute("get_capabilities", {}, { source: "ui" });
    assert.equal((caps.result as { tools: unknown[] }).tools.length, MCP_TOOL_NAMES.length);
    assert.equal(MCP_TOOL_NAMES.length, 8);
    console.log("[MOCK PASS] 19. Istniejący Lumina AI Bridge (MCP, 8 narzędzi) nienaruszony");

    console.log("=== ALL 20 MOCK / INTEGRATION SCENARIOS PASSED ===");
  } finally {
    delete (globalThis as Record<string, unknown>).__luminaAndySecretBridge;
    await new Promise<void>((resolve) => luminaServer.close(() => resolve()));
    try {
      await new Promise<void>((resolve) => mockEngineServer.close(() => resolve()));
    } catch {
      // already closed in scenario 16
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
