import { z } from 'zod';
import {
  ADJUSTMENT_BOUNDS,
  ApplyAdjustmentsInput,
  NumericAdjustmentKey,
} from './mcpContract';
import type {
  AndyCompiledProposal,
  AndyParameterChange,
} from './andyEngineContract';
import { FaceLandmarks, LightroomSettings } from '../types/editor';

export type TaskRouteKind =
  | 'deterministic'
  | 'automatic-photo'
  | 'creative-plan'
  | 'creative-studio-blueprint';

export const CREATIVE_EXECUTOR_TOOL_NAMES = [
  'birefnet_segmentation',
  'background_replace',
  'apply_adjustments',
] as const;

export type CreativeExecutorToolName = (typeof CREATIVE_EXECUTOR_TOOL_NAMES)[number];

export const CREATIVE_BLUEPRINT_PLANNED_TOOLS = [
  'templates_and_presets',
  'crop_and_framing',
  'text_overlay',
] as const;

export type CreativeBlueprintPlannedToolName =
  (typeof CREATIVE_BLUEPRINT_PLANNED_TOOLS)[number];

const HEX_COLOR_REGEX = /^#[0-9A-Fa-f]{6}$/;

function clampAdjustmentValue(key: NumericAdjustmentKey, val: number): number {
  const b = ADJUSTMENT_BOUNDS[key];
  const clamped = Math.max(b.min, Math.min(b.max, val));
  return b.step < 1 ? Math.round(clamped * 100) / 100 : Math.round(clamped);
}

const NUMERIC_KEYS = Object.keys(ADJUSTMENT_BOUNDS) as NumericAdjustmentKey[];
const creativeNumericAdjustmentShape = Object.fromEntries(
  NUMERIC_KEYS.map((key) => {
    const b = ADJUSTMENT_BOUNDS[key];
    return [key, z.number().finite().min(b.min).max(b.max).optional()];
  })
) as Record<NumericAdjustmentKey, z.ZodOptional<z.ZodNumber>>;

export const BiRefNetStepArgsSchema = z
  .object({
    targetRole: z.enum(['main', 'subject-cutout', 'active']).default('main'),
    guidedMatting: z.boolean().default(true),
    smooth: z.number().finite().min(0).max(10).default(0),
    feather: z.number().finite().min(0).max(20).default(0),
    defringe: z.number().finite().min(0).max(100).default(25),
    expand: z.number().finite().min(-10).max(10).default(0),
    reuseExistingMask: z.boolean().default(true),
  })
  .strict();

export type BiRefNetStepArgs = z.infer<typeof BiRefNetStepArgsSchema>;

export const BackgroundReplaceStepArgsSchema = z
  .object({
    mode: z.enum(['solid', 'gradient', 'transparent']),
    solidColor: z.string().regex(HEX_COLOR_REGEX, 'Wymagany kolor w formacie #RRGGBB'),
    gradientType: z.enum(['linear', 'radial']).optional(),
    gradientAngle: z.number().finite().min(0).max(360).optional(),
    gradientStops: z
      .array(z.string().regex(HEX_COLOR_REGEX))
      .min(2)
      .max(3)
      .optional(),
    subjectOutlineWidth: z.number().finite().min(0).max(24).default(0),
    subjectOutlineColor: z.string().regex(HEX_COLOR_REGEX).default('#FFFFFF'),
    subjectShadowBlur: z.number().finite().min(0).max(60).default(18),
    subjectShadowOpacity: z.number().finite().min(0).max(100).default(32),
    subjectShadowOffsetY: z.number().finite().min(-30).max(40).default(10),
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

export type BackgroundReplaceStepArgs = z.infer<typeof BackgroundReplaceStepArgsSchema>;

export const CreativeApplyAdjustmentsArgsSchema = z
  .object({
    ...creativeNumericAdjustmentShape,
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
export type CreativeApplyAdjustmentsArgs = z.infer<typeof CreativeApplyAdjustmentsArgsSchema>;

// === ZADANIE 5: REAL ZOD SCHEMAS FOR CREATIVE STUDIO (YOUTUBE THUMBNAIL) ===

export const TemplatesAndPresetsArgsSchema = z
  .object({
    templateId: z.enum([
      'yt-thumb',
      'youtube-16-9',
      'reels-9-16',
      'fb-ads-link',
      'fb-ads-square',
      'fb-ig-portrait',
    ]),
    width: z.number().int().min(320).max(7680),
    height: z.number().int().min(180).max(4320),
    safeZone: z.enum(['youtube', 'reels', 'fb-ads']).optional(),
    presetId: z.string().trim().min(1).max(80).optional(),
  })
  .strict();

export type TemplatesAndPresetsArgs = z.infer<typeof TemplatesAndPresetsArgsSchema>;

export const CropAndFramingArgsSchema = z
  .object({
    targetRole: z.enum(['main', 'subject-cutout', 'active']).default('main'),
    targetAspect: z.enum(['16:9', '9:16', '1:1', '4:5', '1.91:1']),
    subjectAnchor: z.enum(['left', 'center', 'right']),
    preserveFaceHeadroom: z.boolean().default(true),
    cropBox: z
      .object({
        x: z.number().finite().min(0).max(1),
        y: z.number().finite().min(0).max(1),
        w: z.number().finite().gt(0.05).max(1),
        h: z.number().finite().gt(0.05).max(1),
      })
      .strict(),
    rotationDegrees: z.number().finite().min(-45).max(45).default(0),
  })
  .strict()
  .refine((v) => v.cropBox.x + v.cropBox.w <= 1.0001 && v.cropBox.y + v.cropBox.h <= 1.0001, {
    message: 'cropBox wykracza poza znormalizowany kadr [0..1].',
  });

export type CropAndFramingArgs = z.infer<typeof CropAndFramingArgsSchema>;

export const TextOverlayArgsSchema = z
  .object({
    text: z.string().trim().min(1).max(120),
    fontFamily: z.string().trim().min(1).max(80).default('Montserrat'),
    fontSize: z.number().finite().min(16).max(260).default(92),
    fontWeight: z.number().int().min(300).max(900).default(800),
    uppercase: z.boolean().default(true),
    align: z.enum(['left', 'center', 'right']).default('left'),
    color: z.string().regex(HEX_COLOR_REGEX).default('#FFFFFF'),
    strokeWidth: z.number().finite().min(0).max(24).default(6),
    strokeColor: z.string().regex(HEX_COLOR_REGEX).default('#09090B'),
    shadowBlur: z.number().finite().min(0).max(60).default(18),
    shadowColor: z.string().regex(HEX_COLOR_REGEX).default('#000000'),
    bgEnabled: z.boolean().default(false),
    bgColor: z.string().regex(HEX_COLOR_REGEX).default('#E11D48'),
    xNormalized: z.number().finite().min(0.05).max(0.95),
    yNormalized: z.number().finite().min(0.05).max(0.95),
    safeMarginPct: z.number().finite().min(4).max(18).default(8),
  })
  .strict();

export type TextOverlayArgs = z.infer<typeof TextOverlayArgsSchema>;

// === MULTI-STEP CREATIVE PLAN SCHEMAS (ZADANIE 2) ===

export const CreativePlanStepSchema = z.discriminatedUnion('tool', [
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('birefnet_segmentation'),
      arguments: BiRefNetStepArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8),
      preconditions: z.array(z.string().trim().min(1)).max(8),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('background_replace'),
      arguments: BackgroundReplaceStepArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8),
      preconditions: z.array(z.string().trim().min(1)).max(8),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('apply_adjustments'),
      arguments: CreativeApplyAdjustmentsArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8),
      preconditions: z.array(z.string().trim().min(1)).max(8),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
]);

export type CreativePlanStep = z.infer<typeof CreativePlanStepSchema>;

export const CreativeExecutionPlanSchema = z
  .object({
    plan_id: z.string().trim().min(1).max(80),
    request_id: z.string().trim().min(1).max(100),
    goal: z.string().trim().min(1).max(320),
    route: z.literal('creative-plan'),
    planner_source: z.enum(['qwen-assisted', 'deterministic-router']),
    requires_preview: z.literal(true),
    estimated_qwen_calls: z.number().int().min(0).max(1),
    steps: z.array(CreativePlanStepSchema).min(1).max(8),
  })
  .strict();

export type CreativeExecutionPlan = z.infer<typeof CreativeExecutionPlanSchema>;

export type CreativeStepStatus =
  | 'pending'
  | 'running'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'rolled_back'
  | 'cancelled';

export interface CreativeStepExecutionResult {
  stepId: string;
  title: string;
  tool: CreativeExecutorToolName;
  status: CreativeStepStatus;
  durationMs: number;
  summary: string;
  skipReason?: string;
  errorMessage?: string;
}

export interface CreativePerformanceMetrics {
  contextBuildMs: number;
  qwenInferenceMs: number;
  planValidationMs: number;
  birefnetMs: number;
  previewRenderMs: number;
  totalMs: number;
  qwenCallCount: number;
  vramInfo: string;
}

export type CreativeTransactionStatus =
  | 'IDLE'
  | 'EXECUTING'
  | 'PREVIEW_READY'
  | 'COMMITTING'
  | 'COMMITTED'
  | 'DISCARDING'
  | 'DISCARDED'
  | 'CANCELLING'
  | 'CANCELLED'
  | 'FAILED'
  | 'ROLLED_BACK';

export interface CreativeTransactionTransition {
  from: CreativeTransactionStatus;
  to: CreativeTransactionStatus;
  at: string;
  reason?: string;
}

export interface CreativeTransactionDiagnostics {
  sessionId: string;
  planId: string;
  requestId: string;
  status: CreativeTransactionStatus;
  transitions: CreativeTransactionTransition[];
  stateRevisionBefore: number | null;
  stateRevisionAfter: number | null;
  historyIndexBefore: number | null;
  historyIndexAfter: number | null;
  createdAt: string;
  updatedAt: string;
  committedAt: string | null;
  rollbackSource: string | null;
  staleReason: string | null;
  preSnapshotHash: string | null;
  postSnapshotHash: string | null;
  finalRuntimeHash: string | null;
}

export function computeSnapshotChecksum(snapshot: unknown): string {
  const json = JSON.stringify(snapshot) ?? 'null';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < json.length; i += 1) {
    const code = json.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 ^= code + ((i & 0xff) << 3);
    h2 = Math.imul(h2, 0x85ebca6b) >>> 0;
  }
  return `fnv1a-${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}`;
}

export interface CreativeExecutionReport {
  sessionId?: string;
  transactionStatus?: CreativeTransactionStatus;
  planId: string;
  requestId: string;
  status: 'preview-ready' | 'committed' | 'discarded' | 'cancelled' | 'failed';
  steps: CreativeStepExecutionResult[];
  rollbackPerformed: boolean;
  undoStepCreated: boolean;
  errorCode?: string;
  errorMessage?: string;
  metrics: CreativePerformanceMetrics;
  transactionDiagnostics?: CreativeTransactionDiagnostics;
}

export interface CreativeStudioBlueprintStep {
  step_id: string;
  title: string;
  tool: CreativeExecutorToolName | CreativeBlueprintPlannedToolName;
  implementedInExecutor: boolean;
  arguments: Record<string, unknown>;
  dependencies: string[];
  preconditions: string[];
  expected_result: string;
}

export interface CreativeStudioBlueprint {
  blueprintId: string;
  goal: string;
  targetFormat: {
    templateId: 'yt-thumb';
    width: 1280;
    height: 720;
    ratioLabel: '16:9';
    safeZone: 'youtube';
    safeMarginPct: number;
    cornerAvoidanceNotes: string[];
  };
  compositionAnalysis: {
    sourceWidth: number;
    sourceHeight: number;
    faceDetected: boolean;
    recommendedSubjectSide: 'left' | 'right';
    recommendedTextSide: 'left' | 'right';
  };
  executableStepsCount: number;
  missingExecutableTools: CreativeBlueprintPlannedToolName[];
  steps: CreativeStudioBlueprintStep[];
}

export interface CreativeBackgroundSpec {
  mode: 'solid' | 'gradient' | 'transparent';
  solidColor: string;
  gradientType?: 'linear' | 'radial';
  gradientAngle?: number;
  gradientStops?: [string, string] | [string, string, string];
  labelPl: string;
}

export interface TaskRouterContext {
  canUndo: boolean;
  canRedo: boolean;
  hasActivePhoto: boolean;
  hasExistingMask: boolean;
  currentLightroom: LightroomSettings;
  canvasWidth: number;
  canvasHeight: number;
  templateId: string;
  landmarks?: FaceLandmarks;
}

export type TaskRouterResult =
  | {
      route: 'deterministic';
      reason: string;
      estimatedQwenCalls: 0;
      proposal: AndyCompiledProposal;
    }
  | {
      route: 'automatic-photo';
      reason: string;
      estimatedQwenCalls: 1;
    }
  | {
      route: 'creative-plan';
      reason: string;
      estimatedQwenCalls: 0 | 1;
      backgroundSpec: CreativeBackgroundSpec;
      wantsLightingMatch: boolean;
      wantsWarmTone: boolean;
      wantsCoolTone: boolean;
    }
  | {
      route: 'creative-studio-blueprint';
      reason: string;
      estimatedQwenCalls: 0;
      blueprint: CreativeStudioBlueprint;
    };

const POLISH_COLOR_MAP: Array<{
  pattern: RegExp;
  spec: CreativeBackgroundSpec;
}> = [
  {
    pattern: /(niebiesk|błękit|azure|chabrow|kobalt)/i,
    spec: {
      mode: 'solid',
      solidColor: '#1D4ED8',
      labelPl: 'studyjny niebieski (#1D4ED8)',
    },
  },
  {
    pattern: /(granat|ciemnoniebiesk|navy)/i,
    spec: {
      mode: 'solid',
      solidColor: '#0F2964',
      labelPl: 'głęboki granat (#0F2964)',
    },
  },
  {
    pattern: /(biał|biel|jasne studio)/i,
    spec: {
      mode: 'solid',
      solidColor: '#F4F4F5',
      labelPl: 'czyste białe tło (#F4F4F5)',
    },
  },
  {
    pattern: /(czarn|ciemne studio|mroczn)/i,
    spec: {
      mode: 'solid',
      solidColor: '#0F172A',
      labelPl: 'ciemne tło studyjne (#0F172A)',
    },
  },
  {
    pattern: /(szar|grafit|neutraln)/i,
    spec: {
      mode: 'solid',
      solidColor: '#334155',
      labelPl: 'neutralny grafit (#334155)',
    },
  },
  {
    pattern: /(czerw|bord|szkarłat)/i,
    spec: {
      mode: 'solid',
      solidColor: '#B91C1C',
      labelPl: 'głęboka czerwień (#B91C1C)',
    },
  },
  {
    pattern: /(zielon|szmaragd|mięt)/i,
    spec: {
      mode: 'solid',
      solidColor: '#15803D',
      labelPl: 'studyjna zieleń (#15803D)',
    },
  },
  {
    pattern: /(żółt|złot|musztard)/i,
    spec: {
      mode: 'solid',
      solidColor: '#CA8A04',
      labelPl: 'ciepły złoty żółty (#CA8A04)',
    },
  },
  {
    pattern: /(fiolet|purpur|lawend)/i,
    spec: {
      mode: 'solid',
      solidColor: '#6D28D9',
      labelPl: 'studyjny fiolet (#6D28D9)',
    },
  },
  {
    pattern: /(pomarańcz|brzoskwini|terakot)/i,
    spec: {
      mode: 'solid',
      solidColor: '#C2410C',
      labelPl: 'ciepły pomarańcz (#C2410C)',
    },
  },
  {
    pattern: /(różow|magent|fuksj)/i,
    spec: {
      mode: 'solid',
      solidColor: '#BE185D',
      labelPl: 'nasycony róż (#BE185D)',
    },
  },
  {
    pattern: /(turkus|cyjan|morsk)/i,
    spec: {
      mode: 'solid',
      solidColor: '#0E7490',
      labelPl: 'turkus studyjny (#0E7490)',
    },
  },
  {
    pattern: /(przezroczyst|transparent|bez tła|samego obiektu)/i,
    spec: {
      mode: 'transparent',
      solidColor: '#000000',
      labelPl: 'przezroczystość (PNG alfa)',
    },
  },
];

export function extractCreativeBackgroundSpec(command: string): CreativeBackgroundSpec {
  const norm = command.trim();
  const hexMatch = norm.match(/#[0-9A-Fa-f]{6}/);
  const wantsGradient = /gradient/i.test(norm);

  let matched: CreativeBackgroundSpec = {
    mode: 'solid',
    solidColor: '#1D4ED8',
    labelPl: 'studyjny niebieski (#1D4ED8)',
  };

  for (const item of POLISH_COLOR_MAP) {
    if (item.pattern.test(norm)) {
      matched = { ...item.spec };
      break;
    }
  }

  if (hexMatch) {
    const hex = hexMatch[0].toUpperCase();
    matched = {
      mode: 'solid',
      solidColor: hex,
      labelPl: `kolor ${hex}`,
    };
  }

  if (wantsGradient && matched.mode !== 'transparent') {
    return {
      mode: 'gradient',
      solidColor: matched.solidColor,
      gradientType: 'linear',
      gradientAngle: 145,
      gradientStops: ['#0F172A', matched.solidColor],
      labelPl: `gradient (${matched.labelPl})`,
    };
  }

  return matched;
}

const SLIDER_SYNONYM_MAP: Array<{ pattern: RegExp; key: NumericAdjustmentKey }> = [
  { pattern: /^(ekspozycj[aęi]|jasność|jasnosc)$/i, key: 'exposure' },
  { pattern: /^(temperatur[aęy]|ocieplenie|ciepło|cieplo)$/i, key: 'temperature' },
  { pattern: /^(tint[aęy]|odcień|odcien)$/i, key: 'tint' },
  { pattern: /^(kontrast(?:u)?)$/i, key: 'contrast' },
  { pattern: /^(światł[ao]|swiatl[ao]|highlights)$/i, key: 'highlights' },
  { pattern: /^(cieni[e]?|shadows)$/i, key: 'shadows' },
  { pattern: /^(biel[ei]?|whites)$/i, key: 'whites' },
  { pattern: /^(czern[ie]?|blacks)$/i, key: 'blacks' },
  { pattern: /^(tekstur[aęy]|texture)$/i, key: 'texture' },
  { pattern: /^(przejrzystość|przejrzystosc|klarowność|klarownosc|clarity)$/i, key: 'clarity' },
  { pattern: /^(odmglenie|dehaze)$/i, key: 'dehaze' },
  { pattern: /^(jaskrawość|jaskrawosc|vibrance)$/i, key: 'vibrance' },
  { pattern: /^(nasycenie|saturacj[aęi]|saturation)$/i, key: 'saturation' },
  { pattern: /^(desaturacj[aęi]|desaturation)$/i, key: 'desaturation' },
  { pattern: /^(wyostrzenie|ostrość|ostrosc|sharpening)$/i, key: 'sharpening' },
  { pattern: /^(odszumianie|redukcj[aę]\s+szumu|noise)$/i, key: 'noiseReduction' },
  { pattern: /^(winiet[aęy]|vignette)$/i, key: 'vignette' },
  { pattern: /^(ziarno|grain)$/i, key: 'grain' },
];

function resolveSliderKey(rawToken: string): NumericAdjustmentKey | null {
  const clean = rawToken.trim().replace(/[.,;:!?]+$/, '');
  for (const item of SLIDER_SYNONYM_MAP) {
    if (item.pattern.test(clean)) return item.key;
  }
  return null;
}

function buildSingleSetProposal(
  intent: string,
  key: NumericAdjustmentKey,
  targetRaw: number,
  mode: 'set' | 'delta',
  requestedRaw: number,
  currentLightroom: LightroomSettings
): AndyCompiledProposal {
  const before = currentLightroom[key];
  const after = clampAdjustmentValue(key, targetRaw);
  const clamped = Math.abs(targetRaw - after) > 1e-6;
  if (before === after) {
    return {
      kind: 'clarification',
      intent,
      question: `Parametr „${ADJUSTMENT_BOUNDS[key].label}” ma już wartość ${after}.`,
    };
  }
  const compiledArgs: ApplyAdjustmentsInput = {
    mode: 'set',
    reason: intent.slice(0, 240),
  };
  (compiledArgs as Record<string, unknown>)[key] = after;

  const change: AndyParameterChange = {
    kind: 'numeric',
    key,
    label: ADJUSTMENT_BOUNDS[key].label,
    mode,
    requestedValue: requestedRaw,
    before,
    after,
    clamped,
  };

  return {
    kind: 'adjustments',
    intent,
    tool: 'apply_adjustments',
    compiledArgs,
    changes: [change],
    summaryLines: [
      `${change.label}: ${change.before} → ${change.after}${clamped ? ' (przycięto do zakresu)' : ''}`,
    ],
  };
}

export function buildYouTubeThumbnailBlueprint(
  command: string,
  context: TaskRouterContext
): CreativeStudioBlueprint {
  const faceCenterX = context.landmarks?.detected ? context.landmarks.faceCenterX : 0.5;
  const recommendedSubjectSide: 'left' | 'right' = faceCenterX >= 0.5 ? 'right' : 'left';
  const recommendedTextSide: 'left' | 'right' =
    recommendedSubjectSide === 'right' ? 'left' : 'right';

  const steps: CreativeStudioBlueprintStep[] = [
    {
      step_id: 'yt-step-1-template',
      title: 'Format płótna YouTube 1280×720 (16:9)',
      tool: 'templates_and_presets',
      implementedInExecutor: false,
      arguments: TemplatesAndPresetsArgsSchema.parse({
        templateId: 'yt-thumb',
        width: 1280,
        height: 720,
        safeZone: 'youtube',
      }),
      dependencies: [],
      preconditions: ['Aktywny projekt w edytorze'],
      expected_result: 'Płótno 1280×720 (16:9) z aktywną strefą bezpieczną YouTube.',
    },
    {
      step_id: 'yt-step-2-segment',
      title: 'Segmentacja postaci (BiRefNet ONNX)',
      tool: 'birefnet_segmentation',
      implementedInExecutor: true,
      arguments: BiRefNetStepArgsSchema.parse({
        targetRole: 'main',
        guidedMatting: true,
        defringe: 25,
        reuseExistingMask: true,
      }),
      dependencies: ['yt-step-1-template'],
      preconditions: ['Aktywna warstwa foto postaci'],
      expected_result: 'Niedestrukcyjna maska odcinająca postać od pierwotnego tła.',
    },
    {
      step_id: 'yt-step-3-background',
      title: 'Kontrastowe tło miniatury YouTube',
      tool: 'background_replace',
      implementedInExecutor: true,
      arguments: BackgroundReplaceStepArgsSchema.parse({
        mode: 'gradient',
        solidColor: '#1E1B4B',
        gradientType: 'linear',
        gradientAngle: 135,
        gradientStops: ['#0F172A', '#1D4ED8'],
        subjectOutlineWidth: 5,
        subjectOutlineColor: '#FFFFFF',
        subjectShadowBlur: 24,
        subjectShadowOpacity: 45,
        subjectShadowOffsetY: 8,
      }),
      dependencies: ['yt-step-2-segment'],
      preconditions: ['Wygenerowana lub istniejąca maska postaci'],
      expected_result: 'Dynamiczny gradient tła + biały obrys oddzielający postać w miniaturze.',
    },
    {
      step_id: 'yt-step-4-framing',
      title: 'Kadrowanie i przesunięcie postaci na bok kadru',
      tool: 'crop_and_framing',
      implementedInExecutor: false,
      arguments: CropAndFramingArgsSchema.parse({
        targetRole: 'main',
        targetAspect: '16:9',
        subjectAnchor: recommendedSubjectSide,
        preserveFaceHeadroom: true,
        cropBox: { x: 0.04, y: 0.02, w: 0.92, h: 0.92 },
        rotationDegrees: 0,
      }),
      dependencies: ['yt-step-3-background'],
      preconditions: ['Dostępne wymiary warstwy głównej / YuNet faceCenter'],
      expected_result: `Postać zakotwiczona po ${recommendedSubjectSide === 'right' ? 'prawej' : 'lewej'} stronie, wolna przestrzeń na napis po przeciwnej stronie.`,
    },
    {
      step_id: 'yt-step-5-develop',
      title: 'Podbicie kontrastu i separacji pod miniaturę',
      tool: 'apply_adjustments',
      implementedInExecutor: true,
      arguments: CreativeApplyAdjustmentsArgsSchema.parse({
        mode: 'delta',
        contrast: 16,
        clarity: 14,
        vibrance: 12,
        shadows: 14,
        reason: 'Wyrazisty look miniatury YouTube przy zachowaniu naturalnej skóry.',
      }),
      dependencies: ['yt-step-4-framing'],
      preconditions: ['Aktywne parametry LightroomSettings'],
      expected_result: 'Wyższy lokalny kontrast i nasycenie czytelne na małych ekranach.',
    },
    {
      step_id: 'yt-step-6-text',
      title: 'Warstwa nagłówka (maks. 4 słowa, bezpieczne marginesy)',
      tool: 'text_overlay',
      implementedInExecutor: false,
      arguments: TextOverlayArgsSchema.parse({
        text: 'NOWY PORADNIK',
        fontFamily: 'Montserrat',
        fontSize: 96,
        fontWeight: 900,
        uppercase: true,
        align: recommendedTextSide,
        color: '#FACC15',
        strokeWidth: 8,
        strokeColor: '#09090B',
        shadowBlur: 20,
        shadowColor: '#000000',
        bgEnabled: false,
        bgColor: '#E11D48',
        xNormalized: recommendedTextSide === 'left' ? 0.28 : 0.72,
        yNormalized: 0.42,
        safeMarginPct: 8,
      }),
      dependencies: ['yt-step-5-develop'],
      preconditions: ['Zdefiniowane strefy bezpieczne YouTube (bez kolizji z czasem filmu w prawym dolnym rogu)'],
      expected_result: 'Edytowalna warstwa TextLayer w bezpiecznej strefie miniatury.',
    },
  ];

  return {
    blueprintId: `yt-blueprint-${Date.now()}`,
    goal: command.trim(),
    targetFormat: {
      templateId: 'yt-thumb',
      width: 1280,
      height: 720,
      ratioLabel: '16:9',
      safeZone: 'youtube',
      safeMarginPct: 8,
      cornerAvoidanceNotes: [
        'Prawy dolny róg (ok. 18% × 14% kadru) omijany — YouTube nakłada tam znacznik czasu trwania filmu.',
        'Margines zewnętrzny min. 8% dla czytelności na feedzie mobilnym.',
        'Wszystkie warstwy (maska, tło, postać, napis TextLayer) pozostają w pełni edytowalne po zakończeniu.',
      ],
    },
    compositionAnalysis: {
      sourceWidth: context.canvasWidth,
      sourceHeight: context.canvasHeight,
      faceDetected: Boolean(context.landmarks?.detected),
      recommendedSubjectSide,
      recommendedTextSide,
    },
    executableStepsCount: steps.filter((s) => s.implementedInExecutor).length,
    missingExecutableTools: ['templates_and_presets', 'crop_and_framing', 'text_overlay'],
    steps,
  };
}

/**
 * Zadanie 1 — Task Router:
 * Rozdziela polecenia na:
 * - deterministic (0 wywołań Qwen)
 * - creative-studio-blueprint (0 wywołań Qwen — uczciwy projekt przyszłego Creative Studio)
 * - creative-plan (zadania wieloetapowe na PlanExecutor: max 1 Qwen lub deterministycznie)
 * - automatic-photo (jakościowe polecenia fotograficzne -> 1 wywołanie Qwen w LUMINA-ANDY-02)
 */
export function routePhotographyTask(
  command: string,
  context: TaskRouterContext
): TaskRouterResult {
  const raw = command.trim();
  const norm = raw.toLowerCase().replace(/\s+/g, ' ');

  // 1. Creative Studio Blueprint (YouTube thumbnail) — uczciwa architektura przyszłego modułu
  if (
    /(miniatur(a|k[aię]|ki)?\s*(na\s*)?(yt|youtube)|zrób\s+miniatur|okładk[aę]\s+(yt|youtube))/i.test(
      norm
    )
  ) {
    return {
      route: 'creative-studio-blueprint',
      reason:
        'Polecenie wymaga narzędzi Creative Studio (szablon 1280×720, kadrowanie, warstwa tekstowa), które mają przygotowane schematy i architekturę, ale nie są jeszcze podłączone do wykonawczego PlanExecutor.',
      estimatedQwenCalls: 0,
      blueprint: buildYouTubeThumbnailBlueprint(raw, context),
    };
  }

  // 2. Creative Plan (zmiana / zamiana tła + opcjonalne dopasowanie oświetlenia postaci)
  if (
    /(zamień|zmien|zmień|zastąp|zastap|ustaw|usuń|usun|wytnij)\s+tło/i.test(norm) ||
    /tło\s+na\s+(#[0-9a-f]{6}|niebiesk|błękit|granat|biał|czarn|szar|czerw|zielon|żółt|fiolet|pomarańcz|róż|turkus|przezroczyst|gradient)/i.test(
      norm
    )
  ) {
    const backgroundSpec = extractCreativeBackgroundSpec(raw);
    const wantsLightingMatch =
      /(dopasuj\s+(oświetlen|światł|kolor)|oświetlenie\s+postaci|harmoniz|wtop|kolorystyk)/i.test(
        norm
      );
    const wantsWarmTone = /(ciepł|ociepl)/i.test(norm);
    const wantsCoolTone = /(chłod|ochłod|zimn)/i.test(norm);
    return {
      route: 'creative-plan',
      reason:
        'Złożone zadanie wieloetapowe wymagające segmentacji obiektu (BiRefNet lub ponowne użycie maski), podmiany tła oraz dopasowania oświetlenia postaci.',
      estimatedQwenCalls: 1,
      backgroundSpec,
      wantsLightingMatch,
      wantsWarmTone,
      wantsCoolTone,
    };
  }

  // 3. Deterministic History (undo / redo — 0 Qwen calls)
  if (/^(cofnij|cofnij ostatni[ąa] zmian[ęe]|cofnij krok|undo)[.!]?$/i.test(norm)) {
    return {
      route: 'deterministic',
      reason: 'Jednoznaczne polecenie historii (Undo) — wykonane deterministycznie bez Qwen.',
      estimatedQwenCalls: 0,
      proposal: context.canUndo
        ? {
            kind: 'history',
            intent: 'Cofnięcie ostatniej operacji w historii (ścieżka deterministyczna)',
            tool: 'undo',
            compiledArgs: {},
            summaryLines: ['Cofnięcie ostatniego kroku w historii (Undo)'],
          }
        : {
            kind: 'clarification',
            intent: 'Cofnięcie ostatniej operacji',
            question:
              'Brak wcześniejszych kroków w historii projektu do cofnięcia (Undo niedostępne).',
          },
    };
  }

  if (/^(ponów|ponow|ponów zmian[ęe]|redo)[.!]?$/i.test(norm)) {
    return {
      route: 'deterministic',
      reason: 'Jednoznaczne polecenie historii (Redo) — wykonane deterministycznie bez Qwen.',
      estimatedQwenCalls: 0,
      proposal: context.canRedo
        ? {
            kind: 'history',
            intent: 'Ponowienie ostatnio cofniętej operacji (ścieżka deterministyczna)',
            tool: 'redo',
            compiledArgs: {},
            summaryLines: ['Ponowienie cofniętego kroku w historii (Redo)'],
          }
        : {
            kind: 'clarification',
            intent: 'Ponowienie operacji',
            question:
              'Brak cofniętych kroków w historii projektu do ponowienia (Redo niedostępne).',
          },
    };
  }

  // 4. Deterministic B&W toggle
  if (/^(włącz|ustaw|zastosuj)?\s*(tryb\s+)?(czarno-biał[ey]|czarno\s+biał[ey]|b&w)[.!]?$/i.test(norm)) {
    const before = context.currentLightroom.blackAndWhite;
    return {
      route: 'deterministic',
      reason: 'Jednoznaczne włączenie trybu czarno-białego — 0 wywołań Qwen.',
      estimatedQwenCalls: 0,
      proposal: before
        ? {
            kind: 'clarification',
            intent: 'Włączenie trybu czarno-białego',
            question: 'Tryb czarno-biały jest już włączony.',
          }
        : {
            kind: 'adjustments',
            intent: 'Włączenie trybu czarno-białego (ścieżka deterministyczna)',
            tool: 'apply_adjustments',
            compiledArgs: { mode: 'set', blackAndWhite: true, reason: 'Tryb czarno-biały' },
            changes: [
              {
                kind: 'boolean',
                key: 'blackAndWhite',
                label: 'Czarno-białe',
                mode: 'set',
                requestedValue: true,
                before: false,
                after: true,
                clamped: false,
              },
            ],
            summaryLines: ['Czarno-białe: Wył. → Wł.'],
          },
    };
  }

  if (/^(wyłącz|cofnij)\s+(tryb\s+)?(czarno-biał[ey]|czarno\s+biał[ey])[.!]?$/i.test(norm)) {
    const before = context.currentLightroom.blackAndWhite;
    return {
      route: 'deterministic',
      reason: 'Jednoznaczne wyłączenie trybu czarno-białego — 0 wywołań Qwen.',
      estimatedQwenCalls: 0,
      proposal: !before
        ? {
            kind: 'clarification',
            intent: 'Wyłączenie trybu czarno-białego',
            question: 'Tryb czarno-biały jest już wyłączony.',
          }
        : {
            kind: 'adjustments',
            intent: 'Przywrócenie obrazu kolorowego (ścieżka deterministyczna)',
            tool: 'apply_adjustments',
            compiledArgs: { mode: 'set', blackAndWhite: false, reason: 'Wyłączenie B&W' },
            changes: [
              {
                kind: 'boolean',
                key: 'blackAndWhite',
                label: 'Czarno-białe',
                mode: 'set',
                requestedValue: false,
                before: true,
                after: false,
                clamped: false,
              },
            ],
            summaryLines: ['Czarno-białe: Wł. → Wył.'],
          },
    };
  }

  // 5. Deterministic numeric SET / DELTA slider matchers
  const setMatch = norm.match(
    /^(?:ustaw|zmień|zmien)\s+([a-ząćęłńóśźż& ]+?)\s+(?:na|do)\s+([+-]?\d+(?:[.,]\d+)?)\s*(?:ev|%|px)?[.!]?$/i
  );
  if (setMatch) {
    const key = resolveSliderKey(setMatch[1]);
    const numericVal = Number(setMatch[2].replace(',', '.'));
    if (key && Number.isFinite(numericVal)) {
      return {
        route: 'deterministic',
        reason: `Jednoznaczne ustawienie parametru „${ADJUSTMENT_BOUNDS[key].label}” — wykonanie lokalne bez Qwen.`,
        estimatedQwenCalls: 0,
        proposal: buildSingleSetProposal(
          `Ustawienie wartości ${ADJUSTMENT_BOUNDS[key].label} na ${numericVal}`,
          key,
          numericVal,
          'set',
          numericVal,
          context.currentLightroom
        ),
      };
    }
  }

  const deltaMatch = norm.match(
    /^(zwiększ|zwieksz|dodaj|podnieś|podnies|zmniejsz|odejmij|obniż|obniz)\s+([a-ząćęłńóśźż& ]+?)\s+o\s+([+-]?\d+(?:[.,]\d+)?)\s*(?:ev|%|px)?[.!]?$/i
  );
  if (deltaMatch) {
    const verb = deltaMatch[1];
    const key = resolveSliderKey(deltaMatch[2]);
    const magnitude = Number(deltaMatch[3].replace(',', '.'));
    if (key && Number.isFinite(magnitude)) {
      const isNegative = /^(zmniejsz|odejmij|obniż|obniz)/i.test(verb);
      const signedDelta = isNegative ? -Math.abs(magnitude) : magnitude;
      const targetVal = context.currentLightroom[key] + signedDelta;
      return {
        route: 'deterministic',
        reason: `Jednoznaczna zmiana względna parametru „${ADJUSTMENT_BOUNDS[key].label}” — wykonanie lokalne bez Qwen.`,
        estimatedQwenCalls: 0,
        proposal: buildSingleSetProposal(
          `Korekcja ${ADJUSTMENT_BOUNDS[key].label} o ${signedDelta > 0 ? `+${signedDelta}` : signedDelta}`,
          key,
          targetVal,
          'delta',
          signedDelta,
          context.currentLightroom
        ),
      };
    }
  }

  // 6. Default: Qualitative autonomous photography command -> 1 Qwen call
  return {
    route: 'automatic-photo',
    reason:
      'Polecenie opisowe wymagające interpretacji fotograficznej przez lokalny model Qwen (LUMINA-ANDY-02).',
    estimatedQwenCalls: 1,
  };
}

export function computeHarmonizedLightingArgs(params: {
  backgroundSpec: CreativeBackgroundSpec;
  currentLightroom: LightroomSettings;
  wantsWarmTone?: boolean;
  wantsCoolTone?: boolean;
  qwenSuggestedArgs?: ApplyAdjustmentsInput | null;
}): CreativeApplyAdjustmentsArgs {
  if (params.qwenSuggestedArgs) {
    const merged: Record<string, unknown> = {
      mode: 'set',
      reason:
        params.qwenSuggestedArgs.reason ||
        `Dopasowanie oświetlenia postaci do tła (${params.backgroundSpec.labelPl}).`,
    };
    const numericKeys = Object.keys(ADJUSTMENT_BOUNDS) as NumericAdjustmentKey[];
    let hasAny = false;
    for (const key of numericKeys) {
      const val = params.qwenSuggestedArgs[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        merged[key] = clampAdjustmentValue(key, val);
        hasAny = true;
      }
    }
    if (typeof params.qwenSuggestedArgs.blackAndWhite === 'boolean') {
      merged.blackAndWhite = params.qwenSuggestedArgs.blackAndWhite;
      hasAny = true;
    }
    if (hasAny) {
      return CreativeApplyAdjustmentsArgsSchema.parse(merged);
    }
  }

  // Deterministic photography fallback harmonized to target background color
  const lr = params.currentLightroom;
  const isBlueBg =
    params.backgroundSpec.solidColor === '#1D4ED8' ||
    params.backgroundSpec.solidColor === '#0F2964' ||
    params.backgroundSpec.solidColor === '#0E7490';
  const isDarkBg =
    params.backgroundSpec.solidColor === '#0F172A' ||
    params.backgroundSpec.solidColor === '#0F2964';
  const isBrightBg = params.backgroundSpec.solidColor === '#F4F4F5';

  const tempDelta = params.wantsWarmTone
    ? 8
    : params.wantsCoolTone
      ? -8
      : isBlueBg
        ? -4
        : 0;
  const exposureDelta = isDarkBg ? 0.12 : isBrightBg ? -0.05 : 0.1;
  const shadowsDelta = isDarkBg ? 18 : 14;
  const highlightsDelta = isBrightBg ? -10 : -8;
  const contrastDelta = 8;
  const clarityDelta = 6;

  return CreativeApplyAdjustmentsArgsSchema.parse({
    mode: 'set',
    temperature: clampAdjustmentValue('temperature', lr.temperature + tempDelta),
    exposure: clampAdjustmentValue('exposure', lr.exposure + exposureDelta),
    shadows: clampAdjustmentValue('shadows', lr.shadows + shadowsDelta),
    highlights: clampAdjustmentValue('highlights', lr.highlights + highlightsDelta),
    contrast: clampAdjustmentValue('contrast', lr.contrast + contrastDelta),
    clarity: clampAdjustmentValue('clarity', lr.clarity + clarityDelta),
    reason: `Dopasowanie tonów i oświetlenia postaci do nowego tła (${params.backgroundSpec.labelPl}).`,
  });
}

export function buildCreativeExecutionPlan(params: {
  requestId: string;
  goal: string;
  backgroundSpec: CreativeBackgroundSpec;
  currentLightroom: LightroomSettings;
  hasExistingMask: boolean;
  plannerSource: 'qwen-assisted' | 'deterministic-router';
  qwenLightingArgs?: ApplyAdjustmentsInput | null;
  wantsWarmTone?: boolean;
  wantsCoolTone?: boolean;
}): CreativeExecutionPlan {
  const lightingArgs = computeHarmonizedLightingArgs({
    backgroundSpec: params.backgroundSpec,
    currentLightroom: params.currentLightroom,
    wantsWarmTone: params.wantsWarmTone,
    wantsCoolTone: params.wantsCoolTone,
    qwenSuggestedArgs: params.qwenLightingArgs,
  });

  const segStep: CreativePlanStep = {
    step_id: 'step-1-segment',
    title: params.hasExistingMask
      ? 'Weryfikacja i użycie istniejącej maski postaci (pominięcie BiRefNet)'
      : 'Segmentacja postaci i oddzielenie od tła (BiRefNet ONNX)',
    tool: 'birefnet_segmentation',
    arguments: BiRefNetStepArgsSchema.parse({
      targetRole: 'main',
      guidedMatting: true,
      smooth: 0,
      feather: 0,
      defringe: 25,
      expand: 0,
      reuseExistingMask: true,
    }),
    dependencies: [],
    preconditions: ['active_photo_loaded', 'target_photo_layer_exists'],
    expected_result: params.hasExistingMask
      ? 'Istniejąca maska obiektu zostaje wykorzystana bez ponownego uruchamiania BiRefNet.'
      : 'Niedestrukcyjna maska alfa postaci zapisana na roboczym stanie projektu.',
  };

  const bgStep: CreativePlanStep = {
    step_id: 'step-2-background',
    title: `Podmiana tła na ${params.backgroundSpec.labelPl}`,
    tool: 'background_replace',
    arguments: BackgroundReplaceStepArgsSchema.parse({
      mode: params.backgroundSpec.mode,
      solidColor: params.backgroundSpec.solidColor,
      ...(params.backgroundSpec.gradientType
        ? { gradientType: params.backgroundSpec.gradientType }
        : {}),
      ...(typeof params.backgroundSpec.gradientAngle === 'number'
        ? { gradientAngle: params.backgroundSpec.gradientAngle }
        : {}),
      ...(params.backgroundSpec.gradientStops
        ? { gradientStops: params.backgroundSpec.gradientStops }
        : {}),
      subjectOutlineWidth: 0,
      subjectOutlineColor: '#FFFFFF',
      subjectShadowBlur: params.backgroundSpec.mode === 'transparent' ? 0 : 18,
      subjectShadowOpacity: params.backgroundSpec.mode === 'transparent' ? 0 : 32,
      subjectShadowOffsetY: 10,
      reason: `Zastąpienie tła sceny (${params.backgroundSpec.labelPl}).`,
    }),
    dependencies: ['step-1-segment'],
    preconditions: ['subject_mask_available'],
    expected_result: `Nowe tło (${params.backgroundSpec.labelPl}) i miękki cień kontaktowy za postacią.`,
  };

  const lightingStep: CreativePlanStep = {
    step_id: 'step-3-lighting',
    title: 'Dopasowanie oświetlenia i kolorystyki postaci do tła',
    tool: 'apply_adjustments',
    arguments: lightingArgs,
    dependencies: ['step-2-background'],
    preconditions: ['active_photo_loaded', 'valid_lightroom_bounds'],
    expected_result:
      'Harmonizacja ekspozycji, cieni, balansu bieli i kontrastu postaci z nowym tłem.',
  };

  return CreativeExecutionPlanSchema.parse({
    plan_id: `plan-${Date.now().toString(36)}`,
    request_id: params.requestId,
    goal: params.goal.trim().slice(0, 320),
    route: 'creative-plan',
    planner_source: params.plannerSource,
    requires_preview: true,
    estimated_qwen_calls: params.plannerSource === 'qwen-assisted' ? 1 : 0,
    steps: [segStep, bgStep, lightingStep],
  });
}
