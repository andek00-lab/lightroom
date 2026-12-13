import assert from 'node:assert/strict';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import {
  DEFAULT_BACKGROUND,
  DEFAULT_FACE_LANDMARKS,
  DEFAULT_LIGHTROOM,
  DEFAULT_RETOUCH,
} from '../src/data/presets';
import { AndyWorkflowPhase } from '../src/shared/andyEngineContract';
import {
  buildCreativeExecutionPlan,
  CreativeExecutionPlan,
} from '../src/shared/creativeAgentContract';
import { DEFAULT_MCP_BRIDGE_SETTINGS, McpAuditEntry } from '../src/shared/mcpContract';
import {
  ExpectedProjectStateGuard,
  LuminaCommandEngine,
} from '../src/engine/commandEngine';
import { hasSubjectMaskOnLayers } from '../src/engine/planExecutor';
import {
  cloneEditorSnapshotSafe,
  CreativeRuntimeSnapshotState,
  useCreativeTransactionController,
} from '../src/engine/useCreativeTransactionController';
import {
  AiPlanUndoAvailability,
  cloneEditorSnapshotStructural,
} from '../src/engine/snapshotClone';
import {
  BackgroundSettings,
  BeforeAfterState,
  CanvasGuide,
  EditorLayer,
  EditorSnapshot,
  FaceRetouchSettings,
  LayerGroup,
  LeftModuleId,
  LightroomSettings,
  PhotoLayer,
  RecentProject,
  SamplePhoto,
  TextLayer,
} from '../src/types/editor';

// === Minimal React 19 Headless DOM Environment for Node ===
class DummyIFrameElement {}

function installHeadlessReactDomShim(): void {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const makeMockNode = (tagName: string) => ({
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    style: {},
    children: [] as unknown[],
    childNodes: [] as unknown[],
    width: 320,
    height: 180,
    appendChild(child: unknown) {
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child: unknown) {
      this.children = this.children.filter((c) => c !== child);
      this.childNodes = this.childNodes.filter((c) => c !== child);
      return child;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
    setAttribute: () => {},
    removeAttribute: () => {},
    getContext: () => ({
      drawImage: () => {},
    }),
    toDataURL: () => 'data:image/jpeg;base64,REACT_HARNESS_PREVIEW_THUMB',
  });

  const doc: Record<string, unknown> = {
    nodeType: 9,
    defaultView: {
      HTMLIFrameElement: DummyIFrameElement,
    },
    HTMLIFrameElement: DummyIFrameElement,
    createElement: (tag: string) => makeMockNode(tag),
    createTextNode: (text: string) => ({ nodeType: 3, textContent: text }),
    createComment: (text: string) => ({ nodeType: 8, textContent: text }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const container = {
    nodeType: 1,
    tagName: 'DIV',
    ownerDocument: doc,
    children: [] as unknown[],
    childNodes: [] as unknown[],
    appendChild(child: unknown) {
      this.children.push(child);
      this.childNodes.push(child);
      return child;
    },
    removeChild(child: unknown) {
      this.children = this.children.filter((c) => c !== child);
      this.childNodes = this.childNodes.filter((c) => c !== child);
      return child;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  (doc as { body?: unknown }).body = container;
  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: (cb: (ts: number) => void) =>
      globalThis.setTimeout(() => cb(Date.now()), 0),
    cancelAnimationFrame: (id: number) => globalThis.clearTimeout(id),
  };
}

function makeMainPhoto(id: string, name: string, src: string): SamplePhoto {
  return {
    id,
    name,
    src,
    category: 'Portret',
    cameraMeta: '85mm · f/1.8 · ISO 100',
  };
}

function makeInitialLayer(photo: SamplePhoto, width = 960, height = 1200): PhotoLayer {
  return {
    id: `layer-${photo.id}`,
    name: photo.name,
    type: 'photo',
    role: 'main',
    imageSrc: photo.src,
    visible: true,
    locked: false,
    opacity: 100,
    blendMode: 'source-over',
    x: width / 2,
    y: height / 2,
    width,
    height,
    rotation: 0,
    applyDevelop: true,
    applyRetouch: true,
  };
}

function cloneSnap(s: EditorSnapshot): EditorSnapshot {
  return cloneEditorSnapshotStructural(s);
}

interface HarnessSnapshotView {
  activeProjectId: string;
  activePhoto: SamplePhoto;
  activeTemplateId: string;
  canvasWidth: number;
  canvasHeight: number;
  leftModule: LeftModuleId;
  andyPhase: AndyWorkflowPhase;
  beforeAfter: BeforeAfterState;
  lightroom: LightroomSettings;
  background: BackgroundSettings;
  layers: EditorLayer[];
  history: EditorSnapshot[];
  historyIndex: number;
  stateRevision: number;
  runtime: CreativeRuntimeSnapshotState;
  creativeCommitting: boolean;
  previewSession: ReturnType<typeof useCreativeTransactionController>['andyCreativePreviewSession'];
  lastReport: ReturnType<typeof useCreativeTransactionController>['andyLastCreativeReport'];
  lastAiPlanUndoInfo: AiPlanUndoAvailability;
  diagnostics: ReturnType<typeof useCreativeTransactionController>['andyCreativeTransactionDiag'];
  auditLog: McpAuditEntry[];
  savedProjects: RecentProject[];
  autoSaveCount: number;
  toasts: string[];
}

interface HarnessApi {
  getView: () => HarnessSnapshotView;
  setLeftModule: (m: LeftModuleId) => void;
  forceRerender: () => void;
  executeCreativePlan: (plan: CreativeExecutionPlan) => Promise<void>;
  executeCreativePreview: (plan: CreativeExecutionPlan) => Promise<void>;
  undoEntireAiPlan: () => boolean;
  discardCreativePlan: () => Promise<void>;
  clearForNewCommand: () => Promise<void>;
  cancelAndy: () => void;
  undo: () => boolean;
  redo: () => boolean;
  toggleBeforeAfter: () => void;
  setSegmentationBehavior: (opts: { delayMs?: number; fail?: boolean }) => void;
  switchProject: (opts: {
    projectId: string;
    photo: SamplePhoto;
    lightroom?: Partial<LightroomSettings>;
    background?: Partial<BackgroundSettings>;
  }) => void;
  openRecentProject: (project: RecentProject) => void;
  triggerManualAutoSaveTick: () => void;
  applyDeterministicAdjustment: (exposure: number) => Promise<void>;
  applyManualAdjustment: (exposure: number) => Promise<void>;
  resetSavedProjectsCounter: () => void;
}

interface HarnessProps {
  onReady: (api: HarnessApi) => void;
  autosaveDelayMs?: number;
}

const StudioReactHarness: React.FC<HarnessProps> = ({
  onReady,
  autosaveDelayMs = 25,
}) => {
  const initialPhoto = makeMainPhoto(
    'photo-A',
    'Portret Testowy A',
    '/assets/portrait_a.jpg'
  );
  const initialLayer = makeInitialLayer(initialPhoto);
  const initialLr: LightroomSettings = JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM));
  const initialRt: FaceRetouchSettings = { ...DEFAULT_RETOUCH };
  const initialBg: BackgroundSettings = { ...DEFAULT_BACKGROUND };
  const initialSnap: EditorSnapshot = {
    templateId: 'original',
    canvasWidth: 960,
    canvasHeight: 1200,
    lightroom: initialLr,
    retouch: initialRt,
    background: initialBg,
    layers: [initialLayer],
    layerGroups: [],
    guides: [],
  };

  const [leftModule, setLeftModule] = useState<LeftModuleId>('andy-ai');
  const [activeProjectId, setActiveProjectId] = useState('proj-A');
  const [activePhoto, setActivePhoto] = useState<SamplePhoto>(initialPhoto);
  const [activeTemplateId, setActiveTemplateId] = useState('original');
  const [canvasWidth, setCanvasWidth] = useState(960);
  const [canvasHeight, setCanvasHeight] = useState(1200);
  const [lightroom, setLightroom] = useState<LightroomSettings>(initialLr);
  const [retouch, setRetouch] = useState<FaceRetouchSettings>(initialRt);
  const [background, setBackground] = useState<BackgroundSettings>(initialBg);
  const [layers, setLayers] = useState<EditorLayer[]>([initialLayer]);
  const [layerGroups, setLayerGroups] = useState<LayerGroup[]>([]);
  const [guides, setGuides] = useState<CanvasGuide[]>([]);
  const [, setSelectedLightId] = useState<string | null>(null);
  const [, setSelectedAdjMaskId] = useState<string | null>(null);
  const [beforeAfter, setBeforeAfter] = useState<BeforeAfterState>({
    enabled: false,
    mode: 'split',
    position: 50,
  });
  const [, setHistoryTick] = useState(0);
  const [, setRenderTick] = useState(0);
  const [auditLog, setAuditLog] = useState<McpAuditEntry[]>([]);
  const [toasts, setToasts] = useState<string[]>([]);

  const historyRef = useRef<EditorSnapshot[]>([cloneSnap(initialSnap)]);
  const historyIdxRef = useRef<number>(0);
  const stateRevisionRef = useRef<number>(1);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const savedProjectsRef = useRef<RecentProject[]>([]);
  const autoSaveCountRef = useRef<number>(0);
  const segDelayMsRef = useRef<number>(0);
  const segFailRef = useRef<boolean>(false);

  const [andyPhase, setAndyPhase] = useState<AndyWorkflowPhase>('ready');
  const andyPhaseRef = useRef<AndyWorkflowPhase>('ready');
  andyPhaseRef.current = andyPhase;
  const andyExpectedStateRef = useRef<ExpectedProjectStateGuard | null>(null);
  const [, setAndyDiagnosticMessage] = useState<string | null>(null);

  const isCreativeWorkingOrPreviewActiveRef = useRef<() => boolean>(() => false);
  const disarmCreativeOnManualHistoryRef = useRef<(reason: string) => void>(() => {});
  const disarmCreativeOnProjectSwitchRef = useRef<(reason: string) => void>(() => {});

  const runtimeSnapshotRef = useRef<CreativeRuntimeSnapshotState>({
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
    guides,
    histogram: { r: [], g: [], b: [], luma: [] },
    landmarks: DEFAULT_FACE_LANDMARKS,
    mcpSettings: { ...DEFAULT_MCP_BRIDGE_SETTINGS, approvedProjectIds: ['proj-A'] },
    historyIndex: 0,
    stateRevision: 1,
  });

  const showToast = useCallback((text: string) => {
    setToasts((prev) => [...prev, text]);
  }, []);

  const persistCurrentProject = useCallback((silent = true) => {
    if (silent && isCreativeWorkingOrPreviewActiveRef.current()) {
      return;
    }
    const cur = runtimeSnapshotRef.current;
    if (!cur.activePhoto || cur.layers.length === 0) return;
    const saved: RecentProject = {
      id: cur.activeProjectId,
      name: cur.activePhoto.name,
      updatedAt: Date.now(),
      thumbnail: 'data:image/jpeg;base64,SAVED_THUMB',
      photoId: cur.activePhoto.id,
      photoName: cur.activePhoto.name,
      photoSrc: cur.activePhoto.src,
      cameraMeta: cur.activePhoto.cameraMeta,
      templateId: cur.activeTemplateId,
      templateRatioLabel: 'Oryginał',
      canvasWidth: cur.canvasWidth,
      canvasHeight: cur.canvasHeight,
      lightroom: JSON.parse(JSON.stringify(cur.lightroom)),
      retouch: { ...cur.retouch },
      landmarks: JSON.parse(JSON.stringify(cur.landmarks ?? DEFAULT_FACE_LANDMARKS)),
      background: JSON.parse(JSON.stringify(cur.background)),
      layers: JSON.parse(JSON.stringify(cur.layers)),
      layerGroups: JSON.parse(JSON.stringify(cur.layerGroups)),
      guides: JSON.parse(JSON.stringify(cur.guides)),
    };
    savedProjectsRef.current = [
      saved,
      ...savedProjectsRef.current.filter((p) => p.id !== saved.id),
    ];
    autoSaveCountRef.current += 1;
  }, []);

  const persistCurrentProjectRef = useRef(persistCurrentProject);
  persistCurrentProjectRef.current = persistCurrentProject;

  const cancelPendingAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  const scheduleAutoSave = useCallback(() => {
    if (isCreativeWorkingOrPreviewActiveRef.current()) return;
    if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      if (isCreativeWorkingOrPreviewActiveRef.current()) return;
      persistCurrentProjectRef.current(true);
    }, autosaveDelayMs);
  }, [autosaveDelayMs]);

  useEffect(() => {
    return () => {
      cancelPendingAutoSave();
    };
  }, [cancelPendingAutoSave]);

  const appendAuditEntry = useCallback((entry: McpAuditEntry) => {
    setAuditLog((prev) => [entry, ...prev]);
  }, []);

  const ensureImageLoaded = useCallback(async () => ({} as HTMLImageElement), []);
  const getRenderedCanvas = useCallback(
    () =>
      ({
        width: 320,
        height: 180,
      }) as unknown as HTMLCanvasElement,
    []
  );

  const runSegmentationMaskOverride = useCallback(
    async (_target: PhotoLayer, _args: unknown, signal?: AbortSignal) => {
      const delayMs = segDelayMsRef.current;
      if (delayMs > 0) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            signal?.removeEventListener('abort', onAbort);
            resolve();
          }, delayMs);
          const onAbort = () => {
            clearTimeout(timer);
            reject(new Error('Segmentacja BiRefNet przerwana przez użytkownika.'));
          };
          if (signal?.aborted) {
            onAbort();
            return;
          }
          signal?.addEventListener('abort', onAbort, { once: true });
        });
      }
      if (signal?.aborted) {
        throw new Error('Segmentacja BiRefNet przerwana przez użytkownika.');
      }
      if (segFailRef.current) {
        throw new Error('Symulowany błąd segmentacji BiRefNet w środku planu.');
      }
      return {
        maskDataUrl: 'data:image/png;base64,BIREFNET_HARNESS_MASK_V1',
        backend: 'webgpu' as const,
        summary: 'Wygenerowano niedestrukcyjną maskę BiRefNet (React Harness).',
      };
    },
    []
  );

  const creativeTx = useCreativeTransactionController({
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
    guides,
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
    fallbackConnectionPhase: 'ready',
    runSegmentationMaskOverride,
  });

  const {
    isCommitInFlight,
    applySnapshotExact,
    cancelCreativeTransaction,
  } = creativeTx;

  runtimeSnapshotRef.current = {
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
    guides,
    histogram: { r: [], g: [], b: [], luma: [] },
    landmarks: DEFAULT_FACE_LANDMARKS,
    mcpSettings: {
      ...DEFAULT_MCP_BRIDGE_SETTINGS,
      approvedProjectIds: [activeProjectId],
    },
    historyIndex: historyIdxRef.current,
    stateRevision: creativeTx.currentStateRevision,
  };

  isCreativeWorkingOrPreviewActiveRef.current = creativeTx.isCreativeWorkingOrPreviewActive;
  disarmCreativeOnManualHistoryRef.current = (reason: string) =>
    creativeTx.disarmCreativeWithoutRestore(reason, 'preserve');
  disarmCreativeOnProjectSwitchRef.current = (reason: string) =>
    creativeTx.disarmCreativeWithoutRestore(reason, 'stale');

  // Matching App.tsx: switching leftModule NEVER cancels or reverts AI plan execution or results.
  const handleCancelAndy = useCallback(() => {
    if (isCommitInFlight()) return;
    andyExpectedStateRef.current = null;
    cancelCreativeTransaction();
    andyPhaseRef.current = 'cancelled';
    setAndyPhase('cancelled');
  }, [cancelCreativeTransaction, isCommitInFlight]);

  const handleUndo = useCallback(() => {
    if (historyIdxRef.current <= 0) return false;
    disarmCreativeOnManualHistoryRef.current('manual_undo');
    historyIdxRef.current -= 1;
    const cloned = cloneEditorSnapshotSafe(historyRef.current[historyIdxRef.current]);
    runtimeSnapshotRef.current.activeTemplateId = cloned.templateId;
    runtimeSnapshotRef.current.canvasWidth = cloned.canvasWidth;
    runtimeSnapshotRef.current.canvasHeight = cloned.canvasHeight;
    runtimeSnapshotRef.current.lightroom = cloned.lightroom;
    runtimeSnapshotRef.current.retouch = cloned.retouch;
    runtimeSnapshotRef.current.background = cloned.background;
    runtimeSnapshotRef.current.layers = cloned.layers;
    runtimeSnapshotRef.current.layerGroups = cloned.layerGroups ?? [];
    runtimeSnapshotRef.current.guides = cloned.guides ?? [];
    stateRevisionRef.current += 1;
    runtimeSnapshotRef.current.historyIndex = historyIdxRef.current;
    runtimeSnapshotRef.current.stateRevision = stateRevisionRef.current;
    applySnapshotExact(cloned);
    setHistoryTick((t) => t + 1);
    scheduleAutoSave();
    return true;
  }, [applySnapshotExact, scheduleAutoSave]);

  const handleRedo = useCallback(() => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return false;
    disarmCreativeOnManualHistoryRef.current('manual_redo');
    historyIdxRef.current += 1;
    const cloned = cloneEditorSnapshotSafe(historyRef.current[historyIdxRef.current]);
    runtimeSnapshotRef.current.activeTemplateId = cloned.templateId;
    runtimeSnapshotRef.current.canvasWidth = cloned.canvasWidth;
    runtimeSnapshotRef.current.canvasHeight = cloned.canvasHeight;
    runtimeSnapshotRef.current.lightroom = cloned.lightroom;
    runtimeSnapshotRef.current.retouch = cloned.retouch;
    runtimeSnapshotRef.current.background = cloned.background;
    runtimeSnapshotRef.current.layers = cloned.layers;
    runtimeSnapshotRef.current.layerGroups = cloned.layerGroups ?? [];
    runtimeSnapshotRef.current.guides = cloned.guides ?? [];
    stateRevisionRef.current += 1;
    runtimeSnapshotRef.current.historyIndex = historyIdxRef.current;
    runtimeSnapshotRef.current.stateRevision = stateRevisionRef.current;
    applySnapshotExact(cloned);
    setHistoryTick((t) => t + 1);
    scheduleAutoSave();
    return true;
  }, [applySnapshotExact, scheduleAutoSave]);

  const commandEngineRef = useRef<LuminaCommandEngine | null>(null);
  if (!commandEngineRef.current) {
    commandEngineRef.current = new LuminaCommandEngine({
      getState: () => {
        const cur = runtimeSnapshotRef.current;
        return {
          projectId: cur.activeProjectId,
          projectName: cur.activePhoto?.name ?? 'Projekt',
          stateRevision: cur.stateRevision,
          activePhoto: cur.activePhoto,
          templateId: cur.activeTemplateId,
          canvasWidth: cur.canvasWidth,
          canvasHeight: cur.canvasHeight,
          lightroom: cur.lightroom,
          retouch: cur.retouch,
          background: cur.background,
          layers: cur.layers,
          canUndo: historyIdxRef.current > 0,
          canRedo: historyIdxRef.current < historyRef.current.length - 1,
          historyLength: historyRef.current.length,
          historyIndex: historyIdxRef.current,
          renderedCanvas: null,
          histogram: cur.histogram,
        };
      },
      getMcpSettings: () => runtimeSnapshotRef.current.mcpSettings,
      approveProject: () => {},
      setPreviewConsent: () => {},
      applyLightroomAtomic: (nextLr) => {
        const cur = runtimeSnapshotRef.current;
        cur.lightroom = nextLr;
        setLightroom(nextLr);
        const snap = cloneEditorSnapshotSafe({
          templateId: cur.activeTemplateId,
          canvasWidth: cur.canvasWidth,
          canvasHeight: cur.canvasHeight,
          lightroom: nextLr,
          retouch: cur.retouch,
          background: cur.background,
          layers: cur.layers,
          layerGroups: cur.layerGroups,
          guides: cur.guides,
        });
        const stack = historyRef.current.slice(0, historyIdxRef.current + 1);
        stack.push(snap);
        historyRef.current = stack;
        historyIdxRef.current = stack.length - 1;
        stateRevisionRef.current += 1;
        cur.historyIndex = historyIdxRef.current;
        cur.stateRevision = stateRevisionRef.current;
        setHistoryTick((t) => t + 1);
        scheduleAutoSave();
      },
      performUndo: handleUndo,
      performRedo: handleRedo,
      requestUserApproval: async () => true,
      appendAuditEntry,
    });
  }

  const switchProject = useCallback(
    (opts: {
      projectId: string;
      photo: SamplePhoto;
      lightroom?: Partial<LightroomSettings>;
      background?: Partial<BackgroundSettings>;
    }) => {
      disarmCreativeOnProjectSwitchRef.current('project_changed');
      const nextLr: LightroomSettings = {
        ...JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM)),
        ...(opts.lightroom ?? {}),
      };
      const nextRt: FaceRetouchSettings = { ...DEFAULT_RETOUCH };
      const nextBg: BackgroundSettings = {
        ...DEFAULT_BACKGROUND,
        ...(opts.background ?? {}),
      };
      const nextLayers: EditorLayer[] = [makeInitialLayer(opts.photo)];

      setActiveProjectId(opts.projectId);
      setActivePhoto(opts.photo);
      setActiveTemplateId('original');
      setCanvasWidth(960);
      setCanvasHeight(1200);
      setLightroom(nextLr);
      setRetouch(nextRt);
      setBackground(nextBg);
      setLayers(nextLayers);
      setLayerGroups([]);
      setGuides([]);

      const snap = cloneEditorSnapshotSafe({
        templateId: 'original',
        canvasWidth: 960,
        canvasHeight: 1200,
        lightroom: nextLr,
        retouch: nextRt,
        background: nextBg,
        layers: nextLayers,
        layerGroups: [],
        guides: [],
      });
      historyRef.current = [snap];
      historyIdxRef.current = 0;
      stateRevisionRef.current += 1;
      runtimeSnapshotRef.current = {
        ...runtimeSnapshotRef.current,
        activeProjectId: opts.projectId,
        activePhoto: opts.photo,
        activeTemplateId: 'original',
        canvasWidth: 960,
        canvasHeight: 1200,
        lightroom: nextLr,
        retouch: nextRt,
        background: nextBg,
        layers: nextLayers,
        layerGroups: [],
        guides: [],
        historyIndex: 0,
        stateRevision: stateRevisionRef.current,
      };
      setHistoryTick((t) => t + 1);
    },
    []
  );

  const openRecentProject = useCallback((project: RecentProject) => {
    disarmCreativeOnProjectSwitchRef.current('project_changed');
    const restoredPhoto: SamplePhoto = {
      id: project.photoId,
      name: project.photoName,
      src: project.photoSrc,
      category: 'Import',
      cameraMeta: project.cameraMeta,
    };
    const restoredLr: LightroomSettings = JSON.parse(JSON.stringify(project.lightroom));
    const restoredRt: FaceRetouchSettings = { ...project.retouch };
    const restoredBg: BackgroundSettings = JSON.parse(JSON.stringify(project.background));
    const restoredLayers: EditorLayer[] = JSON.parse(JSON.stringify(project.layers));
    const restoredGroups: LayerGroup[] = JSON.parse(JSON.stringify(project.layerGroups ?? []));
    const restoredGuides: CanvasGuide[] = JSON.parse(JSON.stringify(project.guides ?? []));

    setActiveProjectId(project.id);
    setActivePhoto(restoredPhoto);
    setActiveTemplateId(project.templateId);
    setCanvasWidth(project.canvasWidth);
    setCanvasHeight(project.canvasHeight);
    setLightroom(restoredLr);
    setRetouch(restoredRt);
    setBackground(restoredBg);
    setLayers(restoredLayers);
    setLayerGroups(restoredGroups);
    setGuides(restoredGuides);

    const snap = cloneEditorSnapshotSafe({
      templateId: project.templateId,
      canvasWidth: project.canvasWidth,
      canvasHeight: project.canvasHeight,
      lightroom: restoredLr,
      retouch: restoredRt,
      background: restoredBg,
      layers: restoredLayers,
      layerGroups: restoredGroups,
      guides: restoredGuides,
    });
    historyRef.current = [snap];
    historyIdxRef.current = 0;
    stateRevisionRef.current += 1;
    runtimeSnapshotRef.current = {
      ...runtimeSnapshotRef.current,
      activeProjectId: project.id,
      activePhoto: restoredPhoto,
      activeTemplateId: project.templateId,
      canvasWidth: project.canvasWidth,
      canvasHeight: project.canvasHeight,
      lightroom: restoredLr,
      retouch: restoredRt,
      background: restoredBg,
      layers: restoredLayers,
      layerGroups: restoredGroups,
      guides: restoredGuides,
      historyIndex: 0,
      stateRevision: stateRevisionRef.current,
    };
    setHistoryTick((t) => t + 1);
  }, []);

  const latestViewRef = useRef<HarnessSnapshotView | null>(null);
  latestViewRef.current = {
    activeProjectId,
    activePhoto,
    activeTemplateId,
    canvasWidth,
    canvasHeight,
    leftModule,
    andyPhase,
    beforeAfter,
    lightroom,
    background,
    layers,
    history: historyRef.current,
    historyIndex: historyIdxRef.current,
    stateRevision: stateRevisionRef.current,
    runtime: runtimeSnapshotRef.current,
    creativeCommitting: creativeTx.creativeCommitting,
    previewSession: creativeTx.andyCreativePreviewSession,
    lastReport: creativeTx.andyLastCreativeReport,
    lastAiPlanUndoInfo: creativeTx.lastAiPlanUndoInfo,
    diagnostics: creativeTx.andyCreativeTransactionDiag,
    auditLog,
    savedProjects: savedProjectsRef.current,
    autoSaveCount: autoSaveCountRef.current,
    toasts,
  };

  const executePlanImpl = async (plan: CreativeExecutionPlan) => {
    await creativeTx.clearForNewCommand();
    andyExpectedStateRef.current = {
      projectId: runtimeSnapshotRef.current.activeProjectId,
      stateRevision: runtimeSnapshotRef.current.stateRevision,
      historyIndex: runtimeSnapshotRef.current.historyIndex,
    };
    creativeTx.setAndyCreativePlan(plan);
    await creativeTx.handleExecuteCreativePlan(plan, {
      contextBuildMs: 3,
      qwenInferenceMs: 1200,
      qwenCallCount: 1,
      qwenDeviceUsed: 'gpt-6.2-sol',
      providerId: 'chatgpt',
      modelId: 'gpt-6.2-sol',
    });
  };

  const apiRef = useRef<HarnessApi | null>(null);
  apiRef.current = {
    getView: () => latestViewRef.current!,
    setLeftModule: (m) => setLeftModule(m),
    forceRerender: () => setRenderTick((t) => t + 1),
    executeCreativePlan: executePlanImpl,
    executeCreativePreview: executePlanImpl,
    undoEntireAiPlan: () => creativeTx.handleUndoEntireAiPlan(),
    discardCreativePlan: () => creativeTx.handleDiscardCreativePlan(),
    clearForNewCommand: () => creativeTx.clearForNewCommand(),
    cancelAndy: handleCancelAndy,
    undo: () => handleUndo(),
    redo: () => handleRedo(),
    toggleBeforeAfter: () =>
      setBeforeAfter((prev) => ({ ...prev, enabled: !prev.enabled })),
    setSegmentationBehavior: (opts) => {
      if (opts.delayMs !== undefined) segDelayMsRef.current = opts.delayMs;
      if (opts.fail !== undefined) segFailRef.current = opts.fail;
    },
    switchProject,
    openRecentProject,
    triggerManualAutoSaveTick: () => scheduleAutoSave(),
    applyDeterministicAdjustment: async (exposure: number) => {
      const engine = commandEngineRef.current!;
      const st = engine.getState();
      await engine.execute(
        'apply_adjustments',
        { mode: 'set', exposure },
        {
          source: 'andy',
          actor: 'Task Router',
          requestId: `det-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          expectedState: {
            projectId: st.projectId,
            stateRevision: st.stateRevision!,
            historyIndex: st.historyIndex,
          },
        }
      );
      andyPhaseRef.current = 'executed';
      setAndyPhase('executed');
    },
    applyManualAdjustment: async (exposure: number) => {
      const engine = commandEngineRef.current!;
      const st = engine.getState();
      await engine.execute(
        'apply_adjustments',
        { mode: 'set', exposure },
        {
          source: 'ui',
          actor: 'Użytkownik',
          requestId: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          skipApproval: true,
          expectedState: {
            projectId: st.projectId,
            stateRevision: st.stateRevision!,
            historyIndex: st.historyIndex,
          },
        }
      );
    },
    resetSavedProjectsCounter: () => {
      autoSaveCountRef.current = 0;
      savedProjectsRef.current = [];
    },
  };

  useEffect(() => {
    onReady({
      getView: () => apiRef.current!.getView(),
      setLeftModule: (m) => apiRef.current!.setLeftModule(m),
      forceRerender: () => apiRef.current!.forceRerender(),
      executeCreativePlan: (p) => apiRef.current!.executeCreativePlan(p),
      executeCreativePreview: (p) => apiRef.current!.executeCreativePreview(p),
      undoEntireAiPlan: () => apiRef.current!.undoEntireAiPlan(),
      discardCreativePlan: () => apiRef.current!.discardCreativePlan(),
      clearForNewCommand: () => apiRef.current!.clearForNewCommand(),
      cancelAndy: () => apiRef.current!.cancelAndy(),
      undo: () => apiRef.current!.undo(),
      redo: () => apiRef.current!.redo(),
      toggleBeforeAfter: () => apiRef.current!.toggleBeforeAfter(),
      setSegmentationBehavior: (opts) => apiRef.current!.setSegmentationBehavior(opts),
      switchProject: (o) => apiRef.current!.switchProject(o),
      openRecentProject: (p) => apiRef.current!.openRecentProject(p),
      triggerManualAutoSaveTick: () => apiRef.current!.triggerManualAutoSaveTick(),
      applyDeterministicAdjustment: (e) => apiRef.current!.applyDeterministicAdjustment(e),
      applyManualAdjustment: (e) => apiRef.current!.applyManualAdjustment(e),
      resetSavedProjectsCounter: () => apiRef.current!.resetSavedProjectsCounter(),
    });
  }, [onReady]);

  return React.createElement('div', { 'data-phase': andyPhase });
};

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function runReactIntegrationTests() {
  installHeadlessReactDomShim();

  let api!: HarnessApi;
  const container = (globalThis.document as unknown as { body: HTMLElement }).body;
  const root = createRoot(container);

  await act(async () => {
    root.render(
      React.createElement(StudioReactHarness, {
        autosaveDelayMs: 25,
        onReady: (h: HarnessApi) => {
          api = h;
        },
      })
    );
  });

  let passed = 0;
  const pass = (msg: string) => {
    passed += 1;
    console.log(`PASS [${passed}]: ${msg}`);
  };

  const makeYtPlan = (reqId: string, hasMask = false) =>
    buildCreativeExecutionPlan({
      requestId: reqId,
      goal: 'Zrób miniaturkę na YouTube z napisem „AI W PRAKTYCE”',
      backgroundSpec: {
        mode: 'gradient',
        solidColor: '#0F172A',
        gradientType: 'linear',
        gradientAngle: 135,
        gradientStops: ['#0F172A', '#1D4ED8'],
        labelPl: 'gradient YouTube',
      },
      currentLightroom: api.getView().lightroom,
      hasExistingMask: hasMask,
      plannerSource: 'ai-planner',
      intentKind: 'youtube-thumbnail',
      landmarks: DEFAULT_FACE_LANDMARKS,
      requestedText: 'AI W PRAKTYCE',
      requestedSubjectSide: 'left',
      requestedTextSide: 'right',
    });

  // === Test 1: Plan wykonuje się bez potrzeby dodatkowego „Zastosuj” ===
  const ytPlan1 = makeYtPlan('react-fix01-1');
  assert.equal(ytPlan1.steps.length, 6);
  await act(async () => {
    await api.executeCreativePlan(ytPlan1);
    await sleep(40);
  });
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'executed', 'Bezpośrednie wykonanie kończy w phase=executed bez awaiting-approval');
    assert.equal(v.previewSession, null);
    assert.equal(v.lastReport?.report.status, 'committed');
    assert.equal(v.lastReport?.report.undoStepsCreated, 6);
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(v.canvasWidth, 1280);
    assert.equal(v.canvasHeight, 720);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.mode, 'gradient');
    assert.equal(v.layers.some((l) => l.type === 'text' && l.text === 'AI W PRAKTYCE'), true);
  }
  pass('Test 1: Plan AI wykonuje się bezpośrednio bez dodatkowego „Zastosuj”');

  // === Test 2: Kliknięcie poza panelem / rerendery Reacta nie cofają efektu ===
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      api.forceRerender();
      await sleep(10);
    });
  }
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'executed');
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(v.layers.some((l) => l.type === 'text'), true);
  }
  pass('Test 2: Kliknięcie poza panelem / rerendery Reacta zachowują rezultat');

  // === Test 3: Zamknięcie lub przełączenie panelu AI (leftModule -> text / presets) nie cofa zmian ===
  await act(async () => {
    api.setLeftModule('text');
    await sleep(15);
    api.setLeftModule('presets');
    await sleep(15);
  });
  {
    const v = api.getView();
    assert.equal(v.leftModule, 'presets');
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.layers.some((l) => l.type === 'text'), true);
  }
  await act(async () => {
    api.setLeftModule('andy-ai');
  });
  pass('Test 3: Zamknięcie / przełączenie panelu AI (np. kliknięcie tekstu) nie cofa zmian');

  // === Test 4: 6-krokowy plan tworzy 6 wpisów w historii Undo + pominięty BiRefNet tworzy 5 ===
  {
    const v = api.getView();
    assert.equal(v.history.length, 7);
    assert.equal(v.historyIndex, 6);
    for (let i = 1; i <= 6; i += 1) {
      assert.equal(v.history[i].aiStepMeta?.source, 'andy-ai-plan');
      assert.equal(v.history[i].aiStepMeta?.planId, ytPlan1.plan_id);
      assert.equal(v.history[i].aiStepMeta?.stepIndex, i - 1);
    }
    assert.equal(v.lastAiPlanUndoInfo.canUndoPlan, true);
    assert.equal(v.lastAiPlanUndoInfo.contiguousStepsCount, 6);
  }
  pass('Test 4: 6-krokowy plan tworzy dokładnie 6 oznaczonych wpisów w historii Undo');

  // === Test 5: Pierwsze Ctrl+Z cofa wyłącznie dodany napis (krok 6) ===
  await act(async () => {
    assert.equal(api.undo(), true);
    await sleep(10);
  });
  {
    const v = api.getView();
    assert.equal(v.historyIndex, 5);
    assert.equal(v.layers.some((l) => l.type === 'text'), false, 'Krok 6 (napis) cofnięty');
    assert.notEqual(v.lightroom.shadows, DEFAULT_LIGHTROOM.shadows, 'Krok 5 (światło) zachowany');
    assert.equal(v.background.mode, 'gradient', 'Krok 3 (tło) zachowany');
    assert.equal(hasSubjectMaskOnLayers(v.layers), true, 'Krok 2 (maska) zachowany');
    assert.equal(v.activeTemplateId, 'yt-thumb', 'Krok 1 (format) zachowany');
  }
  pass('Test 5: Pierwsze Ctrl+Z cofa wyłącznie dodany napis (krok 6)');

  // === Test 6: Kolejne Ctrl+Z cofają korekcje -> kadrowanie -> tło -> maskę -> format aż do stanu bazowego ===
  const expectedToolsRemoved = [
    'apply_adjustments',
    'crop_and_framing',
    'background_replace',
    'birefnet_segmentation',
    'templates_and_presets',
  ];
  for (let i = 0; i < expectedToolsRemoved.length; i += 1) {
    const idxBefore = api.getView().historyIndex;
    assert.equal(api.getView().history[idxBefore].aiStepMeta?.tool, expectedToolsRemoved[i]);
    await act(async () => {
      assert.equal(api.undo(), true);
    });
  }
  {
    const v = api.getView();
    assert.equal(v.historyIndex, 0);
    assert.equal(v.activeTemplateId, 'original');
    assert.equal(v.canvasWidth, 960);
    assert.equal(v.canvasHeight, 1200);
    assert.equal(hasSubjectMaskOnLayers(v.layers), false);
    assert.equal(v.background.mode, 'photo');
  }
  pass('Test 6: Kolejne Ctrl+Z cofają wszystkie etapy po kolei aż do stanu wyjściowego');

  // === Test 7: Ctrl+Y przywraca poszczególne etapy w odwrotnej kolejności ===
  for (let r = 1; r <= 6; r += 1) {
    await act(async () => {
      assert.equal(api.redo(), true);
    });
    assert.equal(api.getView().historyIndex, r);
  }
  {
    const v = api.getView();
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(v.layers.some((l) => l.type === 'text'), true);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
  }
  pass('Test 7: Ctrl+Y przywraca wszystkie 6 etapów w dokładnej kolejności');

  // === Test 8: Kolejne polecenie AI nie cofa poprzedniego planu ===
  await act(async () => {
    await api.clearForNewCommand();
    await api.applyDeterministicAdjustment(0.4);
    await sleep(35);
  });
  {
    const v = api.getView();
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(v.layers.some((l) => l.type === 'text'), true);
    assert.equal(v.lightroom.exposure, 0.4);
    assert.equal(v.historyIndex, 7);
  }
  pass('Test 8: Rozpoczęcie kolejnego polecenia AI nie cofa pracy poprzedniego planu');

  // === Test 9: Edycje ręczne po AI działają normalnie i bezpiecznie blokują „Cofnij cały plan AI” ===
  await act(async () => {
    api.switchProject({
      projectId: 'proj-manual-guard',
      photo: makeMainPhoto('photo-guard', 'Manual Guard Test', '/assets/portrait_guard.jpg'),
    });
    await sleep(10);
  });
  await act(async () => {
    await api.executeCreativePlan(makeYtPlan('react-fix01-9-guard'));
    await sleep(30);
    await api.applyManualAdjustment(0.6);
    await sleep(20);
  });
  {
    const v = api.getView();
    assert.equal(v.lastAiPlanUndoInfo.canUndoPlan, false, 'Późniejsza zmiana ręczna musi blokować grupowe cofnięcie całego planu');
    assert.ok(v.lastAiPlanUndoInfo.blockedReason);
    assert.equal(api.undoEntireAiPlan(), false, 'Wywołanie undoEntireAiPlan po zmianie ręcznej musi zostać bezpiecznie odrzucone');
    assert.equal(api.getView().lightroom.exposure, 0.6, 'Zmiana ręczna pozostała nienaruszona');
  }
  // Undo the manual edit, then test that whole-plan undo works when no later edits sit above it!
  await act(async () => {
    assert.equal(api.undo(), true);
  });
  assert.equal(api.getView().lastAiPlanUndoInfo.canUndoPlan, true);
  await act(async () => {
    assert.equal(api.undoEntireAiPlan(), true);
    await sleep(20);
  });
  assert.equal(api.getView().historyIndex, 0);
  assert.equal(api.getView().activeTemplateId, 'original');
  pass('Test 9: Edycje ręczne po AI działają i bezpiecznie chronią przed nadpisaniem przy „Cofnij cały plan AI”');

  // === Test 10: Błąd w trakcie planu (krok 2 BiRefNet) zachowuje krok 1 (format) i cofa tylko błędny krok ===
  await act(async () => {
    api.switchProject({
      projectId: 'proj-err-react',
      photo: makeMainPhoto('photo-err', 'Błąd w kroku 2', '/assets/portrait_err.jpg'),
    });
    api.setSegmentationBehavior({ fail: true, delayMs: 0 });
    await sleep(10);
  });
  await act(async () => {
    await api.executeCreativePlan(makeYtPlan('react-fix01-10-fail'));
    await sleep(40);
  });
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'error');
    assert.equal(v.lastReport?.report.status, 'failed');
    assert.equal(v.lastReport?.report.undoStepsCreated, 1);
    assert.equal(v.lastReport?.report.rollbackPerformed, true);
    assert.equal(v.activeTemplateId, 'yt-thumb', 'Ukończony krok 1 (format 1280×720) został zachowany');
    assert.equal(hasSubjectMaskOnLayers(v.layers), false, 'Błędny krok 2 nie zostawił pół-maski');
    assert.equal(v.history.length, 2);
    assert.equal(v.historyIndex, 1);
  }
  api.setSegmentationBehavior({ fail: false, delayMs: 0 });
  pass('Test 10: Błąd w trakcie planu zachowuje ukończone wcześniejsze etapy i cofa tylko nieudany krok');

  // === Test 11: Anulowanie w trakcie planu (AbortSignal) + przełączenie panelu podczas wykonywania ===
  await act(async () => {
    api.switchProject({
      projectId: 'proj-abort-react',
      photo: makeMainPhoto('photo-abort', 'Abort w kroku 2', '/assets/portrait_abort.jpg'),
    });
    api.setSegmentationBehavior({ delayMs: 90, fail: false });
    api.resetSavedProjectsCounter();
    await sleep(10);
  });
  await act(async () => {
    const execPromise = api.executeCreativePlan(makeYtPlan('react-fix01-11-abort'));
    // Switch leftModule mid-execution -> MUST NOT cancel execution!
    setTimeout(() => {
      api.setLeftModule('presets');
    }, 10);
    // Explicitly check autosave blocked while executing-plan & abort at 35ms (after step 0 committed, during step 1 BiRefNet)
    setTimeout(() => {
      api.triggerManualAutoSaveTick();
      assert.equal(api.getView().autoSaveCount, 0, 'Autozapis zablokowany w trakcie niepełnej segmentacji!');
      api.cancelAndy();
    }, 35);
    await execPromise;
    await sleep(45);
  });
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'cancelled');
    assert.equal(v.lastReport?.report.status, 'cancelled');
    assert.equal(v.lastReport?.report.undoStepsCreated, 1);
    assert.equal(v.activeTemplateId, 'yt-thumb', 'Krok 1 wykonany przed przerwaniem został zachowany');
    assert.equal(hasSubjectMaskOnLayers(v.layers), false, 'Przerwany krok 2 wycofany bez niekompletnej maski');
    assert.equal(v.autoSaveCount, 1, 'Autozapis wykonał się dopiero po czystym zatrzymaniu');
  }
  api.setSegmentationBehavior({ delayMs: 0, fail: false });
  pass('Test 11: Anulowanie (AbortSignal) zachowuje ukończone kroki, przełączenie panelu w trakcie nie przerywa planu');

  // === Test 12: Autozapis i ponowne otwarcie projektu wiernie przywraca zapisany stan ===
  await act(async () => {
    api.switchProject({
      projectId: 'proj-autosave-fix01',
      photo: makeMainPhoto('photo-as', 'Autozapis FIX-01', '/assets/portrait_as.jpg'),
    });
    api.resetSavedProjectsCounter();
    await sleep(10);
  });
  await act(async () => {
    await api.executeCreativePlan(makeYtPlan('react-fix01-12-autosave'));
    await sleep(50);
  });
  const savedSnap = api.getView().savedProjects[0];
  assert.ok(savedSnap);
  assert.equal(api.getView().autoSaveCount, 1, 'Autozapis uruchamia się raz po spójnym zakończeniu planu');
  await act(async () => {
    api.switchProject({
      projectId: 'proj-other',
      photo: makeMainPhoto('photo-other', 'Inny projekt', '/assets/other.jpg'),
    });
    await sleep(10);
    api.openRecentProject(savedSnap);
    await sleep(15);
  });
  {
    const v = api.getView();
    assert.equal(v.activeProjectId, 'proj-autosave-fix01');
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.mode, 'gradient');
    assert.equal(v.layers.some((l) => l.type === 'text' && l.text === 'AI W PRAKTYCE'), true);
  }
  pass('Test 12: Autozapis nie zapisuje stanów pośrednich i wiernie przywraca projekt po ponownym otwarciu');

  // === Test 13: Porównanie Przed/Po działa niezależnie i nie modyfikuje historii Undo ===
  {
    const histLenBefore = api.getView().history.length;
    const histIdxBefore = api.getView().historyIndex;
    await act(async () => {
      api.toggleBeforeAfter();
    });
    assert.equal(api.getView().beforeAfter.enabled, true);
    assert.equal(api.getView().history.length, histLenBefore);
    assert.equal(api.getView().historyIndex, histIdxBefore);
    await act(async () => {
      api.toggleBeforeAfter();
    });
    assert.equal(api.getView().beforeAfter.enabled, false);
    assert.equal(api.getView().history.length, histLenBefore);
    assert.equal(api.getView().historyIndex, histIdxBefore);
  }
  pass('Test 13: Porównanie Przed/Po działa niezależnie i nie tworzy wpisów w historii Undo');

  // === Test 14: Strukturalne klonowanie współdzieli ciężkie stringi imageSrc/maskSrc + brak modyfikacji oryginału ===
  await act(async () => {
    api.switchProject({
      projectId: 'proj-mem-test',
      photo: makeMainPhoto('photo-mem', 'Memory Test', '/assets/original_immutable_hi_res.jpg'),
    });
    await sleep(10);
  });
  await act(async () => {
    await api.executeCreativePlan(makeYtPlan('react-fix01-14-mem'));
    await sleep(40);
  });
  {
    const v = api.getView();
    assert.equal(v.activePhoto.src, '/assets/original_immutable_hi_res.jpg');
    assert.equal(v.history.length, 7);
    const step0Photo = v.history[0].layers.find((l): l is PhotoLayer => l.type === 'photo')!;
    const step6Photo = v.history[6].layers.find((l): l is PhotoLayer => l.type === 'photo')!;
    const step2Photo = v.history[2].layers.find((l): l is PhotoLayer => l.type === 'photo')!;
    assert.equal(step0Photo.imageSrc, v.activePhoto.src);
    assert.equal(step6Photo.imageSrc, step0Photo.imageSrc);
    // Verify structural sharing of maskSrc from step 2 through step 6
    assert.ok(step2Photo.maskSrc);
    assert.equal(step6Photo.maskSrc, step2Photo.maskSrc);
  }
  pass('Test 14: Wydajność pamięciowa klonowania strukturalnego i nienaruszalność źródłowej fotografii');

  await act(async () => {
    root.unmount();
  });

  console.log(`\nALL ${passed}/14 LUMINA-ANDY-04-FIX-01 REAL REACT ACCEPTANCE TESTS PASSED!`);
}

runReactIntegrationTests().catch((err) => {
  console.error('REACT INTEGRATION TEST FAILED:', err);
  process.exit(1);
});
