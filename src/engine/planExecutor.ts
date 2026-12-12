import {
  BackgroundReplaceStepArgs,
  BiRefNetStepArgs,
  CreativeApplyAdjustmentsArgs,
  CreativeExecutionPlan,
  CreativeExecutionPlanSchema,
  CreativeExecutionReport,
  CreativePerformanceMetrics,
  CreativePlanStep,
  CreativeStepExecutionResult,
} from '../shared/creativeAgentContract';
import { getPhotographyToolSpec } from '../shared/photographyToolRegistry';
import { ADJUSTMENT_BOUNDS, CommandErrorCode, NumericAdjustmentKey } from '../shared/mcpContract';
import { clampAdjustmentValue } from '../shared/andyEngineContract';
import { CommandExecutionError, ExpectedProjectStateGuard } from './commandEngine';
import { EditorLayer, EditorSnapshot, LightroomSettings, PhotoLayer } from '../types/editor';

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
  renderWorkingPreview: (signal?: AbortSignal) => Promise<string | null>;
  commitWorkingPreviewAsSingleUndo: (info: {
    plan: CreativeExecutionPlan;
    reportSummary: string;
  }) => Promise<void> | void;
}

export interface CreativePreviewSession<TSnapshot = EditorSnapshot> {
  plan: CreativeExecutionPlan;
  prePreviewSnapshot: TSnapshot;
  prePreviewGuard: ExpectedProjectStateGuard;
  beforePreviewDataUrl: string | null;
  afterPreviewDataUrl: string | null;
  report: CreativeExecutionReport;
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

export class CreativePlanExecutor {
  private readonly executedRequestIds = new Set<string>();
  private previewInProgress = false;

  hasExecutedRequest(requestId: string): boolean {
    return this.executedRequestIds.has(requestId);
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
    const totalStart = nowMs();
    const stepResults: CreativeStepExecutionResult[] = plan.steps.map((s) => ({
      stepId: s.step_id,
      title: s.title,
      tool: s.tool,
      status: 'pending',
      durationMs: 0,
      summary: s.expected_result,
    }));

    const prePreviewSnapshot = adapter.captureWorkingSnapshot();
    const beforePreviewDataUrl = await adapter.renderWorkingPreview(opts.signal);

    let birefnetMs = 0;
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

        // Verify no external manual history mutation happened while running
        const currentGuard = adapter.getStateGuard();
        if (!guardsEqual(startGuard, currentGuard)) {
          throw new CommandExecutionError(
            'STALE_STATE',
            'Stan projektu lub historia uległy zmianie w trakcie wykonywania planu.'
          );
        }

        // Verify dependencies satisfied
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
            entry.status = 'completed';
            entry.durationMs = roundMs(nowMs() - stepStart);
            entry.summary = bgRes.summary;
            completedStepIds.add(step.step_id);
          } else if (step.tool === 'apply_adjustments') {
            const adjRes = await adapter.applyWorkingAdjustments(
              step.arguments,
              opts.signal
            );
            entry.status = 'completed';
            entry.durationMs = roundMs(nowMs() - stepStart);
            entry.summary = adjRes.summary;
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
        previewRenderMs,
        totalMs,
        qwenCallCount: opts.qwenCallCount ?? plan.estimated_qwen_calls,
        vramInfo: `Qwen: ${qwenDeviceText} | BiRefNet: ${birefText}`,
      };

      const report: CreativeExecutionReport = {
        planId: plan.plan_id,
        requestId: plan.request_id,
        status: 'preview-ready',
        steps: stepResults,
        rollbackPerformed: false,
        undoStepCreated: false,
        metrics,
      };

      return {
        plan,
        prePreviewSnapshot,
        prePreviewGuard: startGuard,
        beforePreviewDataUrl,
        afterPreviewDataUrl,
        report,
      };
    } catch (err) {
      // Automatic deterministic rollback of working state
      try {
        await adapter.restoreWorkingSnapshot(prePreviewSnapshot);
        rollbackPerformed = true;
        for (const s of stepResults) {
          if (s.status === 'completed') {
            s.status = 'rolled_back';
          }
        }
        opts.onStepUpdate?.([...stepResults]);
      } catch {
        rollbackPerformed = false;
      }

      const code: CommandErrorCode =
        err instanceof CommandExecutionError
          ? err.code
          : opts.signal?.aborted
            ? 'CANCELLED'
            : 'EXECUTION_ERROR';
      const msg =
        err instanceof Error
          ? err.message
          : 'Nie udało się wykonać planu wieloetapowego.';

      throw new CommandExecutionError(code, msg, {
        rollbackPerformed,
        steps: stepResults,
      });
    } finally {
      this.previewInProgress = false;
    }
  }

  async commitPreview<TSnapshot>(
    session: CreativePreviewSession<TSnapshot>,
    adapter: CreativeToolAdapter<TSnapshot>
  ): Promise<CreativeExecutionReport> {
    if (this.executedRequestIds.has(session.plan.request_id)) {
      throw new CommandExecutionError(
        'DUPLICATE_REQUEST',
        `Plan dla żądania ${session.plan.request_id} został już zastosowany.`
      );
    }

    const currentGuard = adapter.getStateGuard();
    if (!guardsEqual(session.prePreviewGuard, currentGuard)) {
      await adapter.restoreWorkingSnapshot(session.prePreviewSnapshot);
      throw new CommandExecutionError(
        'STALE_STATE',
        'Projekt zmienił się przed zatwierdzeniem podglądu — przywrócono spójny stan bazowy.'
      );
    }

    const summary = session.plan.steps.map((s) => s.title).join(' → ');
    await adapter.commitWorkingPreviewAsSingleUndo({
      plan: session.plan,
      reportSummary: summary,
    });

    this.executedRequestIds.add(session.plan.request_id);

    return {
      ...session.report,
      status: 'committed',
      rollbackPerformed: false,
      undoStepCreated: true,
    };
  }

  async discardPreview<TSnapshot>(
    session: CreativePreviewSession<TSnapshot>,
    adapter: CreativeToolAdapter<TSnapshot>
  ): Promise<CreativeExecutionReport> {
    await adapter.restoreWorkingSnapshot(session.prePreviewSnapshot);
    const rolledSteps: CreativeStepExecutionResult[] = session.report.steps.map((s) =>
      s.status === 'completed' ? { ...s, status: 'rolled_back' } : s
    );

    return {
      ...session.report,
      status: 'discarded',
      steps: rolledSteps,
      rollbackPerformed: true,
      undoStepCreated: false,
    };
  }
}
