import crypto from 'crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import {
  AIProviderId,
  AIProviderPlanRequestSchema,
  AIProviderPlanResponse,
  AIProviderPrivacyUpdateSchema,
  AIProviderSelectSchema,
  AIProvidersStatusResponse,
  ChatGPTAcknowledgePolicySchema,
  ChatGPTAuthStartRequestSchema,
  ChatGPTDiagnosticTestRequestSchema,
  CloudImageConsentState,
  buildDefaultCapabilitiesMap,
} from '../src/shared/aiProviderContract';
import { AndyEngineClient, AndyEngineClientError } from './andyEngineClient';
import { GeminiPlannerClient, GeminiPlannerError } from './geminiPlannerClient';
import { SiwcAuthClient, SiwcClientError } from './siwcAuthClient';
import { ANDY_EXECUTION_SECONDS, AndyInterpretAppContext } from '../src/shared/andyEngineContract';

export interface AIProviderRoutesOptions {
  uiAuthMiddlewares: Array<(req: Request, res: Response, next: NextFunction) => unknown>;
  andyClient: AndyEngineClient;
  siwcClient?: SiwcAuthClient;
  geminiClient?: GeminiPlannerClient;
}

export function attachAIProviderRoutes(
  app: Express,
  opts: AIProviderRoutesOptions
): {
  siwcClient: SiwcAuthClient;
  geminiClient: GeminiPlannerClient;
} {
  const guard = opts.uiAuthMiddlewares;
  const siwcClient = opts.siwcClient ?? new SiwcAuthClient();
  const geminiClient = opts.geminiClient ?? new GeminiPlannerClient();
  const andyClient = opts.andyClient;

  // Explicit user-controlled provider preference; never auto-switches without user consent
  let activeProvider: AIProviderId = 'andy-local';
  let switchSuggestionPending = false;
  const cloudImageConsentByProvider: CloudImageConsentState = {
    chatgpt: false,
    gemini: false,
  };

  // Active in-flight plan requests keyed by requestId for real AbortController cancellation
  const activePlanRequests = new Map<string, AbortController>();

  async function buildStatusSnapshot(forceAndyRefresh = false): Promise<AIProvidersStatusResponse> {
    if (siwcClient.shouldAutoDiscoverModels()) {
      await siwcClient.fetchModels().catch(() => {});
    }
    const chatgpt = siwcClient.getPublicStatus();
    const gemini = geminiClient.getPublicStatus();
    let andy = null;
    try {
      andy = forceAndyRefresh
        ? await andyClient.getStatus({ forceRefresh: true })
        : andyClient.getStatusSnapshotWithoutEngineProbe();
    } catch {
      andy = andyClient.getStatusSnapshotWithoutEngineProbe();
    }

    const providers = buildDefaultCapabilitiesMap({ chatgpt, gemini, andy });
    const cgReady =
      chatgpt.authState === 'authenticated' &&
      chatgpt.oidcVerified &&
      chatgpt.hasRequiredTokenScope &&
      !chatgpt.quotaState.exhausted;
    if (!cgReady && switchSuggestionPending) {
      switchSuggestionPending = false;
    }

    return {
      activeProvider,
      preferredProviderAfterChatGPTLogin: cgReady,
      switchSuggestionPending: cgReady && activeProvider !== 'chatgpt' && switchSuggestionPending,
      cloudImageConsentByProvider: { ...cloudImageConsentByProvider },
      chatgpt,
      gemini,
      andy,
      providers,
      checkedAt: new Date().toISOString(),
    };
  }

  function sendProviderError(res: Response, err: unknown) {
    if (err instanceof SiwcClientError || err instanceof GeminiPlannerError || err instanceof AndyEngineClientError) {
      if (err.httpStatus === 429 && err.retryAfterSeconds) {
        res.setHeader('Retry-After', String(err.retryAfterSeconds));
      }
      return res.status(err.httpStatus).json({
        ok: false,
        error: {
          code: err.code,
          message: err.message,
          ...('zodErrors' in err && err.zodErrors ? { zodErrors: err.zodErrors } : {}),
          ...(err.retryAfterSeconds !== undefined ? { retryAfterSeconds: err.retryAfterSeconds } : {}),
          ...('quotaExhausted' in err && err.quotaExhausted ? { quotaExhausted: true } : {}),
          ...('errorCategory' in err && err.errorCategory ? { errorCategory: err.errorCategory } : {}),
          ...('requestId' in err && err.requestId ? { requestId: err.requestId } : {}),
          ...('upstreamErrorCode' in err && err.upstreamErrorCode
            ? { upstreamErrorCode: err.upstreamErrorCode }
            : {}),
        },
      });
    }

    const msg = err instanceof Error ? err.message : 'Nieznany błąd dostawcy AI.';
    return res.status(500).json({
      ok: false,
      error: {
        code: 'PROVIDER_INTERNAL_ERROR',
        message: msg,
      },
    });
  }

  // 1. Unified status of ChatGPT (SIWC), Gemini, Andy Local + capabilities & privacy settings
  app.get('/api/providers/status', ...guard, async (req, res) => {
    try {
      const force = req.query.force === '1' || req.query.force === 'true';
      const status = await buildStatusSnapshot(force);
      return res.json(status);
    } catch (err) {
      return sendProviderError(res, err);
    }
  });

  // 2. Explicit user selection of active provider and optional model
  app.post('/api/providers/select', ...guard, async (req, res) => {
    const parsed = AIProviderSelectSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Nieprawidłowy wybór dostawcy AI.',
        },
      });
    }

    const { providerId, modelId } = parsed.data;
    try {
      if (modelId) {
        if (providerId === 'chatgpt') siwcClient.setSelectedModelId(modelId);
        else if (providerId === 'gemini') geminiClient.setSelectedModelId(modelId);
        else if (providerId === 'andy-local') andyClient.updateConfig({ modelId });
      }
      activeProvider = providerId;
      if (providerId === 'chatgpt') {
        switchSuggestionPending = false;
      }

      const status = await buildStatusSnapshot(false);
      return res.json(status);
    } catch (err) {
      return sendProviderError(res, err);
    }
  });

  // 3. Explicit per-provider cloud photo preview consent (never auto-enabled)
  app.post('/api/providers/privacy', ...guard, async (req, res) => {
    const parsed = AIProviderPrivacyUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Nieprawidłowe ustawienie prywatności.',
        },
      });
    }

    cloudImageConsentByProvider[parsed.data.providerId] = parsed.data.allowCloudImagePreview;
    const status = await buildStatusSnapshot(false);
    return res.json(status);
  });

  // 4. Acknowledge ChatGPT subscription zero-additional-cost policy & honest billing limitation notice
  app.post('/api/providers/chatgpt/acknowledge-policy', ...guard, async (req, res) => {
    const parsed = ChatGPTAcknowledgePolicySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Nieprawidłowe potwierdzenie polityki kosztów ChatGPT.',
        },
      });
    }
    siwcClient.setPolicyAcknowledged(parsed.data.acknowledged);
    const status = await buildStatusSnapshot(false);
    return res.json(status);
  });

  // 5. Start official Sign in with ChatGPT (PKCE loopback)
  app.post('/api/providers/chatgpt/auth/start', ...guard, async (req, res) => {
    const parsed = ChatGPTAuthStartRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: 'Nieprawidłowe parametry startu SIWC.' },
      });
    }
    try {
      const started = await siwcClient.startAuthFlow({
        openBrowser: parsed.data.openBrowser ?? true,
      });
      return res.json({
        ok: true,
        ...started,
        status: await buildStatusSnapshot(false),
      });
    } catch (err) {
      return sendProviderError(res, err);
    }
  });

  // 6. Poll SIWC login completion; suggests ChatGPT switch WITHOUT forcing without user consent
  app.get('/api/providers/chatgpt/auth/poll', ...guard, async (_req, res) => {
    const cg = siwcClient.getPublicStatus();
    if (
      cg.authState === 'authenticated' &&
      cg.oidcVerified &&
      cg.hasRequiredTokenScope &&
      activeProvider !== 'chatgpt'
    ) {
      switchSuggestionPending = true;
    }
    const status = await buildStatusSnapshot(false);
    return res.json({
      ok: true,
      completed: cg.authState === 'authenticated',
      status,
    });
  });

  // 7. Refresh ChatGPT models via official GET /v1/models
  app.post('/api/providers/chatgpt/models', ...guard, async (_req, res) => {
    try {
      const models = await siwcClient.fetchModels();
      const status = await buildStatusSnapshot(false);
      return res.json({
        ok: true,
        models,
        catalogStatus: status.chatgpt.modelsCatalogStatus,
        catalogError: status.chatgpt.modelsCatalogError,
        status,
      });
    } catch (err) {
      return sendProviderError(res, err);
    }
  });

  // 7b. Independent ChatGPT SIWC connection & inference diagnostic test (no PlanExecutor, no images, no project mutation)
  app.post('/api/providers/chatgpt/diagnostic-test', ...guard, async (req, res) => {
    const parsed = ChatGPTDiagnosticTestRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Nieprawidłowe parametry testu diagnostycznego ChatGPT.',
        },
      });
    }

    const ac = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) {
        ac.abort();
      }
    });

    try {
      const report = await siwcClient.runConnectionAndInferenceTest({
        modelId: parsed.data.modelId,
        signal: ac.signal,
      });
      const status = await buildStatusSnapshot(false);
      return res.json({ ok: report.ok, report, status });
    } catch (err) {
      return sendProviderError(res, err);
    }
  });

  // 8. Sign out from ChatGPT & wipe encrypted SIWC tokens
  app.post('/api/providers/chatgpt/auth/logout', ...guard, async (_req, res) => {
    siwcClient.logout();
    switchSuggestionPending = false;
    const status = await buildStatusSnapshot(false);
    return res.json({ ok: true, status });
  });

  // 9. Unified plan inference endpoint (NO automatic fallback between providers!)
  app.post('/api/providers/plan', ...guard, async (req, res) => {
    const parsed = AIProviderPlanRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return res.status(400).json({
        ok: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: parsed.error.issues[0]?.message || 'Nieprawidłowe dane żądania planowania AI.',
        },
      });
    }

    const d = parsed.data;
    const requestId = d.requestId || `prov-${crypto.randomUUID()}`;
    const ac = new AbortController();
    activePlanRequests.set(requestId, ac);
    res.on('close', () => {
      if (!res.writableFinished) {
        ac.abort();
      }
    });

    try {
      // Server-side photography privacy enforcement: never attach image unless BOTH server consent AND explicit request flag are true
      if (d.providerId === 'andy-local') {
        if (d.includeImagePreview || d.previewDataUrl) {
          return res.status(403).json({
            ok: false,
            error: {
              code: 'LOCAL_PRIVACY_GUARD',
              message: 'Lokalny Andy AI Engine v1 pracuje wyłącznie na histogramie i metadanych (bez obrazu).',
            },
          });
        }
        const syncRes = await andyClient.runSyncInterpretTest({
          command: d.command,
          appContext: d.appContext as unknown as AndyInterpretAppContext,
          timeoutSeconds: d.timeoutSeconds ?? ANDY_EXECUTION_SECONDS,
        });
        const response: AIProviderPlanResponse = {
          ok: true,
          requestId,
          providerId: 'andy-local',
          modelId: andyClient.getStatusSnapshotWithoutEngineProbe().modelId,
          billingPolicy: 'local-offline',
          imageAttached: false,
          fallbackUsed: false,
          output: syncRes.output,
          inferenceMs:
            typeof syncRes.metrics?.duration_ms === 'number' ? syncRes.metrics.duration_ms : 0,
          planValidationMs: 0,
          warnings: [],
        };
        return res.json(response);
      }

      const consentAllowed = cloudImageConsentByProvider[d.providerId] === true;
      if (d.includeImagePreview && (!consentAllowed || !d.cloudImageConsentGranted)) {
        return res.status(403).json({
          ok: false,
          error: {
            code: 'CLOUD_IMAGE_CONSENT_REQUIRED',
            message: `Wysłanie podglądu zdjęcia do ${d.providerId === 'chatgpt' ? 'ChatGPT' : 'Gemini'} wymaga wyraźnej zgody użytkownika.`,
          },
        });
      }

      const safeIncludeImage = Boolean(
        d.includeImagePreview && consentAllowed && d.cloudImageConsentGranted && d.previewDataUrl
      );

      if (d.providerId === 'chatgpt') {
        const result = await siwcClient.generatePlan({
          command: d.command,
          appContext: d.appContext,
          modelId: d.modelId,
          includeImagePreview: safeIncludeImage,
          previewDataUrl: safeIncludeImage ? d.previewDataUrl : undefined,
          signal: ac.signal,
        });
        const response: AIProviderPlanResponse = {
          ok: true,
          requestId,
          providerId: 'chatgpt',
          modelId: result.modelId,
          billingPolicy: 'chatgpt-subscription',
          imageAttached: result.imageAttached,
          fallbackUsed: false,
          output: result.output,
          creativePlan: result.creativePlan ?? null,
          inferenceMs: result.inferenceMs,
          planValidationMs: result.planValidationMs,
          warnings: [],
        };
        return res.json(response);
      }

      const geminiResult = await geminiClient.generatePlan({
        command: d.command,
        appContext: d.appContext,
        modelId: d.modelId,
        includeImagePreview: safeIncludeImage,
        previewDataUrl: safeIncludeImage ? d.previewDataUrl : undefined,
        signal: ac.signal,
      });

      const response: AIProviderPlanResponse = {
        ok: true,
        requestId,
        providerId: 'gemini',
        modelId: geminiResult.modelId,
        billingPolicy: 'free-tier-server-key',
        imageAttached: geminiResult.imageAttached,
        fallbackUsed: false,
        output: geminiResult.output,
        creativePlan: geminiResult.creativePlan ?? null,
        inferenceMs: geminiResult.inferenceMs,
        planValidationMs: geminiResult.planValidationMs,
        warnings: [],
      };
      return res.json(response);
    } catch (err) {
      return sendProviderError(res, err);
    } finally {
      activePlanRequests.delete(requestId);
    }
  });

  // 10. Cancel an in-flight cloud plan request via AbortController
  app.post('/api/providers/plan/:requestId/cancel', ...guard, (req, res) => {
    const requestId = String(req.params.requestId || '').trim();
    const ac = activePlanRequests.get(requestId);
    if (ac) {
      ac.abort();
      activePlanRequests.delete(requestId);
      return res.json({ ok: true, requestId, cancelled: true });
    }
    return res.json({ ok: true, requestId, cancelled: false });
  });

  return { siwcClient, geminiClient };
}
