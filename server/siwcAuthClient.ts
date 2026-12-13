import crypto from 'crypto';
import fs from 'fs';
import http from 'http';
import path from 'path';
import os from 'os';
import { hardenDiscoveryFilePermissions } from './mcpBridgeHub';
import {
  AIProviderModelInfo,
  AIProviderQuotaState,
  CHATGPT_DEFAULT_MODEL_ID,
  CHATGPT_SIWC_REQUIRED_SCOPE,
  CHATGPT_SIWC_SCOPES,
  CHATGPT_USAGE_SETTINGS_URL,
  ChatGPTSiwcPublicStatus,
  buildCloudPlannerSystemInstruction,
  buildCloudPlannerUserPrompt,
  parseStrictInterpretJson,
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
  selectedModelId?: string;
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

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    opts?: {
      retryAfterSeconds?: number | null;
      quotaExhausted?: boolean;
      zodErrors?: string[];
    }
  ) {
    super(message);
    this.name = 'SiwcClientError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSeconds = opts?.retryAfterSeconds ?? null;
    this.quotaExhausted = opts?.quotaExhausted ?? false;
    this.zodErrors = opts?.zodErrors;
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

function defaultCuratedModels(): AIProviderModelInfo[] {
  return [
    {
      id: 'gpt-5.4-mini',
      label: 'gpt-5.4-mini (zalecany)',
      supportsImageInput: true,
      supportsStructuredOutput: true,
      contextWindowTokens: 128_000,
      recommended: true,
    },
    {
      id: 'gpt-5.4',
      label: 'gpt-5.4',
      supportsImageInput: true,
      supportsStructuredOutput: true,
      contextWindowTokens: 200_000,
    },
    {
      id: 'gpt-4o-mini',
      label: 'gpt-4o-mini',
      supportsImageInput: true,
      supportsStructuredOutput: true,
      contextWindowTokens: 128_000,
    },
  ];
}

function normalizeDiscoveredModels(rawData: unknown): AIProviderModelInfo[] {
  const list = Array.isArray((rawData as { data?: unknown[] } | null)?.data)
    ? ((rawData as { data: unknown[] }).data)
    : [];

  const filtered: AIProviderModelInfo[] = [];
  const seen = new Set<string>();
  const skipPattern = /(whisper|tts|dall-e|embedding|moderation|realtime|transcribe|search|sora|audio)/i;
  const keepPattern = /^(gpt-|o[134]-|chatgpt-)/i;

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const id = typeof (item as { id?: unknown }).id === 'string' ? (item as { id: string }).id.trim() : '';
    if (!id || seen.has(id) || skipPattern.test(id) || !keepPattern.test(id)) continue;
    seen.add(id);
    filtered.push({
      id,
      label: id === CHATGPT_DEFAULT_MODEL_ID ? `${id} (zalecany)` : id,
      supportsImageInput: !/^o1-mini/i.test(id),
      supportsStructuredOutput: true,
      contextWindowTokens: id.includes('gpt-5') ? 200_000 : 128_000,
      recommended: id === CHATGPT_DEFAULT_MODEL_ID,
    });
  }

  if (filtered.length === 0) {
    return defaultCuratedModels();
  }

  filtered.sort((a, b) => {
    if (a.recommended && !b.recommended) return -1;
    if (!a.recommended && b.recommended) return 1;
    return a.id.localeCompare(b.id);
  });

  return filtered.slice(0, 24);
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
  private selectedModelId: string = CHATGPT_DEFAULT_MODEL_ID;
  private policyAcknowledged = false;
  private persistedClientId: string | null = null;
  private dynamicRegistrationUsed = false;
  private tokens: DecryptedSiwcTokens | null = null;
  private storageMode: 'safeStorage' | 'aes-256-gcm' | 'memory-only' | 'none' = 'none';
  private models: AIProviderModelInfo[] = defaultCuratedModels();
  private modelsFetchedAt: string | null = null;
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
      selectedModelId: this.selectedModelId,
      modelsFetchedAt: this.modelsFetchedAt,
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
    if (!clean) return;
    this.selectedModelId = clean;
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

  async fetchModels(): Promise<AIProviderModelInfo[]> {
    const tokens = await this.refreshAccessTokenIfNeeded(false);
    const resp = await this.fetchImpl(this.modelsEndpoint, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${tokens.accessToken}`,
        Accept: 'application/json',
      },
    });

    if (resp.status === 401 && tokens.refreshToken) {
      const refreshed = await this.refreshAccessTokenIfNeeded(true);
      const retryResp = await this.fetchImpl(this.modelsEndpoint, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${refreshed.accessToken}`,
          Accept: 'application/json',
        },
      });
      if (!retryResp.ok) {
        throw new SiwcClientError(
          retryResp.status,
          'SIWC_MODELS_FETCH_FAILED',
          `Nie udało się pobrać listy modeli ChatGPT (HTTP ${retryResp.status}).`
        );
      }
      const data = await retryResp.json();
      this.models = normalizeDiscoveredModels(data);
      this.modelsFetchedAt = new Date().toISOString();
      return this.models;
    }

    if (!resp.ok) {
      throw new SiwcClientError(
        resp.status,
        'SIWC_MODELS_FETCH_FAILED',
        `Nie udało się pobrać listy modeli ChatGPT (HTTP ${resp.status}).`
      );
    }

    const data = await resp.json();
    this.models = normalizeDiscoveredModels(data);
    this.modelsFetchedAt = new Date().toISOString();
    if (!this.models.some((m) => m.id === this.selectedModelId) && this.models[0]) {
      this.selectedModelId = this.models[0].id;
      this.saveStateEnvelope();
    }
    return this.models;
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
    modelId: string;
    imageAttached: boolean;
    inferenceMs: number;
    planValidationMs: number;
  }> {
    let tokens = await this.refreshAccessTokenIfNeeded(false);
    if (!this.hasValidTokenScope(tokens.scopes)) {
      throw new SiwcClientError(
        403,
        'SIWC_MISSING_REQUIRED_SCOPE',
        `Token sesji ChatGPT nie zawiera wymaganego zakresu "${CHATGPT_SIWC_REQUIRED_SCOPE}". Wyloguj się i zaloguj ponownie lub przełącz ręcznie na innego dostawcę.`
      );
    }

    const modelId = (params.modelId || this.selectedModelId || CHATGPT_DEFAULT_MODEL_ID).trim();
    const imageAttached = Boolean(params.includeImagePreview && params.previewDataUrl);
    const systemInstruction = buildCloudPlannerSystemInstruction(imageAttached);
    const userPrompt = buildCloudPlannerUserPrompt({
      command: params.command,
      appContext: params.appContext,
      imageAttached,
    });

    const userContent: Array<Record<string, unknown>> = [
      { type: 'input_text', text: userPrompt },
    ];
    if (imageAttached && params.previewDataUrl) {
      userContent.push({
        type: 'input_image',
        image_url: params.previewDataUrl,
      });
    }

    // Official SIWC Responses API payload: store=false, stream=true, omit unsupported temperature/max_output_tokens
    const payload = {
      model: modelId,
      store: false,
      stream: true,
      instructions: systemInstruction,
      input: [
        {
          role: 'user',
          content: userContent,
        },
      ],
      text: {
        format: {
          type: 'json_object',
        },
      },
    };

    const callResponses = async (accessToken: string) =>
      this.fetchImpl(this.responsesEndpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream, application/json',
        },
        body: JSON.stringify(payload),
        signal: params.signal,
      });

    const inferStart = Date.now();
    let resp = await callResponses(tokens.accessToken);
    if (resp.status === 401 && tokens.refreshToken) {
      tokens = await this.refreshAccessTokenIfNeeded(true);
      resp = await callResponses(tokens.accessToken);
    }

    if (resp.status === 429 || resp.status === 402 || resp.status === 403) {
      const errBody = await resp.text().catch(() => '');
      const retryHeader = resp.headers.get('retry-after');
      const retrySec = retryHeader && /^\d+$/.test(retryHeader) ? Number(retryHeader) : null;
      const isQuota =
        resp.status === 429 ||
        resp.status === 402 ||
        /quota|usage_limit|insufficient|rate_limit|billing/i.test(errBody);

      if (isQuota) {
        this.quotaState = {
          exposed: true,
          exhausted: true,
          remainingRequests: 0,
          resetAt: retrySec ? new Date(Date.now() + retrySec * 1000).toISOString() : null,
          retryAfterSeconds: retrySec,
          note: 'Wyczerpano limit planu ChatGPT — Lumina nie wykonuje automatycznego przejścia na płatne API.',
        };
        throw new SiwcClientError(
          429,
          'CHATGPT_QUOTA_EXHAUSTED',
          'Wyczerpano limit użycia w planie ChatGPT. Brak automatycznego przejścia na płatne API lub inne modele — możesz ręcznie przełączyć dostawcę na Gemini lub lokalny Andy AI Engine (Qwen).',
          { retryAfterSeconds: retrySec, quotaExhausted: true }
        );
      }
    }

    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new SiwcClientError(
        resp.status === 401 ? 401 : 502,
        'CHATGPT_RESPONSES_FAILED',
        `Błąd inferencji ChatGPT (HTTP ${resp.status}): ${redactSiwcSecrets(errText.slice(0, 240), [tokens.accessToken, tokens.refreshToken, tokens.idToken])}`
      );
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    let rawOutputText = '';

    if (contentType.includes('text/event-stream') && resp.body) {
      rawOutputText = await this.consumeSseResponsesStream(resp.body, params.signal);
    } else {
      const rawBodyText = await resp.text();
      if (rawBodyText.trimStart().startsWith('event:') || rawBodyText.includes('\ndata:')) {
        rawOutputText = this.parseSseTextBuffer(rawBodyText);
      } else {
        rawOutputText = this.extractOutputTextFromResponseObject(JSON.parse(rawBodyText));
      }
    }

    const inferenceMs = Date.now() - inferStart;
    this.quotaState = {
      ...this.quotaState,
      exhausted: false,
      retryAfterSeconds: null,
      resetAt: null,
    };

    const valStart = Date.now();
    const parsed = parseStrictInterpretJson(rawOutputText);
    const planValidationMs = Date.now() - valStart;

    if (!parsed.ok) {
      throw new SiwcClientError(422, 'INVALID_MODEL_JSON', parsed.reason, {
        zodErrors: parsed.zodErrors,
      });
    }

    return {
      output: parsed.output,
      modelId,
      imageAttached,
      inferenceMs,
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

  private parseSseTextBuffer(rawSse: string): string {
    let deltaText = '';
    let completedText = '';
    const lines = rawSse.split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      try {
        const evt = JSON.parse(dataStr) as Record<string, unknown>;
        const evtType = typeof evt.type === 'string' ? evt.type : '';
        if (evtType === 'response.output_text.delta' && typeof evt.delta === 'string') {
          deltaText += evt.delta;
        } else if (evtType === 'response.output_text.done' && typeof evt.text === 'string') {
          completedText = evt.text;
        } else if (evtType === 'response.completed' && evt.response) {
          const full = this.extractOutputTextFromResponseObject(evt.response);
          if (full) completedText = full;
        }
      } catch {
        // ignore partial non-JSON heartbeat lines
      }
    }
    return completedText || deltaText;
  }

  private async consumeSseResponsesStream(
    body: ReadableStream<Uint8Array>,
    signal?: AbortSignal
  ): Promise<string> {
    const reader = body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let deltaText = '';
    let completedText = '';

    const onAbort = () => {
      void reader.cancel().catch(() => {});
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    try {
      while (true) {
        if (signal?.aborted) {
          throw new SiwcClientError(499, 'ABORTED', 'Anulowano żądanie do ChatGPT.');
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
          try {
            const evt = JSON.parse(dataStr) as Record<string, unknown>;
            const evtType = typeof evt.type === 'string' ? evt.type : '';
            if (evtType === 'response.output_text.delta' && typeof evt.delta === 'string') {
              deltaText += evt.delta;
            } else if (evtType === 'response.output_text.done' && typeof evt.text === 'string') {
              completedText = evt.text;
            } else if (evtType === 'response.completed' && evt.response) {
              const full = this.extractOutputTextFromResponseObject(evt.response);
              if (full) completedText = full;
            } else if (evtType === 'error' && evt.error && typeof evt.error === 'object') {
              const errMsg =
                typeof (evt.error as { message?: unknown }).message === 'string'
                  ? (evt.error as { message: string }).message
                  : 'Błąd strumienia odpowiedzi OpenAI.';
              throw new SiwcClientError(502, 'CHATGPT_STREAM_ERROR', errMsg);
            }
          } catch (e) {
            if (e instanceof SiwcClientError) throw e;
          }
        }
      }
      if (buffer.trim()) {
        const tail = this.parseSseTextBuffer(buffer);
        if (tail) completedText = completedText || tail;
      }
      return completedText || deltaText;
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
