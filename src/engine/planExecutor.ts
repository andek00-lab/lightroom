import {
  BackgroundReplaceStepArgs,
  BiRefNetStepArgs,
  computeSnapshotChecksum,
  CreativeApplyAdjustmentsArgs,
  CreativeExecutionPlan,
  CreativeExecutionPlanSchema,
  CreativeExecutionReport,
  CreativePerformanceMetrics,
  CreativePlanStep,
  CreativeStepExecutionResult,
  CreativeTransactionDiagnostics,
  CreativeTransactionStatus,
  CropAndFramingArgs,
  TemplatesAndPresetsArgs,
  TextOverlayArgs,
} from '../shared/creativeAgentContract';
import { getPhotographyToolSpec } from '../shared/photographyToolRegistry';
import { ADJUSTMENT_BOUNDS, CommandErrorCode, NumericAdjustmentKey } from '../shared/mcpContract';
import { clampAdjustmentValue } from '../shared/andyEngineContract';
import { CommandExecutionError, ExpectedProjectStateGuard } from './commandEngine';
import {
  AiHistoryStepMetadata,
  EditorLayer,
  EditorSnapshot,
  LightroomSettings,
  PhotoLayer,
} from '../types/editor';

export interface CreativePlanValidationResult {
  valid: boolean;
  validationMs: number;
  errors: string[];
  plan?: CreativeExecutionPlan;
}

export interface CreativeToolAdapter<TSnapshot = EditorSnapshot> {
  getProjectName: () => string;
  hasActivePhoto: () => boolean;
  getLayers: () => EditorLayer[];
  hasExistingSubjectMask: () => boolean;
  getStateGuard: () => ExpectedProjectStateGuard;
  captureWorkingSnapshot: () => TSnapshot;
  cloneSnapshot?: (snapshot: TSnapshot) => TSnapshot;
  restoreWorkingSnapshot: (snapshot: TSnapshot) => Promise<void> | void;
  runBiRefNetSegmentation: (
    args: BiRefNetStepArgs,
    signal?: AbortSignal,
    onProgress?: (pct: number, stage: string) => void
  ) => Promise<{
    summary: string;
    backend?: 'webgpu' | 'wasm';
  }>;
  applyWorkingBackground: (
    args: BackgroundReplaceStepArgs,
    signal?: AbortSignal
  ) => Promise<{
    summary: string;
  }>;
  applyWorkingAdjustments: (
    args: CreativeApplyAdjustmentsArgs,
    signal?: AbortSignal
  ) => Promise<{
    summary: string;
  }>;
  applyWorkingTemplateOrPreset?: (
    args: TemplatesAndPresetsArgs,
    signal?: AbortSignal
  ) => Promise<{
    summary: string;
  }>;
  applyWorkingCropAndFraming?: (
    args: CropAndFramingArgs,
    signal?: AbortSignal
  ) => Promise<{
    summary: string;
  }>;
  applyWorkingTextOverlay?: (
    args: TextOverlayArgs,
    signal?: AbortSignal
  ) => Promise<{
    summary: string;
  }>;
  renderWorkingPreview: (signal?: AbortSignal) => Promise<string | null>;
  commitWorkingPreviewAsSingleUndo: (info: {
    sessionId: string;
    plan: CreativeExecutionPlan;
    prePreviewSnapshot: TSnapshot;
    postPreviewSnapshot: TSnapshot;
    reportSummary: string;
  }) => Promise<void> | void;
  commitStepAsUndo?: (info: {
    sessionId: string;
    plan: CreativeExecutionPlan;
    step: CreativePlanStep;
    stepIndex: number;
    preStepSnapshot: TSnapshot;
    postStepSnapshot: TSnapshot;
    aiStepMeta: AiHistoryStepMetadata;
    summary: string;
  }) => Promise<void> | void;
}

export interface CreativePreviewSession<TSnapshot = EditorSnapshot> {
  sessionId: string;
  status: CreativeTransactionStatus;
  plan: CreativeExecutionPlan;
  prePreviewSnapshot: TSnapshot;
  postPreviewSnapshot: TSnapshot;
  prePreviewGuard: ExpectedProjectStateGuard;
  beforePreviewDataUrl: string | null;
  afterPreviewDataUrl: string | null;
  report: CreativeExecutionReport;
  diagnostics: CreativeTransactionDiagnostics;
}

export interface CreativeDirectExecutionResult<TSnapshot = EditorSnapshot> {
  sessionId: string;
  plan: CreativeExecutionPlan;
  prePlanSnapshot: TSnapshot;
  postPlanSnapshot: TSnapshot;
  beforePreviewDataUrl: string | null;
  afterPreviewDataUrl: string | null;
  report: CreativeExecutionReport;
  diagnostics: CreativeTransactionDiagnostics;
}

export function hasSubjectMaskOnLayers(layers: EditorLayer[]): boolean {
  const target =
    layers.find(
      (l): l is PhotoLayer =>
        l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
    ) ?? layers.find((l): l is PhotoLayer => l.type === 'photo');
  if (!target) return false;
  return Boolean(
    (target.maskEnabled && target.maskSrc) || (target.useCutout && target.cutoutSrc)
  );
}

export function mergeLightroomWithCreativeArgs(
  current: LightroomSettings,
  args: CreativeApplyAdjustmentsArgs
): LightroomSettings {
  const next: LightroomSettings = {
    ...current,
    curveRgb: current.curveRgb.map((p) => ({ ...p })),
    curveR: current.curveR.map((p) => ({ ...p })),
    curveG: current.curveG.map((p) => ({ ...p })),
    curveB: current.curveB.map((p) => ({ ...p })),
    hsl: {
      red: { ...current.hsl.red },
      orange: { ...current.hsl.orange },
      yellow: { ...current.hsl.yellow },
      green: { ...current.hsl.green },
      blue: { ...current.hsl.blue },
      purple: { ...current.hsl.purple },
    },
    studioLights: current.studioLights?.map((l) => ({ ...l })),
    adjustmentMasks: current.adjustmentMasks?.map((m) => ({
      ...m,
      adjustments: { ...m.adjustments },
    })),
  };

  const mode = args.mode ?? 'set';
  const numericKeys = Object.keys(ADJUSTMENT_BOUNDS) as NumericAdjustmentKey[];
  for (const key of numericKeys) {
    const val = args[key];
    if (typeof val !== 'number' || !Number.isFinite(val)) continue;
    const rawTarget = mode === 'delta' ? current[key] + val : val;
    next[key] = clampAdjustmentValue(key, rawTarget);
  }
  if (typeof args.blackAndWhite === 'boolean') {
    next.blackAndWhite = args.blackAndWhite;
  }
  return next;
}

export function validateCreativePlan(
  rawPlan: unknown,
  stateCheck: {
    hasActivePhoto: boolean;
    hasExistingMask: boolean;
    hasPhotoLayer: boolean;
  }
): CreativePlanValidationResult {
  const t0 = performance.now();
  const parsed = CreativeExecutionPlanSchema.safeParse(rawPlan);
  if (!parsed.success) {
    return {
      valid: false,
      validationMs: Math.round((performance.now() - t0) * 100) / 100,
      errors: parsed.error.issues.map(
        (i) => `${i.path.join('.') || 'plan'}: ${i.message}`
      ),
    };
  }

  const plan = parsed.data;
  const errors: string[] = [];

  if (!stateCheck.hasActivePhoto || !stateCheck.hasPhotoLayer) {
    errors.push('Brak aktywnego zdjęcia lub warstwy foto w edytorze.');
  }

  const seenStepIds = new Set<string>();
  const completedInOrder = new Set<string>();
  let upstreamProducesMask = stateCheck.hasExistingMask;

  for (const step of plan.steps) {
    if (seenStepIds.has(step.step_id)) {
      errors.push(`Zduplikowany identyfikator kroku: ${step.step_id}.`);
      continue;
    }
    seenStepIds.add(step.step_id);

    const spec = getPhotographyToolSpec(step.tool);
    if (!spec || !spec.availableInCreativeAgentV3) {
      errors.push(
        `Narzędzie "${step.tool}" nie jest dostępne w bieżącej wersji PlanExecutor.`
      );
    }

    for (const dep of step.dependencies) {
      if (!completedInOrder.has(dep)) {
        errors.push(
          `Krok "${step.step_id}" zależy od "${dep}", który nie został zadeklarowany wcześniej.`
        );
      }
    }

    if (step.tool === 'birefnet_segmentation') {
      upstreamProducesMask = true;
    }

    if (step.tool === 'background_replace' && !upstreamProducesMask) {
      errors.push(
        `Krok "${step.step_id}" (background_replace) wymaga istniejącej maski obiektu albo wcześniejszego kroku birefnet_segmentation.`
      );
    }

    completedInOrder.add(step.step_id);
  }

  return {
    valid: errors.length === 0,
    validationMs: Math.round((performance.now() - t0) * 100) / 100,
    errors,
    ...(errors.length === 0 ? { plan } : {}),
  };
}

function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function roundMs(ms: number): number {
  return Math.max(0, Math.round(ms));
}

function guardsEqual(
  a: ExpectedProjectStateGuard,
  b: ExpectedProjectStateGuard
): boolean {
  return (
    a.projectId === b.projectId &&
    a.stateRevision === b.stateRevision &&
    a.historyIndex === b.historyIndex
  );
}

function cloneGenericSnapshot<TSnapshot>(
  snapshot: TSnapshot,
  customClone?: (snap: TSnapshot) => TSnapshot
): TSnapshot {
  if (customClone) return customClone(snapshot);
  return JSON.parse(JSON.stringify(snapshot)) as TSnapshot;
}

function createSessionId(): string {
  return `ctx-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

const ALLOWED_TRANSITIONS: Record<CreativeTransactionStatus, CreativeTransactionStatus[]> = {
  IDLE: ['EXECUTING'],
  EXECUTING: ['PREVIEW_READY', 'COMMITTING', 'COMMITTED', 'CANCELLING', 'FAILED'],
  PREVIEW_READY: ['COMMITTING', 'DISCARDING'],
  COMMITTING: ['COMMITTED', 'FAILED'],
  COMMITTED: [],
  DISCARDING: ['DISCARDED'],
  DISCARDED: [],
  CANCELLING: ['CANCELLED'],
  CANCELLED: [],
  FAILED: ['ROLLED_BACK'],
  ROLLED_BACK: [],
};

function cloneDiagnostics(d: CreativeTransactionDiagnostics): CreativeTransactionDiagnostics {
  return {
    ...d,
    transitions: d.transitions.map((t) => ({ ...t })),
  };
}

export class CreativePlanExecutor {
  private readonly executedRequestIds = new Set<string>();
  private readonly committedSessionIds = new Set<string>();
  private readonly inFlightCommits = new Map<string, Promise<CreativeExecutionReport>>();
  private previewInProgress = false;
  private lastDiagnostics: CreativeTransactionDiagnostics | null = null;

  hasExecutedRequest(requestId: string): boolean {
    return this.executedRequestIds.has(requestId);
  }

  hasCommittedSession(sessionId: string): boolean {
    return this.committedSessionIds.has(sessionId);
  }

  getLastDiagnostics(): CreativeTransactionDiagnostics | null {
    return this.lastDiagnostics ? cloneDiagnostics(this.lastDiagnostics) : null;
  }

  private transitionDiagnostics(
    diag: CreativeTransactionDiagnostics,
    to: CreativeTransactionStatus,
    reason?: string
  ): void {
    const allowed = ALLOWED_TRANSITIONS[diag.status] ?? [];
    if (!allowed.includes(to)) {
      throw new CommandExecutionError(
        'VALIDATION_ERROR',
        `Niedozwolone przejście stanu transakcji ${diag.sessionId}: ${diag.status} → ${to}.`
      );
    }
    const at = new Date().toISOString();
    diag.transitions.push({
      from: diag.status,
      to,
      at,
      ...(reason ? { reason } : {}),
    });
    diag.status = to;
    diag.updatedAt = at;
    this.lastDiagnostics = cloneDiagnostics(diag);
  }

  private transitionSession<TSnapshot>(
    session: CreativePreviewSession<TSnapshot>,
    to: CreativeTransactionStatus,
    reason?: string
  ): void {
    this.transitionDiagnostics(session.diagnostics, to, reason);
    session.status = to;
    session.report.transactionStatus = to;
    session.report.transactionDiagnostics = cloneDiagnostics(session.diagnostics);
  }

  private async runSingleCreativeStep<TSnapshot>(
    step: CreativePlanStep,
    entry: CreativeStepExecutionResult,
    stepIdx: number,
    totalSteps: number,
    adapter: CreativeToolAdapter<TSnapshot>,
    opts: {
      signal?: AbortSignal;
      onStepUpdate?: (steps: CreativeStepExecutionResult[]) => void;
      onProgress?: (pct: number, stage: string) => void;
    },
    completedStepIds: Set<string>,
    stepResults: CreativeStepExecutionResult[]
  ): Promise<{
    skipped: boolean;
    birefnetMsDelta: number;
    compositionMsDelta: number;
    birefnetBackendUpdate?: string;
  }> {
    const stepStart = nowMs();
    entry.status = 'running';
    opts.onStepUpdate?.([...stepResults]);

    try {
      if (step.tool === 'birefnet_segmentation') {
        if (
          step.arguments.reuseExistingMask !== false &&
          adapter.hasExistingSubjectMask()
        ) {
          entry.status = 'skipped';
          entry.durationMs = 0;
          entry.historyStepCreated = false;
          entry.skipReason =
            'Istniejąca maska obiektu została ponownie wykorzystana bez ponownej segmentacji BiRefNet.';
          entry.summary = entry.skipReason;
          completedStepIds.add(step.step_id);
          opts.onStepUpdate?.([...stepResults]);
          opts.onProgress?.(
            Math.round(((stepIdx + 1) / totalSteps) * 90),
            'Pominięto BiRefNet — wykorzystano istniejącą maskę'
          );
          return {
            skipped: true,
            birefnetMsDelta: 0,
            compositionMsDelta: 0,
            birefnetBackendUpdate: 'maska z projektu (BiRefNet pominięty)',
          };
        }

        const segRes = await adapter.runBiRefNetSegmentation(
          step.arguments,
          opts.signal,
          (pct, stage) => {
            const overall = Math.round(
              (stepIdx / totalSteps) * 90 + (pct / 100) * (90 / totalSteps)
            );
            opts.onProgress?.(overall, stage);
          }
        );
        const dur = roundMs(nowMs() - stepStart);
        entry.status = 'completed';
        entry.durationMs = dur;
        entry.summary = segRes.summary;
        completedStepIds.add(step.step_id);
        return {
          skipped: false,
          birefnetMsDelta: dur,
          compositionMsDelta: 0,
          birefnetBackendUpdate: segRes.backend ?? 'onnx',
        };
      }

      if (step.tool === 'background_replace') {
        if (!adapter.hasExistingSubjectMask()) {
          throw new CommandExecutionError(
            'VALIDATION_ERROR',
            'Brak maski obiektu do bezpiecznej podmiany tła.'
          );
        }
        const bgRes = await adapter.applyWorkingBackground(step.arguments, opts.signal);
        const dur = roundMs(nowMs() - stepStart);
        entry.status = 'completed';
        entry.durationMs = dur;
        entry.summary = bgRes.summary;
        completedStepIds.add(step.step_id);
        return { skipped: false, birefnetMsDelta: 0, compositionMsDelta: dur };
      }

      if (step.tool === 'apply_adjustments') {
        const adjRes = await adapter.applyWorkingAdjustments(step.arguments, opts.signal);
        const dur = roundMs(nowMs() - stepStart);
        entry.status = 'completed';
        entry.durationMs = dur;
        entry.summary = adjRes.summary;
        completedStepIds.add(step.step_id);
        return { skipped: false, birefnetMsDelta: 0, compositionMsDelta: dur };
      }

      if (step.tool === 'templates_and_presets') {
        if (!adapter.applyWorkingTemplateOrPreset) {
          throw new CommandExecutionError(
            'EXECUTION_ERROR',
            'Adapter wykonawczy nie obsługuje narzędzia templates_and_presets.'
          );
        }
        const tplRes = await adapter.applyWorkingTemplateOrPreset(
          step.arguments,
          opts.signal
        );
        const dur = roundMs(nowMs() - stepStart);
        entry.status = 'completed';
        entry.durationMs = dur;
        entry.summary = tplRes.summary;
        completedStepIds.add(step.step_id);
        return { skipped: false, birefnetMsDelta: 0, compositionMsDelta: dur };
      }

      if (step.tool === 'crop_and_framing') {
        if (!adapter.applyWorkingCropAndFraming) {
          throw new CommandExecutionError(
            'EXECUTION_ERROR',
            'Adapter wykonawczy nie obsługuje narzędzia crop_and_framing.'
          );
        }
        const cropRes = await adapter.applyWorkingCropAndFraming(
          step.arguments,
          opts.signal
        );
        const dur = roundMs(nowMs() - stepStart);
        entry.status = 'completed';
        entry.durationMs = dur;
        entry.summary = cropRes.summary;
        completedStepIds.add(step.step_id);
        return { skipped: false, birefnetMsDelta: 0, compositionMsDelta: dur };
      }

      if (step.tool === 'text_overlay') {
        if (!adapter.applyWorkingTextOverlay) {
          throw new CommandExecutionError(
            'EXECUTION_ERROR',
            'Adapter wykonawczy nie obsługuje narzędzia text_overlay.'
          );
        }
        const txtRes = await adapter.applyWorkingTextOverlay(step.arguments, opts.signal);
        const dur = roundMs(nowMs() - stepStart);
        entry.status = 'completed';
        entry.durationMs = dur;
        entry.summary = txtRes.summary;
        completedStepIds.add(step.step_id);
        return { skipped: false, birefnetMsDelta: 0, compositionMsDelta: dur };
      }

      throw new CommandExecutionError(
        'VALIDATION_ERROR',
        `Nieznane narzędzie planu: ${String((step as { tool?: unknown }).tool)}.`
      );
    } catch (stepErr) {
      entry.durationMs = roundMs(nowMs() - stepStart);
      const isCancel =
        opts.signal?.aborted ||
        (stepErr instanceof CommandExecutionError && stepErr.code === 'CANCELLED');
      entry.status = isCancel ? 'cancelled' : 'failed';
      entry.historyStepCreated = false;
      entry.errorMessage =
        stepErr instanceof Error ? stepErr.message : 'Błąd wykonania kroku planu.';
      throw stepErr;
    }
  }

  /**
   * Direct step-level execution (LUMINA-ANDY-04-FIX-01):
   * Each completed logical tool step that modifies the project commits
   * atomically into its own Undo history entry tagged with AiHistoryStepMetadata.
   * Skipped or no-op steps never create history entries.
   * Mid-plan failure or cancellation rolls back ONLY the current incomplete step
   * while preserving all previously completed steps in editor state & Undo history.
   */
  async executePlanDirect<TSnapshot>(
    planInput: CreativeExecutionPlan,
    adapter: CreativeToolAdapter<TSnapshot>,
    opts: {
      expectedState?: ExpectedProjectStateGuard;
      signal?: AbortSignal;
      contextBuildMs?: number;
      qwenInferenceMs?: number;
      qwenCallCount?: number;
      qwenDeviceUsed?: string | null;
      providerId?: string;
      modelId?: string;
      onStepUpdate?: (steps: CreativeStepExecutionResult[]) => void;
      onProgress?: (pct: number, stage: string) => void;
    } = {}
  ): Promise<CreativeDirectExecutionResult<TSnapshot>> {
    if (this.previewInProgress) {
      throw new CommandExecutionError(
        'VALIDATION_ERROR',
        'Trwa już wykonywanie innego planu wieloetapowego.'
      );
    }

    if (opts.signal?.aborted) {
      throw new CommandExecutionError('CANCELLED', 'Wykonanie planu zostało anulowane.');
    }

    if (this.executedRequestIds.has(planInput.request_id)) {
      throw new CommandExecutionError(
        'DUPLICATE_REQUEST',
        `Żądanie ${planInput.request_id} zostało już wykonane.`
      );
    }

    const startGuard = adapter.getStateGuard();
    if (opts.expectedState && !guardsEqual(opts.expectedState, startGuard)) {
      throw new CommandExecutionError(
        'STALE_STATE',
        'Stan projektu zmienił się przed rozpoczęciem wykonywania planu.'
      );
    }

    const layers = adapter.getLayers();
    const validation = validateCreativePlan(planInput, {
      hasActivePhoto: adapter.hasActivePhoto(),
      hasExistingMask: adapter.hasExistingSubjectMask(),
      hasPhotoLayer: layers.some((l) => l.type === 'photo'),
    });

    if (!validation.valid || !validation.plan) {
      throw new CommandExecutionError(
        'VALIDATION_ERROR',
        `Plan wieloetapowy jest niepoprawny: ${validation.errors.join(' ')}`
      );
    }

    if (!adapter.commitStepAsUndo) {
      throw new CommandExecutionError(
        'EXECUTION_ERROR',
        'Adapter wykonawczy nie obsługuje zapisu pojedynczych kroków historii (commitStepAsUndo).'
      );
    }

    const plan = validation.plan;
    const sessionId = createSessionId();
    const createdAt = new Date().toISOString();
    const prePlanSnapshot = cloneGenericSnapshot(
      adapter.captureWorkingSnapshot(),
      adapter.cloneSnapshot
    );
    const diagnostics: CreativeTransactionDiagnostics = {
      sessionId,
      planId: plan.plan_id,
      requestId: plan.request_id,
      status: 'IDLE',
      transitions: [],
      stateRevisionBefore: startGuard.stateRevision ?? null,
      stateRevisionAfter: startGuard.stateRevision ?? null,
      historyIndexBefore: startGuard.historyIndex ?? null,
      historyIndexAfter: startGuard.historyIndex ?? null,
      createdAt,
      updatedAt: createdAt,
      committedAt: null,
      rollbackSource: null,
      staleReason: null,
      preSnapshotHash: computeSnapshotChecksum(prePlanSnapshot),
      postSnapshotHash: null,
      finalRuntimeHash: null,
    };

    this.transitionDiagnostics(diagnostics, 'EXECUTING', 'start_direct_plan_execution');

    const totalStart = nowMs();
    const stepResults: CreativeStepExecutionResult[] = plan.steps.map((s) => ({
      stepId: s.step_id,
      title: s.title,
      tool: s.tool,
      status: 'pending',
      durationMs: 0,
      summary: s.expected_result,
      historyStepCreated: false,
    }));

    const beforePreviewDataUrl = await adapter
      .renderWorkingPreview(opts.signal)
      .catch(() => null);

    let birefnetMs = 0;
    let compositionMs = 0;
    let birefnetBackend: string | null = null;
    let rollbackPerformed = false;
    let undoStepsCreated = 0;
    let completedStepsCount = 0;
    let outcomeStatus: 'committed' | 'cancelled' | 'failed' = 'committed';
    let failedStepId: string | undefined;
    let stopErrorCode: CommandErrorCode | undefined;
    let stopErrorMessage: string | undefined;
    let expectedStepGuard: ExpectedProjectStateGuard = { ...startGuard };

    this.previewInProgress = true;

    const markRemainingPendingCancelled = (fromIdx: number, reasonText: string) => {
      for (let j = fromIdx; j < stepResults.length; j += 1) {
        if (stepResults[j].status === 'pending') {
          stepResults[j].status = 'cancelled';
          stepResults[j].historyStepCreated = false;
          stepResults[j].summary = reasonText;
        }
      }
    };

    try {
      opts.onStepUpdate?.([...stepResults]);
      const completedStepIds = new Set<string>();

      for (let idx = 0; idx < plan.steps.length; idx += 1) {
        const step = plan.steps[idx];
        const entry = stepResults[idx];

        if (opts.signal?.aborted) {
          outcomeStatus = 'cancelled';
          stopErrorCode = 'CANCELLED';
          stopErrorMessage = 'Wykonanie planu zostało przerwane przez użytkownika.';
          markRemainingPendingCancelled(
            idx,
            'Pominięto po anulowaniu wykonywania planu.'
          );
          break;
        }

        const currentGuard = adapter.getStateGuard();
        if (!guardsEqual(expectedStepGuard, currentGuard)) {
          diagnostics.staleReason =
            currentGuard.projectId !== expectedStepGuard.projectId
              ? 'project_changed_during_execution'
              : 'state_or_history_changed_during_execution';
          throw new CommandExecutionError(
            'STALE_STATE',
            'Stan projektu lub historia uległy zmianie w trakcie wykonywania planu.',
            {
              sessionId,
              undoStepsCreated,
              completedStepsCount,
              steps: stepResults,
              diagnostics: cloneDiagnostics(diagnostics),
            }
          );
        }

        const missingDep = step.dependencies.find((depId) => !completedStepIds.has(depId));
        if (missingDep) {
          outcomeStatus = 'failed';
          failedStepId = step.step_id;
          stopErrorCode = 'EXECUTION_ERROR';
          stopErrorMessage = `Krok ${step.step_id} wymaga ukończenia zależności ${missingDep}.`;
          entry.status = 'failed';
          entry.errorMessage = stopErrorMessage;
          markRemainingPendingCancelled(
            idx + 1,
            'Przerwano z powodu niespełnionej zależności wcześniejszego kroku.'
          );
          break;
        }

        const preStepSnapshot = cloneGenericSnapshot(
          adapter.captureWorkingSnapshot(),
          adapter.cloneSnapshot
        );
        const preStepChecksum = computeSnapshotChecksum(preStepSnapshot);

        let stepRan = false;
        try {
          const res = await this.runSingleCreativeStep(
            step,
            entry,
            idx,
            plan.steps.length,
            adapter,
            opts,
            completedStepIds,
            stepResults
          );
          birefnetMs += res.birefnetMsDelta;
          compositionMs += res.compositionMsDelta;
          if (res.birefnetBackendUpdate) {
            birefnetBackend = res.birefnetBackendUpdate;
          }
          if (res.skipped) {
            continue;
          }
          stepRan = true;
        } catch (stepErr) {
          const isCancel =
            opts.signal?.aborted ||
            (stepErr instanceof CommandExecutionError && stepErr.code === 'CANCELLED');
          const code: CommandErrorCode =
            stepErr instanceof CommandExecutionError
              ? stepErr.code
              : isCancel
                ? 'CANCELLED'
                : 'EXECUTION_ERROR';

          const liveGuard = adapter.getStateGuard();
          if (liveGuard.projectId === startGuard.projectId) {
            try {
              await adapter.restoreWorkingSnapshot(
                cloneGenericSnapshot(preStepSnapshot, adapter.cloneSnapshot)
              );
              rollbackPerformed = true;
              diagnostics.rollbackSource = isCancel
                ? `step_cancel_rollback:${step.step_id}`
                : `step_error_rollback:${step.step_id}`;
            } catch {
              diagnostics.rollbackSource = `step_rollback_failed:${step.step_id}`;
            }
          } else {
            diagnostics.staleReason = 'project_changed_during_step_error';
            diagnostics.rollbackSource = 'step:project_changed_skip_restore';
          }

          outcomeStatus = isCancel ? 'cancelled' : 'failed';
          stopErrorCode = code;
          stopErrorMessage =
            stepErr instanceof Error
              ? stepErr.message
              : 'Nie udało się wykonać kroku planu AI.';
          if (!isCancel) {
            failedStepId = step.step_id;
          }
          markRemainingPendingCancelled(
            idx + 1,
            isCancel
              ? 'Anulowano kolejny etap po przerwaniu przez użytkownika.'
              : `Przerwano zależny etap po błędzie w kroku „${step.title}”.`
          );
          opts.onStepUpdate?.([...stepResults]);
          break;
        }

        if (stepRan && opts.signal?.aborted) {
          const liveGuard = adapter.getStateGuard();
          if (liveGuard.projectId === startGuard.projectId) {
            await adapter.restoreWorkingSnapshot(
              cloneGenericSnapshot(preStepSnapshot, adapter.cloneSnapshot)
            );
            rollbackPerformed = true;
            diagnostics.rollbackSource = `step_cancel_rollback_pre_commit:${step.step_id}`;
          }
          entry.status = 'cancelled';
          entry.historyStepCreated = false;
          completedStepIds.delete(step.step_id);
          outcomeStatus = 'cancelled';
          stopErrorCode = 'CANCELLED';
          stopErrorMessage = 'Przerwano krok przed zapisaniem do historii.';
          markRemainingPendingCancelled(
            idx + 1,
            'Anulowano kolejny etap po przerwaniu przez użytkownika.'
          );
          opts.onStepUpdate?.([...stepResults]);
          break;
        }

        // Capture post-step snapshot and record Undo history ONLY if project state actually changed
        const postStepSnapshot = cloneGenericSnapshot(
          adapter.captureWorkingSnapshot(),
          adapter.cloneSnapshot
        );
        const postStepChecksum = computeSnapshotChecksum(postStepSnapshot);

        if (postStepChecksum === preStepChecksum) {
          entry.historyStepCreated = false;
          completedStepsCount += 1;
          opts.onStepUpdate?.([...stepResults]);
          opts.onProgress?.(
            Math.round(((idx + 1) / plan.steps.length) * 90),
            step.title
          );
          continue;
        }

        const aiStepMeta: AiHistoryStepMetadata = {
          source: 'andy-ai-plan',
          planId: plan.plan_id,
          requestId: plan.request_id,
          stepId: step.step_id,
          stepIndex: idx,
          operationName: step.title,
          tool: step.tool,
          ...(opts.providerId ? { providerId: opts.providerId } : {}),
          ...(opts.modelId ? { modelId: opts.modelId } : {}),
        };

        try {
          await adapter.commitStepAsUndo({
            sessionId,
            plan,
            step,
            stepIndex: idx,
            preStepSnapshot: cloneGenericSnapshot(preStepSnapshot, adapter.cloneSnapshot),
            postStepSnapshot,
            aiStepMeta,
            summary: entry.summary,
          });
          expectedStepGuard = adapter.getStateGuard();
          undoStepsCreated += 1;
          completedStepsCount += 1;
          entry.historyStepCreated = true;
        } catch (commitErr) {
          const liveGuard = adapter.getStateGuard();
          if (liveGuard.projectId === startGuard.projectId) {
            try {
              await Promise.resolve(
                adapter.restoreWorkingSnapshot(
                  cloneGenericSnapshot(preStepSnapshot, adapter.cloneSnapshot)
                )
              );
            } catch {
              // ignore rollback restore error
            }
            rollbackPerformed = true;
            diagnostics.rollbackSource = `step_commit_error_rollback:${step.step_id}`;
          }
          entry.status = 'failed';
          entry.historyStepCreated = false;
          entry.errorMessage =
            commitErr instanceof Error
              ? commitErr.message
              : 'Nie udało się zapisać kroku w historii Undo.';
          completedStepIds.delete(step.step_id);
          outcomeStatus = 'failed';
          failedStepId = step.step_id;
          stopErrorCode = 'EXECUTION_ERROR';
          stopErrorMessage = entry.errorMessage;
          markRemainingPendingCancelled(
            idx + 1,
            `Przerwano kolejny etap po błędzie zapisu kroku „${step.title}”.`
          );
          opts.onStepUpdate?.([...stepResults]);
          break;
        }

        opts.onStepUpdate?.([...stepResults]);
        opts.onProgress?.(
          Math.round(((idx + 1) / plan.steps.length) * 90),
          step.title
        );
      }

      if (undoStepsCreated > 0 || outcomeStatus === 'committed') {
        this.executedRequestIds.add(plan.request_id);
      }

      const renderStart = nowMs();
      const afterPreviewDataUrl = await adapter
        .renderWorkingPreview()
        .catch(() => null);
      const previewRenderMs = roundMs(nowMs() - renderStart);
      opts.onProgress?.(
        100,
        outcomeStatus === 'committed'
          ? 'Plan AI wykonany i zapisany w historii Undo'
          : outcomeStatus === 'cancelled'
            ? 'Zatrzymano plan AI — ukończone etapy zachowane'
            : 'Plan zatrzymany na błędzie — wcześniejsze etapy zachowane'
      );

      const postPlanSnapshot = cloneGenericSnapshot(
        adapter.captureWorkingSnapshot(),
        adapter.cloneSnapshot
      );
      const finalGuard = adapter.getStateGuard();
      diagnostics.stateRevisionAfter = finalGuard.stateRevision ?? null;
      diagnostics.historyIndexAfter = finalGuard.historyIndex ?? null;
      diagnostics.postSnapshotHash = computeSnapshotChecksum(postPlanSnapshot);
      diagnostics.finalRuntimeHash = diagnostics.postSnapshotHash;

      if (outcomeStatus === 'committed') {
        diagnostics.committedAt = new Date().toISOString();
        this.transitionDiagnostics(diagnostics, 'COMMITTED', 'direct_steps_committed');
      } else if (outcomeStatus === 'cancelled') {
        this.transitionDiagnostics(diagnostics, 'CANCELLING', 'direct_execution_cancelled');
        this.transitionDiagnostics(diagnostics, 'CANCELLED', 'cancelled_preserving_completed_steps');
      } else {
        this.transitionDiagnostics(
          diagnostics,
          'FAILED',
          `direct_step_failed:${failedStepId ?? 'unknown'}`
        );
        this.transitionDiagnostics(
          diagnostics,
          'ROLLED_BACK',
          'failed_step_rolled_back_earlier_preserved'
        );
      }

      const totalMs = roundMs(
        (opts.contextBuildMs ?? 0) +
          (opts.qwenInferenceMs ?? 0) +
          validation.validationMs +
          (nowMs() - totalStart)
      );

      const qwenDeviceText =
        (opts.qwenCallCount ?? plan.estimated_qwen_calls) > 0
          ? opts.qwenDeviceUsed || 'device engine niezgłoszone'
          : '0 wywołań AI';
      const birefText = birefnetBackend || 'nieuruchomiony';

      const metrics: CreativePerformanceMetrics = {
        contextBuildMs: roundMs(opts.contextBuildMs ?? 0),
        qwenInferenceMs: roundMs(opts.qwenInferenceMs ?? 0),
        planValidationMs: Math.round(validation.validationMs * 100) / 100,
        birefnetMs,
        compositionMs,
        previewRenderMs,
        totalMs,
        qwenCallCount: opts.qwenCallCount ?? plan.estimated_qwen_calls,
        vramInfo: `AI: ${qwenDeviceText} | BiRefNet: ${birefText}`,
      };

      const report: CreativeExecutionReport = {
        sessionId,
        transactionStatus: diagnostics.status,
        planId: plan.plan_id,
        requestId: plan.request_id,
        status: outcomeStatus,
        steps: stepResults,
        rollbackPerformed,
        undoStepCreated: undoStepsCreated > 0,
        undoStepsCreated,
        completedStepsCount,
        ...(failedStepId ? { failedStepId } : {}),
        ...(stopErrorMessage ? { stoppedReason: stopErrorMessage } : {}),
        ...(opts.providerId ? { providerId: opts.providerId } : {}),
        ...(opts.modelId ? { modelId: opts.modelId } : {}),
        ...(stopErrorCode ? { errorCode: stopErrorCode } : {}),
        ...(stopErrorMessage ? { errorMessage: stopErrorMessage } : {}),
        metrics,
        transactionDiagnostics: cloneDiagnostics(diagnostics),
      };

      return {
        sessionId,
        plan,
        prePlanSnapshot,
        postPlanSnapshot,
        beforePreviewDataUrl,
        afterPreviewDataUrl,
        report,
        diagnostics,
      };
    } catch (err) {
      if (err instanceof CommandExecutionError && err.code === 'STALE_STATE') {
        if (diagnostics.status === 'EXECUTING') {
          this.transitionDiagnostics(diagnostics, 'FAILED', 'stale_state_mid_plan');
          this.transitionDiagnostics(
            diagnostics,
            'ROLLED_BACK',
            'aborted_on_external_state_change'
          );
        }
        throw err;
      }
      if (diagnostics.status === 'EXECUTING') {
        this.transitionDiagnostics(diagnostics, 'FAILED', 'unexpected_direct_error');
        this.transitionDiagnostics(diagnostics, 'ROLLED_BACK', 'unexpected_error_stopped');
      }
      throw err;
    } finally {
      this.previewInProgress = false;
    }
  }

  async executePreview<TSnapshot>(
    planInput: CreativeExecutionPlan,
    adapter: CreativeToolAdapter<TSnapshot>,
    opts: {
      expectedState?: ExpectedProjectStateGuard;
      signal?: AbortSignal;
      contextBuildMs?: number;
      qwenInferenceMs?: number;
      qwenCallCount?: number;
      qwenDeviceUsed?: string | null;
      onStepUpdate?: (steps: CreativeStepExecutionResult[]) => void;
      onProgress?: (pct: number, stage: string) => void;
    } = {}
  ): Promise<CreativePreviewSession<TSnapshot>> {
    if (this.previewInProgress) {
      throw new CommandExecutionError(
        'VALIDATION_ERROR',
        'Trwa już wykonywanie innego planu wieloetapowego.'
      );
    }

    if (opts.signal?.aborted) {
      throw new CommandExecutionError('CANCELLED', 'Wykonanie planu zostało anulowane.');
    }

    if (this.executedRequestIds.has(planInput.request_id)) {
      throw new CommandExecutionError(
        'DUPLICATE_REQUEST',
        `Żądanie ${planInput.request_id} zostało już wykonane.`
      );
    }

    const startGuard = adapter.getStateGuard();
    if (opts.expectedState && !guardsEqual(opts.expectedState, startGuard)) {
      throw new CommandExecutionError(
        'STALE_STATE',
        'Stan projektu zmienił się przed rozpoczęciem wykonywania planu.'
      );
    }

    const layers = adapter.getLayers();
    const validation = validateCreativePlan(planInput, {
      hasActivePhoto: adapter.hasActivePhoto(),
      hasExistingMask: adapter.hasExistingSubjectMask(),
      hasPhotoLayer: layers.some((l) => l.type === 'photo'),
    });

    if (!validation.valid || !validation.plan) {
      throw new CommandExecutionError(
        'VALIDATION_ERROR',
        `Plan wieloetapowy jest niepoprawny: ${validation.errors.join(' ')}`
      );
    }

    const plan = validation.plan;
    const sessionId = createSessionId();
    const createdAt = new Date().toISOString();
    const prePreviewSnapshot = cloneGenericSnapshot(
      adapter.captureWorkingSnapshot(),
      adapter.cloneSnapshot
    );
    const diagnostics: CreativeTransactionDiagnostics = {
      sessionId,
      planId: plan.plan_id,
      requestId: plan.request_id,
      status: 'IDLE',
      transitions: [],
      stateRevisionBefore: startGuard.stateRevision ?? null,
      stateRevisionAfter: null,
      historyIndexBefore: startGuard.historyIndex ?? null,
      historyIndexAfter: null,
      createdAt,
      updatedAt: createdAt,
      committedAt: null,
      rollbackSource: null,
      staleReason: null,
      preSnapshotHash: computeSnapshotChecksum(prePreviewSnapshot),
      postSnapshotHash: null,
      finalRuntimeHash: null,
    };

    this.transitionDiagnostics(diagnostics, 'EXECUTING', 'start_preview_execution');

    const totalStart = nowMs();
    const stepResults: CreativeStepExecutionResult[] = plan.steps.map((s) => ({
      stepId: s.step_id,
      title: s.title,
      tool: s.tool,
      status: 'pending',
      durationMs: 0,
      summary: s.expected_result,
    }));

    const beforePreviewDataUrl = await adapter.renderWorkingPreview(opts.signal);

    let birefnetMs = 0;
    let compositionMs = 0;
    let birefnetBackend: string | null = null;
    let previewRenderMs = 0;
    let rollbackPerformed = false;

    this.previewInProgress = true;

    try {
      opts.onStepUpdate?.([...stepResults]);

      const completedStepIds = new Set<string>();

      for (let idx = 0; idx < plan.steps.length; idx += 1) {
        const step: CreativePlanStep = plan.steps[idx];
        const entry = stepResults[idx];

        if (opts.signal?.aborted) {
          entry.status = 'cancelled';
          throw new CommandExecutionError(
            'CANCELLED',
            'Wykonanie planu zostało przerwane przez użytkownika.'
          );
        }

        // Verify no external manual history mutation or project switch happened while running
        const currentGuard = adapter.getStateGuard();
        if (!guardsEqual(startGuard, currentGuard)) {
          diagnostics.staleReason =
            currentGuard.projectId !== startGuard.projectId
              ? 'project_changed_during_execution'
              : 'state_or_history_changed_during_execution';
          throw new CommandExecutionError(
            'STALE_STATE',
            'Stan projektu lub historia uległy zmianie w trakcie wykonywania planu.'
          );
        }

        for (const depId of step.dependencies) {
          if (!completedStepIds.has(depId)) {
            throw new CommandExecutionError(
              'EXECUTION_ERROR',
              `Krok ${step.step_id} wymaga ukończenia zależności ${depId}.`
            );
          }
        }

        entry.status = 'running';
        opts.onStepUpdate?.([...stepResults]);
        const stepStart = nowMs();

        try {
          if (step.tool === 'birefnet_segmentation') {
            if (
              step.arguments.reuseExistingMask !== false &&
              adapter.hasExistingSubjectMask()
            ) {
              entry.status = 'skipped';
              entry.durationMs = 0;
              entry.skipReason =
                'Istniejąca maska obiektu została ponownie wykorzystana bez ponownej segmentacji BiRefNet.';
              entry.summary = entry.skipReason;
              birefnetBackend = 'maska z projektu (BiRefNet pominięty)';
              completedStepIds.add(step.step_id);
              opts.onStepUpdate?.([...stepResults]);
              opts.onProgress?.(
                Math.round(((idx + 1) / plan.steps.length) * 85),
                'Pominięto BiRefNet — wykorzystano istniejącą maskę'
              );
              continue;
            }

            const segRes = await adapter.runBiRefNetSegmentation(
              step.arguments,
              opts.signal,
              (pct, stage) => {
                const overall = Math.round((pct / 100) * (85 / plan.steps.length));
                opts.onProgress?.(overall, stage);
              }
            );
            const dur = roundMs(nowMs() - stepStart);
            birefnetMs += dur;
            birefnetBackend = segRes.backend ?? 'onnx';
            entry.status = 'completed';
            entry.durationMs = dur;
            entry.summary = segRes.summary;
            completedStepIds.add(step.step_id);
          } else if (step.tool === 'background_replace') {
            if (!adapter.hasExistingSubjectMask()) {
              throw new CommandExecutionError(
                'VALIDATION_ERROR',
                'Brak maski obiektu do bezpiecznej podmiany tła.'
              );
            }
            const bgRes = await adapter.applyWorkingBackground(
              step.arguments,
              opts.signal
            );
            const dur = roundMs(nowMs() - stepStart);
            compositionMs += dur;
            entry.status = 'completed';
            entry.durationMs = dur;
            entry.summary = bgRes.summary;
            completedStepIds.add(step.step_id);
          } else if (step.tool === 'apply_adjustments') {
            const adjRes = await adapter.applyWorkingAdjustments(
              step.arguments,
              opts.signal
            );
            const dur = roundMs(nowMs() - stepStart);
            compositionMs += dur;
            entry.status = 'completed';
            entry.durationMs = dur;
            entry.summary = adjRes.summary;
            completedStepIds.add(step.step_id);
          } else if (step.tool === 'templates_and_presets') {
            if (!adapter.applyWorkingTemplateOrPreset) {
              throw new CommandExecutionError(
                'EXECUTION_ERROR',
                'Adapter wykonawczy nie obsługuje narzędzia templates_and_presets.'
              );
            }
            const tplRes = await adapter.applyWorkingTemplateOrPreset(
              step.arguments,
              opts.signal
            );
            const dur = roundMs(nowMs() - stepStart);
            compositionMs += dur;
            entry.status = 'completed';
            entry.durationMs = dur;
            entry.summary = tplRes.summary;
            completedStepIds.add(step.step_id);
          } else if (step.tool === 'crop_and_framing') {
            if (!adapter.applyWorkingCropAndFraming) {
              throw new CommandExecutionError(
                'EXECUTION_ERROR',
                'Adapter wykonawczy nie obsługuje narzędzia crop_and_framing.'
              );
            }
            const cropRes = await adapter.applyWorkingCropAndFraming(
              step.arguments,
              opts.signal
            );
            const dur = roundMs(nowMs() - stepStart);
            compositionMs += dur;
            entry.status = 'completed';
            entry.durationMs = dur;
            entry.summary = cropRes.summary;
            completedStepIds.add(step.step_id);
          } else if (step.tool === 'text_overlay') {
            if (!adapter.applyWorkingTextOverlay) {
              throw new CommandExecutionError(
                'EXECUTION_ERROR',
                'Adapter wykonawczy nie obsługuje narzędzia text_overlay.'
              );
            }
            const txtRes = await adapter.applyWorkingTextOverlay(
              step.arguments,
              opts.signal
            );
            const dur = roundMs(nowMs() - stepStart);
            compositionMs += dur;
            entry.status = 'completed';
            entry.durationMs = dur;
            entry.summary = txtRes.summary;
            completedStepIds.add(step.step_id);
          }
        } catch (stepErr) {
          entry.durationMs = roundMs(nowMs() - stepStart);
          const isCancel =
            opts.signal?.aborted ||
            (stepErr instanceof CommandExecutionError && stepErr.code === 'CANCELLED');
          entry.status = isCancel ? 'cancelled' : 'failed';
          entry.errorMessage =
            stepErr instanceof Error ? stepErr.message : 'Błąd wykonania kroku planu.';
          throw stepErr;
        }

        opts.onStepUpdate?.([...stepResults]);
        opts.onProgress?.(
          Math.round(((idx + 1) / plan.steps.length) * 85),
          step.title
        );
      }

      if (opts.signal?.aborted) {
        throw new CommandExecutionError(
          'CANCELLED',
          'Wykonanie planu zostało przerwane przed zakończeniem renderowania podglądu.'
        );
      }

      const renderStart = nowMs();
      const afterPreviewDataUrl = await adapter.renderWorkingPreview(opts.signal);
      previewRenderMs = roundMs(nowMs() - renderStart);
      opts.onProgress?.(100, 'Podgląd Przed / Po gotowy do weryfikacji');

      // Zadanie 1: Capture complete, deeply cloned, frozen final snapshot BEFORE exposing preview
      const postPreviewSnapshot = cloneGenericSnapshot(
        adapter.captureWorkingSnapshot(),
        adapter.cloneSnapshot
      );
      diagnostics.postSnapshotHash = computeSnapshotChecksum(postPreviewSnapshot);
      this.transitionDiagnostics(diagnostics, 'PREVIEW_READY', 'preview_ready');

      const totalMs = roundMs(
        (opts.contextBuildMs ?? 0) +
          (opts.qwenInferenceMs ?? 0) +
          validation.validationMs +
          (nowMs() - totalStart)
      );

      const qwenDeviceText =
        (opts.qwenCallCount ?? plan.estimated_qwen_calls) > 0
          ? opts.qwenDeviceUsed || 'device engine niezgłoszone'
          : '0 wywołań Qwen';
      const birefText = birefnetBackend || 'nieuruchomiony';

      const metrics: CreativePerformanceMetrics = {
        contextBuildMs: roundMs(opts.contextBuildMs ?? 0),
        qwenInferenceMs: roundMs(opts.qwenInferenceMs ?? 0),
        planValidationMs: Math.round(validation.validationMs * 100) / 100,
        birefnetMs,
        compositionMs,
        previewRenderMs,
        totalMs,
        qwenCallCount: opts.qwenCallCount ?? plan.estimated_qwen_calls,
        vramInfo: `AI: ${qwenDeviceText} | BiRefNet: ${birefText}`,
      };

      const report: CreativeExecutionReport = {
        sessionId,
        transactionStatus: 'PREVIEW_READY',
        planId: plan.plan_id,
        requestId: plan.request_id,
        status: 'preview-ready',
        steps: stepResults,
        rollbackPerformed: false,
        undoStepCreated: false,
        metrics,
        transactionDiagnostics: cloneDiagnostics(diagnostics),
      };

      return {
        sessionId,
        status: 'PREVIEW_READY',
        plan,
        prePreviewSnapshot,
        postPreviewSnapshot,
        prePreviewGuard: startGuard,
        beforePreviewDataUrl,
        afterPreviewDataUrl,
        report,
        diagnostics,
      };
    } catch (err) {
      const code: CommandErrorCode =
        err instanceof CommandExecutionError
          ? err.code
          : opts.signal?.aborted
            ? 'CANCELLED'
            : 'EXECUTION_ERROR';

      const isCancel = code === 'CANCELLED';
      if (diagnostics.status === 'EXECUTING') {
        this.transitionDiagnostics(
          diagnostics,
          isCancel ? 'CANCELLING' : 'FAILED',
          isCancel ? 'execution_cancelled' : `execution_failed:${code}`
        );
      }

      // Cross-project safety: NEVER restore previous project's snapshot if active project changed
      const liveGuard = adapter.getStateGuard();
      if (liveGuard.projectId === startGuard.projectId) {
        try {
          await adapter.restoreWorkingSnapshot(
            cloneGenericSnapshot(prePreviewSnapshot, adapter.cloneSnapshot)
          );
          rollbackPerformed = true;
          diagnostics.rollbackSource = isCancel
            ? 'execute:abort_rollback'
            : `execute:error_rollback:${code}`;
          for (const s of stepResults) {
            if (s.status === 'completed') {
              s.status = 'rolled_back';
            }
          }
          opts.onStepUpdate?.([...stepResults]);
        } catch {
          rollbackPerformed = false;
          diagnostics.rollbackSource = 'execute:rollback_failed';
        }
      } else {
        rollbackPerformed = false;
        diagnostics.staleReason = diagnostics.staleReason ?? 'project_changed_during_execution';
        diagnostics.rollbackSource = 'execute:project_changed_skip_restore';
      }

      if (diagnostics.status === 'CANCELLING') {
        this.transitionDiagnostics(diagnostics, 'CANCELLED', 'cancelled_cleanly');
      } else if (diagnostics.status === 'FAILED') {
        this.transitionDiagnostics(diagnostics, 'ROLLED_BACK', 'rolled_back_after_failure');
      }

      const msg =
        err instanceof Error
          ? err.message
          : 'Nie udało się wykonać planu wieloetapowego.';

      throw new CommandExecutionError(code, msg, {
        sessionId,
        rollbackPerformed,
        steps: stepResults,
        diagnostics: cloneDiagnostics(diagnostics),
      });
    } finally {
      this.previewInProgress = false;
    }
  }

  async commitPreview<TSnapshot>(
    session: CreativePreviewSession<TSnapshot>,
    adapter: CreativeToolAdapter<TSnapshot>,
    opts: { idempotent?: boolean } = {}
  ): Promise<CreativeExecutionReport> {
    // Coalesce concurrent double-click commits for the same in-flight session
    if (session.status === 'COMMITTING') {
      const pending = this.inFlightCommits.get(session.sessionId);
      if (pending) {
        return pending;
      }
    }

    // Terminal state COMMITTED protection
    if (
      session.status === 'COMMITTED' ||
      this.committedSessionIds.has(session.sessionId)
    ) {
      if (opts.idempotent) {
        return session.report;
      }
      throw new CommandExecutionError(
        'DUPLICATE_REQUEST',
        `Plan dla żądania ${session.plan.request_id} został już zastosowany.`
      );
    }

    if (this.executedRequestIds.has(session.plan.request_id)) {
      throw new CommandExecutionError(
        'DUPLICATE_REQUEST',
        `Plan dla żądania ${session.plan.request_id} został już zastosowany.`
      );
    }

    if (session.status !== 'PREVIEW_READY') {
      throw new CommandExecutionError(
        'VALIDATION_ERROR',
        `Sesja podglądu (${session.sessionId}) jest w stanie ${session.status} i nie może zostać zatwierdzona.`
      );
    }

    const currentGuard = adapter.getStateGuard();
    if (!guardsEqual(session.prePreviewGuard, currentGuard)) {
      const projectChanged = currentGuard.projectId !== session.prePreviewGuard.projectId;
      session.diagnostics.staleReason = projectChanged
        ? 'project_changed_before_commit'
        : 'state_or_history_changed_before_commit';
      this.transitionSession(
        session,
        'DISCARDING',
        session.diagnostics.staleReason
      );
      if (!projectChanged) {
        await adapter.restoreWorkingSnapshot(
          cloneGenericSnapshot(session.prePreviewSnapshot, adapter.cloneSnapshot)
        );
        session.diagnostics.rollbackSource = 'commit_guard:stale_state_restored';
      } else {
        session.diagnostics.rollbackSource = 'commit_guard:project_changed_skip_restore';
      }
      this.transitionSession(session, 'DISCARDED', 'stale_state_before_commit');
      throw new CommandExecutionError(
        'STALE_STATE',
        projectChanged
          ? 'Projekt został zmieniony przed zatwierdzeniem — nie nadpisano nowego projektu.'
          : 'Projekt zmienił się przed zatwierdzeniem podglądu — przywrócono spójny stan bazowy.'
      );
    }

    // Atomic state machine transition PREVIEW_READY -> COMMITTING
    this.transitionSession(session, 'COMMITTING', 'commit_started');

    const commitPromise = (async (): Promise<CreativeExecutionReport> => {
      try {
        const frozenPost = cloneGenericSnapshot(
          session.postPreviewSnapshot,
          adapter.cloneSnapshot
        );
        const frozenPre = cloneGenericSnapshot(
          session.prePreviewSnapshot,
          adapter.cloneSnapshot
        );
        const summary = session.plan.steps.map((s) => s.title).join(' → ');

        await adapter.commitWorkingPreviewAsSingleUndo({
          sessionId: session.sessionId,
          plan: session.plan,
          prePreviewSnapshot: frozenPre,
          postPreviewSnapshot: frozenPost,
          reportSummary: summary,
        });

        const postCommitGuard = adapter.getStateGuard();
        const finalRuntime = adapter.captureWorkingSnapshot();
        session.diagnostics.stateRevisionAfter = postCommitGuard.stateRevision ?? null;
        session.diagnostics.historyIndexAfter = postCommitGuard.historyIndex ?? null;
        session.diagnostics.committedAt = new Date().toISOString();
        session.diagnostics.finalRuntimeHash = computeSnapshotChecksum(finalRuntime);

        this.committedSessionIds.add(session.sessionId);
        this.executedRequestIds.add(session.plan.request_id);
        this.transitionSession(session, 'COMMITTED', 'committed_single_undo');

        const committedReport: CreativeExecutionReport = {
          ...session.report,
          sessionId: session.sessionId,
          transactionStatus: 'COMMITTED',
          status: 'committed',
          rollbackPerformed: false,
          undoStepCreated: true,
          transactionDiagnostics: cloneDiagnostics(session.diagnostics),
        };
        session.report = committedReport;
        return committedReport;
      } catch (commitErr) {
        this.transitionSession(session, 'FAILED', 'mid_commit_error');
        const liveGuard = adapter.getStateGuard();
        if (liveGuard.projectId === session.prePreviewGuard.projectId) {
          try {
            await adapter.restoreWorkingSnapshot(
              cloneGenericSnapshot(session.prePreviewSnapshot, adapter.cloneSnapshot)
            );
            session.diagnostics.rollbackSource = 'commit:mid_commit_error_rollback';
          } catch {
            session.diagnostics.rollbackSource = 'commit:mid_commit_rollback_failed';
          }
        } else {
          session.diagnostics.staleReason = 'project_changed_during_commit_error';
          session.diagnostics.rollbackSource = 'commit:project_changed_skip_restore';
        }
        this.transitionSession(session, 'ROLLED_BACK', 'commit_rolled_back');
        throw commitErr;
      } finally {
        this.inFlightCommits.delete(session.sessionId);
      }
    })();

    this.inFlightCommits.set(session.sessionId, commitPromise);
    return commitPromise;
  }

  async discardPreview<TSnapshot>(
    session: CreativePreviewSession<TSnapshot>,
    adapter: CreativeToolAdapter<TSnapshot>,
    opts: { reason?: string } = {}
  ): Promise<CreativeExecutionReport> {
    // Zadanie 2: COMMITTED (and COMMITTING) NEVER roll back!
    if (
      session.status === 'COMMITTED' ||
      session.status === 'COMMITTING' ||
      this.committedSessionIds.has(session.sessionId)
    ) {
      return session.report;
    }

    // Idempotent for already-terminal non-committed states
    if (
      session.status === 'DISCARDING' ||
      session.status === 'DISCARDED' ||
      session.status === 'CANCELLING' ||
      session.status === 'CANCELLED' ||
      session.status === 'ROLLED_BACK'
    ) {
      return session.report;
    }

    if (session.status !== 'PREVIEW_READY') {
      return session.report;
    }

    this.transitionSession(session, 'DISCARDING', opts.reason ?? 'discard_preview');

    const liveGuard = adapter.getStateGuard();
    const sameProject = liveGuard.projectId === session.prePreviewGuard.projectId;
    let rollbackPerformed = false;

    if (sameProject) {
      await adapter.restoreWorkingSnapshot(
        cloneGenericSnapshot(session.prePreviewSnapshot, adapter.cloneSnapshot)
      );
      rollbackPerformed = true;
      session.diagnostics.rollbackSource = opts.reason ?? 'discard_preview';
    } else {
      session.diagnostics.staleReason = 'project_changed_before_discard';
      session.diagnostics.rollbackSource = 'discard:project_changed_skip_restore';
    }

    const rolledSteps: CreativeStepExecutionResult[] = session.report.steps.map((s) =>
      s.status === 'completed' ? { ...s, status: 'rolled_back' } : s
    );

    this.transitionSession(session, 'DISCARDED', opts.reason ?? 'discarded');

    const discardedReport: CreativeExecutionReport = {
      ...session.report,
      sessionId: session.sessionId,
      transactionStatus: 'DISCARDED',
      status: 'discarded',
      steps: rolledSteps,
      rollbackPerformed,
      undoStepCreated: false,
      transactionDiagnostics: cloneDiagnostics(session.diagnostics),
    };
    session.report = discardedReport;
    return discardedReport;
  }

  /**
   * Used when an external project switch or manual Undo/Redo already replaced
   * workspace state: marks an active PREVIEW_READY session stale/discarded
   * WITHOUT overwriting the new workspace with prePreviewSnapshot.
   */
  markStaleWithoutRestore<TSnapshot>(
    session: CreativePreviewSession<TSnapshot>,
    reason: string
  ): CreativeExecutionReport {
    if (
      session.status === 'COMMITTED' ||
      session.status === 'COMMITTING' ||
      this.committedSessionIds.has(session.sessionId)
    ) {
      return session.report;
    }
    if (session.status !== 'PREVIEW_READY') {
      return session.report;
    }

    session.diagnostics.staleReason = reason;
    session.diagnostics.rollbackSource = `stale_without_restore:${reason}`;
    this.transitionSession(session, 'DISCARDING', reason);
    this.transitionSession(session, 'DISCARDED', `stale:${reason}`);

    const report: CreativeExecutionReport = {
      ...session.report,
      sessionId: session.sessionId,
      transactionStatus: 'DISCARDED',
      status: 'discarded',
      rollbackPerformed: false,
      undoStepCreated: false,
      transactionDiagnostics: cloneDiagnostics(session.diagnostics),
    };
    session.report = report;
    return report;
  }
}
