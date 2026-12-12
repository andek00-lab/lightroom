import {
  AndyDiagnosticReport,
  AndyEngineOutputMetrics,
  AndyInterpretAppContext,
  AndyInterpretOutput,
  AndyRateLimitKind,
  AndyServerJobPollResponse,
  AndyServerJobStartResponse,
  AndyStatusResponse,
} from '../shared/andyEngineContract';
import { getDesktopMcpApi } from './mcpBridgeClient';

export class AndyAssistantRequestError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly zodErrors?: string[];
  readonly diagnosticReport?: AndyDiagnosticReport | null;
  readonly retryAfterSeconds?: number | null;
  readonly rateLimitKind?: AndyRateLimitKind | null;

  constructor(
    httpStatus: number,
    code: string,
    message: string,
    zodErrors?: string[],
    diagnosticReport?: AndyDiagnosticReport | null,
    retryAfterSeconds?: number | null,
    rateLimitKind?: AndyRateLimitKind | null
  ) {
    super(message);
    this.name = 'AndyAssistantRequestError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.zodErrors = zodErrors;
    this.diagnosticReport = diagnosticReport;
    this.retryAfterSeconds = retryAfterSeconds;
    this.rateLimitKind = rateLimitKind;
  }
}

export class AndyAssistantClient {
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

  private async uiFetch<T>(
    url: string,
    init: RequestInit = {},
    signal?: AbortSignal
  ): Promise<T> {
    const token = await this.ensureUiToken();
    if (!token) {
      throw new AndyAssistantRequestError(
        401,
        'UI_SESSION_UNAVAILABLE',
        'Brak tokenu sesji UI aplikacji Lumina. Odśwież połączenie z lokalnym serwerem.'
      );
    }

    const headers = new Headers(init.headers);
    headers.set('X-Lumina-UI', '1');
    headers.set('Authorization', `Bearer ${token}`);
    if (init.body !== undefined && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }

    const resp = await fetch(url, { ...init, headers, signal });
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
      const code =
        typeof errObj?.code === 'string'
          ? errObj.code
          : `HTTP_${resp.status}`;
      const msg =
        typeof errObj?.message === 'string'
          ? errObj.message
          : typeof parsed?.error === 'string'
            ? parsed.error
            : `Błąd komunikacji z lokalnym serwerem Lumina (HTTP ${resp.status}).`;
      const zodErrors = Array.isArray(errObj?.zodErrors)
        ? (errObj?.zodErrors as unknown[]).filter((x): x is string => typeof x === 'string')
        : undefined;
      const diagnosticReport =
        errObj && 'diagnosticReport' in errObj
          ? ((errObj.diagnosticReport as AndyDiagnosticReport | null) ?? null)
          : undefined;
      const headerRetry = resp.headers.get('retry-after');
      const retryAfterSeconds =
        typeof errObj?.retryAfterSeconds === 'number'
          ? errObj.retryAfterSeconds
          : headerRetry && /^\d+$/.test(headerRetry.trim())
            ? Number(headerRetry.trim())
            : undefined;
      const rateLimitKind =
        typeof errObj?.rateLimitKind === 'string'
          ? (errObj.rateLimitKind as AndyRateLimitKind)
          : undefined;
      throw new AndyAssistantRequestError(
        resp.status,
        code,
        msg,
        zodErrors,
        diagnosticReport,
        retryAfterSeconds,
        rateLimitKind
      );
    }

    return (parsed ?? {}) as T;
  }

  async getStatus(signal?: AbortSignal, forceRefresh = false): Promise<AndyStatusResponse> {
    const query = forceRefresh ? '?force=1' : '';
    return this.uiFetch<AndyStatusResponse>(`/api/andy/status${query}`, { method: 'GET' }, signal);
  }

  async updateConfig(
    input: {
      engineUrl?: string;
      token?: string;
      clearToken?: boolean;
      modelId?: string;
      diagnosticsEnabled?: boolean;
    },
    signal?: AbortSignal
  ): Promise<AndyStatusResponse> {
    return this.uiFetch<AndyStatusResponse>(
      '/api/andy/config',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      signal
    );
  }

  async submitInterpretJob(
    input: {
      command: string;
      appContext: AndyInterpretAppContext;
      timeoutSeconds?: number;
    },
    signal?: AbortSignal
  ): Promise<AndyServerJobStartResponse> {
    return this.uiFetch<AndyServerJobStartResponse>(
      '/api/andy/jobs',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      signal
    );
  }

  async pollInterpretJob(
    jobId: string,
    signal?: AbortSignal
  ): Promise<AndyServerJobPollResponse> {
    return this.uiFetch<AndyServerJobPollResponse>(
      `/api/andy/jobs/${encodeURIComponent(jobId)}`,
      { method: 'GET' },
      signal
    );
  }

  async cancelInterpretJob(
    jobId: string
  ): Promise<{ ok: true; jobId: string; status: string; confirmed: boolean }> {
    return this.uiFetch<{ ok: true; jobId: string; status: string; confirmed: boolean }>(
      `/api/andy/jobs/${encodeURIComponent(jobId)}/cancel`,
      {
        method: 'POST',
        body: JSON.stringify({}),
      }
    );
  }

  async runSyncTest(
    input: {
      command: string;
      appContext: AndyInterpretAppContext;
      timeoutSeconds?: number;
    },
    signal?: AbortSignal
  ): Promise<{
    ok: true;
    requestId: string;
    output: AndyInterpretOutput;
    metrics?: AndyEngineOutputMetrics | null;
    diagnosticReport?: AndyDiagnosticReport | null;
  }> {
    return this.uiFetch<{
      ok: true;
      requestId: string;
      output: AndyInterpretOutput;
      metrics?: AndyEngineOutputMetrics | null;
      diagnosticReport?: AndyDiagnosticReport | null;
    }>(
      '/api/andy/test-sync',
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
      signal
    );
  }

  async getLastDiagnosticReport(
    signal?: AbortSignal
  ): Promise<{ ok: true; report: AndyDiagnosticReport | null }> {
    return this.uiFetch<{ ok: true; report: AndyDiagnosticReport | null }>(
      '/api/andy/diagnostic',
      { method: 'GET' },
      signal
    );
  }
}
