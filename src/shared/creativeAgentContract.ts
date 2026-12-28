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
  'templates_and_presets',
  'birefnet_segmentation',
  'background_replace',
  'crop_and_framing',
  'apply_adjustments',
  'text_overlay',
] as const;

export type CreativeExecutorToolName = (typeof CREATIVE_EXECUTOR_TOOL_NAMES)[number];

export const CREATIVE_BLUEPRINT_PLANNED_TOOLS: readonly string[] = [] as const;

export type CreativeBlueprintPlannedToolName = never;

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
    solidColor: z
      .string()
      .regex(HEX_COLOR_REGEX, 'Wymagany kolor w formacie #RRGGBB')
      .default('#0F172A'),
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

// === REAL ZOD SCHEMAS FOR CREATIVE STUDIO TOOLS ===

export const TemplatesAndPresetsArgsSchema = z
  .object({
    templateId: z.enum([
      'original',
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
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

export type TemplatesAndPresetsArgs = z.infer<typeof TemplatesAndPresetsArgsSchema>;

export const CropAndFramingArgsSchema = z
  .object({
    targetRole: z.enum(['main', 'subject-cutout', 'active']).default('main'),
    targetAspect: z
      .enum(['original', '16:9', '9:16', '1:1', '4:5', '1.91:1'])
      .default('16:9'),
    subjectAnchor: z.enum(['left', 'center', 'right']).default('center'),
    preserveFaceHeadroom: z.boolean().default(true),
    layerScale: z.number().finite().min(0.4).max(1.8).default(1),
    cropBox: z
      .object({
        x: z.number().finite().min(0).max(1),
        y: z.number().finite().min(0).max(1),
        w: z.number().finite().gt(0.05).max(1),
        h: z.number().finite().gt(0.05).max(1),
      })
      .strict()
      .default({ x: 0, y: 0, w: 1, h: 1 }),
    rotationDegrees: z.number().finite().min(-45).max(45).default(0),
    reason: z.string().trim().max(240).optional(),
  })
  .strict()
  .refine(
    (v) => v.cropBox.x + v.cropBox.w <= 1.0001 && v.cropBox.y + v.cropBox.h <= 1.0001,
    {
      message: 'cropBox wykracza poza znormalizowany kadr [0..1].',
    }
  );

export type CropAndFramingArgs = z.infer<typeof CropAndFramingArgsSchema>;

export const TextOverlayArgsSchema = z
  .object({
    text: z.string().trim().min(1).max(140),
    name: z.string().trim().min(1).max(80).optional(),
    fontFamily: z.string().trim().min(1).max(80).default('Montserrat'),
    fontSize: z.number().finite().min(16).max(260).default(88),
    fontWeight: z.number().int().min(300).max(900).default(800),
    italic: z.boolean().default(false),
    uppercase: z.boolean().default(true),
    align: z.enum(['left', 'center', 'right']).default('left'),
    letterSpacing: z.number().finite().min(-10).max(40).default(1),
    lineHeight: z.number().finite().min(0.8).max(2.4).default(1.08),
    color: z.string().regex(HEX_COLOR_REGEX).default('#FFFFFF'),
    strokeWidth: z.number().finite().min(0).max(24).default(6),
    strokeColor: z.string().regex(HEX_COLOR_REGEX).default('#09090B'),
    shadowBlur: z.number().finite().min(0).max(60).default(18),
    shadowColor: z.string().regex(HEX_COLOR_REGEX).default('#000000'),
    bgEnabled: z.boolean().default(false),
    bgColor: z.string().regex(HEX_COLOR_REGEX).default('#E11D48'),
    bgRadius: z.number().finite().min(0).max(60).default(12),
    xNormalized: z.number().finite().min(0.05).max(0.95).default(0.5),
    yNormalized: z.number().finite().min(0.05).max(0.95).default(0.35),
    maxWidthNormalized: z.number().finite().min(0.2).max(0.9).default(0.44),
    safeMarginPct: z.number().finite().min(4).max(18).default(8),
    rotation: z.number().finite().min(-45).max(45).default(0),
    reason: z.string().trim().max(240).optional(),
  })
  .strict();

export type TextOverlayArgs = z.infer<typeof TextOverlayArgsSchema>;

// === MULTI-STEP CREATIVE PLAN SCHEMAS ===

export const CreativePlanStepSchema = z.discriminatedUnion('tool', [
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('templates_and_presets'),
      arguments: TemplatesAndPresetsArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8).default([]),
      preconditions: z.array(z.string().trim().min(1)).max(8).default([]),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('birefnet_segmentation'),
      arguments: BiRefNetStepArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8).default([]),
      preconditions: z.array(z.string().trim().min(1)).max(8).default([]),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('background_replace'),
      arguments: BackgroundReplaceStepArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8).default([]),
      preconditions: z.array(z.string().trim().min(1)).max(8).default([]),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('crop_and_framing'),
      arguments: CropAndFramingArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8).default([]),
      preconditions: z.array(z.string().trim().min(1)).max(8).default([]),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('apply_adjustments'),
      arguments: CreativeApplyAdjustmentsArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8).default([]),
      preconditions: z.array(z.string().trim().min(1)).max(8).default([]),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
  z
    .object({
      step_id: z.string().trim().min(1).max(64),
      title: z.string().trim().min(1).max(140),
      tool: z.literal('text_overlay'),
      arguments: TextOverlayArgsSchema,
      dependencies: z.array(z.string().trim().min(1)).max(8).default([]),
      preconditions: z.array(z.string().trim().min(1)).max(8).default([]),
      expected_result: z.string().trim().min(1).max(260),
    })
    .strict(),
]);

export type CreativePlanStep = z.infer<typeof CreativePlanStepSchema>;

export const OpenCreativePlanDraftSchema = z
  .object({
    goal: z.string().trim().min(1).max(320),
    target_format_summary: z.string().trim().max(160).optional(),
    steps: z.array(CreativePlanStepSchema).min(1).max(10),
  })
  .strict();

export type OpenCreativePlanDraft = z.infer<typeof OpenCreativePlanDraftSchema>;

export const CreativeExecutionPlanSchema = z
  .object({
    plan_id: z.string().trim().min(1).max(80),
    request_id: z.string().trim().min(1).max(100),
    goal: z.string().trim().min(1).max(320),
    target_format_summary: z.string().trim().max(160).optional(),
    route: z.literal('creative-plan'),
    planner_source: z.enum(['ai-planner', 'qwen-assisted', 'deterministic-router']),
    requires_preview: z.literal(true),
    estimated_qwen_calls: z.number().int().min(0).max(1),
    steps: z.array(CreativePlanStepSchema).min(1).max(10),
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
  historyStepCreated?: boolean;
  skipReason?: string;
  errorMessage?: string;
}

export interface CreativePerformanceMetrics {
  contextBuildMs: number;
  qwenInferenceMs: number;
  planValidationMs: number;
  birefnetMs: number;
  compositionMs: number;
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
  const normalized =
    snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) && 'aiStepMeta' in snapshot
      ? { ...(snapshot as Record<string, unknown>), aiStepMeta: undefined }
      : snapshot;
  const json = JSON.stringify(normalized) ?? 'null';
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
  undoStepsCreated?: number;
  completedStepsCount?: number;
  failedStepId?: string;
  stoppedReason?: string;
  providerId?: string;
  modelId?: string;
  errorCode?: string;
  errorMessage?: string;
  metrics: CreativePerformanceMetrics;
  transactionDiagnostics?: CreativeTransactionDiagnostics;
}

export interface CreativeStudioBlueprintStep {
  step_id: string;
  title: string;
  tool: CreativeExecutorToolName;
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

export type CreativeIntentKind =
  | 'background-replace'
  | 'youtube-thumbnail'
  | 'poster'
  | 'ad-graphic'
  | 'profile-photo'
  | 'custom-studio';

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
      intentKind: CreativeIntentKind;
      backgroundSpec: CreativeBackgroundSpec;
      wantsLightingMatch: boolean;
      wantsWarmTone: boolean;
      wantsCoolTone: boolean;
      requestedText?: string | null;
      wantsNoText?: boolean;
      requestedSubjectSide?: 'left' | 'center' | 'right' | null;
      requestedTextSide?: 'left' | 'center' | 'right' | null;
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
    pattern: /(biał|biel|jasne studio|jasn[ey]m?\s+tł)/i,
    spec: {
      mode: 'solid',
      solidColor: '#F4F4F5',
      labelPl: 'czyste jasne tło (#F4F4F5)',
    },
  },
  {
    pattern: /(czarn|ciemn[ey]m?\s+(tł|studio)|mroczn)/i,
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

function extractRequestedTextFromCommand(command: string): string | null {
  const quoteMatch = command.match(/[„"‚'«]([^"”'’»]{1,120})["”'’»]/);
  if (quoteMatch?.[1]?.trim()) {
    return quoteMatch[1].trim();
  }
  const napisMatch = command.match(
    /(?:z\s+napisem|z\s+tekstem|napis(?:em)?|nagłówk(?:iem)?)\s*[:\-]?\s*([A-ZĄĆĘŁŃÓŚŹŻ0-9][^\n,.!?]{1,60})/i
  );
  if (napisMatch?.[1]) {
    const cleaned = napisMatch[1]
      .replace(/\s+(po\s+(prawej|lewej)|na\s+(youtube|górze|dole)).*$/i, '')
      .trim();
    if (cleaned.length >= 2 && !/^(po\s+(prawej|lewej)|na\s+(środku|górze|dole))/i.test(cleaned)) {
      return cleaned;
    }
  }
  return null;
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

/**
 * Zachowana dla zgodności pomocniczej funkcja budująca domyślny wieloetapowy
 * plan wykonawczy miniatury YouTube (wszystkie kroki są już wykonywalne przez PlanExecutor).
 */
export function buildYouTubeThumbnailExecutionPlan(params: {
  requestId: string;
  goal: string;
  currentLightroom: LightroomSettings;
  hasExistingMask: boolean;
  plannerSource: 'ai-planner' | 'qwen-assisted' | 'deterministic-router';
  landmarks?: FaceLandmarks;
  qwenLightingArgs?: ApplyAdjustmentsInput | null;
  requestedText?: string | null;
  wantsNoText?: boolean;
  requestedSubjectSide?: 'left' | 'center' | 'right' | null;
  requestedTextSide?: 'left' | 'center' | 'right' | null;
}): CreativeExecutionPlan {
  const faceCenterX = params.landmarks?.detected ? params.landmarks.faceCenterX : 0.5;
  const subjectSide: 'left' | 'right' =
    params.requestedSubjectSide === 'left' || params.requestedSubjectSide === 'right'
      ? params.requestedSubjectSide
      : params.requestedTextSide === 'left'
        ? 'right'
        : params.requestedTextSide === 'right'
          ? 'left'
          : faceCenterX >= 0.52
            ? 'right'
            : 'left';
  const textSide: 'left' | 'right' =
    params.requestedTextSide === 'left' || params.requestedTextSide === 'right'
      ? params.requestedTextSide
      : subjectSide === 'right'
        ? 'left'
        : 'right';

  const lr = params.currentLightroom;
  const lightingArgs: CreativeApplyAdjustmentsArgs = params.qwenLightingArgs
    ? CreativeApplyAdjustmentsArgsSchema.parse({
        ...params.qwenLightingArgs,
        mode: params.qwenLightingArgs.mode ?? 'set',
      })
    : CreativeApplyAdjustmentsArgsSchema.parse({
        mode: 'set',
        contrast: clampAdjustmentValue('contrast', lr.contrast + 16),
        clarity: clampAdjustmentValue('clarity', lr.clarity + 12),
        vibrance: clampAdjustmentValue('vibrance', lr.vibrance + 14),
        shadows: clampAdjustmentValue('shadows', lr.shadows + 14),
        highlights: clampAdjustmentValue('highlights', lr.highlights - 8),
        reason: 'Wyrazista separacja i kontrast pod miniaturę YouTube przy naturalnej skórze.',
      });

  const steps: CreativePlanStep[] = [
    {
      step_id: 'step-1-template',
      title: 'Format płótna YouTube 1280×720 (16:9)',
      tool: 'templates_and_presets',
      arguments: TemplatesAndPresetsArgsSchema.parse({
        templateId: 'yt-thumb',
        width: 1280,
        height: 720,
        safeZone: 'youtube',
        reason: 'Standardowy format miniatury YouTube 16:9.',
      }),
      dependencies: [],
      preconditions: ['active_photo_loaded'],
      expected_result: 'Płótno 1280×720 (16:9) z aktywną strefą bezpieczną YouTube.',
    },
    {
      step_id: 'step-2-segment',
      title: params.hasExistingMask
        ? 'Użycie istniejącej maski postaci'
        : 'Segmentacja postaci (BiRefNet ONNX)',
      tool: 'birefnet_segmentation',
      arguments: BiRefNetStepArgsSchema.parse({
        targetRole: 'main',
        guidedMatting: true,
        defringe: 25,
        reuseExistingMask: true,
      }),
      dependencies: ['step-1-template'],
      preconditions: ['active_photo_loaded', 'target_photo_layer_exists'],
      expected_result: 'Niedestrukcyjna maska alfa oddzielająca postać od pierwotnego tła.',
    },
    {
      step_id: 'step-3-background',
      title: 'Kontrastowe tło miniatury YouTube z obrysem postaci',
      tool: 'background_replace',
      arguments: BackgroundReplaceStepArgsSchema.parse({
        mode: 'gradient',
        solidColor: '#0F172A',
        gradientType: 'linear',
        gradientAngle: 135,
        gradientStops: ['#0F172A', '#1D4ED8'],
        subjectOutlineWidth: 5,
        subjectOutlineColor: '#FFFFFF',
        subjectShadowBlur: 24,
        subjectShadowOpacity: 44,
        subjectShadowOffsetY: 8,
        reason: 'Kontrastowe tło gradientowe oraz obrys poprawiający czytelność miniatury.',
      }),
      dependencies: ['step-2-segment'],
      preconditions: ['subject_mask_available'],
      expected_result: 'Dynamiczny gradient tła + biały obrys i cień oddzielający postać.',
    },
    {
      step_id: 'step-4-framing',
      title: `Kadrowanie i przesunięcie postaci na ${subjectSide === 'left' ? 'lewą' : 'prawą'} stronę`,
      tool: 'crop_and_framing',
      arguments: CropAndFramingArgsSchema.parse({
        targetRole: 'main',
        targetAspect: '16:9',
        subjectAnchor: subjectSide,
        preserveFaceHeadroom: true,
        layerScale: 1,
        cropBox: { x: 0.04, y: 0.02, w: 0.92, h: 0.94 },
        rotationDegrees: 0,
        reason: 'Wyrównoważona kompozycja miniatury YouTube z zachowaniem headroomu.',
      }),
      dependencies: ['step-3-background'],
      preconditions: ['active_photo_loaded'],
      expected_result: `Postać zakotwiczona po ${subjectSide === 'left' ? 'lewej' : 'prawej'} stronie z zachowaniem bezpiecznego marginesu górnego.`,
    },
    {
      step_id: 'step-5-develop',
      title: 'Korekcja kontrastu i wyrazistości pod miniaturę',
      tool: 'apply_adjustments',
      arguments: lightingArgs,
      dependencies: ['step-4-framing'],
      preconditions: ['active_photo_loaded', 'valid_lightroom_bounds'],
      expected_result: 'Wyraźniejszy kontrast i kolorystyka czytelna także na ekranie telefonu.',
    },
  ];

  // Nie wymyślamy fałszywego tematu filmu, gdy użytkownik poprosił o wersję bez napisów lub nie podał hasła
  const hasExplicitText = Boolean(params.requestedText && params.requestedText.trim().length > 0);
  if (!params.wantsNoText && hasExplicitText) {
    steps.push({
      step_id: 'step-6-text',
      title: `Edytowalny napis: „${params.requestedText!.trim()}”`,
      tool: 'text_overlay',
      arguments: TextOverlayArgsSchema.parse({
        text: params.requestedText!.trim(),
        name: 'Nagłówek miniatury YT',
        fontFamily: 'Montserrat',
        fontSize: 84,
        fontWeight: 900,
        uppercase: true,
        align: textSide,
        color: '#FACC15',
        strokeWidth: 7,
        strokeColor: '#09090B',
        shadowBlur: 20,
        shadowColor: '#000000',
        bgEnabled: false,
        bgColor: '#E11D48',
        xNormalized: textSide === 'left' ? 0.28 : 0.71,
        yNormalized: 0.36,
        maxWidthNormalized: 0.44,
        safeMarginPct: 8,
        reason: 'Czytelny nagłówek w bezpiecznej strefie YouTube bez kolizji ze znacznikiem czasu.',
      }),
      dependencies: ['step-5-develop'],
      preconditions: ['youtube_safe_margin_verified'],
      expected_result: 'Edytowalna warstwa TextLayer umieszczona poza strefą czasu filmu.',
    });
  }

  return CreativeExecutionPlanSchema.parse({
    plan_id: `plan-yt-${Date.now().toString(36)}`,
    request_id: params.requestId,
    goal: params.goal.trim().slice(0, 320),
    target_format_summary: '1280×720 (16:9 YouTube Thumbnail)',
    route: 'creative-plan',
    planner_source: params.plannerSource,
    requires_preview: true,
    estimated_qwen_calls: params.plannerSource === 'deterministic-router' ? 0 : 1,
    steps,
  });
}

export function buildYouTubeThumbnailBlueprint(
  command: string,
  context: TaskRouterContext
): CreativeStudioBlueprint {
  const faceCenterX = context.landmarks?.detected ? context.landmarks.faceCenterX : 0.5;
  const recommendedSubjectSide: 'left' | 'right' = faceCenterX >= 0.5 ? 'right' : 'left';
  const recommendedTextSide: 'left' | 'right' =
    recommendedSubjectSide === 'right' ? 'left' : 'right';

  const plan = buildYouTubeThumbnailExecutionPlan({
    requestId: 'blueprint-preview',
    goal: command,
    currentLightroom: context.currentLightroom,
    hasExistingMask: context.hasExistingMask,
    plannerSource: 'deterministic-router',
    landmarks: context.landmarks,
    requestedText: extractRequestedTextFromCommand(command) ?? 'TWÓJ NAGŁÓWEK',
    wantsNoText: /bez\s+(napis|tekst)/i.test(command),
  });

  const steps: CreativeStudioBlueprintStep[] = plan.steps.map((s) => ({
    step_id: s.step_id,
    title: s.title,
    tool: s.tool,
    implementedInExecutor: true,
    arguments: s.arguments as Record<string, unknown>,
    dependencies: s.dependencies,
    preconditions: s.preconditions,
    expected_result: s.expected_result,
  }));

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
    executableStepsCount: steps.length,
    missingExecutableTools: [],
    steps,
  };
}

export function buildExecutionPlanFromOpenDraft(params: {
  requestId: string;
  draft: OpenCreativePlanDraft;
  plannerSource?: 'ai-planner' | 'qwen-assisted';
  estimatedModelCalls?: 0 | 1;
}): CreativeExecutionPlan {
  return CreativeExecutionPlanSchema.parse({
    plan_id: `plan-${Date.now().toString(36)}`,
    request_id: params.requestId,
    goal: params.draft.goal,
    ...(params.draft.target_format_summary
      ? { target_format_summary: params.draft.target_format_summary }
      : {}),
    route: 'creative-plan',
    planner_source: params.plannerSource ?? 'ai-planner',
    requires_preview: true,
    estimated_qwen_calls: params.estimatedModelCalls ?? 1,
    steps: params.draft.steps,
  });
}

/**
 * Task Router:
 * - `deterministic` (0 wywołań AI): jawne liczbowe set/delta, undo/redo, włącz/wyłącz B&W.
 * - `creative-plan` (1 wywołanie AI lub lokalna kompozycja): miniatury YouTube, plakaty,
 *   grafiki reklamowe, zdjęcia profilowe, zamiana tła, kompozycje z napisami.
 * - `automatic-photo` (1 wywołanie AI): jakościowe i swobodne polecenia przekazywane
 *   do otwartego planera AI (który może zwrócić pojedynczą korekcję LUB pełny wieloetapowy `creative_plan`).
 */
export function routePhotographyTask(
  command: string,
  context: TaskRouterContext
): TaskRouterResult {
  const raw = command.trim();
  const norm = raw.toLowerCase().replace(/\s+/g, ' ');

  const requestedText = extractRequestedTextFromCommand(raw);
  const wantsNoText = /bez\s+(napis|tekst)/i.test(norm);
  const requestedSubjectSide: 'left' | 'center' | 'right' | null =
    /(postać|mnie|obiekt|osoba)[^.!?]{0,24}(po\s+lewej|z\s+lewej)/i.test(norm)
      ? 'left'
      : /(postać|mnie|obiekt|osoba)[^.!?]{0,24}(po\s+prawej|z\s+prawej)/i.test(norm)
        ? 'right'
        : null;
  const requestedTextSide: 'left' | 'center' | 'right' | null =
    /(napis|tekst|nagłówek|tytuł)[^.!?]{0,24}(po\s+prawej|z\s+prawej)/i.test(norm)
      ? 'right'
      : /(napis|tekst|nagłówek|tytuł)[^.!?]{0,24}(po\s+lewej|z\s+lewej)/i.test(norm)
        ? 'left'
        : null;
  const wantsWarmTone = /(ciepł|ociepl)/i.test(norm);
  const wantsCoolTone = /(chłod|ochłod|zimn)/i.test(norm);

  // 1. Creative Studio: Miniatura YouTube (pełne wykonanie w PlanExecutor, 1 wywołanie AI)
  if (
    /(miniatur(a|k[aię]|ki)?(\s*(na\s*)?(yt|youtube))?|okładk[aę]\s+(yt|youtube)|youtube\s+thumb)/i.test(
      norm
    )
  ) {
    return {
      route: 'creative-plan',
      reason:
        'Zadanie Creative Studio (miniatura YouTube 1280×720): otwarty planer AI komponuje format, segmentację, tło, kadrowanie, korekcję oraz edytowalną warstwę napisów w 1 wywołaniu.',
      estimatedQwenCalls: 1,
      intentKind: 'youtube-thumbnail',
      backgroundSpec: {
        mode: 'gradient',
        solidColor: '#0F172A',
        gradientType: 'linear',
        gradientAngle: 135,
        gradientStops: ['#0F172A', '#1D4ED8'],
        labelPl: 'kontrastowy gradient YouTube (#0F172A → #1D4ED8)',
      },
      wantsLightingMatch: true,
      wantsWarmTone,
      wantsCoolTone,
      requestedText,
      wantsNoText,
      requestedSubjectSide,
      requestedTextSide,
    };
  }

  // 2. Creative Studio: Plakat / Grafika reklamowa / Zdjęcie profilowe / Kompozycja z napisem
  if (
    /(plakat|grafik[aęi]\s+reklam|post\s+(na\s+)?(ig|instagram|fb|facebook)|baner|zdjęci[ea]\s+profilow|avatar|kompozycj[aę]\s+z\s+.*(napis|tekst))/i.test(
      norm
    )
  ) {
    const isProfile = /(profilow|avatar)/i.test(norm);
    const isPoster = /plakat/i.test(norm);
    const isAd = /(reklam|baner|post)/i.test(norm);
    const defaultBg: CreativeBackgroundSpec = isProfile
      ? extractCreativeBackgroundSpec(
          /tł/.test(norm) ? raw : `${raw} jasne tło`
        )
      : extractCreativeBackgroundSpec(
          /tł/.test(norm) ? raw : `${raw} ciemne tło gradient`
        );
    return {
      route: 'creative-plan',
      reason:
        'Zadanie kompozycji wielowarstwowej Creative Studio — otwarty planer AI dobiera format, segmentację, tło, kadrowanie, styl i napisy w 1 wywołaniu.',
      estimatedQwenCalls: 1,
      intentKind: isProfile
        ? 'profile-photo'
        : isPoster
          ? 'poster'
          : isAd
            ? 'ad-graphic'
            : 'custom-studio',
      backgroundSpec: defaultBg,
      wantsLightingMatch: true,
      wantsWarmTone,
      wantsCoolTone,
      requestedText,
      wantsNoText,
      requestedSubjectSide,
      requestedTextSide,
    };
  }

  // 3. Creative Plan: Zmiana / zamiana tła + opcjonalne dopasowanie oświetlenia postaci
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
    return {
      route: 'creative-plan',
      reason:
        'Złożone zadanie wieloetapowe wymagające segmentacji obiektu (BiRefNet lub ponowne użycie maski), podmiany tła oraz dopasowania oświetlenia postaci.',
      estimatedQwenCalls: 1,
      intentKind: 'background-replace',
      backgroundSpec,
      wantsLightingMatch,
      wantsWarmTone,
      wantsCoolTone,
      requestedText,
      wantsNoText,
      requestedSubjectSide,
      requestedTextSide,
    };
  }

  // 4. Deterministic History (undo / redo — 0 calls)
  if (/^(cofnij|cofnij ostatni[ąa] zmian[ęe]|cofnij krok|undo)[.!]?$/i.test(norm)) {
    return {
      route: 'deterministic',
      reason: 'Jednoznaczne polecenie historii (Undo) — wykonane deterministycznie bez wywołania AI.',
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
      reason: 'Jednoznaczne polecenie historii (Redo) — wykonane deterministycznie bez wywołania AI.',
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

  // 5. Deterministic B&W toggle
  if (/^(włącz|ustaw|zastosuj)?\s*(tryb\s+)?(czarno-biał[ey]|czarno\s+biał[ey]|b&w)[.!]?$/i.test(norm)) {
    const before = context.currentLightroom.blackAndWhite;
    return {
      route: 'deterministic',
      reason: 'Jednoznaczne włączenie trybu czarno-białego — 0 wywołań AI.',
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
      reason: 'Jednoznaczne wyłączenie trybu czarno-białego — 0 wywołań AI.',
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

  // 6. Deterministic numeric SET / DELTA slider matchers
  const setMatch = norm.match(
    /^(?:ustaw|zmień|zmien)\s+([a-ząćęłńóśźż& ]+?)\s+(?:na|do)\s+([+-]?\d+(?:[.,]\d+)?)\s*(?:ev|%|px)?[.!]?$/i
  );
  if (setMatch) {
    const key = resolveSliderKey(setMatch[1]);
    const numericVal = Number(setMatch[2].replace(',', '.'));
    if (key && Number.isFinite(numericVal)) {
      return {
        route: 'deterministic',
        reason: `Jednoznaczne ustawienie parametru „${ADJUSTMENT_BOUNDS[key].label}” — wykonanie lokalne bez AI.`,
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
        reason: `Jednoznaczna zmiana względna parametru „${ADJUSTMENT_BOUNDS[key].label}” — wykonanie lokalne bez AI.`,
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

  // 7. Default: Open freeform photography / creative studio request -> 1 active AI call
  return {
    route: 'automatic-photo',
    reason:
      'Swobodne polecenie fotograficzne lub kreatywne kierowane do aktywnego modelu AI (z pełnym katalogiem narzędzi i możliwością dynamicznego planu wieloetapowego w 1 wywołaniu).',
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
  plannerSource: 'ai-planner' | 'qwen-assisted' | 'deterministic-router';
  qwenLightingArgs?: ApplyAdjustmentsInput | null;
  wantsWarmTone?: boolean;
  wantsCoolTone?: boolean;
  intentKind?: CreativeIntentKind;
  wantsLightingMatch?: boolean;
  landmarks?: FaceLandmarks;
  requestedText?: string | null;
  wantsNoText?: boolean;
  requestedSubjectSide?: 'left' | 'center' | 'right' | null;
  requestedTextSide?: 'left' | 'center' | 'right' | null;
}): CreativeExecutionPlan {
  if (params.intentKind === 'youtube-thumbnail') {
    return buildYouTubeThumbnailExecutionPlan({
      requestId: params.requestId,
      goal: params.goal,
      currentLightroom: params.currentLightroom,
      hasExistingMask: params.hasExistingMask,
      plannerSource: params.plannerSource,
      landmarks: params.landmarks,
      qwenLightingArgs: params.qwenLightingArgs,
      requestedText: params.requestedText,
      wantsNoText: params.wantsNoText,
      requestedSubjectSide: params.requestedSubjectSide,
      requestedTextSide: params.requestedTextSide,
    });
  }

  const steps: CreativePlanStep[] = [];
  let lastStepId: string | null = null;

  if (params.intentKind === 'poster' || params.intentKind === 'ad-graphic' || params.intentKind === 'profile-photo') {
    const tplId =
      params.intentKind === 'profile-photo' || params.intentKind === 'ad-graphic'
        ? 'fb-ads-square'
        : 'fb-ig-portrait';
    const dims =
      tplId === 'fb-ads-square'
        ? { width: 1080, height: 1080, aspect: '1:1' as const }
        : { width: 1080, height: 1350, aspect: '4:5' as const };
    const tplStepId = 'step-1-template';
    steps.push({
      step_id: tplStepId,
      title:
        params.intentKind === 'profile-photo'
          ? 'Format zdjęcia profilowego 1080×1080 (1:1)'
          : params.intentKind === 'poster'
            ? 'Format plakatu 1080×1350 (4:5)'
            : 'Format grafiki reklamowej 1080×1080 (1:1)',
      tool: 'templates_and_presets',
      arguments: TemplatesAndPresetsArgsSchema.parse({
        templateId: tplId,
        width: dims.width,
        height: dims.height,
        safeZone: 'fb-ads',
      }),
      dependencies: [],
      preconditions: ['active_photo_loaded'],
      expected_result: `Płótno ${dims.width}×${dims.height} (${dims.aspect}).`,
    });
    lastStepId = tplStepId;
  }

  const segStepId = lastStepId ? 'step-2-segment' : 'step-1-segment';
  steps.push({
    step_id: segStepId,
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
    dependencies: lastStepId ? [lastStepId] : [],
    preconditions: ['active_photo_loaded', 'target_photo_layer_exists'],
    expected_result: params.hasExistingMask
      ? 'Istniejąca maska obiektu zostaje wykorzystana bez ponownego uruchamiania BiRefNet.'
      : 'Niedestrukcyjna maska alfa postaci zapisana na roboczym stanie projektu.',
  });
  lastStepId = segStepId;

  const bgStepId = steps.length === 2 ? 'step-3-background' : 'step-2-background';
  steps.push({
    step_id: bgStepId,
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
    dependencies: [lastStepId],
    preconditions: ['subject_mask_available'],
    expected_result: `Nowe tło (${params.backgroundSpec.labelPl}) i miękki cień kontaktowy za postacią.`,
  });
  lastStepId = bgStepId;

  // Background replacement alone must leave global Lightroom settings untouched.
  if (params.intentKind !== 'background-replace' || params.wantsLightingMatch) {
    const lightingArgs = computeHarmonizedLightingArgs({
      backgroundSpec: params.backgroundSpec,
      currentLightroom: params.currentLightroom,
      wantsWarmTone: params.wantsWarmTone,
      wantsCoolTone: params.wantsCoolTone,
      qwenSuggestedArgs: params.qwenLightingArgs,
    });

    const lightingStepId = `step-${steps.length + 1}-lighting`;
    steps.push({
      step_id: lightingStepId,
      title: 'Dopasowanie oświetlenia i kolorystyki postaci do tła',
      tool: 'apply_adjustments',
      arguments: lightingArgs,
      dependencies: [lastStepId],
      preconditions: ['active_photo_loaded', 'valid_lightroom_bounds'],
      expected_result:
        'Harmonizacja ekspozycji, cieni, balansu bieli i kontrastu postaci z nowym tłem.',
    });
    lastStepId = lightingStepId;
  }

  if (!params.wantsNoText && params.requestedText && params.requestedText.trim().length > 0) {
    const tSide =
      params.requestedTextSide === 'left' || params.requestedTextSide === 'right'
        ? params.requestedTextSide
        : 'center';
    steps.push({
      step_id: `step-${steps.length + 1}-text`,
      title: `Dodanie edytowalnego napisu: „${params.requestedText.trim()}”`,
      tool: 'text_overlay',
      arguments: TextOverlayArgsSchema.parse({
        text: params.requestedText.trim(),
        name: 'Napis Creative Studio',
        fontFamily: 'Montserrat',
        fontSize: 74,
        fontWeight: 800,
        uppercase: true,
        align: tSide,
        color: '#FFFFFF',
        strokeWidth: 4,
        strokeColor: '#09090B',
        shadowBlur: 18,
        shadowColor: '#000000',
        bgEnabled: false,
        bgColor: '#E11D48',
        xNormalized: tSide === 'left' ? 0.28 : tSide === 'right' ? 0.72 : 0.5,
        yNormalized: 0.22,
        maxWidthNormalized: 0.55,
        safeMarginPct: 8,
      }),
      dependencies: [lastStepId],
      preconditions: ['active_photo_loaded'],
      expected_result: 'Edytowalna warstwa tekstowa TextLayer.',
    });
  }

  return CreativeExecutionPlanSchema.parse({
    plan_id: `plan-${Date.now().toString(36)}`,
    request_id: params.requestId,
    goal: params.goal.trim().slice(0, 320),
    route: 'creative-plan',
    planner_source: params.plannerSource,
    requires_preview: true,
    estimated_qwen_calls: params.plannerSource === 'deterministic-router' ? 0 : 1,
    steps,
  });
}
