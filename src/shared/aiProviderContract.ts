import { z } from 'zod';
import {
  ANDY_DEFAULT_MODEL_ID,
  AndyInterpretAppContext,
  AndyInterpretOutput,
  AndyStatusResponse,
  separateAndyOutputAndMetrics,
} from './andyEngineContract';

export const AI_PROVIDER_IDS = ['chatgpt', 'gemini', 'andy-local'] as const;
export type AIProviderId = (typeof AI_PROVIDER_IDS)[number];

export type AIProviderBillingPolicy =
  | 'chatgpt-subscription'
  | 'free-tier-server-key'
  | 'local-offline';

export type AIProviderAuthState =
  | 'signed-out'
  | 'pending'
  | 'authenticated'
  | 'expired'
  | 'token-configured'
  | 'missing-token'
  | 'server-key-configured'
  | 'server-key-missing';

export interface AIProviderQuotaState {
  exposed: boolean;
  exhausted: boolean;
  remainingRequests: number | null;
  resetAt: string | null;
  retryAfterSeconds: number | null;
  note: string | null;
}

export interface AIProviderModelInfo {
  id: string;
  label: string;
  displayName?: string;
  visibility?: string;
  supportsImageInput: boolean | null;
  supportsStructuredOutput: boolean | null;
  contextWindowTokens: number | null;
  recommended?: boolean;
}

export interface SiwcCatalogModelEntry {
  slug: string | null;
  display_name: string | null;
  visibility: string | null;
}

export interface SiwcCatalogStructureSummary {
  fetchedAt: string | null;
  topLevelKeys: string[];
  hasModelsArray: boolean;
  totalEntries: number;
  listedCount: number;
  entries: SiwcCatalogModelEntry[];
}

export type SiwcErrorCategory =
  | 'none'
  | 'model'
  | 'auth'
  | 'request_params'
  | 'quota_limit'
  | 'json_parse'
  | 'catalog'
  | 'network_stream';

export interface SiwcInferenceStageDiagnostic {
  executed: boolean;
  ok: boolean;
  selectedModel: string | null;
  httpStatus: number | null;
  errorCategory: SiwcErrorCategory;
  errorCode: string | null;
  errorMessage: string | null;
  requestId: string | null;
  requestFieldNames: string[];
  responseCompletedReceived: boolean;
  inferenceMs: number;
  outputPreview?: string | null;
}

export interface SiwcInferenceDiagnosticReport {
  timestamp: string;
  operation: 'connection-test' | 'creative-plan';
  ok: boolean;
  selectedModel: string | null;
  httpStatus: number | null;
  errorCategory: SiwcErrorCategory;
  errorCode: string | null;
  errorMessage: string | null;
  requestId: string | null;
  requestFieldNames: string[];
  responseCompletedReceived: boolean;
  inferenceMs: number;
  catalogStatus: 'unfetched' | 'ok' | 'empty' | 'invalid' | 'error';
  catalogStructure: SiwcCatalogStructureSummary | null;
  availableModels: Array<{ slug: string; display_name: string; visibility: string }>;
  minimalInferenceStage?: SiwcInferenceStageDiagnostic | null;
  structuredPlanStage?: SiwcInferenceStageDiagnostic | null;
}

export interface AIProviderCapabilities {
  id: AIProviderId;
  label: string;
  shortLabel: string;
  available: boolean;
  authState: AIProviderAuthState;
  availableModels: AIProviderModelInfo[];
  activeModelId: string | null;
  supportsText: boolean;
  supportsImageInput: boolean | null;
  supportsStructuredOutput: boolean | null;
  contextWindowTokens: number | null;
  supportsCancellation: boolean;
  billingPolicy: AIProviderBillingPolicy;
  billingLabel: string;
  quotaState: AIProviderQuotaState;
  limitations: string[];
}

export interface ChatGPTSiwcPublicStatus {
  authState: 'signed-out' | 'pending' | 'authenticated' | 'expired';
  extAgentHostId: string;
  clientId: string | null;
  dynamicRegistrationUsed: boolean;
  scopes: string[];
  hasRequiredTokenScope: boolean;
  oidcVerified: boolean;
  oidcIssuer: string | null;
  usageSettingsUrl: string;
  expiresAt: string | null;
  storageMode: 'safeStorage' | 'aes-256-gcm' | 'memory-only' | 'none';
  safeStorageAvailable: boolean;
  models: AIProviderModelInfo[];
  modelsCatalogStatus: 'unfetched' | 'ok' | 'empty' | 'invalid' | 'error';
  modelsCatalogError: string | null;
  catalogStructure: SiwcCatalogStructureSummary | null;
  selectedModelId: string | null;
  migratedInvalidModelId: string | null;
  modelsFetchedAt: string | null;
  lastInferenceDiagnostic: SiwcInferenceDiagnosticReport | null;
  policyAcknowledged: boolean;
  pendingAuthUrl: string | null;
  pendingStateExpiresAt: string | null;
  lastError: string | null;
  quotaState: AIProviderQuotaState;
}

export interface GeminiProviderPublicStatus {
  configured: boolean;
  plannerModelId: string;
  imageModelId: string;
  models: AIProviderModelInfo[];
  selectedModelId: string;
  quotaState: AIProviderQuotaState;
  note: string;
}

export interface CloudImageConsentState {
  chatgpt: boolean;
  gemini: boolean;
}

export interface AIProviderTiming {
  contextBuildMs: number;
  inferenceMs: number;
  planValidationMs: number;
  planExecutionMs: number;
  totalMs: number;
}

export interface AIProvidersStatusResponse {
  activeProvider: AIProviderId;
  preferredProviderAfterChatGPTLogin: boolean;
  switchSuggestionPending: boolean;
  cloudImageConsentByProvider: CloudImageConsentState;
  chatgpt: ChatGPTSiwcPublicStatus;
  gemini: GeminiProviderPublicStatus;
  andy: AndyStatusResponse | null;
  providers: Record<AIProviderId, AIProviderCapabilities>;
  checkedAt: string;
}

export const AIProviderSelectSchema = z
  .object({
    providerId: z.enum(AI_PROVIDER_IDS),
    modelId: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const AIProviderPrivacyUpdateSchema = z
  .object({
    providerId: z.enum(['chatgpt', 'gemini']),
    allowCloudImagePreview: z.boolean(),
  })
  .strict();

export const ChatGPTAcknowledgePolicySchema = z
  .object({
    acknowledged: z.boolean(),
  })
  .strict();

export const ChatGPTAuthStartRequestSchema = z
  .object({
    openBrowser: z.boolean().optional(),
  })
  .strict();

export const ChatGPTDiagnosticTestRequestSchema = z
  .object({
    modelId: z.string().trim().min(1).max(200).optional(),
  })
  .strict();

export const AIProviderPlanRequestSchema = z
  .object({
    requestId: z.string().trim().min(4).max(120).optional(),
    providerId: z.enum(AI_PROVIDER_IDS),
    modelId: z.string().trim().min(1).max(200).optional(),
    command: z.string().trim().min(1, 'Wpisz polecenie fotograficzne.').max(1200),
    appContext: z.record(z.string(), z.unknown()),
    includeImagePreview: z.boolean().default(false),
    cloudImageConsentGranted: z.boolean().default(false),
    previewDataUrl: z
      .string()
      .max(2_500_000)
      .refine((v) => v.startsWith('data:image/'), {
        message: 'Podgląd obrazu musi mieć format data:image/...',
      })
      .optional(),
    timeoutSeconds: z.number().int().min(5).max(180).optional(),
  })
  .strict();

export type AIProviderPlanRequest = z.infer<typeof AIProviderPlanRequestSchema>;

export interface AIProviderPlanResponse {
  ok: true;
  requestId: string;
  providerId: AIProviderId;
  modelId: string;
  billingPolicy: AIProviderBillingPolicy;
  imageAttached: boolean;
  fallbackUsed: false;
  output: AndyInterpretOutput;
  inferenceMs: number;
  planValidationMs: number;
  warnings: string[];
  quotaExhausted?: false;
}

export const GEMINI_PLANNER_DEFAULT_MODEL_ID = 'gemini-3.5-flash-lite' as const;
export const GEMINI_IMAGE_GEN_MODEL_ID = 'gemini-nano-banana-2.1' as const;

export const CHATGPT_SIWC_REQUIRED_SCOPE = 'chatgpt.tokens.use.direct' as const;
export const CHATGPT_SIWC_SCOPES = [
  'openid',
  'profile',
  'email',
  'offline_access',
  'resource.invoke',
  'chatgpt.tokens.use.direct',
] as const;

export const CHATGPT_USAGE_SETTINGS_URL = 'https://chatgpt.com/settings/usage' as const;

export const CHATGPT_PLAN_USAGE_POLICY_SUMMARY =
  'Zasady wykorzystania ChatGPT Plan Usage (SIWC): Lumina korzysta wyłącznie z oficjalnego logowania Sign in with ChatGPT bez klucza OpenAI API oraz bez automatycznego dokupowania kredytów i bez automatycznego przełączania na inne płatne API. Ważna uwaga kosztowa: zgodnie z oficjalnymi zasadami OpenAI, wywołania korzystają z limitu abonamentu ChatGPT, a jeżeli na Twoim koncie ChatGPT włączono dodatkowe kredyty (additional credits), mogą one zostać zużyte po stronie OpenAI po przekroczeniu limitu planu — Lumina nie gwarantuje braku dodatkowych kosztów i nie ma mechanizmu ich blokowania poza ustawieniami w ChatGPT Usage. Po wyczerpaniu limitu lub przy błędzie 429/402 Lumina zatrzymuje inferencję i pozwala ręcznie przełączyć dostawcę.';

export const CHATGPT_ZERO_COST_POLICY_SUMMARY = CHATGPT_PLAN_USAGE_POLICY_SUMMARY;

/**
 * Normalizuje JSON odpowiedzi tekstowej zwracanej przez modele chmurowe (ChatGPT / Gemini)
 * i waliduje go tym samym ścisłym schematem Zod co lokalny Andy AI Engine.
 */
export function parseStrictInterpretJson(rawText: string):
  | { ok: true; output: AndyInterpretOutput }
  | { ok: false; reason: string; zodErrors?: string[] } {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'Model zwrócił pustą odpowiedź tekstową zamiast JSON.' };
  }

  let candidate = trimmed;
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    candidate = fenceMatch[1].trim();
  } else {
    const firstBrace = trimmed.indexOf('{');
    const lastBrace = trimmed.lastIndexOf('}');
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      candidate = trimmed.slice(firstBrace, lastBrace + 1);
    }
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(candidate);
  } catch (err) {
    return {
      ok: false,
      reason: `Odpowiedź modelu nie jest poprawnym obiektem JSON: ${err instanceof Error ? err.message : 'błąd składni JSON'}.`,
    };
  }

  const check = separateAndyOutputAndMetrics(parsedJson);
  if (!check.ok) {
    return {
      ok: false,
      reason: `Odpowiedź JSON modelu nie spełnia kontraktu text.interpret_command (${check.zodErrors[0] ?? 'błąd walidacji'}).`,
      zodErrors: check.zodErrors,
    };
  }

  return { ok: true, output: check.output };
}

export function buildCloudPlannerSystemInstruction(imageAttached: boolean): string {
  return [
    'Jesteś inteligentnym, autonomicznym asystentem fotograficznym aplikacji Lumina / PhotoClip Pro (język polski).',
    'Twoim jedynym zadaniem jest zwrócenie ustrukturyzowanego planu propozycji zmian w ścisłym formacie JSON kontraktu text.interpret_command — nigdy nie wykonujesz mutacji zdjęcia bezpośrednio.',
    'Dopuszczalne nazwy akcji w proposed_actions: wyłącznie "apply_adjustments", "undo", "redo".',
    'Każdy element proposed_actions musi mieć dokładnie pola {"name": ..., "arguments": ...}.',
    'Dla poleceń opisowych (np. "Ociepl zdjęcie", "Usuń głębokie cienie", "Dopasuj oświetlenie postaci do niebieskiego tła") samodzielnie dobierz bezpieczne, wyważone wartości korekcji i NIE proś o podanie liczb.',
    'Pole "executed" musi mieć ZAWSZE wartość false.',
    imageAttached
      ? 'Użytkownik wyraził świadomą zgodę na przesłanie pomniejszonego podglądu zdjęcia do analizy wizualnej. Możesz uwzględnić to, co widać na podglądzie, nadal zwracając wyłącznie JSON zgodny ze schematem.'
      : 'Do żądania NIE dołączono obrazu (image_attached=false). Opieraj się wyłącznie na histogramie, ustawieniach suwaków i metadanych — nie deklaruj rozpoznania obiektów na zdjęciu.',
    'Zwróć wyłącznie czysty obiekt JSON bez komentarzy i bloków markdown.',
  ].join('\n');
}

export function buildCloudPlannerUserPrompt(params: {
  command: string;
  appContext: AndyInterpretAppContext | Record<string, unknown>;
  imageAttached: boolean;
}): string {
  const sanitizedContext = {
    ...params.appContext,
    photography_context:
      params.appContext &&
      typeof params.appContext === 'object' &&
      'photography_context' in params.appContext &&
      params.appContext.photography_context &&
      typeof params.appContext.photography_context === 'object'
        ? {
            ...(params.appContext.photography_context as Record<string, unknown>),
            image_attached: params.imageAttached,
            analysis_scope: params.imageAttached
              ? 'scaled_preview_and_histogram_with_consent'
              : 'histogram_and_metadata_only',
          }
        : undefined,
  };

  return JSON.stringify(
    {
      command: params.command,
      image_attached: params.imageAttached,
      app_context: sanitizedContext,
      required_json_shape: {
        intent: 'krótki opis intencji po polsku',
        needs_clarification: false,
        clarification_question: null,
        proposed_actions: [
          {
            name: 'apply_adjustments',
            arguments: {
              mode: 'delta',
              exposure: 0.35,
              shadows: 24,
              reason: 'uzasadnienie fotograficzne po polsku',
            },
          },
        ],
        executed: false,
      },
    },
    null,
    2
  );
}

export function buildDefaultCapabilitiesMap(params: {
  chatgpt: ChatGPTSiwcPublicStatus;
  gemini: GeminiProviderPublicStatus;
  andy: AndyStatusResponse | null;
}): Record<AIProviderId, AIProviderCapabilities> {
  const cgCatalogValid =
    params.chatgpt.modelsCatalogStatus === 'ok' && params.chatgpt.models.length > 0;
  const activeChatGptModel =
    (params.chatgpt.selectedModelId
      ? params.chatgpt.models.find((m) => m.id === params.chatgpt.selectedModelId)
      : undefined) ?? null;

  const cgReady =
    params.chatgpt.authState === 'authenticated' &&
    params.chatgpt.oidcVerified &&
    params.chatgpt.hasRequiredTokenScope &&
    !params.chatgpt.quotaState.exhausted &&
    cgCatalogValid &&
    Boolean(activeChatGptModel);

  const geminiReady = params.gemini.configured && !params.gemini.quotaState.exhausted;

  const andyReady = params.andy?.connectionState === 'ready';
  const andyAuthState: AIProviderAuthState = !params.andy
    ? 'missing-token'
    : params.andy.tokenConfigured
      ? 'token-configured'
      : 'missing-token';

  const activeAndyModel =
    params.andy?.resolvedModelId || params.andy?.modelId || ANDY_DEFAULT_MODEL_ID;

  return {
    chatgpt: {
      id: 'chatgpt',
      label: 'ChatGPT (Sign in with ChatGPT)',
      shortLabel: 'ChatGPT',
      available: cgReady,
      authState: params.chatgpt.authState,
      availableModels: params.chatgpt.models,
      activeModelId: activeChatGptModel ? activeChatGptModel.id : null,
      supportsText: true,
      supportsImageInput: activeChatGptModel?.supportsImageInput ?? null,
      supportsStructuredOutput: activeChatGptModel?.supportsStructuredOutput ?? null,
      contextWindowTokens: activeChatGptModel?.contextWindowTokens ?? null,
      supportsCancellation: true,
      billingPolicy: 'chatgpt-subscription',
      billingLabel: 'ChatGPT Plan Usage (SIWC)',
      quotaState: params.chatgpt.quotaState,
      limitations: [
        'Wymaga ważnego logowania Sign in with ChatGPT, zweryfikowanego podpisu OIDC ID token (JWKS/iss/aud/nonce) oraz zakresu chatgpt.tokens.use.direct.',
        'Dostępne modele są pobierane wyłącznie z katalogu konta /v1/models (models[] z visibility="list") bez sztywnej listy awaryjnej.',
        'Wykorzystuje limit planu ChatGPT oraz ewentualne dodatkowe kredyty włączone na koncie ChatGPT; Lumina nie wykonuje automatycznych fallbacków ani zakupów.',
        'Obraz podglądu wysyłany wyłącznie po wyraźnej zgodzie użytkownika (domyślnie tylko histogram i metadane).',
      ],
    },
    gemini: {
      id: 'gemini',
      label: 'Gemini (Free Tier / Klucz serwera)',
      shortLabel: 'Gemini',
      available: geminiReady,
      authState: params.gemini.configured ? 'server-key-configured' : 'server-key-missing',
      availableModels: params.gemini.models,
      activeModelId: params.gemini.selectedModelId,
      supportsText: true,
      supportsImageInput: true,
      supportsStructuredOutput: true,
      contextWindowTokens: 1_000_000,
      supportsCancellation: true,
      billingPolicy: 'free-tier-server-key',
      billingLabel: 'Free Tier / Klucz serwera',
      quotaState: params.gemini.quotaState,
      limitations: [
        'Korzysta wyłącznie z bezpiecznego proxy serwerowego (GEMINI_API_KEY po stronie backendu).',
        'Domyślny model planowania Free Tier: gemini-3.5-flash-lite (niezależnie od generatora Stwórz z AI).',
        'Limity zapytań zależą od konfiguracji projektu Gemini w środowisku uruchomieniowym.',
      ],
    },
    'andy-local': {
      id: 'andy-local',
      label: 'Andy AI Engine (Lokalny Qwen)',
      shortLabel: 'Andy AI (Qwen)',
      available: Boolean(andyReady),
      authState: andyAuthState,
      availableModels: [
        {
          id: activeAndyModel,
          label: `${activeAndyModel} (lokalny)`,
          supportsImageInput: false,
          supportsStructuredOutput: true,
          contextWindowTokens: 32_768,
          recommended: true,
        },
      ],
      activeModelId: activeAndyModel,
      supportsText: true,
      supportsImageInput: false,
      supportsStructuredOutput: true,
      contextWindowTokens: 32_768,
      supportsCancellation: true,
      billingPolicy: 'local-offline',
      billingLabel: 'Lokalny offline (0 kosztów)',
      quotaState: {
        exposed: Boolean(params.andy),
        exhausted: Boolean(params.andy?.rateLimited),
        remainingRequests: null,
        resetAt: params.andy?.rateLimitedUntil ?? null,
        retryAfterSeconds: params.andy?.retryAfterSeconds ?? null,
        note: params.andy?.rateLimited
          ? 'Osiągnięto limit lokalny RBAC Andy AI Engine.'
          : 'Działa lokalnie na urządzeniu (127.0.0.1) bez połączenia z chmurą.',
      },
      limitations: [
        'Wymaga uruchomionego lokalnego serwisu Andy AI Engine (127.0.0.1:8765) i tokenu RBAC lumina.',
        'Tryb tekst + histogram/metadane (bez wysyłania obrazu poza komputer).',
      ],
    },
  };
}
