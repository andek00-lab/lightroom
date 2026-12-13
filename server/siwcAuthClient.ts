import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import os from 'os';
import { hardenDiscoveryFilePermissions } from './mcpBridgeHub';
import {
  AIProviderModelInfo,
  AIProviderQuotaState,
  CHATGPT_SIWC_REQUIRED_SCOPE,
  CHATGPT_SIWC_SCOPES,
  CHATGPT_USAGE_SETTINGS_URL,
  ChatGPTSiwcPublicStatus,
  OpenCreativePlanDraft,
  SiwcCatalogModelEntry,
  SiwcCatalogStructureSummary,
  SiwcErrorCategory,
  SiwcInferenceDiagnosticReport,
  SiwcInferenceStageDiagnostic,
  buildCloudPlannerSystemInstruction,
  buildCloudPlannerUserPrompt,
  parseStrictInterpretJson,
  parseStrictPlannerResponse,
} from '../src/shared/aiProviderContract';
import { AndyInterpretOutput } from '../src/shared/andyEngineContract';

export const OPENAI_SIWC_ISSUER = 'https://auth.openai.com';
export const OPENAI_SIWC_AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize';
export const OPENAI_SIWC_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
export const OPENAI_SIWC_JWKS_URL = 'https://auth.openai.com/.well-known/jwks.json';
export const OPENAI_SIWC_REVOCATION_URL = 'https://auth.openai.com/api/accounts/oauth/revoke';
export const OPENAI_SIWC_MODELS_URL = 'https://api.openai.com/v1/models';
export const OPENAI_SIWC_RESPONSES_URL = 'https://api.openai.com/v1/responses';
export const OPENAI_SIWC_RESOURCE_URI = 'https://api.openai.com/v1';

const DYNAMIC_AGENT_CLIENT_ID = 'dynamic_agent_client';
const AUTH_FLOW_TTL_MS = 10 * 60 * 1000;
const JWKS_CACHE_TTL_MS = 5 * 60 * 1000;
const JWT_CLOCK_SKEW_SEC = 60;

interface ElectronSafeStorageBridge {
  isEncryptionAvailable?: () => boolean;
  encryptString?: (plainText: string) => string;
  decryptString?: (cipherBase64: string) => string;
}

interface ElectronOpenExternalBridge {
  openExternal?: (url: string) => Promise<boolean> | boolean;
}

interface PersistedSiwcFile {
  extAgentHostId: string;
  selectedModelId?: string | null;
  policyAcknowledged?: boolean;
  clientId?: string | null;
  dynamicRegistrationUsed?: boolean;
  scopes?: string[];
  expiresAt?: string | null;
  storageMode?: 'safeStorage' | 'aes-256-gcm';
  encryptedPayload?: string;
  iv?: string;
  authTag?: string;
  updatedAt?: string;
}

interface DecryptedSiwcTokens {
  accessToken: string;
  refreshToken: string | null;
  idToken: string;
  clientId: string;
  scopes: string[];
  expiresAt: string | null;
  oidcVerified: boolean;
  issuer: string;
  subject: string;
}

interface PendingAuthSession {
  state: string;
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  clientIdUsed: string;
  dynamicRegistrationUsed: boolean;
  authorizeUrl: string;
  expiresAtMs: number;
  server: http.Server;
}

export interface VerifiedIdTokenClaims {
  issuer: string;
  subject: string;
  audience: string | string[];
  expiresAtSec: number;
  nonce: string | null;
}

interface JwkEntry {
  kid?: string;
  kty?: string;
  use?: string;
  alg?: string;
  [key: string]: unknown;
}

export class SiwcClientError extends Error {
  readonly httpStatus: number;
  readonly code: string;
  readonly retryAfterSeconds?: number | null;
  readonly quotaExhausted?: boolean;
  readonly zodErrors?: string[];
  readonly errorCategory?: SiwcErrorCategory;
  readonly requestId?: string | null;
  readonly upstreamErrorCode?: string | null;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    opts?: {
      retryAfterSeconds?: number | null;
      quotaExhausted?: boolean;
      zodErrors?: string[];
      errorCategory?: SiwcErrorCategory;
      requestId?: string | null;
      upstreamErrorCode?: string | null;
    }
  ) {
    super(message);
    this.name = 'SiwcClientError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSeconds = opts?.retryAfterSeconds ?? null;
    this.quotaExhausted = opts?.quotaExhausted ?? false;
    this.zodErrors = opts?.zodErrors;
    this.errorCategory = opts?.errorCategory;
    this.requestId = opts?.requestId ?? null;
    this.upstreamErrorCode = opts?.upstreamErrorCode ?? null;
  }
}

export interface SiwcAuthClientOptions {
  authFilePath?: string;
  authorizeEndpoint?: string;
  tokenEndpoint?: string;
  jwksEndpoint?: string;
  revocationEndpoint?: string;
  expectedIssuer?: string;
  modelsEndpoint?: string;
  responsesEndpoint?: string;
  resourceUri?: string;
  allowTestLoopbackEndpoints?: boolean;
  fetchImpl?: typeof fetch;
  openBrowserImpl?: (url: string) => Promise<boolean>;
  callbackPort?: number;
}

function getSafeStorageBridge(): ElectronSafeStorageBridge | null {
  const g = globalThis as unknown as {
    __luminaAndySecretBridge?: ElectronSafeStorageBridge;
  };
  return g.__luminaAndySecretBridge ?? null;
}

function isSafeStorageReady(): boolean {
  const bridge = getSafeStorageBridge();
  if (!bridge || typeof bridge.isEncryptionAvailable !== 'function') return false;
  try {
    return Boolean(bridge.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function getDesktopOpenExternalBridge(): ElectronOpenExternalBridge | null {
  const g = globalThis as unknown as {
    __luminaDesktopOpenExternalBridge?: ElectronOpenExternalBridge;
  };
  return g.__luminaDesktopOpenExternalBridge ?? null;
}

function deriveLocalFallbackKey(): Buffer {
  const material = [
    os.hostname(),
    os.userInfo().username,
    process.env.PHOTOCLIP_APP_ROOT || process.cwd(),
    'lumina-siwc-v1-storage-key',
  ].join('|');
  return crypto.createHash('sha256').update(material).digest();
}

function redactSiwcSecrets(raw: string, tokens: Array<string | null | undefined>): string {
  let clean = String(raw || '')
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/"(?:access_token|refresh_token|id_token|code_verifier)"\s*:\s*"[^"]*"/gi, '"token":"[REDACTED]"')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/gi, '[REDACTED_KEY]');
  for (const t of tokens) {
    if (t && t.length >= 6) {
      clean = clean.split(t).join('[REDACTED]');
    }
  }
  return clean;
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function assertAllowedOpenAiEndpoint(
  urlStr: string,
  allowLoopbackTest: boolean,
  label: string
): string {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new SiwcClientError(400, 'INVALID_ENDPOINT', `Nieprawidłowy adres URL (${label}).`);
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  if (allowLoopbackTest && isLoopback && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return parsed.toString();
  }
  if (parsed.protocol !== 'https:') {
    throw new SiwcClientError(400, 'INSECURE_ENDPOINT', `Endpoint ${label} musi używać HTTPS.`);
  }
  if (host !== 'auth.openai.com' && host !== 'api.openai.com') {
    throw new SiwcClientError(
      400,
      'DISALLOWED_ENDPOINT_HOST',
      `Niedozwolony host endpointu ${label}: ${host}. Dozwolone są wyłącznie oficjalne hosty OpenAI.`
    );
  }
  return parsed.toString();
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function decodeBase64UrlJson<T = Record<string, unknown>>(segment: string, label: string): T {
  try {
    const raw = Buffer.from(segment, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('non-object');
    }
    return parsed as T;
  } catch {
    throw new SiwcClientError(
      401,
      'SIWC_MALFORMED_JWT',
      `Nieprawidłowy format tokenu OIDC (${label}).`
    );
  }
}

function tryExtractJwtScopes(accessToken: string): string[] {
  const parts = accessToken.split('.');
  if (parts.length !== 3) return [];
  try {
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (typeof payload.scope === 'string') {
      return payload.scope
        .split(/\s+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (Array.isArray(payload.scp)) {
      return payload.scp
        .filter((s): s is string => typeof s === 'string')
        .map((s) => s.trim())
        .filter(Boolean);
    }
  } catch {
    // non-JWT opaque access token
  }
  return [];
}

interface ParsedModelCatalogResult {
  status: 'ok' | 'empty' | 'invalid';
  models: AIProviderModelInfo[];
  error: string | null;
  structure: SiwcCatalogStructureSummary;
}

/**
 * Parses GET https://api.openai.com/v1/models strictly according to OpenAI SIWC docs:
 * - expects { models: [{ slug, display_name, visibility, ... }] }
 * - keeps entries with visibility === "list"
 * - preserves server ordering (no alphabetical sorting)
 * - does NOT filter by guessed name prefixes
 * - does NOT invent context window, image input, or structured output capabilities
 * - does NOT fall back to any hardcoded model list
 */
function parseSiwcModelCatalog(rawData: unknown, fetchedAt: string): ParsedModelCatalogResult {
  if (!rawData || typeof rawData !== 'object' || Array.isArray(rawData)) {
    return {
      status: 'invalid',
      models: [],
      error: 'Katalog modeli ChatGPT (/v1/models) ma nieprawidłowy format JSON (oczekiwano obiektu z tablicą models[]).',
      structure: {
        fetchedAt,
        topLevelKeys: [],
        hasModelsArray: false,
        totalEntries: 0,
        listedCount: 0,
        entries: [],
      },
    };
  }

  const rec = rawData as Record<string, unknown>;
  const topLevelKeys = Object.keys(rec).slice(0, 24);
  if (!Array.isArray(rec.models)) {
    return {
      status: 'invalid',
      models: [],
      error:
        'Odpowiedź /v1/models nie spełnia kontraktu SIWC — brak wymaganej tablicy models[]. Inferencja ChatGPT została zablokowana.',
      structure: {
        fetchedAt,
        topLevelKeys,
        hasModelsArray: false,
        totalEntries: 0,
        listedCount: 0,
        entries: [],
      },
    };
  }

  const rawList = rec.models as unknown[];
  const entries: SiwcCatalogModelEntry[] = [];
  const models: AIProviderModelInfo[] = [];
  const seenSlugs = new Set<string>();

  for (const item of rawList) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return {
        status: 'invalid',
        models: [],
        error: 'Katalog /v1/models zawiera nieprawidłowy element w tablicy models[].',
        structure: {
          fetchedAt,
          topLevelKeys,
          hasModelsArray: true,
          totalEntries: rawList.length,
          listedCount: models.length,
          entries,
        },
      };
    }

    const entryRec = item as Record<string, unknown>;
    const slug = typeof entryRec.slug === 'string' ? entryRec.slug.trim() : '';
    const displayName =
      typeof entryRec.display_name === 'string' ? entryRec.display_name.trim() : '';
    const visibility =
      typeof entryRec.visibility === 'string' ? entryRec.visibility.trim() : '';

    if (entries.length < 100) {
      entries.push({
        slug: slug || null,
        display_name: displayName || null,
        visibility: visibility || null,
      });
    }

    if (visibility !== 'list') {
      continue;
    }

    if (!slug || slug.length > 200 || !displayName || displayName.length > 200) {
      return {
        status: 'invalid',
        models: [],
        error:
          'Katalog /v1/models zawiera model z visibility="list" bez poprawnego pola slug lub display_name.',
        structure: {
          fetchedAt,
          topLevelKeys,
          hasModelsArray: true,
          totalEntries: rawList.length,
          listedCount: models.length,
          entries,
        },
      };
    }

    if (seenSlugs.has(slug)) continue;
    seenSlugs.add(slug);

    models.push({
      id: slug,
      label: displayName,
      displayName,
      visibility,
      supportsImageInput: null,
      supportsStructuredOutput: null,
      contextWindowTokens: null,
    });
  }

  if (models.length === 0) {
    return {
      status: 'empty',
      models: [],
      error:
        'Katalog modeli konta ChatGPT (/v1/models) nie zwrócił żadnego modelu z visibility="list". Inferencja została zablokowana.',
      structure: {
        fetchedAt,
        topLevelKeys,
        hasModelsArray: true,
        totalEntries: rawList.length,
        listedCount: 0,
        entries,
      },
    };
  }

  return {
    status: 'ok',
    models,
    error: null,
    structure: {
      fetchedAt,
      topLevelKeys,
      hasModelsArray: true,
      totalEntries: rawList.length,
      listedCount: models.length,
      entries,
    },
  };
}

function createDiagnosticAppContext(): Record<string, unknown> {
  const bins = new Array<number>(64).fill(8);
  bins[32] = 64;
  return {
    lightroom: { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0 },
    can_undo: false,
    can_redo: false,
    photography_context: {
      histogram: { luma: bins },
      image_attached: false,
      analysis_scope: 'histogram_and_metadata_only',
    },
  };
}

export class SiwcAuthClient {
  private readonly authFilePath: string;
  private readonly authorizeEndpoint: string;
  private readonly tokenEndpoint: string;
  private readonly jwksEndpoint: string;
  private readonly revocationEndpoint: string;
  private readonly expectedIssuer: string;
  private readonly modelsEndpoint: string;
  private readonly responsesEndpoint: string;
  private readonly resourceUri: string;
  private readonly fetchImpl: typeof fetch;
  private readonly openBrowserImpl?: (url: string) => Promise<boolean>;
  private readonly callbackPort: number;

  private extAgentHostId: string;
  private selectedModelId: string | null = null;
  private migratedInvalidModelId: string | null = null;
  private policyAcknowledged = false;
  private persistedClientId: string | null = null;
  private dynamicRegistrationUsed = false;
  private tokens: DecryptedSiwcTokens | null = null;
  private storageMode: 'safeStorage' | 'aes-256-gcm' | 'memory-only' | 'none' = 'none';
  private models: AIProviderModelInfo[] = [];
  private modelsCatalogStatus: 'unfetched' | 'ok' | 'empty' | 'invalid' | 'error' = 'unfetched';
  private modelsCatalogError: string | null = null;
  private catalogStructure: SiwcCatalogStructureSummary | null = null;
  private modelsFetchedAt: string | null = null;
  private lastInferenceDiagnostic: SiwcInferenceDiagnosticReport | null = null;
  private lastError: string | null = null;
  private quotaState: AIProviderQuotaState = {
    exposed: false,
    exhausted: false,
    remainingRequests: null,
    resetAt: null,
    retryAfterSeconds: null,
    note: 'Wykorzystanie w ramach limitu planu ChatGPT (ew. dodatkowych kredytów włączonych na koncie ChatGPT).',
  };
  private pendingSession: PendingAuthSession | null = null;
  private refreshPromise: Promise<DecryptedSiwcTokens> | null = null;
  private jwksCache: { keys: JwkEntry[]; fetchedAtMs: number } | null = null;

  constructor(opts?: SiwcAuthClientOptions) {
    const allowLoopback = Boolean(opts?.allowTestLoopbackEndpoints);
    this.authFilePath =
      opts?.authFilePath ||
      process.env.PHOTOCLIP_SIWC_AUTH_PATH ||
      path.resolve(process.cwd(), '.cache', 'siwc-auth.json');
    this.authorizeEndpoint = assertAllowedOpenAiEndpoint(
      opts?.authorizeEndpoint || OPENAI_SIWC_AUTHORIZE_URL,
      allowLoopback,
      'authorizeEndpoint'
    );
    this.tokenEndpoint = assertAllowedOpenAiEndpoint(
      opts?.tokenEndpoint || OPENAI_SIWC_TOKEN_URL,
      allowLoopback,
      'tokenEndpoint'
    );
    this.jwksEndpoint = assertAllowedOpenAiEndpoint(
      opts?.jwksEndpoint || OPENAI_SIWC_JWKS_URL,
      allowLoopback,
      'jwksEndpoint'
    );
    this.revocationEndpoint = assertAllowedOpenAiEndpoint(
      opts?.revocationEndpoint || OPENAI_SIWC_REVOCATION_URL,
      allowLoopback,
      'revocationEndpoint'
    );
    this.expectedIssuer = (opts?.expectedIssuer || OPENAI_SIWC_ISSUER).replace(/\/+$/, '');
    this.modelsEndpoint = assertAllowedOpenAiEndpoint(
      opts?.modelsEndpoint || OPENAI_SIWC_MODELS_URL,
      allowLoopback,
      'modelsEndpoint'
    );
    this.responsesEndpoint = assertAllowedOpenAiEndpoint(
      opts?.responsesEndpoint || OPENAI_SIWC_RESPONSES_URL,
      allowLoopback,
      'responsesEndpoint'
    );
    this.resourceUri = opts?.resourceUri || OPENAI_SIWC_RESOURCE_URI;
    this.fetchImpl = opts?.fetchImpl ?? fetch;
    this.openBrowserImpl = opts?.openBrowserImpl;
    this.callbackPort = opts?.callbackPort ?? 0;

    this.extAgentHostId = `urn:uuid:${crypto.randomUUID()}`;
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(this.authFilePath)) {
        this.saveStateEnvelope();
        return;
      }
      const raw = fs.readFileSync(this.authFilePath, 'utf8');
      const parsed = JSON.parse(raw) as PersistedSiwcFile;
      if (parsed.extAgentHostId && parsed.extAgentHostId.startsWith('urn:uuid:')) {
        this.extAgentHostId = parsed.extAgentHostId;
      }
      if (typeof parsed.selectedModelId === 'string' && parsed.selectedModelId.trim()) {
        this.selectedModelId = parsed.selectedModelId.trim();
      } else {
        this.selectedModelId = null;
      }
      if (typeof parsed.policyAcknowledged === 'boolean') {
        this.policyAcknowledged = parsed.policyAcknowledged;
      }
      if (
        typeof parsed.clientId === 'string' &&
        parsed.clientId.trim() &&
        parsed.clientId.trim() !== DYNAMIC_AGENT_CLIENT_ID
      ) {
        this.persistedClientId = parsed.clientId.trim();
      }
      this.dynamicRegistrationUsed = Boolean(parsed.dynamicRegistrationUsed);

      if (parsed.encryptedPayload) {
        let plain: string | null = null;
        if (parsed.storageMode === 'safeStorage' && isSafeStorageReady()) {
          const bridge = getSafeStorageBridge();
          plain = bridge?.decryptString?.(parsed.encryptedPayload) ?? null;
          this.storageMode = 'safeStorage';
        } else if (parsed.storageMode === 'aes-256-gcm' && parsed.iv && parsed.authTag) {
          const decipher = crypto.createDecipheriv(
            'aes-256-gcm',
            deriveLocalFallbackKey(),
            Buffer.from(parsed.iv, 'base64')
          );
          decipher.setAuthTag(Buffer.from(parsed.authTag, 'base64'));
          plain =
            decipher.update(parsed.encryptedPayload, 'base64', 'utf8') + decipher.final('utf8');
          this.storageMode = 'aes-256-gcm';
        }
        if (plain) {
          const decoded = JSON.parse(plain) as DecryptedSiwcTokens;
          if (
            decoded &&
            typeof decoded.accessToken === 'string' &&
            decoded.accessToken.length > 0 &&
            typeof decoded.idToken === 'string' &&
            decoded.idToken.length > 0 &&
            decoded.oidcVerified === true &&
            typeof decoded.clientId === 'string' &&
            decoded.clientId !== DYNAMIC_AGENT_CLIENT_ID
          ) {
            this.tokens = decoded;
            this.persistedClientId = decoded.clientId;
          }
        }
      }
    } catch {
      this.tokens = null;
      this.storageMode = 'none';
    }
  }

  private saveStateEnvelope(): void {
    try {
      fs.mkdirSync(path.dirname(this.authFilePath), { recursive: true });
      const baseRecord: PersistedSiwcFile = {
        extAgentHostId: this.extAgentHostId,
        selectedModelId: this.selectedModelId,
        policyAcknowledged: this.policyAcknowledged,
        clientId:
          this.persistedClientId && this.persistedClientId !== DYNAMIC_AGENT_CLIENT_ID
            ? this.persistedClientId
            : null,
        dynamicRegistrationUsed: this.dynamicRegistrationUsed,
        scopes: this.tokens?.scopes ?? [],
        expiresAt: this.tokens?.expiresAt ?? null,
        updatedAt: new Date().toISOString(),
      };

      if (this.tokens) {
        const serializedTokens = JSON.stringify(this.tokens);
        if (isSafeStorageReady()) {
          const bridge = getSafeStorageBridge();
          baseRecord.storageMode = 'safeStorage';
          baseRecord.encryptedPayload = bridge!.encryptString!(serializedTokens);
          this.storageMode = 'safeStorage';
        } else {
          const iv = crypto.randomBytes(12);
          const cipher = crypto.createCipheriv('aes-256-gcm', deriveLocalFallbackKey(), iv);
          const enc =
            cipher.update(serializedTokens, 'utf8', 'base64') + cipher.final('base64');
          baseRecord.storageMode = 'aes-256-gcm';
          baseRecord.encryptedPayload = enc;
          baseRecord.iv = iv.toString('base64');
          baseRecord.authTag = cipher.getAuthTag().toString('base64');
          this.storageMode = 'aes-256-gcm';
        }
      } else {
        this.storageMode = 'none';
      }

      fs.writeFileSync(this.authFilePath, JSON.stringify(baseRecord, null, 2), { mode: 0o600 });
      hardenDiscoveryFilePermissions(this.authFilePath);
    } catch (err) {
      this.storageMode = this.tokens ? 'memory-only' : 'none';
      this.lastError = `Nie udało się zapisać zaszyfrowanej sesji SIWC: ${err instanceof Error ? err.message : 'błąd zapisu'}`;
    }
  }

  private closePendingSession(): void {
    if (!this.pendingSession) return;
    try {
      this.pendingSession.server.close();
    } catch {
      // ignore close errors
    }
    this.pendingSession = null;
  }

  private hasValidTokenScope(scopes: string[] | undefined): boolean {
    return Boolean(scopes && scopes.includes(CHATGPT_SIWC_REQUIRED_SCOPE));
  }

  private isTokenExpired(tokens: DecryptedSiwcTokens | null): boolean {
    if (!tokens?.expiresAt) return false;
    const expMs = Date.parse(tokens.expiresAt);
    if (!Number.isFinite(expMs)) return false;
    return Date.now() >= expMs - 30_000;
  }

  shouldAutoDiscoverModels(): boolean {
    return Boolean(
      this.tokens &&
        this.tokens.oidcVerified &&
        this.hasValidTokenScope(this.tokens.scopes) &&
        !this.isTokenExpired(this.tokens) &&
        this.modelsFetchedAt === null
    );
  }

  getPublicStatus(): ChatGPTSiwcPublicStatus {
    const now = Date.now();
    if (this.pendingSession && now > this.pendingSession.expiresAtMs) {
      this.closePendingSession();
    }

    let authState: ChatGPTSiwcPublicStatus['authState'] = 'signed-out';
    if (this.pendingSession) {
      authState = 'pending';
    } else if (this.tokens && this.tokens.oidcVerified) {
      authState = this.isTokenExpired(this.tokens) ? 'expired' : 'authenticated';
    }

    const scopes = this.tokens?.scopes ?? [];
    const hasScope = this.hasValidTokenScope(scopes);

    return {
      authState,
      extAgentHostId: this.extAgentHostId,
      clientId: this.persistedClientId,
      dynamicRegistrationUsed: this.dynamicRegistrationUsed,
      scopes,
      hasRequiredTokenScope: hasScope,
      oidcVerified: Boolean(this.tokens?.oidcVerified),
      oidcIssuer: this.tokens?.issuer ?? null,
      usageSettingsUrl: CHATGPT_USAGE_SETTINGS_URL,
      expiresAt: this.tokens?.expiresAt ?? null,
      storageMode: this.storageMode,
      safeStorageAvailable: isSafeStorageReady(),
      models: this.models,
      modelsCatalogStatus: this.modelsCatalogStatus,
      modelsCatalogError: this.modelsCatalogError,
      catalogStructure: this.catalogStructure,
      selectedModelId: this.selectedModelId,
      migratedInvalidModelId: this.migratedInvalidModelId,
      modelsFetchedAt: this.modelsFetchedAt,
      lastInferenceDiagnostic: this.lastInferenceDiagnostic,
      policyAcknowledged: this.policyAcknowledged,
      pendingAuthUrl: this.pendingSession ? this.pendingSession.authorizeUrl : null,
      pendingStateExpiresAt: this.pendingSession
        ? new Date(this.pendingSession.expiresAtMs).toISOString()
        : null,
      lastError: this.lastError,
      quotaState: { ...this.quotaState },
    };
  }

  setSelectedModelId(modelId: string): void {
    const clean = modelId.trim();
    if (!clean) {
      this.selectedModelId = null;
      this.saveStateEnvelope();
      return;
    }
    if (
      this.modelsCatalogStatus === 'ok' &&
      this.models.length > 0 &&
      !this.models.some((m) => m.id === clean)
    ) {
      throw new SiwcClientError(
        400,
        'SIWC_MODEL_NOT_IN_CATALOG',
        `Wybrany model "${clean}" nie znajduje się w aktualnym katalogu /v1/models Twojego konta ChatGPT.`,
        { errorCategory: 'model' }
      );
    }
    this.selectedModelId = clean;
    this.migratedInvalidModelId = null;
    if (this.lastError && /model|katalog/i.test(this.lastError)) {
      this.lastError = null;
    }
    this.saveStateEnvelope();
  }

  setPolicyAcknowledged(acknowledged: boolean): void {
    this.policyAcknowledged = Boolean(acknowledged);
    this.saveStateEnvelope();
  }

  async startAuthFlow(opts?: { openBrowser?: boolean }): Promise<{
    authorizeUrl: string;
    redirectUri: string;
    expiresAt: string;
    browserOpened: boolean;
  }> {
    this.closePendingSession();
    this.lastError = null;

    const envClientId = (process.env.OPENAI_SIWC_CLIENT_ID || '').trim();
    const initialClientId =
      envClientId || this.persistedClientId || DYNAMIC_AGENT_CLIENT_ID;
    const dynamicRegistrationUsed = initialClientId === DYNAMIC_AGENT_CLIENT_ID;

    const codeVerifier = crypto.randomBytes(48).toString('base64url');
    const codeChallenge = crypto
      .createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const state = crypto.randomBytes(24).toString('base64url');
    const nonce = crypto.randomBytes(24).toString('base64url');

    const callbackServer = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        if (reqUrl.pathname !== '/auth/callback') {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Nie znaleziono endpointu zwrotnego OAuth.');
          return;
        }

        const pending = this.pendingSession;
        if (!pending || pending.server !== callbackServer) {
          res.writeHead(410, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body><h2>Sesja logowania wygasła.</h2><p>Wróć do Lumina PhotoClip Pro i rozpocznij logowanie ponownie.</p></body></html>');
          return;
        }

        const returnedState = reqUrl.searchParams.get('state') || '';
        const oauthError = reqUrl.searchParams.get('error');
        const oauthErrorDesc = reqUrl.searchParams.get('error_description');
        const code = (reqUrl.searchParams.get('code') || '').trim();
        const callbackClientId = (reqUrl.searchParams.get('client_id') || '').trim();

        if (!returnedState || !constantTimeStringEqual(returnedState, pending.state)) {
          this.lastError = 'Niezgodny parametr state OAuth (ochrona CSRF).';
          this.closePendingSession();
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body style="font-family:sans-serif;background:#111;color:#eee;padding:32px"><h2>Błąd weryfikacji state OAuth</h2><p>Możesz zamknąć tę kartę i spróbować ponownie w Lumina PhotoClip Pro.</p></body></html>');
          return;
        }

        if (oauthError) {
          this.lastError = `Logowanie ChatGPT nie powiodło się: ${oauthErrorDesc || oauthError}`;
          this.closePendingSession();
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            `<html><body style="font-family:sans-serif;background:#111;color:#eee;padding:32px"><h2>Logowanie przerwane</h2><p>${escapeHtml(oauthErrorDesc || oauthError)}</p><p>Wróć do Lumina PhotoClip Pro.</p></body></html>`
          );
          return;
        }

        if (!code) {
          this.lastError = 'Brak kodu autoryzacyjnego (code) w odpowiedzi OpenAI.';
          this.closePendingSession();
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body><h2>Brak kodu autoryzacji OAuth.</h2></body></html>');
          return;
        }

        // Official SIWC flow: dynamic registration issues client_id in the OAuth callback.
        // Reject missing or dynamic_agent_client placeholder before exchanging the code.
        if (callbackClientId === DYNAMIC_AGENT_CLIENT_ID) {
          this.lastError = 'Callback OAuth zwrócił nieprawidłowy placeholder dynamic_agent_client zamiast wydanego client_id.';
          this.closePendingSession();
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body style="font-family:sans-serif;background:#180e11;color:#fecaca;padding:32px"><h2>Błąd rejestracji klienta OAuth</h2><p>Otrzymano niepoprawny identyfikator klienta (dynamic_agent_client).</p></body></html>');
          return;
        }

        let issuedClientId = '';
        if (callbackClientId) {
          issuedClientId = callbackClientId;
        } else if (!pending.dynamicRegistrationUsed && pending.clientIdUsed !== DYNAMIC_AGENT_CLIENT_ID) {
          issuedClientId = pending.clientIdUsed;
        } else {
          this.lastError = 'Callback OAuth po rejestracji dynamicznej nie zawiera wydanego identyfikatora client_id.';
          this.closePendingSession();
          res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end('<html><body style="font-family:sans-serif;background:#180e11;color:#fecaca;padding:32px"><h2>Brak wydanego client_id w callbacku OAuth</h2><p>Rejestracja dynamiczna nie zwróciła wydanego identyfikatora aplikacji.</p></body></html>');
          return;
        }

        // Persist the issued client_id BEFORE code exchange so registration survives code expiration.
        this.persistedClientId = issuedClientId;
        this.dynamicRegistrationUsed = pending.dynamicRegistrationUsed;
        this.saveStateEnvelope();

        await this.exchangeAuthorizationCode({
          code,
          codeVerifier: pending.codeVerifier,
          redirectUri: pending.redirectUri,
          issuedClientId,
          expectedNonce: pending.nonce,
        });

        this.closePendingSession();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<html><body style="font-family:system-ui,sans-serif;background:#0b1220;color:#e2e8f0;padding:36px;max-width:560px;margin:auto"><h2>Zalogowano przez Sign in with ChatGPT</h2><p>Autoryzacja OIDC została zweryfikowana i bezpiecznie zapisana w Lumina PhotoClip Pro.</p><p>Możesz teraz zamknąć to okno i wrócić do aplikacji.</p></body></html>'
        );
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Błąd wymiany kodu OAuth na token.';
        this.lastError = msg;
        this.closePendingSession();
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
          res.end(
            `<html><body style="font-family:sans-serif;background:#180e11;color:#fecaca;padding:32px"><h2>Błąd autoryzacji ChatGPT</h2><p>${escapeHtml(msg)}</p></body></html>`
          );
        }
      }
    });

    await new Promise<void>((resolve, reject) => {
      callbackServer.once('error', reject);
      callbackServer.listen(this.callbackPort, '127.0.0.1', () => {
        callbackServer.removeListener('error', reject);
        resolve();
      });
    });

    const addr = callbackServer.address();
    const port = typeof addr === 'object' && addr ? addr.port : this.callbackPort;
    const redirectUri = `http://127.0.0.1:${port}/auth/callback`;

    const authUrl = new URL(this.authorizeEndpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', initialClientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('scope', CHATGPT_SIWC_SCOPES.join(' '));
    authUrl.searchParams.set('resource', this.resourceUri);
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('nonce', nonce);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('ext_agent_host_id', this.extAgentHostId);
    if (dynamicRegistrationUsed) {
      authUrl.searchParams.set('agent_name_hint', 'Lumina PhotoClip Pro');
    }

    const expiresAtMs = Date.now() + AUTH_FLOW_TTL_MS;
    this.pendingSession = {
      state,
      nonce,
      codeVerifier,
      redirectUri,
      clientIdUsed: initialClientId,
      dynamicRegistrationUsed,
      authorizeUrl: authUrl.toString(),
      expiresAtMs,
      server: callbackServer,
    };

    let browserOpened = false;
    if (opts?.openBrowser !== false) {
      try {
        if (this.openBrowserImpl) {
          browserOpened = await this.openBrowserImpl(authUrl.toString());
        } else {
          const bridge = getDesktopOpenExternalBridge();
          if (bridge?.openExternal) {
            browserOpened = Boolean(await bridge.openExternal(authUrl.toString()));
          }
        }
      } catch {
        browserOpened = false;
      }
    }

    return {
      authorizeUrl: authUrl.toString(),
      redirectUri,
      expiresAt: new Date(expiresAtMs).toISOString(),
      browserOpened,
    };
  }

  private async fetchJwksKeys(forceRefresh = false): Promise<JwkEntry[]> {
    const now = Date.now();
    if (!forceRefresh && this.jwksCache && now - this.jwksCache.fetchedAtMs < JWKS_CACHE_TTL_MS) {
      return this.jwksCache.keys;
    }

    const resp = await this.fetchImpl(this.jwksEndpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    if (!resp.ok) {
      throw new SiwcClientError(
        502,
        'SIWC_JWKS_FETCH_FAILED',
        `Nie udało się pobrać kluczy publicznych OIDC (JWKS HTTP ${resp.status}).`
      );
    }
    const data = (await resp.json().catch(() => null)) as { keys?: unknown } | null;
    if (!data || !Array.isArray(data.keys)) {
      throw new SiwcClientError(
        502,
        'SIWC_INVALID_JWKS',
        'Dokument JWKS OpenAI ma nieprawidłowy format.'
      );
    }
    const keys = data.keys.filter((k): k is JwkEntry => Boolean(k && typeof k === 'object'));
    this.jwksCache = { keys, fetchedAtMs: now };
    return keys;
  }

  async verifyOidcIdToken(params: {
    idToken: string;
    expectedAudience: string;
    expectedNonce?: string;
    requireNonce: boolean;
  }): Promise<VerifiedIdTokenClaims> {
    const parts = String(params.idToken || '').trim().split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
      throw new SiwcClientError(
        401,
        'SIWC_MALFORMED_ID_TOKEN',
        'Token tożsamości OIDC (id_token) nie jest poprawnym JWT.'
      );
    }

    const [headerB64, payloadB64, sigB64] = parts;
    const header = decodeBase64UrlJson<{ alg?: unknown; kid?: unknown; typ?: unknown }>(
      headerB64,
      'header'
    );
    const payload = decodeBase64UrlJson<{
      iss?: unknown;
      sub?: unknown;
      aud?: unknown;
      azp?: unknown;
      exp?: unknown;
      nbf?: unknown;
      nonce?: unknown;
    }>(payloadB64, 'payload');

    const alg = typeof header.alg === 'string' ? header.alg : '';
    const kid = typeof header.kid === 'string' ? header.kid.trim() : '';

    const algSpec: Record<
      string,
      { hash: string; rsaPss?: boolean; ecdsa?: boolean }
    > = {
      RS256: { hash: 'RSA-SHA256' },
      RS384: { hash: 'RSA-SHA384' },
      RS512: { hash: 'RSA-SHA512' },
      PS256: { hash: 'RSA-SHA256', rsaPss: true },
      PS384: { hash: 'RSA-SHA384', rsaPss: true },
      PS512: { hash: 'RSA-SHA512', rsaPss: true },
      ES256: { hash: 'SHA256', ecdsa: true },
      ES384: { hash: 'SHA384', ecdsa: true },
      ES512: { hash: 'SHA512', ecdsa: true },
    };

    const spec = algSpec[alg];
    if (!spec || !kid) {
      throw new SiwcClientError(
        401,
        'SIWC_UNSUPPORTED_JWT_ALG',
        'Token id_token używa nieobsługiwanego algorytmu podpisu lub brakuje kid.'
      );
    }

    let keys = await this.fetchJwksKeys(false);
    let jwk = keys.find((k) => k.kid === kid && (!k.use || k.use === 'sig'));
    if (!jwk) {
      keys = await this.fetchJwksKeys(true);
      jwk = keys.find((k) => k.kid === kid && (!k.use || k.use === 'sig'));
    }
    if (!jwk) {
      throw new SiwcClientError(
        401,
        'SIWC_JWKS_KEY_NOT_FOUND',
        `Nie znaleziono klucza publicznego JWKS dla kid=${kid}.`
      );
    }
    if (typeof jwk.alg === 'string' && jwk.alg !== alg) {
      throw new SiwcClientError(
        401,
        'SIWC_INVALID_ID_TOKEN_SIGNATURE',
        'Algorytm klucza JWKS nie zgadza się z nagłówkiem id_token.'
      );
    }

    let sigOk = false;
    try {
      const publicKey = crypto.createPublicKey({
        key: jwk as crypto.JsonWebKey,
        format: 'jwk',
      });
      const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, 'utf8');
      const signature = Buffer.from(sigB64, 'base64url');
      if (spec.rsaPss) {
        sigOk = crypto.verify(
          spec.hash,
          signingInput,
          {
            key: publicKey,
            padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
            saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST,
          },
          signature
        );
      } else if (spec.ecdsa) {
        sigOk = crypto.verify(
          spec.hash,
          signingInput,
          { key: publicKey, dsaEncoding: 'ieee-p1363' },
          signature
        );
      } else {
        sigOk = crypto.verify(spec.hash, signingInput, publicKey, signature);
      }
    } catch {
      sigOk = false;
    }

    if (!sigOk) {
      throw new SiwcClientError(
        401,
        'SIWC_INVALID_ID_TOKEN_SIGNATURE',
        'Weryfikacja kryptograficznego podpisu OIDC id_token (JWKS) nie powiodła się.'
      );
    }

    const issuer =
      typeof payload.iss === 'string' ? payload.iss.trim().replace(/\/+$/, '') : '';
    if (!issuer || issuer !== this.expectedIssuer) {
      throw new SiwcClientError(
        401,
        'SIWC_INVALID_ID_TOKEN_ISSUER',
        `Nieprawidłowy wystawca (issuer) id_token: otrzymano "${issuer || 'brak'}", oczekiwano "${this.expectedIssuer}".`
      );
    }

    const audRaw = payload.aud;
    let audMatch = false;
    if (typeof audRaw === 'string') {
      audMatch = audRaw === params.expectedAudience;
    } else if (Array.isArray(audRaw)) {
      const strings = audRaw.filter((a): a is string => typeof a === 'string');
      audMatch = strings.includes(params.expectedAudience);
      if (audMatch && strings.length > 1 && payload.azp !== undefined) {
        audMatch = payload.azp === params.expectedAudience;
      }
    }
    if (!audMatch) {
      throw new SiwcClientError(
        401,
        'SIWC_INVALID_ID_TOKEN_AUDIENCE',
        'Pole audience (aud) w id_token nie odpowiada wydanemu client_id aplikacji.'
      );
    }

    if (params.requireNonce) {
      const tokenNonce = typeof payload.nonce === 'string' ? payload.nonce : '';
      if (
        !params.expectedNonce ||
        !tokenNonce ||
        !constantTimeStringEqual(tokenNonce, params.expectedNonce)
      ) {
        throw new SiwcClientError(
          401,
          'SIWC_INVALID_ID_TOKEN_NONCE',
          'Weryfikacja parametru nonce OIDC w id_token nie powiodła się.'
        );
      }
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) {
      throw new SiwcClientError(
        401,
        'SIWC_ID_TOKEN_EXPIRED',
        'Token id_token nie zawiera poprawnej daty wygaśnięcia (exp).'
      );
    }
    if (nowSec >= payload.exp + JWT_CLOCK_SKEW_SEC) {
      throw new SiwcClientError(
        401,
        'SIWC_ID_TOKEN_EXPIRED',
        'Token tożsamości OIDC (id_token) wygasł.'
      );
    }
    if (
      typeof payload.nbf === 'number' &&
      Number.isFinite(payload.nbf) &&
      nowSec + JWT_CLOCK_SKEW_SEC < payload.nbf
    ) {
      throw new SiwcClientError(
        401,
        'SIWC_ID_TOKEN_NOT_YET_VALID',
        'Token tożsamości OIDC (id_token) nie jest jeszcze ważny (nbf).'
      );
    }

    const subject = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!subject) {
      throw new SiwcClientError(
        401,
        'SIWC_INVALID_ID_TOKEN_SUBJECT',
        'Token OIDC id_token nie zawiera identyfikatora podmiotu (sub).'
      );
    }

    return {
      issuer,
      subject,
      audience: audRaw as string | string[],
      expiresAtSec: payload.exp,
      nonce: typeof payload.nonce === 'string' ? payload.nonce : null,
    };
  }

  async exchangeAuthorizationCode(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    issuedClientId: string;
    expectedNonce: string;
  }): Promise<void> {
    if (!params.issuedClientId || params.issuedClientId === DYNAMIC_AGENT_CLIENT_ID) {
      throw new SiwcClientError(
        400,
        'SIWC_DYNAMIC_CLIENT_ID_FORBIDDEN_AT_TOKEN',
        'Wymiana kodu autoryzacyjnego z identyfikatorem dynamic_agent_client jest niedozwolona — użyj wydanego client_id.'
      );
    }

    const body = new URLSearchParams();
    body.set('grant_type', 'authorization_code');
    body.set('client_id', params.issuedClientId);
    body.set('code', params.code);
    body.set('code_verifier', params.codeVerifier);
    body.set('redirect_uri', params.redirectUri);
    body.set('resource', this.resourceUri);

    const resp = await this.fetchImpl(this.tokenEndpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: body.toString(),
    });

    const text = await resp.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = {};
    }

    if (!resp.ok) {
      const errCode = typeof json.error === 'string' ? json.error : '';
      const errMsg =
        typeof json.error_description === 'string'
          ? json.error_description
          : errCode || `HTTP ${resp.status}`;
      const status = resp.status === 400 || resp.status === 401 || resp.status === 403 ? resp.status : 502;
      throw new SiwcClientError(
        status,
        errCode === 'invalid_grant' ? 'SIWC_AUTH_CODE_EXPIRED' : 'SIWC_TOKEN_EXCHANGE_FAILED',
        `Nie udało się wymienić kodu OAuth ChatGPT na token: ${redactSiwcSecrets(errMsg, [])}`
      );
    }

    const accessToken =
      typeof json.access_token === 'string' ? json.access_token.trim() : '';
    const refreshToken =
      typeof json.refresh_token === 'string' && json.refresh_token.trim()
        ? json.refresh_token.trim()
        : null;
    const idToken =
      typeof json.id_token === 'string' && json.id_token.trim()
        ? json.id_token.trim()
        : '';

    if (!accessToken) {
      throw new SiwcClientError(
        502,
        'SIWC_MISSING_ACCESS_TOKEN',
        'Serwer OAuth nie zwrócił poprawnego access_token.'
      );
    }

    if (!idToken) {
      throw new SiwcClientError(
        401,
        'SIWC_MISSING_ID_TOKEN',
        'Serwer OAuth nie zwrócił tokenu tożsamości OIDC (id_token) — sama obecność access_token nie wystarcza.'
      );
    }

    // Verify OIDC id_token cryptographically against JWKS, issuer, issued client_id audience, nonce, and exp
    const verifiedClaims = await this.verifyOidcIdToken({
      idToken,
      expectedAudience: params.issuedClientId,
      expectedNonce: params.expectedNonce,
      requireNonce: true,
    });

    // Do NOT expect token response to return client_id; use validated issued client_id from callback
    const scopeStr = typeof json.scope === 'string' ? json.scope.trim() : '';
    const scopes = scopeStr
      ? scopeStr
          .split(/\s+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : tryExtractJwtScopes(accessToken);

    const expiresInSec =
      typeof json.expires_in === 'number' && Number.isFinite(json.expires_in)
        ? json.expires_in
        : null;
    const expiresAt =
      expiresInSec !== null
        ? new Date(Date.now() + Math.max(60, expiresInSec) * 1000).toISOString()
        : null;

    this.persistedClientId = params.issuedClientId;
    this.tokens = {
      accessToken,
      refreshToken,
      idToken,
      clientId: params.issuedClientId,
      scopes,
      expiresAt,
      oidcVerified: true,
      issuer: verifiedClaims.issuer,
      subject: verifiedClaims.subject,
    };

    if (!this.hasValidTokenScope(scopes)) {
      this.lastError =
        `Brak wymaganego zakresu ${CHATGPT_SIWC_REQUIRED_SCOPE} w tokenie ChatGPT — korzystanie z ChatGPT plan usage jest zablokowane.`;
    } else {
      this.lastError = null;
    }

    this.quotaState = {
      ...this.quotaState,
      exhausted: false,
      retryAfterSeconds: null,
      resetAt: null,
    };

    this.saveStateEnvelope();

    // Best-effort initial model discovery right after login
    if (this.hasValidTokenScope(scopes)) {
      await this.fetchModels().catch(() => {});
    }
  }

  async refreshAccessTokenIfNeeded(forceRefresh = false): Promise<DecryptedSiwcTokens> {
    if (!this.tokens || !this.tokens.oidcVerified) {
      throw new SiwcClientError(
        401,
        'SIWC_NOT_AUTHENTICATED',
        'Nie zalogowano przez Sign in with ChatGPT lub brak zweryfikowanego podpisu OIDC.'
      );
    }

    if (!forceRefresh && !this.isTokenExpired(this.tokens)) {
      return this.tokens;
    }

    if (!this.tokens.refreshToken) {
      throw new SiwcClientError(
        401,
        'SIWC_SESSION_EXPIRED',
        'Sesja ChatGPT wygasła i brak tokenu odświeżania. Zaloguj się ponownie przez ChatGPT.'
      );
    }

    if (this.tokens.clientId === DYNAMIC_AGENT_CLIENT_ID) {
      throw new SiwcClientError(
        400,
        'SIWC_DYNAMIC_CLIENT_ID_FORBIDDEN_AT_TOKEN',
        'Odświeżanie tokenu z placeholderem dynamic_agent_client jest niedozwolone.'
      );
    }

    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    const activeTokens = this.tokens;
    this.refreshPromise = (async () => {
      const body = new URLSearchParams();
      body.set('grant_type', 'refresh_token');
      body.set('client_id', activeTokens.clientId);
      body.set('refresh_token', activeTokens.refreshToken!);
      body.set('resource', this.resourceUri);

      const resp = await this.fetchImpl(this.tokenEndpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: body.toString(),
      });

      const text = await resp.text();
      let json: Record<string, unknown> = {};
      try {
        json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      } catch {
        json = {};
      }

      if (!resp.ok || typeof json.access_token !== 'string' || !json.access_token.trim()) {
        this.lastError = 'Nie udało się odświeżyć sesji ChatGPT — wymagane ponowne logowanie.';
        if (resp.status === 400 || resp.status === 401) {
          this.tokens = null;
          this.saveStateEnvelope();
        }
        throw new SiwcClientError(
          401,
          'SIWC_REFRESH_FAILED',
          'Sesja ChatGPT wygasła i nie udało się jej odświeżyć. Zaloguj się ponownie przez ChatGPT.'
        );
      }

      let nextIdToken = activeTokens.idToken;
      let nextIssuer = activeTokens.issuer;
      let nextSubject = activeTokens.subject;
      if (typeof json.id_token === 'string' && json.id_token.trim()) {
        const rotatedIdToken = json.id_token.trim();
        const verified = await this.verifyOidcIdToken({
          idToken: rotatedIdToken,
          expectedAudience: activeTokens.clientId,
          requireNonce: false,
        });
        nextIdToken = rotatedIdToken;
        nextIssuer = verified.issuer;
        nextSubject = verified.subject;
      }

      const scopeStr = typeof json.scope === 'string' ? json.scope.trim() : '';
      const nextScopes = scopeStr
        ? scopeStr
            .split(/\s+/)
            .map((s) => s.trim())
            .filter(Boolean)
        : activeTokens.scopes;
      const expiresInSec =
        typeof json.expires_in === 'number' && Number.isFinite(json.expires_in)
          ? json.expires_in
          : null;

      this.tokens = {
        accessToken: json.access_token.trim(),
        refreshToken:
          typeof json.refresh_token === 'string' && json.refresh_token.trim()
            ? json.refresh_token.trim()
            : activeTokens.refreshToken,
        idToken: nextIdToken,
        clientId: activeTokens.clientId,
        scopes: nextScopes,
        expiresAt:
          expiresInSec !== null
            ? new Date(Date.now() + Math.max(60, expiresInSec) * 1000).toISOString()
            : activeTokens.expiresAt,
        oidcVerified: true,
        issuer: nextIssuer,
        subject: nextSubject,
      };
      this.lastError = null;
      this.saveStateEnvelope();
      return this.tokens;
    })().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private applyParsedCatalog(parsed: ParsedModelCatalogResult, fetchedAt: string): AIProviderModelInfo[] {
    this.modelsFetchedAt = fetchedAt;
    this.modelsCatalogStatus = parsed.status;
    this.modelsCatalogError = parsed.error;
    this.catalogStructure = parsed.structure;
    this.models = parsed.models;

    if (parsed.status !== 'ok') {
      if (this.selectedModelId) {
        this.migratedInvalidModelId = this.selectedModelId;
        this.selectedModelId = null;
        this.saveStateEnvelope();
      }
      this.lastError = parsed.error;
      return [];
    }

    // Check saved selectedModelId against actual account catalog:
    // if missing, invalidate it and prompt the user to pick from the current list (never force a fallback model).
    if (this.selectedModelId && !parsed.models.some((m) => m.id === this.selectedModelId)) {
      this.migratedInvalidModelId = this.selectedModelId;
      this.selectedModelId = null;
      this.saveStateEnvelope();
    }

    if (this.lastError && /model|katalog/i.test(this.lastError)) {
      this.lastError = null;
    }

    return this.models;
  }

  async fetchModels(): Promise<AIProviderModelInfo[]> {
    const tokens = await this.refreshAccessTokenIfNeeded(false);
    const callModels = (accessToken: string) =>
      this.fetchImpl(this.modelsEndpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });

    let resp = await callModels(tokens.accessToken);
    if (resp.status === 401 && tokens.refreshToken) {
      const refreshed = await this.refreshAccessTokenIfNeeded(true);
      resp = await callModels(refreshed.accessToken);
    }

    const requestId =
      resp.headers.get('x-request-id') || resp.headers.get('request-id') || null;
    const fetchedAt = new Date().toISOString();

    if (!resp.ok) {
      const errMsg = `Nie udało się pobrać katalogu modeli ChatGPT z /v1/models (HTTP ${resp.status}).`;
      this.models = [];
      this.modelsFetchedAt = fetchedAt;
      this.modelsCatalogStatus = 'error';
      this.modelsCatalogError = errMsg;
      this.lastError = errMsg;
      throw new SiwcClientError(resp.status === 401 ? 401 : 502, 'SIWC_MODELS_FETCH_FAILED', errMsg, {
        errorCategory: resp.status === 401 || resp.status === 403 ? 'auth' : 'catalog',
        requestId,
      });
    }

    let rawData: unknown;
    try {
      rawData = await resp.json();
    } catch {
      const invalidParsed = parseSiwcModelCatalog(null, fetchedAt);
      this.applyParsedCatalog(invalidParsed, fetchedAt);
      return [];
    }

    const parsed = parseSiwcModelCatalog(rawData, fetchedAt);
    return this.applyParsedCatalog(parsed, fetchedAt);
  }

  private resolveValidatedModelForInference(explicitModelId?: string): string {
    if (this.modelsCatalogStatus !== 'ok' || this.models.length === 0) {
      throw new SiwcClientError(
        400,
        this.modelsCatalogStatus === 'invalid'
          ? 'SIWC_MODELS_CATALOG_INVALID'
          : this.modelsCatalogStatus === 'empty'
            ? 'SIWC_MODELS_CATALOG_EMPTY'
            : 'SIWC_MODELS_CATALOG_NOT_READY',
        this.modelsCatalogError ||
          'Brak prawidłowego katalogu modeli konta ChatGPT (/v1/models). Odśwież katalog przed uruchomieniem inferencji.',
        { errorCategory: 'catalog' }
      );
    }

    const chosen = (explicitModelId ?? this.selectedModelId ?? '').trim();
    if (!chosen) {
      throw new SiwcClientError(
        400,
        'SIWC_MODEL_NOT_SELECTED',
        this.migratedInvalidModelId
          ? `Poprzedni zapisany model "${this.migratedInvalidModelId}" nie jest dostępny w katalogu konta i został unieważniony. Wybierz model z aktualnej listy /v1/models.`
          : 'Nie wybrano modelu ChatGPT z aktualnego katalogu konta (/v1/models). Wybierz model z listy.',
        { errorCategory: 'catalog' }
      );
    }

    if (!this.models.some((m) => m.id === chosen)) {
      if (chosen === this.selectedModelId) {
        this.migratedInvalidModelId = chosen;
        this.selectedModelId = null;
        this.saveStateEnvelope();
      }
      throw new SiwcClientError(
        400,
        'SIWC_MODEL_NOT_IN_CATALOG',
        `Model "${chosen}" nie występuje w katalogu Twojego konta ChatGPT (visibility="list"). Wybierz obsługiwany model z listy.`,
        { errorCategory: 'model' }
      );
    }

    return chosen;
  }

  private classifyUpstreamResponseError(params: {
    httpStatus: number;
    errBodyText: string;
    upstreamCode: string | null;
    upstreamParam: string | null;
    upstreamMessage: string;
    requestId: string | null;
    retryAfterSeconds: number | null;
    tokens: DecryptedSiwcTokens;
  }): SiwcClientError {
    const code = (params.upstreamCode || '').trim();
    const param = (params.upstreamParam || '').trim();
    const safeUpstreamMsg = redactSiwcSecrets(
      params.upstreamMessage.slice(0, 300),
      [params.tokens.accessToken, params.tokens.refreshToken, params.tokens.idToken]
    );

    // 1. Quota / Usage limit errors
    if (
      params.httpStatus === 429 ||
      params.httpStatus === 402 ||
      code === 'subscription_sharing_usage_limit_exceeded' ||
      code === 'insufficient_quota' ||
      code === 'rate_limit_exceeded' ||
      (params.httpStatus === 403 && /quota|usage_limit|insufficient|rate_limit|billing/i.test(params.errBodyText))
    ) {
      this.quotaState = {
        exposed: true,
        exhausted: true,
        remainingRequests: 0,
        resetAt: params.retryAfterSeconds
          ? new Date(Date.now() + params.retryAfterSeconds * 1000).toISOString()
          : null,
        retryAfterSeconds: params.retryAfterSeconds,
        note: 'Wyczerpano limit planu ChatGPT — Lumina nie wykonuje automatycznego przejścia na płatne API.',
      };
      return new SiwcClientError(
        429,
        'CHATGPT_QUOTA_EXHAUSTED',
        `Wyczerpano limit użycia w planie ChatGPT (${code || `HTTP ${params.httpStatus}`}). Brak automatycznego przejścia na płatne API lub inne modele — możesz ręcznie przełączyć dostawcę lub sprawdzić ${CHATGPT_USAGE_SETTINGS_URL}.`,
        {
          retryAfterSeconds: params.retryAfterSeconds,
          quotaExhausted: true,
          errorCategory: 'quota_limit',
          requestId: params.requestId,
          upstreamErrorCode: code || `http_${params.httpStatus}`,
        }
      );
    }

    // 2. Model errors (HTTP 400 model_not_found / unsupported model) — NEVER retry with another model!
    if (
      code === 'model_not_found' ||
      (code === 'subscription_sharing_unsupported_capability' && param === 'model') ||
      (params.httpStatus === 400 && /model.*not supported|does not exist|model_not_found/i.test(safeUpstreamMsg))
    ) {
      return new SiwcClientError(
        400,
        'CHATGPT_MODEL_NOT_SUPPORTED',
        `Wybrany model nie jest obsługiwany przez konto ChatGPT (${code || 'model_not_found'}): ${safeUpstreamMsg}. Lumina nie przełącza automatycznie na inny model — wybierz inny model z katalogu konta.`,
        {
          errorCategory: 'model',
          requestId: params.requestId,
          upstreamErrorCode: code || 'model_not_found',
        }
      );
    }

    // 3. Auth / Account permission errors
    if (
      params.httpStatus === 401 ||
      code === 'subscription_sharing_invalid_user' ||
      code === 'subscription_sharing_user_not_eligible' ||
      code === 'chatpass_v2_scope_not_authorized' ||
      code === 'chatpass_v2_invalid_authorization_context' ||
      params.httpStatus === 403
    ) {
      return new SiwcClientError(
        params.httpStatus === 401 ? 401 : 403,
        'CHATGPT_AUTH_OR_POLICY_ERROR',
        `Błąd autoryzacji lub uprawnień konta ChatGPT (${code || `HTTP ${params.httpStatus}`}): ${safeUpstreamMsg}`,
        {
          errorCategory: 'auth',
          requestId: params.requestId,
          upstreamErrorCode: code || `http_${params.httpStatus}`,
        }
      );
    }

    // 4. Request parameter errors (HTTP 400 / 422 other than model_not_found)
    if (
      params.httpStatus === 400 ||
      params.httpStatus === 422 ||
      code === 'subscription_sharing_unsupported_capability' ||
      code === 'invalid_request_error'
    ) {
      return new SiwcClientError(
        400,
        'CHATGPT_REQUEST_PARAMS_ERROR',
        `Błąd parametrów żądania Responses API (${code || `HTTP ${params.httpStatus}`}${param ? `, pole: ${param}` : ''}): ${safeUpstreamMsg}`,
        {
          errorCategory: 'request_params',
          requestId: params.requestId,
          upstreamErrorCode: code || `http_${params.httpStatus}`,
        }
      );
    }

    return new SiwcClientError(
      502,
      'CHATGPT_RESPONSES_FAILED',
      `Błąd inferencji ChatGPT (HTTP ${params.httpStatus}${code ? `, ${code}` : ''}): ${safeUpstreamMsg}`,
      {
        errorCategory: 'network_stream',
        requestId: params.requestId,
        upstreamErrorCode: code || `http_${params.httpStatus}`,
      }
    );
  }

  private buildAvailableCatalogListForReport(): Array<{
    slug: string;
    display_name: string;
    visibility: string;
  }> {
    return this.models.map((m) => ({
      slug: m.id,
      display_name: m.displayName || m.label,
      visibility: m.visibility || 'list',
    }));
  }

  private async executeResponsesStream(params: {
    payload: Record<string, unknown>;
    tokens: DecryptedSiwcTokens;
    signal?: AbortSignal;
  }): Promise<{
    rawText: string;
    inferenceMs: number;
    httpStatus: number;
    requestId: string | null;
    responseCompletedReceived: boolean;
  }> {
    const requestFieldNames = Object.keys(params.payload);
    let activeTokens = params.tokens;

    const callResponses = async (accessToken: string) =>
      this.fetchImpl(this.responsesEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        },
        body: JSON.stringify(params.payload),
        signal: params.signal,
      });

    const inferStart = Date.now();
    let resp = await callResponses(activeTokens.accessToken);
    if (resp.status === 401 && activeTokens.refreshToken) {
      activeTokens = await this.refreshAccessTokenIfNeeded(true);
      resp = await callResponses(activeTokens.accessToken);
    }

    const headerRequestId =
      resp.headers.get('x-request-id') || resp.headers.get('request-id') || null;

    if (!resp.ok) {
      const errBodyText = await resp.text().catch(() => '');
      const retryHeader = resp.headers.get('retry-after');
      const retrySec = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : null;
      let parsedErr: Record<string, unknown> | null = null;
      try {
        parsedErr = errBodyText ? (JSON.parse(errBodyText) as Record<string, unknown>) : null;
      } catch {
        parsedErr = null;
      }
      const nestedErr =
        parsedErr?.error && typeof parsedErr.error === 'object'
          ? (parsedErr.error as Record<string, unknown>)
          : null;
      const upstreamCode =
        typeof nestedErr?.code === 'string'
          ? nestedErr.code
          : typeof parsedErr?.error === 'string'
            ? parsedErr.error
            : null;
      const upstreamParam = typeof nestedErr?.param === 'string' ? nestedErr.param : null;
      const upstreamMessage =
        typeof nestedErr?.message === 'string'
          ? nestedErr.message
          : typeof parsedErr?.detail === 'string'
            ? parsedErr.detail
            : errBodyText || `HTTP ${resp.status}`;

      throw this.classifyUpstreamResponseError({
        httpStatus: resp.status,
        errBodyText,
        upstreamCode,
        upstreamParam,
        upstreamMessage,
        requestId: headerRequestId,
        retryAfterSeconds: retrySec,
        tokens: activeTokens,
      });
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    let streamResult: {
      rawText: string;
      responseCompletedReceived: boolean;
      responseId: string | null;
    };

    try {
      if (resp.body && (contentType.includes('text/event-stream') || !contentType)) {
        streamResult = await this.consumeSseResponsesStream(resp.body, activeTokens, params.signal);
      } else if (contentType.includes('text/event-stream') || !contentType) {
        const rawBodyText = await resp.text();
        streamResult = this.parseSseTextBuffer(rawBodyText, activeTokens);
      } else {
        const rawBodyText = await resp.text();
        if (rawBodyText.trimStart().startsWith('event:') || rawBodyText.includes('\ndata:')) {
          streamResult = this.parseSseTextBuffer(rawBodyText, activeTokens);
        } else {
          const parsedObj = JSON.parse(rawBodyText) as Record<string, unknown>;
          const statusStr = typeof parsedObj.status === 'string' ? parsedObj.status : '';
          streamResult = {
            rawText: this.extractOutputTextFromResponseObject(parsedObj),
            responseCompletedReceived: statusStr === 'completed' || !statusStr,
            responseId: typeof parsedObj.id === 'string' ? parsedObj.id : null,
          };
        }
      }
    } catch (err) {
      if (err instanceof SiwcClientError) {
        if (!err.requestId && headerRequestId) {
          throw new SiwcClientError(err.httpStatus, err.code, err.message, {
            retryAfterSeconds: err.retryAfterSeconds,
            quotaExhausted: err.quotaExhausted,
            zodErrors: err.zodErrors,
            errorCategory: err.errorCategory,
            requestId: headerRequestId,
            upstreamErrorCode: err.upstreamErrorCode,
          });
        }
        throw err;
      }
      throw new SiwcClientError(
        502,
        'CHATGPT_STREAM_ERROR',
        `Błąd odczytu odpowiedzi Responses API (${requestFieldNames.join(',')}): ${
          err instanceof Error ? err.message : 'nieznany błąd strumienia'
        }`,
        { errorCategory: 'network_stream', requestId: headerRequestId }
      );
    }

    if (!streamResult.responseCompletedReceived) {
      throw new SiwcClientError(
        502,
        'CHATGPT_STREAM_NO_COMPLETED',
        'Strumień Responses API zakończył się przed otrzymaniem zdarzenia response.completed.',
        {
          errorCategory: 'network_stream',
          requestId: headerRequestId || streamResult.responseId,
          upstreamErrorCode: 'stream_no_completed',
        }
      );
    }

    const inferenceMs = Date.now() - inferStart;
    this.quotaState = {
      ...this.quotaState,
      exhausted: false,
      retryAfterSeconds: null,
      resetAt: null,
    };

    return {
      rawText: streamResult.rawText,
      inferenceMs,
      httpStatus: resp.status,
      requestId: headerRequestId || streamResult.responseId,
      responseCompletedReceived: true,
    };
  }

  /**
   * Independent two-stage SIWC diagnostic test (Zadanie 4 & 5):
   * 1) Validates auth + /v1/models catalog (never uses hardcoded fallback models)
   * 2) Runs minimal text inference ("Odpowiedz dokładnie: LUMINA_OK") confirming response.completed
   * 3) ONLY if Stage 1 succeeds, runs a lightweight structured photography plan check + parseStrictInterpretJson
   * Never invokes PlanExecutor, never sends images, never mutates any project or Undo history.
   */
  async runConnectionAndInferenceTest(opts?: {
    modelId?: string;
    signal?: AbortSignal;
  }): Promise<SiwcInferenceDiagnosticReport> {
    const timestamp = new Date().toISOString();

    let tokens: DecryptedSiwcTokens;
    try {
      tokens = await this.refreshAccessTokenIfNeeded(false);
      if (!this.hasValidTokenScope(tokens.scopes)) {
        throw new SiwcClientError(
          403,
          'SIWC_MISSING_REQUIRED_SCOPE',
          `Token sesji ChatGPT nie zawiera wymaganego zakresu "${CHATGPT_SIWC_REQUIRED_SCOPE}".`,
          { errorCategory: 'auth' }
        );
      }
    } catch (err) {
      const siwcErr =
        err instanceof SiwcClientError
          ? err
          : new SiwcClientError(401, 'SIWC_NOT_AUTHENTICATED', String(err), { errorCategory: 'auth' });
      const report: SiwcInferenceDiagnosticReport = {
        timestamp,
        operation: 'connection-test',
        ok: false,
        selectedModel: this.selectedModelId,
        httpStatus: siwcErr.httpStatus,
        errorCategory: siwcErr.errorCategory ?? 'auth',
        errorCode: siwcErr.upstreamErrorCode || siwcErr.code,
        errorMessage: siwcErr.message,
        requestId: siwcErr.requestId ?? null,
        requestFieldNames: [],
        responseCompletedReceived: false,
        inferenceMs: 0,
        catalogStatus: this.modelsCatalogStatus,
        catalogStructure: this.catalogStructure,
        availableModels: this.buildAvailableCatalogListForReport(),
        minimalInferenceStage: null,
        structuredPlanStage: null,
      };
      this.lastInferenceDiagnostic = report;
      return report;
    }

    // Ensure real catalog from /v1/models is fetched and validated
    try {
      await this.fetchModels();
    } catch (err) {
      const siwcErr =
        err instanceof SiwcClientError
          ? err
          : new SiwcClientError(502, 'SIWC_MODELS_FETCH_FAILED', String(err), { errorCategory: 'catalog' });
      const report: SiwcInferenceDiagnosticReport = {
        timestamp,
        operation: 'connection-test',
        ok: false,
        selectedModel: this.selectedModelId,
        httpStatus: siwcErr.httpStatus,
        errorCategory: siwcErr.errorCategory ?? 'catalog',
        errorCode: siwcErr.upstreamErrorCode || siwcErr.code,
        errorMessage: siwcErr.message,
        requestId: siwcErr.requestId ?? null,
        requestFieldNames: [],
        responseCompletedReceived: false,
        inferenceMs: 0,
        catalogStatus: this.modelsCatalogStatus,
        catalogStructure: this.catalogStructure,
        availableModels: this.buildAvailableCatalogListForReport(),
        minimalInferenceStage: null,
        structuredPlanStage: null,
      };
      this.lastInferenceDiagnostic = report;
      return report;
    }

    let modelSlug: string;
    try {
      modelSlug = this.resolveValidatedModelForInference(opts?.modelId);
    } catch (err) {
      const siwcErr =
        err instanceof SiwcClientError
          ? err
          : new SiwcClientError(400, 'SIWC_MODEL_NOT_SELECTED', String(err), { errorCategory: 'catalog' });
      const report: SiwcInferenceDiagnosticReport = {
        timestamp,
        operation: 'connection-test',
        ok: false,
        selectedModel: opts?.modelId ?? this.selectedModelId,
        httpStatus: siwcErr.httpStatus,
        errorCategory: siwcErr.errorCategory ?? 'catalog',
        errorCode: siwcErr.upstreamErrorCode || siwcErr.code,
        errorMessage: siwcErr.message,
        requestId: null,
        requestFieldNames: [],
        responseCompletedReceived: false,
        inferenceMs: 0,
        catalogStatus: this.modelsCatalogStatus,
        catalogStructure: this.catalogStructure,
        availableModels: this.buildAvailableCatalogListForReport(),
        minimalInferenceStage: null,
        structuredPlanStage: null,
      };
      this.lastInferenceDiagnostic = report;
      return report;
    }

    // Stage 1: Minimal text inference (exact required SIWC payload, no instructions, no extra fields)
    const minimalPayload = {
      model: modelSlug,
      input: [
        {
          role: 'user',
          content: 'Odpowiedz dokładnie: LUMINA_OK',
        },
      ],
      store: false,
      stream: true,
    };
    const minimalFieldNames = Object.keys(minimalPayload);
    let minimalStage: SiwcInferenceStageDiagnostic;
    const stage1Start = Date.now();

    try {
      const res1 = await this.executeResponsesStream({
        payload: minimalPayload,
        tokens,
        signal: opts?.signal,
      });
      minimalStage = {
        executed: true,
        ok: true,
        selectedModel: modelSlug,
        httpStatus: res1.httpStatus,
        errorCategory: 'none',
        errorCode: null,
        errorMessage: null,
        requestId: res1.requestId,
        requestFieldNames: minimalFieldNames,
        responseCompletedReceived: res1.responseCompletedReceived,
        inferenceMs: res1.inferenceMs,
        outputPreview: res1.rawText.trim().slice(0, 80) || null,
      };
    } catch (err) {
      const siwcErr =
        err instanceof SiwcClientError
          ? err
          : new SiwcClientError(502, 'CHATGPT_RESPONSES_FAILED', String(err), {
              errorCategory: 'network_stream',
            });
      minimalStage = {
        executed: true,
        ok: false,
        selectedModel: modelSlug,
        httpStatus: siwcErr.httpStatus,
        errorCategory: siwcErr.errorCategory ?? 'network_stream',
        errorCode: siwcErr.upstreamErrorCode || siwcErr.code,
        errorMessage: siwcErr.message,
        requestId: siwcErr.requestId ?? null,
        requestFieldNames: minimalFieldNames,
        responseCompletedReceived: false,
        inferenceMs: Date.now() - stage1Start,
        outputPreview: null,
      };

      const report: SiwcInferenceDiagnosticReport = {
        timestamp,
        operation: 'connection-test',
        ok: false,
        selectedModel: modelSlug,
        httpStatus: minimalStage.httpStatus,
        errorCategory: minimalStage.errorCategory,
        errorCode: minimalStage.errorCode,
        errorMessage: minimalStage.errorMessage,
        requestId: minimalStage.requestId,
        requestFieldNames: minimalFieldNames,
        responseCompletedReceived: false,
        inferenceMs: minimalStage.inferenceMs,
        catalogStatus: this.modelsCatalogStatus,
        catalogStructure: this.catalogStructure,
        availableModels: this.buildAvailableCatalogListForReport(),
        minimalInferenceStage: minimalStage,
        structuredPlanStage: {
          executed: false,
          ok: false,
          selectedModel: modelSlug,
          httpStatus: null,
          errorCategory: 'none',
          errorCode: 'SKIPPED_AFTER_MINIMAL_FAIL',
          errorMessage: 'Test planu fotograficznego pominięty, ponieważ minimalny test inferencji nie powiódł się.',
          requestId: null,
          requestFieldNames: [],
          responseCompletedReceived: false,
          inferenceMs: 0,
        },
      };
      this.lastError = minimalStage.errorMessage;
      this.lastInferenceDiagnostic = report;
      return report;
    }

    // Stage 2 (only after Stage 1 response.completed succeeds): structured photography plan check
    const structuredPayload = {
      model: modelSlug,
      instructions: buildCloudPlannerSystemInstruction(false),
      input: [
        {
          role: 'user',
          content: buildCloudPlannerUserPrompt({
            command: 'Lekko rozjaśnij cienie zdjęcia testowego',
            appContext: createDiagnosticAppContext(),
            imageAttached: false,
          }),
        },
      ],
      store: false,
      stream: true,
    };
    const structuredFieldNames = Object.keys(structuredPayload);
    let structuredStage: SiwcInferenceStageDiagnostic;
    const stage2Start = Date.now();

    try {
      const res2 = await this.executeResponsesStream({
        payload: structuredPayload,
        tokens,
        signal: opts?.signal,
      });
      const parsedPlan = parseStrictInterpretJson(res2.rawText);
      if (!parsedPlan.ok) {
        structuredStage = {
          executed: true,
          ok: false,
          selectedModel: modelSlug,
          httpStatus: res2.httpStatus,
          errorCategory: 'json_parse',
          errorCode: 'INVALID_MODEL_JSON',
          errorMessage: parsedPlan.reason,
          requestId: res2.requestId,
          requestFieldNames: structuredFieldNames,
          responseCompletedReceived: res2.responseCompletedReceived,
          inferenceMs: res2.inferenceMs,
          outputPreview: null,
        };
      } else {
        structuredStage = {
          executed: true,
          ok: true,
          selectedModel: modelSlug,
          httpStatus: res2.httpStatus,
          errorCategory: 'none',
          errorCode: null,
          errorMessage: null,
          requestId: res2.requestId,
          requestFieldNames: structuredFieldNames,
          responseCompletedReceived: res2.responseCompletedReceived,
          inferenceMs: res2.inferenceMs,
          outputPreview: `actions=${parsedPlan.output.proposed_actions.length}`,
        };
      }
    } catch (err) {
      const siwcErr =
        err instanceof SiwcClientError
          ? err
          : new SiwcClientError(502, 'CHATGPT_RESPONSES_FAILED', String(err), {
              errorCategory: 'network_stream',
            });
      structuredStage = {
        executed: true,
        ok: false,
        selectedModel: modelSlug,
        httpStatus: siwcErr.httpStatus,
        errorCategory: siwcErr.errorCategory ?? 'network_stream',
        errorCode: siwcErr.upstreamErrorCode || siwcErr.code,
        errorMessage: siwcErr.message,
        requestId: siwcErr.requestId ?? null,
        requestFieldNames: structuredFieldNames,
        responseCompletedReceived: false,
        inferenceMs: Date.now() - stage2Start,
        outputPreview: null,
      };
    }

    const overallOk = minimalStage.ok && structuredStage.ok;
    const report: SiwcInferenceDiagnosticReport = {
      timestamp,
      operation: 'connection-test',
      ok: overallOk,
      selectedModel: modelSlug,
      httpStatus: structuredStage.httpStatus ?? minimalStage.httpStatus,
      errorCategory: structuredStage.ok ? 'none' : structuredStage.errorCategory,
      errorCode: structuredStage.ok ? null : structuredStage.errorCode,
      errorMessage: structuredStage.ok ? null : structuredStage.errorMessage,
      requestId: structuredStage.requestId ?? minimalStage.requestId,
      requestFieldNames: structuredFieldNames,
      responseCompletedReceived:
        minimalStage.responseCompletedReceived && structuredStage.responseCompletedReceived,
      inferenceMs: minimalStage.inferenceMs + structuredStage.inferenceMs,
      catalogStatus: this.modelsCatalogStatus,
      catalogStructure: this.catalogStructure,
      availableModels: this.buildAvailableCatalogListForReport(),
      minimalInferenceStage: minimalStage,
      structuredPlanStage: structuredStage,
    };
    this.lastError = overallOk ? null : structuredStage.errorMessage;
    this.lastInferenceDiagnostic = report;
    return report;
  }

  async generatePlan(params: {
    command: string;
    appContext: Record<string, unknown>;
    modelId?: string;
    includeImagePreview: boolean;
    previewDataUrl?: string;
    signal?: AbortSignal;
  }): Promise<{
    output: AndyInterpretOutput;
    creativePlan: OpenCreativePlanDraft | null;
    modelId: string;
    imageAttached: boolean;
    inferenceMs: number;
    planValidationMs: number;
  }> {
    const tokens = await this.refreshAccessTokenIfNeeded(false);
    if (!this.hasValidTokenScope(tokens.scopes)) {
      throw new SiwcClientError(
        403,
        'SIWC_MISSING_REQUIRED_SCOPE',
        `Token sesji ChatGPT nie zawiera wymaganego zakresu "${CHATGPT_SIWC_REQUIRED_SCOPE}". Wyloguj się i zaloguj ponownie lub przełącz ręcznie na innego dostawcę.`,
        { errorCategory: 'auth' }
      );
    }

    if (this.modelsCatalogStatus === 'unfetched') {
      await this.fetchModels().catch(() => {});
    }
    const modelId = this.resolveValidatedModelForInference(params.modelId);

    const imageAttached = Boolean(params.includeImagePreview && params.previewDataUrl);
    const systemInstruction = buildCloudPlannerSystemInstruction(imageAttached);
    const userPrompt = buildCloudPlannerUserPrompt({
      command: params.command,
      appContext: params.appContext,
      imageAttached,
    });

    const inputItemContent: string | Array<Record<string, unknown>> =
      imageAttached && params.previewDataUrl
        ? [
            { type: 'input_text', text: userPrompt },
            { type: 'input_image', image_url: params.previewDataUrl },
          ]
        : userPrompt;

    // Official SIWC Responses API payload:
    // store=false, stream=true, input as array, instructions instead of system role,
    // no unsupported fields (no temperature, max_output_tokens, metadata, user, prompt, text.format)
    const payload: Record<string, unknown> = {
      model: modelId,
      instructions: systemInstruction,
      input: [
        {
          role: 'user',
          content: inputItemContent,
        },
      ],
      store: false,
      stream: true,
    };
    const requestFieldNames = Object.keys(payload);

    let streamRes: {
      rawText: string;
      inferenceMs: number;
      httpStatus: number;
      requestId: string | null;
      responseCompletedReceived: boolean;
    };
    try {
      streamRes = await this.executeResponsesStream({
        payload,
        tokens,
        signal: params.signal,
      });
    } catch (err) {
      const siwcErr =
        err instanceof SiwcClientError
          ? err
          : new SiwcClientError(502, 'CHATGPT_RESPONSES_FAILED', String(err), {
              errorCategory: 'network_stream',
            });
      this.lastInferenceDiagnostic = {
        timestamp: new Date().toISOString(),
        operation: 'creative-plan',
        ok: false,
        selectedModel: modelId,
        httpStatus: siwcErr.httpStatus,
        errorCategory: siwcErr.errorCategory ?? 'network_stream',
        errorCode: siwcErr.upstreamErrorCode || siwcErr.code,
        errorMessage: siwcErr.message,
        requestId: siwcErr.requestId ?? null,
        requestFieldNames,
        responseCompletedReceived: false,
        inferenceMs: 0,
        catalogStatus: this.modelsCatalogStatus,
        catalogStructure: this.catalogStructure,
        availableModels: this.buildAvailableCatalogListForReport(),
      };
      this.lastError = siwcErr.message;
      throw siwcErr;
    }

    const valStart = Date.now();
    const parsed = parseStrictPlannerResponse(streamRes.rawText);
    const planValidationMs = Date.now() - valStart;

    if (!parsed.ok) {
      this.lastInferenceDiagnostic = {
        timestamp: new Date().toISOString(),
        operation: 'creative-plan',
        ok: false,
        selectedModel: modelId,
        httpStatus: streamRes.httpStatus,
        errorCategory: 'json_parse',
        errorCode: 'INVALID_MODEL_JSON',
        errorMessage: parsed.reason,
        requestId: streamRes.requestId,
        requestFieldNames,
        responseCompletedReceived: streamRes.responseCompletedReceived,
        inferenceMs: streamRes.inferenceMs,
        catalogStatus: this.modelsCatalogStatus,
        catalogStructure: this.catalogStructure,
        availableModels: this.buildAvailableCatalogListForReport(),
      };
      throw new SiwcClientError(422, 'INVALID_MODEL_JSON', parsed.reason, {
        zodErrors: parsed.zodErrors,
        errorCategory: 'json_parse',
        requestId: streamRes.requestId,
      });
    }

    this.lastInferenceDiagnostic = {
      timestamp: new Date().toISOString(),
      operation: 'creative-plan',
      ok: true,
      selectedModel: modelId,
      httpStatus: streamRes.httpStatus,
      errorCategory: 'none',
      errorCode: null,
      errorMessage: null,
      requestId: streamRes.requestId,
      requestFieldNames,
      responseCompletedReceived: streamRes.responseCompletedReceived,
      inferenceMs: streamRes.inferenceMs,
      catalogStatus: this.modelsCatalogStatus,
      catalogStructure: this.catalogStructure,
      availableModels: this.buildAvailableCatalogListForReport(),
    };
    this.lastError = null;

    return {
      output: parsed.output,
      creativePlan: parsed.creativePlan,
      modelId,
      imageAttached,
      inferenceMs: streamRes.inferenceMs,
      planValidationMs,
    };
  }

  private extractOutputTextFromResponseObject(obj: unknown): string {
    if (!obj || typeof obj !== 'object') return '';
    const rec = obj as Record<string, unknown>;
    if (typeof rec.output_text === 'string' && rec.output_text.trim()) {
      return rec.output_text;
    }
    const outputArr = Array.isArray(rec.output) ? rec.output : [];
    const chunks: string[] = [];
    for (const item of outputArr) {
      if (!item || typeof item !== 'object') continue;
      const content = Array.isArray((item as { content?: unknown[] }).content)
        ? ((item as { content: unknown[] }).content)
        : [];
      for (const c of content) {
        if (!c || typeof c !== 'object') continue;
        const textVal = (c as { text?: unknown }).text;
        if (typeof textVal === 'string') chunks.push(textVal);
      }
    }
    return chunks.join('');
  }

  private handleSseEvent(
    evt: Record<string, unknown>,
    tokens: DecryptedSiwcTokens,
    state: {
      deltaText: string;
      completedText: string;
      responseCompletedReceived: boolean;
      responseId: string | null;
    }
  ): void {
    const evtType = typeof evt.type === 'string' ? evt.type : '';
    if (evtType === 'response.output_text.delta' && typeof evt.delta === 'string') {
      state.deltaText += evt.delta;
      return;
    }
    if (evtType === 'response.output_text.done' && typeof evt.text === 'string') {
      state.completedText = evt.text;
      return;
    }
    if (evtType === 'response.completed') {
      state.responseCompletedReceived = true;
      if (evt.response && typeof evt.response === 'object') {
        const respObj = evt.response as Record<string, unknown>;
        if (typeof respObj.id === 'string') state.responseId = respObj.id;
        const full = this.extractOutputTextFromResponseObject(respObj);
        if (full) state.completedText = full;
      }
      return;
    }
    if (evtType === 'response.failed') {
      const respObj =
        evt.response && typeof evt.response === 'object'
          ? (evt.response as Record<string, unknown>)
          : {};
      if (typeof respObj.id === 'string') state.responseId = respObj.id;
      const errObj =
        respObj.error && typeof respObj.error === 'object'
          ? (respObj.error as Record<string, unknown>)
          : {};
      const errCode = typeof errObj.code === 'string' ? errObj.code : 'response_failed';
      const errMsg =
        typeof errObj.message === 'string'
          ? errObj.message
          : `Strumień ChatGPT zakończył się błędem (${errCode}).`;
      const errParam = typeof errObj.param === 'string' ? errObj.param : null;
      throw this.classifyUpstreamResponseError({
        httpStatus:
          errCode === 'subscription_sharing_usage_limit_exceeded'
            ? 429
            : errCode === 'model_not_found'
              ? 400
              : 502,
        errBodyText: errMsg,
        upstreamCode: errCode,
        upstreamParam: errParam,
        upstreamMessage: errMsg,
        requestId: state.responseId,
        retryAfterSeconds: null,
        tokens,
      });
    }
    if (evtType === 'response.incomplete') {
      throw new SiwcClientError(
        502,
        'CHATGPT_RESPONSE_INCOMPLETE',
        'Odpowiedź ChatGPT została przerwana przed ukończeniem (response.incomplete).',
        {
          errorCategory: 'network_stream',
          requestId: state.responseId,
          upstreamErrorCode: 'response_incomplete',
        }
      );
    }
    if (evtType === 'error') {
      const errObj =
        evt.error && typeof evt.error === 'object'
          ? (evt.error as Record<string, unknown>)
          : evt;
      const errCode = typeof errObj.code === 'string' ? errObj.code : 'stream_error';
      const errMsg =
        typeof errObj.message === 'string'
          ? errObj.message
          : 'Błąd strumienia odpowiedzi OpenAI.';
      const errParam = typeof errObj.param === 'string' ? errObj.param : null;
      throw this.classifyUpstreamResponseError({
        httpStatus:
          errCode === 'subscription_sharing_usage_limit_exceeded'
            ? 429
            : errCode === 'model_not_found'
              ? 400
              : 502,
        errBodyText: errMsg,
        upstreamCode: errCode,
        upstreamParam: errParam,
        upstreamMessage: errMsg,
        requestId: state.responseId,
        retryAfterSeconds: null,
        tokens,
      });
    }
  }

  private parseSseTextBuffer(
    rawSse: string,
    tokens: DecryptedSiwcTokens
  ): {
    rawText: string;
    responseCompletedReceived: boolean;
    responseId: string | null;
  } {
    const state = {
      deltaText: '',
      completedText: '',
      responseCompletedReceived: false,
      responseId: null as string | null,
    };
    const lines = rawSse.split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      let evt: Record<string, unknown>;
      try {
        evt = JSON.parse(dataStr) as Record<string, unknown>;
      } catch {
        continue;
      }
      this.handleSseEvent(evt, tokens, state);
    }
    return {
      rawText: state.completedText || state.deltaText,
      responseCompletedReceived: state.responseCompletedReceived,
      responseId: state.responseId,
    };
  }

  private async consumeSseResponsesStream(
    body: ReadableStream<Uint8Array>,
    tokens: DecryptedSiwcTokens,
    signal?: AbortSignal
  ): Promise<{
    rawText: string;
    responseCompletedReceived: boolean;
    responseId: string | null;
  }> {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    const state = {
      deltaText: '',
      completedText: '',
      responseCompletedReceived: false,
      responseId: null as string | null,
    };

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      while (true) {
        if (signal?.aborted) {
          throw new SiwcClientError(499, 'ABORTED', 'Anulowano żądanie do ChatGPT.', {
            errorCategory: 'network_stream',
          });
        }
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          let evt: Record<string, unknown>;
          try {
            evt = JSON.parse(dataStr) as Record<string, unknown>;
          } catch {
            continue;
          }
          this.handleSseEvent(evt, tokens, state);
        }
      }
      if (buffer.trim()) {
        for (const line of buffer.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue;
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          try {
            const evt = JSON.parse(dataStr) as Record<string, unknown>;
            this.handleSseEvent(evt, tokens, state);
          } catch {
            // ignore trailing non-JSON line
          }
        }
      }
      return {
        rawText: state.completedText || state.deltaText,
        responseCompletedReceived: state.responseCompletedReceived,
        responseId: state.responseId,
      };
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  logout(): void {
    const prevTokens = this.tokens;
    this.closePendingSession();
    this.tokens = null;
    this.lastError = null;
    this.quotaState = {
      exposed: false,
      exhausted: false,
      remainingRequests: null,
      resetAt: null,
      retryAfterSeconds: null,
      note: 'Wylogowano z ChatGPT. Zapisany identyfikator ext_agent_host_id oraz wydany client_id pozostają lokalnie.',
    };
    this.saveStateEnvelope();

    // Best-effort RFC 7009 token revocation against OpenAI SIWC revocation endpoint
    if (prevTokens && prevTokens.clientId && prevTokens.clientId !== DYNAMIC_AGENT_CLIENT_ID) {
      const tokenToRevoke = prevTokens.refreshToken || prevTokens.accessToken;
      if (tokenToRevoke) {
        const body = new URLSearchParams();
        body.set('client_id', prevTokens.clientId);
        body.set('token', tokenToRevoke);
        if (prevTokens.refreshToken) {
          body.set('token_type_hint', 'refresh_token');
        }
        void this.fetchImpl(this.revocationEndpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: body.toString(),
          signal: AbortSignal.timeout(1500),
        }).catch(() => {});
      }
    }
  }
}
