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
  return JSON.parse(JSON.stringify(s)) as EditorSnapshot;
}

interface HarnessSnapshotView {
  activeProjectId: string;
  activePhoto: SamplePhoto;
  activeTemplateId: string;
  canvasWidth: number;
  canvasHeight: number;
  leftModule: LeftModuleId;
  andyPhase: AndyWorkflowPhase;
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
  executeCreativePreview: (plan: CreativeExecutionPlan) => Promise<void>;
  commitCreativePreview: () => Promise<void>;
  discardCreativePlan: () => Promise<void>;
  clearForNewCommand: () => Promise<void>;
  cancelAndy: () => void;
  undo: () => boolean;
  redo: () => boolean;
  switchProject: (opts: {
    projectId: string;
    photo: SamplePhoto;
    lightroom?: Partial<LightroomSettings>;
    background?: Partial<BackgroundSettings>;
  }) => void;
  openRecentProject: (project: RecentProject) => void;
  triggerManualAutoSaveTick: () => void;
  applyDeterministicAdjustment: (exposure: number) => Promise<void>;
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
  const [, setBeforeAfter] = useState<BeforeAfterState>({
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
    async (_target: PhotoLayer) => ({
      maskDataUrl: 'data:image/png;base64,BIREFNET_HARNESS_MASK_V1',
      backend: 'webgpu' as const,
      summary: 'Wygenerowano niedestrukcyjną maskę BiRefNet (React Harness).',
    }),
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
    andyCreativePreviewRef,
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

  // Mirror App.tsx panel-close cleanup effect
  const handleCancelAndy = useCallback(() => {
    if (isCommitInFlight()) return;
    andyExpectedStateRef.current = null;
    cancelCreativeTransaction();
    andyPhaseRef.current = 'cancelled';
    setAndyPhase('cancelled');
  }, [cancelCreativeTransaction, isCommitInFlight]);

  useEffect(() => {
    if (leftModule !== 'andy-ai') {
      if (
        !isCommitInFlight() &&
        andyCreativePreviewRef.current?.status !== 'COMMITTED' &&
        (andyPhaseRef.current === 'queued' ||
          andyPhaseRef.current === 'processing' ||
          andyPhaseRef.current === 'plan-ready' ||
          andyPhaseRef.current === 'executing-plan' ||
          andyPhaseRef.current === 'awaiting-approval')
      ) {
        handleCancelAndy();
      }
    }
  }, [leftModule, handleCancelAndy, isCommitInFlight, andyCreativePreviewRef]);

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
    diagnostics: creativeTx.andyCreativeTransactionDiag,
    auditLog,
    savedProjects: savedProjectsRef.current,
    autoSaveCount: autoSaveCountRef.current,
    toasts,
  };

  const apiRef = useRef<HarnessApi | null>(null);
  apiRef.current = {
    getView: () => latestViewRef.current!,
    setLeftModule: (m) => setLeftModule(m),
    forceRerender: () => setRenderTick((t) => t + 1),
    executeCreativePreview: async (plan) => {
      await creativeTx.clearForNewCommand();
      andyExpectedStateRef.current = {
        projectId: runtimeSnapshotRef.current.activeProjectId,
        stateRevision: runtimeSnapshotRef.current.stateRevision,
        historyIndex: runtimeSnapshotRef.current.historyIndex,
      };
      creativeTx.setAndyCreativePlan(plan);
      await creativeTx.handleExecuteCreativePreview(plan, {
        contextBuildMs: 3,
        qwenInferenceMs: 1200,
        qwenCallCount: 1,
        qwenDeviceUsed: 'ollama:cuda',
      });
    },
    commitCreativePreview: () => creativeTx.handleCommitCreativePreview(),
    discardCreativePlan: () => creativeTx.handleDiscardCreativePlan(),
    clearForNewCommand: () => creativeTx.clearForNewCommand(),
    cancelAndy: handleCancelAndy,
    undo: () => handleUndo(),
    redo: () => handleRedo(),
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
      executeCreativePreview: (p) => apiRef.current!.executeCreativePreview(p),
      commitCreativePreview: () => apiRef.current!.commitCreativePreview(),
      discardCreativePlan: () => apiRef.current!.discardCreativePlan(),
      clearForNewCommand: () => apiRef.current!.clearForNewCommand(),
      cancelAndy: () => apiRef.current!.cancelAndy(),
      undo: () => apiRef.current!.undo(),
      redo: () => apiRef.current!.redo(),
      switchProject: (o) => apiRef.current!.switchProject(o),
      openRecentProject: (p) => apiRef.current!.openRecentProject(p),
      triggerManualAutoSaveTick: () => apiRef.current!.triggerManualAutoSaveTick(),
      applyDeterministicAdjustment: (e) => apiRef.current!.applyDeterministicAdjustment(e),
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

  const makeBluePlan = (reqId: string, color = '#1D4ED8', hasMask = false) =>
    buildCreativeExecutionPlan({
      requestId: reqId,
      goal: 'Zamień tło na niebieskie i dopasuj oświetlenie postaci',
      backgroundSpec: {
        mode: 'solid',
        solidColor: color,
        labelPl: `kolor (${color})`,
      },
      currentLightroom: api.getView().lightroom,
      hasExistingMask: hasMask,
      plannerSource: 'qwen-assisted',
    });

  // === Scenariusz 1: Wykonanie planu wieloetapowego i poprawny podgląd ===
  await act(async () => {
    await api.executeCreativePreview(makeBluePlan('react-req-1'));
  });
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'awaiting-approval');
    assert.ok(v.previewSession);
    assert.equal(v.previewSession.status, 'PREVIEW_READY');
    assert.ok(v.previewSession.postPreviewSnapshot);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.mode, 'solid');
    assert.equal(v.background.solidColor, '#1D4ED8');
    assert.notEqual(v.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal(v.history.length, 1);
    assert.equal(v.historyIndex, 0);
    assert.equal(v.previewSession.report.undoStepCreated, false);
  }
  pass('Scenariusz 1: wykonanie planu wieloetapowego ustawia PREVIEW_READY i zamraża postPreviewSnapshot bez zmiany historii');

  // === Scenariusz 2: Zatwierdzenie rezultatu i brak powrotu po kolejnych rerenderach Reacta ===
  const stateRevBeforeCommit = api.getView().stateRevision;
  await act(async () => {
    await api.commitCreativePreview();
  });
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      api.forceRerender();
      await sleep(15);
    });
  }
  {
    const v = api.getView();
    assert.equal(v.previewSession, null, 'Aktywna sesja podglądu zostaje zamknięta po commitcie');
    assert.ok(v.lastReport, 'Raport wykonania jest zachowany niezależnie od aktywnej sesji');
    assert.equal(v.lastReport.diagnostics.status, 'COMMITTED');
    assert.equal(v.history.length, 2);
    assert.equal(v.historyIndex, 1);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.mode, 'solid');
    assert.equal(v.background.solidColor, '#1D4ED8');
    assert.notEqual(v.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal(hasSubjectMaskOnLayers(v.runtime.layers), true);
    assert.equal(v.runtime.background.solidColor, '#1D4ED8');
    assert.equal(v.runtime.historyIndex, 1);
  }
  pass('Scenariusz 2: zatwierdzenie zachowuje postPreviewSnapshot po kolejnych rerenderach Reacta');

  // === Scenariusz 3: Brak automatycznego STALE_STATE rollback przy własnej zmianie stateRevision i historyIndex ===
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'executed', 'Phase musi pozostać executed (NIE stale!)');
    assert.equal(v.lastReport?.diagnostics.staleReason, null);
    assert.equal(v.lastReport?.diagnostics.rollbackSource, null);
    assert.equal(v.lastReport?.diagnostics.stateRevisionBefore, stateRevBeforeCommit);
    assert.equal(v.lastReport?.diagnostics.stateRevisionAfter, stateRevBeforeCommit + 1);
    assert.equal(v.lastReport?.diagnostics.historyIndexBefore, 0);
    assert.equal(v.lastReport?.diagnostics.historyIndexAfter, 1);
  }
  pass('Scenariusz 3: brak automatycznego STALE_STATE rollback przy własnej zmianie stateRevision i historyIndex');

  // === Scenariusz 4: Rozpoczęcie kolejnego polecenia po zatwierdzeniu nie cofa zmian ===
  await act(async () => {
    await api.clearForNewCommand();
    await api.applyDeterministicAdjustment(0.35);
    await sleep(35);
  });
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'executed');
    assert.equal(hasSubjectMaskOnLayers(v.layers), true, 'Maska z planu nie może zniknąć');
    assert.equal(v.background.solidColor, '#1D4ED8', 'Tło z planu nie może zniknąć');
    assert.equal(v.lightroom.exposure, 0.35);
    assert.equal(v.history.length, 3);
    assert.equal(v.historyIndex, 2);
  }
  pass('Scenariusz 4: kolejne polecenie po zatwierdzeniu nie cofa wcześniej zatwierdzonych zmian planu');

  // Cofnij deterministyczną korekcję, żeby mieć czysty stan tuż po planie (historyIdx=1)
  await act(async () => {
    assert.equal(api.undo(), true);
  });
  assert.equal(api.getView().historyIndex, 1);
  assert.equal(api.getView().background.solidColor, '#1D4ED8');

  // === Scenariusz 5: Zamknięcie / zmiana panelu Andy AI po zatwierdzeniu nie cofa zmian ===
  await act(async () => {
    api.setLeftModule('presets');
    await sleep(20);
  });
  {
    const v = api.getView();
    assert.equal(v.leftModule, 'presets');
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.solidColor, '#1D4ED8');
    assert.notEqual(v.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
  }
  await act(async () => {
    api.setLeftModule('andy-ai');
    await sleep(10);
  });
  pass('Scenariusz 5: zamknięcie/przełączenie panelu Andy AI po zatwierdzeniu nie cofa zmian');

  // === Scenariusz 6: Pojedyncze Undo przywraca dokładny prePreviewSnapshot ===
  await act(async () => {
    assert.equal(api.undo(), true);
    await sleep(10);
  });
  {
    const v = api.getView();
    assert.equal(v.historyIndex, 0);
    assert.equal(hasSubjectMaskOnLayers(v.layers), false);
    assert.equal(v.background.mode, 'photo');
    assert.equal(v.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
    assert.equal(v.runtime.background.mode, 'photo');
  }
  pass('Scenariusz 6: pojedyncze Undo przywraca dokładny prePreviewSnapshot');

  // === Scenariusz 7: Pojedyncze Redo przywraca dokładny postPreviewSnapshot ===
  await act(async () => {
    assert.equal(api.redo(), true);
    await sleep(10);
  });
  {
    const v = api.getView();
    assert.equal(v.historyIndex, 1);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.mode, 'solid');
    assert.equal(v.background.solidColor, '#1D4ED8');
    assert.notEqual(v.lightroom.shadows, DEFAULT_LIGHTROOM.shadows);
  }
  pass('Scenariusz 7: pojedyncze Redo przywraca dokładny postPreviewSnapshot');

  // === Scenariusz 8: Ochrona przed podwójnym kliknięciem „Zastosuj” ===
  await act(async () => {
    await api.executeCreativePreview(makeBluePlan('react-req-8-double', '#0EA5E9', true));
  });
  const historyIdxBeforeDoubleCommit = api.getView().historyIndex;
  await act(async () => {
    await Promise.all([api.commitCreativePreview(), api.commitCreativePreview()]);
    await api.commitCreativePreview();
    await sleep(20);
  });
  {
    const v = api.getView();
    assert.equal(
      v.historyIndex,
      historyIdxBeforeDoubleCommit + 1,
      'Podwójne kliknięcie może przesunąć historyIndex dokładnie o 1'
    );
    assert.equal(
      v.history.length,
      historyIdxBeforeDoubleCommit + 2,
      'Podwójne kliknięcie nie może dodać 2 kroków historii'
    );
    assert.equal(v.background.solidColor, '#0EA5E9');
    assert.equal(v.andyPhase, 'executed');
  }
  pass('Scenariusz 8: ochrona przed podwójnym kliknięciem „Zastosuj” tworzy dokładnie 1 krok Undo');

  // === Scenariusz 9: Odrzucenie niezatwierdzonego podglądu przywraca prePreviewSnapshot bez zmiany historii ===
  const historyBeforeDiscard = api.getView().history.length;
  const colorBeforeDiscard = api.getView().background.solidColor;
  await act(async () => {
    await api.executeCreativePreview(makeBluePlan('react-req-9-discard', '#DC2626', true));
  });
  assert.equal(api.getView().background.solidColor, '#DC2626');
  await act(async () => {
    await api.discardCreativePlan();
    await sleep(15);
  });
  {
    const v = api.getView();
    assert.equal(v.previewSession, null);
    assert.equal(v.background.solidColor, colorBeforeDiscard);
    assert.equal(v.history.length, historyBeforeDiscard);
  }
  pass('Scenariusz 9: odrzucenie niezatwierdzonego podglądu przywraca dokładny prePreviewSnapshot bez zmiany historii');

  // === Scenariusz 10: Przełączenie projektu w trakcie podglądu nie nadpisuje nowego projektu starym snapshotem ===
  await act(async () => {
    await api.executeCreativePreview(makeBluePlan('react-req-10-stale-switch', '#7C3AED', true));
  });
  assert.equal(api.getView().previewSession?.status, 'PREVIEW_READY');
  await act(async () => {
    api.switchProject({
      projectId: 'proj-B',
      photo: makeMainPhoto('photo-B', 'Projekt B', '/assets/portrait_b.jpg'),
      lightroom: { exposure: 1.25 },
      background: { mode: 'gradient', solidColor: '#111827' },
    });
    await sleep(20);
  });
  {
    const v = api.getView();
    assert.equal(v.activeProjectId, 'proj-B');
    assert.equal(v.activePhoto.id, 'photo-B');
    assert.equal(v.lightroom.exposure, 1.25);
    assert.equal(v.background.mode, 'gradient');
    assert.equal(v.previewSession, null);
    assert.equal(v.diagnostics?.status, 'DISCARDED');
    assert.equal(v.diagnostics?.staleReason, 'project_changed');
  }
  pass('Scenariusz 10: przełączenie projektu w trakcie podglądu nie nadpisuje nowego projektu starym prePreviewSnapshotem');

  // === Scenariusz 11: Brak autozapisu niezakończonego podglądu; autozapis dopiero po COMMITTED ===
  await act(async () => {
    api.resetSavedProjectsCounter();
    await api.executeCreativePreview(makeBluePlan('react-req-11-autosave', '#1D4ED8', false));
    api.triggerManualAutoSaveTick();
    await sleep(60);
  });
  assert.equal(
    api.getView().autoSaveCount,
    0,
    'Podgląd roboczy (PREVIEW_READY) nie może zostać autozapisany!'
  );
  await act(async () => {
    await api.commitCreativePreview();
    await sleep(60);
  });
  {
    const v = api.getView();
    assert.equal(v.autoSaveCount, 1, 'Autozapis musi zapisać dokładnie zatwierdzony stan COMMITTED');
    assert.equal(v.savedProjects.length, 1);
    assert.equal(v.savedProjects[0].id, 'proj-B');
    assert.equal(v.savedProjects[0].background.solidColor, '#1D4ED8');
    assert.equal(hasSubjectMaskOnLayers(v.savedProjects[0].layers), true);
  }
  pass('Scenariusz 11: brak autozapisu podglądu roboczego; autozapis uruchamia się dopiero po COMMITTED');

  // === Scenariusz 12: Ponowne otwarcie zapisanego projektu wiernie przywraca maskę, tło i korekcje ===
  const savedProjectToReopen = api.getView().savedProjects[0];
  await act(async () => {
    api.switchProject({
      projectId: 'proj-temp',
      photo: makeMainPhoto('photo-temp', 'Tymczasowy', '/assets/temp.jpg'),
    });
    await sleep(10);
  });
  assert.equal(api.getView().activeProjectId, 'proj-temp');
  await act(async () => {
    api.openRecentProject(savedProjectToReopen);
    await sleep(20);
  });
  {
    const v = api.getView();
    assert.equal(v.activeProjectId, savedProjectToReopen.id);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.mode, 'solid');
    assert.equal(v.background.solidColor, '#1D4ED8');
    assert.equal(v.lightroom.shadows, savedProjectToReopen.lightroom.shadows);
  }
  pass('Scenariusz 12: ponowne otwarcie zapisanego projektu przywraca maskę, tło i korekcje');

  // === Scenariusz 13: LUMINA-ANDY-04 — Pełny 6-krokowy plan YouTube (1280×720) + edytowalne warstwy + 1× Undo/Redo ===
  await act(async () => {
    api.switchProject({
      projectId: 'proj-yt-react',
      photo: makeMainPhoto('photo-yt', 'Portret YouTube', '/assets/portrait_yt.jpg'),
    });
    await sleep(15);
  });
  const ytPlan = buildCreativeExecutionPlan({
    requestId: 'react-req-13-yt',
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
    hasExistingMask: false,
    plannerSource: 'ai-planner',
    intentKind: 'youtube-thumbnail',
    landmarks: DEFAULT_FACE_LANDMARKS,
    requestedText: 'AI W PRAKTYCE',
    requestedSubjectSide: 'left',
    requestedTextSide: 'right',
  });
  assert.equal(ytPlan.steps.length, 6);

  await act(async () => {
    await api.executeCreativePreview(ytPlan);
  });
  {
    const v = api.getView();
    assert.equal(v.andyPhase, 'awaiting-approval');
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(v.canvasWidth, 1280);
    assert.equal(v.canvasHeight, 720);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
    assert.equal(v.background.mode, 'gradient');
    const photoL = v.layers.find((l): l is PhotoLayer => l.type === 'photo');
    const textL = v.layers.find((l): l is TextLayer => l.type === 'text');
    assert.ok(photoL && photoL.x < 640);
    assert.ok(textL && textL.text === 'AI W PRAKTYCE' && textL.x > 640);
    assert.equal(v.history.length, 1);
  }

  await act(async () => {
    await api.commitCreativePreview();
    api.setLeftModule('text');
    await sleep(20);
  });
  {
    const v = api.getView();
    assert.equal(v.leftModule, 'text');
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(v.canvasWidth, 1280);
    assert.equal(v.canvasHeight, 720);
    assert.equal(v.layers.some((l) => l.type === 'text'), true);
    assert.equal(v.history.length, 2);
    assert.equal(v.historyIndex, 1);
  }

  await act(async () => {
    assert.equal(api.undo(), true);
    await sleep(10);
  });
  {
    const v = api.getView();
    assert.equal(v.historyIndex, 0);
    assert.equal(v.activeTemplateId, 'original');
    assert.equal(v.canvasWidth, 960);
    assert.equal(v.canvasHeight, 1200);
    assert.equal(v.layers.some((l) => l.type === 'text'), false);
    assert.equal(hasSubjectMaskOnLayers(v.layers), false);
    assert.equal(v.background.mode, 'photo');
  }

  await act(async () => {
    assert.equal(api.redo(), true);
    await sleep(10);
  });
  {
    const v = api.getView();
    assert.equal(v.historyIndex, 1);
    assert.equal(v.activeTemplateId, 'yt-thumb');
    assert.equal(v.canvasWidth, 1280);
    assert.equal(v.canvasHeight, 720);
    assert.equal(v.layers.some((l) => l.type === 'text'), true);
    assert.equal(hasSubjectMaskOnLayers(v.layers), true);
  }
  pass('Scenariusz 13: LUMINA-ANDY-04 pełny 6-krokowy plan YouTube, edytowalne warstwy i 1× Undo/Redo');

  await act(async () => {
    root.unmount();
  });

  console.log(`\nALL ${passed}/13 REAL REACT INTEGRATION TESTS PASSED!`);
}

runReactIntegrationTests().catch((err) => {
  console.error('REACT INTEGRATION TEST FAILED:', err);
  process.exit(1);
});
