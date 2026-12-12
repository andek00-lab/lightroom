import { z } from 'zod';
import { HistogramData, LightroomSettings } from '../types/editor';

export const MCP_TOOL_NAMES = [
  'get_capabilities',
  'get_active_project',
  'get_image_preview',
  'get_editor_settings',
  'get_histogram',
  'apply_adjustments',
  'undo',
  'redo',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export type NumericAdjustmentKey =
  | 'temperature'
  | 'tint'
  | 'exposure'
  | 'contrast'
  | 'highlights'
  | 'shadows'
  | 'whites'
  | 'blacks'
  | 'texture'
  | 'clarity'
  | 'dehaze'
  | 'vibrance'
  | 'saturation'
  | 'desaturation'
  | 'sharpening'
  | 'noiseReduction'
  | 'vignette'
  | 'grain';

export const ADJUSTMENT_BOUNDS: Record<
  NumericAdjustmentKey,
  { min: number; max: number; step: number; defaultValue: number; label: string }
> = {
  temperature: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Temperatura' },
  tint: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Tinta' },
  exposure: { min: -3, max: 3, step: 0.05, defaultValue: 0, label: 'Ekspozycja (EV)' },
  contrast: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Kontrast' },
  highlights: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Światła' },
  shadows: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Cienie' },
  whites: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Biele' },
  blacks: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Czernie' },
  texture: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Tekstura' },
  clarity: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Przejrzystość' },
  dehaze: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Usunięcie zamglenia' },
  vibrance: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Jaskrawość' },
  saturation: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Nasycenie' },
  desaturation: { min: 0, max: 100, step: 1, defaultValue: 0, label: 'Desaturacja' },
  sharpening: { min: 0, max: 100, step: 1, defaultValue: 0, label: 'Wyostrzenie' },
  noiseReduction: { min: 0, max: 100, step: 1, defaultValue: 0, label: 'Odszumianie' },
  vignette: { min: -100, max: 100, step: 1, defaultValue: 0, label: 'Winieta' },
  grain: { min: 0, max: 100, step: 1, defaultValue: 0, label: 'Ziarno' },
};

export const EmptyInputSchema = z.object({}).strict();

export const GetImagePreviewInputSchema = z
  .object({
    maxDimension: z.number().int().min(128).max(1600).optional(),
    format: z.enum(['jpeg', 'png']).optional(),
    quality: z.number().min(0.3).max(1).optional(),
  })
  .strict();

export const ApplyAdjustmentsInputSchema = z
  .object({
    temperature: z.number().min(-100).max(100).optional(),
    tint: z.number().min(-100).max(100).optional(),
    exposure: z.number().min(-3).max(3).optional(),
    contrast: z.number().min(-100).max(100).optional(),
    highlights: z.number().min(-100).max(100).optional(),
    shadows: z.number().min(-100).max(100).optional(),
    whites: z.number().min(-100).max(100).optional(),
    blacks: z.number().min(-100).max(100).optional(),
    texture: z.number().min(-100).max(100).optional(),
    clarity: z.number().min(-100).max(100).optional(),
    dehaze: z.number().min(-100).max(100).optional(),
    vibrance: z.number().min(-100).max(100).optional(),
    saturation: z.number().min(-100).max(100).optional(),
    desaturation: z.number().min(0).max(100).optional(),
    blackAndWhite: z.boolean().optional(),
    sharpening: z.number().min(0).max(100).optional(),
    noiseReduction: z.number().min(0).max(100).optional(),
    vignette: z.number().min(-100).max(100).optional(),
    grain: z.number().min(0).max(100).optional(),
    reset: z.boolean().optional(),
    mode: z.enum(['set', 'delta']).optional(),
    reason: z.string().trim().max(240).optional(),
  })
  .strict()
  .refine(
    (val) => {
      if (val.reset) return true;
      return Object.entries(val).some(
        ([k, v]) => k !== 'mode' && k !== 'reason' && k !== 'reset' && v !== undefined
      );
    },
    { message: 'Podaj co najmniej jeden parametr korekcji lub ustaw reset: true.' }
  );

export type GetImagePreviewInput = z.infer<typeof GetImagePreviewInputSchema>;
export type ApplyAdjustmentsInput = z.infer<typeof ApplyAdjustmentsInputSchema>;

export interface McpBridgeSettings {
  enabled: boolean; // default false
  approvedProjectIds: string[];
  allowImagePreview: boolean; // default false
  requireWriteApproval: boolean; // default true
  httpTransportEnabled: boolean; // default false
}

export const DEFAULT_MCP_BRIDGE_SETTINGS: McpBridgeSettings = {
  enabled: false,
  approvedProjectIds: [],
  allowImagePreview: false,
  requireWriteApproval: true,
  httpTransportEnabled: false,
};

export type CommandSource = 'ui' | 'mcp' | 'andy';

export type CommandErrorCode =
  | 'MCP_DISABLED'
  | 'PROJECT_NOT_APPROVED'
  | 'PREVIEW_CONSENT_REQUIRED'
  | 'USER_REJECTED'
  | 'VALIDATION_ERROR'
  | 'NO_ACTIVE_PROJECT'
  | 'NO_UNDO_AVAILABLE'
  | 'NO_REDO_AVAILABLE'
  | 'STALE_STATE'
  | 'DUPLICATE_REQUEST'
  | 'CANCELLED'
  | 'BRIDGE_UNAVAILABLE'
  | 'EXECUTION_ERROR';

export interface McpAuditEntry {
  id: string;
  timestamp: string;
  tool: McpToolName;
  source: CommandSource;
  actor: string;
  status: 'success' | 'rejected' | 'error' | 'cancelled';
  summary: string;
  undoStepCreated: boolean;
  durationMs: number;
  errorCode?: CommandErrorCode;
}

export interface McpPendingApproval {
  id: string;
  tool: McpToolName;
  source?: CommandSource;
  requestId?: string;
  title: string;
  description: string;
  projectId: string;
  projectName: string;
  kind: 'project-access' | 'image-preview' | 'mutation';
  payloadSummary: string[];
  createdAt: number;
}

export interface McpCapabilitiesOutput {
  appName: string;
  protocol: 'mcp';
  bridgeVersion: string;
  tools: McpToolName[];
  transports: string[];
  security: {
    enabledByDefault: false;
    loopbackOnly: true;
    sourceFilesProtected: true;
    singleUndoStepPerTransaction: true;
    projectApproved: boolean;
    imagePreviewConsented: boolean;
    requireWriteApproval: boolean;
  };
  adjustmentBounds: typeof ADJUSTMENT_BOUNDS;
}

export interface McpActiveProjectOutput {
  projectId: string;
  projectName: string;
  activePhotoId: string | null;
  activePhotoName: string | null;
  templateId: string;
  canvasWidth: number;
  canvasHeight: number;
  layerCount: number;
  layers: Array<{
    id: string;
    name: string;
    type: string;
    visible: boolean;
    locked: boolean;
  }>;
  history: {
    canUndo: boolean;
    canRedo: boolean;
    historyLength: number;
    historyIndex: number;
  };
  sourceFilesProtected: true;
}

export interface McpEditorSettingsOutput {
  templateId: string;
  backgroundMode: string;
  retouchEnabled: boolean;
  adjustments: Pick<
    LightroomSettings,
    | 'temperature'
    | 'tint'
    | 'exposure'
    | 'contrast'
    | 'highlights'
    | 'shadows'
    | 'whites'
    | 'blacks'
    | 'texture'
    | 'clarity'
    | 'dehaze'
    | 'vibrance'
    | 'saturation'
    | 'desaturation'
    | 'blackAndWhite'
    | 'sharpening'
    | 'noiseReduction'
    | 'vignette'
    | 'grain'
  >;
  studioLightsCount: number;
  adjustmentMasksCount: number;
}

export interface McpHistogramOutput {
  width: number;
  height: number;
  bins: number;
  avgBrightnessPct: number;
  shadowClippingPct: number;
  highlightClippingPct: number;
  histogram: HistogramData;
}

export interface McpImagePreviewOutput {
  mimeType: 'image/png' | 'image/jpeg';
  width: number;
  height: number;
  dataBase64: string;
  byteLength: number;
}

export interface McpApplyAdjustmentsOutput {
  appliedKeys: string[];
  mode: 'set' | 'delta' | 'reset';
  undoStepCreated: true;
  adjustments: McpEditorSettingsOutput['adjustments'];
  history: McpActiveProjectOutput['history'];
}

export interface McpHistoryActionOutput {
  action: 'undo' | 'redo';
  executed: true;
  history: McpActiveProjectOutput['history'];
  adjustments: McpEditorSettingsOutput['adjustments'];
}

export interface McpBridgeCommandRequest {
  requestId: string;
  tool: McpToolName;
  args: unknown;
  actor?: string;
}

export interface McpBridgeCommandResponse<T = unknown> {
  requestId: string;
  ok: boolean;
  result?: T;
  error?: {
    code: CommandErrorCode;
    message: string;
    details?: unknown;
  };
  durationMs: number;
}

export type McpTransportMode = 'stdio' | 'streamable-http';

export interface McpManagedServerStatus {
  supported: boolean;
  running: boolean;
  transport: McpTransportMode | 'none';
  pid: number | null;
  serverScriptPath: string;
  serverScriptExists: boolean;
  discoveryPath: string;
  discoveryFileExists: boolean;
  aclVerified: boolean;
  httpUrl: string | null;
  lastError: string | null;
  startedAt: number | null;
  recentLogs: string[];
}

export interface McpDiagnosticsResult {
  ok: boolean;
  checkedAt: string;
  durationMs: number;
  transport: McpTransportMode;
  runtimeExecutable: string;
  usingBundledElectronNode: boolean;
  serverScriptPath: string;
  serverScriptExists: boolean;
  discoveryPath: string;
  discoveryFileExists: boolean;
  aclVerified: boolean;
  bridgeEnabled: boolean;
  uiConnected: boolean;
  toolsCount: number;
  expectedToolsCount: number;
  toolsFound: McpToolName[];
  missingTools: McpToolName[];
  capabilitiesOk: boolean;
  summary: string;
  error?: string;
}

export interface McpClientConfigSnippet {
  transport: McpTransportMode;
  json: string;
  command: string;
  args: string[];
  discoveryPath: string;
  note: string;
}

