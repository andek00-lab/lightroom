import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AndyWorkflowPhase,
} from '../shared/andyEngineContract';
import {
  BiRefNetStepArgs,
  CreativeExecutionPlan,
  CreativeExecutionReport,
  CreativeStepExecutionResult,
  CreativeStudioBlueprint,
  CreativeTransactionDiagnostics,
  TaskRouteKind,
} from '../shared/creativeAgentContract';
import { McpAuditEntry, McpBridgeSettings } from '../shared/mcpContract';
import {
  BackgroundSettings,
  BeforeAfterState,
  CanvasGuide,
  EditorLayer,
  EditorSnapshot,
  FaceLandmarks,
  FaceRetouchSettings,
  HistogramData,
  LayerGroup,
  LightroomSettings,
  PhotoLayer,
  SamplePhoto,
} from '../types/editor';
import { CommandExecutionError, ExpectedProjectStateGuard } from './commandEngine';
import { createBrowserCreativeToolAdapter } from './creativeBrowserAdapter';
import { CreativePlanExecutor, CreativePreviewSession } from './planExecutor';

export interface CreativeRuntimeSnapshotState {
  activeProjectId: string;
  activePhoto: SamplePhoto | null;
  activeTemplateId: string;
  canvasWidth: number;
  canvasHeight: number;
  lightroom: LightroomSettings;
  retouch: FaceRetouchSettings;
  background: BackgroundSettings;
  layers: EditorLayer[];
  layerGroups: LayerGroup[];
  guides: CanvasGuide[];
  histogram: HistogramData;
  landmarks?: FaceLandmarks;
  mcpSettings: McpBridgeSettings;
  historyIndex: number;
  stateRevision: number;
}

export interface CreativeExecutionMeta {
  contextBuildMs: number;
  qwenInferenceMs: number;
  qwenCallCount: number;
  qwenDeviceUsed: string | null;
}

export interface CreativeReportUiData {
  beforePreviewDataUrl: string | null;
  afterPreviewDataUrl: string | null;
  report: CreativeExecutionReport;
  diagnostics: CreativeTransactionDiagnostics;
}

export interface UseCreativeTransactionControllerParams {
  activeProjectId: string;
  activePhoto: SamplePhoto | null;
  activeTemplateId: string;
  canvasWidth: number;
  canvasHeight: number;
  lightroom: LightroomSettings;
  retouch: FaceRetouchSettings;
  background: BackgroundSettings;
  layers: EditorLayer[];
  layerGroups: LayerGroup[];
  guides: CanvasGuide[];
  runtimeSnapshotRef: React.MutableRefObject<CreativeRuntimeSnapshotState>;
  historyRef: React.MutableRefObject<EditorSnapshot[]>;
  historyIdxRef: React.MutableRefObject<number>;
  stateRevisionRef: React.MutableRefObject<number>;
  setHistoryTick: React.Dispatch<React.SetStateAction<number>>;
  setActiveTemplateId: React.Dispatch<React.SetStateAction<string>>;
  setCanvasWidth: React.Dispatch<React.SetStateAction<number>>;
  setCanvasHeight: React.Dispatch<React.SetStateAction<number>>;
  setLightroom: React.Dispatch<React.SetStateAction<LightroomSettings>>;
  setRetouch: React.Dispatch<React.SetStateAction<FaceRetouchSettings>>;
  setBackground: React.Dispatch<React.SetStateAction<BackgroundSettings>>;
  setLayers: React.Dispatch<React.SetStateAction<EditorLayer[]>>;
  setLayerGroups: React.Dispatch<React.SetStateAction<LayerGroup[]>>;
  setGuides: React.Dispatch<React.SetStateAction<CanvasGuide[]>>;
  setSelectedLightId: React.Dispatch<React.SetStateAction<string | null>>;
  setSelectedAdjMaskId: React.Dispatch<React.SetStateAction<string | null>>;
  setBeforeAfter: React.Dispatch<React.SetStateAction<BeforeAfterState>>;
  ensureImageLoaded: (src: string) => Promise<HTMLImageElement>;
  getRenderedCanvas: () => HTMLCanvasElement | null;
  scheduleAutoSave: () => void;
  cancelPendingAutoSave: () => void;
  appendAuditEntry: (entry: McpAuditEntry) => void;
  showToast: (text: string, type?: 'info' | 'error') => void;
  andyPhaseRef: React.MutableRefObject<AndyWorkflowPhase>;
  setAndyPhase: React.Dispatch<React.SetStateAction<AndyWorkflowPhase>>;
  andyExpectedStateRef: React.MutableRefObject<ExpectedProjectStateGuard | null>;
  setAndyDiagnosticMessage: React.Dispatch<React.SetStateAction<string | null>>;
  fallbackConnectionPhase: AndyWorkflowPhase;
  onExternalStaleDetected?: (reason: string, projectChanged: boolean) => void;
  runSegmentationMaskOverride?: (
    targetLayer: PhotoLayer,
    args: BiRefNetStepArgs,
    signal?: AbortSignal
  ) => Promise<{ maskDataUrl: string; backend?: 'webgpu' | 'wasm'; summary?: string }>;
}

export function cloneEditorSnapshotSafe(s: EditorSnapshot): EditorSnapshot {
  const cloned = JSON.parse(JSON.stringify(s)) as EditorSnapshot;
  cloned.layerGroups = cloned.layerGroups ?? [];
  cloned.guides = cloned.guides ?? [];
  return cloned;
}

export function useCreativeTransactionController(
  params: UseCreativeTransactionControllerParams
) {
  const {
    activeProjectId,
    activePhoto,
    activeTemplateId,
    canvasWidth,
    canvasHeight,
    lightroom,
    retouch,
    background,
    layers,
    layerGroups,
    runtimeSnapshotRef,
    historyRef,
    historyIdxRef,
    stateRevisionRef,
    setHistoryTick,
    setActiveTemplateId,
    setCanvasWidth,
    setCanvasHeight,
    setLightroom,
    setRetouch,
    setBackground,
    setLayers,
    setLayerGroups,
    setGuides,
    setSelectedLightId,
    setSelectedAdjMaskId,
    setBeforeAfter,
    ensureImageLoaded,
    getRenderedCanvas,
    scheduleAutoSave,
    cancelPendingAutoSave,
    appendAuditEntry,
    showToast,
    andyPhaseRef,
    setAndyPhase,
    andyExpectedStateRef,
    setAndyDiagnosticMessage,
    fallbackConnectionPhase,
    onExternalStaleDetected,
    runSegmentationMaskOverride,
  } = params;

  const creativeAppliedSnapRef = useRef<EditorSnapshot | null>(null);
  const creativeWorkingSnapsRef = useRef<Set<EditorSnapshot>>(new Set());
  const creativeExecutorRef = useRef<CreativePlanExecutor | null>(null);
  if (!creativeExecutorRef.current) {
    creativeExecutorRef.current = new CreativePlanExecutor();
  }
  const creativeAbortRef = useRef<AbortController | null>(null);
  const creativeCommittingRef = useRef<boolean>(false);
  const creativeTxOwningCommitRef = useRef<string | null>(null);

  const [andyRouteNotice, setAndyRouteNotice] = useState<{
    route: TaskRouteKind;
    reason: string;
    qwenCallCount: number;
  } | null>(null);
  const [andyCreativePlan, setAndyCreativePlan] = useState<CreativeExecutionPlan | null>(null);
  const [andyCreativeMeta, setAndyCreativeMeta] = useState<CreativeExecutionMeta | null>(null);
  const [andyCreativeStepResults, setAndyCreativeStepResults] = useState<
    CreativeStepExecutionResult[]
  >([]);
  const [andyCreativeProgress, setAndyCreativeProgress] = useState<{
    pct: number;
    stage: string;
  } | null>(null);

  // Active uncommitted transaction session ONLY (cleared immediately after COMMITTED / DISCARDED)
  const [andyCreativePreviewSession, setAndyCreativePreviewSession] =
    useState<CreativePreviewSession<EditorSnapshot> | null>(null);
  const andyCreativePreviewRef = useRef<CreativePreviewSession<EditorSnapshot> | null>(null);

  // Separate UI state for last finished report (Before/After + telemetry) — survives after active session clears
  const [andyLastCreativeReport, setAndyLastCreativeReport] =
    useState<CreativeReportUiData | null>(null);
  const [creativeCommitting, setCreativeCommitting] = useState(false);
  const [andyCreativeTransactionDiag, setAndyCreativeTransactionDiag] =
    useState<CreativeTransactionDiagnostics | null>(null);
  const [andyCreativeBlueprint, setAndyCreativeBlueprint] =
    useState<CreativeStudioBlueprint | null>(null);

  // Helper: apply an already-cloned snapshot directly into React state without re-cloning
  const applySnapshotExact = useCallback(
    (s: EditorSnapshot) => {
      setActiveTemplateId(s.templateId);
      setCanvasWidth(s.canvasWidth);
      setCanvasHeight(s.canvasHeight);
      setLightroom(s.lightroom);
      setRetouch(s.retouch);
      setBackground(s.background);
      setLayers(s.layers);
      setLayerGroups(s.layerGroups ?? []);
      setGuides(s.guides ?? []);
      const snapLights = s.lightroom.studioLights ?? [];
      setSelectedLightId((prev) =>
        prev && snapLights.some((l) => l.id === prev) ? prev : snapLights[0]?.id ?? null
      );
      const snapMasks = s.lightroom.adjustmentMasks ?? [];
      setSelectedAdjMaskId((prev) =>
        prev && snapMasks.some((m) => m.id === prev) ? prev : snapMasks[0]?.id ?? null
      );
    },
    [
      setActiveTemplateId,
      setBackground,
      setCanvasHeight,
      setCanvasWidth,
      setGuides,
      setLayerGroups,
      setLayers,
      setLightroom,
      setRetouch,
      setSelectedAdjMaskId,
      setSelectedLightId,
    ]
  );

  // Synchronize render state without causing false STALE_STATE during creative working steps or own commit
  const syncRenderRevision = useCallback((): number => {
    const prevSnapshot = runtimeSnapshotRef.current;
    const expectedCreativeSnap = creativeAppliedSnapRef.current;

    const matchesKnownWorkingSnap = (snap: EditorSnapshot | null): boolean =>
      snap !== null &&
      snap.templateId === activeTemplateId &&
      snap.canvasWidth === canvasWidth &&
      snap.canvasHeight === canvasHeight &&
      snap.lightroom === lightroom &&
      snap.retouch === retouch &&
      snap.background === background &&
      snap.layers === layers &&
      (snap.layerGroups ?? []) === layerGroups &&
      prevSnapshot.activeProjectId === activeProjectId &&
      prevSnapshot.activePhoto === activePhoto &&
      prevSnapshot.historyIndex === historyIdxRef.current;

    let isCreativeWorkingRender = matchesKnownWorkingSnap(expectedCreativeSnap);
    if (!isCreativeWorkingRender && creativeWorkingSnapsRef.current.size > 0) {
      for (const candidate of creativeWorkingSnapsRef.current) {
        if (matchesKnownWorkingSnap(candidate)) {
          isCreativeWorkingRender = true;
          break;
        }
      }
    }

    if (
      !isCreativeWorkingRender &&
      (prevSnapshot.activeProjectId !== activeProjectId ||
        prevSnapshot.activePhoto !== activePhoto ||
        prevSnapshot.activeTemplateId !== activeTemplateId ||
        prevSnapshot.canvasWidth !== canvasWidth ||
        prevSnapshot.canvasHeight !== canvasHeight ||
        prevSnapshot.lightroom !== lightroom ||
        prevSnapshot.retouch !== retouch ||
        prevSnapshot.background !== background ||
        prevSnapshot.layers !== layers ||
        prevSnapshot.layerGroups !== layerGroups ||
        prevSnapshot.historyIndex !== historyIdxRef.current)
    ) {
      creativeAppliedSnapRef.current = null;
      creativeWorkingSnapsRef.current.clear();
      stateRevisionRef.current += 1;
    }

    return stateRevisionRef.current;
  }, [
    activePhoto,
    activeProjectId,
    activeTemplateId,
    background,
    canvasHeight,
    canvasWidth,
    historyIdxRef,
    layerGroups,
    layers,
    lightroom,
    retouch,
    runtimeSnapshotRef,
    stateRevisionRef,
  ]);

  const isCreativeWorkingOrPreviewActive = useCallback((): boolean => {
    const phase = andyPhaseRef.current;
    const session = andyCreativePreviewRef.current;
    if (creativeCommittingRef.current || creativeTxOwningCommitRef.current !== null) {
      return false; // Commit transition owns saving the committed state
    }
    if (session && session.status !== 'COMMITTED') {
      return (
        session.status === 'EXECUTING' ||
        session.status === 'PREVIEW_READY' ||
        session.status === 'DISCARDING' ||
        session.status === 'CANCELLING'
      );
    }
    return phase === 'executing-plan';
  }, [andyPhaseRef]);

  const isCommitInFlight = useCallback((): boolean => {
    return creativeCommittingRef.current || creativeTxOwningCommitRef.current !== null;
  }, []);

  const ensureImageLoadedRef = useRef(ensureImageLoaded);
  ensureImageLoadedRef.current = ensureImageLoaded;
  const getRenderedCanvasRef = useRef(getRenderedCanvas);
  getRenderedCanvasRef.current = getRenderedCanvas;
  const cancelPendingAutoSaveRef = useRef(cancelPendingAutoSave);
  cancelPendingAutoSaveRef.current = cancelPendingAutoSave;
  const appendAuditEntryRef = useRef(appendAuditEntry);
  appendAuditEntryRef.current = appendAuditEntry;
  const applySnapshotExactRef = useRef(applySnapshotExact);
  applySnapshotExactRef.current = applySnapshotExact;

  const runSegmentationMaskOverrideRef = useRef(runSegmentationMaskOverride);
  runSegmentationMaskOverrideRef.current = runSegmentationMaskOverride;

  const creativeAdapterRef = useRef<ReturnType<typeof createBrowserCreativeToolAdapter> | null>(
    null
  );
  if (!creativeAdapterRef.current) {
    creativeAdapterRef.current = createBrowserCreativeToolAdapter({
      getRuntime: () => {
        const cur = runtimeSnapshotRef.current;
        return {
          activeProjectId: cur.activeProjectId,
          activePhoto: cur.activePhoto ?? null,
          activeTemplateId: cur.activeTemplateId,
          canvasWidth: cur.canvasWidth,
          canvasHeight: cur.canvasHeight,
          lightroom: cur.lightroom,
          retouch: cur.retouch,
          background: cur.background,
          layers: cur.layers,
          layerGroups: cur.layerGroups,
          guides: cur.guides,
          landmarks: cur.landmarks,
          historyIndex: historyIdxRef.current,
          stateRevision: stateRevisionRef.current,
        };
      },
      applyWorkingSnapshot: (rawSnap, clearGuardTracking) => {
        // Working preview must NEVER persist uncommitted autosave
        cancelPendingAutoSaveRef.current();
        const s = cloneEditorSnapshotSafe(rawSnap);
        if (clearGuardTracking) {
          creativeWorkingSnapsRef.current.clear();
        }
        creativeWorkingSnapsRef.current.add(s);
        creativeAppliedSnapRef.current = s;
        runtimeSnapshotRef.current.activeTemplateId = s.templateId;
        runtimeSnapshotRef.current.canvasWidth = s.canvasWidth;
        runtimeSnapshotRef.current.canvasHeight = s.canvasHeight;
        runtimeSnapshotRef.current.lightroom = s.lightroom;
        runtimeSnapshotRef.current.retouch = s.retouch;
        runtimeSnapshotRef.current.background = s.background;
        runtimeSnapshotRef.current.layers = s.layers;
        runtimeSnapshotRef.current.layerGroups = s.layerGroups ?? [];
        runtimeSnapshotRef.current.guides = s.guides ?? [];
        applySnapshotExactRef.current(s);
      },
      ensureImageLoaded: (src) => ensureImageLoadedRef.current(src),
      getRenderedCanvas: () => getRenderedCanvasRef.current(),
      commitSingleUndoSnapshot: (postPreviewSnapshot, prePreviewSnapshot, info) => {
        // Atomic rollback backup in case any step during commit throws
        const prevHistory = [...historyRef.current];
        const prevHistoryIdx = historyIdxRef.current;
        const prevStateRevision = stateRevisionRef.current;
        const prevRuntime = { ...runtimeSnapshotRef.current };

        try {
          const s = cloneEditorSnapshotSafe(postPreviewSnapshot);
          creativeAppliedSnapRef.current = null;
          creativeWorkingSnapsRef.current.clear();

          // Update runtime ref synchronously to exact postPreviewSnapshot object references
          runtimeSnapshotRef.current.activeTemplateId = s.templateId;
          runtimeSnapshotRef.current.canvasWidth = s.canvasWidth;
          runtimeSnapshotRef.current.canvasHeight = s.canvasHeight;
          runtimeSnapshotRef.current.lightroom = s.lightroom;
          runtimeSnapshotRef.current.retouch = s.retouch;
          runtimeSnapshotRef.current.background = s.background;
          runtimeSnapshotRef.current.layers = s.layers;
          runtimeSnapshotRef.current.layerGroups = s.layerGroups ?? [];
          runtimeSnapshotRef.current.guides = s.guides ?? [];

          // Update React state with the exact same references so render does not double-bump stateRevisionRef
          applySnapshotExactRef.current(s);
          setBeforeAfter((prev) => (prev.enabled ? { ...prev, enabled: false } : prev));

          const baseStack =
            historyRef.current.length > 0 && historyIdxRef.current >= 0
              ? historyRef.current.slice(0, historyIdxRef.current + 1)
              : [cloneEditorSnapshotSafe(prePreviewSnapshot)];
          baseStack.push(s);
          if (baseStack.length > 35) baseStack.shift();
          historyRef.current = baseStack;
          historyIdxRef.current = baseStack.length - 1;
          stateRevisionRef.current += 1;
          runtimeSnapshotRef.current.historyIndex = historyIdxRef.current;
          runtimeSnapshotRef.current.stateRevision = stateRevisionRef.current;
          setHistoryTick((t) => t + 1);

          appendAuditEntryRef.current({
            id: `audit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            timestamp: new Date().toISOString(),
            source: 'andy',
            actor: 'Andy Creative Agent',
            tool: 'apply_adjustments',
            summary: `[Plan wieloetapowy] ${info.plan.goal} (${info.reportSummary})`.slice(0, 240),
            status: 'success',
            undoStepCreated: true,
            durationMs: 0,
          });
        } catch (commitErr) {
          // Restore atomic consistency across history, revision, runtime ref, and React state
          historyRef.current = prevHistory;
          historyIdxRef.current = prevHistoryIdx;
          stateRevisionRef.current = prevStateRevision;
          runtimeSnapshotRef.current = prevRuntime;
          const rollbackSnap = cloneEditorSnapshotSafe(prePreviewSnapshot);
          applySnapshotExactRef.current(rollbackSnap);
          setHistoryTick((t) => t + 1);
          throw commitErr;
        }
      },
      ...(runSegmentationMaskOverride
        ? {
            runSegmentationMaskOverride: (targetLayer, args, signal) => {
              const fn = runSegmentationMaskOverrideRef.current;
              if (!fn) {
                throw new Error('Brak runSegmentationMaskOverride.');
              }
              return fn(targetLayer, args, signal);
            },
          }
        : {}),
    });
  }

  const handleExecuteCreativePreview = useCallback(
    async (
      planOverride?: CreativeExecutionPlan,
      metaOverride?: CreativeExecutionMeta | null
    ) => {
      const plan = planOverride ?? andyCreativePlan;
      const meta = metaOverride ?? andyCreativeMeta;
      const executor = creativeExecutorRef.current;
      const adapter = creativeAdapterRef.current;
      if (!plan || !executor || !adapter) return;

      cancelPendingAutoSave();
      creativeAbortRef.current?.abort();
      const ac = new AbortController();
      creativeAbortRef.current = ac;

      const expectedState = andyExpectedStateRef.current ?? adapter.getStateGuard();
      andyExpectedStateRef.current = expectedState;

      setAndyLastCreativeReport(null);
      setAndyCreativeStepResults([]);
      setAndyCreativeProgress({ pct: 5, stage: 'Walidacja planu wieloetapowego...' });
      andyPhaseRef.current = 'executing-plan';
      setAndyPhase('executing-plan');

      try {
        const session = await executor.executePreview(plan, adapter, {
          expectedState,
          signal: ac.signal,
          contextBuildMs: meta?.contextBuildMs ?? 0,
          qwenInferenceMs: meta?.qwenInferenceMs ?? 0,
          qwenCallCount: meta?.qwenCallCount ?? 0,
          qwenDeviceUsed: meta?.qwenDeviceUsed ?? null,
          onStepUpdate: (steps) => setAndyCreativeStepResults(steps),
          onProgress: (pct, stage) => setAndyCreativeProgress({ pct, stage }),
        });

        if (ac.signal.aborted) return;

        andyCreativePreviewRef.current = session;
        setAndyCreativePreviewSession(session);
        setAndyCreativeTransactionDiag(session.diagnostics);
        setAndyCreativePlan(null);
        setAndyCreativeProgress(null);
        andyPhaseRef.current = 'awaiting-approval';
        setAndyPhase('awaiting-approval');
        showToast(
          'Podgląd planu wieloetapowego gotowy. Sprawdź efekt Przed/Po i zatwierdź lub odrzuć.'
        );
      } catch (err) {
        setAndyCreativeProgress(null);
        setAndyCreativeTransactionDiag(executor.getLastDiagnostics());
        if (err instanceof CommandExecutionError && err.code === 'STALE_STATE') {
          andyExpectedStateRef.current = null;
          setAndyCreativePlan(null);
          andyPhaseRef.current = 'stale';
          setAndyPhase('stale');
          return;
        }
        if (
          ac.signal.aborted ||
          (err instanceof CommandExecutionError && err.code === 'CANCELLED')
        ) {
          andyExpectedStateRef.current = null;
          setAndyCreativePlan(null);
          andyPhaseRef.current = 'cancelled';
          setAndyPhase('cancelled');
          showToast('Anulowano wykonanie planu i cofnięto zmiany robocze.');
          return;
        }
        andyExpectedStateRef.current = null;
        const msg =
          err instanceof Error
            ? err.message
            : 'Nie udało się wykonać planu wieloetapowego.';
        setAndyDiagnosticMessage(`${msg} Przywrócono stan sprzed podglądu.`);
        andyPhaseRef.current = 'error';
        setAndyPhase('error');
        showToast(msg, 'error');
      } finally {
        if (creativeAbortRef.current === ac) {
          creativeAbortRef.current = null;
        }
      }
    },
    [
      andyCreativeMeta,
      andyCreativePlan,
      andyExpectedStateRef,
      andyPhaseRef,
      cancelPendingAutoSave,
      setAndyDiagnosticMessage,
      setAndyPhase,
      showToast,
    ]
  );

  const handleCommitCreativePreview = useCallback(async () => {
    const session = andyCreativePreviewRef.current;
    const executor = creativeExecutorRef.current;
    const adapter = creativeAdapterRef.current;
    if (!session || !executor || !adapter) return;

    // Zadanie 2 & 4: Double-click & terminal state guard + atomic ownership before commit starts
    if (creativeCommittingRef.current || creativeTxOwningCommitRef.current !== null) {
      return;
    }
    if (session.status !== 'PREVIEW_READY') {
      return;
    }

    creativeCommittingRef.current = true;
    creativeTxOwningCommitRef.current = session.sessionId;
    setCreativeCommitting(true);

    // Disarm stale-cleanup synchronously BEFORE commit mutates history/stateRevision
    const savedExpectedGuard = andyExpectedStateRef.current;
    andyExpectedStateRef.current = null;

    try {
      const committedReport = await executor.commitPreview(session, adapter, {
        idempotent: true,
      });

      // Clear active transaction session WITHOUT calling rollback/discard
      andyCreativePreviewRef.current = null;
      setAndyCreativePreviewSession(null);
      setAndyCreativePlan(null);
      setAndyCreativeProgress(null);

      const finalDiag: CreativeTransactionDiagnostics =
        committedReport.transactionDiagnostics ?? { ...session.diagnostics };
      setAndyCreativeTransactionDiag(finalDiag);
      setAndyLastCreativeReport({
        beforePreviewDataUrl: session.beforePreviewDataUrl,
        afterPreviewDataUrl: session.afterPreviewDataUrl,
        report: committedReport,
        diagnostics: finalDiag,
      });

      andyPhaseRef.current = 'executed';
      setAndyPhase('executed');
      setAndyDiagnosticMessage(null);

      // Clear ownership flags BEFORE scheduling autosave of committed state
      creativeTxOwningCommitRef.current = null;
      creativeCommittingRef.current = false;
      setCreativeCommitting(false);

      scheduleAutoSave();
      showToast('Zastosowano cały plan wieloetapowy (+1 wspólny krok Undo).');
    } catch (err) {
      creativeTxOwningCommitRef.current = null;
      creativeCommittingRef.current = false;
      setCreativeCommitting(false);
      setAndyCreativeTransactionDiag(executor.getLastDiagnostics());

      if (err instanceof CommandExecutionError && err.code === 'STALE_STATE') {
        andyCreativePreviewRef.current = null;
        setAndyCreativePreviewSession(null);
        andyExpectedStateRef.current = null;
        creativeAppliedSnapRef.current = null;
        creativeWorkingSnapsRef.current.clear();
        andyPhaseRef.current = 'stale';
        setAndyPhase('stale');
        return;
      }

      // Restore guard if nothing rolled back, or clear if executor rolled back on mid-commit error
      if (session.status === 'PREVIEW_READY') {
        andyExpectedStateRef.current = savedExpectedGuard;
      } else {
        andyCreativePreviewRef.current = null;
        setAndyCreativePreviewSession(null);
        andyExpectedStateRef.current = null;
      }

      const msg =
        err instanceof Error
          ? err.message
          : 'Nie udało się zapisać zmian planu w historii.';
      setAndyDiagnosticMessage(msg);
      andyPhaseRef.current = 'error';
      setAndyPhase('error');
      showToast(msg, 'error');
    }
  }, [
    andyExpectedStateRef,
    andyPhaseRef,
    scheduleAutoSave,
    setAndyDiagnosticMessage,
    setAndyPhase,
    showToast,
  ]);

  const handleDiscardCreativePlan = useCallback(
    async (opts?: { silent?: boolean; reason?: string }) => {
      // Never discard while a commit is in flight or after COMMITTED
      if (creativeCommittingRef.current || creativeTxOwningCommitRef.current !== null) {
        return;
      }
      creativeAbortRef.current?.abort();
      creativeAbortRef.current = null;
      andyExpectedStateRef.current = null;
      cancelPendingAutoSave();

      const session = andyCreativePreviewRef.current;
      const executor = creativeExecutorRef.current;
      const adapter = creativeAdapterRef.current;
      if (session && executor && adapter) {
        if (session.status !== 'COMMITTED' && session.status !== 'COMMITTING') {
          await executor
            .discardPreview(session, adapter, {
              reason: opts?.reason ?? 'user_discard',
            })
            .catch(() => {});
          setAndyCreativeTransactionDiag(executor.getLastDiagnostics());
        }
      }
      andyCreativePreviewRef.current = null;
      setAndyCreativePreviewSession(null);
      creativeAppliedSnapRef.current = null;
      creativeWorkingSnapsRef.current.clear();
      setBeforeAfter((prev) => (prev.enabled ? { ...prev, enabled: false } : prev));
      setAndyCreativePlan(null);
      setAndyCreativeMeta(null);
      setAndyCreativeStepResults([]);
      setAndyCreativeProgress(null);

      if (!opts?.silent) {
        andyPhaseRef.current = fallbackConnectionPhase;
        setAndyPhase(fallbackConnectionPhase);
        showToast(
          'Odrzucono plan / podgląd roboczy — projekt i historia Undo pozostały bez zmian.'
        );
      }
    },
    [
      andyExpectedStateRef,
      andyPhaseRef,
      cancelPendingAutoSave,
      fallbackConnectionPhase,
      setAndyPhase,
      setBeforeAfter,
      showToast,
    ]
  );

  // Called on project switch or manual Undo/Redo while an uncommitted preview is open:
  // never overwrites the new project or Undo target with old prePreviewSnapshot!
  const disarmCreativeWithoutRestore = useCallback(
    (reason: string, targetPhase: 'stale' | 'preserve' = 'stale') => {
      if (creativeCommittingRef.current || creativeTxOwningCommitRef.current !== null) {
        return;
      }
      creativeAbortRef.current?.abort();
      creativeAbortRef.current = null;
      andyExpectedStateRef.current = null;
      creativeAppliedSnapRef.current = null;
      creativeWorkingSnapsRef.current.clear();
      cancelPendingAutoSave();

      const session = andyCreativePreviewRef.current;
      const executor = creativeExecutorRef.current;
      if (session && executor && session.status === 'PREVIEW_READY') {
        executor.markStaleWithoutRestore(session, reason);
        setAndyCreativeTransactionDiag(executor.getLastDiagnostics());
        andyCreativePreviewRef.current = null;
        setAndyCreativePreviewSession(null);
        setAndyCreativePlan(null);
        setAndyCreativeProgress(null);
        if (targetPhase === 'stale') {
          andyPhaseRef.current = 'stale';
          setAndyPhase('stale');
        }
      } else {
        andyCreativePreviewRef.current = null;
        setAndyCreativePreviewSession(null);
        setAndyCreativePlan(null);
        setAndyCreativeProgress(null);
      }
    },
    [andyExpectedStateRef, andyPhaseRef, cancelPendingAutoSave, setAndyPhase]
  );

  // Real-time stale state detection when project/photo/adjustments/history change while preview is open
  const currentStateRevision = syncRenderRevision();
  useEffect(() => {
    // Zadanie 4: Do NOT run stale-cleanup during own commit or after COMMITTED!
    if (creativeCommittingRef.current || creativeTxOwningCommitRef.current !== null) {
      return;
    }
    const phase = andyPhaseRef.current;
    const expected = andyExpectedStateRef.current;
    if (
      !expected ||
      (phase !== 'queued' &&
        phase !== 'processing' &&
        phase !== 'plan-ready' &&
        phase !== 'executing-plan' &&
        phase !== 'awaiting-approval')
    ) {
      return;
    }

    const projectChanged = activeProjectId !== expected.projectId;
    const stateOrHistoryChanged =
      currentStateRevision !== expected.stateRevision ||
      historyIdxRef.current !== expected.historyIndex;

    if (!projectChanged && !stateOrHistoryChanged) {
      return;
    }

    const reason = projectChanged ? 'project_changed' : 'state_or_history_changed';
    andyExpectedStateRef.current = null;
    creativeAbortRef.current?.abort();
    creativeAbortRef.current = null;
    cancelPendingAutoSave();

    const session = andyCreativePreviewRef.current;
    const executor = creativeExecutorRef.current;
    const adapter = creativeAdapterRef.current;

    if (session && executor && adapter) {
      if (session.status !== 'COMMITTED' && session.status !== 'COMMITTING') {
        if (projectChanged) {
          // Cross-project safety: NEVER restore old project's snapshot onto new project
          executor.markStaleWithoutRestore(session, reason);
          setAndyCreativeTransactionDiag(executor.getLastDiagnostics());
        } else {
          void executor
            .discardPreview(session, adapter, { reason: `stale:${reason}` })
            .then(() => {
              setAndyCreativeTransactionDiag(executor.getLastDiagnostics());
            })
            .catch(() => {});
        }
      }
      andyCreativePreviewRef.current = null;
      setAndyCreativePreviewSession(null);
    }

    creativeAppliedSnapRef.current = null;
    creativeWorkingSnapsRef.current.clear();
    setAndyCreativePlan(null);
    setAndyCreativeProgress(null);

    if (onExternalStaleDetected) {
      onExternalStaleDetected(reason, projectChanged);
    } else {
      andyPhaseRef.current = 'stale';
      setAndyPhase('stale');
    }
  }, [
    activeProjectId,
    andyExpectedStateRef,
    andyPhaseRef,
    cancelPendingAutoSave,
    currentStateRevision,
    historyIdxRef,
    onExternalStaleDetected,
    setAndyPhase,
  ]);

  const clearForNewCommand = useCallback(async () => {
    // Discard ONLY uncommitted preview before starting a new command; COMMITTED sessions stay untouched
    const session = andyCreativePreviewRef.current;
    const executor = creativeExecutorRef.current;
    const adapter = creativeAdapterRef.current;
    if (
      session &&
      executor &&
      adapter &&
      session.status === 'PREVIEW_READY' &&
      !creativeCommittingRef.current
    ) {
      await executor
        .discardPreview(session, adapter, { reason: 'new_command_started' })
        .catch(() => {});
      setAndyCreativeTransactionDiag(executor.getLastDiagnostics());
    }
    andyCreativePreviewRef.current = null;
    setAndyCreativePreviewSession(null);
    creativeAppliedSnapRef.current = null;
    creativeWorkingSnapsRef.current.clear();
    setAndyRouteNotice(null);
    setAndyCreativePlan(null);
    setAndyCreativeMeta(null);
    setAndyCreativeStepResults([]);
    setAndyCreativeProgress(null);
    setAndyLastCreativeReport(null);
    setAndyCreativeBlueprint(null);
  }, []);

  const cancelCreativeTransaction = useCallback(() => {
    if (creativeCommittingRef.current || creativeTxOwningCommitRef.current !== null) {
      return;
    }
    creativeAbortRef.current?.abort();
    creativeAbortRef.current = null;
    const session = andyCreativePreviewRef.current;
    const executor = creativeExecutorRef.current;
    const adapter = creativeAdapterRef.current;
    if (session && executor && adapter) {
      if (session.status === 'PREVIEW_READY') {
        void executor
          .discardPreview(session, adapter, { reason: 'user_cancel' })
          .then(() => {
            setAndyCreativeTransactionDiag(executor.getLastDiagnostics());
          })
          .catch(() => {});
      }
      andyCreativePreviewRef.current = null;
      setAndyCreativePreviewSession(null);
    }
    creativeAppliedSnapRef.current = null;
    creativeWorkingSnapsRef.current.clear();
    setBeforeAfter((prev) => (prev.enabled ? { ...prev, enabled: false } : prev));
    setAndyCreativePlan(null);
    setAndyCreativeProgress(null);
  }, [setBeforeAfter]);

  return {
    creativeAppliedSnapRef,
    creativeExecutorRef,
    creativeAdapterRef,
    creativeAbortRef,
    creativeCommitting,
    andyRouteNotice,
    setAndyRouteNotice,
    andyCreativePlan,
    setAndyCreativePlan,
    andyCreativeMeta,
    setAndyCreativeMeta,
    andyCreativeStepResults,
    setAndyCreativeStepResults,
    andyCreativeProgress,
    setAndyCreativeProgress,
    andyCreativePreviewSession,
    andyCreativePreviewRef,
    andyLastCreativeReport,
    andyCreativeTransactionDiag,
    andyCreativeBlueprint,
    setAndyCreativeBlueprint,
    currentStateRevision,
    applySnapshotExact,
    isCreativeWorkingOrPreviewActive,
    isCommitInFlight,
    handleExecuteCreativePreview,
    handleCommitCreativePreview,
    handleDiscardCreativePlan,
    disarmCreativeWithoutRestore,
    clearForNewCommand,
    cancelCreativeTransaction,
  };
}
