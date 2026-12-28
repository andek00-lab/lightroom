import { conflictingExposure, prepareAndyCommand, requiresQuestion } from "../src/shared/andyCommandPolicy.mjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { isAllowedEngineUrl } from "../server/andyEngineClient";
import { DEFAULT_BACKGROUND, DEFAULT_LIGHTROOM, DEFAULT_RETOUCH } from "../src/data/presets";
import { CommandExecutionError, LuminaCommandEngine } from "../src/engine/commandEngine";
import {
  ANDY_CAPABILITY_ID,
  ANDY_CLIENT_APP,
  ANDY_CONTRACT_VERSION,
  ANDY_DEFAULT_MODEL_ID,
  buildAndyInterpretAppContext,
  buildPhotographyContext,
  compileAndyProposal,
  evaluateAndySemanticQuality,
  evaluateRoutingReadiness,
} from "../src/shared/andyEngineContract";
import {
  getAndyV1ExecutableToolNames,
  getPhotographyToolSpec,
  PHOTOGRAPHY_TOOL_REGISTRY,
} from "../src/shared/photographyToolRegistry";
import {
  DEFAULT_MCP_BRIDGE_SETTINGS,
  MCP_TOOL_NAMES,
  McpAuditEntry,
  McpBridgeSettings,
  McpPendingApproval,
} from "../src/shared/mcpContract";
import { EditorSnapshot, FaceLandmarks, HistogramData, LightroomSettings } from "../src/types/editor";

function emptyHistogram(): HistogramData {
  const bins = new Array<number>(64).fill(0);
  return { r: [...bins], g: [...bins], b: [...bins], luma: [...bins] };
}

/**
 * Pure structural RBAC TOML validator mirroring Andy AI Engine's `[[clients]]` schema
 * (used to verify FIX-01 & negative RBAC scenarios #9, #10, #11 cleanly without regex-rewriting).
 */
function validateClientsTomlPolicy(
  tomlText: string,
  previousKadraBlock?: string
): { ok: true; clients: Array<Record<string, unknown>> } | { ok: false; reason: string } {
  const lines = tomlText.split(/\r?\n/);
  const clients: Array<Record<string, unknown>> = [];
  let current: Record<string, unknown> | null = null;
  let inInvalidClientsDict = false;

  for (const raw of lines) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) continue;

    if (line.startsWith("[[") && line.endsWith("]]")) {
      const tableName = line.slice(2, -2).trim();
      if (tableName !== "clients") {
        return { ok: false, reason: `Nieoczekiwana tablica TOML [[${tableName}]].` };
      }
      current = {};
      clients.push(current);
      inInvalidClientsDict = false;
      continue;
    }

    if (line.startsWith("[") && line.endsWith("]")) {
      const tableName = line.slice(1, -1).trim();
      if (tableName === "clients.lumina" || tableName.startsWith("clients.")) {
        inInvalidClientsDict = true;
        return {
          ok: false,
          reason: `Niedozwolony słownik [${tableName}] — Engine wymaga tablicy [[clients]] z polem client_id.`,
        };
      }
      current = null;
      continue;
    }

    if (inInvalidClientsDict || !current) continue;
    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    const valRaw = line.slice(eqIdx + 1).trim();
    if (key === "token" || key === "raw_token") {
      return {
        ok: false,
        reason: `Niedozwolone jawne pole '${key}' w [[clients]] (wymagane token_env lub token_hash + token_salt).`,
      };
    }
    try {
      current[key] = JSON.parse(valRaw);
    } catch {
      current[key] = valRaw;
    }
  }

  if (clients.length === 0) {
    return { ok: false, reason: "Brak wpisów [[clients]] w konfiguracji RBAC." };
  }

  for (const c of clients) {
    if (typeof c.client_id !== "string" || !c.client_id) {
      return { ok: false, reason: "Brak pola client_id we wpisie [[clients]]." };
    }
    const hasEnv = typeof c.token_env === "string" && c.token_env.length > 0;
    const hasHash =
      typeof c.token_hash === "string" &&
      c.token_hash.length > 0 &&
      typeof c.token_salt === "string" &&
      c.token_salt.length > 0;
    if (!hasEnv && !hasHash) {
      return {
        ok: false,
        reason: `Klient ${String(c.client_id)} nie ma token_env ani pary token_hash/token_salt.`,
      };
    }
  }

  if (previousKadraBlock) {
    const kadraEntries = clients.filter((c) => c.client_id === "kadra");
    if (kadraEntries.length !== 1 || !tomlText.includes(previousKadraBlock.trim())) {
      return {
        ok: false,
        reason: "Naruszenie izolacji: wpis klienta 'kadra' został zmodyfikowany lub usunięty.",
      };
    }
  }

  return { ok: true, clients };
}

interface MockJobRecord {
  job_id: string;
  request_id: string;
  client_app: string;
  model_id: string;
  status: "queued" | "running" | "completed" | "cancelled" | "failed" | "timed_out";
  polls: number;
  envelope: Record<string, unknown>;
  output?: unknown;
  result_success: boolean;
  result_available: boolean;
  result_null: boolean;
  flat_result: boolean;
  override_request_id?: string;
  override_job_id?: string;
  override_model_id?: string;
  override_capability_id?: string;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

async function main() {
  console.log("=== LUMINA-ANDY-01-FIX-02 + FIX-03 Test Suite [MOCK ENGINE / PYDANTIC CONTRACT — NO LIVE GPU] ===");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "lumina-andy-fix-test-"));
  const discoveryPath = path.join(tmpDir, "mcp-bridge.json");
  const authPath = path.join(tmpDir, "andy-engine-auth.json");
  const VALID_TOKEN = "andy_lumina_secret_token_test_9911";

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

  const seenRequests: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: unknown; timestampMs: number }> = [];
  const apiV1Timestamps: number[] = [];
  let enforce60Per60Limiter = false;
  const jobs = new Map<string, MockJobRecord>();
  jobs.set("job-kadra-foreign-001", {
    job_id: "job-kadra-foreign-001",
    request_id: "kadra-req-001",
    client_app: "kadra",
    model_id: "siglip2-base-patch16-224",
    status: "running",
    polls: 0,
    envelope: {},
    result_success: true,
    result_available: true,
    result_null: false,
    flat_result: false,
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    finished_at: null,
  });

  type MockRoutingVariant =
    | "normal_unloaded"
    | "missing_decision_status"
    | "inference_not_ready"
    | "wrong_selected_model"
    | "fallback_used";
  type MockExecVariant =
    | "normal"
    | "malformed_json"
    | "executed_true"
    | "hold_queued"
    | "result_success_false"
    | "result_unavailable"
    | "result_null"
    | "flat_result"
    | "mismatch_request_id"
    | "mismatch_job_id"
    | "mismatch_model_id"
    | "mismatch_capability_id"
    | "job_timed_out"
    | "redirect_external";
  type MockRateLimitVariant =
    | "none"
    | "info_429"
    | "poll_once_429"
    | "max_active_jobs_429"
    | "queue_overloaded_429"
    | "cancel_429_once";

  let routingVariant: MockRoutingVariant = "normal_unloaded";
  let execVariant: MockExecVariant = "normal";
  let throttleResult = false;
  let deferCancel = false;
  let rateLimitVariant: MockRateLimitVariant = "none";
  let nextMockOutput: unknown = null;
  let jobCounter = 0;

  // Strict Pydantic-like mock of Andy AI Engine 0.7.0 (commit 82e95dc553aac3cb21b760201a00c529498771c9)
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
    const nowMs = Date.now();
    seenRequests.push({
      method: req.method || "GET",
      url,
      headers: req.headers,
      body: parsedBody,
      timestampMs: nowMs,
    });

    const json = (code: number, payload: unknown, extraHeaders: Record<string, string> = {}) => {
      res.writeHead(code, { "Content-Type": "application/json", ...extraHeaders });
      res.end(JSON.stringify(payload));
    };

    if (execVariant === "redirect_external" && url.startsWith("/api/v1/")) {
      res.writeHead(302, { Location: "https://evil.example/steal-token" });
      res.end();
      return;
    }

    if (url === "/health" && req.method === "GET") {
      return json(200, { status: "ok", service: "andy-ai-engine-mock" });
    }
    if (url === "/ready" && req.method === "GET") {
      return json(200, { ready: true, status: "ready" });
    }

    const auth = req.headers.authorization;
    if (auth !== `Bearer ${VALID_TOKEN}`) {
      return json(401, { detail: "Invalid or missing Bearer token" });
    }

    if (enforce60Per60Limiter && url.startsWith("/api/v1/")) {
      while (apiV1Timestamps.length > 0 && nowMs - apiV1Timestamps[0] >= 60_000) {
        apiV1Timestamps.shift();
      }
      apiV1Timestamps.push(nowMs);
      if (apiV1Timestamps.length > 60) {
        return json(
          429,
          {
            error_code: "RATE_LIMIT_EXCEEDED",
            detail: "Rate limit 60 requests per 60 seconds exceeded for client lumina",
          },
          { "Retry-After": "15" }
        );
      }
    }

    if (url === "/api/v1/info" && req.method === "GET") {
      if (rateLimitVariant === "info_429") {
        return json(
          429,
          {
            error_code: "RATE_LIMIT_EXCEEDED",
            detail: "Client lumina exceeded 60 requests / 60s window",
          },
          { "Retry-After": "12" }
        );
      }
      return json(200, { version: "0.7.0", client_app: "lumina" });
    }

    if (url === "/api/v1/capabilities" && req.method === "GET") {
      return json(200, {
        capabilities: [
          {
            capability_id: ANDY_CAPABILITY_ID,
            available: true,
            allowed: true,
          },
        ],
      });
    }

    // Strict RoutingResolveRequest validation (extra="forbid" -> NO client_app!)
    if (url === "/api/v1/routing/resolve" && req.method === "POST") {
      const b = (parsedBody || {}) as Record<string, unknown>;
      const allowedFields = new Set([
        "contract_version",
        "capability_id",
        "requested_model_id",
        "correlation_id",
        "allow_fallback",
      ]);
      for (const k of Object.keys(b)) {
        if (!allowedFields.has(k)) {
          return json(422, {
            detail: [
              {
                type: "extra_forbidden",
                loc: ["body", k],
                msg: "Extra inputs are not permitted",
              },
            ],
          });
        }
      }
      if (b.allow_fallback !== false) {
        return json(422, { detail: "allow_fallback must be false for Lumina strict routing" });
      }

      if (routingVariant === "missing_decision_status") {
        return json(200, {
          reason_code: null,
          selected_model_id: ANDY_DEFAULT_MODEL_ID,
          inference_ready: true,
          fallback_used: false,
          error_code: null,
        });
      }
      if (routingVariant === "inference_not_ready") {
        return json(200, {
          decision_status: "RESOLVED_EXECUTABLE",
          reason_code: "OLLAMA_WARMING",
          selected_model_id: ANDY_DEFAULT_MODEL_ID,
          model_availability: "available",
          runtime_availability: "available",
          adapter_availability: "available",
          model_load_state: "unloaded",
          inference_ready: false,
          fallback_used: false,
          error_code: null,
        });
      }
      if (routingVariant === "wrong_selected_model") {
        return json(200, {
          decision_status: "RESOLVED_EXECUTABLE",
          reason_code: null,
          selected_model_id: "some-other-model",
          model_availability: "available",
          runtime_availability: "available",
          adapter_availability: "available",
          model_load_state: "loaded",
          inference_ready: true,
          fallback_used: false,
          error_code: null,
        });
      }
      if (routingVariant === "fallback_used") {
        return json(200, {
          decision_status: "RESOLVED_EXECUTABLE",
          reason_code: "FALLBACK_SELECTED",
          selected_model_id: ANDY_DEFAULT_MODEL_ID,
          model_availability: "available",
          runtime_availability: "available",
          adapter_availability: "available",
          model_load_state: "loaded",
          inference_ready: true,
          fallback_used: true,
          error_code: null,
        });
      }

      // Real RoutingResolveResponse when model is unloaded on-demand yet executable
      return json(200, {
        decision_status: "RESOLVED_EXECUTABLE",
        reason_code: null,
        selected_model_id: ANDY_DEFAULT_MODEL_ID,
        model_availability: "available",
        runtime_availability: "available",
        adapter_availability: "available",
        model_load_state: "unloaded",
        inference_ready: true,
        fallback_used: false,
        error_code: null,
      });
    }

    const validateEnvelopePayload = (env: Record<string, unknown>): string | null => {
      const payload = env.payload as Record<string, unknown> | undefined;
      if (!payload || typeof payload !== "object") return "payload must be object";
      // FIX-02: Engine OllamaAdapter strictly requires payload.app_context to be string!
      if (typeof payload.app_context !== "string") {
        return "payload.app_context must be a JSON string (OllamaAdapter requires str, not dict)";
      }
      let parsedCtx: Record<string, unknown>;
      try {
        parsedCtx = JSON.parse(payload.app_context) as Record<string, unknown>;
      } catch {
        return "payload.app_context must be valid JSON string";
      }
      if ("project_id" in parsedCtx || "project_name" in parsedCtx || "active_photo_name" in parsedCtx) {
        return "app_context must not include project_id, project_name or active_photo_name";
      }
      return null;
    };

    if (url === "/api/v1/inference" && req.method === "POST") {
      const env = parsedBody as Record<string, unknown>;
      const payloadErr = validateEnvelopePayload(env);
      if (payloadErr) {
        return json(422, { detail: [{ type: "string_type", loc: ["body", "payload", "app_context"], msg: payloadErr }] });
      }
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
        success: execVariant !== "result_success_false",
        contract_version: ANDY_CONTRACT_VERSION,
        request_id: env.request_id,
        capability_id: ANDY_CAPABILITY_ID,
        model_id: ANDY_DEFAULT_MODEL_ID,
        device_used: "cuda:0",
        output,
      });
    }

    if (url === "/api/v1/jobs" && req.method === "POST") {
      if (rateLimitVariant === "max_active_jobs_429") {
        return json(
          429,
          {
            error: {
              code: "INSUFFICIENT_RESOURCES",
              message: "Klient osiągnął limit jednoczesnych aktywnych zadań (1).",
              details: { max_active_jobs: 1, active_jobs: 1 },
            },
          },
          { "Retry-After": "4" }
        );
      }
      if (rateLimitVariant === "queue_overloaded_429") {
        return json(
          429,
          {
            error_code: "QUEUE_OVERLOADED",
            detail: "Engine job queue capacity exceeded",
            retry_after_seconds: 7,
          },
          { "Retry-After": "7" }
        );
      }
      const env = parsedBody as Record<string, unknown>;
      const payloadErr = validateEnvelopePayload(env);
      if (payloadErr) {
        return json(422, { detail: [{ type: "string_type", loc: ["body", "payload", "app_context"], msg: payloadErr }] });
      }
      jobCounter += 1;
      const jobId = `job-lumina-${jobCounter}`;
      const nowIso = new Date().toISOString();
      const jobRecord: MockJobRecord = {
        job_id: jobId,
        request_id: String(env.request_id),
        client_app: ANDY_CLIENT_APP,
        model_id: String(env.requested_model_id || ANDY_DEFAULT_MODEL_ID),
        status: "queued",
        polls: 0,
        envelope: env,
        result_success: execVariant !== "result_success_false",
        result_available: execVariant !== "result_unavailable",
        result_null: execVariant === "result_null",
        flat_result: execVariant === "flat_result",
        override_request_id:
          execVariant === "mismatch_request_id" ? "wrong-request-id-999" : undefined,
        override_job_id:
          execVariant === "mismatch_job_id" ? "wrong-job-id-999" : undefined,
        override_model_id:
          execVariant === "mismatch_model_id" ? "other-model-v1" : undefined,
        override_capability_id:
          execVariant === "mismatch_capability_id" ? "vision.classify" : undefined,
        created_at: nowIso,
        started_at: null,
        finished_at: null,
        output:
          execVariant === "malformed_json"
            ? "{not valid json"
            : execVariant === "executed_true"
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
      };
      jobs.set(jobId, jobRecord);
      return json(202, {
        contract_version: ANDY_CONTRACT_VERSION,
        job_id: jobId,
        request_id: env.request_id,
        client_app: ANDY_CLIENT_APP,
        capability_id: ANDY_CAPABILITY_ID,
        requested_model_id: jobRecord.model_id,
        status: "queued",
        queue_position: 1,
        created_at: nowIso,
      });
    }

    const cancelMatch = url.match(/^\/api\/v1\/jobs\/([^/]+)\/cancel$/);
    if (cancelMatch && req.method === "POST") {
      if (rateLimitVariant === "cancel_429_once") {
        rateLimitVariant = "none";
        return json(
          429,
          {
            error_code: "RATE_LIMIT_EXCEEDED",
            detail: "Rate limit during job cancellation",
          },
          { "Retry-After": "2" }
        );
      }
      const jid = decodeURIComponent(cancelMatch[1]);
      const job = jobs.get(jid);
      if (!job) return json(404, { detail: "Job not found" });
      if (job.client_app !== ANDY_CLIENT_APP) {
        return json(403, { detail: "Cannot cancel foreign job" });
      }
      if (deferCancel) return json(200, { job_id: jid, request_id: job.request_id, status: "RUNNING" });
      job.status = "cancelled";
      job.finished_at = new Date().toISOString();
      return json(200, {
        contract_version: ANDY_CONTRACT_VERSION,
        job_id: jid,
        request_id: job.request_id,
        status: "cancelled",
      });
    }

    const resultMatch = url.match(/^\/api\/v1\/jobs\/([^/]+)\/result$/);
    if (resultMatch && req.method === "GET") {
      if (throttleResult) {
        throttleResult = false;
        return json(429, { detail: "Rate limit during result retrieval" }, { "Retry-After": "1" });
      }
      const jid = decodeURIComponent(resultMatch[1]);
      const job = jobs.get(jid);
      if (!job) return json(404, { detail: "Result not found" });

      const execResponse = {
        contract_version: ANDY_CONTRACT_VERSION,
        request_id: job.override_request_id ?? job.request_id,
        job_id: job.override_job_id ?? jid,
        capability_id: job.override_capability_id ?? ANDY_CAPABILITY_ID,
        model_id: job.override_model_id ?? job.model_id,
        device_used: "cuda:0",
        success: job.result_success,
        output: job.result_success ? job.output : null,
        error: job.result_success
          ? null
          : { code: "INFERENCE_FAILED", message: "Adapter Ollama zwrócił błąd." },
        duration_ms: 4960,
        warnings: [],
      };

      // Negative test: flat InferenceExecuteResponse instead of JobResultResponse
      if (job.flat_result) {
        return json(200, execResponse);
      }

      // Real JobResultResponse contract from Andy AI Engine schemas.py
      return json(200, {
        contract_version: ANDY_CONTRACT_VERSION,
        job: {
          contract_version: ANDY_CONTRACT_VERSION,
          job_id: jid,
          request_id: job.request_id,
          client_app: job.client_app,
          capability_id: ANDY_CAPABILITY_ID,
          requested_model_id: job.model_id,
          status: job.status,
          queue_position: 0,
          created_at: job.created_at,
          started_at: job.started_at,
          finished_at: job.finished_at,
          error_code: null,
          error_message: null,
        },
        result_available: job.result_available,
        result: job.result_available && !job.result_null ? execResponse : null,
      });
    }

    const statusMatch = url.match(/^\/api\/v1\/jobs\/([^/]+)$/);
    if (statusMatch && req.method === "GET") {
      if (rateLimitVariant === "poll_once_429") {
        rateLimitVariant = "none";
        return json(
          429,
          {
            error_code: "RATE_LIMIT_EXCEEDED",
            detail: "Rate limit during job status polling",
          },
          { "Retry-After": "1" }
        );
      }
      const jid = decodeURIComponent(statusMatch[1]);
      const job = jobs.get(jid);
      if (!job) return json(404, { detail: "Job not found" });

      const buildDescriptor = (queuePos: number | null, errCode: string | null = null, errMsg: string | null = null) => ({
        contract_version: ANDY_CONTRACT_VERSION,
        job_id: jid,
        request_id: job.request_id,
        client_app: job.client_app,
        capability_id: ANDY_CAPABILITY_ID,
        requested_model_id: job.model_id,
        status: job.status === "timed_out" ? "TIMED_OUT" : job.status,
        queue_position: queuePos,
        created_at: job.created_at,
        started_at: job.started_at,
        finished_at: job.finished_at,
        error_code: errCode,
        error_message: errMsg,
      });

      if (job.status === "cancelled") {
        return json(200, buildDescriptor(0));
      }
      job.polls += 1;
      if (execVariant === "hold_queued") {
        job.status = "queued";
        return json(200, buildDescriptor(1));
      }
      if (job.polls === 1) {
        job.status = "running";
        job.started_at = new Date().toISOString();
        return json(200, buildDescriptor(0));
      }
      if (execVariant === "job_timed_out") {
        job.status = "timed_out";
        job.finished_at = new Date().toISOString();
        return json(200, buildDescriptor(0, "JOB_TIMED_OUT", "Engine przekroczył limit czasu zadania."));
      }
      job.status = "completed";
      job.finished_at = new Date().toISOString();
      // IMPORTANT: JobDescriptorResponse NEVER contains result_available!
      return json(200, buildDescriptor(0));
    }

    return json(404, { detail: "Not found" });
  });

  await new Promise<void>((resolve) => {
    mockEngineServer.listen(0, "127.0.0.1", () => resolve());
  });
  const engineAddr = mockEngineServer.address();
  assert.ok(engineAddr && typeof engineAddr === "object");
  const mockEngineUrl = `http://127.0.0.1:${engineAddr.port}`;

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
    enabled: false,
  };
  let nextApprovalDecision = true;
  let onApprovalRequestedHook: (() => void) | null = null;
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
    requestUserApproval: async (_pending, signal) => {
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
      lightroom: st.lightroom,
      canUndo: st.canUndo,
      canRedo: st.canRedo,
      historyIndex: st.historyIndex,
      historyLength: st.historyLength,
    });
  };

  try {
    for (const text of ["Zamień tło na niebieskie.", "Rozjaśnij i przyciemnij zdjęcie jednocześnie.",
      "Przyciemnij oraz rozjaśnij kadr.", "Zmień kolor tła na czerwony."]) {
      const prepared = prepareAndyCommand(text);
      assert.ok(requiresQuestion(prepared));
      assert.ok(prepared.includes(text));
    }
    assert.equal(conflictingExposure("Rozjaśnij cienie i przyciemnij światła."), false);
    assert.equal(prepareAndyCommand("Ociepl zdjęcie."), "Ociepl zdjęcie.");
    const context = makeContext();
    const evaluate = (command: string, output: unknown) =>
      evaluateAndySemanticQuality(command, compileAndyProposal(output, DEFAULT_LIGHTROOM,
        { canUndo: true, canRedo: true }), context.photography_context).passed;
    const adjustment = {
      intent: "Stonowanie kolorów", executed: false, needs_clarification: false,
      clarification_question: null,
      proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", desaturation: 20 } }],
    };
    assert.equal(evaluate("Kolory są zbyt intensywne.", adjustment), true);
    assert.equal(evaluate("Zamień tło na niebieskie.", adjustment), false);
    const examples = context.semantic_instructions.examples;
    const historyExample = (name: string) => examples.find(e => e.response.proposed_actions[0]?.name === name)!.response;
    assert.equal(evaluate("Ponów.", historyExample("redo")), true);
    assert.equal(evaluate("Ponów.", historyExample("undo")), false);
    assert.equal(evaluate("Zamień tło na niebieskie.", {
      intent: "Brak narzędzia", needs_clarification: true, clarification_question: "Skorygować cały kadr?",
      proposed_actions: [], executed: false,
    }), true);

    // 1 & 17: Valid token, RoutingResolveResponse RESOLVED_EXECUTABLE (even with model_load_state='unloaded'), zero token leak
    const cfgRes = await fetch(`${luminaBaseUrl}/api/andy/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ engineUrl: mockEngineUrl, token: VALID_TOKEN }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgBody = (await cfgRes.json()) as Record<string, unknown>;
    assert.equal(cfgBody.connectionState, "ready");
    assert.equal(cfgBody.routingReady, true);
    assert.equal(cfgBody.routingDecisionStatus, "RESOLVED_EXECUTABLE");
    assert.equal(cfgBody.modelLoadState, "unloaded");
    assert.equal(cfgBody.inferenceConfirmed, false, "Routing readiness must be distinct from confirmed inference!");
    assert.equal(cfgBody.modelReady, true);
    assert.equal(cfgBody.resolvedModelId, ANDY_DEFAULT_MODEL_ID);
    assert.equal(cfgBody.storageMode, "safeStorage");
    assert.ok(!JSON.stringify(cfgBody).includes(VALID_TOKEN));
    assert.ok(!fs.readFileSync(authPath, "utf8").includes(VALID_TOKEN));

    // Verify RoutingResolveRequest never sent client_app and sent allow_fallback: false
    const routingReqSeen = seenRequests.find((r) => r.url === "/api/v1/routing/resolve");
    assert.ok(routingReqSeen);
    const routingReqBody = routingReqSeen.body as Record<string, unknown>;
    assert.equal("client_app" in routingReqBody, false, "RoutingResolveRequest must NOT send client_app");
    assert.equal(routingReqBody.allow_fallback, false);
    assert.equal(typeof routingReqBody.correlation_id, "string");
    console.log("[MOCK PASS] 1 & 17. Autoryzacja Bearer, RoutingResolve (RESOLVED_EXECUTABLE, model_load_state=unloaded), safeStorage i brak wycieku tokenu");

    // Verify FIX-02-STEP-8: Before any valid inference completes, run ALL negative JobResultResponse & JobStatus checks
    // and confirm inferenceConfirmed stays false on every failure!
    const runPollToCompletion = async (variant: MockExecVariant) => {
      execVariant = variant;
      const startRes = await (
        await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
          method: "POST",
          headers: uiHeaders,
          body: JSON.stringify({ command: "Test kontraktu", appContext: makeContext() }),
        })
      ).json();
      await fetch(`${luminaBaseUrl}/api/andy/jobs/${startRes.jobId}`, { headers: uiHeaders });
      const finalResp = await fetch(`${luminaBaseUrl}/api/andy/jobs/${startRes.jobId}`, {
        headers: uiHeaders,
      });
      execVariant = "normal";
      const stCheck = await (await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })).json();
      assert.equal(
        stCheck.inferenceConfirmed,
        false,
        `inferenceConfirmed MUST remain false after negative variant ${variant}`
      );
      return finalResp;
    };

    // Płaski wynik zamiast JobResultResponse -> FAIL (502 INVALID_JOB_RESULT_CONTRACT)
    const flatRes = await runPollToCompletion("flat_result");
    assert.equal(flatRes.status, 502);
    assert.equal((await flatRes.json()).error?.code, "INVALID_JOB_RESULT_CONTRACT");

    // result_available=false -> brak wykonania (status=expired, RESULT_UNAVAILABLE)
    const unavailRes = await runPollToCompletion("result_unavailable");
    assert.equal(unavailRes.status, 200);
    const unavailBody = await unavailRes.json();
    assert.equal(unavailBody.status, "expired");
    assert.equal(unavailBody.errorCode, "RESULT_UNAVAILABLE");

    // result=null -> brak wykonania (502 EMPTY_JOB_RESULT)
    const nullRes = await runPollToCompletion("result_null");
    assert.equal(nullRes.status, 502);
    assert.equal((await nullRes.json()).error?.code, "EMPTY_JOB_RESULT");

    // result.success=false -> FAIL (502 ENGINE_INFERENCE_FAILED)
    const failSuccessRes = await runPollToCompletion("result_success_false");
    assert.equal(failSuccessRes.status, 502);
    assert.equal((await failSuccessRes.json()).error?.code, "ENGINE_INFERENCE_FAILED");

    // Niezgodny request_id -> FAIL (502 REQUEST_ID_MISMATCH)
    const mismatchReqRes = await runPollToCompletion("mismatch_request_id");
    assert.equal(mismatchReqRes.status, 502);
    assert.equal((await mismatchReqRes.json()).error?.code, "REQUEST_ID_MISMATCH");

    // Niezgodny job_id -> FAIL (502 JOB_ID_MISMATCH)
    const mismatchJobRes = await runPollToCompletion("mismatch_job_id");
    assert.equal(mismatchJobRes.status, 502);
    assert.equal((await mismatchJobRes.json()).error?.code, "JOB_ID_MISMATCH");

    // Niezgodny model_id -> FAIL (502 MODEL_ID_MISMATCH)
    const mismatchModelRes = await runPollToCompletion("mismatch_model_id");
    assert.equal(mismatchModelRes.status, 502);
    assert.equal((await mismatchModelRes.json()).error?.code, "MODEL_ID_MISMATCH");

    // Niezgodny capability_id -> FAIL (502 CAPABILITY_MISMATCH)
    const mismatchCapRes = await runPollToCompletion("mismatch_capability_id");
    assert.equal(mismatchCapRes.status, 502);
    assert.equal((await mismatchCapRes.json()).error?.code, "CAPABILITY_MISMATCH");

    // JobStatus TIMED_OUT -> status="timed_out", errorCode="JOB_TIMED_OUT", inferenceConfirmed=false
    const timedOutRes = await runPollToCompletion("job_timed_out");
    assert.equal(timedOutRes.status, 200);
    const timedOutBody = await timedOutRes.json();
    assert.equal(timedOutBody.status, "timed_out");
    assert.equal(timedOutBody.errorCode, "JOB_TIMED_OUT");
    assert.equal(lightroom.shadows, 0);
    console.log("[MOCK PASS] Kontrakt JobDescriptorResponse/JobResultResponse (płaski wynik, result_available=false, result=null, success=false, niezgodne request_id/job_id/model_id/capability_id, TIMED_OUT)");

    // 2 & 3: Prawidłowy zagnieżdżony wynik JobResultResponse -> PASS & ustawia inferenceConfirmed=true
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

    const postJobReq = seenRequests.find((r) => r.url === "/api/v1/jobs" && r.method === "POST");
    assert.ok(postJobReq);
    const envBody = postJobReq.body as Record<string, unknown>;
    const payloadObj = envBody.payload as Record<string, unknown>;
    assert.equal(typeof payloadObj.app_context, "string", "payload.app_context MUST be JSON string!");
    const parsedCtx = JSON.parse(payloadObj.app_context as string) as Record<string, unknown>;
    assert.equal("project_id" in parsedCtx, false);
    assert.equal("project_name" in parsedCtx, false);
    assert.equal("active_photo_name" in parsedCtx, false);
    assert.equal(payloadObj.think, false);
    assert.deepEqual(payloadObj.available_actions, [
      { name: "apply_adjustments" }, { name: "undo" }, { name: "redo" },
    ]);
    assert.ok(parsedCtx.adjustment_bounds, "Full adjustment bounds must remain in app_context");

    await fetch(`${luminaBaseUrl}/api/andy/jobs/${startedJob.jobId}`, { headers: uiHeaders });
    const poll2 = await (await fetch(`${luminaBaseUrl}/api/andy/jobs/${startedJob.jobId}`, { headers: uiHeaders })).json();
    assert.equal(poll2.status, "completed");
    assert.equal(poll2.modelId, ANDY_DEFAULT_MODEL_ID);
    assert.equal(poll2.deviceUsed, "cuda:0");

    // After confirmed inference, status reports inferenceConfirmed=true
    const statusAfterInf = await (await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })).json();
    assert.equal(statusAfterInf.inferenceConfirmed, true);

    const syncRes = await fetch(`${luminaBaseUrl}/api/andy/test-sync`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ command: "Rozjaśnij cienie", appContext: makeContext(), timeoutSeconds: 30 }),
    });
    assert.equal(syncRes.status, 200);
    console.log("[MOCK PASS] 2 & 3. Prawidłowy zagnieżdżony JobResultResponse, app_context JSON string, inferenceConfirmed=true i /api/v1/inference");

    // === FIX-08 NEGATIVE TESTS (12/12) ===
    // Neg 1: app_context as object directly to Engine -> 422 FAIL
    const neg1Res = await fetch(`${mockEngineUrl}/api/v1/jobs`, {
      method: "POST",
      headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        contract_version: ANDY_CONTRACT_VERSION,
        request_id: "neg-obj-ctx",
        client_app: "lumina",
        capability_id: ANDY_CAPABILITY_ID,
        requested_model_id: ANDY_DEFAULT_MODEL_ID,
        timeout_seconds: 30,
        payload: { command: "Test", app_context: { exposure: 0 }, available_actions: [], think: false },
      }),
    });
    assert.equal(neg1Res.status, 422, "Mock Engine must reject object app_context with 422");

    // Neg 2: client_app in RoutingResolveRequest -> 422 FAIL
    const neg2Res = await fetch(`${mockEngineUrl}/api/v1/routing/resolve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        contract_version: ANDY_CONTRACT_VERSION,
        client_app: "lumina",
        capability_id: ANDY_CAPABILITY_ID,
        requested_model_id: ANDY_DEFAULT_MODEL_ID,
        allow_fallback: false,
      }),
    });
    assert.equal(neg2Res.status, 422, "Mock Engine must reject client_app in RoutingResolveRequest with 422");

    // Neg 3: Missing decision_status -> not ready (force=1 bypasses 20s cache)
    routingVariant = "missing_decision_status";
    const neg3Status = await (await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })).json();
    assert.equal(neg3Status.routingReady, false);
    assert.equal(neg3Status.modelReady, false);
    assert.notEqual(neg3Status.connectionState, "ready");

    // Neg 4: inference_ready=false -> not ready
    routingVariant = "inference_not_ready";
    const neg4Status = await (await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })).json();
    assert.equal(neg4Status.routingReady, false);
    assert.equal(neg4Status.modelReady, false);
    assert.notEqual(neg4Status.connectionState, "ready");

    // Neg 5: selected_model_id != Qwen -> not ready
    routingVariant = "wrong_selected_model";
    const neg5Status = await (await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })).json();
    assert.equal(neg5Status.routingReady, false);
    assert.equal(neg5Status.modelReady, false);
    assert.notEqual(neg5Status.connectionState, "ready");

    // Neg 6: fallback_used=true -> not ready (also verify pure evaluator directly)
    routingVariant = "fallback_used";
    const neg6Status = await (await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })).json();
    assert.equal(neg6Status.routingReady, false);
    assert.equal(neg6Status.modelReady, false);
    assert.notEqual(neg6Status.connectionState, "ready");
    assert.equal(
      evaluateRoutingReadiness(
        {
          decision_status: "RESOLVED_EXECUTABLE",
          selected_model_id: ANDY_DEFAULT_MODEL_ID,
          inference_ready: true,
          fallback_used: true,
          error_code: null,
        },
        ANDY_DEFAULT_MODEL_ID
      ).routingReady,
      false
    );
    routingVariant = "normal_unloaded";

    // Neg 7: result.success=false -> 502 FAIL
    execVariant = "result_success_false";
    const neg7Job = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Test", appContext: makeContext() }),
      })
    ).json();
    await fetch(`${luminaBaseUrl}/api/andy/jobs/${neg7Job.jobId}`, { headers: uiHeaders });
    const neg7Poll = await fetch(`${luminaBaseUrl}/api/andy/jobs/${neg7Job.jobId}`, { headers: uiHeaders });
    assert.equal(neg7Poll.status, 502);

    // Neg 8: result_available=false -> NOT success
    execVariant = "result_unavailable";
    const neg8Job = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Test", appContext: makeContext() }),
      })
    ).json();
    await fetch(`${luminaBaseUrl}/api/andy/jobs/${neg8Job.jobId}`, { headers: uiHeaders });
    const neg8Poll = await (await fetch(`${luminaBaseUrl}/api/andy/jobs/${neg8Job.jobId}`, { headers: uiHeaders })).json();
    assert.equal(neg8Poll.status, "expired");
    assert.equal(neg8Poll.errorCode, "RESULT_UNAVAILABLE");

    // Neg 9, 10, 11: Invalid [[clients]] format, plaintext token/raw_token, and kadra tampering -> FAIL
    const validKadraBlock = `
[[clients]]
client_id = "kadra"
role = "client_app"
token_env = "ANDY_KADRA_TOKEN"
allowed_capabilities = ["vision.classify"]
`;
    const validCombinedToml = `${validKadraBlock}
[[clients]]
client_id = "lumina"
role = "client_app"
token_env = "ANDY_LUMINA_CLIENT_TOKEN"
allowed_capabilities = ["text.interpret_command"]
max_active_jobs = 1
rate_limit_requests = 60
rate_limit_window_seconds = 60
mcp_allowed = false
`;
    assert.equal(validateClientsTomlPolicy(validCombinedToml, validKadraBlock).ok, true);

    // Neg 9: [clients.lumina] instead of [[clients]] -> FAIL
    const neg9Toml = `${validKadraBlock}\n[clients.lumina]\nclient_id = "lumina"\ntoken_env = "X"\n`;
    assert.equal(validateClientsTomlPolicy(neg9Toml, validKadraBlock).ok, false);

    // Neg 10: Plaintext token / raw_token -> FAIL
    const neg10Toml = `${validKadraBlock}\n[[clients]]\nclient_id = "lumina"\ntoken = "secret"\n`;
    assert.equal(validateClientsTomlPolicy(neg10Toml, validKadraBlock).ok, false);
    const neg10RawToml = `${validKadraBlock}\n[[clients]]\nclient_id = "lumina"\nraw_token = "secret"\n`;
    assert.equal(validateClientsTomlPolicy(neg10RawToml, validKadraBlock).ok, false);

    // Neg 11: Attempt to modify kadra -> FAIL
    const neg11Toml = validCombinedToml.replace('allowed_capabilities = ["vision.classify"]', 'allowed_capabilities = []');
    assert.equal(validateClientsTomlPolicy(neg11Toml, validKadraBlock).ok, false);

    // Neg 12: HTTP 3xx redirect to external address -> FAIL (blocked by redirect: "error")
    execVariant = "redirect_external";
    const neg12Res = await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ command: "Test", appContext: makeContext() }),
    });
    assert.equal(neg12Res.status, 502);
    const neg12Body = await neg12Res.json();
    assert.equal(neg12Body.error?.code, "REDIRECT_BLOCKED");
    execVariant = "normal";

    // FIX-07 URL hardening checks (non-loopback bypass removed, userinfo/path/query rejected)
    process.env.ANDY_ENGINE_ALLOW_NON_LOOPBACK = "1";
    assert.equal(isAllowedEngineUrl("http://192.168.1.10:8765").ok, false);
    assert.equal(isAllowedEngineUrl("https://evil.example:8765").ok, false);
    assert.equal(isAllowedEngineUrl("http://user:pass@127.0.0.1:8765").ok, false);
    assert.equal(isAllowedEngineUrl("http://127.0.0.1:8765/custom-path").ok, false);
    assert.equal(isAllowedEngineUrl("http://127.0.0.1:8765/?x=1").ok, false);
    assert.equal(isAllowedEngineUrl("http://127.0.0.1:8765").ok, true);
    delete process.env.ANDY_ENGINE_ALLOW_NON_LOOPBACK;
    console.log("[MOCK PASS] FIX-08 (12/12 testów negatywnych) + FIX-07 (blokada przekierowań i bypassów URL)");

    // === REMAINING REGRESSION SCENARIOS (4..20) ===
    // 4: malformed JSON & executed=true
    execVariant = "malformed_json";
    const badJsonJob = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Test", appContext: makeContext() }),
      })
    ).json();
    await fetch(`${luminaBaseUrl}/api/andy/jobs/${badJsonJob.jobId}`, { headers: uiHeaders });
    assert.equal((await fetch(`${luminaBaseUrl}/api/andy/jobs/${badJsonJob.jobId}`, { headers: uiHeaders })).status, 502);

    execVariant = "executed_true";
    const execTrueJob = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Test", appContext: makeContext() }),
      })
    ).json();
    await fetch(`${luminaBaseUrl}/api/andy/jobs/${execTrueJob.jobId}`, { headers: uiHeaders });
    assert.equal((await fetch(`${luminaBaseUrl}/api/andy/jobs/${execTrueJob.jobId}`, { headers: uiHeaders })).status, 502);
    execVariant = "normal";

    // 5, 6, 7: schema rejection, set vs delta, dark vignette (-25)
    assert.throws(() =>
      compileAndyProposal(
        {
          intent: "Reset",
          needs_clarification: false,
          clarification_question: null,
          proposed_actions: [{ name: "apply_adjustments", arguments: { reset: true, exposure: 0.5 } }],
          executed: false,
        },
        lightroom,
        { canUndo: false, canRedo: false }
      )
    );
    const vigSet = compileAndyProposal(
      {
        intent: "Dodaj ciemną winietę",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "set", vignette: -25 } }],
        executed: false,
      },
      lightroom,
      { canUndo: false, canRedo: false }
    );
    assert.equal(vigSet.kind, "adjustments");
    assert.equal(vigSet.compiledArgs.vignette, -25);

    // 8, 9, 10, 15, 18: reject, approve 1 Undo, undo/redo, duplicate request_id, MCP=OFF + skipApproval ignored
    const compiledForApprove = compileAndyProposal(poll2.output, lightroom, { canUndo: false, canRedo: false });
    assert.equal(compiledForApprove.kind, "adjustments");
    nextApprovalDecision = false;
    await assert.rejects(
      () =>
        commandEngine.execute(compiledForApprove.tool, compiledForApprove.compiledArgs, {
          source: "andy",
          requestId: "req-reject-01",
          expectedState: { projectId, stateRevision, historyIndex: historyIdx },
          skipApproval: true,
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "USER_REJECTED"
    );
    assert.equal(lightroom.shadows, 0);

    nextApprovalDecision = true;
    const execRes = await commandEngine.execute(compiledForApprove.tool, compiledForApprove.compiledArgs, {
      source: "andy",
      requestId: startedJob.requestId,
      expectedState: { projectId, stateRevision, historyIndex: historyIdx },
    });
    assert.equal(execRes.undoStepCreated, true);
    assert.equal(lightroom.shadows, 25);
    assert.equal(lightroom.temperature, 8);
    assert.equal(history.length, 2);

    await assert.rejects(
      () =>
        commandEngine.execute(compiledForApprove.tool, compiledForApprove.compiledArgs, {
          source: "andy",
          requestId: startedJob.requestId,
          expectedState: { projectId, stateRevision, historyIndex: historyIdx },
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "DUPLICATE_REQUEST"
    );

    await commandEngine.execute("undo", {}, {
      source: "andy",
      requestId: "req-undo-01",
      expectedState: { projectId, stateRevision, historyIndex: historyIdx },
    });
    assert.equal(historyIdx, 0);
    await commandEngine.execute("redo", {}, {
      source: "andy",
      requestId: "req-redo-01",
      expectedState: { projectId, stateRevision, historyIndex: historyIdx },
    });
    assert.equal(historyIdx, 1);

    // 11 & 12: Cancel own job + block foreign kadra job + late cancel
    execVariant = "hold_queued";
    const cancelJobStart = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Kontrast", appContext: makeContext() }),
      })
    ).json();
    assert.equal(
      (await fetch(`${luminaBaseUrl}/api/andy/jobs/${cancelJobStart.jobId}/cancel`, { method: "POST", headers: uiHeaders, body: "{}" })).status,
      200
    );
    const foreignCancel = await fetch(`${luminaBaseUrl}/api/andy/jobs/job-kadra-foreign-001/cancel`, {
      method: "POST",
      headers: uiHeaders,
      body: "{}",
    });
    assert.equal(foreignCancel.status, 403);
    execVariant = "normal";

    // 13 & 14: STALE_STATE
    const expState = { projectId, stateRevision, historyIndex: historyIdx };
    onApprovalRequestedHook = () => {
      lightroom = { ...lightroom, exposure: -0.4 };
      stateRevision += 1;
    };
    await assert.rejects(
      () =>
        commandEngine.execute("apply_adjustments", { mode: "set", shadows: 50 }, {
          source: "andy",
          requestId: "req-stale-01",
          expectedState: expState,
        }),
      (e: unknown) => e instanceof CommandExecutionError && e.code === "STALE_STATE"
    );
    onApprovalRequestedHook = null;
    assert.equal(lightroom.exposure, -0.4);

    // === LUMINA-ANDY-01-FIX-03 TESTS (1..9) ===
    // Verify diagnostics are OFF by default and GET /api/andy/diagnostic returns null
    const defaultStatusForDiag = await (
      await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })
    ).json();
    assert.equal(defaultStatusForDiag.diagnosticsEnabled, false, "Diagnostics must default to false");
    const defaultDiagRes = await (
      await fetch(`${luminaBaseUrl}/api/andy/diagnostic`, { headers: uiHeaders })
    ).json();
    assert.equal(defaultDiagRes.report, null, "Diagnostic report must be null when diagnostics are OFF");

    // Verify app_context sent to Engine includes autonomous assistant role, photography_context, response_format and 7 autonomous examples
    const appCtxPhoto = parsedCtx.photography_context as Record<string, unknown>;
    assert.equal(appCtxPhoto.analysis_scope, "histogram_and_metadata_only");
    assert.equal(appCtxPhoto.image_attached, false);
    const appCtxMeta = parsedCtx.semantic_instructions as Record<string, unknown>;
    assert.equal(appCtxMeta.assistant_role, "autonomous_photography_assistant");
    assert.deepEqual(appCtxMeta.v1_executable_tools, ["apply_adjustments", "undo", "redo"]);
    assert.ok(appCtxMeta.decision_policy && appCtxMeta.intensity_scale);
    const respFormat = appCtxMeta.response_format as Record<string, unknown>;
    assert.equal(respFormat.contract, "text.interpret_command");
    assert.deepEqual(respFormat.allowed_action_names, ["apply_adjustments", "undo", "redo"]);
    const examplesList = appCtxMeta.examples as Array<{ command: string; response: Record<string, unknown> }>;
    assert.ok(Array.isArray(examplesList) && examplesList.length === 7);
    assert.equal(examplesList[0].command, "Ociepl zdjęcie.");
    assert.equal(examplesList[1].command, "Usuń głębokie cienie.");
    assert.equal(examplesList[2].command, "Kolory są zbyt intensywne.");
    assert.equal(examplesList[3].command, "Dodaj delikatną winietę.");
    assert.equal(examplesList[4].command, "Ustaw ekspozycję na -0,5 EV.");
    assert.equal(examplesList[5].command, "Cofnij ostatnią zmianę.");

    assert.equal(examplesList[6].command, "Przywróć cofniętą edycję.");

    // Enable optional session diagnostics (RAM-only)
    const diagOnStatus = await (
      await fetch(`${luminaBaseUrl}/api/andy/config`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ diagnosticsEnabled: true }),
      })
    ).json();
    assert.equal(diagOnStatus.diagnosticsEnabled, true);

    const runInvalidOutputExpect502 = async (
      label: string,
      command: string,
      badOutput: unknown
    ) => {
      nextMockOutput = badOutput;
      const start = await (
        await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
          method: "POST",
          headers: uiHeaders,
          body: JSON.stringify({ command, appContext: makeContext() }),
        })
      ).json();
      await fetch(`${luminaBaseUrl}/api/andy/jobs/${start.jobId}`, { headers: uiHeaders });
      const finalResp = await fetch(`${luminaBaseUrl}/api/andy/jobs/${start.jobId}`, {
        headers: uiHeaders,
      });
      nextMockOutput = null;
      assert.equal(finalResp.status, 502, `${label}: expected HTTP 502`);
      const errBody = (await finalResp.json()) as {
        error?: { code?: string; zodErrors?: string[]; diagnosticReport?: Record<string, unknown> };
      };
      assert.equal(errBody.error?.code, "INVALID_OUTPUT_SCHEMA", `${label}: expected INVALID_OUTPUT_SCHEMA`);
      assert.ok(
        Array.isArray(errBody.error?.zodErrors) && errBody.error!.zodErrors!.length >= 1,
        `${label}: expected non-empty zodErrors`
      );
      return errBody.error!;
    };

    // Snapshot state BEFORE FIX-03 tests to verify Test 9 (zero mutation on rejected outputs)
    const lrSnapshotBefore = JSON.stringify(lightroom);
    const historyLenBefore = history.length;
    const historyIdxBefore = historyIdx;
    const revBefore = stateRevision;

    await runInvalidOutputExpect502("Background cannot use global sliders",
      "Zamień tło na niebieskie.", adjustment);
    await runInvalidOutputExpect502("Conflict cannot include an exposure action",
      "Rozjaśnij i przyciemnij zdjęcie jednocześnie.", {
        ...adjustment,
        needs_clarification: true,
        clarification_question: "Rozjaśnić czy przyciemnić?",
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", exposure: 0 } }],
      });

    // FIX-03 Test 1: Valid output with Engine technical metrics -> PASS, metrics separated
    nextMockOutput = {
      intent: "Ustawienie ekspozycji",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [
        {
          name: "apply_adjustments",
          parameters: { mode: "set", exposure: 0.5 },
        },
      ],
      executed: false,
      device_telemetry: {
        source: "ollama_ps", device_verified: true, device_used: "cpu",
        size_bytes: 4096, size_vram_bytes: 0, gpu_fraction: 0, vram_mib: 0, cpu_offload_detected: true,
      },
      metrics: {
        prompt_eval_count: 512,
        eval_count: 64,
        total_duration_ns: 4820000000,
        load_duration_ns: 110000000,
        eval_duration_ns: 3100000000,
      },
    };
    const validMetricsJob = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Ustaw ekspozycję na 0.5 EV.", appContext: makeContext() }),
      })
    ).json();
    await fetch(`${luminaBaseUrl}/api/andy/jobs/${validMetricsJob.jobId}`, { headers: uiHeaders });
    throttleResult = true;
    const throttled = await fetch(`${luminaBaseUrl}/api/andy/jobs/${validMetricsJob.jobId}`, { headers: uiHeaders });
    assert.equal(throttled.status, 429);
    const retained = await (await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })).json();
    assert.equal(retained.activeJob?.jobId, validMetricsJob.jobId);
    await new Promise((resolve) => setTimeout(resolve, Number(throttled.headers.get("retry-after")) * 1000 + 50));
    const validMetricsPoll = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs/${validMetricsJob.jobId}`, { headers: uiHeaders })
    ).json();
    assert.equal(validMetricsPoll.status, "completed");
    assert.equal("device_telemetry" in validMetricsPoll.output, false);
    assert.deepEqual(validMetricsPoll.output.proposed_actions[0], {
      name: "apply_adjustments", arguments: { mode: "set", exposure: 0.5 },
    });
    assert.equal("metrics" in validMetricsPoll.output, false, "metrics must be separated from output");
    assert.equal(validMetricsPoll.metrics?.eval_count, 64);
    assert.equal(validMetricsPoll.diagnosticReport?.validationPassed, true);
    assert.equal(validMetricsPoll.diagnosticReport?.zodErrors?.length, 0);

    // Sync endpoint also separates metrics cleanly
    const validSyncMetrics = await (
      await fetch(`${luminaBaseUrl}/api/andy/test-sync`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Ustaw ekspozycję na 0.5 EV.", appContext: makeContext() }),
      })
    ).json();
    nextMockOutput = null;
    assert.equal(validSyncMetrics.ok, true);
    assert.equal("metrics" in validSyncMetrics.output, false);
    assert.equal(validSyncMetrics.metrics?.prompt_eval_count, 512);

    for (const action of [
      { name: "undo", parameters: {}, arguments: {} },
      { name: "apply_adjustments", parameters: { exposure: 1, hidden: true } },
      { name: "redo", parameters: { exposure: 1 } },
      { name: "delete", parameters: {} },
    ]) {
      await runInvalidOutputExpect502("Strict alias", "Test", {
        ...validMetricsPoll.output, proposed_actions: [action],
      });
    }

    // FIX-03 Test 2: Unknown tool name -> FAIL
    const errUnknownTool = await runInvalidOutputExpect502("UnknownToolName", "Test", {
      intent: "Ekspozycja",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [{ name: "set_exposure", arguments: { mode: "set", exposure: 0.5 } }],
      executed: false,
    });
    assert.ok(errUnknownTool.zodErrors!.some((e) => e.includes("proposed_actions.0")));

    // FIX-03 Test 3: Missing name -> FAIL
    await runInvalidOutputExpect502("MissingName", "Test", {
      intent: "Ekspozycja",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [{ arguments: { mode: "set", exposure: 0.5 } }],
      executed: false,
    });

    // FIX-03 Test 4: action instead of name -> FAIL
    await runInvalidOutputExpect502("ActionInsteadOfName", "Test", {
      intent: "Ekspozycja",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [{ action: "apply_adjustments", arguments: { mode: "set", exposure: 0.5 } }],
      executed: false,
    });

    // FIX-03 Test 5: Missing arguments -> FAIL
    await runInvalidOutputExpect502("MissingArguments", "Test", {
      intent: "Ekspozycja",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [{ name: "apply_adjustments" }],
      executed: false,
    });

    // FIX-03 Test 6: Unknown adjustment parameter -> FAIL
    await runInvalidOutputExpect502("UnknownAdjustmentParam", "Test", {
      intent: "Nieznany suwak",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", unknown_slider: 10 } }],
      executed: false,
    });

    // FIX-03 Test 7: Out-of-bounds value -> FAIL (both Engine output schema and compiler)
    await runInvalidOutputExpect502("OutOfBoundsExposure", "Test", {
      intent: "Poza zakresem",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "set", exposure: 99 } }],
      executed: false,
    });

    // FIX-03 Test 8: Diagnostic report completeness & secret/PII/file/image sanitization + RAM-only
    await runInvalidOutputExpect502("SanitizationCheck", "Ustaw ekspozycję na 0.5 EV.", {
      intent: "Test sanityzacji C:\\Users\\Andrzej\\Desktop\\Portret_Test.jpg",
      needs_clarification: false,
      clarification_question: null,
      proposed_actions: [
        {
          name: "bad_tool",
          arguments: {
            token: VALID_TOKEN,
            preview: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==",
          },
        },
      ],
      metrics: { eval_count: 19 },
      executed: false,
    });
    const diagReportRes = await (
      await fetch(`${luminaBaseUrl}/api/andy/diagnostic`, { headers: uiHeaders })
    ).json();
    const diagReport = diagReportRes.report as Record<string, unknown>;
    assert.ok(diagReport, "Diagnostic report must be present when enabled");
    assert.equal(typeof diagReport.request_id, "string");
    assert.equal(typeof diagReport.job_id, "string");
    assert.equal(diagReport.capability_id, ANDY_CAPABILITY_ID);
    assert.equal(diagReport.model_id, ANDY_DEFAULT_MODEL_ID);
    assert.equal(diagReport.device_used, "cuda:0");
    assert.equal(typeof diagReport.duration_ms, "number");
    const diagPayload = diagReport.payload as Record<string, unknown>;
    assert.equal(diagPayload.command, "Ustaw ekspozycję na 0.5 EV.");
    assert.equal(typeof diagPayload.app_context, "string");
    assert.ok(Array.isArray(diagPayload.available_actions));
    assert.ok("output" in diagReport);
    assert.deepEqual(diagReport.metrics, { eval_count: 19 });
    assert.ok(Array.isArray(diagReport.zodErrors) && (diagReport.zodErrors as string[]).length >= 1);

    const diagSerialized = JSON.stringify(diagReport);
    assert.equal(diagSerialized.includes(VALID_TOKEN), false, "Diagnostic report must never contain Bearer token");
    assert.equal(diagSerialized.includes("Portret_Test.jpg"), false, "Diagnostic report must never contain photo filename");
    assert.equal(diagSerialized.includes("Sesja Andy Test"), false, "Diagnostic report must never contain project name");
    assert.equal(diagSerialized.includes("data:image/"), false, "Diagnostic report must never contain base64 image data");
    assert.equal(diagSerialized.includes("Users\\Andrzej"), false, "Diagnostic report must scrub local file paths");

    const diskAuthContent = fs.readFileSync(authPath, "utf8");
    assert.equal(diskAuthContent.includes("diagnosticsEnabled"), false, "Diagnostics must never persist to disk");
    assert.equal(diskAuthContent.includes("diagnosticReport"), false, "Diagnostic reports must never persist to disk");

    // Toggling diagnostics OFF clears the in-memory report immediately
    const diagOffStatus = await (
      await fetch(`${luminaBaseUrl}/api/andy/config`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ diagnosticsEnabled: false }),
      })
    ).json();
    assert.equal(diagOffStatus.diagnosticsEnabled, false);
    const diagClearedRes = await (
      await fetch(`${luminaBaseUrl}/api/andy/diagnostic`, { headers: uiHeaders })
    ).json();
    assert.equal(diagClearedRes.report, null);

    // FIX-03 Test 9: Zero mutation of lightroom, history, or revision across all rejected responses
    assert.equal(JSON.stringify(lightroom), lrSnapshotBefore, "Rejected outputs must NEVER mutate lightroom");
    assert.equal(history.length, historyLenBefore, "Rejected outputs must NEVER add undo history");
    assert.equal(historyIdx, historyIdxBefore, "Rejected outputs must NEVER move history index");
    assert.equal(stateRevision, revBefore, "Rejected outputs must NEVER bump stateRevision");
    console.log("[MOCK PASS] FIX-03 (1..9): separacja metrics, przykłady Qwen A/B/C, pełne błędy Zod, diagnostyka RAM bez sekretów/PII/plików, zero mutacji po odrzuceniu");

    // === LUMINA-ANDY-01-FIX-04 TESTS (Rate limiting 60/60s, adaptive polling, status cache, 429 handling, cancel-pending lifecycle) ===
    // F4-1: 20s status cache + RAM diagnostics toggle with ZERO Engine calls + single-flight deduplication
    routingVariant = "normal_unloaded";
    execVariant = "normal";
    rateLimitVariant = "none";
    const warmStatus = await (await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })).json();
    assert.equal(warmStatus.connectionState, "ready");
    assert.equal(warmStatus.routingReady, true);
    assert.equal(warmStatus.modelReady, true);
    assert.equal(warmStatus.statusStale, false);
    assert.equal(typeof warmStatus.lastConfirmedAt, "string");

    const engineCountBeforeCache = seenRequests.length;
    for (let i = 0; i < 3; i += 1) {
      const cachedRes = await (await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })).json();
      assert.equal(cachedRes.connectionState, "ready");
    }
    await fetch(`${luminaBaseUrl}/api/andy/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ diagnosticsEnabled: true }),
    });
    await fetch(`${luminaBaseUrl}/api/andy/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ diagnosticsEnabled: false }),
    });
    assert.equal(
      seenRequests.length,
      engineCountBeforeCache,
      "Unforced status checks (20s cache) and RAM diagnostics toggle must issue ZERO Engine requests"
    );

    // Single-flight deduplication across 5 concurrent ?force=1 status checks
    const infoCountBeforeConcurrent = seenRequests.filter((r) => r.url === "/api/v1/info").length;
    const concurrentStatuses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders }).then((r) => r.json())
      )
    );
    const infoCountAfterConcurrent = seenRequests.filter((r) => r.url === "/api/v1/info").length;
    assert.equal(
      infoCountAfterConcurrent - infoCountBeforeConcurrent,
      1,
      "5 concurrent forced status requests must share 1 single-flight Engine probe"
    );
    for (const st of concurrentStatuses) {
      assert.equal(st.connectionState, "ready");
    }

    // F4-2: Cache invalidation on token/model change + active job skips /info, /capabilities, /routing/resolve
    const modelSwitchRes = await (
      await fetch(`${luminaBaseUrl}/api/andy/config`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ modelId: ANDY_DEFAULT_MODEL_ID }),
      })
    ).json();
    assert.equal(modelSwitchRes.connectionState, "ready");

    execVariant = "hold_queued";
    const beforeSubmit = jobCounter;
    const submitContrast = async () => (await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
      method: "POST", headers: uiHeaders,
      body: JSON.stringify({ command: "Kontrast", appContext: makeContext() }),
    })).json();
    const [activeQueuedJob, duplicate] = await Promise.all([submitContrast(), submitContrast()]);
    assert.equal(activeQueuedJob.jobId, duplicate.jobId);
    assert.equal((await submitContrast()).jobId, activeQueuedJob.jobId);
    assert.equal(jobCounter, beforeSubmit + 1);
    const sent = jobs.get(activeQueuedJob.jobId)!.envelope;
    assert.equal(sent.timeout_seconds, 180);
    assert.equal(sent.queue_timeout_seconds, 210);
    const infoBeforeActiveStatus = seenRequests.filter((r) => r.url === "/api/v1/info").length;
    const capsBeforeActiveStatus = seenRequests.filter((r) => r.url === "/api/v1/capabilities").length;
    const routeBeforeActiveStatus = seenRequests.filter((r) => r.url === "/api/v1/routing/resolve").length;

    const statusDuringActiveJob = await (
      await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })
    ).json();
    assert.equal(
      seenRequests.filter((r) => r.url === "/api/v1/info").length,
      infoBeforeActiveStatus,
      "Status check during active job must NOT probe /api/v1/info"
    );
    assert.equal(
      seenRequests.filter((r) => r.url === "/api/v1/capabilities").length,
      capsBeforeActiveStatus,
      "Status check during active job must NOT probe /api/v1/capabilities"
    );
    assert.equal(
      seenRequests.filter((r) => r.url === "/api/v1/routing/resolve").length,
      routeBeforeActiveStatus,
      "Status check during active job must NOT probe /api/v1/routing/resolve"
    );
    assert.equal(statusDuringActiveJob.activeJob?.jobId, activeQueuedJob.jobId);
    assert.equal(statusDuringActiveJob.modelReady, true);

    // F4-8: HTTP 429 on cancel -> preserves jobId (cancelPending=true), retry cancel succeeds with zero orphaned jobs
    rateLimitVariant = "cancel_429_once";
    const cancel429Res = await fetch(`${luminaBaseUrl}/api/andy/jobs/${activeQueuedJob.jobId}/cancel`, {
      method: "POST",
      headers: uiHeaders,
      body: "{}",
    });
    assert.equal(cancel429Res.status, 429);
    assert.equal(cancel429Res.headers.get("retry-after"), "2");
    const cancel429Body = await cancel429Res.json();
    assert.equal(cancel429Body.error?.code, "RATE_LIMITED");
    assert.equal(cancel429Body.error?.retryAfterSeconds, 2);

    const statusCancelPending = await (
      await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })
    ).json();
    assert.equal(
      statusCancelPending.activeJob?.jobId,
      activeQueuedJob.jobId,
      "Failed/429 cancel must NEVER erase active job_id"
    );
    assert.equal(statusCancelPending.activeJob?.cancelPending, true);

    deferCancel = true;
    const pending = await (await fetch(`${luminaBaseUrl}/api/andy/jobs/${activeQueuedJob.jobId}/cancel`, {
      method: "POST", headers: uiHeaders, body: "{}",
    })).json();
    assert.equal(pending.confirmed, false);
    assert.equal((await submitContrast()).jobId, activeQueuedJob.jobId);
    deferCancel = false;
    const retryCancelRes = await fetch(`${luminaBaseUrl}/api/andy/jobs/${activeQueuedJob.jobId}/cancel`, {
      method: "POST",
      headers: uiHeaders,
      body: "{}",
    });
    assert.equal(retryCancelRes.status, 200);
    const retryCancelBody = await retryCancelRes.json();
    assert.equal(retryCancelBody.confirmed, true);
    assert.equal(retryCancelBody.status, "cancelled");

    const statusAfterCancelConfirmed = await (
      await fetch(`${luminaBaseUrl}/api/andy/status`, { headers: uiHeaders })
    ).json();
    assert.equal(statusAfterCancelConfirmed.activeJob, null, "Zero orphaned active jobs after confirmed cancel");
    execVariant = "normal";

    // F4-4: HTTP 429 on /api/v1/info -> RATE_LIMITED status & preserved last confirmed model
    // Refresh confirmed status first, then inject 429 on /api/v1/info
    await fetch(`${luminaBaseUrl}/api/andy/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ token: VALID_TOKEN }),
    });
    rateLimitVariant = "info_429";
    const rlInfoStatus = await (
      await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })
    ).json();
    assert.equal(rlInfoStatus.connectionState, "rate-limited");
    assert.equal(rlInfoStatus.rateLimited, true);
    assert.equal(rlInfoStatus.rateLimitKind, "client-rate-limit");
    assert.equal(rlInfoStatus.retryAfterSeconds, 12);
    assert.equal(typeof rlInfoStatus.rateLimitedUntil, "string");
    assert.equal(rlInfoStatus.statusStale, true);
    assert.equal(rlInfoStatus.routingReady, true, "429 must preserve last confirmed routingReady=true");
    assert.equal(rlInfoStatus.modelReady, true, "429 must NOT claim model is unready");
    assert.equal(rlInfoStatus.resolvedModelId, ANDY_DEFAULT_MODEL_ID);
    assert.equal(typeof rlInfoStatus.lastConfirmedAt, "string");
    assert.equal(
      rlInfoStatus.diagnosticMessage,
      "Przekroczono limit zapytań do Andy AI Engine. Ponowne sprawdzenie będzie możliwe po odnowieniu limitu."
    );

    // Subsequent status checks during rate-limit cooldown must NOT spam Engine /api/v1/info
    const infoCallsDuringCooldown = seenRequests.filter((r) => r.url === "/api/v1/info").length;
    const rlCooldownStatus = await (
      await fetch(`${luminaBaseUrl}/api/andy/status?force=1`, { headers: uiHeaders })
    ).json();
    assert.equal(rlCooldownStatus.connectionState, "rate-limited");
    assert.equal(
      seenRequests.filter((r) => r.url === "/api/v1/info").length,
      infoCallsDuringCooldown,
      "Cooldown must prevent additional /api/v1/info probes while rateLimitedUntil is active"
    );
    rateLimitVariant = "none";

    // Token update resets cooldown & re-probes cleanly
    const recoveredStatus = await (
      await fetch(`${luminaBaseUrl}/api/andy/config`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ token: VALID_TOKEN }),
      })
    ).json();
    assert.equal(recoveredStatus.connectionState, "ready");
    assert.equal(recoveredStatus.rateLimited, false);

    // F4-5: Discriminate max_active_jobs & queue_overloaded + NEVER auto-retry POST /api/v1/jobs
    const postJobsBefore429 = seenRequests.filter((r) => r.url === "/api/v1/jobs" && r.method === "POST").length;
    rateLimitVariant = "max_active_jobs_429";
    const maxJobsRes = await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ command: "Ekspozycja", appContext: makeContext() }),
    });
    assert.equal(maxJobsRes.status, 429);
    assert.equal(maxJobsRes.headers.get("retry-after"), "4");
    const maxJobsBody = await maxJobsRes.json();
    assert.equal(maxJobsBody.error?.code, "RATE_LIMIT_MAX_ACTIVE_JOBS");
    assert.equal(maxJobsBody.error?.rateLimitKind, "max-active-jobs");
    assert.equal(
      seenRequests.filter((r) => r.url === "/api/v1/jobs" && r.method === "POST").length,
      postJobsBefore429 + 1,
      "Lumina must NEVER auto-retry POST /api/v1/jobs on 429 (max_active_jobs)"
    );

    rateLimitVariant = "queue_overloaded_429";
    const queueRes = await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ command: "Ekspozycja", appContext: makeContext() }),
    });
    assert.equal(queueRes.status, 429);
    assert.equal(queueRes.headers.get("retry-after"), "7");
    const queueBody = await queueRes.json();
    assert.equal(queueBody.error?.code, "RATE_LIMIT_QUEUE_OVERLOADED");
    assert.equal(queueBody.error?.rateLimitKind, "queue-overloaded");
    assert.equal(
      seenRequests.filter((r) => r.url === "/api/v1/jobs" && r.method === "POST").length,
      postJobsBefore429 + 2,
      "Lumina must NEVER auto-retry POST /api/v1/jobs on 429 (queue_overloaded)"
    );
    rateLimitVariant = "none";

    // F4-6: Adaptive polling budget verification for 10s, 30s, 45s & 3 consecutive commands under 60 req/60s RBAC limit
    const simulateAdaptiveEngineRequests = (durationMs: number): number => {
      // Exact schedule matching src/App.tsx: 1500ms first, 2000ms (<15s), 3500ms (<30s), 5000ms (>=30s)
      let elapsedMs = 0;
      let pollIndex = 0;
      let engineRequests = 1; // POST /api/v1/jobs
      while (true) {
        const waitMs =
          pollIndex === 0
            ? 1500
            : elapsedMs < 15_000
              ? 2000
              : elapsedMs < 30_000
                ? 3500
                : 5000;
        elapsedMs += waitMs;
        pollIndex += 1;
        engineRequests += 1; // GET /api/v1/jobs/{job_id}
        if (elapsedMs >= durationMs) {
          engineRequests += 1; // GET /api/v1/jobs/{job_id}/result
          break;
        }
      }
      return engineRequests;
    };
    const req10s = simulateAdaptiveEngineRequests(10_000);
    const req30s = simulateAdaptiveEngineRequests(30_000);
    const req45s = simulateAdaptiveEngineRequests(45_000);
    assert.ok(req10s <= 8, `10s inference expected <= 8 Engine requests, got ${req10s}`);
    assert.ok(req30s <= 15, `30s inference expected <= 15 Engine requests, got ${req30s}`);
    assert.ok(req45s <= 18, `45s inference expected <= 18 Engine requests, got ${req45s}`);
    assert.ok(req10s * 3 <= 30 && req10s * 3 < 60, "3 consecutive 10s commands must stay well below 60 req/60s");
    assert.ok(req30s + req10s * 2 < 60, "30s + two 10s consecutive commands must stay well below 60 req/60s");

    // Live HTTP end-to-end 3 consecutive commands with strict 60 req / 60s window enforced on Mock Engine
    apiV1Timestamps.length = 0;
    enforce60Per60Limiter = true;
    for (let cmdIdx = 0; cmdIdx < 3; cmdIdx += 1) {
      const startConsec = await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: `Polecenie seryjne #${cmdIdx + 1}`, appContext: makeContext() }),
      });
      assert.equal(startConsec.status, 200);
      const startConsecBody = await startConsec.json();
      const p1 = await fetch(`${luminaBaseUrl}/api/andy/jobs/${startConsecBody.jobId}`, { headers: uiHeaders });
      assert.equal(p1.status, 200);
      const p2 = await fetch(`${luminaBaseUrl}/api/andy/jobs/${startConsecBody.jobId}`, { headers: uiHeaders });
      assert.equal(p2.status, 200);
      const p2Body = await p2.json();
      assert.equal(p2Body.status, "completed");
    }
    enforce60Per60Limiter = false;

    // F4-7 & F4-9: HTTP 429 during polling (Retry-After: 1), bounded backoff recovery, zero double mutation, FIX-03 diagnostics preserved
    await fetch(`${luminaBaseUrl}/api/andy/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ diagnosticsEnabled: true }),
    });
    const lrBefore429Poll = JSON.stringify(lightroom);
    const histLenBefore429Poll = history.length;
    const postJobsBeforePoll429 = seenRequests.filter((r) => r.url === "/api/v1/jobs" && r.method === "POST").length;

    const poll429Job = await (
      await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
        method: "POST",
        headers: uiHeaders,
        body: JSON.stringify({ command: "Lekko ociepl po 429", appContext: makeContext() }),
      })
    ).json();
    rateLimitVariant = "poll_once_429";
    const hit429PollRes = await fetch(`${luminaBaseUrl}/api/andy/jobs/${poll429Job.jobId}`, { headers: uiHeaders });
    assert.equal(hit429PollRes.status, 429);
    assert.equal(hit429PollRes.headers.get("retry-after"), "1");
    const hit429PollBody = await hit429PollRes.json();
    assert.equal(hit429PollBody.error?.code, "RATE_LIMITED");
    assert.equal(hit429PollBody.error?.retryAfterSeconds, 1);

    await new Promise((r) => setTimeout(r, 1050));
    const recoverPoll1 = await (await fetch(`${luminaBaseUrl}/api/andy/jobs/${poll429Job.jobId}`, { headers: uiHeaders })).json();
    assert.equal(recoverPoll1.status, "running");
    const recoverPoll2 = await (await fetch(`${luminaBaseUrl}/api/andy/jobs/${poll429Job.jobId}`, { headers: uiHeaders })).json();
    assert.equal(recoverPoll2.status, "completed");
    assert.equal(
      seenRequests.filter((r) => r.url === "/api/v1/jobs" && r.method === "POST").length,
      postJobsBeforePoll429 + 1,
      "Polling 429 recovery must NOT submit duplicate POST /api/v1/jobs"
    );
    assert.equal(JSON.stringify(lightroom), lrBefore429Poll, "No mutation before user approval");
    const compiledAfter429 = compileAndyProposal(recoverPoll2.output, lightroom, {
      canUndo: historyIdx > 0,
      canRedo: historyIdx < history.length - 1,
    });
    assert.equal(compiledAfter429.kind, "adjustments");
    nextApprovalDecision = true;
    await commandEngine.execute(compiledAfter429.tool, compiledAfter429.compiledArgs, {
      source: "andy",
      requestId: poll429Job.requestId,
      expectedState: { projectId, stateRevision, historyIndex: historyIdx },
    });
    assert.equal(history.length, histLenBefore429Poll + 1, "Exactly 1 Undo step after 429 poll recovery");
    const diagAfterFix04 = await (await fetch(`${luminaBaseUrl}/api/andy/diagnostic`, { headers: uiHeaders })).json();
    assert.equal(diagAfterFix04.report?.job_id, poll429Job.jobId, "FIX-03 diagnostic report preserved after FIX-04");
    await fetch(`${luminaBaseUrl}/api/andy/config`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ diagnosticsEnabled: false }),
    });
    console.log(
      `[MOCK PASS] FIX-04: cache 20s + single-flight (5->1), RAM diag 0 zapytań, aktywny job omija /info, HTTP 429 RATE_LIMITED/max_active_jobs/queue, budżet pollingu (${req10s}/${req30s}/${req45s} dla 10s/30s/45s < 60), brak retry POST /jobs, zachowanie job_id na 429 cancel`
    );

    // === LUMINA-ANDY-02 TESTS (Tool Registry, PhotographyContext, 12 Autonomous Commands & Semantics) ===
    // A2-1: PhotographyToolRegistry inventory completeness & strict v1 gating
    assert.deepEqual(
      getAndyV1ExecutableToolNames(),
      ["apply_adjustments", "undo", "redo"],
      "Andy v1 executable tools must remain strictly gated to apply_adjustments, undo, redo"
    );
    const requiredRegistryNames = [
      "apply_adjustments",
      "undo",
      "redo",
      "get_histogram",
      "get_image_preview",
      "tone_curve_and_hsl",
      "ai_denoise",
      "adjustment_masks",
      "face_retouch",
      "birefnet_segmentation",
      "grabcut_segmentation",
      "nafnet_restoration",
      "background_replace",
      "layers_and_alpha_masks",
      "text_overlay",
      "crop_and_framing",
      "templates_and_presets",
      "studio_relight",
      "photo_restoration",
      "gemini_generative_ai",
      "export_and_batch",
    ];
    for (const toolName of requiredRegistryNames) {
      const spec = getPhotographyToolSpec(toolName);
      assert.ok(spec, `Missing PhotographyToolRegistry entry: ${toolName}`);
      assert.ok(spec.purpose.length > 10);
      assert.ok(spec.preconditions.length >= 1);
      assert.ok(spec.inputRequirements.length >= 1);
    }
    assert.equal(PHOTOGRAPHY_TOOL_REGISTRY.length >= 21, true);

    // A2-2: PhotographyContext 64-bin histogram analysis + FaceLandmarks (no PII/filenames/image bytes)
    const makeSyntheticHistogram = (opts: {
      darkWeight?: number;
      midWeight?: number;
      brightWeight?: number;
      rShift?: number;
      bShift?: number;
      shadowClip?: number;
      highlightClip?: number;
    }): HistogramData => {
      const luma = new Array<number>(64).fill(0);
      const r = new Array<number>(64).fill(0);
      const g = new Array<number>(64).fill(0);
      const b = new Array<number>(64).fill(0);
      for (let i = 0; i < 64; i += 1) {
        const w =
          i <= 12
            ? opts.darkWeight ?? 2
            : i >= 51
              ? opts.brightWeight ?? 2
              : opts.midWeight ?? 5;
        luma[i] = w;
        g[i] = w;
        r[i] = opts.rShift && i > 40 ? w * opts.rShift : w;
        b[i] = opts.bShift && i > 40 ? w * opts.bShift : w;
      }
      if (opts.shadowClip) luma[0] = opts.shadowClip;
      if (opts.highlightClip) luma[63] = opts.highlightClip;
      return { r, g, b, luma };
    };

    const underexposedHist = makeSyntheticHistogram({
      darkWeight: 25,
      midWeight: 4,
      brightWeight: 1,
      bShift: 6,
      shadowClip: 110,
    });
    const makeSamplePerson = (id: string, cx: number, cy: number, rx: number, ry: number) => ({
      id,
      label: id,
      enabled: true,
      score: 0.96,
      box: { x: cx - rx, y: cy - ry, width: rx * 2, height: ry * 2 },
      faceCenterX: cx,
      faceCenterY: cy,
      faceRadiusX: rx,
      faceRadiusY: ry,
      leftEyeX: cx - rx * 0.35,
      leftEyeY: cy - ry * 0.2,
      rightEyeX: cx + rx * 0.35,
      rightEyeY: cy - ry * 0.2,
      eyeRadius: rx * 0.14,
      noseX: cx,
      noseY: cy + ry * 0.05,
      mouthX: cx,
      mouthY: cy + ry * 0.38,
      mouthWidth: rx * 0.5,
      mouthHeight: ry * 0.16,
      chinY: cy + ry * 0.85,
      rollAngle: 0,
      densePoints: [],
      contours: {
        jawline: [],
        leftBrow: [],
        rightBrow: [],
        nose: [],
        leftEye: [],
        rightEye: [],
        outerLip: [],
        innerLip: [],
        forehead: [],
      },
    });
    const sampleLandmarks: FaceLandmarks = {
      detected: true,
      faceCenterX: 0.5,
      faceCenterY: 0.42,
      faceRadiusX: 0.14,
      faceRadiusY: 0.19,
      leftEyeX: 0.45,
      leftEyeY: 0.38,
      rightEyeX: 0.55,
      rightEyeY: 0.38,
      eyeRadius: 0.02,
      noseX: 0.5,
      noseY: 0.43,
      mouthX: 0.5,
      mouthY: 0.49,
      mouthWidth: 0.07,
      mouthHeight: 0.03,
      chinY: 0.59,
      faces: [
        makeSamplePerson("face-1", 0.5, 0.42, 0.14, 0.19),
        makeSamplePerson("face-2", 0.25, 0.45, 0.1, 0.14),
      ],
    };
    const photoCtxUnder = buildPhotographyContext({
      lightroom,
      histogram: underexposedHist,
      landmarks: sampleLandmarks,
      retouch: { ...DEFAULT_RETOUCH, enabled: true, smooth: 25 },
      background: { ...DEFAULT_BACKGROUND, mode: "solid", solidColor: "#1d4ed8" },
      canvasWidth: 1080,
      canvasHeight: 1350,
      templateId: "ig-post",
    });
    assert.equal(photoCtxUnder.analysis_scope, "histogram_and_metadata_only");
    assert.equal(photoCtxUnder.image_attached, false);
    assert.equal(photoCtxUnder.histogram_summary.available, true);
    assert.equal(photoCtxUnder.histogram_summary.tonal_balance, "underexposed");
    assert.equal(photoCtxUnder.histogram_summary.color_balance_hint, "cool_cast");
    assert.ok(photoCtxUnder.histogram_summary.shadow_clipping_pct > 10);
    assert.equal(photoCtxUnder.composition.orientation, "portrait");
    assert.equal(photoCtxUnder.composition.has_background_cutout, true);
    assert.equal(photoCtxUnder.face_detection.detected, true);
    assert.equal(photoCtxUnder.face_detection.face_count, 2);
    assert.equal(photoCtxUnder.face_detection.retouch_enabled, true);
    assert.ok((photoCtxUnder.face_detection.primary_face_coverage_pct ?? 0) > 5);

    const warmOverHist = makeSyntheticHistogram({
      darkWeight: 1,
      midWeight: 5,
      brightWeight: 26,
      rShift: 6,
      highlightClip: 95,
    });
    const photoCtxWarmOver = buildPhotographyContext({
      lightroom,
      histogram: warmOverHist,
      canvasWidth: 1920,
      canvasHeight: 1080,
    });
    assert.equal(photoCtxWarmOver.histogram_summary.tonal_balance, "overexposed");
    assert.equal(photoCtxWarmOver.histogram_summary.color_balance_hint, "warm_cast");
    assert.equal(photoCtxWarmOver.composition.orientation, "landscape");

    const serializedUnder = JSON.stringify(photoCtxUnder);
    assert.equal(serializedUnder.includes("Portret_Test"), false);
    assert.equal(serializedUnder.includes("Sesja Andy"), false);
    assert.equal(serializedUnder.includes("data:image"), false);

    // A2-3: All 12 Task 6 commands end-to-end (Mock Engine -> Zod -> compileAndyProposal -> evaluateAndySemanticQuality -> CommandEngine -> 1 Undo step)
    const runAutonomousScenario = async (params: {
      id: string;
      command: string;
      histogram: HistogramData;
      mockOutput: Record<string, unknown>;
      approve?: boolean;
    }) => {
      nextMockOutput = params.mockOutput;
      const stSnap = commandEngine.getState();
      const appCtx = buildAndyInterpretAppContext({
        lightroom: stSnap.lightroom,
        canUndo: stSnap.canUndo,
        canRedo: stSnap.canRedo,
        historyIndex: stSnap.historyIndex,
        historyLength: stSnap.historyLength,
        histogram: params.histogram,
      });
      const startRes = await (
        await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
          method: "POST",
          headers: uiHeaders,
          body: JSON.stringify({ command: params.command, appContext: appCtx }),
        })
      ).json();
      await fetch(`${luminaBaseUrl}/api/andy/jobs/${startRes.jobId}`, { headers: uiHeaders });
      const finalPoll = await (
        await fetch(`${luminaBaseUrl}/api/andy/jobs/${startRes.jobId}`, { headers: uiHeaders })
      ).json();
      nextMockOutput = null;
      assert.equal(finalPoll.status, "completed", `Scenario ${params.id} did not complete`);
      const compiled = compileAndyProposal(finalPoll.output, stSnap.lightroom, {
        canUndo: stSnap.canUndo,
        canRedo: stSnap.canRedo,
      });
      const sem = evaluateAndySemanticQuality(
        params.command,
        compiled,
        appCtx.photography_context
      );
      assert.equal(sem.passed, true, `Scenario ${params.id} (${params.command}) failed semantic check: ${sem.reason}`);

      if (params.approve && compiled.kind !== "clarification") {
        const histBefore = history.length;
        const idxBefore = historyIdx;
        nextApprovalDecision = true;
        const execOut = await commandEngine.execute(compiled.tool, compiled.compiledArgs, {
          source: "andy",
          requestId: startRes.requestId,
          expectedState: { projectId, stateRevision, historyIndex: historyIdx },
        });
        assert.equal(execOut.ok, true);
        if (compiled.kind === "adjustments") {
          assert.equal(execOut.undoStepCreated, true);
          assert.equal(history.length, histBefore + 1, `Scenario ${params.id} must create exactly 1 Undo step`);
        } else if (compiled.tool === "undo") {
          assert.equal(historyIdx, idxBefore - 1);
        } else if (compiled.tool === "redo") {
          assert.equal(historyIdx, idxBefore + 1);
        }
      }
      return compiled;
    };

    const neutralHist = makeSyntheticHistogram({});
    // 1. Ociepl zdjęcie.
    await runAutonomousScenario({
      id: "1",
      command: "Ociepl zdjęcie.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Ocieplenie tonacji zdjęcia",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", temperature: 14, reason: "Cieplejsza tonacja" } }],
        executed: false,
      },
      approve: true,
    });
    // 2. Lekko rozjaśnij zdjęcie.
    await runAutonomousScenario({
      id: "2",
      command: "Lekko rozjaśnij zdjęcie.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Delikatne rozjaśnienie ekspozycji",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", exposure: 0.3, shadows: 15 } }],
        executed: false,
      },
    });
    // 3. Usuń głębokie cienie (histogram z przycięciem cieni -> shadows + blacks)
    await runAutonomousScenario({
      id: "3",
      command: "Usuń głębokie cienie.",
      histogram: underexposedHist,
      mockOutput: {
        intent: "Rozjaśnienie głębokich cieni przy wysokim udziale ciemnych tonów na histogramie",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", shadows: 34, blacks: 10 } }],
        executed: false,
      },
    });
    // 4. Zdjęcie jest za ciemne.
    await runAutonomousScenario({
      id: "4",
      command: "Zdjęcie jest za ciemne.",
      histogram: underexposedHist,
      mockOutput: {
        intent: "Zwiększenie ekspozycji i rozjaśnienie cieni niedoświetlonego ujęcia",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", exposure: 0.55, shadows: 28 } }],
        executed: false,
      },
    });
    // 5. Kolory są zbyt intensywne.
    await runAutonomousScenario({
      id: "5",
      command: "Kolory są zbyt intensywne.",
      histogram: warmOverHist,
      mockOutput: {
        intent: "Stonowanie zbyt intensywnego nasycenia barw",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", saturation: -16, vibrance: -10 } }],
        executed: false,
      },
    });
    // 6. Zrób zdjęcie trochę bardziej wyraziste.
    await runAutonomousScenario({
      id: "6",
      command: "Zrób zdjęcie trochę bardziej wyraziste.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Subtelne zwiększenie wyrazistości i kontrastu",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", clarity: 14, contrast: 10, texture: 8 } }],
        executed: false,
      },
    });
    // 7. Popraw zdjęcie (wieloparametrowa poprawa bez pytania o liczby -> dokładnie 1 krok Undo po akceptacji)
    await runAutonomousScenario({
      id: "7",
      command: "Popraw zdjęcie.",
      histogram: underexposedHist,
      mockOutput: {
        intent: "Zrównoważona poprawa ekspozycji, cieni i kontrastu na podstawie histogramu",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          {
            name: "apply_adjustments",
            arguments: { mode: "delta", exposure: 0.4, shadows: 26, contrast: 10, vibrance: 10 },
          },
        ],
        executed: false,
      },
      approve: true,
    });
    // 8. Nadaj zdjęciu bardziej naturalne kolory.
    await runAutonomousScenario({
      id: "8",
      command: "Nadaj zdjęciu bardziej naturalne kolory.",
      histogram: warmOverHist,
      mockOutput: {
        intent: "Ujednolicenie i stonowanie balansu kolorystycznego",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", temperature: -6, saturation: -10, vibrance: -6 } }],
        executed: false,
      },
    });
    // 9. Dodaj delikatną winietę (musi być ujemna i delikatna!)
    await runAutonomousScenario({
      id: "9",
      command: "Dodaj delikatną winietę.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Dodanie subtelnej ciemnej winiety",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", vignette: -16 } }],
        executed: false,
      },
    });
    // 10. Ustaw ekspozycję na -0,5 EV.
    await runAutonomousScenario({
      id: "10",
      command: "Ustaw ekspozycję na -0,5 EV.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Ustawienie dokładnej wartości ekspozycji -0.5 EV",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "set", exposure: -0.5 } }],
        executed: false,
      },
      approve: true,
    });
    // 11. Cofnij ostatnią zmianę.
    await runAutonomousScenario({
      id: "11",
      command: "Cofnij ostatnią zmianę.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Cofnięcie ostatniej zmiany w historii",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "undo", arguments: {} }],
        executed: false,
      },
      approve: true,
    });
    // 12. Ponów.
    await runAutonomousScenario({
      id: "12",
      command: "Ponów.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Ponowienie cofniętej zmiany",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "redo", arguments: {} }],
        executed: false,
      },
      approve: true,
    });

    // Negative semantic checks: out-of-scope, contradictory, and false visual object claim
    const outOfScopeCompiled = await runAutonomousScenario({
      id: "C1-out-of-scope",
      command: "Zamień tło na niebieskie.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Zamiana tła wykracza poza etap v1",
        needs_clarification: true,
        clarification_question: "W tym etapie Andy AI obsługuje wyłącznie globalne korekty suwaków oraz Cofnij/Ponów. Użyj narzędzia Tło w panelu po prawej.",
        proposed_actions: [],
        executed: false,
      },
    });
    assert.equal(outOfScopeCompiled.kind, "clarification");

    const contradictionCompiled = await runAutonomousScenario({
      id: "C2-contradiction",
      command: "Rozjaśnij i przyciemnij zdjęcie jednocześnie.",
      histogram: neutralHist,
      mockOutput: {
        intent: "Sprzeczne polecenie rozjaśnienia i przyciemnienia",
        needs_clarification: true,
        clarification_question: "Polecenie zawiera sprzeczne kierunki (rozjaśnienie i przyciemnienie). Który efekt wybrać?",
        proposed_actions: [],
        executed: false,
      },
    });
    assert.equal(contradictionCompiled.kind, "clarification");

    // Verify false visual inspection claim when image_attached === false is rejected by semantic evaluator
    const falseVisionCompiled = compileAndyProposal(
      {
        intent: "Na zdjęciu widzę czerwony samochód na tle lasu, ocieplam obraz",
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [{ name: "apply_adjustments", arguments: { mode: "delta", temperature: 10 } }],
        executed: false,
      },
      lightroom,
      { canUndo: true, canRedo: false }
    );
    const falseVisionEval = evaluateAndySemanticQuality(
      "Ociepl zdjęcie.",
      falseVisionCompiled,
      photoCtxUnder
    );
    assert.equal(falseVisionEval.passed, false, "False visual recognition claim when image_attached=false must be caught");

    console.log("[MOCK PASS] LUMINA-ANDY-02: PhotographyToolRegistry (21 narzędzi, v1 gating), PhotographyContext (64-bin histogram + twarze bez PII/obrazów), 12/12 poleceń autonomicznych + 3 testy semantyczne");

    // 16 & 20: Offline 503 + UI works
    await new Promise<void>((resolve) => mockEngineServer.close(() => resolve()));
    const offlineJob = await fetch(`${luminaBaseUrl}/api/andy/jobs`, {
      method: "POST",
      headers: uiHeaders,
      body: JSON.stringify({ command: "Test", appContext: makeContext() }),
    });
    assert.equal(offlineJob.status, 503);
    const uiEdit = await commandEngine.execute("apply_adjustments", { mode: "set", clarity: 18 }, { source: "ui" });
    assert.equal(uiEdit.ok, true);

    // 19: MCP untouched
    const mcpStatus = await (await fetch(`${luminaBaseUrl}/api/mcp/ui/status`, { headers: uiHeaders })).json();
    assert.equal(mcpStatus.bridgeEnabled, false);
    assert.equal(MCP_TOOL_NAMES.length, 8);
    assert.ok(auditLog.length >= 4);
    console.log("[MOCK PASS] Wszystkie scenariusze regresji (1..20), 12/12 testów negatywnych FIX-08 oraz 9/9 testów FIX-03 ZALICZONE.");
  } finally {
    delete (globalThis as Record<string, unknown>).__luminaAndySecretBridge;
    await new Promise<void>((resolve) => luminaServer.close(() => resolve()));
    try {
      await new Promise<void>((resolve) => mockEngineServer.close(() => resolve()));
    } catch {
      // closed in scenario 16
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
