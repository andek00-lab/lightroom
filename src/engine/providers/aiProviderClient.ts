import {
  AIProviderId,
  AIProviderModelInfo,
  AIProviderPlanRequest,
  AIProviderPlanResponse,
  AIProvidersStatusResponse,
  SiwcInferenceDiagnosticReport,
} from '../../shared/aiProviderContract';
import { getDesktopMcpApi } from '../mcpBridgeClient';

export class AIProviderClientError extends Error {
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
    this.name = 'AIProviderClientError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSeconds = opts?.retryAfterSeconds ?? null;
    this.quotaExhausted = opts?.quotaExhausted ?? false;
    this.zodErrors = opts?.zodErrors;
  }
}

export class AIProviderClient {
  private uiToken: string | null = null;
  private uiTokenPromise: Promise<string | null> | null = null;

  private async ensureUiToken(): Promise<string | null> {
    if (this.uiToken) return this.uiToken;
    if (this.uiTokenPromise) return this.uiTokenPromise;

    this.uiTokenPromise = (async () => {
      try {
        const desktopApi = getDesktopMcpApi();
        if (desktopApi) {
          const token = await desktopApi.getUiToken();
          if (token) {
            this.uiToken = token;
            return token;
          }
        }
        const res = await fetch('/api/mcp/ui/session', {
          headers: { 'X-Lumina-UI': '1' },
        });
        if (!res.ok) return null;
        const data = (await res.json()) as { uiToken?: string };
        if (data.uiToken) {
          this.uiToken = data.uiToken;
          return data.uiToken;
        }
        return null;
      } catch {
        return null;
      } finally {
        this.uiTokenPromise = null;
      }
    })();

    return this.uiTokenPromise;
  }

  async authenticatedFetch(
    url: string,
    init: RequestInit = {},
    signal?: AbortSignal
  ): Promise<Response> {
    const token = await this.ensureUiToken();
    if (!token) {
      throw new AIProviderClientError(
        401,
        'UI_SESSION_UNAVAILABLE',
        'Brak tokenu sesji UI aplikacji Lumina.'
      );
    }

    const headers = new Headers(init.headers);
    headers.set('X-Lumina-UI', '1');
    headers.set('Authorization', `Bearer ${token}`);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    return fetch(url, { ...init, headers, signal });
  }

  private async uiFetch<T>(url: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
    const resp = await this.authenticatedFetch(url, init, signal);
    const text = await resp.text();
    let parsed: Record<string, unknown> | null = null;
    if (text) {
      try {
        parsed = JSON.parse(text) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }

    if (!resp.ok) {
      const errObj = (parsed?.error as Record<string, unknown> | undefined) ?? undefined;
      const code = typeof errObj?.code === 'string' ? errObj.code : `HTTP_${resp.status}`;
      const message =
        typeof errObj?.message === 'string'
          ? errObj.message
          : `Błąd komunikacji z serwerem dostawców AI (HTTP ${resp.status}).`;
      const zodErrors = Array.isArray(errObj?.zodErrors)
        ? (errObj.zodErrors as unknown[]).filter((x): x is string => typeof x === 'string')
        : undefined;
      const retryHeader = resp.headers.get('retry-after');
      const retryAfterSeconds =
        typeof errObj?.retryAfterSeconds === 'number'
          ? errObj.retryAfterSeconds
          : retryHeader && /^\d+$/.test(retryHeader.trim())
            ? Number(retryHeader.trim())
            : null;
      const quotaExhausted = Boolean(errObj?.quotaExhausted);
      throw new AIProviderClientError(resp.status, code, message, {
        retryAfterSeconds,
        quotaExhausted,
        zodErrors,
      });
    }

    return (parsed ?? {}) as T;
  }

  async getStatus(forceRefresh = false, signal?: AbortSignal): Promise<AIProvidersStatusResponse> {
    const query = forceRefresh ? '?force=1' : '';
    return this.uiFetch<AIProvidersStatusResponse>(
      `/api/providers/status${query}`,
      { method: 'GET' },
      signal
    );
  }

  async selectProvider(
    providerId: AIProviderId,
    modelId?: string,
    signal?: AbortSignal
  ): Promise<AIProvidersStatusResponse> {
    return this.uiFetch<AIProvidersStatusResponse>(
      '/api/providers/select',
      {
        method: 'POST',
        body: JSON.stringify({ providerId, ...(modelId ? { modelId } : {}) }),
      },
      signal
    );
  }

  async setCloudImageConsent(
    providerId: 'chatgpt' | 'gemini',
    allowCloudImagePreview: boolean,
    signal?: AbortSignal
  ): Promise<AIProvidersStatusResponse> {
    return this.uiFetch<AIProvidersStatusResponse>(
      '/api/providers/privacy',
      {
        method: 'POST',
        body: JSON.stringify({ providerId, allowCloudImagePreview }),
      },
      signal
    );
  }

  async acknowledgeChatGPTPolicy(
    acknowledged: boolean,
    signal?: AbortSignal
  ): Promise<AIProvidersStatusResponse> {
    return this.uiFetch<AIProvidersStatusResponse>(
      '/api/providers/chatgpt/acknowledge-policy',
      {
        method: 'POST',
        body: JSON.stringify({ acknowledged }),
      },
      signal
    );
  }

  async startChatGPTAuth(
    openBrowser = true,
    signal?: AbortSignal
  ): Promise<{
    ok: true;
    authorizeUrl: string;
    redirectUri: string;
    expiresAt: string;
    browserOpened: boolean;
    status: AIProvidersStatusResponse;
  }> {
    return this.uiFetch(
      '/api/providers/chatgpt/auth/start',
      {
        method: 'POST',
        body: JSON.stringify({ openBrowser }),
      },
      signal
    );
  }

  async pollChatGPTAuth(
    signal?: AbortSignal
  ): Promise<{ ok: true; completed: boolean; status: AIProvidersStatusResponse }> {
    return this.uiFetch('/api/providers/chatgpt/auth/poll', { method: 'GET' }, signal);
  }

  async refreshChatGPTModels(
    signal?: AbortSignal
  ): Promise<{
    ok: true;
    models: AIProviderModelInfo[];
    catalogStatus?: string;
    catalogError?: string | null;
    status: AIProvidersStatusResponse;
  }> {
    return this.uiFetch(
      '/api/providers/chatgpt/models',
      { method: 'POST', body: JSON.stringify({}) },
      signal
    );
  }

  async runChatGPTDiagnosticTest(
    modelId?: string,
    signal?: AbortSignal
  ): Promise<{
    ok: boolean;
    report: SiwcInferenceDiagnosticReport;
    status: AIProvidersStatusResponse;
  }> {
    return this.uiFetch(
      '/api/providers/chatgpt/diagnostic-test',
      {
        method: 'POST',
        body: JSON.stringify(modelId ? { modelId } : {}),
      },
      signal
    );
  }

  async logoutChatGPT(
    signal?: AbortSignal
  ): Promise<{ ok: true; status: AIProvidersStatusResponse }> {
    return this.uiFetch(
      '/api/providers/chatgpt/auth/logout',
      { method: 'POST', body: JSON.stringify({}) },
      signal
    );
  }

  async generatePlan(
    request: AIProviderPlanRequest,
    signal?: AbortSignal
  ): Promise<AIProviderPlanResponse> {
    return this.uiFetch<AIProviderPlanResponse>(
      '/api/providers/plan',
      {
        method: 'POST',
        body: JSON.stringify(request),
      },
      signal
    );
  }

  async cancelPlanRequest(requestId: string): Promise<void> {
    await this.uiFetch(
      `/api/providers/plan/${encodeURIComponent(requestId)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    ).catch(() => {});
  }
}

// Shared session for legacy Gemini UI endpoints.
export const legacyAiClient = new AIProviderClient();
