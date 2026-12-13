import { GoogleGenAI } from '@google/genai';
import {
  AIProviderModelInfo,
  AIProviderQuotaState,
  GEMINI_IMAGE_GEN_MODEL_ID,
  GEMINI_PLANNER_DEFAULT_MODEL_ID,
  GeminiProviderPublicStatus,
  OpenCreativePlanDraft,
  buildCloudPlannerSystemInstruction,
  buildCloudPlannerUserPrompt,
  parseStrictPlannerResponse,
} from '../src/shared/aiProviderContract';
import { AndyInterpretOutput } from '../src/shared/andyEngineContract';

export class GeminiPlannerError extends Error {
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
    this.name = 'GeminiPlannerError';
    this.httpStatus = httpStatus;
    this.code = code;
    this.retryAfterSeconds = opts?.retryAfterSeconds ?? null;
    this.quotaExhausted = opts?.quotaExhausted ?? false;
    this.zodErrors = opts?.zodErrors;
  }
}

export interface GeminiPlannerClientOptions {
  generateContentOverride?: (params: {
    model: string;
    contents: unknown;
    config: Record<string, unknown>;
    signal?: AbortSignal;
  }) => Promise<{ text?: string }>;
}

const GEMINI_PLANNER_MODELS: AIProviderModelInfo[] = [
  {
    id: GEMINI_PLANNER_DEFAULT_MODEL_ID,
    label: `${GEMINI_PLANNER_DEFAULT_MODEL_ID} (Free Tier / zalecany)`,
    supportsImageInput: true,
    supportsStructuredOutput: true,
    contextWindowTokens: 1_000_000,
    recommended: true,
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'gemini-4-hydrogen',
    supportsImageInput: true,
    supportsStructuredOutput: true,
    contextWindowTokens: 1_000_000,
  },
];

function parseDataUrl(dataUrl: string): { mimeType: string; data: string } {
  const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/);
  if (!match) {
    throw new GeminiPlannerError(
      400,
      'INVALID_PREVIEW_IMAGE',
      'Nieprawidłowy format obrazu podglądu (wymagany data URL base64).'
    );
  }
  return { mimeType: match[1], data: match[2] };
}

export class GeminiPlannerClient {
  private selectedModelId: string = GEMINI_PLANNER_DEFAULT_MODEL_ID;
  private readonly generateContentOverride?: GeminiPlannerClientOptions['generateContentOverride'];
  private quotaState: AIProviderQuotaState = {
    exposed: false,
    exhausted: false,
    remainingRequests: null,
    resetAt: null,
    retryAfterSeconds: null,
    note: 'Adapter przygotowany pod Gemini Free Tier (klucz wyłącznie po stronie serwera; pełne wdrożenie w LUMINA-AI-PROVIDERS-02).',
  };

  constructor(opts?: GeminiPlannerClientOptions) {
    this.generateContentOverride = opts?.generateContentOverride;
  }

  private hasApiKey(): boolean {
    return Boolean(
      this.generateContentOverride ||
        (process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim().length > 0)
    );
  }

  setSelectedModelId(modelId: string): void {
    const clean = modelId.trim();
    if (!clean) return;
    if (GEMINI_PLANNER_MODELS.some((m) => m.id === clean)) {
      this.selectedModelId = clean;
    }
  }

  getPublicStatus(): GeminiProviderPublicStatus {
    const configured = this.hasApiKey();
    return {
      configured,
      plannerModelId: GEMINI_PLANNER_DEFAULT_MODEL_ID,
      imageModelId: GEMINI_IMAGE_GEN_MODEL_ID,
      models: GEMINI_PLANNER_MODELS,
      selectedModelId: this.selectedModelId,
      quotaState: { ...this.quotaState },
      note: configured
        ? 'Klucz GEMINI_API_KEY skonfigurowany po stronie serwera (brak ekspozycji w UI).'
        : 'Brak zmiennej GEMINI_API_KEY po stronie serwera. Lumina nie wyświetla formularza wpisywania klucza w interfejsie użytkownika.',
    };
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
    if (!this.hasApiKey()) {
      throw new GeminiPlannerError(
        503,
        'GEMINI_SERVER_KEY_MISSING',
        'Brak klucza GEMINI_API_KEY w środowisku serwera. Lumina nie aktywuje automatycznie płatnych planów ani innych dostawców.'
      );
    }

    if (params.signal?.aborted) {
      throw new GeminiPlannerError(499, 'ABORTED', 'Anulowano żądanie do Gemini.');
    }

    const modelId =
      params.modelId && GEMINI_PLANNER_MODELS.some((m) => m.id === params.modelId)
        ? params.modelId
        : this.selectedModelId;

    const imageAttached = Boolean(params.includeImagePreview && params.previewDataUrl);
    const systemInstruction = buildCloudPlannerSystemInstruction(imageAttached);
    const userPrompt = buildCloudPlannerUserPrompt({
      command: params.command,
      appContext: params.appContext,
      imageAttached,
    });

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (imageAttached && params.previewDataUrl) {
      const { mimeType, data } = parseDataUrl(params.previewDataUrl);
      parts.push({ inlineData: { mimeType, data } });
    }
    parts.push({ text: userPrompt });

    const inferStart = Date.now();
    let rawText = '';

    try {
      if (this.generateContentOverride) {
        const res = await this.generateContentOverride({
          model: modelId,
          contents: { parts },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
          },
          signal: params.signal,
        });
        rawText = res.text ?? '';
      } else {
        const ai = new GoogleGenAI({
          apiKey: process.env.GEMINI_API_KEY!.trim(),
          httpOptions: {
            headers: {
              'User-Agent': 'aistudio-build',
            },
          },
        });
        const response = await ai.models.generateContent({
          model: modelId,
          contents: { parts },
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            ...(params.signal ? { abortSignal: params.signal } : {}),
          },
        });
        rawText = response.text ?? '';
      }
    } catch (err) {
      if (params.signal?.aborted) {
        throw new GeminiPlannerError(499, 'ABORTED', 'Anulowano żądanie do Gemini.');
      }
      const msg = err instanceof Error ? err.message : 'Błąd komunikacji z Gemini API.';
      if (/RESOURCE_EXHAUSTED|429/i.test(msg)) {
        this.quotaState = {
          exposed: true,
          exhausted: true,
          remainingRequests: 0,
          resetAt: null,
          retryAfterSeconds: 60,
          note: 'Osiągnięto limit zapytań Gemini Free Tier. Brak automatycznego przejścia na płatne API.',
        };
        throw new GeminiPlannerError(
          429,
          'GEMINI_QUOTA_EXHAUSTED',
          'Wyczerpano limit zapytań Gemini. Możesz poczekać na odnowienie limitu lub ręcznie przełączyć dostawcę na ChatGPT albo lokalny Andy AI Engine.',
          { retryAfterSeconds: 60, quotaExhausted: true }
        );
      }
      if (/API_KEY_INVALID|PERMISSION_DENIED|401|403/i.test(msg)) {
        throw new GeminiPlannerError(
          403,
          'GEMINI_AUTH_FAILED',
          'Klucz serwera GEMINI_API_KEY nie ma uprawnień do wybranego modelu planowania.'
        );
      }
      throw new GeminiPlannerError(
        502,
        'GEMINI_INFERENCE_FAILED',
        `Błąd inferencji Gemini: ${msg}`
      );
    }

    const inferenceMs = Date.now() - inferStart;
    this.quotaState = {
      ...this.quotaState,
      exhausted: false,
      retryAfterSeconds: null,
      resetAt: null,
    };

    const valStart = Date.now();
    const parsed = parseStrictPlannerResponse(rawText);
    const planValidationMs = Date.now() - valStart;

    if (!parsed.ok) {
      throw new GeminiPlannerError(422, 'INVALID_MODEL_JSON', parsed.reason, {
        zodErrors: parsed.zodErrors,
      });
    }

    return {
      output: parsed.output,
      creativePlan: parsed.creativePlan,
      modelId,
      imageAttached,
      inferenceMs,
      planValidationMs,
    };
  }
}
