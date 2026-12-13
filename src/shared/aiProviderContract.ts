import { z } from 'zod';
import {
  ANDY_DEFAULT_MODEL_ID,
  AndyInterpretAppContext,
  AndyInterpretOutput,
  AndyProposedActionSchema,
  AndyStatusResponse,
  separateAndyOutputAndMetrics,
} from './andyEngineContract';
import {
  OpenCreativePlanDraft,
  OpenCreativePlanDraftSchema,
} from './creativeAgentContract';
export type { OpenCreativePlanDraft };
import { buildCreativeToolCatalogSummary } from './photographyToolRegistry';
import { CANVAS_TEMPLATES, LIGHTROOM_PRESETS, TEXT_FONTS } from '../data/presets';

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
  compositionMs?: number;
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
  creativePlan?: OpenCreativePlanDraft | null;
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

export const OpenCloudPlannerEnvelopeSchema = z
  .object({
    intent: z.string().trim().min(1).max(500),
    needs_clarification: z.boolean(),
    clarification_question: z.string().trim().max(600).nullable(),
    proposed_actions: z.array(AndyProposedActionSchema).max(12).default([]),
    creative_plan: OpenCreativePlanDraftSchema.nullable().optional(),
    executed: z.literal(false),
  })
  .strict();

function extractJsonCandidateFromRawText(rawText: string): string {
  const trimmed = String(rawText || '').trim();
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    return fenceMatch[1].trim();
  }
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

/**
 * Normalizuje odpowiedź planera chmurowego (ChatGPT / Gemini) w trybie Open Creative Planning:
 * - Obsługuje zarówno standardowy `text.interpret_command` (`proposed_actions`),
 * - Jak i dynamicznie skomponowany wieloetapowy `creative_plan` oparty o aktywny rejestr narzędzi Creative Studio.
 * - Ściśle odrzuca niezaimplementowane nazwy narzędzi lub błędne argumenty przez Zod.
 */
export function parseStrictPlannerResponse(rawText: string):
  | {
      ok: true;
      output: AndyInterpretOutput;
      creativePlan: OpenCreativePlanDraft | null;
    }
  | { ok: false; reason: string; zodErrors?: string[] } {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) {
    return { ok: false, reason: 'Model zwrócił pustą odpowiedź tekstową zamiast JSON.' };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(extractJsonCandidateFromRawText(trimmed));
  } catch (err) {
    return {
      ok: false,
      reason: `Odpowiedź modelu nie jest poprawnym obiektem JSON: ${err instanceof Error ? err.message : 'błąd składni JSON'}.`,
    };
  }

  if (
    parsedJson &&
    typeof parsedJson === 'object' &&
    !Array.isArray(parsedJson) &&
    'creative_plan' in parsedJson &&
    (parsedJson as Record<string, unknown>).creative_plan != null
  ) {
    const parsedOpen = OpenCloudPlannerEnvelopeSchema.safeParse(parsedJson);
    if (!parsedOpen.success) {
      const zodErrors = parsedOpen.error.issues.map((iss) => {
        const pathStr = iss.path.length > 0 ? iss.path.join('.') : 'output';
        return `${pathStr}: ${iss.message}`;
      });
      return {
        ok: false,
        reason: `Odpowiedź creative_plan modelu nie spełnia schematu Creative Studio (${zodErrors[0] ?? 'błąd walidacji'}).`,
        zodErrors,
      };
    }

    const { creative_plan, ...interpretFields } = parsedOpen.data;
    return {
      ok: true,
      output: {
        ...interpretFields,
        executed: false,
      },
      creativePlan: creative_plan ?? null,
    };
  }

  const fallbackCheck = separateAndyOutputAndMetrics(parsedJson);
  if (!fallbackCheck.ok) {
    return {
      ok: false,
      reason: `Odpowiedź JSON modelu nie spełnia kontraktu planera (${fallbackCheck.zodErrors[0] ?? 'błąd walidacji'}).`,
      zodErrors: fallbackCheck.zodErrors,
    };
  }

  return { ok: true, output: fallbackCheck.output, creativePlan: null };
}

export function buildCloudPlannerSystemInstruction(imageAttached: boolean): string {
  return [
    'Jesteś inteligentnym, autonomicznym dyrektorem kreatywnym i asystentem fotograficznym aplikacji Lumina / PhotoClip Pro (język polski).',
    'Zwracasz WYŁĄCZNIE czysty JSON (bez markdown i komentarzy) — nigdy nie wykonujesz mutacji zdjęcia bezpośrednio; pole "executed" musi mieć ZAWSZE wartość false.',
    'Masz DWA dozwolone tryby odpowiedzi w tym jednym wywołaniu:',
    '1) PROSTA KOREKCJA SUWAKÓW / HISTORIA -> zwróć "proposed_actions" zawierające "apply_adjustments", "undo" lub "redo" (bez "creative_plan").',
    '2) OTWARTE PLANOWANIE CREATIVE STUDIO (miniatura YouTube, plakat, grafika reklamowa, zmiana tła, kadrowanie, kompozycja z napisem, złożony wieloetapowy efekt) -> zwróć "proposed_actions": [] oraz pole "creative_plan": { "goal": "...", "target_format_summary": "...", "steps": [...] } komponując kroki wyłącznie z dostępnych narzędzi wykonawczych:',
    '   - templates_and_presets (np. format yt-thumb 1280x720, reels-9-16 1080x1920, fb-ads-square 1080x1080, fb-ig-portrait 1080x1350, fb-ads-link 1200x628 oraz opcjonalnie presetId)',
    '   - birefnet_segmentation (wycięcie postaci/obiektu, reuseExistingMask=true)',
    '   - background_replace (wymaga istniejącej maski lub wcześniejszego kroku birefnet_segmentation; ustawia solid/gradient/transparent, obrys postaci i cień kontaktowy)',
    '   - crop_and_framing (ustawia cropBox, subjectAnchor="left"|"center"|"right", preserveFaceHeadroom=true, layerScale, rotationDegrees)',
    '   - apply_adjustments (korekty Lightroom: mode="set"|"delta", exposure, contrast, shadows, highlights, temperature, vibrance, clarity itd.)',
    '   - text_overlay (dodaje w pełni edytowalną warstwę TextLayer z bezpiecznymi marginesami).',
    'ZASADY KOMPOZYCJI I MINIATUR YOUTUBE:',
    '- Dla miniatur YouTube używaj templateId="yt-thumb" (1280x720, 16:9). Uwzględnij face_center_x/y jeśli dostępne; zakotwicz postać po lewej lub prawej, a napis umieść po przeciwnej stronie.',
    '- ZAWSZE zachowuj bezpieczny margines min. 8% (safeMarginPct=8) i NIGDY nie umieszczaj kluczowego tekstu w prawym dolnym rogu (ostatnie 18% szerokości × 14% wysokości), gdzie YouTube wyświetla czas filmu.',
    '- Gdy użytkownik prosi o miniaturę/plakat BEZ podanego tematu/napisu: utwórz czystą kompozycję bez wymyślania fałszywego tytułu filmu (albo jeśli wyraźnie brak kluczowej treści, poproś o krótkie doprecyzowanie). Gdy użytkownik prosi o wersję bez napisów — NIE dodawaj kroku text_overlay.',
    '- NIGDY nie proś użytkownika o liczby (EV, piksele, kąty, progi) dla poleceń opisowych — sam dobierz spójne parametry fotograficzne i projektowe.',
    '- Jeśli polecenie wymaga narzędzia spoza executable_tools (np. montaż wideo, generatywne dorysowanie/inpainting, retusz rys archiwalnych), NIE zmyślaj kroku i nie wpisuj nieistniejącego narzędzia — ustaw needs_clarification=true i uczciwie wyjaśnij ograniczenie po polsku, proponując możliwe alternatywy.',
    imageAttached
      ? 'Użytkownik wyraził świadomą zgodę na dołączenie pomniejszonego podglądu zdjęcia (image_attached=true). Wykorzystaj analizę wizualną kadru, światła i kompozycji.'
      : 'Do żądania NIE dołączono obrazu (image_attached=false). Opieraj się wyłącznie na histogramie, wykrytych parametrach twarzy (face_detection), warstwach i metadanych — nie deklaruj rozpoznania obiektów na zdjęciu.',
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

  const toolCatalog = buildCreativeToolCatalogSummary();

  return JSON.stringify(
    {
      command: params.command,
      image_attached: params.imageAttached,
      app_context: sanitizedContext,
      creative_studio_catalog: {
        executable_tools: toolCatalog.executable_tools,
        unavailable_tools: toolCatalog.unavailable_tools,
        available_templates: CANVAS_TEMPLATES.map((t) => ({
          id: t.id,
          name: t.name,
          width: t.width,
          height: t.height,
          ratioLabel: t.ratioLabel,
          safeZone: t.safeZone ?? null,
        })),
        available_presets: LIGHTROOM_PRESETS.map((p) => ({
          id: p.id,
          name: p.name,
          category: p.category,
        })),
        popular_fonts: TEXT_FONTS.filter((f) => f.popular).map((f) => f.name),
      },
      required_json_shapes: {
        simple_adjustments_example: {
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
        open_creative_plan_example: {
          intent: 'krótki opis kompozycji Creative Studio po polsku',
          needs_clarification: false,
          clarification_question: null,
          proposed_actions: [],
          creative_plan: {
            goal: 'Miniatura YouTube 1280x720',
            target_format_summary: '1280x720 (16:9 YouTube)',
            steps: [
              {
                step_id: 'step-1',
                title: 'Format płótna YouTube 1280x720',
                tool: 'templates_and_presets',
                arguments: { templateId: 'yt-thumb', width: 1280, height: 720, safeZone: 'youtube' },
                dependencies: [],
                preconditions: ['active_photo_loaded'],
                expected_result: 'Płótno 1280x720 gotowe do kompozycji.',
              },
            ],
          },
          executed: false,
        },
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
