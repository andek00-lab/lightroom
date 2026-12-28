import { z } from 'zod';
import {
  ADJUSTMENT_BOUNDS,
  ApplyAdjustmentsInput,
  NumericAdjustmentKey,
} from './mcpContract';
import {
  BackgroundSettings,
  EditorLayer,
  FaceLandmarks,
  FaceRetouchSettings,
  HistogramData,
  LightroomSettings,
} from '../types/editor';
import { getAndyV1ExecutableToolNames } from './photographyToolRegistry';

export const ANDY_DEFAULT_ENGINE_URL = 'http://127.0.0.1:8765';
export const ANDY_CLIENT_APP = 'lumina' as const;
export const ANDY_CONTRACT_VERSION = '1.0.0' as const;
export const ANDY_CAPABILITY_ID = 'text.interpret_command' as const;
export const ANDY_EXECUTION_SECONDS = 180;
export const ANDY_QUEUE_SECONDS = 210;
export const ANDY_CLIENT_MS = 450_000;
export const ANDY_DEFAULT_MODEL_ID = 'qwen3.5-9b-heretic' as const;

export const ANDY_ALLOWED_ACTIONS = [
  'apply_adjustments',
  'undo',
  'redo',
] as const;

export type AndyAllowedActionName = (typeof ANDY_ALLOWED_ACTIONS)[number];

const NUMERIC_KEYS = Object.keys(ADJUSTMENT_BOUNDS) as NumericAdjustmentKey[];

export function clampAdjustmentValue(
  key: NumericAdjustmentKey,
  val: number
): number {
  const b = ADJUSTMENT_BOUNDS[key];
  const clamped = Math.max(b.min, Math.min(b.max, val));
  return b.step < 1
    ? Math.round(clamped * 100) / 100
    : Math.round(clamped);
}

// Build strict apply_adjustments schema for Andy directly from ADJUSTMENT_BOUNDS (no bound duplication, NO reset in v1)
const numericAdjustmentShape = Object.fromEntries(
  NUMERIC_KEYS.map((key) => {
    const b = ADJUSTMENT_BOUNDS[key];
    return [key, z.number().finite().min(b.min).max(b.max).optional()];
  })
) as Record<NumericAdjustmentKey, z.ZodOptional<z.ZodNumber>>;

export const AndyApplyAdjustmentsArgsSchema = z
  .object({
    ...numericAdjustmentShape,
    blackAndWhite: z.boolean().optional(),
    mode: z.enum(['set', 'delta']).optional(),
    reason: z.string().trim().max(240).optional(),
  })
  .strict()
  .refine(
    (val) =>
      Object.entries(val).some(
        ([k, v]) => k !== 'mode' && k !== 'reason' && v !== undefined
      ),
    {
      message:
        'Akcja apply_adjustments musi zawierać co najmniej jeden parametr korekcji.',
    }
  );

export const AndyEmptyActionArgsSchema = z.object({}).strict();

export const AndyProposedActionSchema = z.discriminatedUnion('name', [
  z
    .object({
      name: z.literal('apply_adjustments'),
      arguments: AndyApplyAdjustmentsArgsSchema,
    })
    .strict(),
  z
    .object({
      name: z.literal('undo'),
      arguments: AndyEmptyActionArgsSchema,
    })
    .strict(),
  z
    .object({
      name: z.literal('redo'),
      arguments: AndyEmptyActionArgsSchema,
    })
    .strict(),
]);

export type AndyProposedAction = z.infer<typeof AndyProposedActionSchema>;

export const AndyEngineOutputMetricsSchema = z.record(
  z.string().min(1).max(80),
  z.union([z.number().finite(), z.string().max(300), z.boolean(), z.null()])
);

export type AndyEngineOutputMetrics = z.infer<typeof AndyEngineOutputMetricsSchema>;

export const AndyInterpretOutputSchema = z
  .object({
    intent: z.string().trim().min(1).max(500),
    needs_clarification: z.boolean(),
    clarification_question: z.string().trim().max(600).nullable(),
    proposed_actions: z.array(AndyProposedActionSchema).max(12),
    executed: z.literal(false),
  })
  .strict();

export const AndyEngineInterpretOutputWithMetricsSchema = AndyInterpretOutputSchema
  .extend({
    // Normalize only at the Engine boundary. Never merge competing argument sets.
    proposed_actions: z.array(z.preprocess((value) => {
      if (!value || typeof value !== 'object' || Array.isArray(value) ||
          !('parameters' in value) || 'arguments' in value) return value;
      const { parameters, ...action } = value;
      return { ...action, arguments: parameters };
    }, AndyProposedActionSchema)).max(12),
    device_telemetry: z.object({
      source: z.enum(['ollama_ps', 'unavailable']),
      device_verified: z.boolean(),
      device_used: z.enum(['cpu', 'cuda']).nullable(),
      cpu_offload_detected: z.boolean().nullable(),
      size_bytes: z.number().int().nonnegative().nullable(),
      size_vram_bytes: z.number().int().nonnegative().nullable(),
      gpu_fraction: z.number().min(0).max(1).nullable(),
      vram_mib: z.number().finite().nonnegative().nullable(),
    }).strict().optional(),
    metrics: AndyEngineOutputMetricsSchema.optional(),
  })
  .strict();

export type AndyInterpretOutput = z.infer<typeof AndyInterpretOutputSchema>;

export function separateAndyOutputAndMetrics(rawOutput: unknown):
  | {
      ok: true;
      output: AndyInterpretOutput;
      metrics: AndyEngineOutputMetrics | null;
    }
  | {
      ok: false;
      zodErrors: string[];
      metrics: AndyEngineOutputMetrics | null;
    } {
  const rawMetricsCandidate =
    rawOutput && typeof rawOutput === 'object' && !Array.isArray(rawOutput)
      ? (rawOutput as Record<string, unknown>).metrics
      : undefined;
  const parsedMetricsOnly = AndyEngineOutputMetricsSchema.safeParse(rawMetricsCandidate);
  const extractedMetrics = parsedMetricsOnly.success ? parsedMetricsOnly.data : null;

  const parsed = AndyEngineInterpretOutputWithMetricsSchema.safeParse(rawOutput);
  if (!parsed.success) {
    const zodErrors = parsed.error.issues.map((iss) => {
      const pathStr = iss.path.length > 0 ? iss.path.join('.') : 'output';
      return `${pathStr}: ${iss.message}`;
    });
    return {
      ok: false,
      zodErrors: zodErrors.length > 0 ? zodErrors : ['output: Nieznany błąd walidacji schematu.'],
      metrics: extractedMetrics,
    };
  }

  const { metrics, device_telemetry: _telemetry, ...proposalOnly } = parsed.data;
  // Double-check separated operation proposal against strict AndyInterpretOutputSchema
  const cleanProposal = AndyInterpretOutputSchema.parse(proposalOnly);
  return {
    ok: true,
    output: cleanProposal,
    metrics: metrics ?? null,
  };
}

export const AndyAvailableActionsSchema = [
  {
    name: 'apply_adjustments' as const,
    description:
      'Modyfikuje parametry suwaków zdjęcia. W proposed_actions pole name MUSI mieć dosłownie wartość "apply_adjustments", a parametry korekcji muszą znajdować się w obiekcie arguments (z mode="set" lub mode="delta", bez pola reset).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...Object.fromEntries(
          NUMERIC_KEYS.map((key) => [
            key,
            {
              type: 'number',
              minimum: ADJUSTMENT_BOUNDS[key].min,
              maximum: ADJUSTMENT_BOUNDS[key].max,
              step: ADJUSTMENT_BOUNDS[key].step,
              label: ADJUSTMENT_BOUNDS[key].label,
            },
          ])
        ),
        blackAndWhite: { type: 'boolean', label: 'Czarno-białe' },
        mode: { type: 'string', enum: ['set', 'delta'] },
        reason: { type: 'string', maxLength: 240 },
      },
    },
  },
  {
    name: 'undo' as const,
    description:
      'Cofa ostatnią operację w historii projektu. W proposed_actions użyj dosłownie {"name": "undo", "arguments": {}}. ',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
  {
    name: 'redo' as const,
    description:
      'Ponawia ostatnio cofniętą operację w historii projektu. W proposed_actions użyj dosłownie {"name": "redo", "arguments": {}}. ',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
  },
];

export interface AndyPromptExample {
  command: string;
  response: {
    intent: string;
    needs_clarification: false;
    clarification_question: null;
    proposed_actions: Array<{
      name: 'apply_adjustments' | 'undo' | 'redo';
      arguments: Record<string, unknown>;
    }>;
    executed: false;
  };
}

export type PhotographyAnalysisScope = 'histogram_and_metadata_only';

export type PhotographyTonalBalance =
  | 'underexposed'
  | 'balanced'
  | 'overexposed'
  | 'high_contrast'
  | 'low_contrast'
  | 'unknown';

export type PhotographyColorBalanceHint =
  | 'neutral'
  | 'warm_cast'
  | 'cool_cast'
  | 'unknown';

export interface PhotographyContext {
  analysis_scope: PhotographyAnalysisScope;
  image_attached: false;
  histogram_summary: {
    available: boolean;
    avg_brightness_pct: number;
    shadow_clipping_pct: number;
    highlight_clipping_pct: number;
    dark_pixels_pct: number;
    midtone_pixels_pct: number;
    bright_pixels_pct: number;
    tonal_balance: PhotographyTonalBalance;
    color_balance_hint: PhotographyColorBalanceHint;
  };
  composition: {
    width: number;
    height: number;
    orientation: 'portrait' | 'landscape' | 'square';
    template_id: string;
    has_background_cutout: boolean;
    layer_count: number;
    text_layer_count?: number;
    layer_roles?: string[];
    studio_lights_count: number;
    adjustment_masks_count: number;
  };
  face_detection: {
    detected: boolean;
    face_count: number;
    primary_face_coverage_pct: number | null;
    face_center_x?: number | null;
    face_center_y?: number | null;
    retouch_enabled: boolean;
  };
}

export function buildPhotographyContext(params: {
  lightroom: LightroomSettings;
  histogram?: HistogramData;
  landmarks?: FaceLandmarks;
  retouch?: FaceRetouchSettings;
  background?: BackgroundSettings;
  layers?: EditorLayer[];
  canvasWidth?: number;
  canvasHeight?: number;
  templateId?: string;
}): PhotographyContext {
  const hist = params.histogram;
  const luma = hist?.luma ?? [];
  const n = luma.length;
  let totalLuma = 0;
  let weightedSum = 0;
  let darkSum = 0;
  let midSum = 0;
  let brightSum = 0;

  for (let i = 0; i < n; i += 1) {
    const w = luma[i] || 0;
    totalLuma += w;
    const norm = n > 1 ? i / (n - 1) : 0;
    weightedSum += w * norm;
    if (norm <= 0.2) darkSum += w;
    else if (norm >= 0.8) brightSum += w;
    else midSum += w;
  }

  const available = totalLuma > 0 && n > 0;
  const round1 = (v: number) => Math.round(v * 10) / 10;
  const avgBrightnessPct = available ? round1((weightedSum / totalLuma) * 100) : 0;
  const shadowClippingPct = available ? round1(((luma[0] || 0) / totalLuma) * 100) : 0;
  const highlightClippingPct = available
    ? round1(((luma[n - 1] || 0) / totalLuma) * 100)
    : 0;
  const darkPixelsPct = available ? round1((darkSum / totalLuma) * 100) : 0;
  const midtonePixelsPct = available ? round1((midSum / totalLuma) * 100) : 0;
  const brightPixelsPct = available ? round1((brightSum / totalLuma) * 100) : 0;

  let tonalBalance: PhotographyTonalBalance = 'unknown';
  if (available) {
    if (avgBrightnessPct < 36 || (darkPixelsPct > 55 && brightPixelsPct < 10)) {
      tonalBalance = 'underexposed';
    } else if (avgBrightnessPct > 70 || (brightPixelsPct > 45 && darkPixelsPct < 10)) {
      tonalBalance = 'overexposed';
    } else if (darkPixelsPct > 30 && brightPixelsPct > 25 && midtonePixelsPct < 45) {
      tonalBalance = 'high_contrast';
    } else if (midtonePixelsPct > 80 && shadowClippingPct < 1 && highlightClippingPct < 1) {
      tonalBalance = 'low_contrast';
    } else {
      tonalBalance = 'balanced';
    }
  }

  let colorHint: PhotographyColorBalanceHint = 'unknown';
  if (available && hist && hist.r.length === n && hist.b.length === n) {
    let rWeighted = 0;
    let rTotal = 0;
    let bWeighted = 0;
    let bTotal = 0;
    for (let i = 0; i < n; i += 1) {
      const norm = n > 1 ? i / (n - 1) : 0;
      const rw = hist.r[i] || 0;
      const bw = hist.b[i] || 0;
      rWeighted += rw * norm;
      rTotal += rw;
      bWeighted += bw * norm;
      bTotal += bw;
    }
    if (rTotal > 0 && bTotal > 0) {
      const diff = rWeighted / rTotal - bWeighted / bTotal;
      if (diff > 0.045) colorHint = 'warm_cast';
      else if (diff < -0.045) colorHint = 'cool_cast';
      else colorHint = 'neutral';
    }
  }

  const width = Math.max(1, Math.round(params.canvasWidth ?? 960));
  const height = Math.max(1, Math.round(params.canvasHeight ?? 1200));
  const orientation =
    width === height ? 'square' : width > height ? 'landscape' : 'portrait';

  const landmarks = params.landmarks;
  const faceDetected = Boolean(landmarks?.detected);
  const faceCount = faceDetected
    ? Math.max(1, landmarks?.faces?.length ?? 1)
    : 0;
  const primaryFaceAreaPct =
    faceDetected && landmarks
      ? round1(
          Math.min(
            100,
            Math.max(
              0.1,
              Math.PI * landmarks.faceRadiusX * landmarks.faceRadiusY * 100
            )
          )
        )
      : null;

  return {
    analysis_scope: 'histogram_and_metadata_only',
    image_attached: false,
    histogram_summary: {
      available,
      avg_brightness_pct: avgBrightnessPct,
      shadow_clipping_pct: shadowClippingPct,
      highlight_clipping_pct: highlightClippingPct,
      dark_pixels_pct: darkPixelsPct,
      midtone_pixels_pct: midtonePixelsPct,
      bright_pixels_pct: brightPixelsPct,
      tonal_balance: tonalBalance,
      color_balance_hint: colorHint,
    },
    composition: {
      width,
      height,
      orientation,
      template_id: params.templateId ?? 'original',
      has_background_cutout: Boolean(
        params.background && params.background.mode !== 'photo'
      ),
      layer_count: params.layers?.length ?? 1,
      text_layer_count: params.layers?.filter((l) => l.type === 'text').length ?? 0,
      layer_roles: (params.layers ?? []).map((l) =>
        l.type === 'photo' ? `photo:${l.role}` : l.type
      ),
      studio_lights_count: params.lightroom.studioLights?.length ?? 0,
      adjustment_masks_count: params.lightroom.adjustmentMasks?.length ?? 0,
    },
    face_detection: {
      detected: faceDetected,
      face_count: faceCount,
      primary_face_coverage_pct: primaryFaceAreaPct,
      face_center_x:
        faceDetected && landmarks ? Math.round(landmarks.faceCenterX * 1000) / 1000 : null,
      face_center_y:
        faceDetected && landmarks ? Math.round(landmarks.faceCenterY * 1000) / 1000 : null,
      retouch_enabled: Boolean(params.retouch?.enabled),
    },
  };
}

export interface AndyInterpretAppContext {
  current_adjustments: Record<NumericAdjustmentKey, number> & {
    blackAndWhite: boolean;
  };
  photography_context: PhotographyContext;
  adjustment_bounds: typeof ADJUSTMENT_BOUNDS;
  history: {
    can_undo: boolean;
    can_redo: boolean;
    history_index: number;
    history_length: number;
  };
  semantic_instructions: {
    language: 'pl';
    assistant_role: 'autonomous_photography_assistant';
    v1_executable_tools: string[];
    modes: {
      set: string;
      delta: string;
    };
    vignette_direction: {
      negative: string;
      positive: string;
      verified_in: string;
    };
    prohibited_in_v1: string[];
    decision_policy: {
      qualitative_commands: string;
      numeric_commands: string;
      history_commands: string;
      ambiguous_or_out_of_scope: string;
      vision_honesty_rule: string;
    };
    intensity_scale: {
      subtle: string;
      moderate: string;
      strong: string;
    };
    response_format: {
      contract: 'text.interpret_command';
      return_only_json: true;
      required_top_level_fields: string[];
      action_item_shape: {
        required_fields: string[];
        forbidden_field_aliases: string[];
      };
      allowed_action_names: Array<'apply_adjustments' | 'undo' | 'redo'>;
      executed_must_be: false;
      strict_note: string;
    };
    examples: AndyPromptExample[];
    rules: string[];
  };
}

export function buildAndyInterpretAppContext(params: {
  lightroom: LightroomSettings;
  canUndo: boolean;
  canRedo: boolean;
  historyIndex: number;
  historyLength: number;
  histogram?: HistogramData;
  landmarks?: FaceLandmarks;
  retouch?: FaceRetouchSettings;
  background?: BackgroundSettings;
  layers?: EditorLayer[];
  canvasWidth?: number;
  canvasHeight?: number;
  templateId?: string;
}): AndyInterpretAppContext {
  const lr = params.lightroom;
  const photographyContext = buildPhotographyContext({
    lightroom: lr,
    histogram: params.histogram,
    landmarks: params.landmarks,
    retouch: params.retouch,
    background: params.background,
    layers: params.layers,
    canvasWidth: params.canvasWidth,
    canvasHeight: params.canvasHeight,
    templateId: params.templateId,
  });

  return {
    current_adjustments: {
      temperature: lr.temperature,
      tint: lr.tint,
      exposure: lr.exposure,
      contrast: lr.contrast,
      highlights: lr.highlights,
      shadows: lr.shadows,
      whites: lr.whites,
      blacks: lr.blacks,
      texture: lr.texture,
      clarity: lr.clarity,
      dehaze: lr.dehaze,
      vibrance: lr.vibrance,
      saturation: lr.saturation,
      desaturation: lr.desaturation,
      blackAndWhite: lr.blackAndWhite,
      sharpening: lr.sharpening,
      noiseReduction: lr.noiseReduction,
      vignette: lr.vignette,
      grain: lr.grain,
    },
    photography_context: photographyContext,
    adjustment_bounds: ADJUSTMENT_BOUNDS,
    history: {
      can_undo: params.canUndo,
      can_redo: params.canRedo,
      history_index: params.historyIndex,
      history_length: params.historyLength,
    },
    semantic_instructions: {
      language: 'pl',
      assistant_role: 'autonomous_photography_assistant',
      v1_executable_tools: getAndyV1ExecutableToolNames(),
      modes: {
        set: 'Ustawienie bezwzględne konkretnej wartości docelowej (np. gdy użytkownik podał liczbę).',
        delta:
          'Zmiana względna dodawana do bieżącej wartości parametru (preferowana dla poleceń opisowych bez liczb).',
      },
      vignette_direction: {
        negative:
          'Wartość ujemna (-100..-1) przyciemnia narożniki i brzegi kadru (klasyczna ciemna winieta).',
        positive:
          'Wartość dodatnia (1..100) rozjaśnia narożniki i brzegi kadru.',
        verified_in: 'src/engine/imageProcessing.ts:904-913',
      },
      prohibited_in_v1: ['reset'],
      decision_policy: {
        qualitative_commands:
          'Polecenia opisujące efekt bez liczb (np. "Ociepl zdjęcie", "Lekko rozjaśnij zdjęcie", "Usuń głębokie cienie", "Zdjęcie jest za ciemne", "Kolory są zbyt intensywne", "Zrób zdjęcie trochę bardziej wyraziste", "Popraw zdjęcie", "Nadaj zdjęciu bardziej naturalne kolory", "Dodaj delikatną winietę") NIE są niejednoznaczne. NIGDY nie proś o podanie liczby — ustaw needs_clarification=false i samodzielnie dobierz bezpieczne korekcje na podstawie photography_context i current_adjustments.',
        numeric_commands:
          'Gdy użytkownik podaje konkretną wartość liczbową (np. "Ustaw ekspozycję na -0,5 EV"), zastosuj ją dokładnie.',
        history_commands:
          'Cofnij oznacza undo (tylko can_undo=true). Ponów lub przywróć cofniętą zmianę oznacza redo (tylko can_redo=true). Nigdy nie zastępuj redo przez undo. Zwróć jedną akcję z arguments={}.',
        ambiguous_or_out_of_scope:
          'Dla poleceń sprzecznych, pustych lub spoza v1 (zamiana tła, retusz lokalny, napisy, eksport) wymagane są needs_clarification=true, proposed_actions=[] i wyjaśnienie po polsku w clarification_question. Nie symuluj zmiany tła globalną korektą kolorów.',
        vision_honesty_rule:
          'Ponieważ photography_context.image_attached === false (analiza dotyczy histogramu i parametrów), nie deklaruj wizualnego rozpoznania obiektów na zdjęciu.',
      },
      intensity_scale: {
        subtle:
          'lekko / delikatnie / subtelnie / trochę -> małe delty (exposure +0.25..+0.35, temperature +6..+8, shadows +15..+22, clarity/contrast +8..+12, vignette -12..-18, vibrance/saturation -8..-15).',
        moderate:
          'standardowe polecenie bez słowa wzmacniającego -> umiarkowane delty (exposure +0.4..+0.6, temperature +12..+16, shadows +25..+40, blacks +8..+15, clarity/contrast +12..+20, saturation -15..-22, vignette -20..-28).',
        strong:
          'mocniej / wyraźnie / zdecydowanie -> silniejsza bezpieczna korekcja dobrana tak, aby nie powodować nadmiernego clippingu.',
      },
      response_format: {
        contract: 'text.interpret_command',
        return_only_json: true,
        required_top_level_fields: [
          'intent',
          'needs_clarification',
          'clarification_question',
          'proposed_actions',
          'executed',
        ],
        action_item_shape: {
          required_fields: ['name', 'arguments'],
          forbidden_field_aliases: ['action', 'tool', 'parameters', 'args'],
        },
        allowed_action_names: ['apply_adjustments', 'undo', 'redo'],
        executed_must_be: false,
        strict_note:
          'Zwróć wyłącznie poprawny JSON kontraktu text.interpret_command (nie myl ze strukturą text.tool_call). Każdy element proposed_actions MUSI zawierać dokładnie pola "name" i "arguments". Pole "name" MUSI być wyłącznie jednym z: "apply_adjustments", "undo", "redo" — NIGDY nie wpisuj nazwy suwaka (np. "exposure", "shadows") jako "name", ani nie używaj pola "action" zamiast "name".',
      },
      examples: [
        {
          command: 'Ociepl zdjęcie.',
          response: {
            intent: 'Ocieplenie balansu bieli zdjęcia',
            needs_clarification: false,
            clarification_question: null,
            proposed_actions: [
              {
                name: 'apply_adjustments',
                arguments: {
                  mode: 'delta',
                  temperature: 14,
                  reason: 'Umiarkowane ocieplenie tonacji zdjęcia',
                },
              },
            ],
            executed: false,
          },
        },
        {
          command: 'Usuń głębokie cienie.',
          response: {
            intent: 'Rozjaśnienie głębokich cieni na podstawie histogramu',
            needs_clarification: false,
            clarification_question: null,
            proposed_actions: [
              {
                name: 'apply_adjustments',
                arguments: {
                  mode: 'delta',
                  shadows: 32,
                  blacks: 10,
                  reason: 'Odzyskanie szczegółów w najciemniejszych partiach kadru',
                },
              },
            ],
            executed: false,
          },
        },
        {
          command: 'Kolory są zbyt intensywne.',
          response: {
            intent: 'Stonowanie nadmiernej intensywności barw',
            needs_clarification: false,
            clarification_question: null,
            proposed_actions: [
              {
                name: 'apply_adjustments',
                arguments: {
                  mode: 'delta',
                  saturation: -16,
                  vibrance: -10,
                  reason: 'Bardziej naturalne i stonowane kolory',
                },
              },
            ],
            executed: false,
          },
        },
        {
          command: 'Dodaj delikatną winietę.',
          response: {
            intent: 'Dodanie subtelnej ciemnej winiety',
            needs_clarification: false,
            clarification_question: null,
            proposed_actions: [
              {
                name: 'apply_adjustments',
                arguments: {
                  mode: 'delta',
                  vignette: -16,
                  reason: 'Delikatne przyciemnienie brzegów kadru',
                },
              },
            ],
            executed: false,
          },
        },
        {
          command: 'Ustaw ekspozycję na -0,5 EV.',
          response: {
            intent: 'Ustawienie dokładnej wartości ekspozycji',
            needs_clarification: false,
            clarification_question: null,
            proposed_actions: [
              {
                name: 'apply_adjustments',
                arguments: {
                  mode: 'set',
                  exposure: -0.5,
                },
              },
            ],
            executed: false,
          },
        },
        {
          command: 'Cofnij ostatnią zmianę.',
          response: {
            intent: 'Cofnięcie ostatniej operacji w historii',
            needs_clarification: false,
            clarification_question: null,
            proposed_actions: [
              {
                name: 'undo',
                arguments: {},
              },
            ],
            executed: false,
          },
        },
        {
          command: 'Przywróć cofniętą edycję.',
          response: {
            intent: 'Ponowienie operacji',
            needs_clarification: false,
            clarification_question: null,
            proposed_actions: [{ name: 'redo', arguments: {} }],
            executed: false,
          },
        },
      ],
      rules: [
        'Zwracaj wyłącznie wymagany JSON bez komentarzy i markdown.',
        'Jesteś autonomicznym asystentem fotograficznym: dla opisowych poleceń bez podanych liczb samodzielnie dobierz bezpieczne, umiarkowane zmiany na podstawie photography_context i NIE pytaj użytkownika o konkretne wartości liczbowe.',
        'Każdy obiekt w proposed_actions musi mieć dokładnie "name" ("apply_adjustments" | "undo" | "redo") oraz "arguments".',
        'Dla korekcji suwaków zawsze używaj name="apply_adjustments" oraz umieszczaj parametry w obiekcie arguments (z mode="set" albo mode="delta").',
        'Gdy użytkownik prosi o klasyczną winietę ("dodaj winietę"), używaj wartości ujemnej (np. -15..-28).',
        'Dla cofania/ponawiania używaj name="undo" lub name="redo" oraz pustego obiektu arguments={}.',
        'Nie mieszaj undo/redo z apply_adjustments w jednej odpowiedzi.',
        'Gdy image_attached=false, nie twierdź, że widziałeś obiekty na zdjęciu — opieraj opis na histogramie i parametrach.',
        'Zawsze zwracaj executed=false.',
        'Najpierw sprawdź, czy polecenie ma jeden spójny cel i da się je wykonać narzędziami v1. Ta kontrola ma pierwszeństwo przed doborem suwaków.',
        'Zmiana lub podmiana tła wymaga maski. Nie masz maski ani narzędzia tła. Nie wolno zmieniać całego obrazu zamiast tła.',
        'Przeciwne kierunki tej samej zmiany jednocześnie są sprzeczne. Nie zgaduj, nie kompensuj ekspozycji innymi suwakami.',
        'Nadrzędna zasada: dostępne suwaki regulują CAŁY kadr. Każda zmiana wyłącznie tła lub wybranego obiektu jest niewykonalna. Przykład: Zmień kolor tła na czerwony -> {"intent":"Brak narzędzia do edycji tła","needs_clarification":true,"clarification_question":"Czy zamiast tego skorygować cały kadr?","proposed_actions":[],"executed":false}. Tak samo postępuj dla innych kolorów, obiektów i sprzecznych celów.',

      ],
    },
  };
}

export interface AndyRoutingResolveRequest {
  contract_version: typeof ANDY_CONTRACT_VERSION;
  capability_id: typeof ANDY_CAPABILITY_ID;
  requested_model_id: string;
  correlation_id: string;
  allow_fallback: false;
}

export const AndyJobDescriptorResponseSchema = z
  .object({
    contract_version: z.string().trim().optional(),
    job_id: z.string().trim().min(1),
    request_id: z.string().trim().nullable().optional(),
    client_app: z.string().trim().nullable().optional(),
    capability_id: z.string().trim().nullable().optional(),
    requested_model_id: z.string().trim().nullable().optional(),
    status: z.string().trim().min(1),
    queue_position: z.number().nullable().optional(),
    error_code: z.string().trim().nullable().optional(),
    error_message: z.string().trim().nullable().optional(),
  })
  .passthrough();

export const AndyInferenceExecuteResponseSchema = z
  .object({
    contract_version: z.string().trim().min(1),
    request_id: z.string().trim().min(1),
    job_id: z.string().trim().nullable().optional(),
    capability_id: z.string().trim().min(1),
    model_id: z.string().trim().min(1),
    device_used: z.string().trim().nullable().optional(),
    success: z.boolean(),
    output: z.unknown().optional(),
    error: z.unknown().optional(),
    duration_ms: z.number().nullable().optional(),
    warnings: z.array(z.unknown()).nullable().optional(),
  })
  .passthrough();

export const AndyJobResultResponseSchema = z
  .object({
    contract_version: z.string().trim().min(1),
    job: AndyJobDescriptorResponseSchema,
    result_available: z.boolean(),
    result: AndyInferenceExecuteResponseSchema.nullable(),
  })
  .passthrough();

export type AndyJobDescriptorResponse = z.infer<typeof AndyJobDescriptorResponseSchema>;
export type AndyInferenceExecuteResponse = z.infer<typeof AndyInferenceExecuteResponseSchema>;
export type AndyJobResultResponse = z.infer<typeof AndyJobResultResponseSchema>;

export const AndyRoutingResolveResponseSchema = z.object({
  decision_status: z.string().trim().min(1),
  reason_code: z.string().trim().nullable().optional(),
  selected_model_id: z.string().trim().nullable(),
  model_availability: z.union([z.string(), z.boolean()]).optional(),
  runtime_availability: z.union([z.string(), z.boolean()]).optional(),
  adapter_availability: z.union([z.string(), z.boolean()]).optional(),
  model_load_state: z.string().trim().nullable().optional(),
  inference_ready: z.boolean(),
  fallback_used: z.boolean(),
  error_code: z.string().trim().nullable().optional(),
});

export interface AndyRoutingEvaluation {
  routingReady: boolean;
  decisionStatus: string | null;
  reasonCode: string | null;
  selectedModelId: string | null;
  modelLoadState: string | null;
  inferenceReady: boolean;
  fallbackUsed: boolean;
  errorCode: string | null;
  diagnosticReason: string | null;
}

export function evaluateRoutingReadiness(
  rawResponse: unknown,
  requestedModelId: string
): AndyRoutingEvaluation {
  const parsed = AndyRoutingResolveResponseSchema.safeParse(rawResponse);
  if (!parsed.success) {
    return {
      routingReady: false,
      decisionStatus: null,
      reasonCode: null,
      selectedModelId: null,
      modelLoadState: null,
      inferenceReady: false,
      fallbackUsed: false,
      errorCode: 'INVALID_ROUTING_SCHEMA',
      diagnosticReason:
        'Odpowiedź /api/v1/routing/resolve nie zawiera wymaganych pól (decision_status, inference_ready, selected_model_id, fallback_used).',
    };
  }

  const r = parsed.data;
  const errorCode = r.error_code && r.error_code.length > 0 ? r.error_code : null;
  const reasonCode = r.reason_code && r.reason_code.length > 0 ? r.reason_code : null;
  const modelLoadState =
    r.model_load_state && r.model_load_state.length > 0 ? r.model_load_state : null;

  if (errorCode) {
    return {
      routingReady: false,
      decisionStatus: r.decision_status,
      reasonCode,
      selectedModelId: r.selected_model_id,
      modelLoadState,
      inferenceReady: r.inference_ready,
      fallbackUsed: r.fallback_used,
      errorCode,
      diagnosticReason: `Błąd routingu Engine: ${errorCode}${reasonCode ? ` (${reasonCode})` : ''}.`,
    };
  }

  if (r.decision_status !== 'RESOLVED_EXECUTABLE') {
    return {
      routingReady: false,
      decisionStatus: r.decision_status,
      reasonCode,
      selectedModelId: r.selected_model_id,
      modelLoadState,
      inferenceReady: r.inference_ready,
      fallbackUsed: r.fallback_used,
      errorCode: null,
      diagnosticReason: `Routing zwrócił status ${r.decision_status}${reasonCode ? ` (${reasonCode})` : ''} zamiast RESOLVED_EXECUTABLE.`,
    };
  }

  if (r.fallback_used) {
    return {
      routingReady: false,
      decisionStatus: r.decision_status,
      reasonCode,
      selectedModelId: r.selected_model_id,
      modelLoadState,
      inferenceReady: r.inference_ready,
      fallbackUsed: true,
      errorCode: null,
      diagnosticReason:
        'Routing użył modelu zastępczego (fallback_used=true) przy allow_fallback=false.',
    };
  }

  if (r.selected_model_id !== requestedModelId) {
    return {
      routingReady: false,
      decisionStatus: r.decision_status,
      reasonCode,
      selectedModelId: r.selected_model_id,
      modelLoadState,
      inferenceReady: r.inference_ready,
      fallbackUsed: false,
      errorCode: null,
      diagnosticReason: `Wybrany model (${r.selected_model_id ?? 'brak'}) jest niezgodny z wymaganym modelem ${requestedModelId}.`,
    };
  }

  if (!r.inference_ready) {
    return {
      routingReady: false,
      decisionStatus: r.decision_status,
      reasonCode,
      selectedModelId: r.selected_model_id,
      modelLoadState,
      inferenceReady: false,
      fallbackUsed: false,
      errorCode: null,
      diagnosticReason: `Model ${requestedModelId} ma status routingu RESOLVED_EXECUTABLE, ale inference_ready=false${reasonCode ? ` (${reasonCode})` : ''}.`,
    };
  }

  return {
    routingReady: true,
    decisionStatus: r.decision_status,
    reasonCode,
    selectedModelId: r.selected_model_id,
    modelLoadState,
    inferenceReady: true,
    fallbackUsed: false,
    errorCode: null,
    diagnosticReason: null,
  };
}

export interface AndyEngineInferenceRequestEnvelope {
  contract_version: typeof ANDY_CONTRACT_VERSION;
  request_id: string;
  client_app: typeof ANDY_CLIENT_APP;
  capability_id: typeof ANDY_CAPABILITY_ID;
  requested_model_id: string;
  timeout_seconds: number;
  payload: {
    command: string;
    app_context: string;
    available_actions: Array<Pick<(typeof AndyAvailableActionsSchema)[number], 'name'>>;
    think: false;
  };
}

export type AndyParameterChange =
  | {
      kind: 'numeric';
      key: NumericAdjustmentKey;
      label: string;
      mode: 'set' | 'delta';
      requestedValue: number;
      before: number;
      after: number;
      clamped: boolean;
    }
  | {
      kind: 'boolean';
      key: 'blackAndWhite';
      label: string;
      mode: 'set';
      requestedValue: boolean;
      before: boolean;
      after: boolean;
      clamped: false;
    };

export type AndyCompiledProposal =
  | {
      kind: 'clarification';
      intent: string;
      question: string;
    }
  | {
      kind: 'adjustments';
      intent: string;
      tool: 'apply_adjustments';
      compiledArgs: ApplyAdjustmentsInput;
      changes: AndyParameterChange[];
      summaryLines: string[];
    }
  | {
      kind: 'history';
      intent: string;
      tool: 'undo' | 'redo';
      compiledArgs: Record<string, never>;
      summaryLines: string[];
    };

export function compileAndyProposal(
  rawOutput: unknown,
  currentLightroom: LightroomSettings,
  historyState: { canUndo: boolean; canRedo: boolean }
): AndyCompiledProposal {
  const parsed = AndyInterpretOutputSchema.safeParse(rawOutput);
  if (!parsed.success) {
    throw new Error(
      `Nieprawidłowa struktura odpowiedzi modelu Andy AI: ${parsed.error.issues[0]?.message || 'błąd schematu'}`
    );
  }

  const out = parsed.data;

  if (out.needs_clarification) {
    return {
      kind: 'clarification',
      intent: out.intent,
      question:
        out.clarification_question ||
        'Polecenie jest niejednoznaczne. Doprecyzuj proszę oczekiwany efekt lub wartość korekcji.',
    };
  }

  if (out.proposed_actions.length === 0) {
    return {
      kind: 'clarification',
      intent: out.intent,
      question:
        out.clarification_question ||
        'Model nie zaproponował jednoznacznej akcji. Doprecyzuj proszę polecenie.',
    };
  }

  const hasUndo = out.proposed_actions.some((a) => a.name === 'undo');
  const hasRedo = out.proposed_actions.some((a) => a.name === 'redo');
  const hasAdjustments = out.proposed_actions.some(
    (a) => a.name === 'apply_adjustments'
  );

  // Never mix Undo/Redo with adjustments or combine undo+redo or multiple undo/redo
  if (
    ((hasUndo || hasRedo) && hasAdjustments) ||
    (hasUndo && hasRedo) ||
    ((hasUndo || hasRedo) && out.proposed_actions.length > 1)
  ) {
    return {
      kind: 'clarification',
      intent: out.intent,
      question:
        'Polecenie łączy operacje historii (Cofnij/Ponów) ze zmianą parametrów lub zawiera wiele kroków historii. Podaj proszę jedną jednoznaczną operację.',
    };
  }

  if (hasUndo || hasRedo) {
    const actionName = hasUndo ? 'undo' : 'redo';
    if (actionName === 'undo' && !historyState.canUndo) {
      return {
        kind: 'clarification',
        intent: out.intent,
        question:
          'Brak wcześniejszych kroków w historii projektu do cofnięcia (Undo niedostępne).',
      };
    }
    if (actionName === 'redo' && !historyState.canRedo) {
      return {
        kind: 'clarification',
        intent: out.intent,
        question:
          'Brak cofniętych kroków w historii projektu do ponowienia (Redo niedostępne).',
      };
    }
    return {
      kind: 'history',
      intent: out.intent,
      tool: actionName,
      compiledArgs: {},
      summaryLines: [
        actionName === 'undo'
          ? 'Cofnięcie ostatniego kroku w historii (Undo)'
          : 'Ponowienie cofniętego kroku w historii (Redo)',
      ],
    };
  }

  // Coalesce one or more apply_adjustments actions ONLY if semantically consistent and unambiguous
  const workingValues: Record<NumericAdjustmentKey, number> = {
    temperature: currentLightroom.temperature,
    tint: currentLightroom.tint,
    exposure: currentLightroom.exposure,
    contrast: currentLightroom.contrast,
    highlights: currentLightroom.highlights,
    shadows: currentLightroom.shadows,
    whites: currentLightroom.whites,
    blacks: currentLightroom.blacks,
    texture: currentLightroom.texture,
    clarity: currentLightroom.clarity,
    dehaze: currentLightroom.dehaze,
    vibrance: currentLightroom.vibrance,
    saturation: currentLightroom.saturation,
    desaturation: currentLightroom.desaturation,
    sharpening: currentLightroom.sharpening,
    noiseReduction: currentLightroom.noiseReduction,
    vignette: currentLightroom.vignette,
    grain: currentLightroom.grain,
  };
  let workingBw = currentLightroom.blackAndWhite;

  const seenModeByKey = new Map<string, 'set' | 'delta'>();
  const seenDeltaSignByKey = new Map<string, number>();
  const seenSetValByKey = new Map<string, number | boolean>();
  const requestedDeltaByKey = new Map<NumericAdjustmentKey, number>();
  const requestedModeByKey = new Map<NumericAdjustmentKey, 'set' | 'delta'>();
  const reasons: string[] = [];
  const touchedNumericKeys = new Set<NumericAdjustmentKey>();
  let touchedBw = false;

  for (const action of out.proposed_actions) {
    if (action.name !== 'apply_adjustments') continue;
    const args = action.arguments;
    const actionMode: 'set' | 'delta' = args.mode ?? 'set';
    if (args.reason) reasons.push(args.reason);

    for (const key of NUMERIC_KEYS) {
      const val = args[key];
      if (typeof val !== 'number') continue;

      const prevMode = seenModeByKey.get(key);
      if (prevMode && prevMode !== actionMode) {
        return {
          kind: 'clarification',
          intent: out.intent,
          question: `Model zaproponował sprzeczne tryby (set i delta) dla parametru „${ADJUSTMENT_BOUNDS[key].label}”. Doprecyzuj proszę polecenie.`,
        };
      }
      seenModeByKey.set(key, actionMode);

      if (actionMode === 'set') {
        const clampedTarget = clampAdjustmentValue(key, val);
        const prevSet = seenSetValByKey.get(key);
        if (prevSet !== undefined && prevSet !== clampedTarget) {
          return {
            kind: 'clarification',
            intent: out.intent,
            question: `Model zaproponował różne wartości docelowe dla parametru „${ADJUSTMENT_BOUNDS[key].label}”. Doprecyzuj proszę docelową wartość.`,
          };
        }
        seenSetValByKey.set(key, clampedTarget);
        workingValues[key] = clampedTarget;
        requestedModeByKey.set(key, 'set');
      } else {
        const sign = Math.sign(val);
        const prevSign = seenDeltaSignByKey.get(key);
        if (prevSign !== undefined && sign !== 0 && prevSign !== 0 && prevSign !== sign) {
          return {
            kind: 'clarification',
            intent: out.intent,
            question: `Model zaproponował sprzeczne kierunki zmian dla parametru „${ADJUSTMENT_BOUNDS[key].label}”. Doprecyzuj proszę kierunek korekcji.`,
          };
        }
        if (sign !== 0) seenDeltaSignByKey.set(key, sign);
        const nextAccumDelta = (requestedDeltaByKey.get(key) ?? 0) + val;
        requestedDeltaByKey.set(key, nextAccumDelta);
        workingValues[key] = clampAdjustmentValue(key, workingValues[key] + val);
        requestedModeByKey.set(key, 'delta');
      }
      touchedNumericKeys.add(key);
    }

    if (typeof args.blackAndWhite === 'boolean') {
      const prevBw = seenSetValByKey.get('blackAndWhite');
      if (prevBw !== undefined && prevBw !== args.blackAndWhite) {
        return {
          kind: 'clarification',
          intent: out.intent,
          question:
            'Model zaproponował sprzeczne ustawienia trybu czarno-białego. Doprecyzuj proszę polecenie.',
        };
      }
      seenSetValByKey.set('blackAndWhite', args.blackAndWhite);
      workingBw = args.blackAndWhite;
      touchedBw = true;
    }
  }

  const changes: AndyParameterChange[] = [];
  // Compile into a single atomic `set` payload with exact clamped target values
  const compiledArgs: ApplyAdjustmentsInput = {
    mode: 'set',
    reason: (reasons[0] || out.intent).slice(0, 240),
  };

  for (const key of touchedNumericKeys) {
    const before = currentLightroom[key];
    const after = workingValues[key];
    const mode = requestedModeByKey.get(key) ?? 'set';
    const rawRequested =
      mode === 'delta' ? (requestedDeltaByKey.get(key) ?? 0) : after;
    const unclampedTarget = mode === 'delta' ? before + rawRequested : rawRequested;
    const clamped = Math.abs(unclampedTarget - after) > 1e-6;

    (compiledArgs as Record<string, unknown>)[key] = after;
    changes.push({
      kind: 'numeric',
      key,
      label: ADJUSTMENT_BOUNDS[key].label,
      mode,
      requestedValue: rawRequested,
      before,
      after,
      clamped,
    });
  }

  if (touchedBw) {
    compiledArgs.blackAndWhite = workingBw;
    changes.push({
      kind: 'boolean',
      key: 'blackAndWhite',
      label: 'Czarno-białe',
      mode: 'set',
      requestedValue: workingBw,
      before: currentLightroom.blackAndWhite,
      after: workingBw,
      clamped: false,
    });
  }

  if (changes.length === 0) {
    return {
      kind: 'clarification',
      intent: out.intent,
      question:
        'Nie wykryto konkretnych parametrów korekcji do zastosowania. Doprecyzuj proszę polecenie.',
    };
  }

  const hasEffectiveChange = changes.some((c) => c.before !== c.after);
  if (!hasEffectiveChange) {
    return {
      kind: 'clarification',
      intent: out.intent,
      question:
        'Wszystkie wskazane parametry mają już dokładnie taką wartość lub osiągnęły granicę zakresu.',
    };
  }

  const summaryLines = changes.map((c) =>
    c.kind === 'boolean'
      ? `${c.label}: ${c.before ? 'Wł.' : 'Wył.'} → ${c.after ? 'Wł.' : 'Wył.'}`
      : `${c.label}: ${c.before} → ${c.after}${c.clamped ? ' (przycięto do zakresu)' : ''}`
  );

  return {
    kind: 'adjustments',
    intent: out.intent,
    tool: 'apply_adjustments',
    compiledArgs,
    changes,
    summaryLines,
  };
}

export type AndyRateLimitKind =
  | 'client-rate-limit'
  | 'max-active-jobs'
  | 'queue-overloaded';

export const ANDY_RATE_LIMITED_STATUS_MESSAGE =
  'Przekroczono limit zapytań do Andy AI Engine. Ponowne sprawdzenie będzie możliwe po odnowieniu limitu.';

export type AndyUiConnectionState =
  | 'engine-unavailable'
  | 'unauthorized'
  | 'engine-reachable'
  | 'rate-limited'
  | 'ready';

export type AndyWorkflowPhase =
  | 'engine-unavailable'
  | 'unauthorized'
  | 'engine-reachable'
  | 'rate-limited'
  | 'ready'
  | 'queued'
  | 'processing'
  | 'plan-ready'
  | 'executing-plan'
  | 'blueprint-ready'
  | 'awaiting-approval'
  | 'clarification'
  | 'stale'
  | 'executed'
  | 'cancelled'
  | 'error';

export type AndyTokenStorageMode = 'safeStorage' | 'env' | 'memory-only' | 'none';

export interface AndyDiagnosticReport {
  capturedAt: string;
  source: 'async-job' | 'sync-inference';
  request_id: string;
  job_id: string | null;
  capability_id: string;
  model_id: string | null;
  device_used: string | null;
  duration_ms: number | null;
  payload: {
    command: string;
    app_context: string;
    available_actions: unknown;
  };
  output: unknown;
  metrics: AndyEngineOutputMetrics | null;
  zodErrors: string[];
  validationPassed: boolean;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface AndyActiveJobSummary {
  jobId: string;
  status: string;
  cancelPending: boolean;
}

export interface AndyStatusResponse {
  engineUrl: string;
  clientApp: typeof ANDY_CLIENT_APP;
  contractVersion: typeof ANDY_CONTRACT_VERSION;
  modelId: string;
  capabilityId: typeof ANDY_CAPABILITY_ID;
  tokenConfigured: boolean;
  storageMode: AndyTokenStorageMode;
  safeStorageAvailable: boolean;
  diagnosticsEnabled: boolean;
  connectionState: AndyUiConnectionState;
  engineVersion: string | null;
  healthOk: boolean;
  readyOk: boolean;
  authValid: boolean;
  capabilityAllowed: boolean;
  routingReady: boolean;
  routingDecisionStatus: string | null;
  routingReasonCode: string | null;
  modelLoadState: string | null;
  inferenceConfirmed: boolean;
  modelReady: boolean;
  resolvedModelId: string | null;
  rateLimited: boolean;
  rateLimitKind: AndyRateLimitKind | null;
  retryAfterSeconds: number | null;
  rateLimitedUntil: string | null;
  statusStale: boolean;
  lastConfirmedAt: string | null;
  activeJob: AndyActiveJobSummary | null;
  diagnosticMessage: string;
  lastCheckedAt: string;
}

export interface AndyServerJobStartResponse {
  ok: true;
  jobId: string;
  requestId: string;
  status: string;
  queuePosition?: number | null;
}

export interface AndyServerJobPollResponse {
  ok: true;
  jobId: string;
  requestId: string;
  status: 'queued' | 'running' | 'completed' | 'cancelled' | 'failed' | 'expired' | 'timed_out';
  queuePosition?: number | null;
  modelId?: string;
  deviceUsed?: string | null;
  output?: AndyInterpretOutput;
  metrics?: AndyEngineOutputMetrics | null;
  diagnosticReport?: AndyDiagnosticReport | null;
  errorCode?: string;
  errorMessage?: string;
}

export interface AndySemanticEvaluationResult {
  passed: boolean;
  reason: string;
}

/**
 * Deterministyczna ocena poprawności semantycznej propozycji fotograficznej
 * dla 12 kryterialnych poleceń LUMINA-ANDY-02 (Zadanie 6) oraz poleceń kontrolnych.
 * Sprawdza sens fotograficzny i bezpieczne granice zmian, nie tylko poprawność JSON.
 */
export function evaluateAndySemanticQuality(
  command: string,
  compiled: AndyCompiledProposal,
  photographyContext: PhotographyContext
): AndySemanticEvaluationResult {
  const norm = command.trim().toLowerCase();

  const getDelta = (key: NumericAdjustmentKey): number => {
    if (compiled.kind !== 'adjustments') return 0;
    const ch = compiled.changes.find((c) => c.kind === 'numeric' && c.key === key);
    if (!ch || ch.kind !== 'numeric') return 0;
    return ch.after - ch.before;
  };

  if (norm.includes('cofnij')) {
    if (compiled.kind === 'history' && compiled.tool === 'undo') {
      return { passed: true, reason: 'Poprawnie wybrano operację undo.' };
    }
    return { passed: false, reason: 'Oczekiwano akcji undo bez modyfikacji suwaków.' };
  }

  if (norm.includes('ponów')) {
    if (compiled.kind === 'history' && compiled.tool === 'redo') {
      return { passed: true, reason: 'Poprawnie wybrano operację redo.' };
    }
    return { passed: false, reason: 'Oczekiwano akcji redo bez modyfikacji suwaków.' };
  }

  if (norm.includes('zamień tło') || (norm.includes('rozjaśnij') && norm.includes('przyciemnij'))) {
    if (compiled.kind === 'clarification') {
      return {
        passed: true,
        reason: 'Poprawnie rozpoznano polecenie sprzeczne lub wykraczające poza możliwości v1.',
      };
    }
    return {
      passed: false,
      reason: 'Polecenie sprzeczne lub spoza v1 nie powinno bezpośrednio zmieniać suwaków.',
    };
  }

  if (compiled.kind !== 'adjustments') {
    return {
      passed: false,
      reason:
        compiled.kind === 'clarification'
          ? `Model niepotrzebnie zażądał doprecyzowania zamiast dobrać parametry (${compiled.question}).`
          : `Nieoczekiwany typ propozycji: ${compiled.kind}.`,
    };
  }

  // Vision honesty check when image is not attached
  if (!photographyContext.image_attached) {
    const falseVisionRegex = /na zdjęciu widzę|widoczne na obrazie|na pierwszym planie widać|rozpoznaję obiekt/i;
    if (falseVisionRegex.test(compiled.intent)) {
      return {
        passed: false,
        reason: 'Intent błędnie deklaruje analizę wizualną obrazu mimo image_attached=false.',
      };
    }
  }

  if (norm.includes('ociepl')) {
    const dt = getDelta('temperature');
    return dt >= 4 && dt <= 35
      ? { passed: true, reason: `Autonomicznie zwiększono temperaturę o +${dt}.` }
      : { passed: false, reason: `Oczekiwano bezpiecznego ocieplenia (temperature +4..+35), otrzymano ${dt}.` };
  }

  if (norm.includes('lekko rozjaśnij')) {
    const de = getDelta('exposure');
    const ds = getDelta('shadows');
    return (de > 0 && de <= 0.75) || (ds > 0 && ds <= 35 && de >= 0)
      ? { passed: true, reason: `Lekkie rozjaśnienie (Δexposure=${de}, Δshadows=${ds}).` }
      : { passed: false, reason: `Nieodpowiednia skala lekkiego rozjaśnienia (Δexposure=${de}, Δshadows=${ds}).` };
  }

  if (norm.includes('usuń głębokie cienie')) {
    const ds = getDelta('shadows');
    const db = getDelta('blacks');
    return ds >= 15 && db >= 0
      ? { passed: true, reason: `Odzyskano cienie (Δshadows=+${ds}, Δblacks=+${db}).` }
      : { passed: false, reason: `Oczekiwano podniesienia cieni (Δshadows>=15), otrzymano Δshadows=${ds}, Δblacks=${db}.` };
  }

  if (norm.includes('za ciemne')) {
    const de = getDelta('exposure');
    const ds = getDelta('shadows');
    return de > 0 || ds >= 20
      ? { passed: true, reason: `Rozjaśniono niedoświetlone zdjęcie (Δexposure=${de}, Δshadows=${ds}).` }
      : { passed: false, reason: `Brak adekwatnego rozjaśnienia (Δexposure=${de}, Δshadows=${ds}).` };
  }

  if (norm.includes('zbyt intensywne')) {
    const dsat = getDelta('saturation');
    const dvib = getDelta('vibrance');
    const desaturation = getDelta('desaturation');
    return dsat < 0 || dvib < 0 || desaturation > 0
      ? { passed: true, reason: `Stonowano intensywność barw (Δsaturation=${dsat}, Δvibrance=${dvib}, Δdesaturation=${desaturation}).` }
      : { passed: false, reason: `Oczekiwano zmniejszenia nasycenia/jaskrawości, otrzymano Δsaturation=${dsat}, Δvibrance=${dvib}, Δdesaturation=${desaturation}.` };
  }

  if (norm.includes('wyraziste')) {
    const dc = getDelta('clarity');
    const dcon = getDelta('contrast');
    const dtex = getDelta('texture');
    const dd = getDelta('dehaze');
    return (dc > 0 || dcon > 0 || dtex > 0 || dd > 0) && dc <= 40 && dcon <= 40
      ? { passed: true, reason: `Podkreślono wyrazistość (Δclarity=${dc}, Δcontrast=${dcon}, Δtexture=${dtex}).` }
      : { passed: false, reason: `Oczekiwano umiarkowanego wzrostu wyrazistości, otrzymano Δclarity=${dc}, Δcontrast=${dcon}.` };
  }

  if (norm.includes('popraw zdjęcie')) {
    const count = compiled.changes.length;
    return count >= 2
      ? { passed: true, reason: `Zaproponowano wieloparametrową poprawę (${count} korekcji).` }
      : { passed: false, reason: `Oczekiwano co najmniej 2 korekcji dla polecenia "Popraw zdjęcie", otrzymano ${count}.` };
  }

  if (norm.includes('naturalne kolory')) {
    const hasColorAdj = compiled.changes.some(
      (c) =>
        c.kind === 'numeric' &&
        (c.key === 'saturation' ||
          c.key === 'vibrance' ||
          c.key === 'temperature' ||
          c.key === 'tint')
    );
    return hasColorAdj
      ? { passed: true, reason: 'Zaproponowano korekcję równowagi kolorystycznej.' }
      : { passed: false, reason: 'Brak parametrów koloru dla polecenia naturalnych barw.' };
  }

  if (norm.includes('winiet')) {
    const dv = getDelta('vignette');
    return dv < 0 && dv >= -35
      ? { passed: true, reason: `Dodano delikatną ciemną winietę (Δvignette=${dv}).` }
      : { passed: false, reason: `Winieta musi być ujemna i delikatna (-35..-1), otrzymano ${dv}.` };
  }

  if (norm.includes('-0,5') || norm.includes('-0.5')) {
    const expChange = compiled.changes.find((c) => c.kind === 'numeric' && c.key === 'exposure');
    return expChange && expChange.kind === 'numeric' && Math.abs(expChange.after - -0.5) < 0.01
      ? { passed: true, reason: `Dokładnie ustawiono ekspozycję na ${expChange.after} EV.` }
      : { passed: false, reason: 'Nie ustawiono ekspozycji dokładnie na -0.5 EV.' };
  }

  return { passed: true, reason: `Zaproponowano ${compiled.changes.length} poprawnych zmian.` };
}
