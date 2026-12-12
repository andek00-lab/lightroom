import crypto from "crypto";
import fs from "fs";
import path from "path";
import { hardenDiscoveryFilePermissions } from "./mcpBridgeHub";
import {
  ANDY_CAPABILITY_ID,
  ANDY_CLIENT_APP,
  ANDY_CONTRACT_VERSION,
  ANDY_DEFAULT_ENGINE_URL,
  ANDY_DEFAULT_MODEL_ID,
  AndyAvailableActionsSchema,
  AndyDiagnosticReport,
  AndyEngineInferenceRequestEnvelope,
  AndyEngineOutputMetrics,
  AndyEngineOutputMetricsSchema,
  AndyInterpretAppContext,
  AndyInterpretOutput,
  AndyJobDescriptorResponseSchema,
  AndyJobResultResponseSchema,
  AndyRoutingResolveRequest,
  AndyServerJobPollResponse,
  AndyServerJobStartResponse,
  AndyStatusResponse,
  AndyTokenStorageMode,
  evaluateRoutingReadiness,
  separateAndyOutputAndMetrics,
} from "../src/shared/andyEngineContract";

interface ElectronSafeStorageBridge {
  isEncryptionAvailable?: () => boolean;
  encryptString?: (plainText: string) => string;
  decryptString?: (cipherBase64: string) => string;
}

interface PersistedAndyAuthRecord {
  engineUrl?: string;
  modelId?: string;
  encryptedTokenBase64?: string;
  updatedAt?: string;
}

export class AndyEngineClientError extends Error {
  readonly httpStatus: number;
  readonly code: string;
  readonly zodErrors?: string[];
  readonly diagnosticReport?: AndyDiagnosticReport | null;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    zodErrors?: string[],
    diagnosticReport?: AndyDiagnosticReport | null
  ) {
    super(message);
    this.name = "AndyEngineClientError";
    this.httpStatus = httpStatus;
    this.code = code;
    if (zodErrors && zodErrors.length > 0) {
      this.zodErrors = zodErrors;
    }
    if (diagnosticReport !== undefined) {
      this.diagnosticReport = diagnosticReport;
    }
  }
}

export function isAllowedEngineUrl(rawUrl: string): { ok: true; normalized: string } | { ok: false; reason: string } {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, reason: "Dozwolony jest wyłącznie protokół HTTP/HTTPS." };
    }
    if (parsed.username || parsed.password) {
      return {
        ok: false,
        reason: "Adres Andy AI Engine nie może zawierać danych uwierzytelniających (user:pass).",
      };
    }
    if (parsed.search || parsed.hash) {
      return {
        ok: false,
        reason: "Adres Andy AI Engine nie może zawierać parametrów zapytania ani fragmentu.",
      };
    }
    if (parsed.pathname !== "" && parsed.pathname !== "/") {
      return {
        ok: false,
        reason: "Adres Andy AI Engine nie może zawierać dowolnej ścieżki bazowej.",
      };
    }
    const host = parsed.hostname.toLowerCase();
    const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
    if (!isLoopback) {
      return {
        ok: false,
        reason: "W pierwszym etapie adres Andy AI Engine musi wskazywać wyłącznie na localhost (127.0.0.1 / localhost).",
      };
    }
    const normalized = `${parsed.protocol}//${parsed.host}`;
    return { ok: true, normalized };
  } catch {
    return { ok: false, reason: "Nieprawidłowy format adresu URL Andy AI Engine." };
  }
}

function getSafeStorageBridge(): ElectronSafeStorageBridge | null {
  const g = globalThis as unknown as {
    __luminaAndySecretBridge?: ElectronSafeStorageBridge;
  };
  return g.__luminaAndySecretBridge ?? null;
}

function isSafeStorageReady(): boolean {
  const bridge = getSafeStorageBridge();
  if (!bridge || typeof bridge.isEncryptionAvailable !== "function") return false;
  try {
    return Boolean(bridge.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function redactSecrets(raw: string, activeToken: string | null): string {
  let clean = String(raw || "")
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/"(?:token|raw_token|new_token|authorization|secret|password)"\s*:\s*"[^"]*"/gi, '"token":"[REDACTED]"')
    .replace(/\bandy_[A-Za-z0-9_-]{8,}\b/gi, "[REDACTED_TOKEN]");
  if (activeToken && activeToken.length >= 4) {
    clean = clean.split(activeToken).join("[REDACTED]");
  }
  return clean;
}

const SENSITIVE_DIAGNOSTIC_KEYS = new Set([
  "authorization",
  "auth",
  "headers",
  "token",
  "raw_token",
  "new_token",
  "secret",
  "password",
  "image_base64",
  "image_path",
  "file_path",
  "filename",
  "active_photo_name",
  "project_name",
  "project_id",
]);

function sanitizeValueForDiagnostics(val: unknown, activeToken: string | null, depth = 0): unknown {
  if (depth > 12) return "[TRUNCATED]";
  if (val === null || val === undefined) return val;
  if (typeof val === "string") {
    let s = redactSecrets(val, activeToken);
    s = s.replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, "[REDACTED_IMAGE]");
    s = s.replace(/[A-Za-z]:\\[^\s"'`]+/g, "[REDACTED_PATH]");
    s = s.replace(/(?:\/(?:Users|home|var|tmp|mnt|app)\/[^\s"'`]+)/g, "[REDACTED_PATH]");
    return s;
  }
  if (typeof val === "number" || typeof val === "boolean") {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => sanitizeValueForDiagnostics(item, activeToken, depth + 1));
  }
  if (typeof val === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (SENSITIVE_DIAGNOSTIC_KEYS.has(k.toLowerCase())) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeValueForDiagnostics(v, activeToken, depth + 1);
      }
    }
    return out;
  }
  return String(val);
}

export interface AndyEngineClientOptions {
  authFilePath?: string;
  fetchImpl?: typeof fetch;
}

export class AndyEngineClient {
  private engineUrl: string;
  private modelId: string = ANDY_DEFAULT_MODEL_ID;
  private token: string | null = null;
  private storageMode: AndyTokenStorageMode = "none";
  private readonly authFilePath: string | null;
  private readonly fetchImpl: typeof fetch;
  private readonly ownedJobs = new Map<
    string,
    {
      requestId: string;
      modelId: string;
      payload: AndyEngineInferenceRequestEnvelope["payload"];
      createdAt: number;
    }
  >();
  private inferenceConfirmed = false;
  // Disabled by default and strictly in-memory (never persisted to disk)
  private diagnosticsEnabled = false;
  private lastDiagnosticReport: AndyDiagnosticReport | null = null;

  constructor(options: AndyEngineClientOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.authFilePath =
      options.authFilePath ??
      (process.env.PHOTOCLIP_ANDY_AUTH_PATH ? path.resolve(process.env.PHOTOCLIP_ANDY_AUTH_PATH) : null);

    const envUrl = process.env.ANDY_ENGINE_URL?.trim();
    const urlCheck = envUrl ? isAllowedEngineUrl(envUrl) : null;
    this.engineUrl = urlCheck && urlCheck.ok ? urlCheck.normalized : ANDY_DEFAULT_ENGINE_URL;

    this.loadInitialCredentials();
  }

  private loadInitialCredentials(): void {
    const envToken = process.env.ANDY_ENGINE_TOKEN?.trim();
    if (envToken) {
      this.token = envToken;
      this.storageMode = "env";
    }

    if (!this.authFilePath || !fs.existsSync(this.authFilePath)) {
      return;
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.authFilePath, "utf8")) as PersistedAndyAuthRecord;
      if (raw.engineUrl && !process.env.ANDY_ENGINE_URL) {
        const check = isAllowedEngineUrl(raw.engineUrl);
        if (check.ok) this.engineUrl = check.normalized;
      }
      if (raw.modelId && typeof raw.modelId === "string" && raw.modelId.trim()) {
        this.modelId = raw.modelId.trim();
      }
      if (!this.token && raw.encryptedTokenBase64 && isSafeStorageReady()) {
        const bridge = getSafeStorageBridge();
        if (bridge?.decryptString) {
          const decrypted = bridge.decryptString(raw.encryptedTokenBase64).trim();
          if (decrypted) {
            this.token = decrypted;
            this.storageMode = "safeStorage";
          }
        }
      }
    } catch {
      // Never leak or crash on unreadable auth file
    }
  }

  private persistConfigToDisk(): void {
    if (!this.authFilePath) return;
    try {
      const dir = path.dirname(this.authFilePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const record: PersistedAndyAuthRecord = {
        engineUrl: this.engineUrl,
        modelId: this.modelId,
        updatedAt: new Date().toISOString(),
      };
      // ONLY store encrypted token when Electron safeStorage encryption is confirmed available
      if (this.token && this.storageMode === "safeStorage" && isSafeStorageReady()) {
        const bridge = getSafeStorageBridge();
        if (bridge?.encryptString) {
          record.encryptedTokenBase64 = bridge.encryptString(this.token);
        }
      }
      fs.writeFileSync(this.authFilePath, JSON.stringify(record, null, 2), {
        encoding: "utf8",
        mode: 0o600,
      });
      hardenDiscoveryFilePermissions(this.authFilePath);
    } catch {
      // Ignore disk write issues cleanly
    }
  }

  updateConfig(input: {
    engineUrl?: string;
    token?: string;
    clearToken?: boolean;
    modelId?: string;
    diagnosticsEnabled?: boolean;
  }): void {
    let shouldPersist = false;

    if (typeof input.engineUrl === "string" && input.engineUrl.trim()) {
      const check = isAllowedEngineUrl(input.engineUrl);
      if (!check.ok) {
        throw new AndyEngineClientError(400, "INVALID_ENGINE_URL", check.reason);
      }
      this.engineUrl = check.normalized;
      shouldPersist = true;
    }

    if (typeof input.modelId === "string" && input.modelId.trim()) {
      this.modelId = input.modelId.trim();
      shouldPersist = true;
    }

    if (input.clearToken) {
      this.token = null;
      this.storageMode = "none";
      shouldPersist = true;
    } else if (typeof input.token === "string") {
      const cleanToken = input.token.trim();
      if (!cleanToken) {
        throw new AndyEngineClientError(400, "INVALID_TOKEN", "Token Bearer nie może być pusty.");
      }
      this.token = cleanToken;
      if (isSafeStorageReady()) {
        this.storageMode = "safeStorage";
      } else {
        this.storageMode = "memory-only";
      }
      shouldPersist = true;
    }

    if (typeof input.diagnosticsEnabled === "boolean") {
      this.diagnosticsEnabled = input.diagnosticsEnabled;
      if (!this.diagnosticsEnabled) {
        this.lastDiagnosticReport = null;
      }
    }

    if (shouldPersist) {
      this.persistConfigToDisk();
    }
  }

  getLastDiagnosticReport(): AndyDiagnosticReport | null {
    if (!this.diagnosticsEnabled) return null;
    return this.lastDiagnosticReport;
  }

  private async requestJson(
    endpointPath: string,
    init: {
      method: "GET" | "POST";
      body?: unknown;
      requireAuth?: boolean;
      timeoutMs?: number;
    }
  ): Promise<{ status: number; ok: boolean; data: Record<string, unknown> | null; rawText: string }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), init.timeoutMs ?? 10000);
    const headers: Record<string, string> = {
      "X-Client-App": ANDY_CLIENT_APP,
    };
    if (init.body !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (init.requireAuth !== false && this.token) {
      headers["Authorization"] = `Bearer ${this.token}`;
    }

    try {
      const resp = await this.fetchImpl(`${this.engineUrl}${endpointPath}`, {
        method: init.method,
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
        redirect: "error",
      });
      if (resp.status >= 300 && resp.status < 400) {
        throw new AndyEngineClientError(
          502,
          "REDIRECT_BLOCKED",
          "Zablokowano przekierowanie HTTP z Andy AI Engine."
        );
      }
      const rawText = await resp.text();
      let data: Record<string, unknown> | null = null;
      if (rawText) {
        try {
          const parsed = JSON.parse(rawText);
          if (parsed && typeof parsed === "object") {
            data = parsed as Record<string, unknown>;
          }
        } catch {
          data = null;
        }
      }
      return { status: resp.status, ok: resp.ok, data, rawText };
    } catch (err) {
      if (err instanceof AndyEngineClientError) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      const causeMsg =
        err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
      const combined = `${msg} ${causeMsg}`.toLowerCase();
      if (combined.includes("redirect")) {
        throw new AndyEngineClientError(
          502,
          "REDIRECT_BLOCKED",
          "Zablokowano przekierowanie HTTP z Andy AI Engine (niedozwolone przekierowanie do zewnętrznego adresu)."
        );
      }
      const safeMsg = redactSecrets(msg, this.token);
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new AndyEngineClientError(504, "ENGINE_TIMEOUT", "Przekroczono limit czasu połączenia z Andy AI Engine.");
      }
      throw new AndyEngineClientError(
        503,
        "ENGINE_UNREACHABLE",
        `Andy AI Engine nie odpowiada pod adresem ${this.engineUrl} (${safeMsg}).`
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private mapHttpFailure(
    status: number,
    data: Record<string, unknown> | null,
    contextLabel: string
  ): AndyEngineClientError {
    const detail =
      typeof data?.detail === "string"
        ? data.detail
        : typeof data?.message === "string"
          ? data.message
          : typeof (data?.error as Record<string, unknown> | undefined)?.message === "string"
            ? String((data?.error as Record<string, unknown>).message)
            : "";
    const safeDetail = redactSecrets(detail, this.token);

    if (status === 401) {
      return new AndyEngineClientError(
        401,
        "UNAUTHORIZED",
        "Brak lub nieprawidłowy token Bearer dla klienta lumina w Andy AI Engine (HTTP 401)."
      );
    }
    if (status === 403) {
      return new AndyEngineClientError(
        403,
        "FORBIDDEN",
        `Brak uprawnień RBAC klienta lumina w Andy AI Engine (HTTP 403)${safeDetail ? `: ${safeDetail}` : "."}`
      );
    }
    if (status === 404 || status === 410) {
      return new AndyEngineClientError(
        status,
        "JOB_OR_RESULT_EXPIRED",
        `Zadanie lub wynik wygasł albo nie istnieje w Andy AI Engine (HTTP ${status}).`
      );
    }
    if (status === 422) {
      return new AndyEngineClientError(
        422,
        "VALIDATION_ERROR",
        `Błąd kontraktu lub niepoprawne dane żądania (HTTP 422)${safeDetail ? `: ${safeDetail}` : "."}`
      );
    }
    if (status === 429) {
      return new AndyEngineClientError(
        429,
        "RATE_OR_QUEUE_LIMIT",
        "Przekroczono limit równoległych zadań lub kolejkę Andy AI Engine (HTTP 429, max_active_jobs=1)."
      );
    }
    if (status === 503) {
      return new AndyEngineClientError(
        503,
        "SERVICE_UNAVAILABLE",
        `Model lub usługa Andy AI Engine jest chwilowo niedostępna (HTTP 503)${safeDetail ? `: ${safeDetail}` : "."}`
      );
    }
    return new AndyEngineClientError(
      status >= 400 ? status : 502,
      "ENGINE_ERROR",
      `Błąd Andy AI Engine podczas ${contextLabel} (HTTP ${status})${safeDetail ? `: ${safeDetail}` : "."}`
    );
  }

  async getStatus(): Promise<AndyStatusResponse> {
    const base: AndyStatusResponse = {
      engineUrl: this.engineUrl,
      clientApp: ANDY_CLIENT_APP,
      contractVersion: ANDY_CONTRACT_VERSION,
      modelId: this.modelId,
      capabilityId: ANDY_CAPABILITY_ID,
      tokenConfigured: Boolean(this.token),
      storageMode: this.storageMode,
      safeStorageAvailable: isSafeStorageReady(),
      diagnosticsEnabled: this.diagnosticsEnabled,
      connectionState: "engine-unavailable",
      engineVersion: null,
      healthOk: false,
      readyOk: false,
      authValid: false,
      capabilityAllowed: false,
      routingReady: false,
      routingDecisionStatus: null,
      routingReasonCode: null,
      modelLoadState: null,
      inferenceConfirmed: this.inferenceConfirmed,
      modelReady: false,
      resolvedModelId: null,
      diagnosticMessage: "Sprawdzanie połączenia z Andy AI Engine...",
      lastCheckedAt: new Date().toISOString(),
    };

    try {
      const health = await this.requestJson("/health", { method: "GET", requireAuth: false, timeoutMs: 4000 });
      const healthStatus = String(health.data?.status ?? "").toLowerCase();
      base.healthOk = health.ok && (healthStatus === "" || healthStatus === "ok" || healthStatus === "healthy" || health.data?.ok === true);
    } catch (err) {
      base.connectionState = "engine-unavailable";
      base.diagnosticMessage = err instanceof Error ? redactSecrets(err.message, this.token) : "Andy AI Engine nie odpowiada.";
      return base;
    }

    try {
      const ready = await this.requestJson("/ready", { method: "GET", requireAuth: false, timeoutMs: 4000 });
      const readyFlag = ready.data?.ready;
      const readyStatus = String(ready.data?.status ?? "").toLowerCase();
      base.readyOk = ready.ok && (readyFlag === true || readyStatus === "ready" || readyStatus === "ok");
    } catch {
      base.readyOk = false;
    }

    if (!this.token) {
      base.connectionState = "unauthorized";
      base.diagnosticMessage =
        "Engine jest osiągalny, ale nie skonfigurowano tokenu Bearer dla klienta lumina.";
      return base;
    }

    // Verify /api/v1/info with Bearer token
    const info = await this.requestJson("/api/v1/info", { method: "GET", timeoutMs: 5000 });
    if (info.status === 401) {
      base.connectionState = "unauthorized";
      base.authValid = false;
      base.diagnosticMessage = "Odrzucono token Bearer klienta lumina (HTTP 401).";
      return base;
    }
    if (info.status === 403) {
      base.connectionState = "engine-reachable";
      base.authValid = true;
      base.diagnosticMessage = "Token rozpoznany, ale brak uprawnień odczytu /api/v1/info (HTTP 403).";
      return base;
    }
    if (!info.ok) {
      base.connectionState = "engine-reachable";
      base.diagnosticMessage = `Engine zwrócił HTTP ${info.status} dla /api/v1/info.`;
      return base;
    }

    base.authValid = true;
    base.engineVersion =
      typeof info.data?.version === "string"
        ? info.data.version
        : typeof info.data?.engine_version === "string"
          ? info.data.engine_version
          : null;

    // Verify /api/v1/capabilities
    const caps = await this.requestJson("/api/v1/capabilities", { method: "GET", timeoutMs: 5000 });
    if (caps.status === 401) {
      base.connectionState = "unauthorized";
      base.authValid = false;
      base.diagnosticMessage = "Nieautoryzowany dostęp do /api/v1/capabilities (HTTP 401).";
      return base;
    }
    if (caps.status === 403) {
      base.connectionState = "engine-reachable";
      base.diagnosticMessage = "Brak uprawnień capabilities:read dla klienta lumina (HTTP 403).";
      return base;
    }
    if (caps.ok && caps.data) {
      base.capabilityAllowed = this.extractCapabilityAllowed(caps.data, ANDY_CAPABILITY_ID);
    }

    // Verify /api/v1/routing/resolve — exact RoutingResolveRequest (NO client_app, allow_fallback: false)
    const routingPayload: AndyRoutingResolveRequest = {
      contract_version: ANDY_CONTRACT_VERSION,
      capability_id: ANDY_CAPABILITY_ID,
      requested_model_id: this.modelId,
      correlation_id: `lumina-route-${crypto.randomUUID()}`,
      allow_fallback: false,
    };
    const routing = await this.requestJson("/api/v1/routing/resolve", {
      method: "POST",
      timeoutMs: 6000,
      body: routingPayload,
    });

    if (routing.status === 401) {
      base.connectionState = "unauthorized";
      base.authValid = false;
      base.diagnosticMessage = "Nieautoryzowany dostęp do /api/v1/routing/resolve (HTTP 401).";
      return base;
    }
    if (routing.status === 403) {
      base.connectionState = "engine-reachable";
      base.diagnosticMessage = `Klient lumina nie ma uprawnień do ${ANDY_CAPABILITY_ID} lub routing:resolve (HTTP 403).`;
      return base;
    }

    let routingDiagnostic: string | null = null;
    if (routing.ok && routing.data) {
      const evaluated = evaluateRoutingReadiness(routing.data, this.modelId);
      base.routingReady = evaluated.routingReady;
      base.modelReady = evaluated.routingReady;
      base.resolvedModelId = evaluated.selectedModelId;
      base.routingDecisionStatus = evaluated.decisionStatus;
      base.routingReasonCode = evaluated.reasonCode;
      base.modelLoadState = evaluated.modelLoadState;
      routingDiagnostic = evaluated.diagnosticReason;
    } else {
      routingDiagnostic = `Engine zwrócił HTTP ${routing.status} dla /api/v1/routing/resolve.`;
    }

    const readyAll =
      base.healthOk &&
      base.readyOk &&
      base.authValid &&
      base.capabilityAllowed &&
      base.routingReady;
    base.connectionState = readyAll ? "ready" : "engine-reachable";

    if (readyAll) {
      const loadNote = base.modelLoadState ? ` · stan modelu: ${base.modelLoadState}` : "";
      const infNote = base.inferenceConfirmed
        ? " · inferencja zweryfikowana"
        : " · gotowość routingu (przed pierwszą inferencją)";
      base.diagnosticMessage = `Połączono z Andy AI Engine ${base.engineVersion ?? ""} · ${base.resolvedModelId} (${base.routingDecisionStatus}${loadNote}${infNote}).`;
    } else if (!base.capabilityAllowed) {
      base.diagnosticMessage = `Engine osiągalny, ale capability ${ANDY_CAPABILITY_ID} nie jest dostępne dla klienta lumina.`;
    } else if (!base.routingReady) {
      base.diagnosticMessage =
        routingDiagnostic || `Engine osiągalny, lecz routing dla modelu ${this.modelId} nie jest gotowy.`;
    } else {
      base.diagnosticMessage = "Engine osiągalny, trwa oczekiwanie na pełną gotowość (/ready).";
    }

    return base;
  }

  private extractCapabilityAllowed(data: Record<string, unknown>, targetCap: string): boolean {
    const list = Array.isArray(data.capabilities)
      ? data.capabilities
      : Array.isArray(data.items)
        ? data.items
        : null;
    if (list) {
      for (const item of list) {
        if (typeof item === "string" && item === targetCap) return true;
        if (item && typeof item === "object") {
          const obj = item as Record<string, unknown>;
          const id = obj.capability_id ?? obj.id ?? obj.name;
          if (id === targetCap) {
            return obj.available !== false && obj.enabled !== false && obj.allowed !== false && String(obj.status ?? "").toUpperCase() !== "UNAVAILABLE";
          }
        }
      }
      return false;
    }
    const mapObj =
      data.capabilities && typeof data.capabilities === "object"
        ? (data.capabilities as Record<string, unknown>)
        : data;
    const entry = mapObj[targetCap];
    if (entry && typeof entry === "object") {
      const obj = entry as Record<string, unknown>;
      return obj.available !== false && obj.enabled !== false && obj.allowed !== false && String(obj.status ?? "").toUpperCase() !== "UNAVAILABLE";
    }
    return Boolean(entry);
  }

  buildInterpretEnvelope(
    command: string,
    appContext: AndyInterpretAppContext,
    timeoutSeconds = 90,
    requestId = `andy-${crypto.randomUUID()}`
  ): AndyEngineInferenceRequestEnvelope {
    return {
      contract_version: ANDY_CONTRACT_VERSION,
      request_id: requestId,
      client_app: ANDY_CLIENT_APP,
      capability_id: ANDY_CAPABILITY_ID,
      requested_model_id: this.modelId,
      timeout_seconds: timeoutSeconds,
      payload: {
        command,
        app_context: JSON.stringify(appContext),
        available_actions: AndyAvailableActionsSchema,
        think: false,
      },
    };
  }

  private assertConfiguredToken(): void {
    if (!this.token) {
      throw new AndyEngineClientError(
        401,
        "UNAUTHORIZED",
        "Brak tokenu Bearer dla klienta lumina. Wprowadź token w panelu Andy AI."
      );
    }
  }

  private buildSanitizedDiagnosticReport(params: {
    source: "async-job" | "sync-inference";
    requestId: string;
    jobId: string | null;
    capabilityId: string;
    modelId: string | null;
    deviceUsed: string | null;
    durationMs: number | null;
    payload: AndyEngineInferenceRequestEnvelope["payload"];
    rawOutput: unknown;
    metrics: AndyEngineOutputMetrics | null;
    zodErrors: string[];
    validationPassed: boolean;
    errorCode: string | null;
    errorMessage: string | null;
  }): AndyDiagnosticReport {
    const sanitizedReport: AndyDiagnosticReport = {
      capturedAt: new Date().toISOString(),
      source: params.source,
      request_id: String(sanitizeValueForDiagnostics(params.requestId, this.token)),
      job_id: params.jobId ? String(sanitizeValueForDiagnostics(params.jobId, this.token)) : null,
      capability_id: String(sanitizeValueForDiagnostics(params.capabilityId, this.token)),
      model_id: params.modelId ? String(sanitizeValueForDiagnostics(params.modelId, this.token)) : null,
      device_used: params.deviceUsed
        ? String(sanitizeValueForDiagnostics(params.deviceUsed, this.token))
        : null,
      duration_ms: typeof params.durationMs === "number" && Number.isFinite(params.durationMs) ? params.durationMs : null,
      payload: {
        command: String(sanitizeValueForDiagnostics(params.payload.command, this.token)),
        app_context: String(sanitizeValueForDiagnostics(params.payload.app_context, this.token)),
        available_actions: sanitizeValueForDiagnostics(params.payload.available_actions, this.token),
      },
      output: sanitizeValueForDiagnostics(params.rawOutput, this.token),
      metrics: params.metrics
        ? (sanitizeValueForDiagnostics(params.metrics, this.token) as AndyEngineOutputMetrics)
        : null,
      zodErrors: params.zodErrors.map((e) => redactSecrets(e, this.token)),
      validationPassed: params.validationPassed,
      errorCode: params.errorCode,
      errorMessage: params.errorMessage ? redactSecrets(params.errorMessage, this.token) : null,
    };

    if (this.diagnosticsEnabled) {
      this.lastDiagnosticReport = sanitizedReport;
    }
    return sanitizedReport;
  }

  private validateAndParseEnvelopeOutput(
    container: Record<string, unknown>,
    expected: {
      requestId: string;
      modelId: string;
      jobId?: string;
    },
    modeLabel: "async-job" | "sync-inference",
    requestPayload: AndyEngineInferenceRequestEnvelope["payload"]
  ): {
    output: AndyInterpretOutput;
    metrics: AndyEngineOutputMetrics | null;
    diagnosticReport: AndyDiagnosticReport | null;
  } {
    let rawOutputForDiag: unknown = container.output;
    if (typeof rawOutputForDiag === "string") {
      try {
        rawOutputForDiag = JSON.parse(rawOutputForDiag);
      } catch {
        // Keep unparsed string for diagnostic visibility
      }
    }

    const containerMetricsCandidate =
      container.metrics && typeof container.metrics === "object" && !Array.isArray(container.metrics)
        ? AndyEngineOutputMetricsSchema.safeParse(container.metrics)
        : null;
    const outputMetricsCandidate =
      rawOutputForDiag && typeof rawOutputForDiag === "object" && !Array.isArray(rawOutputForDiag)
        ? AndyEngineOutputMetricsSchema.safeParse((rawOutputForDiag as Record<string, unknown>).metrics)
        : null;
    const extractedMetrics: AndyEngineOutputMetrics | null =
      outputMetricsCandidate?.success
        ? outputMetricsCandidate.data
        : containerMetricsCandidate?.success
          ? containerMetricsCandidate.data
          : null;

    const failWithDiag = (
      code: string,
      message: string,
      zodErrors: string[] = []
    ): never => {
      const diag = this.diagnosticsEnabled
        ? this.buildSanitizedDiagnosticReport({
            source: modeLabel,
            requestId: String(container.request_id ?? expected.requestId),
            jobId:
              typeof container.job_id === "string"
                ? container.job_id
                : (expected.jobId ?? null),
            capabilityId: String(container.capability_id ?? ANDY_CAPABILITY_ID),
            modelId: typeof container.model_id === "string" ? container.model_id : null,
            deviceUsed: typeof container.device_used === "string" ? container.device_used : null,
            durationMs: typeof container.duration_ms === "number" ? container.duration_ms : null,
            payload: requestPayload,
            rawOutput: rawOutputForDiag,
            metrics: extractedMetrics,
            zodErrors,
            validationPassed: false,
            errorCode: code,
            errorMessage: message,
          })
        : null;
      throw new AndyEngineClientError(502, code, message, zodErrors, diag);
    };

    if (container.success !== true) {
      const errObj = container.error as Record<string, unknown> | undefined;
      const msg =
        (typeof errObj?.message === "string" && errObj.message) ||
        (typeof container.error_message === "string" && container.error_message) ||
        (typeof container.detail === "string" && container.detail) ||
        `Zadanie Engine (${modeLabel}) zakończyło się niepowodzeniem.`;
      failWithDiag("ENGINE_INFERENCE_FAILED", redactSecrets(msg, this.token));
    }

    if (container.contract_version !== ANDY_CONTRACT_VERSION) {
      failWithDiag(
        "CONTRACT_MISMATCH",
        `Niezgodna wersja kontraktu odpowiedzi Engine (${String(container.contract_version ?? "brak")} zamiast ${ANDY_CONTRACT_VERSION}).`
      );
    }

    if (container.request_id !== expected.requestId) {
      failWithDiag(
        "REQUEST_ID_MISMATCH",
        "Odpowiedź Engine zawiera niezgodny identyfikator request_id."
      );
    }

    if (expected.jobId !== undefined && container.job_id !== expected.jobId) {
      failWithDiag(
        "JOB_ID_MISMATCH",
        `Odpowiedź Engine zawiera niezgodny identyfikator job_id (${String(container.job_id ?? "brak")} zamiast ${expected.jobId}).`
      );
    }

    if (container.capability_id !== ANDY_CAPABILITY_ID) {
      failWithDiag(
        "CAPABILITY_MISMATCH",
        `Niezgodne capability_id w odpowiedzi Engine (${String(container.capability_id ?? "brak")}).`
      );
    }

    if (container.model_id !== expected.modelId) {
      failWithDiag(
        "MODEL_ID_MISMATCH",
        `Niezgodny model_id w odpowiedzi Engine (${String(container.model_id ?? "brak")} zamiast ${expected.modelId}).`
      );
    }

    let rawOutput: unknown = container.output;
    if (typeof rawOutput === "string") {
      try {
        rawOutput = JSON.parse(rawOutput);
      } catch {
        return failWithDiag(
          "INVALID_MODEL_JSON",
          "Model zwrócił niepoprawny JSON w polu output.",
          ["output: Niepoprawna składnia JSON w odpowiedzi tekstowej modelu."]
        );
      }
    }

    const separated = separateAndyOutputAndMetrics(rawOutput);
    if (separated.ok === false) {
      const joinedIssues = separated.zodErrors.join(" | ");
      return failWithDiag(
        "INVALID_OUTPUT_SCHEMA",
        `Odpowiedź modelu nie przeszła ścisłej walidacji (${joinedIssues}).`,
        separated.zodErrors
      );
    }

    const finalMetrics = separated.metrics ?? extractedMetrics;
    const diagSuccess = this.diagnosticsEnabled
      ? this.buildSanitizedDiagnosticReport({
          source: modeLabel,
          requestId: String(container.request_id),
          jobId:
            typeof container.job_id === "string"
              ? container.job_id
              : (expected.jobId ?? null),
          capabilityId: String(container.capability_id),
          modelId: String(container.model_id),
          deviceUsed: typeof container.device_used === "string" ? container.device_used : null,
          durationMs: typeof container.duration_ms === "number" ? container.duration_ms : null,
          payload: requestPayload,
          rawOutput: rawOutputForDiag,
          metrics: finalMetrics,
          zodErrors: [],
          validationPassed: true,
          errorCode: null,
          errorMessage: null,
        })
      : null;

    return {
      output: separated.output,
      metrics: finalMetrics,
      diagnosticReport: diagSuccess,
    };
  }

  async submitInterpretJob(params: {
    command: string;
    appContext: AndyInterpretAppContext;
    timeoutSeconds?: number;
  }): Promise<AndyServerJobStartResponse> {
    this.assertConfiguredToken();
    const envelope = this.buildInterpretEnvelope(
      params.command,
      params.appContext,
      params.timeoutSeconds ?? 90
    );

    const res = await this.requestJson("/api/v1/jobs", {
      method: "POST",
      body: envelope,
      timeoutMs: 12000,
    });

    if (!res.ok || !res.data) {
      throw this.mapHttpFailure(res.status, res.data, "wysyłania zadania interpretacji");
    }

    const jobId =
      typeof res.data.job_id === "string"
        ? res.data.job_id
        : typeof res.data.id === "string"
          ? res.data.id
          : "";
    if (!jobId) {
      throw new AndyEngineClientError(
        502,
        "INVALID_JOB_RESPONSE",
        "Andy AI Engine nie zwrócił identyfikatora job_id."
      );
    }

    if (
      typeof res.data.request_id === "string" &&
      res.data.request_id !== envelope.request_id
    ) {
      throw new AndyEngineClientError(
        502,
        "REQUEST_ID_MISMATCH",
        "Engine zwrócił niezgodny request_id przy tworzeniu zadania."
      );
    }

    this.ownedJobs.set(jobId, {
      requestId: envelope.request_id,
      modelId: envelope.requested_model_id,
      payload: envelope.payload,
      createdAt: Date.now(),
    });
    if (this.ownedJobs.size > 200) {
      const oldest = this.ownedJobs.keys().next().value;
      if (oldest) this.ownedJobs.delete(oldest);
    }

    const rawStatus = String(res.data.status ?? "queued").toLowerCase();
    const queuePosition =
      typeof res.data.queue_position === "number" ? res.data.queue_position : null;

    return {
      ok: true,
      jobId,
      requestId: envelope.request_id,
      status: rawStatus,
      queuePosition,
    };
  }

  async pollInterpretJob(jobId: string): Promise<AndyServerJobPollResponse> {
    this.assertConfiguredToken();
    const owned = this.ownedJobs.get(jobId);
    if (!owned) {
      throw new AndyEngineClientError(
        403,
        "JOB_NOT_OWNED",
        "Odmówiono dostępu do zadania nienależącego do klienta lumina."
      );
    }

    const statusRes = await this.requestJson(`/api/v1/jobs/${encodeURIComponent(jobId)}`, {
      method: "GET",
      timeoutMs: 8000,
    });

    if (!statusRes.ok || !statusRes.data) {
      throw this.mapHttpFailure(statusRes.status, statusRes.data, "odczytu statusu zadania");
    }

    const statusParsed = AndyJobDescriptorResponseSchema.safeParse(statusRes.data);
    if (!statusParsed.success) {
      throw new AndyEngineClientError(
        502,
        "INVALID_JOB_STATUS_CONTRACT",
        "Odpowiedź GET /api/v1/jobs/{job_id} nie spełnia kontraktu JobDescriptorResponse."
      );
    }

    const desc = statusParsed.data;
    if (desc.job_id !== jobId) {
      throw new AndyEngineClientError(
        502,
        "JOB_ID_MISMATCH",
        `Niezgodny job_id w statusie zadania (${desc.job_id} zamiast ${jobId}).`
      );
    }
    if (desc.request_id && desc.request_id !== owned.requestId) {
      throw new AndyEngineClientError(
        502,
        "REQUEST_ID_MISMATCH",
        "Niezgodny request_id w statusie zadania."
      );
    }

    const rawState = desc.status.toLowerCase();
    const queuePosition = typeof desc.queue_position === "number" ? desc.queue_position : null;

    if (rawState === "queued" || rawState === "pending") {
      return {
        ok: true,
        jobId,
        requestId: owned.requestId,
        status: "queued",
        queuePosition,
      };
    }

    if (rawState === "running" || rawState === "processing" || rawState === "in_progress") {
      return {
        ok: true,
        jobId,
        requestId: owned.requestId,
        status: "running",
        queuePosition,
      };
    }

    if (rawState === "cancelled" || rawState === "canceled") {
      return {
        ok: true,
        jobId,
        requestId: owned.requestId,
        status: "cancelled",
      };
    }

    if (rawState === "expired") {
      return {
        ok: true,
        jobId,
        requestId: owned.requestId,
        status: "expired",
        errorCode: "JOB_EXPIRED",
        errorMessage: "Wynik zadania w Andy AI Engine wygasł.",
      };
    }

    if (rawState === "timed_out" || rawState === "timeout") {
      return {
        ok: true,
        jobId,
        requestId: owned.requestId,
        status: "timed_out",
        errorCode: "JOB_TIMED_OUT",
        errorMessage:
          desc.error_message || "Zadanie w Andy AI Engine przekroczyło limit czasu (TIMED_OUT).",
      };
    }

    if (rawState === "failed" || rawState === "error") {
      const msg =
        desc.error_message ||
        (typeof statusRes.data.error === "string"
          ? statusRes.data.error
          : "Zadanie w Andy AI Engine zakończyło się błędem.");
      return {
        ok: true,
        jobId,
        requestId: owned.requestId,
        status: "failed",
        errorCode: desc.error_code || "JOB_FAILED",
        errorMessage: redactSecrets(msg, this.token),
      };
    }

    if (rawState !== "completed" && rawState !== "succeeded") {
      throw new AndyEngineClientError(
        502,
        "UNKNOWN_JOB_STATUS",
        `Nieznany status zadania JobStatus z Engine: ${desc.status}.`
      );
    }

    // 2. Fetch GET /api/v1/jobs/{job_id}/result -> JobResultResponse
    const resultRes = await this.requestJson(`/api/v1/jobs/${encodeURIComponent(jobId)}/result`, {
      method: "GET",
      timeoutMs: 10000,
    });
    if (!resultRes.ok || !resultRes.data) {
      throw this.mapHttpFailure(resultRes.status, resultRes.data, "pobierania wyniku zadania");
    }

    // 3. Validate external JobResultResponse contract
    const jobResultParsed = AndyJobResultResponseSchema.safeParse(resultRes.data);
    if (!jobResultParsed.success) {
      const outerZodErrors = jobResultParsed.error.issues.map(
        (iss) => `${iss.path.join(".") || "JobResultResponse"}: ${iss.message}`
      );
      const diag = this.diagnosticsEnabled
        ? this.buildSanitizedDiagnosticReport({
            source: "async-job",
            requestId: owned.requestId,
            jobId,
            capabilityId: ANDY_CAPABILITY_ID,
            modelId: owned.modelId,
            deviceUsed: null,
            durationMs: null,
            payload: owned.payload,
            rawOutput: resultRes.data,
            metrics: null,
            zodErrors: outerZodErrors,
            validationPassed: false,
            errorCode: "INVALID_JOB_RESULT_CONTRACT",
            errorMessage: "Odpowiedź /api/v1/jobs/{job_id}/result nie spełnia kontraktu JobResultResponse.",
          })
        : null;
      throw new AndyEngineClientError(
        502,
        "INVALID_JOB_RESULT_CONTRACT",
        `Odpowiedź /api/v1/jobs/{job_id}/result nie spełnia kontraktu JobResultResponse (${outerZodErrors.join(" | ")}).`,
        outerZodErrors,
        diag
      );
    }

    const jobResult = jobResultParsed.data;
    if (jobResult.contract_version !== ANDY_CONTRACT_VERSION) {
      throw new AndyEngineClientError(
        502,
        "CONTRACT_MISMATCH",
        `Niezgodna wersja kontraktu JobResultResponse (${jobResult.contract_version} zamiast ${ANDY_CONTRACT_VERSION}).`
      );
    }
    if (jobResult.job.job_id !== jobId) {
      throw new AndyEngineClientError(
        502,
        "JOB_ID_MISMATCH",
        `Niezgodny job.job_id w JobResultResponse (${jobResult.job.job_id} zamiast ${jobId}).`
      );
    }
    if (jobResult.job.request_id && jobResult.job.request_id !== owned.requestId) {
      throw new AndyEngineClientError(
        502,
        "REQUEST_ID_MISMATCH",
        "Niezgodny job.request_id w JobResultResponse."
      );
    }

    // 4. Require result_available === true
    if (jobResult.result_available !== true) {
      return {
        ok: true,
        jobId,
        requestId: owned.requestId,
        status: "expired",
        errorCode: "RESULT_UNAVAILABLE",
        errorMessage:
          "Zadanie zakończyło się, ale wynik nie jest dostępny (result_available=false).",
      };
    }

    // 5. Require non-null result
    if (jobResult.result === null) {
      const diag = this.diagnosticsEnabled
        ? this.buildSanitizedDiagnosticReport({
            source: "async-job",
            requestId: owned.requestId,
            jobId,
            capabilityId: ANDY_CAPABILITY_ID,
            modelId: owned.modelId,
            deviceUsed: null,
            durationMs: null,
            payload: owned.payload,
            rawOutput: null,
            metrics: null,
            zodErrors: ["result: wartość null mimo result_available=true"],
            validationPassed: false,
            errorCode: "EMPTY_JOB_RESULT",
            errorMessage: "Engine zgłosił result_available=true, ale pole result ma wartość null.",
          })
        : null;
      throw new AndyEngineClientError(
        502,
        "EMPTY_JOB_RESULT",
        "Engine zgłosił result_available=true, ale pole result ma wartość null.",
        ["result: wartość null mimo result_available=true"],
        diag
      );
    }

    // 6-7. Validate nested InferenceExecuteResponse (success, contract_version, request_id, job_id, capability_id, model_id)
    const validated = this.validateAndParseEnvelopeOutput(
      jobResult.result as Record<string, unknown>,
      {
        requestId: owned.requestId,
        jobId,
        modelId: owned.modelId,
      },
      "async-job",
      owned.payload
    );

    // 8. Mark inferenceConfirmed ONLY after complete validation success
    this.inferenceConfirmed = true;

    return {
      ok: true,
      jobId,
      requestId: owned.requestId,
      status: "completed",
      modelId: jobResult.result.model_id,
      deviceUsed: jobResult.result.device_used ?? null,
      output: validated.output,
      metrics: validated.metrics,
      diagnosticReport: validated.diagnosticReport,
    };
  }

  async cancelInterpretJob(jobId: string): Promise<{ ok: true; jobId: string; status: string }> {
    this.assertConfiguredToken();
    if (!this.ownedJobs.has(jobId)) {
      throw new AndyEngineClientError(
        403,
        "JOB_NOT_OWNED",
        "Anulowanie odrzucone: zadanie nie należy do klienta lumina."
      );
    }

    const cancelRes = await this.requestJson(
      `/api/v1/jobs/${encodeURIComponent(jobId)}/cancel`,
      {
        method: "POST",
        body: {},
        timeoutMs: 6000,
      }
    );

    if (!cancelRes.ok) {
      throw this.mapHttpFailure(cancelRes.status, cancelRes.data, "anulowania zadania");
    }

    return {
      ok: true,
      jobId,
      status: String(cancelRes.data?.status ?? "cancelled").toLowerCase(),
    };
  }

  async runSyncInterpretTest(params: {
    command: string;
    appContext: AndyInterpretAppContext;
    timeoutSeconds?: number;
  }): Promise<{
    ok: true;
    requestId: string;
    output: AndyInterpretOutput;
    metrics: AndyEngineOutputMetrics | null;
    diagnosticReport: AndyDiagnosticReport | null;
  }> {
    this.assertConfiguredToken();
    const envelope = this.buildInterpretEnvelope(
      params.command,
      params.appContext,
      params.timeoutSeconds ?? 60
    );

    const res = await this.requestJson("/api/v1/inference", {
      method: "POST",
      body: envelope,
      timeoutMs: (params.timeoutSeconds ?? 60) * 1000 + 2000,
    });

    if (!res.ok || !res.data) {
      throw this.mapHttpFailure(res.status, res.data, "inferencji synchronicznej");
    }

    const validated = this.validateAndParseEnvelopeOutput(
      res.data,
      {
        requestId: envelope.request_id,
        modelId: envelope.requested_model_id,
      },
      "sync-inference",
      envelope.payload
    );
    this.inferenceConfirmed = true;

    return {
      ok: true,
      requestId: envelope.request_id,
      output: validated.output,
      metrics: validated.metrics,
      diagnosticReport: validated.diagnosticReport,
    };
  }
}
