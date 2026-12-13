import {
  AIProviderCapabilities,
  AIProviderId,
  AIProvidersStatusResponse,
  CloudImageConsentState,
} from '../shared/aiProviderContract';
import type { OpenCreativePlanDraft } from '../shared/creativeAgentContract';
import {
  AndyDiagnosticReport,
  AndyEngineOutputMetrics,
  AndyInterpretAppContext,
  AndyInterpretOutput,
  AndyWorkflowPhase,
} from '../shared/andyEngineContract';
import {
  TaskRouterContext,
  TaskRouterResult,
  routePhotographyTask,
} from '../shared/creativeAgentContract';

export interface AIProviderPlanExecutionInput {
  requestId: string;
  command: string;
  appContext: AndyInterpretAppContext;
  modelId?: string;
  includeImagePreview: boolean;
  cloudImageConsentGranted: boolean;
  previewDataUrl?: string;
  timeoutSeconds?: number;
  signal?: AbortSignal;
  onJobUpdate?: (update: {
    jobId: string | null;
    phase: AndyWorkflowPhase;
    queuePosition: number | null;
  }) => void;
  onRateLimitNotice?: (message: string, retryAfterSeconds: number) => void;
}

export interface AIProviderPlanExecutionOutput {
  requestId: string;
  providerId: AIProviderId;
  modelId: string;
  output: AndyInterpretOutput;
  creativePlan?: OpenCreativePlanDraft | null;
  imageAttached: boolean;
  inferenceMs: number;
  planValidationMs: number;
  deviceUsed: string | null;
  metrics?: AndyEngineOutputMetrics | null;
  diagnosticReport?: AndyDiagnosticReport | null;
  fallbackUsed: false;
}

export interface AIProvider {
  readonly id: AIProviderId;
  getCapabilities(statusSnapshot?: AIProvidersStatusResponse | null): AIProviderCapabilities | null;
  planCommand(input: AIProviderPlanExecutionInput): Promise<AIProviderPlanExecutionOutput>;
  cancelActiveRequest?(requestId: string): Promise<void>;
}

export class AIProviderRegistry {
  private readonly providers = new Map<AIProviderId, AIProvider>();
  private lastStatusSnapshot: AIProvidersStatusResponse | null = null;

  register(provider: AIProvider): void {
    this.providers.set(provider.id, provider);
  }

  get(providerId: AIProviderId): AIProvider | undefined {
    return this.providers.get(providerId);
  }

  list(): AIProvider[] {
    return Array.from(this.providers.values());
  }

  setStatusSnapshot(snapshot: AIProvidersStatusResponse | null): void {
    this.lastStatusSnapshot = snapshot;
  }

  getStatusSnapshot(): AIProvidersStatusResponse | null {
    return this.lastStatusSnapshot;
  }

  getCapabilities(providerId: AIProviderId): AIProviderCapabilities | null {
    const p = this.providers.get(providerId);
    if (!p) return null;
    return p.getCapabilities(this.lastStatusSnapshot);
  }
}

export interface AIProviderRoutingDecision {
  taskRoute: TaskRouterResult;
  needsModelInference: boolean;
  selectedProviderId: AIProviderId;
  selectedProvider: AIProvider | null;
  providerAvailable: boolean;
  unavailableReason: string | null;
  imagePreviewAllowed: boolean;
  fallbackUsed: false;
}

/**
 * Router wspólny dla ChatGPT, Gemini i lokalnego Andy AI Engine (Qwen):
 * 1) Szanuje Task Router (operacje deterministyczne i blueprint = 0 wywołań modelu).
 * 2) NIGDY nie przełącza automatycznie dostawcy ani nie robi fallbacku na płatne API.
 * 3) Wymusza jawną zgodę na wysłanie podglądu obrazu do chmury.
 */
export class AIProviderRouter {
  constructor(private readonly registry: AIProviderRegistry) {}

  resolvePlanRoute(params: {
    command: string;
    routerContext: TaskRouterContext;
    selectedProviderId: AIProviderId;
    statusSnapshot: AIProvidersStatusResponse | null;
    wantImagePreview: boolean;
    cloudImageConsentByProvider: CloudImageConsentState;
  }): AIProviderRoutingDecision {
    const taskRoute = routePhotographyTask(params.command, params.routerContext);
    const provider = this.registry.get(params.selectedProviderId) ?? null;
    const caps = params.statusSnapshot?.providers?.[params.selectedProviderId] ?? null;

    if (taskRoute.route === 'deterministic' || taskRoute.route === 'creative-studio-blueprint') {
      return {
        taskRoute,
        needsModelInference: false,
        selectedProviderId: params.selectedProviderId,
        selectedProvider: provider,
        providerAvailable: true,
        unavailableReason: null,
        imagePreviewAllowed: false,
        fallbackUsed: false,
      };
    }

    let providerAvailable = Boolean(caps?.available);
    let unavailableReason: string | null = null;

    if (!provider || !caps) {
      providerAvailable = false;
      unavailableReason = 'Wybrany dostawca AI nie został jeszcze zainicjalizowany.';
    } else if (!caps.available) {
      if (params.selectedProviderId === 'chatgpt') {
        const cg = params.statusSnapshot?.chatgpt;
        if (caps.quotaState.exhausted) {
          unavailableReason =
            'Wyczerpano limit planu ChatGPT. Brak automatycznego przejścia na płatne API — możesz ręcznie przełączyć dostawcę na Gemini lub Andy AI Engine.';
        } else if (caps.authState !== 'authenticated') {
          unavailableReason =
            'Zaloguj się przez Sign in with ChatGPT lub ręcznie wybierz innego dostawcę.';
        } else if (!cg?.oidcVerified) {
          unavailableReason =
            'Brak zweryfikowanego podpisu OIDC id_token (JWKS) dla sesji ChatGPT — zaloguj się ponownie.';
        } else if (!cg?.hasRequiredTokenScope) {
          unavailableReason =
            'Brak wymaganego zakresu chatgpt.tokens.use.direct w tokenie ChatGPT.';
        } else if (cg.modelsCatalogStatus !== 'ok' || cg.models.length === 0) {
          unavailableReason =
            cg.modelsCatalogError ||
            'Katalog modeli konta ChatGPT (/v1/models) jest pusty, niepoprawny lub nie został jeszcze pobrany.';
        } else if (!cg.selectedModelId || !cg.models.some((m) => m.id === cg.selectedModelId)) {
          unavailableReason = cg.migratedInvalidModelId
            ? `Zapisany model „${cg.migratedInvalidModelId}” został unieważniony (niedostępny na koncie). Wybierz model z aktualnej listy /v1/models.`
            : 'Wybierz obsługiwany model z katalogu Twojego konta ChatGPT (/v1/models).';
        } else {
          unavailableReason =
            cg.lastError || 'Dostawca ChatGPT jest chwilowo niedostępny.';
        }
      } else if (params.selectedProviderId === 'gemini') {
        unavailableReason = caps.quotaState.exhausted
          ? 'Wyczerpano limit zapytań Gemini Free Tier. Wybierz ręcznie innego dostawcę.'
          : 'Brak klucza GEMINI_API_KEY po stronie serwera. Wybierz ręcznie innego dostawcę.';
      } else {
        unavailableReason =
          'Lokalny Andy AI Engine nie jest gotowy (sprawdź połączenie 127.0.0.1:8765 oraz token klienta lumina).';
      }
    }

    const imagePreviewAllowed =
      params.wantImagePreview &&
      params.selectedProviderId !== 'andy-local' &&
      Boolean(params.cloudImageConsentByProvider[params.selectedProviderId]);

    return {
      taskRoute,
      needsModelInference: true,
      selectedProviderId: params.selectedProviderId,
      selectedProvider: provider,
      providerAvailable,
      unavailableReason,
      imagePreviewAllowed,
      fallbackUsed: false,
    };
  }
}
