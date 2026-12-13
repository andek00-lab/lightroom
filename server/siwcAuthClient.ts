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
  ChatGPTSiwcPublicStatus,
  buildCloudPlannerSystemInstruction,
  buildCloudPlannerUserPrompt,
  parseStrictInterpretJson,
} from '../src/shared/aiProviderContract';
import { AndyInterpretOutput } from '../src/shared/andyEngineContract';

export const OPENAI_SIWC_AUTHORIZE_URL = 'https://auth.openai.com/api/accounts/authorize';
export const OPENAI_SIWC_TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
export const OPENAI_SIWC_MODELS_URL = 'https://api.openai.com/v1/models';
export const OPENAI_SIWC_RESPONSES_URL = 'https://api.openai.com/v1/responses';
export const OPENAI_SIWC_RESOURCE_URI = 'https://api.openai.com/v1';

const DYNAMIC_AGENT_CLIENT_ID = 'dynamic_agent_client';
const AUTH_FLOW_TTL_MS = 10 * 60 * 1000;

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
  idToken: string | null;
  clientId: string;
  scopes: string[];
  expiresAt: string | null;
}

interface PendingAuthSession {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  clientIdUsed: string;
  dynamicRegistrationUsed: boolean;
  authorizeUrl: string;
  expiresAtMs: number;
  server: http.Server;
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
    note: 'Wykorzystanie w ramach limitów abonamentu ChatGPT (bez dodatkowych opłat API).',
  };
  private pendingSession: PendingAuthSession | null = null;
  private refreshPromise: Promise<DecryptedSiwcTokens> | null = null;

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
    } else if (this.tokens) {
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
        const code = reqUrl.searchParams.get('code') || '';

        if (!returnedState || returnedState !== pending.state) {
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

        await this.exchangeAuthorizationCode({
          code,
          codeVerifier: pending.codeVerifier,
          redirectUri: pending.redirectUri,
          clientIdUsed: pending.clientIdUsed,
          dynamicRegistrationUsed: pending.dynamicRegistrationUsed,
        });

        this.closePendingSession();
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<html><body style="font-family:system-ui,sans-serif;background:#0b1220;color:#e2e8f0;padding:36px;max-width:560px;margin:auto"><h2>Zalogowano przez Sign in with ChatGPT</h2><p>Autoryzacja zakończyła się pomyślnie i sesja została bezpiecznie zapisana w Lumina PhotoClip Pro.</p><p>Możesz teraz zamknąć to okno i wrócić do aplikacji.</p></body></html>'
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
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('ext_agent_host_id', this.extAgentHostId);
    if (dynamicRegistrationUsed) {
      authUrl.searchParams.set('agent_name_hint', 'Lumina PhotoClip Pro');
    }

    const expiresAtMs = Date.now() + AUTH_FLOW_TTL_MS;
    this.pendingSession = {
      state,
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

  private async exchangeAuthorizationCode(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    clientIdUsed: string;
    dynamicRegistrationUsed: boolean;
  }): Promise<void> {
    const body = new URLSearchParams();
    body.set('grant_type', 'authorization_code');
    body.set('client_id', params.clientIdUsed);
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
      const errMsg =
        typeof json.error_description === 'string'
          ? json.error_description
          : typeof json.error === 'string'
            ? json.error
            : `HTTP ${resp.status}`;
      throw new SiwcClientError(
        resp.status === 401 || resp.status === 403 ? resp.status : 502,
        'SIWC_TOKEN_EXCHANGE_FAILED',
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
        : null;
    const issuedClientIdRaw =
      typeof json.client_id === 'string' ? json.client_id.trim() : '';

    const resolvedClientId =
      issuedClientIdRaw && issuedClientIdRaw !== DYNAMIC_AGENT_CLIENT_ID
        ? issuedClientIdRaw
        : params.clientIdUsed !== DYNAMIC_AGENT_CLIENT_ID
          ? params.clientIdUsed
          : '';

    if (!accessToken) {
      throw new SiwcClientError(
        502,
        'SIWC_MISSING_ACCESS_TOKEN',
        'Serwer OAuth nie zwrócił poprawnego access_token.'
      );
    }

    if (!resolvedClientId || resolvedClientId === DYNAMIC_AGENT_CLIENT_ID) {
      throw new SiwcClientError(
        502,
        'SIWC_MISSING_ISSUED_CLIENT_ID',
        'Rejestracja dynamicznego klienta OAuth nie zwróciła wydanego identyfikatora client_id (oaiapp_...).'
      );
    }

    const scopeStr = typeof json.scope === 'string' ? json.scope : '';
    const scopes = scopeStr
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const expiresInSec =
      typeof json.expires_in === 'number' && Number.isFinite(json.expires_in)
        ? json.expires_in
        : null;
    const expiresAt =
      expiresInSec !== null
        ? new Date(Date.now() + Math.max(60, expiresInSec) * 1000).toISOString()
        : null;

    this.persistedClientId = resolvedClientId;
    this.dynamicRegistrationUsed = params.dynamicRegistrationUsed;
    this.tokens = {
      accessToken,
      refreshToken,
      idToken,
      clientId: resolvedClientId,
      scopes,
      expiresAt,
    };

    if (!this.hasValidTokenScope(scopes)) {
      this.lastError =
        `Brak wymaganego zakresu ${CHATGPT_SIWC_REQUIRED_SCOPE} w tokenie ChatGPT — inferencja planu w ramach abonamentu jest zablokowana.`;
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
    if (!this.tokens) {
      throw new SiwcClientError(
        401,
        'SIWC_NOT_AUTHENTICATED',
        'Nie zalogowano przez Sign in with ChatGPT.'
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

      const scopeStr = typeof json.scope === 'string' ? json.scope : '';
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
        idToken:
          typeof json.id_token === 'string' && json.id_token.trim()
            ? json.id_token.trim()
            : activeTokens.idToken,
        clientId: activeTokens.clientId,
        scopes: nextScopes,
        expiresAt:
          expiresInSec !== null
            ? new Date(Date.now() + Math.max(60, expiresInSec) * 1000).toISOString()
            : activeTokens.expiresAt,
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
        `Błąd inferencji ChatGPT (HTTP ${resp.status}): ${redactSiwcSecrets(errText.slice(0, 240), [tokens.accessToken, tokens.refreshToken])}`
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
    this.closePendingSession();
    this.tokens = null;
    this.lastError = null;
    this.quotaState = {
      exposed: false,
      exhausted: false,
      remainingRequests: null,
      resetAt: null,
      retryAfterSeconds: null,
      note: 'Wylogowano z ChatGPT. Zapisany identyfikator ext_agent_host_id pozostaje lokalny.',
    };
    this.saveStateEnvelope();
  }
}
