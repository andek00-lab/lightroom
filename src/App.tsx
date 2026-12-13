import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AdjustmentBrushSettings,
  AdjustmentMask,
  AdjustmentMaskSource,
  AdjustmentMaskValues,
  BackgroundSettings,
  BeforeAfterState,
  BrandKitData,
  BrandLogoItem,
  CanvasGuide,
  CanvasTemplate,
  ColorHintPin,
  CustomCompositionTemplate,
  CustomGradient,
  DenoiseMode,
  EditorLayer,
  EditorPreferences,
  EditorSnapshot,
  ElementLayer,
  FaceLandmarks,
  FaceRetouchSettings,
  HistogramData,
  LayerGroup,
  LeftModuleId,
  LightroomSettings,
  MaskBrushSettings,
  PhotoLayer,
  RecentProject,
  RestorationToolMode,
  RightTabId,
  SamplePhoto,
  StudioLight,
  TextLayer,
  TextTemplate,
  ToneCurvePoint,
} from './types/editor';
import {
  BUILTIN_TEXT_TEMPLATES,
  CANVAS_TEMPLATES,
  CanvaElementCatalogItem,
  createDefaultAdjustmentMask,
  createDefaultStudioLight,
  DEFAULT_ADJUSTMENT_MASK_VALUES,
  DEFAULT_BACKGROUND,
  DEFAULT_BRAND_KIT,
  DEFAULT_FACE_LANDMARKS,
  DEFAULT_LIGHTROOM,
  DEFAULT_RETOUCH,
  SAMPLE_PHOTOS,
  STUDIO_LIGHT_PRESETS,
  StudioLightPreset,
} from './data/presets';
import {
  buildProcessedPhotoCanvas,
  renderCompositionToCanvas,
} from './engine/canvasRenderer';
import { computeHistogram } from './engine/imageProcessing';
import { createInitialMaskDataUrl, invertMaskDataUrl } from './engine/layerMask';
import {
  applyStudioRelightToCanvas,
  hasCanvasAlphaTransparency,
} from './engine/studioRelight';
import {
  BgRemovalProgress,
  loadImageElement,
} from './engine/backgroundRemoval';
import {
  createCanvasThumbnail,
  deleteRecentProjectFromDb,
  loadRecentProjects,
  saveRecentProjectToDb,
} from './engine/projectStorage';
import { TopBar } from './components/TopBar';
import { LeftSidebar } from './components/LeftSidebar';
import { InteractiveCanvas } from './components/InteractiveCanvas';
import { RightInspector } from './components/RightInspector';
import { Filmstrip } from './components/Filmstrip';
import { ExportModal } from './components/ExportModal';
import { GrabCutModal } from './components/GrabCutModal';
import { YuNetCropModal } from './components/YuNetCropModal';
import { BiRefNetCompareModal } from './components/BiRefNetCompareModal';
import { detectFacesYuNet, YUNET_CROP_ASPECTS } from './engine/yunetFaceDetection';
import {
  createFacePersonFromYuNet,
  renderAnatomicalMaskPreviewCanvas,
} from './engine/faceMeshEngine';
import {
  createEmptyAdjustmentBrushDataUrl,
  generateAutoAdjustmentMaskDataUrl,
  renderAdjustmentMaskRubylithCanvas,
} from './engine/adjustmentMasks';
import {
  colorizeArchivalPhoto,
  detectScratchesAndDustMask,
  inpaintImageRegion,
  sharpenOldPhoto,
  upscaleImageLocal,
} from './engine/restorationEngine';
import { canvasToUint8Array, createZipBlob } from './engine/zipArchive';
import {
  DenoiseProgress,
  computeAndCacheDenoise,
  getCachedDenoise,
  releaseAiDenoiseWorker,
  releaseAllDenoiseCache,
} from './engine/denoiseEngine';

import { CharacterReferenceImage } from './components/CreateAiPanel';
import {
  DEFAULT_MCP_BRIDGE_SETTINGS,
  McpAuditEntry,
  McpBridgeSettings,
  McpDiagnosticsResult,
  McpManagedServerStatus,
  McpPendingApproval,
  McpTransportMode,
} from './shared/mcpContract';
import {
  CommandExecutionError,
  ExpectedProjectStateGuard,
  LuminaCommandEngine,
} from './engine/commandEngine';
import {
  getDesktopMcpApi,
  McpBridgeClient,
  McpBridgeRuntimeStatus,
} from './engine/mcpBridgeClient';
import {
  AndyCompiledProposal,
  AndyDiagnosticReport,
  AndyStatusResponse,
  AndyWorkflowPhase,
  buildAndyInterpretAppContext,
  compileAndyProposal,
} from './shared/andyEngineContract';
import {
  AndyAssistantClient,
  AndyAssistantRequestError,
} from './engine/andyAssistantClient';
import {
  buildCreativeExecutionPlan,
  routePhotographyTask,
} from './shared/creativeAgentContract';
import { hasSubjectMaskOnLayers } from './engine/planExecutor';
import {
  CreativeRuntimeSnapshotState,
  useCreativeTransactionController,
} from './engine/useCreativeTransactionController';
import {
  cloneBackgroundSettings,
  cloneCanvasGuides,
  cloneEditorLayer,
  cloneEditorSnapshotStructural,
  cloneLayerGroups,
  cloneLightroomSettings,
  cloneRetouchSettings,
  MAX_EDITOR_HISTORY_STEPS,
} from './engine/snapshotClone';
import { AndyCreativePreviewUiData } from './components/AndyAssistantPanel';
import {
  AIProviderId,
  AIProviderTiming,
  AIProvidersStatusResponse,
} from './shared/aiProviderContract';
import {
  AIProviderClient,
  AIProviderClientError,
} from './engine/providers/aiProviderClient';
import {
  AIProviderRegistry,
  AIProviderRouter,
} from './engine/aiProviderRegistry';
import { ChatGPTSubscriptionProvider } from './engine/providers/chatgptSubscriptionProvider';
import { GeminiProvider } from './engine/providers/geminiProvider';
import { AndyLocalProvider } from './engine/providers/andyLocalProvider';
import { CreativePlanService } from './engine/creativePlanService';

const STORAGE_KEYS = {
  colors: 'lumina_custom_colors_v1',
  gradients: 'lumina_custom_gradients_v1',
  textTemplates: 'lumina_custom_text_templates_v1',
  favoriteTextTemplates: 'lumina_fav_text_templates_v1',
  favoriteElements: 'lumina_fav_elements_v1',
  preferences: 'lumina_editor_preferences_v1',
  aiCharacterRefs: 'photoclip_ai_character_refs_v1',
  aiCharacterName: 'photoclip_ai_character_name_v1',
  brandKit: 'photoclip_brand_kit_v1',
  customCompTemplates: 'photoclip_custom_comp_templates_v1',
  mcpSettings: 'photoclip_mcp_settings_v1',
};

const DEFAULT_PREFERENCES: EditorPreferences = {
  autoSaveRecent: true,
  snapToCenter: true,
  defaultExportFormat: 'png',
};

function readStorage<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function makeId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function cloneSnapshot(s: EditorSnapshot): EditorSnapshot {
  return cloneEditorSnapshotStructural(s);
}

export default function App() {
  // Navigation & UI state
  const [leftModule, setLeftModule] = useState<LeftModuleId>('presets');
  const [rightTab, setRightTab] = useState<RightTabId>('develop');
  const [showSafeZones, setShowSafeZones] = useState(false);
  const [showFaceGuides, setShowFaceGuides] = useState(false);
  const [bgEyedropperActive, setBgEyedropperActive] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [toast, setToast] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [busyProgress, setBusyProgress] = useState<BgRemovalProgress | null>(null);

  // Non-destructive Denoise state (Standard OpenCV + AI NAFNet)
  const [denoiseProcessing, setDenoiseProcessing] = useState(false);
  const [denoiseProgress, setDenoiseProgress] = useState<DenoiseProgress | null>(null);
  const [denoiseError, setDenoiseError] = useState<string | null>(null);
  const [denoiseCacheTick, setDenoiseCacheTick] = useState(0);
  const denoiseAbortRef = useRef<AbortController | null>(null);
  const denoiseDebounceRef = useRef<number | null>(null);
  const [requestedZoom, setRequestedZoom] = useState<{ mode: 'fit' | number; tick: number } | null>(null);
  const [currentZoomMode, setCurrentZoomMode] = useState<'fit' | number>('fit');

  // Photos Library (Import module) & Recent Projects (Ostatnie bottom bar)
  const [photos, setPhotos] = useState<SamplePhoto[]>(SAMPLE_PHOTOS);
  const [activePhotoId, setActivePhotoId] = useState<string>(SAMPLE_PHOTOS[0].id);
  const [recentProjects, setRecentProjects] = useState<RecentProject[]>([]);
  const [activeProjectId, setActiveProjectId] = useState<string>(() => makeId('proj'));
  const latestCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const autoSaveTimerRef = useRef<number | null>(null);

  // Canvas & Template state
  const [activeTemplateId, setActiveTemplateId] = useState<string>('original');
  const [canvasWidth, setCanvasWidth] = useState<number>(960);
  const [canvasHeight, setCanvasHeight] = useState<number>(1200);

  // Studio Editing State
  const [lightroom, setLightroom] = useState<LightroomSettings>(() =>
    JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM))
  );
  const [retouch, setRetouch] = useState<FaceRetouchSettings>(() => ({ ...DEFAULT_RETOUCH }));
  const [landmarks, setLandmarks] = useState<FaceLandmarks>(
    SAMPLE_PHOTOS[0].defaultFaceLandmarks ?? DEFAULT_FACE_LANDMARKS
  );
  const [background, setBackground] = useState<BackgroundSettings>(() => ({
    ...DEFAULT_BACKGROUND,
  }));
  const [layers, setLayers] = useState<EditorLayer[]>([]);
  const [layerGroups, setLayerGroups] = useState<LayerGroup[]>([]);
  const [guides, setGuides] = useState<CanvasGuide[]>([]);
  const [showGuides, setShowGuides] = useState<boolean>(true);
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null);
  const [selectedLightId, setSelectedLightId] = useState<string | null>(null);
  const [isDraggingRelight, setIsDraggingRelight] = useState(false);
  const basePhotoCacheRef = useRef<Map<string, { sig: string; canvas: HTMLCanvasElement }>>(new Map());
  const [maskBrush, setMaskBrush] = useState<MaskBrushSettings>({
    active: false,
    layerId: null,
    mode: 'hide',
    size: 48,
    hardness: 65,
    opacity: 100,
    showOverlay: false,
  });

  // Independent Adjustment Masks state
  const [selectedAdjMaskId, setSelectedAdjMaskId] = useState<string | null>(null);
  const [generatingAdjSource, setGeneratingAdjSource] = useState<AdjustmentMaskSource | null>(null);
  const [adjustmentBrush, setAdjustmentBrush] = useState<AdjustmentBrushSettings>({
    active: false,
    maskId: null,
    mode: 'paint',
    size: 54,
    hardness: 60,
    opacity: 100,
    showOverlay: false,
  });

  // Local Photo Restoration state
  const [restorationToolMode, setRestorationToolMode] = useState<RestorationToolMode>('scratch');
  const [restorationBrushActive, setRestorationBrushActive] = useState(false);
  const [restorationBrushSize, setRestorationBrushSize] = useState(24);
  const [restorationMaskSrc, setRestorationMaskSrc] = useState<string | null>(null);
  const [colorPins, setColorPins] = useState<ColorHintPin[]>([]);
  const [activePinColor, setActivePinColor] = useState('#E0A888');
  const [restorationProcessing, setRestorationProcessing] = useState(false);
  const [restorationStatus, setRestorationStatus] = useState<string | null>(null);

  // Before / After Comparison State
  const [beforeAfter, setBeforeAfter] = useState<BeforeAfterState>({
    enabled: false,
    mode: 'split',
    position: 50,
  });

  // Live RGB Histogram
  const [histogram, setHistogram] = useState<HistogramData>({
    r: new Array(64).fill(0),
    g: new Array(64).fill(0),
    b: new Array(64).fill(0),
    luma: new Array(64).fill(0),
  });

  // User Saved Custom Assets & Favorites & Preferences (localStorage)
  const [customColors, setCustomColors] = useState<string[]>(() =>
    readStorage<string[]>(STORAGE_KEYS.colors, ['#10B981', '#F43F5E', '#F59E0B'])
  );
  const [customGradients, setCustomGradients] = useState<CustomGradient[]>(() =>
    readStorage<CustomGradient[]>(STORAGE_KEYS.gradients, [])
  );
  const [customTextTemplates, setCustomTextTemplates] = useState<TextTemplate[]>(() =>
    readStorage<TextTemplate[]>(STORAGE_KEYS.textTemplates, [])
  );
  const [favoriteTextTemplateIds, setFavoriteTextTemplateIds] = useState<string[]>(() =>
    readStorage<string[]>(STORAGE_KEYS.favoriteTextTemplates, [])
  );
  const [favoriteElementIds, setFavoriteElementIds] = useState<string[]>(() =>
    readStorage<string[]>(STORAGE_KEYS.favoriteElements, [])
  );
  const [preferences, setPreferences] = useState<EditorPreferences>(() => ({
    ...DEFAULT_PREFERENCES,
    ...readStorage<Partial<EditorPreferences>>(STORAGE_KEYS.preferences, {}),
  }));
  const [characterRefs, setCharacterRefs] = useState<CharacterReferenceImage[]>(() =>
    readStorage<CharacterReferenceImage[]>(STORAGE_KEYS.aiCharacterRefs, [])
  );
  const [characterName, setCharacterName] = useState<string>(() =>
    readStorage<string>(STORAGE_KEYS.aiCharacterName, '')
  );
  const [brandKit, setBrandKit] = useState<BrandKitData>(() => ({
    ...DEFAULT_BRAND_KIT,
    ...readStorage<Partial<BrandKitData>>(STORAGE_KEYS.brandKit, {}),
  }));
  const [customCompTemplates, setCustomCompTemplates] = useState<CustomCompositionTemplate[]>(() =>
    readStorage<CustomCompositionTemplate[]>(STORAGE_KEYS.customCompTemplates, [])
  );

  // Layer Clipboard (Ctrl+C / Ctrl+V)
  const copiedLayerRef = useRef<EditorLayer | null>(null);
  const [hasCopiedLayer, setHasCopiedLayer] = useState(false);
  const [grabCutOpen, setGrabCutOpen] = useState(false);
  const [isBiRefNetModalOpen, setIsBiRefNetModalOpen] = useState(false);
  const [yuNetModal, setYuNetModal] = useState<{ open: boolean; mode: 'detect' | 'crop' }>({
    open: false,
    mode: 'detect',
  });

  // Loaded HTMLImageElement cache (src -> HTMLImageElement)
  const imageCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const [imageCacheVersion, setImageCacheVersion] = useState(0);
  const [originalImageEl, setOriginalImageEl] = useState<HTMLImageElement | null>(null);

  // Undo / Redo History
  const historyRef = useRef<EditorSnapshot[]>([]);
  const historyIdxRef = useRef<number>(-1);
  const [, setHistoryTick] = useState(0);

  // Lumina AI Bridge (MCP) — strictly disabled by default
  const [mcpSettings, setMcpSettings] = useState<McpBridgeSettings>(() => ({
    ...DEFAULT_MCP_BRIDGE_SETTINGS,
    ...readStorage<Partial<McpBridgeSettings>>(STORAGE_KEYS.mcpSettings, {}),
    enabled: false,
  }));
  const [mcpRuntimeStatus, setMcpRuntimeStatus] = useState<McpBridgeRuntimeStatus | null>(null);
  const [mcpManagedStatus, setMcpManagedStatus] = useState<McpManagedServerStatus | null>(null);
  const [mcpDiagnostics, setMcpDiagnostics] = useState<McpDiagnosticsResult | null>(null);
  const [mcpTransportMode, setMcpTransportMode] = useState<McpTransportMode>('stdio');
  const [mcpServerBusy, setMcpServerBusy] = useState(false);
  const [mcpAuditLog, setMcpAuditLog] = useState<McpAuditEntry[]>([]);
  const [pendingMcpApproval, setPendingMcpApproval] = useState<McpPendingApproval | null>(null);
  const pendingApprovalResolveRef = useRef<((approved: boolean) => void) | null>(null);
  const commandEngineRef = useRef<LuminaCommandEngine | null>(null);
  const mcpBridgeClientRef = useRef<McpBridgeClient | null>(null);

  // Andy AI Engine (local Qwen assistant via RBAC client 'lumina', independent from MCP)
  const stateRevisionRef = useRef<number>(1);
  const [andyStatus, setAndyStatus] = useState<AndyStatusResponse | null>(null);
  const [andyStatusLoading, setAndyStatusLoading] = useState(false);
  const [andyPhase, setAndyPhase] = useState<AndyWorkflowPhase>('engine-unavailable');
  const andyPhaseRef = useRef<AndyWorkflowPhase>('engine-unavailable');
  andyPhaseRef.current = andyPhase;
  const [andyCommandText, setAndyCommandText] = useState('');
  const [andyActiveJobId, setAndyActiveJobId] = useState<string | null>(null);
  const andyActiveJobIdRef = useRef<string | null>(null);
  andyActiveJobIdRef.current = andyActiveJobId;
  const [andyCancelPending, setAndyCancelPending] = useState(false);
  const [andyQueuePosition, setAndyQueuePosition] = useState<number | null>(null);
  const [andyProposal, setAndyProposal] = useState<AndyCompiledProposal | null>(null);
  const [andyClarificationQuestion, setAndyClarificationQuestion] = useState<string | null>(null);
  const [andyDiagnosticMessage, setAndyDiagnosticMessage] = useState<string | null>(null);
  const [andyDiagnosticsEnabled, setAndyDiagnosticsEnabled] = useState(false);
  const [andyDiagnosticReport, setAndyDiagnosticReport] = useState<AndyDiagnosticReport | null>(
    null
  );
  const andyClientRef = useRef<AndyAssistantClient | null>(null);
  if (!andyClientRef.current) {
    andyClientRef.current = new AndyAssistantClient();
  }
  const [providerStatus, setProviderStatus] = useState<AIProvidersStatusResponse | null>(null);
  const [selectedProviderId, setSelectedProviderId] = useState<AIProviderId>('andy-local');
  const [providerBusy, setProviderBusy] = useState(false);
  const [wantCloudImagePreview, setWantCloudImagePreview] = useState(false);
  const [lastProviderTiming, setLastProviderTiming] = useState<AIProviderTiming | null>(null);
  const [lastProviderMeta, setLastProviderMeta] = useState<{
    providerId: AIProviderId;
    modelId: string;
    imageAttached: boolean;
  } | null>(null);

  const aiProviderClientRef = useRef<AIProviderClient | null>(null);
  const aiProviderRegistryRef = useRef<AIProviderRegistry | null>(null);
  const aiProviderRouterRef = useRef<AIProviderRouter | null>(null);
  const creativePlanServiceRef = useRef<CreativePlanService | null>(null);
  const activeCloudRequestIdRef = useRef<string | null>(null);
  if (!aiProviderClientRef.current) {
    const pClient = new AIProviderClient();
    const registry = new AIProviderRegistry();
    registry.register(new ChatGPTSubscriptionProvider(pClient));
    registry.register(new GeminiProvider(pClient));
    registry.register(new AndyLocalProvider(andyClientRef.current));
    const router = new AIProviderRouter(registry);
    aiProviderClientRef.current = pClient;
    aiProviderRegistryRef.current = registry;
    aiProviderRouterRef.current = router;
    creativePlanServiceRef.current = new CreativePlanService(router);
  }

  const andyExpectedStateRef = useRef<ExpectedProjectStateGuard | null>(null);
  const andyJobAbortRef = useRef<AbortController | null>(null);
  const andyStaleCancelRef = useRef<boolean>(false);
  const andyApprovalResolveRef = useRef<((approved: boolean) => void) | null>(null);

  // LUMINA-ANDY-03-FIX-01 Creative Transaction Controller bridge refs & synchronous runtime ref
  const isCreativeWorkingOrPreviewActiveRef = useRef<() => boolean>(() => false);
  const disarmCreativeOnManualHistoryRef = useRef<(reason: string) => void>(() => {});
  const disarmCreativeOnProjectSwitchRef = useRef<(reason: string) => void>(() => {});
  const runtimeSnapshotRef = useRef<CreativeRuntimeSnapshotState>({
    activeProjectId,
    activePhoto: photos.find((p) => p.id === activePhotoId) ?? photos[0] ?? null,
    activeTemplateId,
    canvasWidth,
    canvasHeight,
    lightroom,
    retouch,
    background,
    layers,
    layerGroups,
    guides,
    histogram,
    landmarks,
    mcpSettings,
    historyIndex: historyIdxRef.current,
    stateRevision: stateRevisionRef.current,
  });

  const showToast = useCallback((text: string, type: 'info' | 'error' = 'info') => {
    setToast({ text, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4200);
    return () => clearTimeout(t);
  }, [toast]);

  // Automatically disarm background eyedropper when leaving Tło -> Kolor
  useEffect(() => {
    if (leftModule !== 'background' || background.mode !== 'solid') {
      setBgEyedropperActive(false);
    }
  }, [leftModule, background.mode]);

  // Persist user's custom colors, gradients, text templates, favorites, and preferences
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.colors, JSON.stringify(customColors));
  }, [customColors]);
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.gradients, JSON.stringify(customGradients));
  }, [customGradients]);
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.textTemplates, JSON.stringify(customTextTemplates));
  }, [customTextTemplates]);
  useEffect(() => {
    localStorage.setItem(
      STORAGE_KEYS.favoriteTextTemplates,
      JSON.stringify(favoriteTextTemplateIds)
    );
  }, [favoriteTextTemplateIds]);
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.favoriteElements, JSON.stringify(favoriteElementIds));
  }, [favoriteElementIds]);
  useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.preferences, JSON.stringify(preferences));
  }, [preferences]);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.aiCharacterRefs, JSON.stringify(characterRefs));
    } catch {
      // Ignore quota exceeded if large reference photos are held in memory
    }
  }, [characterRefs]);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.aiCharacterName, JSON.stringify(characterName));
    } catch {
      // Ignore storage error
    }
  }, [characterName]);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.brandKit, JSON.stringify(brandKit));
    } catch {
      // Ignore quota exceeded
    }
  }, [brandKit]);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEYS.customCompTemplates, JSON.stringify(customCompTemplates));
    } catch {
      // Ignore quota exceeded
    }
  }, [customCompTemplates]);

  const ensureImageLoaded = useCallback(async (src: string): Promise<HTMLImageElement> => {
    const existing = imageCacheRef.current.get(src);
    if (existing) return existing;
    const img = await loadImageElement(src);
    imageCacheRef.current.set(src, img);
    setImageCacheVersion((v) => v + 1);
    return img;
  }, []);

  // Load saved recent projects from IndexedDB on startup
  useEffect(() => {
    let active = true;
    loadRecentProjects()
      .then((items) => {
        if (active) setRecentProjects(items);
      })
      .catch(() => {});
    return () => {
      active = false;
      if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
      if (denoiseDebounceRef.current) window.clearTimeout(denoiseDebounceRef.current);
      denoiseAbortRef.current?.abort();
      releaseAiDenoiseWorker();
      releaseAllDenoiseCache();
    };
  }, []);

  // Build & save current project into "Ostatnie" (always uses synchronous runtimeSnapshotRef; blocks silent autosave of uncommitted working preview)
  const persistCurrentProject = useCallback(
    (silent = true) => {
      if (silent && isCreativeWorkingOrPreviewActiveRef.current()) {
        return;
      }
      const cur = runtimeSnapshotRef.current;
      if (cur.layers.length === 0) return;
      const photo =
        cur.activePhoto ?? photos.find((p) => p.id === activePhotoId) ?? photos[0];
      const tpl =
        CANVAS_TEMPLATES.find((t) => t.id === cur.activeTemplateId) ?? CANVAS_TEMPLATES[0];
      if (!photo) return;

      const thumbnail = createCanvasThumbnail(latestCanvasRef.current, photo.src);
      const project: RecentProject = {
        id: cur.activeProjectId,
        name: photo.name,
        updatedAt: Date.now(),
        thumbnail,
        photoId: photo.id,
        photoName: photo.name,
        photoSrc: photo.src,
        cameraMeta: photo.cameraMeta,
        templateId: cur.activeTemplateId,
        templateRatioLabel: tpl.ratioLabel,
        canvasWidth: cur.canvasWidth,
        canvasHeight: cur.canvasHeight,
        lightroom: cloneLightroomSettings(cur.lightroom),
        retouch: cloneRetouchSettings(cur.retouch),
        landmarks: JSON.parse(JSON.stringify(cur.landmarks ?? landmarks)),
        background: cloneBackgroundSettings(cur.background),
        layers: cur.layers.map(cloneEditorLayer),
        layerGroups: cloneLayerGroups(cur.layerGroups),
        guides: cloneCanvasGuides(cur.guides),
      };

      setRecentProjects((prev) =>
        [project, ...prev.filter((p) => p.id !== project.id)].slice(0, 20)
      );
      saveRecentProjectToDb(project).catch(() => {});
      if (!silent) {
        showToast(`Zapisano projekt „${project.name}” w Ostatnich.`);
      }
    },
    [activePhotoId, landmarks, photos, showToast]
  );

  const persistCurrentProjectRef = useRef(persistCurrentProject);
  persistCurrentProjectRef.current = persistCurrentProject;

  const autoSaveEnabledRef = useRef(preferences.autoSaveRecent);
  autoSaveEnabledRef.current = preferences.autoSaveRecent;

  const cancelPendingAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  const scheduleAutoSave = useCallback(() => {
    if (!autoSaveEnabledRef.current) return;
    if (isCreativeWorkingOrPreviewActiveRef.current()) return;
    if (autoSaveTimerRef.current) window.clearTimeout(autoSaveTimerRef.current);
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      if (isCreativeWorkingOrPreviewActiveRef.current()) return;
      persistCurrentProjectRef.current(true);
    }, 260);
  }, []);

  // Push current state to Undo stack & auto-save into Ostatnie
  const commitHistory = useCallback(() => {
    const snap: EditorSnapshot = cloneSnapshot({
      templateId: activeTemplateId,
      canvasWidth,
      canvasHeight,
      lightroom,
      retouch,
      background,
      layers,
      layerGroups,
      guides,
    });
    const nextStack = historyRef.current.slice(0, historyIdxRef.current + 1);
    nextStack.push(snap);
    while (nextStack.length > MAX_EDITOR_HISTORY_STEPS) nextStack.shift();
    historyRef.current = nextStack;
    historyIdxRef.current = nextStack.length - 1;
    setHistoryTick((t) => t + 1);
    scheduleAutoSave();
  }, [activeTemplateId, canvasWidth, canvasHeight, lightroom, retouch, background, layers, layerGroups, guides, scheduleAutoSave]);

  const applySnapshotDirect = useCallback((s: EditorSnapshot) => {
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
  }, []);

  const applySnapshot = useCallback(
    (snap: EditorSnapshot) => {
      applySnapshotDirect(cloneSnapshot(snap));
    },
    [applySnapshotDirect]
  );

  const handleUndo = useCallback(() => {
    if (historyIdxRef.current <= 0) return false;
    disarmCreativeOnManualHistoryRef.current('manual_undo');
    historyIdxRef.current -= 1;
    const cloned = cloneSnapshot(historyRef.current[historyIdxRef.current]);
    cloned.layerGroups = cloned.layerGroups ?? [];
    cloned.guides = cloned.guides ?? [];
    runtimeSnapshotRef.current.activeTemplateId = cloned.templateId;
    runtimeSnapshotRef.current.canvasWidth = cloned.canvasWidth;
    runtimeSnapshotRef.current.canvasHeight = cloned.canvasHeight;
    runtimeSnapshotRef.current.lightroom = cloned.lightroom;
    runtimeSnapshotRef.current.retouch = cloned.retouch;
    runtimeSnapshotRef.current.background = cloned.background;
    runtimeSnapshotRef.current.layers = cloned.layers;
    runtimeSnapshotRef.current.layerGroups = cloned.layerGroups;
    runtimeSnapshotRef.current.guides = cloned.guides;
    stateRevisionRef.current += 1;
    runtimeSnapshotRef.current.historyIndex = historyIdxRef.current;
    runtimeSnapshotRef.current.stateRevision = stateRevisionRef.current;
    applySnapshotDirect(cloned);
    setHistoryTick((t) => t + 1);
    scheduleAutoSave();
    return true;
  }, [applySnapshotDirect, scheduleAutoSave]);

  const handleRedo = useCallback(() => {
    if (historyIdxRef.current >= historyRef.current.length - 1) return false;
    disarmCreativeOnManualHistoryRef.current('manual_redo');
    historyIdxRef.current += 1;
    const cloned = cloneSnapshot(historyRef.current[historyIdxRef.current]);
    cloned.layerGroups = cloned.layerGroups ?? [];
    cloned.guides = cloned.guides ?? [];
    runtimeSnapshotRef.current.activeTemplateId = cloned.templateId;
    runtimeSnapshotRef.current.canvasWidth = cloned.canvasWidth;
    runtimeSnapshotRef.current.canvasHeight = cloned.canvasHeight;
    runtimeSnapshotRef.current.lightroom = cloned.lightroom;
    runtimeSnapshotRef.current.retouch = cloned.retouch;
    runtimeSnapshotRef.current.background = cloned.background;
    runtimeSnapshotRef.current.layers = cloned.layers;
    runtimeSnapshotRef.current.layerGroups = cloned.layerGroups;
    runtimeSnapshotRef.current.guides = cloned.guides;
    stateRevisionRef.current += 1;
    runtimeSnapshotRef.current.historyIndex = historyIdxRef.current;
    runtimeSnapshotRef.current.stateRevision = stateRevisionRef.current;
    applySnapshotDirect(cloned);
    setHistoryTick((t) => t + 1);
    scheduleAutoSave();
    return true;
  }, [applySnapshotDirect, scheduleAutoSave]);

  // Load selected photo into studio canvas (starts a fresh project session)
  const initializePhotoWorkspace = useCallback(
    async (photo: SamplePhoto) => {
      try {
        const img = await ensureImageLoaded(photo.src);
        disarmCreativeOnProjectSwitchRef.current('project_changed');
        const nextProjectId = makeId('proj');
        setOriginalImageEl(img);
        setActivePhotoId(photo.id);
        setActiveProjectId(nextProjectId);

        // Compute clean natural canvas size capped at 1200px working side for 'original'
        const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
        const cw = Math.round(img.naturalWidth * scale);
        const ch = Math.round(img.naturalHeight * scale);

        const mainLayer: PhotoLayer = {
          id: makeId('photo'),
          name: photo.name,
          type: 'photo',
          role: 'main',
          imageSrc: photo.src,
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw / 2,
          y: ch / 2,
          width: cw,
          height: ch,
          rotation: 0,
          applyDevelop: true,
          applyRetouch: true,
        };

        const freshLr: LightroomSettings = JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM));
        const freshRt: FaceRetouchSettings = { ...DEFAULT_RETOUCH };
        const freshBg: BackgroundSettings = { ...DEFAULT_BACKGROUND };
        const freshLayers: EditorLayer[] = [mainLayer];
        const freshLandmarks: FaceLandmarks = photo.defaultFaceLandmarks
          ? photo.defaultFaceLandmarks
          : { ...DEFAULT_FACE_LANDMARKS, detected: false };

        basePhotoCacheRef.current.clear();
        setActiveTemplateId('original');
        setCanvasWidth(cw);
        setCanvasHeight(ch);
        setLightroom(freshLr);
        setRetouch(freshRt);
        setBackground(freshBg);
        setLayers(freshLayers);
        setLayerGroups([]);
        setGuides([]);
        setSelectedLayerId(mainLayer.id);
        setSelectedLightId(null);
        setSelectedAdjMaskId(null);
        setAdjustmentBrush((prev) => ({ ...prev, active: false, maskId: null }));
        setRestorationMaskSrc(null);
        setRestorationBrushActive(false);
        setColorPins([]);
        setRestorationStatus(null);
        setIsDraggingRelight(false);
        setMaskBrush((prev) => ({ ...prev, active: false, layerId: null }));
        setBeforeAfter({ enabled: false, mode: 'split', position: 50 });
        setLandmarks(freshLandmarks);

        // Seed history & sync runtime ref atomically
        const snap: EditorSnapshot = cloneSnapshot({
          templateId: 'original',
          canvasWidth: cw,
          canvasHeight: ch,
          lightroom: freshLr,
          retouch: freshRt,
          background: freshBg,
          layers: freshLayers,
          layerGroups: [],
          guides: [],
        });
        historyRef.current = [snap];
        historyIdxRef.current = 0;
        stateRevisionRef.current += 1;
        runtimeSnapshotRef.current = {
          ...runtimeSnapshotRef.current,
          activeProjectId: nextProjectId,
          activePhoto: photo,
          activeTemplateId: 'original',
          canvasWidth: cw,
          canvasHeight: ch,
          lightroom: freshLr,
          retouch: freshRt,
          background: freshBg,
          layers: freshLayers,
          layerGroups: [],
          guides: [],
          landmarks: freshLandmarks,
          historyIndex: 0,
          stateRevision: stateRevisionRef.current,
        };
        setHistoryTick((t) => t + 1);
      } catch (err) {
        console.error(err);
        showToast('Nie udało się załadować wybranego zdjęcia.', 'error');
      }
    },
    [ensureImageLoaded, showToast]
  );

  // Initial load of starter beauty portrait
  useEffect(() => {
    initializePhotoWorkspace(SAMPLE_PHOTOS[0]);
  }, [initializePhotoWorkspace]);

  // Ensure every PhotoLayer's imageSrc / cutoutSrc / maskSrc + AdjustmentMasks + Warstwa Tło imageSrc is loaded in cache
  useEffect(() => {
    layers.forEach((layer) => {
      if (layer.type === 'photo') {
        const src = layer.useCutout && layer.cutoutSrc ? layer.cutoutSrc : layer.imageSrc;
        if (!imageCacheRef.current.has(src)) {
          ensureImageLoaded(src).catch(() => {});
        }
        if (layer.maskSrc && !imageCacheRef.current.has(layer.maskSrc)) {
          ensureImageLoaded(layer.maskSrc).catch(() => {});
        }
      }
    });
    (lightroom.adjustmentMasks ?? []).forEach((m) => {
      if (m.brushDataUrl && !imageCacheRef.current.has(m.brushDataUrl)) {
        ensureImageLoaded(m.brushDataUrl).catch(() => {});
      }
      if (m.autoDataUrl && !imageCacheRef.current.has(m.autoDataUrl)) {
        ensureImageLoaded(m.autoDataUrl).catch(() => {});
      }
    });
    if (restorationMaskSrc && !imageCacheRef.current.has(restorationMaskSrc)) {
      ensureImageLoaded(restorationMaskSrc).catch(() => {});
    }
    if (background.mode === 'image' && background.imageSrc && !imageCacheRef.current.has(background.imageSrc)) {
      ensureImageLoaded(background.imageSrc).catch(() => {});
    }
  }, [layers, lightroom.adjustmentMasks, restorationMaskSrc, background.mode, background.imageSrc, ensureImageLoaded]);

  const lrBaseSig = useMemo(() => {
    const { studioLights: _sl, ...rest } = lightroom;
    return JSON.stringify(rest);
  }, [lightroom]);

  // Real-time processed photo canvas map (caches base Denoise+Retouch+Lightroom, applies Studio Relight live)
  const processedPhotoMap = useMemo(() => {
    const map = new Map<string, HTMLCanvasElement>();
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _v = imageCacheVersion;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _dt = denoiseCacheTick;
    const activeDenoiseMode = lightroom.denoiseMode ?? 'standard';
    const activeDenoiseAmt = lightroom.denoiseAmount ?? 0;
    const lights = lightroom.studioLights ?? [];
    const relightMaxDim = isDraggingRelight ? 560 : 1080;

    for (const layer of layers) {
      if (layer.type !== 'photo') continue;
      const src = layer.useCutout && layer.cutoutSrc ? layer.cutoutSrc : layer.imageSrc;
      const img = imageCacheRef.current.get(src);
      if (!img) continue;
      const denoisedSource =
        layer.applyDevelop && activeDenoiseAmt > 0
          ? getCachedDenoise(src, activeDenoiseMode)?.canvas ?? null
          : null;

      const maskImgsLoaded = (lightroom.adjustmentMasks ?? [])
        .map(
          (m) =>
            (m.brushDataUrl ? (imageCacheRef.current.has(m.brushDataUrl) ? '1' : '0') : '') +
            (m.autoDataUrl ? (imageCacheRef.current.has(m.autoDataUrl) ? '1' : '0') : '')
        )
        .join(',');

      const sig = [
        src,
        layer.applyDevelop ? '1' : '0',
        layer.applyRetouch ? '1' : '0',
        layer.cropBox
          ? `${layer.cropBox.x},${layer.cropBox.y},${layer.cropBox.w},${layer.cropBox.h}`
          : '',
        layer.applyDevelop ? lrBaseSig : '',
        layer.applyDevelop ? maskImgsLoaded : '',
        layer.applyRetouch ? JSON.stringify(retouch) : '',
        layer.applyRetouch ? JSON.stringify(landmarks) : '',
        denoisedSource ? `dn:${activeDenoiseMode}:${denoiseCacheTick}` : '',
        `${img.naturalWidth}x${img.naturalHeight}`,
      ].join('|');

      let baseCanvas: HTMLCanvasElement;
      const cached = basePhotoCacheRef.current.get(layer.id);
      if (cached && cached.sig === sig) {
        baseCanvas = cached.canvas;
      } else {
        baseCanvas = buildProcessedPhotoCanvas(
          img,
          lightroom,
          retouch,
          landmarks,
          Boolean(layer.applyDevelop),
          Boolean(layer.applyRetouch),
          1080,
          layer.cropBox,
          denoisedSource,
          imageCacheRef.current
        );
        basePhotoCacheRef.current.set(layer.id, { sig, canvas: baseCanvas });
      }

      if (layer.applyDevelop && lights.length > 0) {
        const maskSource =
          layer.maskSrc && layer.maskEnabled !== false
            ? imageCacheRef.current.get(layer.maskSrc) ?? null
            : null;
        const hasMask = Boolean(
          maskSource ||
            (layer.useCutout && layer.cutoutSrc) ||
            hasCanvasAlphaTransparency(baseCanvas)
        );
        map.set(
          layer.id,
          applyStudioRelightToCanvas(baseCanvas, lights, {
            maskSource,
            hasSubjectMask: hasMask,
            maxWorkingDim: relightMaxDim,
          })
        );
      } else {
        map.set(layer.id, baseCanvas);
      }
    }
    return map;
  }, [
    layers,
    lightroom,
    lrBaseSig,
    retouch,
    landmarks,
    imageCacheVersion,
    denoiseCacheTick,
    isDraggingRelight,
  ]);

  // Decoded alpha mask images per PhotoLayer
  const photoMaskMap = useMemo(() => {
    const map = new Map<string, CanvasImageSource>();
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _v = imageCacheVersion;
    for (const layer of layers) {
      if (layer.type !== 'photo' || !layer.maskSrc || layer.maskEnabled === false) continue;
      const maskImg = imageCacheRef.current.get(layer.maskSrc);
      if (maskImg) map.set(layer.id, maskImg);
    }
    return map;
  }, [layers, imageCacheVersion]);

  // Decoded background layer image ("Warstwa Tło: Obraz")
  const bgImageEl = useMemo(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _v = imageCacheVersion;
    if (background.mode !== 'image' || !background.imageSrc) return null;
    return imageCacheRef.current.get(background.imageSrc) ?? null;
  }, [background.mode, background.imageSrc, imageCacheVersion]);

  // Copy / Paste / Delete selected layer (Text, Element, or Photo overlay)
  const handleCopySelectedLayer = useCallback(() => {
    if (!selectedLayerId) return;
    const target = layers.find((l) => l.id === selectedLayerId);
    if (!target) return;
    copiedLayerRef.current = JSON.parse(JSON.stringify(target)) as EditorLayer;
    setHasCopiedLayer(true);
    if (target.type === 'text' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(target.text).catch(() => {});
    }
    showToast(
      target.type === 'text'
        ? `Skopiowano napis „${target.text.slice(0, 22)}” (Ctrl+V, aby wkleić).`
        : `Skopiowano warstwę „${target.name}” (Ctrl+V, aby wkleić).`
    );
  }, [selectedLayerId, layers, showToast]);

  const handlePasteLayer = useCallback(() => {
    const src = copiedLayerRef.current;
    if (!src) return;
    const clone: EditorLayer = JSON.parse(JSON.stringify(src));
    clone.id = makeId(clone.type === 'text' ? 'txt' : clone.type === 'element' ? 'el' : 'copy');
    clone.name = clone.name.endsWith('(kopia)') ? clone.name : `${clone.name} (kopia)`;
    clone.x = Math.min(canvasWidth - 20, Math.max(20, clone.x + 28));
    clone.y = Math.min(canvasHeight - 20, Math.max(20, clone.y + 28));
    clone.locked = false;
    // Update clipboard offset so repeated Ctrl+V cascades neatly
    copiedLayerRef.current = JSON.parse(JSON.stringify(clone)) as EditorLayer;
    setLayers((prev) => [...prev, clone]);
    setSelectedLayerId(clone.id);
    if (clone.type === 'text') setLeftModule('text');
    else if (clone.type === 'element') setLeftModule('elements');
    setTimeout(() => commitHistory(), 20);
  }, [canvasWidth, canvasHeight, commitHistory]);

  const handleDeleteSelectedLayer = useCallback(() => {
    if (!selectedLayerId) return;
    const target = layers.find((l) => l.id === selectedLayerId);
    if (!target || target.locked) return;
    if (layers.length <= 1 && target.type === 'photo') return;
    setLayers((prev) => prev.filter((l) => l.id !== selectedLayerId));
    setSelectedLayerId(null);
    setTimeout(() => commitHistory(), 20);
    showToast(
      target.type === 'text' ? 'Usunięto zaznaczony napis.' : `Usunięto warstwę „${target.name}”.`
    );
  }, [selectedLayerId, layers, commitHistory, showToast]);

  // Keyboard shortcuts (Ctrl+Z, Ctrl+Y, Ctrl+C, Ctrl+V, Del/Backspace, Arrow nudge)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
      } else if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
      } else if ((e.ctrlKey || e.metaKey) && key === 'c' && selectedLayerId) {
        e.preventDefault();
        handleCopySelectedLayer();
      } else if ((e.ctrlKey || e.metaKey) && key === 'v' && copiedLayerRef.current) {
        e.preventDefault();
        handlePasteLayer();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && selectedLayerId) {
        e.preventDefault();
        handleDeleteSelectedLayer();
      } else if (
        selectedLayerId &&
        (e.key === 'ArrowUp' ||
          e.key === 'ArrowDown' ||
          e.key === 'ArrowLeft' ||
          e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        const step = e.shiftKey ? 16 : 2;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        setLayers((prev) =>
          prev.map((l) =>
            l.id === selectedLayerId && !l.locked ? { ...l, x: l.x + dx, y: l.y + dy } : l
          )
        );
        setTimeout(() => commitHistory(), 40);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    handleCopySelectedLayer,
    handlePasteLayer,
    handleDeleteSelectedLayer,
    selectedLayerId,
    commitHistory,
  ]);

  // Reopen a saved project from "Ostatnie"
  const handleOpenRecentProject = useCallback(
    async (project: RecentProject) => {
      try {
        const origImg = await ensureImageLoaded(project.photoSrc);
        // Preload any cutout/object layer images
        const extraSrcs = new Set<string>();
        project.layers.forEach((l) => {
          if (l.type === 'photo') {
            if (l.imageSrc) extraSrcs.add(l.imageSrc);
            if (l.cutoutSrc) extraSrcs.add(l.cutoutSrc);
            if (l.maskSrc) extraSrcs.add(l.maskSrc);
          }
        });
        if (project.background?.imageSrc) extraSrcs.add(project.background.imageSrc);
        await Promise.allSettled(Array.from(extraSrcs).map((src) => ensureImageLoaded(src)));

        // Disarm any active creative preview from the previous project WITHOUT restoring old snapshot over this one
        disarmCreativeOnProjectSwitchRef.current('project_changed');

        const restoredPhoto: SamplePhoto = {
          id: project.photoId,
          name: project.photoName,
          src: project.photoSrc,
          category: 'Import',
          cameraMeta: project.cameraMeta,
        };
        setPhotos((prev) => {
          if (prev.some((p) => p.id === project.photoId)) return prev;
          return [restoredPhoto, ...prev];
        });

        basePhotoCacheRef.current.clear();
        setOriginalImageEl(origImg);
        setActivePhotoId(project.photoId);
        setActiveProjectId(project.id);
        setActiveTemplateId(project.templateId);
        setCanvasWidth(project.canvasWidth);
        setCanvasHeight(project.canvasHeight);

        const restoredLr: LightroomSettings = JSON.parse(JSON.stringify(project.lightroom));
        const restoredRt: FaceRetouchSettings = { ...project.retouch };
        const restoredLandmarks: FaceLandmarks = { ...project.landmarks };
        const restoredBg: BackgroundSettings = JSON.parse(JSON.stringify(project.background));
        const restoredLayers: EditorLayer[] = JSON.parse(JSON.stringify(project.layers));
        const restoredGroups: LayerGroup[] = JSON.parse(JSON.stringify(project.layerGroups ?? []));
        const restoredGuides: CanvasGuide[] = JSON.parse(JSON.stringify(project.guides ?? []));

        setLightroom(restoredLr);
        setSelectedLightId(restoredLr.studioLights?.[0]?.id ?? null);
        setIsDraggingRelight(false);
        setRetouch(restoredRt);
        setLandmarks(restoredLandmarks);
        setBackground(restoredBg);
        setLayers(restoredLayers);
        setLayerGroups(restoredGroups);
        setGuides(restoredGuides);
        setSelectedLayerId(restoredLayers[restoredLayers.length - 1]?.id ?? null);
        setSelectedAdjMaskId(restoredLr.adjustmentMasks?.[0]?.id ?? null);
        setMaskBrush((prev) => ({ ...prev, active: false, layerId: null }));
        setBeforeAfter({ enabled: false, mode: 'split', position: 50 });

        const snap: EditorSnapshot = cloneSnapshot({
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
          activePhoto: photos.find((p) => p.id === project.photoId) ?? restoredPhoto,
          activeTemplateId: project.templateId,
          canvasWidth: project.canvasWidth,
          canvasHeight: project.canvasHeight,
          lightroom: restoredLr,
          retouch: restoredRt,
          landmarks: restoredLandmarks,
          background: restoredBg,
          layers: restoredLayers,
          layerGroups: restoredGroups,
          guides: restoredGuides,
          historyIndex: 0,
          stateRevision: stateRevisionRef.current,
        };
        setHistoryTick((t) => t + 1);
        showToast(`Wczytano projekt „${project.name}”.`);
      } catch (err) {
        console.error(err);
        showToast('Nie udało się wczytać zapisanego projektu.', 'error');
      }
    },
    [ensureImageLoaded, photos, showToast]
  );

  const handleDeleteRecentProject = useCallback(
    (id: string) => {
      setRecentProjects((prev) => prev.filter((p) => p.id !== id));
      deleteRecentProjectFromDb(id).catch(() => {});
      if (activeProjectId === id) {
        setActiveProjectId(makeId('proj'));
      }
      showToast('Usunięto projekt z listy Ostatnie.');
    },
    [activeProjectId, showToast]
  );

  // Upload one or more user images from disk / drag-and-drop (Import module)
  const handleUploadPhotos = useCallback(
    (fileList: FileList | File[]) => {
      const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
      if (files.length === 0) return;

      Promise.all(
        files.map(
          (file) =>
            new Promise<SamplePhoto>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => {
                resolve({
                  id: makeId('upload'),
                  name: file.name.replace(/\.[^.]+$/, ''),
                  src: reader.result as string,
                  category: 'Import',
                  cameraMeta: `Import · ${(file.size / (1024 * 1024)).toFixed(1)} MB`,
                });
              };
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(file);
            })
        )
      )
        .then((imported) => {
          if (imported.length === 0) return;
          setPhotos((prev) => [...imported, ...prev]);
          initializePhotoWorkspace(imported[0]);
          if (imported.length === 1) {
            showToast(`Zaimportowano zdjęcie „${imported[0].name}”.`);
          } else {
            showToast(`Zaimportowano ${imported.length} zdjęć do biblioteki Import.`);
          }
        })
        .catch(() => {
          showToast('Nie udało się odczytać wybranego pliku graficznego.', 'error');
        });
    },
    [initializePhotoWorkspace, showToast]
  );

  const handleUploadPhoto = useCallback(
    (file: File) => {
      handleUploadPhotos([file]);
    },
    [handleUploadPhotos]
  );

  const handleDeleteImportedPhoto = useCallback(
    (id: string) => {
      setPhotos((prev) => prev.filter((p) => p.id !== id));
      showToast('Usunięto zdjęcie z listy importu.');
    },
    [showToast]
  );

  // Switch Social Media Template (9:16, 16:9, FB Ads, etc.)
  const handleSelectTemplate = useCallback(
    (tpl: CanvasTemplate) => {
      let nextW = tpl.width;
      let nextH = tpl.height;
      if (tpl.id === 'original' && originalImageEl) {
        const sc = Math.min(1, 1200 / Math.max(originalImageEl.naturalWidth, originalImageEl.naturalHeight));
        nextW = Math.round(originalImageEl.naturalWidth * sc);
        nextH = Math.round(originalImageEl.naturalHeight * sc);
      }

      const oldW = canvasWidth;
      const oldH = canvasHeight;

      setActiveTemplateId(tpl.id);
      setCanvasWidth(nextW);
      setCanvasHeight(nextH);

      setLayers((prev) =>
        prev.map((layer) => {
          if (layer.type === 'photo' && (layer.role === 'main' || layer.role === 'extracted-bg')) {
            // Cover-fit main photo nicely inside new format
            const imgW = originalImageEl?.naturalWidth ?? layer.width;
            const imgH = originalImageEl?.naturalHeight ?? layer.height;
            const s =
              tpl.id === 'original'
                ? Math.min(nextW / imgW, nextH / imgH)
                : Math.max(nextW / imgW, nextH / imgH);
            return {
              ...layer,
              x: nextW / 2,
              y: nextH / 2,
              width: Math.round(imgW * s),
              height: Math.round(imgH * s),
            };
          }
          // Proportionally reposition overlay layers (subject cutout, text, elements)
          const rx = layer.x / Math.max(1, oldW);
          const ry = layer.y / Math.max(1, oldH);
          const scaleFactor = Math.min(nextW / Math.max(1, oldW), nextH / Math.max(1, oldH));
          if (layer.type === 'text') {
            return {
              ...layer,
              x: rx * nextW,
              y: ry * nextH,
              width: layer.width * scaleFactor,
              height: layer.height * scaleFactor,
              fontSize: Math.max(16, Math.round(layer.fontSize * scaleFactor)),
            };
          }
          return {
            ...layer,
            x: rx * nextW,
            y: ry * nextH,
            width: layer.width * scaleFactor,
            height: layer.height * scaleFactor,
          };
        })
      );

      setTimeout(() => commitHistory(), 20);
    },
    [canvasWidth, canvasHeight, originalImageEl, commitHistory]
  );

  // Quick One-Click Social Media Campaign Layouts
  const handleApplyQuickLayout = useCallback(
    (layoutId: 'fb-promo' | 'reels-cover' | 'yt-thumb' | 'editorial-quote') => {
      const targetTplId =
        layoutId === 'fb-promo'
          ? 'fb-ads-link'
          : layoutId === 'reels-cover'
          ? 'reels-9-16'
          : layoutId === 'yt-thumb'
          ? 'youtube-16-9'
          : 'fb-ig-portrait';
      const tpl = CANVAS_TEMPLATES.find((t) => t.id === targetTplId)!;
      handleSelectTemplate(tpl);

      const cw = tpl.width;
      const ch = tpl.height;
      const newOverlays: EditorLayer[] = [];

      if (layoutId === 'fb-promo') {
        const badge: ElementLayer = {
          id: makeId('el'),
          name: 'Naklejka -40%',
          type: 'element',
          shape: 'badge-starburst',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.85,
          y: ch * 0.24,
          width: 170,
          height: 170,
          rotation: 12,
          fill: '#E11D48',
          stroke: '#FFFFFF',
          strokeWidth: 4,
          cornerRadius: 0,
          flipX: false,
          flipY: false,
          shadowBlur: 18,
          shadowColor: 'rgba(0,0,0,0.45)',
          labelText: '-40%',
          labelColor: '#FFFFFF',
          labelFontSize: 42,
        };
        const title: TextLayer = {
          id: makeId('txt'),
          name: 'Nagłówek FB Ad',
          type: 'text',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.34,
          y: ch * 0.38,
          width: cw * 0.56,
          height: 130,
          rotation: 0,
          ...BUILTIN_TEXT_TEMPLATES[1].style,
          text: 'LIMITOWANA OFERTA\nTYLKO DZIŚ',
          align: 'left',
          fontSize: 54,
        };
        const cta: ElementLayer = {
          id: makeId('el'),
          name: 'Przycisk CTA',
          type: 'element',
          shape: 'cta-button',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.23,
          y: ch * 0.76,
          width: 310,
          height: 78,
          rotation: 0,
          fill: '#2563EB',
          stroke: '#FFFFFF',
          strokeWidth: 2,
          cornerRadius: 40,
          flipX: false,
          flipY: false,
          shadowBlur: 16,
          shadowColor: 'rgba(0,0,0,0.5)',
          labelText: 'SPRAWDŹ TERAZ →',
          labelColor: '#FFFFFF',
          labelFontSize: 24,
        };
        newOverlays.push(badge, title, cta);
      } else if (layoutId === 'reels-cover') {
        const bubble: ElementLayer = {
          id: makeId('el'),
          name: 'Dymek Reels',
          type: 'element',
          shape: 'bubble-speech',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.72,
          y: ch * 0.22,
          width: 340,
          height: 185,
          rotation: -4,
          fill: '#FACC15',
          stroke: '#111827',
          strokeWidth: 5,
          cornerRadius: 24,
          flipX: false,
          flipY: false,
          shadowBlur: 18,
          shadowColor: 'rgba(0,0,0,0.4)',
          labelText: 'ZAPISZ NA PÓŹNIEJ!',
          labelColor: '#111827',
          labelFontSize: 28,
        };
        const title: TextLayer = {
          id: makeId('txt'),
          name: 'Tytuł Reels',
          type: 'text',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.5,
          y: ch * 0.72,
          width: cw * 0.84,
          height: 160,
          rotation: 0,
          ...BUILTIN_TEXT_TEMPLATES[3].style,
          text: '3 sekrety idealnego\nświatła w portrecie',
          fontSize: 64,
        };
        newOverlays.push(bubble, title);
      } else if (layoutId === 'yt-thumb') {
        const title: TextLayer = {
          id: makeId('txt'),
          name: 'Tytuł YouTube',
          type: 'text',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.34,
          y: ch * 0.35,
          width: cw * 0.58,
          height: 240,
          rotation: -3,
          ...BUILTIN_TEXT_TEMPLATES[0].style,
          text: 'EFEKT PRO\nW 60 SEKUND',
          fontSize: 132,
        };
        const arrow: ElementLayer = {
          id: makeId('el'),
          name: 'Strzałka CTA',
          type: 'element',
          shape: 'arrow-curved',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.52,
          y: ch * 0.64,
          width: 280,
          height: 170,
          rotation: 10,
          fill: 'transparent',
          stroke: '#FACC15',
          strokeWidth: 14,
          cornerRadius: 0,
          flipX: false,
          flipY: false,
          shadowBlur: 14,
          shadowColor: 'rgba(0,0,0,0.7)',
        };
        newOverlays.push(title, arrow);
      } else {
        const frame: ElementLayer = {
          id: makeId('el'),
          name: 'Ramka Editorial',
          type: 'element',
          shape: 'frame-corner',
          visible: true,
          locked: false,
          opacity: 85,
          blendMode: 'source-over',
          x: cw * 0.5,
          y: ch * 0.5,
          width: cw * 0.86,
          height: ch * 0.86,
          rotation: 0,
          fill: 'transparent',
          stroke: '#FFFFFF',
          strokeWidth: 5,
          cornerRadius: 0,
          flipX: false,
          flipY: false,
          shadowBlur: 0,
          shadowColor: 'transparent',
        };
        const title: TextLayer = {
          id: makeId('txt'),
          name: 'Tytuł Editorial',
          type: 'text',
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: cw * 0.5,
          y: ch * 0.8,
          width: cw * 0.8,
          height: 150,
          rotation: 0,
          ...BUILTIN_TEXT_TEMPLATES[2].style,
          text: 'Naturalne Piękno',
          fontSize: 82,
        };
        newOverlays.push(frame, title);
      }

      setLayers((prev) => {
        const photoLayers = prev.filter((l) => l.type === 'photo');
        return [...photoLayers, ...newOverlays];
      });
      setSelectedLayerId(newOverlays[newOverlays.length - 1]?.id ?? null);
      setRightTab('layers');
      showToast('Zastosowano gotowy układ szablonu.');
    },
    [handleSelectTemplate, showToast]
  );

  const handleRestoreOriginalBackground = useCallback(() => {
    setLayers((prev) =>
      prev.map((l) =>
        l.type === 'photo' && (l.useCutout || l.maskSrc)
          ? {
              ...l,
              useCutout: false,
              maskEnabled: false,
              maskSrc: undefined,
              name: l.name.replace(/ \(Bez tła\)$/, ''),
            }
          : l
      )
    );
    setMaskBrush((prev) => ({ ...prev, active: false }));
    setBackground((prev) => ({ ...prev, mode: 'photo' }));
    setTimeout(() => commitHistory(), 30);
    showToast('Przywrócono oryginalne tło zdjęcia.');
  }, [commitHistory, showToast]);

  const handleOpenGrabCutModal = useCallback(() => {
    const target =
      (selectedLayerId
        ? layers.find((l): l is PhotoLayer => l.id === selectedLayerId && l.type === 'photo')
        : undefined) ??
      layers.find(
        (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
      ) ??
      layers.find((l): l is PhotoLayer => l.type === 'photo');

    if (!target) {
      showToast('Brak aktywnej warstwy zdjęcia do usunięcia tła.', 'error');
      return;
    }
    setBgEyedropperActive(false);
    setMaskBrush((prev) => ({ ...prev, active: false }));
    setSelectedLayerId(target.id);
    setGrabCutOpen(true);
  }, [selectedLayerId, layers, showToast]);

  const handleOpenBiRefNetModal = useCallback(() => {
    const target =
      (selectedLayerId
        ? layers.find((l): l is PhotoLayer => l.id === selectedLayerId && l.type === 'photo')
        : undefined) ??
      layers.find(
        (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
      ) ??
      layers.find((l): l is PhotoLayer => l.type === 'photo');

    if (!target) {
      showToast('Brak aktywnej warstwy zdjęcia do usunięcia tła.', 'error');
      return;
    }
    setBgEyedropperActive(false);
    setMaskBrush((prev) => ({ ...prev, active: false }));
    setSelectedLayerId(target.id);
    setIsBiRefNetModalOpen(true);
  }, [selectedLayerId, layers, showToast]);

  const handleAcceptBiRefNetMask = useCallback(
    async (layerId: string, maskDataUrl: string, openCanvasBrush = false) => {
      await ensureImageLoaded(maskDataUrl).catch(() => {});
      setBgEyedropperActive(false);
      setLayers((prev) =>
        prev.map((l) =>
          l.id === layerId && l.type === 'photo'
            ? { ...l, maskSrc: maskDataUrl, maskEnabled: true, useCutout: false }
            : l
        )
      );
      setSelectedLayerId(layerId);
      setBackground((prev) =>
        prev.mode === 'photo' ? { ...prev, mode: 'transparent' } : prev
      );
      setIsBiRefNetModalOpen(false);
      if (openCanvasBrush) {
        setMaskBrush((prev) => ({
          ...prev,
          active: true,
          layerId,
        }));
        setRightTab('layers');
      } else {
        setMaskBrush((prev) => ({ ...prev, active: false }));
        setLeftModule('background');
      }
      setTimeout(() => commitHistory(), 40);
      showToast(
        openCanvasBrush
          ? 'Zastosowano maskę BiRefNet Lite. Użyj pędzla „Dopracuj maskę” na płótnie.'
          : 'Zastosowano niedestrukcyjną maskę BiRefNet Lite. Oryginalne zdjęcie zostało zachowane.'
      );
    },
    [ensureImageLoaded, commitHistory, showToast]
  );

  const handleApplyGrabCutMask = useCallback(
    async (layerId: string, maskDataUrl: string) => {
      await ensureImageLoaded(maskDataUrl).catch(() => {});
      setLayers((prev) =>
        prev.map((l) =>
          l.id === layerId && l.type === 'photo'
            ? { ...l, maskSrc: maskDataUrl, maskEnabled: true, useCutout: false }
            : l
        )
      );
      setSelectedLayerId(layerId);
      setBackground((prev) =>
        prev.mode === 'photo' ? { ...prev, mode: 'transparent' } : prev
      );
      setGrabCutOpen(false);
      setTimeout(() => commitHistory(), 40);
      showToast(
        'Zastosowano niedestrukcyjną maskę (OpenCV GrabCut). Oryginalne zdjęcie zostało zachowane.'
      );
    },
    [ensureImageLoaded, commitHistory, showToast]
  );

  const handleOpenYuNetModal = useCallback(
    (mode: 'detect' | 'crop') => {
      const target =
        (selectedLayerId
          ? layers.find((l): l is PhotoLayer => l.id === selectedLayerId && l.type === 'photo')
          : undefined) ??
        layers.find(
          (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
        ) ??
        layers.find((l): l is PhotoLayer => l.type === 'photo');

      if (!target) {
        showToast('Brak aktywnej warstwy zdjęcia do wykrywania twarzy.', 'error');
        return;
      }
      setBgEyedropperActive(false);
      setMaskBrush((prev) => ({ ...prev, active: false }));
      setSelectedLayerId(target.id);
      setYuNetModal({ open: true, mode });
    },
    [selectedLayerId, layers, showToast]
  );

  const handleApplyYuNetCrop = useCallback(
    async (
      layerId: string,
      cropBox: { x: number; y: number; w: number; h: number } | undefined,
      aspect: (typeof YUNET_CROP_ASPECTS)[number] | null
    ) => {
      const target = layers.find((l): l is PhotoLayer => l.id === layerId && l.type === 'photo');
      if (!target) return;

      try {
        const img = await ensureImageLoaded(target.imageSrc);
        if (!cropBox) {
          // Restore full uncropped original non-destructively
          const scale = Math.min(1, 1200 / Math.max(img.naturalWidth, img.naturalHeight));
          const cw = Math.round(img.naturalWidth * scale);
          const ch = Math.round(img.naturalHeight * scale);
          if (target.role === 'main') {
            setActiveTemplateId('original');
            setCanvasWidth(cw);
            setCanvasHeight(ch);
          }
          setLayers((prev) =>
            prev.map((l) =>
              l.id === layerId && l.type === 'photo'
                ? {
                    ...l,
                    cropBox: undefined,
                    x: target.role === 'main' ? cw / 2 : l.x,
                    y: target.role === 'main' ? ch / 2 : l.y,
                    width: target.role === 'main' ? cw : l.width,
                    height: target.role === 'main' ? ch : Math.round((l.width * img.naturalHeight) / Math.max(1, img.naturalWidth)),
                  }
                : l
            )
          );
          setYuNetModal((prev) => ({ ...prev, open: false }));
          setTimeout(() => commitHistory(), 40);
          showToast('Usunięto kadrowanie — przywrócono pełne oryginalne zdjęcie.');
          return;
        }

        const cropPixW = Math.max(1, cropBox.w * img.naturalWidth);
        const cropPixH = Math.max(1, cropBox.h * img.naturalHeight);

        let nextCanvasW = canvasWidth;
        let nextCanvasH = canvasHeight;
        let nextTemplateId = activeTemplateId;

        if (aspect) {
          nextCanvasW = aspect.width;
          nextCanvasH = aspect.height;
          nextTemplateId = aspect.templateId;
        } else {
          const sc = Math.min(1, 1200 / Math.max(cropPixW, cropPixH));
          nextCanvasW = Math.max(120, Math.round(cropPixW * sc));
          nextCanvasH = Math.max(120, Math.round(cropPixH * sc));
          nextTemplateId = 'original';
        }

        if (target.role === 'main' || target.role === 'extracted-bg') {
          setActiveTemplateId(nextTemplateId);
          setCanvasWidth(nextCanvasW);
          setCanvasHeight(nextCanvasH);
        }

        setLayers((prev) =>
          prev.map((l) => {
            if (l.id !== layerId || l.type !== 'photo') return l;
            if (l.role === 'main' || l.role === 'extracted-bg') {
              return {
                ...l,
                cropBox,
                x: nextCanvasW / 2,
                y: nextCanvasH / 2,
                width: nextCanvasW,
                height: nextCanvasH,
                rotation: 0,
              };
            }
            const layerAspect = cropPixH / Math.max(1, cropPixW);
            return {
              ...l,
              cropBox,
              height: Math.max(40, Math.round(l.width * layerAspect)),
            };
          })
        );

        setYuNetModal((prev) => ({ ...prev, open: false }));
        setTimeout(() => commitHistory(), 40);
        showToast(
          aspect
            ? `Zastosowano niedestrukcyjne kadrowanie do twarzy (${aspect.label}). Oryginał zachowany.`
            : 'Zastosowano niedestrukcyjne kadrowanie. Oryginał zachowany.'
        );
      } catch {
        showToast('Nie udało się zastosować kadrowania.', 'error');
      }
    },
    [layers, ensureImageLoaded, canvasWidth, canvasHeight, activeTemplateId, commitHistory, showToast]
  );

  // Local ONNX Face Landmark Detection (YuNet) for Twarz i cera
  const handleDetectFaceLocal = useCallback(async () => {
    const targetPhoto =
      (selectedLayerId
        ? layers.find((l): l is PhotoLayer => l.id === selectedLayerId && l.type === 'photo')
        : undefined) ??
      layers.find(
        (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
      ) ??
      layers.find((l): l is PhotoLayer => l.type === 'photo');

    if (!targetPhoto) {
      showToast('Brak warstwy zdjęcia do analizy twarzy.', 'error');
      return;
    }

    setIsBusy(true);
    setBusyProgress({ stage: 'Wykrywanie twarzy lokalnie (YuNet ONNX)...', percent: 45 });
    try {
      const res = await detectFacesYuNet(targetPhoto.imageSrc, { scoreThreshold: 0.35 });
      if (res.faces.length === 0) {
        setLandmarks((prev) => ({ ...prev, detected: false }));
        showToast(
          'Nie wykryto wyraźnej twarzy (YuNet ONNX). Użyj siatki ręcznej lub narzędzia „Kadruj do twarzy”.',
          'info'
        );
        return;
      }

      const aspect = targetPhoto.width / Math.max(1, targetPhoto.height);
      const detectedPersons = res.faces.map((f, idx) =>
        createFacePersonFromYuNet(f, idx, aspect)
      );
      const primary = detectedPersons[0];

      setLandmarks((prev) => ({
        detected: true,
        faceCenterX: primary.faceCenterX,
        faceCenterY: primary.faceCenterY,
        faceRadiusX: primary.faceRadiusX,
        faceRadiusY: primary.faceRadiusY,
        leftEyeX: primary.leftEyeX,
        leftEyeY: primary.leftEyeY,
        rightEyeX: primary.rightEyeX,
        rightEyeY: primary.rightEyeY,
        eyeRadius: primary.eyeRadius,
        noseX: primary.noseX,
        noseY: primary.noseY,
        mouthX: primary.mouthX,
        mouthY: primary.mouthY,
        mouthWidth: primary.mouthWidth,
        mouthHeight: primary.mouthHeight,
        chinY: primary.chinY,
        faces: detectedPersons,
        activeFaceId: detectedPersons.length > 1 ? 'all' : primary.id,
        showMesh: true,
        maskPreviewLayer: prev.maskPreviewLayer ?? 'none',
      }));
      setShowFaceGuides(true);
      showToast(
        detectedPersons.length > 1
          ? `Wykryto ${detectedPersons.length} twarzy z gęstą siatką 76 pkt (YuNet ONNX, ${Math.round(res.inferenceMs)} ms).`
          : `Wykryto twarz i gęstą siatkę 76 pkt (YuNet ONNX, ${Math.round(res.inferenceMs)} ms).`
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Błąd lokalnej detekcji twarzy YuNet.', 'error');
    } finally {
      setIsBusy(false);
      setBusyProgress(null);
    }
  }, [layers, selectedLayerId, showToast]);

  const handleSelectLeftModule = useCallback((m: LeftModuleId) => {
    setLeftModule(m);
    if (m === 'presets') {
      setRightTab('develop');
    }
  }, []);

  const handleApplyLightroomPreset = useCallback(
    (vals: Partial<LightroomSettings>) => {
      const base: LightroomSettings = JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM));
      setLightroom((prev) => ({
        ...base,
        denoiseMode: prev.denoiseMode,
        denoiseAmount: prev.denoiseAmount,
        studioLights: prev.studioLights ?? [],
        ...vals,
        hsl: vals.hsl ? { ...base.hsl, ...vals.hsl } : base.hsl,
      }));
      setTimeout(() => commitHistory(), 20);
    },
    [commitHistory]
  );

  // Add Text Layer
  const handleAddText = useCallback(
    (tpl?: TextTemplate) => {
      const baseStyle = tpl ? tpl.style : BUILTIN_TEXT_TEMPLATES[0].style;
      const layer: TextLayer = {
        id: makeId('txt'),
        name: tpl ? tpl.name : 'Nowy napis',
        type: 'text',
        visible: true,
        locked: false,
        opacity: 100,
        blendMode: 'source-over',
        x: canvasWidth / 2,
        y: canvasHeight / 2,
        width: Math.min(canvasWidth * 0.72, 540),
        height: Math.max(84, baseStyle.fontSize * 1.4),
        rotation: 0,
        ...baseStyle,
        text: tpl ? tpl.style.text : 'TWÓJ NAGŁÓWEK',
      };
      setLayers((prev) => [...prev, layer]);
      setSelectedLayerId(layer.id);
      setLeftModule('text');
      setTimeout(() => commitHistory(), 20);
    },
    [canvasWidth, canvasHeight, commitHistory]
  );

  // Add Canva Element Layer
  const handleAddElement = useCallback(
    (item: CanvaElementCatalogItem) => {
      const scaleF = Math.min(canvasWidth, canvasHeight) / 1000;
      const layer: ElementLayer = {
        id: makeId('el'),
        name: item.name,
        type: 'element',
        shape: item.shape,
        visible: true,
        locked: false,
        opacity: 100,
        blendMode: 'source-over',
        x: canvasWidth / 2,
        y: canvasHeight / 2,
        width: Math.round(item.defaultWidth * Math.max(0.75, scaleF)),
        height: Math.round(item.defaultHeight * Math.max(0.75, scaleF)),
        rotation: 0,
        fill: item.defaultFill,
        stroke: item.defaultStroke,
        strokeWidth: item.defaultStrokeWidth,
        cornerRadius: 20,
        polygonSides: item.shape === 'hexagon' ? 6 : item.shape === 'polygon' ? 5 : undefined,
        starPoints: item.shape === 'star' ? 5 : undefined,
        starInnerRatio: item.shape === 'star' ? 44 : undefined,
        flipX: false,
        flipY: false,
        shadowBlur: 12,
        shadowColor: 'rgba(0,0,0,0.35)',
        labelText: item.defaultLabel,
        labelColor: item.defaultLabelColor,
      };
      setLayers((prev) => [...prev, layer]);
      setSelectedLayerId(layer.id);
      setLeftModule('elements');
      setTimeout(() => commitHistory(), 20);
    },
    [canvasWidth, canvasHeight, commitHistory]
  );

  // Update layer helper (auto-scales TextLayer bounds when fontSize changes up to 1000px)
  const handleUpdateLayer = useCallback((id: string, patch: Partial<EditorLayer>) => {
    setLayers((prev) =>
      prev.map((l) => {
        if (l.id !== id) return l;
        if (l.type === 'text') {
          const tPatch = patch as Partial<TextLayer>;
          if (
            typeof tPatch.fontSize === 'number' &&
            tPatch.width === undefined &&
            tPatch.height === undefined &&
            l.fontSize > 0
          ) {
            const ratio = tPatch.fontSize / l.fontSize;
            return {
              ...l,
              ...tPatch,
              width: Math.max(80, Math.round(l.width * ratio)),
              height: Math.max(40, Math.round(l.height * ratio)),
            } as EditorLayer;
          }
        }
        return { ...l, ...patch } as EditorLayer;
      })
    );
  }, []);

  // Reorder layers in stack (up = closer to front = higher index in array)
  const handleMoveLayer = useCallback(
    (id: string, direction: 'up' | 'down') => {
      setLayers((prev) => {
        const idx = prev.findIndex((l) => l.id === id);
        if (idx === -1) return prev;
        const target = direction === 'up' ? idx + 1 : idx - 1;
        if (target < 0 || target >= prev.length) return prev;
        const copy = [...prev];
        const [item] = copy.splice(idx, 1);
        copy.splice(target, 0, item);
        return copy;
      });
      setTimeout(() => commitHistory(), 20);
    },
    [commitHistory]
  );

  const handleReorderLayer = useCallback(
    (fromId: string, toId: string) => {
      setLayers((prev) => {
        const fromIdx = prev.findIndex((l) => l.id === fromId);
        const toIdx = prev.findIndex((l) => l.id === toId);
        if (fromIdx === -1 || toIdx === -1) return prev;
        const copy = [...prev];
        const [moved] = copy.splice(fromIdx, 1);
        copy.splice(toIdx, 0, moved);
        return copy;
      });
      setTimeout(() => commitHistory(), 20);
    },
    [commitHistory]
  );

  const handleDuplicateLayer = useCallback(
    (id: string) => {
      const target = layers.find((l) => l.id === id);
      if (!target) return;
      const dup: EditorLayer = {
        ...JSON.parse(JSON.stringify(target)),
        id: makeId(target.type),
        name: `${target.name} (kopia)`,
        x: target.x + 28,
        y: target.y + 28,
      };
      setLayers((prev) => [...prev, dup]);
      setSelectedLayerId(dup.id);
      setTimeout(() => commitHistory(), 20);
    },
    [layers, commitHistory]
  );

  const handleDeleteLayer = useCallback(
    (id: string) => {
      const target = layers.find((l) => l.id === id);
      if (!target || target.locked) return;
      if (target.type === 'photo' && layers.length <= 1) return;
      setLayers((prev) => prev.filter((l) => l.id !== id));
      if (selectedLayerId === id) setSelectedLayerId(null);
      if (maskBrush.layerId === id) {
        setMaskBrush((prev) => ({ ...prev, active: false, layerId: null }));
      }
      setTimeout(() => commitHistory(), 20);
      showToast(
        target.type === 'text' ? 'Usunięto napis.' : `Usunięto warstwę „${target.name}”.`
      );
    },
    [layers, selectedLayerId, maskBrush.layerId, commitHistory, showToast]
  );

  const handleDeleteBackgroundLayer = useCallback(() => {
    setBgEyedropperActive(false);
    setBackground((prev) => ({
      ...prev,
      mode: 'transparent',
      visible: true,
      imageSrc: undefined,
      imageName: undefined,
    }));
    setTimeout(() => commitHistory(), 20);
    showToast('Usunięto Warstwę Tło. Widoczny jest bazowy Canvas (szachownica).');
  }, [commitHistory, showToast]);

  // Layer Mask Handlers ("Maska warstwy" for PhotoLayers)
  const handleStartMaskEdit = useCallback(
    async (layerId: string, fillVisible = true) => {
      const target = layers.find((l): l is PhotoLayer => l.id === layerId && l.type === 'photo');
      if (!target) {
        showToast('Wybierz warstwę zdjęcia, aby użyć maski warstwy.', 'error');
        return;
      }
      setBgEyedropperActive(false);
      setSelectedLayerId(target.id);

      if (!target.maskSrc) {
        const maskUrl = createInitialMaskDataUrl(target.width, target.height, fillVisible);
        await ensureImageLoaded(maskUrl).catch(() => {});
        handleUpdateLayer(target.id, { maskSrc: maskUrl, maskEnabled: true });
        setTimeout(() => commitHistory(), 25);
        showToast(
          fillVisible
            ? `Dodano maskę do warstwy „${target.name}”. Maluj pędzlem, aby ukrywać fragmenty.`
            : `Dodano pustą maskę do „${target.name}”. Maluj pędzlem, aby odkrywać fragmenty.`
        );
      } else if (target.maskEnabled === false) {
        handleUpdateLayer(target.id, { maskEnabled: true });
      }

      setMaskBrush((prev) => ({
        ...prev,
        active: true,
        layerId: target.id,
        mode: !target.maskSrc && !fillVisible ? 'reveal' : prev.mode,
      }));
    },
    [layers, ensureImageLoaded, handleUpdateLayer, commitHistory, showToast]
  );

  const handleInvertLayerMask = useCallback(
    async (layerId: string) => {
      const target = layers.find((l): l is PhotoLayer => l.id === layerId && l.type === 'photo');
      if (!target || !target.maskSrc) return;
      try {
        const inverted = await invertMaskDataUrl(target.maskSrc, target.width, target.height);
        await ensureImageLoaded(inverted).catch(() => {});
        handleUpdateLayer(target.id, { maskSrc: inverted, maskEnabled: true });
        setTimeout(() => commitHistory(), 25);
        showToast('Odwrócono maskę warstwy.');
      } catch {
        showToast('Nie udało się odwrócić maski.', 'error');
      }
    },
    [layers, ensureImageLoaded, handleUpdateLayer, commitHistory, showToast]
  );

  const handleResetLayerMask = useCallback(
    async (layerId: string, fillVisible: boolean) => {
      const target = layers.find((l): l is PhotoLayer => l.id === layerId && l.type === 'photo');
      if (!target) return;
      const maskUrl = createInitialMaskDataUrl(target.width, target.height, fillVisible);
      await ensureImageLoaded(maskUrl).catch(() => {});
      handleUpdateLayer(target.id, { maskSrc: maskUrl, maskEnabled: true });
      setMaskBrush((prev) => ({
        ...prev,
        mode: fillVisible ? 'hide' : 'reveal',
      }));
      setTimeout(() => commitHistory(), 25);
      showToast(fillVisible ? 'Odkryto całą warstwę w masce.' : 'Ukryto całą warstwę w masce.');
    },
    [layers, ensureImageLoaded, handleUpdateLayer, commitHistory, showToast]
  );

  const handleRemoveLayerMask = useCallback(
    (layerId: string) => {
      handleUpdateLayer(layerId, { maskSrc: undefined, maskEnabled: undefined });
      if (maskBrush.layerId === layerId) {
        setMaskBrush((prev) => ({ ...prev, active: false, layerId: null }));
      }
      setTimeout(() => commitHistory(), 25);
      showToast('Usunięto maskę warstwy.');
    },
    [handleUpdateLayer, maskBrush.layerId, commitHistory, showToast]
  );

  // Stwórz z AI (gemini-nano-banana-2.1) placement handlers
  const handleAddAiLayer = useCallback(
    async (dataUrl: string, name: string) => {
      try {
        const img = await ensureImageLoaded(dataUrl);
        const maxW = canvasWidth * 0.84;
        const maxH = canvasHeight * 0.84;
        const scale = Math.min(maxW / Math.max(1, img.naturalWidth), maxH / Math.max(1, img.naturalHeight), 1);
        const w = Math.max(80, Math.round(img.naturalWidth * scale));
        const h = Math.max(80, Math.round(img.naturalHeight * scale));

        const newLayer: PhotoLayer = {
          id: makeId('aiimg'),
          name: name || 'Obraz AI',
          type: 'photo',
          role: 'overlay',
          imageSrc: dataUrl,
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: canvasWidth / 2,
          y: canvasHeight / 2,
          width: w,
          height: h,
          rotation: 0,
          applyDevelop: false,
          applyRetouch: false,
        };
        setLayers((prev) => [...prev, newLayer]);
        setSelectedLayerId(newLayer.id);
        setRightTab('layers');
        setTimeout(() => commitHistory(), 30);
        showToast('Dodano wygenerowany obraz AI jako nową warstwę.');
      } catch {
        showToast('Nie udało się wczytać wygenerowanego obrazu.', 'error');
      }
    },
    [ensureImageLoaded, canvasWidth, canvasHeight, commitHistory, showToast]
  );

  const handleReplaceLayerWithAi = useCallback(
    async (layerId: string, dataUrl: string) => {
      try {
        const img = await ensureImageLoaded(dataUrl);
        setLayers((prev) =>
          prev.map((l) => {
            if (l.id !== layerId || l.type !== 'photo') return l;
            const aspect = img.naturalHeight / Math.max(1, img.naturalWidth);
            const nextHeight = Math.max(60, Math.round(l.width * aspect));
            return {
              ...l,
              imageSrc: dataUrl,
              cutoutSrc: undefined,
              useCutout: false,
              maskSrc: undefined,
              maskEnabled: undefined,
              height: nextHeight,
            };
          })
        );
        setSelectedLayerId(layerId);
        setTimeout(() => commitHistory(), 30);
        showToast('Zastąpiono wybraną warstwę obrazem wygenerowanym przez AI.');
      } catch {
        showToast('Nie udało się zastąpić warstwy obrazem AI.', 'error');
      }
    },
    [ensureImageLoaded, commitHistory, showToast]
  );

  const handleSetAiBackgroundImage = useCallback(
    async (dataUrl: string, name: string) => {
      try {
        await ensureImageLoaded(dataUrl);
        setBackground((prev) => ({
          ...prev,
          mode: 'image',
          visible: true,
          imageSrc: dataUrl,
          imageName: name || 'Tło AI',
        }));
        setTimeout(() => commitHistory(), 30);
        showToast('Ustawiono obraz AI jako Warstwę Tło.');
      } catch {
        showToast('Nie udało się ustawić obrazu AI jako tła.', 'error');
      }
    },
    [ensureImageLoaded, commitHistory, showToast]
  );

  const handleOpenAiAsNewProject = useCallback(
    async (dataUrl: string, name: string) => {
      const newPhoto: SamplePhoto = {
        id: makeId('ai'),
        name: name || 'Projekt AI',
        src: dataUrl,
        category: 'Import',
        cameraMeta: 'Stwórz z AI · Nano Banana 2.1',
      };
      setPhotos((prev) => [newPhoto, ...prev]);
      await initializePhotoWorkspace(newPhoto);
      showToast('Otwarto obraz AI jako nowy projekt na płótnie.');
    },
    [initializePhotoWorkspace, showToast]
  );

  const handleCaptureFullCanvas = useCallback(() => {
    if (!latestCanvasRef.current) return null;
    try {
      return latestCanvasRef.current.toDataURL('image/png');
    } catch {
      return null;
    }
  }, []);

  // Full-resolution PNG / JPG Export (uses identical Denoise + Retouch + Lightroom pipeline at target export scale)
  const handleExport = useCallback(
    (format: 'png' | 'jpeg', quality: number, scale: number, fileName: string) => {
      const outW = Math.round(canvasWidth * scale);
      const outH = Math.round(canvasHeight * scale);
      const exportCanvas = document.createElement('canvas');
      exportCanvas.width = outW;
      exportCanvas.height = outH;
      const ctx = exportCanvas.getContext('2d')!;
      ctx.save();
      ctx.scale(scale, scale);

      const activeDenoiseMode = lightroom.denoiseMode ?? 'standard';
      const activeDenoiseAmt = lightroom.denoiseAmount ?? 0;
      const exportPhotoMap = new Map<string, HTMLCanvasElement>();
      const exportWorkingMax = Math.max(1080, Math.round(Math.max(outW, outH)));

      for (const layer of layers) {
        if (layer.type !== 'photo') continue;
        const src = layer.useCutout && layer.cutoutSrc ? layer.cutoutSrc : layer.imageSrc;
        const img = imageCacheRef.current.get(src);
        if (!img) continue;
        const denoisedSource =
          layer.applyDevelop && activeDenoiseAmt > 0
            ? getCachedDenoise(src, activeDenoiseMode)?.canvas ?? null
            : null;
        let processed = buildProcessedPhotoCanvas(
          img,
          lightroom,
          retouch,
          landmarks,
          Boolean(layer.applyDevelop),
          Boolean(layer.applyRetouch),
          exportWorkingMax,
          layer.cropBox,
          denoisedSource,
          imageCacheRef.current
        );
        if (layer.applyDevelop && (lightroom.studioLights?.length ?? 0) > 0) {
          const maskSource = photoMaskMap.get(layer.id) ?? null;
          const hasMask = Boolean(
            maskSource ||
              (layer.useCutout && layer.cutoutSrc) ||
              hasCanvasAlphaTransparency(processed)
          );
          processed = applyStudioRelightToCanvas(processed, lightroom.studioLights, {
            maskSource,
            hasSubjectMask: hasMask,
            maxWorkingDim: exportWorkingMax,
          });
        }
        exportPhotoMap.set(layer.id, processed);
      }

      // Render into temporary full canvas then scale cleanly
      const tempCanvas = document.createElement('canvas');
      const isTransparentCanvas =
        background.mode === 'transparent' ||
        background.mode === 'photo' ||
        background.visible === false;
      renderCompositionToCanvas({
        targetCanvas: tempCanvas,
        width: canvasWidth,
        height: canvasHeight,
        background:
          format === 'jpeg' && isTransparentCanvas
            ? { ...background, mode: 'solid', visible: true, solidColor: '#FFFFFF' }
            : background,
        bgImageEl,
        layers,
        processedPhotoMap: exportPhotoMap,
        photoMaskMap,
        studioLights: lightroom.studioLights,
        forExport: true,
      });
      ctx.drawImage(tempCanvas, 0, 0);
      ctx.restore();

      const mime = format === 'png' ? 'image/png' : 'image/jpeg';
      const url = exportCanvas.toDataURL(mime, quality);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileName}.${format === 'jpeg' ? 'jpg' : 'png'}`;
      a.click();
      persistCurrentProjectRef.current(true);
      showToast(`Zapisano eksport: ${fileName}.${format === 'jpeg' ? 'jpg' : 'png'} (${outW}×${outH} px)`);
    },
    [
      canvasWidth,
      canvasHeight,
      background,
      bgImageEl,
      layers,
      lightroom,
      retouch,
      landmarks,
      photoMaskMap,
      showToast,
    ]
  );

  // Multi-Format Social Media ZIP Export
  const handleExportMultiFormat = useCallback(
    async (
      templateIds: string[],
      format: 'png' | 'jpeg',
      quality: number,
      fileNamePrefix: string
    ) => {
      const targets = CANVAS_TEMPLATES.filter((t) => templateIds.includes(t.id));
      if (targets.length === 0) return;

      const activeDenoiseMode = lightroom.denoiseMode ?? 'standard';
      const activeDenoiseAmt = lightroom.denoiseAmount ?? 0;
      const exportPhotoMap = new Map<string, HTMLCanvasElement>();
      const maxDim = Math.max(1200, ...targets.map((t) => Math.max(t.width, t.height)));

      for (const layer of layers) {
        if (layer.type !== 'photo') continue;
        const src = layer.useCutout && layer.cutoutSrc ? layer.cutoutSrc : layer.imageSrc;
        const img = imageCacheRef.current.get(src);
        if (!img) continue;
        const denoisedSource =
          layer.applyDevelop && activeDenoiseAmt > 0
            ? getCachedDenoise(src, activeDenoiseMode)?.canvas ?? null
            : null;
        let processed = buildProcessedPhotoCanvas(
          img,
          lightroom,
          retouch,
          landmarks,
          Boolean(layer.applyDevelop),
          Boolean(layer.applyRetouch),
          maxDim,
          layer.cropBox,
          denoisedSource,
          imageCacheRef.current
        );
        if (layer.applyDevelop && (lightroom.studioLights?.length ?? 0) > 0) {
          const maskSource = photoMaskMap.get(layer.id) ?? null;
          const hasMask = Boolean(
            maskSource ||
              (layer.useCutout && layer.cutoutSrc) ||
              hasCanvasAlphaTransparency(processed)
          );
          processed = applyStudioRelightToCanvas(processed, lightroom.studioLights, {
            maskSource,
            hasSubjectMask: hasMask,
            maxWorkingDim: maxDim,
          });
        }
        exportPhotoMap.set(layer.id, processed);
      }

      const ext = format === 'jpeg' ? 'jpg' : 'png';
      const isTransparentCanvas =
        background.mode === 'transparent' ||
        background.mode === 'photo' ||
        background.visible === false;
      const effectiveBg =
        format === 'jpeg' && isTransparentCanvas
          ? { ...background, mode: 'solid' as const, visible: true, solidColor: '#FFFFFF' }
          : background;

      const zipFiles: Array<{ name: string; data: Uint8Array }> = [];
      for (const tpl of targets) {
        const nextW = tpl.width;
        const nextH = tpl.height;
        const scaledLayers = layers.map((layer) => {
          if (layer.type === 'photo' && (layer.role === 'main' || layer.role === 'extracted-bg')) {
            const imgW = originalImageEl?.naturalWidth ?? layer.width;
            const imgH = originalImageEl?.naturalHeight ?? layer.height;
            const s =
              tpl.id === 'original'
                ? Math.min(nextW / imgW, nextH / imgH)
                : Math.max(nextW / imgW, nextH / imgH);
            return {
              ...layer,
              x: nextW / 2,
              y: nextH / 2,
              width: Math.round(imgW * s),
              height: Math.round(imgH * s),
            };
          }
          const rx = layer.x / Math.max(1, canvasWidth);
          const ry = layer.y / Math.max(1, canvasHeight);
          const scaleFactor = Math.min(nextW / Math.max(1, canvasWidth), nextH / Math.max(1, canvasHeight));
          if (layer.type === 'text') {
            return {
              ...layer,
              x: rx * nextW,
              y: ry * nextH,
              width: layer.width * scaleFactor,
              height: layer.height * scaleFactor,
              fontSize: Math.max(16, Math.round(layer.fontSize * scaleFactor)),
            };
          }
          return {
            ...layer,
            x: rx * nextW,
            y: ry * nextH,
            width: layer.width * scaleFactor,
            height: layer.height * scaleFactor,
          };
        });

        const outCanvas = document.createElement('canvas');
        renderCompositionToCanvas({
          targetCanvas: outCanvas,
          width: nextW,
          height: nextH,
          background: effectiveBg,
          bgImageEl,
          layers: scaledLayers,
          processedPhotoMap: exportPhotoMap,
          photoMaskMap,
          studioLights: lightroom.studioLights,
          forExport: true,
        });
        const data = await canvasToUint8Array(outCanvas, format, quality);
        zipFiles.push({
          name: `${fileNamePrefix}-${tpl.id}-${nextW}x${nextH}.${ext}`,
          data,
        });
      }

      const zipBlob = createZipBlob(zipFiles);
      const url = URL.createObjectURL(zipBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${fileNamePrefix}-social.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`Wyeksportowano ${zipFiles.length} formatów Social Media do paczki ZIP.`);
    },
    [
      canvasWidth,
      canvasHeight,
      background,
      bgImageEl,
      layers,
      lightroom,
      retouch,
      landmarks,
      originalImageEl,
      photoMaskMap,
      showToast,
    ]
  );

  // Throttled live histogram update when canvas renders + keep ref for project thumbnails
  const histThrottleRef = useRef<number>(0);
  const handleRenderedCanvas = useCallback((canvas: HTMLCanvasElement) => {
    latestCanvasRef.current = canvas;
    const now = performance.now();
    if (now - histThrottleRef.current < 140) return;
    histThrottleRef.current = now;
    setHistogram(computeHistogram(canvas));
  }, []);

  const activePhoto = photos.find((p) => p.id === activePhotoId) ?? photos[0];
  const activeTemplate =
    CANVAS_TEMPLATES.find((t) => t.id === activeTemplateId) ?? CANVAS_TEMPLATES[0];
  const selectedLayer = layers.find((l) => l.id === selectedLayerId) ?? null;
  const grabCutTargetLayer =
    (selectedLayer?.type === 'photo' ? (selectedLayer as PhotoLayer) : null) ??
    layers.find(
      (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
    ) ??
    layers.find((l): l is PhotoLayer => l.type === 'photo') ??
    null;
  const hasCutout = layers.some((l) => l.type === 'photo' && (l.useCutout || Boolean(l.maskSrc)));
  const hasSubjectMask = useMemo(() => {
    if (!grabCutTargetLayer) return false;
    if (grabCutTargetLayer.maskSrc && grabCutTargetLayer.maskEnabled !== false) return true;
    if (grabCutTargetLayer.useCutout && grabCutTargetLayer.cutoutSrc) return true;
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _v = imageCacheVersion;
    const img = imageCacheRef.current.get(grabCutTargetLayer.imageSrc);
    return hasCanvasAlphaTransparency(img);
  }, [grabCutTargetLayer, imageCacheVersion]);

  const denoiseTargetSrc = grabCutTargetLayer
    ? grabCutTargetLayer.useCutout && grabCutTargetLayer.cutoutSrc
      ? grabCutTargetLayer.cutoutSrc
      : grabCutTargetLayer.imageSrc
    : null;
  const denoiseSourceImageEl = denoiseTargetSrc
    ? imageCacheRef.current.get(denoiseTargetSrc) ?? originalImageEl
    : originalImageEl;
  const denoiseMode = lightroom.denoiseMode ?? 'standard';
  const denoiseAmount = lightroom.denoiseAmount ?? 0;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const _denoiseTickRead = denoiseCacheTick;
  const denoiseCachedResult = denoiseTargetSrc
    ? getCachedDenoise(denoiseTargetSrc, denoiseMode)
    : null;

  const handleRunDenoise = useCallback(
    async (modeOverride?: DenoiseMode, commitAfter = false) => {
      if (!denoiseTargetSrc) {
        showToast('Wybierz warstwę ze zdjęciem, aby zastosować odszumianie.', 'error');
        return;
      }
      const modeToRun = modeOverride ?? denoiseMode;
      denoiseAbortRef.current?.abort();
      const controller = new AbortController();
      denoiseAbortRef.current = controller;

      setDenoiseError(null);
      setDenoiseProcessing(true);
      setDenoiseProgress({
        stage: modeToRun === 'ai' ? 'Przygotowanie modelu NAFNet AI...' : 'Uruchamianie OpenCV...',
        percent: 5,
      });

      try {
        const res = await computeAndCacheDenoise(
          denoiseTargetSrc,
          modeToRun,
          (p) => setDenoiseProgress(p),
          controller.signal
        );
        if (controller.signal.aborted) return;
        setDenoiseCacheTick((t) => t + 1);
        if (commitAfter) {
          setTimeout(() => commitHistory(), 20);
        }
        showToast(`Odszumianie gotowe: ${res.engineLabel} (${res.elapsedMs} ms)`);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return;
        }
        const msg = err instanceof Error ? err.message : 'Błąd podczas odszumiania obrazu.';
        setDenoiseError(msg);
        showToast(msg, 'error');
      } finally {
        if (denoiseAbortRef.current === controller) {
          denoiseAbortRef.current = null;
          setDenoiseProcessing(false);
          setDenoiseProgress(null);
        }
      }
    },
    [denoiseTargetSrc, denoiseMode, commitHistory, showToast]
  );

  // Hydrate cached denoise automatically when opening a saved project or Undo/Redo with denoiseAmount > 0
  const autoHydrateKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!denoiseTargetSrc || denoiseAmount <= 0 || denoiseProcessing) return;
    if (getCachedDenoise(denoiseTargetSrc, denoiseMode)) return;
    const key = `${denoiseMode}::${denoiseTargetSrc}`;
    if (autoHydrateKeyRef.current === key) return;
    autoHydrateKeyRef.current = key;
    const timer = window.setTimeout(() => {
      handleRunDenoise(denoiseMode, false);
    }, 260);
    return () => window.clearTimeout(timer);
  }, [denoiseTargetSrc, denoiseMode, denoiseAmount, denoiseProcessing, handleRunDenoise]);

  const handleCancelDenoise = useCallback(() => {
    if (denoiseDebounceRef.current) {
      window.clearTimeout(denoiseDebounceRef.current);
      denoiseDebounceRef.current = null;
    }
    denoiseAbortRef.current?.abort();
    denoiseAbortRef.current = null;
    setDenoiseProcessing(false);
    setDenoiseProgress(null);
    showToast('Anulowano przetwarzanie odszumiania.');
  }, [showToast]);

  const handleChangeDenoiseMode = useCallback(
    (nextMode: DenoiseMode) => {
      setDenoiseError(null);
      denoiseAbortRef.current?.abort();
      setLightroom((prev) => ({ ...prev, denoiseMode: nextMode }));
      if (denoiseTargetSrc && (lightroom.denoiseAmount ?? 0) > 0) {
        if (!getCachedDenoise(denoiseTargetSrc, nextMode)) {
          autoHydrateKeyRef.current = `${nextMode}::${denoiseTargetSrc}`;
          setTimeout(() => handleRunDenoise(nextMode, true), 30);
        } else {
          setDenoiseCacheTick((t) => t + 1);
          setTimeout(() => commitHistory(), 20);
        }
      }
    },
    [denoiseTargetSrc, lightroom.denoiseAmount, handleRunDenoise, commitHistory]
  );

  const handleChangeDenoiseAmount = useCallback(
    (amt: number) => {
      setLightroom((prev) => ({ ...prev, denoiseAmount: amt }));
      if (amt > 0 && denoiseTargetSrc && !getCachedDenoise(denoiseTargetSrc, denoiseMode)) {
        if (denoiseDebounceRef.current) window.clearTimeout(denoiseDebounceRef.current);
        denoiseDebounceRef.current = window.setTimeout(() => {
          autoHydrateKeyRef.current = `${denoiseMode}::${denoiseTargetSrc}`;
          handleRunDenoise(denoiseMode, false);
        }, denoiseMode === 'standard' ? 240 : 420);
      }
    },
    [denoiseTargetSrc, denoiseMode, handleRunDenoise]
  );

  const handleApplyDenoise = useCallback(() => {
    if ((lightroom.denoiseAmount ?? 0) === 0) {
      setLightroom((prev) => ({ ...prev, denoiseAmount: 65 }));
    }
    if (denoiseTargetSrc && getCachedDenoise(denoiseTargetSrc, denoiseMode)) {
      setDenoiseCacheTick((t) => t + 1);
      setTimeout(() => commitHistory(), 20);
      showToast('Zastosowano odszumianie.');
      return;
    }
    autoHydrateKeyRef.current = denoiseTargetSrc ? `${denoiseMode}::${denoiseTargetSrc}` : null;
    handleRunDenoise(denoiseMode, true);
  }, [lightroom.denoiseAmount, denoiseTargetSrc, denoiseMode, commitHistory, handleRunDenoise, showToast]);

  const handleResetDenoise = useCallback(() => {
    if (denoiseDebounceRef.current) {
      window.clearTimeout(denoiseDebounceRef.current);
      denoiseDebounceRef.current = null;
    }
    denoiseAbortRef.current?.abort();
    setDenoiseError(null);
    setLightroom((prev) => ({ ...prev, denoiseAmount: 0 }));
    setTimeout(() => commitHistory(), 20);
    showToast('Zresetowano ustawienia odszumiania (0%).');
  }, [commitHistory, showToast]);

  // Studio Lighting (Relight) Handlers — max 3 lights, non-destructive
  const handleAddStudioLight = useCallback(() => {
    const current = lightroom.studioLights ?? [];
    if (current.length >= 3) {
      showToast('Możesz dodać maksymalnie 3 źródła światła na jedno zdjęcie.', 'info');
      return;
    }
    const created = createDefaultStudioLight(current.length, 'spot', landmarks);
    setLightroom((prev) => ({
      ...prev,
      studioLights: [...(prev.studioLights ?? []), created],
    }));
    setSelectedLightId(created.id);
    setTimeout(() => commitHistory(), 20);
  }, [lightroom.studioLights, landmarks, commitHistory, showToast]);

  const handleUpdateStudioLight = useCallback((id: string, patch: Partial<StudioLight>) => {
    setLightroom((prev) => ({
      ...prev,
      studioLights: (prev.studioLights ?? []).map((l) =>
        l.id === id ? { ...l, ...patch } : l
      ),
    }));
  }, []);

  const handleDeleteStudioLight = useCallback(
    (id: string) => {
      const remaining = (lightroom.studioLights ?? []).filter((l) => l.id !== id);
      setLightroom((prev) => ({
        ...prev,
        studioLights: (prev.studioLights ?? []).filter((l) => l.id !== id),
      }));
      setSelectedLightId((prev) => (prev === id ? remaining[0]?.id ?? null : prev));
      setTimeout(() => commitHistory(), 20);
    },
    [lightroom.studioLights, commitHistory]
  );

  const handleApplyStudioLightPreset = useCallback(
    (presetId: StudioLightPreset['id']) => {
      const preset = STUDIO_LIGHT_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      const built = preset.buildLights(landmarks).slice(0, 3);
      setLightroom((prev) => ({
        ...prev,
        studioLights: built,
      }));
      setSelectedLightId(built[0]?.id ?? null);
      setTimeout(() => commitHistory(), 20);
      if (preset.requiresMask && !hasSubjectMask) {
        showToast(
          'Brak maski postaci — użyj „Usuń tło” lub „GrabCut” albo wczytaj PNG z przezroczystością, aby zobaczyć światło konturowe.',
          'info'
        );
      } else {
        showToast(`Zastosowano oświetlenie: ${preset.name}.`);
      }
    },
    [landmarks, hasSubjectMask, commitHistory, showToast]
  );

  // Independent Adjustment Masks Handlers
  const handleAddAdjMask = useCallback(
    async (source: AdjustmentMaskSource) => {
      const targetLayer = grabCutTargetLayer;
      if (!targetLayer) {
        showToast('Brak warstwy zdjęcia dla maski korekcyjnej.', 'error');
        return;
      }
      const nextMask = createDefaultAdjustmentMask(source, (lightroom.adjustmentMasks ?? []).length);

      if (
        source === 'auto-sky' ||
        source === 'auto-subject' ||
        source === 'auto-face' ||
        source === 'auto-background'
      ) {
        const src = targetLayer.useCutout && targetLayer.cutoutSrc ? targetLayer.cutoutSrc : targetLayer.imageSrc;
        const img = imageCacheRef.current.get(src) ?? (await ensureImageLoaded(src).catch(() => null));
        if (!img) {
          showToast('Nie udało się wczytać zdjęcia do analizy maski.', 'error');
          return;
        }
        setGeneratingAdjSource(source);
        try {
          const autoUrl = await generateAutoAdjustmentMaskDataUrl({
            source,
            img,
            landmarks,
            imageSrc: src,
            existingLayerMask: photoMaskMap.get(targetLayer.id) ?? null,
          });
          await ensureImageLoaded(autoUrl).catch(() => {});
          nextMask.autoDataUrl = autoUrl;
        } catch (err) {
          showToast(
            err instanceof Error ? err.message : 'Nie udało się wygenerować automatycznej maski.',
            'error'
          );
          setGeneratingAdjSource(null);
          return;
        } finally {
          setGeneratingAdjSource(null);
        }
      } else if (source === 'brush') {
        const bh = Math.max(64, Math.round((512 * targetLayer.height) / Math.max(1, targetLayer.width)));
        const brushUrl = createEmptyAdjustmentBrushDataUrl(512, bh);
        await ensureImageLoaded(brushUrl).catch(() => {});
        nextMask.brushDataUrl = brushUrl;
        setMaskBrush((prev) => ({ ...prev, active: false }));
        setBgEyedropperActive(false);
        setAdjustmentBrush((prev) => ({ ...prev, active: true, maskId: nextMask.id }));
      }

      setLightroom((prev) => ({
        ...prev,
        adjustmentMasks: [...(prev.adjustmentMasks ?? []), nextMask],
      }));
      setSelectedAdjMaskId(nextMask.id);
      setTimeout(() => commitHistory(), 25);
      showToast(`Dodano maskę korekcyjną: ${nextMask.name}.`);
    },
    [grabCutTargetLayer, lightroom.adjustmentMasks, landmarks, photoMaskMap, ensureImageLoaded, commitHistory, showToast]
  );

  const handleUpdateAdjMask = useCallback((id: string, patch: Partial<AdjustmentMask>) => {
    if (patch.brushDataUrl) {
      ensureImageLoaded(patch.brushDataUrl).catch(() => {});
    }
    setLightroom((prev) => ({
      ...prev,
      adjustmentMasks: (prev.adjustmentMasks ?? []).map((m) =>
        m.id === id ? { ...m, ...patch } : m
      ),
    }));
  }, [ensureImageLoaded]);

  const handleUpdateAdjMaskValues = useCallback((id: string, patch: Partial<AdjustmentMaskValues>) => {
    setLightroom((prev) => ({
      ...prev,
      adjustmentMasks: (prev.adjustmentMasks ?? []).map((m) =>
        m.id === id ? { ...m, adjustments: { ...m.adjustments, ...patch } } : m
      ),
    }));
  }, []);

  const handleDeleteAdjMask = useCallback(
    (id: string) => {
      const remaining = (lightroom.adjustmentMasks ?? []).filter((m) => m.id !== id);
      setLightroom((prev) => ({
        ...prev,
        adjustmentMasks: remaining,
      }));
      setSelectedAdjMaskId((prev) => (prev === id ? remaining[0]?.id ?? null : prev));
      setAdjustmentBrush((prev) =>
        prev.maskId === id ? { ...prev, active: false, maskId: null } : prev
      );
      setTimeout(() => commitHistory(), 20);
    },
    [lightroom.adjustmentMasks, commitHistory]
  );

  const handleTogglePaintAdjMask = useCallback((id: string) => {
    setMaskBrush((prev) => ({ ...prev, active: false }));
    setBgEyedropperActive(false);
    setRestorationBrushActive(false);
    setSelectedAdjMaskId(id);
    setAdjustmentBrush((prev) => ({
      ...prev,
      active: !(prev.active && prev.maskId === id),
      maskId: id,
    }));
  }, []);

  const handleResetAdjMaskValues = useCallback(
    (id: string) => {
      handleUpdateAdjMaskValues(id, { ...DEFAULT_ADJUSTMENT_MASK_VALUES });
      setTimeout(() => commitHistory(), 20);
    },
    [handleUpdateAdjMaskValues, commitHistory]
  );

  // Local Photo Restoration Handlers
  const restorationSourceImg = grabCutTargetLayer
    ? imageCacheRef.current.get(grabCutTargetLayer.imageSrc) ?? originalImageEl
    : originalImageEl;
  const restorationSourceWidth = restorationSourceImg?.naturalWidth ?? canvasWidth;
  const restorationSourceHeight = restorationSourceImg?.naturalHeight ?? canvasHeight;

  const commitRestoredImageSrc = useCallback(
    async (layerId: string, newDataUrl: string, msg: string, resizeDims?: { w: number; h: number }) => {
      const loadedImg = await ensureImageLoaded(newDataUrl);
      const targetLayer = layers.find((l): l is PhotoLayer => l.id === layerId && l.type === 'photo');
      if (targetLayer?.role === 'main') {
        setOriginalImageEl(loadedImg);
      }
      if (resizeDims && targetLayer?.role === 'main' && activeTemplateId === 'original') {
        const sc = Math.min(1, 2400 / Math.max(resizeDims.w, resizeDims.h));
        const nextCw = Math.round(resizeDims.w * sc);
        const nextCh = Math.round(resizeDims.h * sc);
        setCanvasWidth(nextCw);
        setCanvasHeight(nextCh);
        setLayers((prev) =>
          prev.map((l) =>
            l.id === layerId && l.type === 'photo'
              ? {
                  ...l,
                  imageSrc: newDataUrl,
                  cutoutSrc: undefined,
                  useCutout: false,
                  x: nextCw / 2,
                  y: nextCh / 2,
                  width: nextCw,
                  height: nextCh,
                }
              : l
          )
        );
      } else {
        setLayers((prev) =>
          prev.map((l) =>
            l.id === layerId && l.type === 'photo'
              ? { ...l, imageSrc: newDataUrl, cutoutSrc: undefined, useCutout: false }
              : l
          )
        );
      }
      setRestorationMaskSrc(null);
      setRestorationBrushActive(false);
      setTimeout(() => commitHistory(), 30);
      showToast(msg);
    },
    [ensureImageLoaded, layers, activeTemplateId, commitHistory, showToast]
  );

  const handleAutoDetectScratches = useCallback(
    async (sensitivity: number) => {
      if (!grabCutTargetLayer) return;
      setRestorationProcessing(true);
      setRestorationStatus('Analiza morfologiczna rys, pyłków i zagięć...');
      try {
        const res = await detectScratchesAndDustMask(grabCutTargetLayer.imageSrc, sensitivity);
        await ensureImageLoaded(res.maskDataUrl).catch(() => {});
        setRestorationMaskSrc(res.maskDataUrl);
        setRestorationStatus(
          res.affectedPercent > 0
            ? `Wykryto ${res.affectedPercent}% powierzchni z rysami/plamami. Kliknij „Usuń zaznaczone”.`
            : 'Nie wykryto wyraźnych rys — możesz zaznaczyć uszkodzenia ręcznie pędzlem.'
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Błąd wykrywania rys.', 'error');
        setRestorationStatus(null);
      } finally {
        setRestorationProcessing(false);
      }
    },
    [grabCutTargetLayer, ensureImageLoaded, showToast]
  );

  const handleApplyInpaint = useCallback(
    async (radius: number) => {
      if (!grabCutTargetLayer || !restorationMaskSrc) return;
      setRestorationProcessing(true);
      setRestorationStatus('Rekonstrukcja zaznaczonego obszaru (Inpainting lokalny)...');
      try {
        const outUrl = await inpaintImageRegion(
          grabCutTargetLayer.imageSrc,
          restorationMaskSrc,
          radius
        );
        await commitRestoredImageSrc(
          grabCutTargetLayer.id,
          outUrl,
          'Zrekonstruowano uszkodzony obszar zdjęcia (Inpainting).'
        );
        setRestorationStatus(null);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Błąd rekonstrukcji obrazu.', 'error');
        setRestorationStatus(null);
      } finally {
        setRestorationProcessing(false);
      }
    },
    [grabCutTargetLayer, restorationMaskSrc, commitRestoredImageSrc, showToast]
  );

  const handleApplySharpen = useCallback(
    async (strength: number, suppressGrain: number) => {
      if (!grabCutTargetLayer) return;
      setRestorationProcessing(true);
      setRestorationStatus('Wyostrzanie detali z tłumieniem ziarna...');
      try {
        const outUrl = await sharpenOldPhoto(
          grabCutTargetLayer.imageSrc,
          strength,
          suppressGrain
        );
        await commitRestoredImageSrc(
          grabCutTargetLayer.id,
          outUrl,
          'Poprawiono ostrość archiwalnej fotografii.'
        );
        setRestorationStatus(null);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Błąd wyostrzania.', 'error');
        setRestorationStatus(null);
      } finally {
        setRestorationProcessing(false);
      }
    },
    [grabCutTargetLayer, commitRestoredImageSrc, showToast]
  );

  const handleApplyColorize = useCallback(
    async (intensity: number) => {
      if (!grabCutTargetLayer) return;
      setRestorationProcessing(true);
      setRestorationStatus('Koloryzacja twarzy, nieba i wskazanych punktów...');
      try {
        const outUrl = await colorizeArchivalPhoto({
          src: grabCutTargetLayer.imageSrc,
          hints: colorPins,
          landmarks,
          intensity,
        });
        await commitRestoredImageSrc(
          grabCutTargetLayer.id,
          outUrl,
          'Pokolorowano fotografię lokalnym silnikiem AI.'
        );
        setRestorationStatus(null);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Błąd koloryzacji.', 'error');
        setRestorationStatus(null);
      } finally {
        setRestorationProcessing(false);
      }
    },
    [grabCutTargetLayer, colorPins, landmarks, commitRestoredImageSrc, showToast]
  );

  const handleApplyUpscale = useCallback(
    async (factor: 2 | 4, crispness: number) => {
      if (!grabCutTargetLayer) return;
      setRestorationProcessing(true);
      setRestorationStatus(`Zwiększanie rozdzielczości ${factor}× (Super-Res)...`);
      try {
        const res = await upscaleImageLocal(grabCutTargetLayer.imageSrc, factor, crispness);
        await commitRestoredImageSrc(
          grabCutTargetLayer.id,
          res.dataUrl,
          `Powiększono zdjęcie ${factor}× do ${res.width}×${res.height} px.`,
          { w: res.width, h: res.height }
        );
        setRestorationStatus(null);
      } catch (err) {
        showToast(err instanceof Error ? err.message : 'Błąd skalowania.', 'error');
        setRestorationStatus(null);
      } finally {
        setRestorationProcessing(false);
      }
    },
    [grabCutTargetLayer, commitRestoredImageSrc, showToast]
  );

  // Batch Layer Update (used by Layer Group drag)
  const handleUpdateLayersBatch = useCallback(
    (updates: Array<{ id: string; patch: Partial<EditorLayer> }>) => {
      const map = new Map(updates.map((u) => [u.id, u.patch]));
      setLayers((prev) =>
        prev.map((l) => {
          const p = map.get(l.id);
          return p ? ({ ...l, ...p } as EditorLayer) : l;
        })
      );
    },
    []
  );

  // Layer Grouping & Alignment Handlers
  const handleCreateLayerGroup = useCallback(
    (layerIds: string[]) => {
      if (layerIds.length < 2) return;
      const newGroup: LayerGroup = {
        id: makeId('grp'),
        name: `Grupa ${layerGroups.length + 1}`,
        collapsed: false,
        visible: true,
        locked: false,
      };
      setLayerGroups((prev) => [...prev, newGroup]);
      setLayers((prev) =>
        prev.map((l) => (layerIds.includes(l.id) ? { ...l, groupId: newGroup.id } : l))
      );
      setTimeout(() => commitHistory(), 20);
      showToast(`Utworzono grupę „${newGroup.name}” (${layerIds.length} warstwy).`);
    },
    [layerGroups.length, commitHistory, showToast]
  );

  const handleUngroupLayers = useCallback(
    (groupId: string) => {
      setLayerGroups((prev) => prev.filter((g) => g.id !== groupId));
      setLayers((prev) =>
        prev.map((l) => (l.groupId === groupId ? { ...l, groupId: undefined } : l))
      );
      setTimeout(() => commitHistory(), 20);
      showToast('Rozgrupowano warstwy.');
    },
    [commitHistory, showToast]
  );

  const handleToggleGroupCollapse = useCallback((groupId: string) => {
    setLayerGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, collapsed: !g.collapsed } : g))
    );
  }, []);

  const handleToggleGroupVisible = useCallback(
    (groupId: string) => {
      const grp = layerGroups.find((g) => g.id === groupId);
      if (!grp) return;
      const nextVis = !grp.visible;
      setLayerGroups((prev) =>
        prev.map((g) => (g.id === groupId ? { ...g, visible: nextVis } : g))
      );
      setLayers((prev) =>
        prev.map((l) => (l.groupId === groupId ? { ...l, visible: nextVis } : l))
      );
      setTimeout(() => commitHistory(), 20);
    },
    [layerGroups, commitHistory]
  );

  const handleToggleGroupLock = useCallback((groupId: string) => {
    const grp = layerGroups.find((g) => g.id === groupId);
    if (!grp) return;
    const nextLocked = !grp.locked;
    setLayerGroups((prev) =>
      prev.map((g) => (g.id === groupId ? { ...g, locked: nextLocked } : g))
    );
    setLayers((prev) =>
      prev.map((l) => (l.groupId === groupId ? { ...l, locked: nextLocked } : l))
    );
  }, [layerGroups]);

  const handleAlignLayer = useCallback(
    (alignment: 'left' | 'center-h' | 'right' | 'top' | 'center-v' | 'bottom') => {
      if (!selectedLayerId) return;
      const layer = layers.find((l) => l.id === selectedLayerId);
      if (!layer || layer.locked) return;
      const patch: Partial<EditorLayer> = {};
      if (alignment === 'left') patch.x = layer.width / 2;
      else if (alignment === 'center-h') patch.x = canvasWidth / 2;
      else if (alignment === 'right') patch.x = canvasWidth - layer.width / 2;
      else if (alignment === 'top') patch.y = layer.height / 2;
      else if (alignment === 'center-v') patch.y = canvasHeight / 2;
      else if (alignment === 'bottom') patch.y = canvasHeight - layer.height / 2;
      handleUpdateLayer(layer.id, patch);
      setTimeout(() => commitHistory(), 20);
    },
    [selectedLayerId, layers, canvasWidth, canvasHeight, handleUpdateLayer, commitHistory]
  );

  // Brand Kit & Guides & Reusable Composition Templates Handlers
  const handleAddBrandLogoLayer = useCallback(
    async (logo: BrandLogoItem) => {
      try {
        const img = await ensureImageLoaded(logo.src);
        const targetW = Math.min(canvasWidth * 0.28, Math.max(120, img.naturalWidth));
        const targetH = Math.max(
          48,
          Math.round((targetW * img.naturalHeight) / Math.max(1, img.naturalWidth))
        );
        const layer: PhotoLayer = {
          id: makeId('logo'),
          name: `Logo: ${logo.name}`,
          type: 'photo',
          role: 'overlay',
          imageSrc: logo.src,
          visible: true,
          locked: false,
          opacity: 100,
          blendMode: 'source-over',
          x: canvasWidth * 0.18,
          y: canvasHeight * 0.14,
          width: Math.round(targetW),
          height: targetH,
          rotation: 0,
          applyDevelop: false,
          applyRetouch: false,
        };
        setLayers((prev) => [...prev, layer]);
        setSelectedLayerId(layer.id);
        setRightTab('layers');
        setTimeout(() => commitHistory(), 20);
        showToast(`Wstawiono logo „${logo.name}” na płótno.`);
      } catch {
        showToast('Nie udało się wczytać pliku logo.', 'error');
      }
    },
    [ensureImageLoaded, canvasWidth, canvasHeight, commitHistory, showToast]
  );

  const handleApplyBrandColor = useCallback(
    (hex: string, target: 'auto' | 'text' | 'element' | 'background') => {
      const sel = layers.find((l) => l.id === selectedLayerId);
      const eff =
        target === 'auto'
          ? sel?.type === 'text'
            ? 'text'
            : sel?.type === 'element'
            ? 'element'
            : 'background'
          : target;
      if (eff === 'text' && sel?.type === 'text') {
        handleUpdateLayer(sel.id, { color: hex, useGradient: false });
      } else if (eff === 'element' && sel?.type === 'element') {
        handleUpdateLayer(sel.id, { fill: hex });
      } else {
        setBackground((prev) => ({ ...prev, mode: 'solid', visible: true, solidColor: hex }));
      }
      setTimeout(() => commitHistory(), 20);
      showToast(`Zastosowano kolor marki ${hex.toUpperCase()}.`);
    },
    [layers, selectedLayerId, handleUpdateLayer, commitHistory, showToast]
  );

  const handleAddBrandText = useCallback(
    (role: 'heading' | 'body') => {
      const baseStyle = BUILTIN_TEXT_TEMPLATES[0].style;
      const isHeading = role === 'heading';
      const layer: TextLayer = {
        id: makeId('txt'),
        name: isHeading ? `Nagłówek (${brandKit.brandName})` : `Tekst (${brandKit.brandName})`,
        type: 'text',
        visible: true,
        locked: false,
        opacity: 100,
        blendMode: 'source-over',
        x: canvasWidth / 2,
        y: isHeading ? canvasHeight * 0.25 : canvasHeight * 0.72,
        width: Math.min(canvasWidth * 0.78, 620),
        height: isHeading ? 120 : 88,
        rotation: 0,
        ...baseStyle,
        fontFamily: isHeading ? brandKit.headingFont : brandKit.bodyFont,
        fontSize: isHeading ? 72 : 36,
        fontWeight: isHeading ? 800 : 500,
        uppercase: isHeading,
        color: brandKit.colors[0] ?? '#FFFFFF',
        useGradient: false,
        text: isHeading ? brandKit.brandName.toUpperCase() : 'Twój opis lub hasło reklamowe',
      };
      setLayers((prev) => [...prev, layer]);
      setSelectedLayerId(layer.id);
      setTimeout(() => commitHistory(), 20);
    },
    [brandKit, canvasWidth, canvasHeight, commitHistory]
  );

  const handleSaveCompositionTemplate = useCallback(
    (name: string) => {
      const overlayLayers = layers.filter(
        (l) => l.type !== 'photo' || (l.role !== 'main' && l.role !== 'extracted-bg')
      );
      const tpl: CustomCompositionTemplate = {
        id: makeId('comptpl'),
        name,
        canvasWidth,
        canvasHeight,
        ratioLabel: activeTemplate.ratioLabel,
        background: JSON.parse(JSON.stringify(background)),
        overlayLayers: JSON.parse(JSON.stringify(overlayLayers)),
        createdAt: Date.now(),
      };
      setCustomCompTemplates((prev) => [tpl, ...prev]);
      showToast(`Zapisano szablon kompozycji „${name}”.`);
    },
    [layers, canvasWidth, canvasHeight, activeTemplate.ratioLabel, background, showToast]
  );

  const handleApplyCompositionTemplate = useCallback(
    (tpl: CustomCompositionTemplate) => {
      const nextW = tpl.canvasWidth;
      const nextH = tpl.canvasHeight;
      setCanvasWidth(nextW);
      setCanvasHeight(nextH);
      setBackground(JSON.parse(JSON.stringify(tpl.background)));
      const clonedOverlays: EditorLayer[] = JSON.parse(JSON.stringify(tpl.overlayLayers)).map(
        (l: EditorLayer) => ({ ...l, id: makeId(l.type), groupId: undefined })
      );
      setLayers((prev) => {
        const basePhotos = prev
          .filter((l) => l.type === 'photo' && (l.role === 'main' || l.role === 'extracted-bg'))
          .map((l) => {
            const imgW = originalImageEl?.naturalWidth ?? l.width;
            const imgH = originalImageEl?.naturalHeight ?? l.height;
            const s = Math.max(nextW / imgW, nextH / imgH);
            return {
              ...l,
              x: nextW / 2,
              y: nextH / 2,
              width: Math.round(imgW * s),
              height: Math.round(imgH * s),
            };
          });
        return [...basePhotos, ...clonedOverlays];
      });
      setLayerGroups([]);
      setTimeout(() => commitHistory(), 25);
      showToast(`Zastosowano szablon kompozycji „${tpl.name}”.`);
    },
    [originalImageEl, commitHistory, showToast]
  );

  // Extra photo overlay layer (Restoration repair mask / Anatomical Face Mask / Adjustment Rubylith)
  const photoOverlayLayer = useMemo<{ layerId: string; canvas: HTMLCanvasElement } | null>(() => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const _v = imageCacheVersion;
    if (!grabCutTargetLayer) return null;
    const srcCanvas = processedPhotoMap.get(grabCutTargetLayer.id);
    if (!srcCanvas) return null;

    if (leftModule === 'restoration' && restorationMaskSrc) {
      const maskImg = imageCacheRef.current.get(restorationMaskSrc);
      if (maskImg && maskImg.naturalWidth > 0) {
        const ov = document.createElement('canvas');
        ov.width = srcCanvas.width;
        ov.height = srcCanvas.height;
        const octx = ov.getContext('2d')!;
        octx.globalAlpha = 0.72;
        octx.drawImage(maskImg, 0, 0, ov.width, ov.height);
        return { layerId: grabCutTargetLayer.id, canvas: ov };
      }
    }

    if (
      rightTab === 'retouch' &&
      landmarks.detected &&
      landmarks.maskPreviewLayer &&
      landmarks.maskPreviewLayer !== 'none'
    ) {
      return {
        layerId: grabCutTargetLayer.id,
        canvas: renderAnatomicalMaskPreviewCanvas(srcCanvas, landmarks, landmarks.maskPreviewLayer),
      };
    }

    const overlayMask = (lightroom.adjustmentMasks ?? []).find(
      (m) => m.showOverlay || (adjustmentBrush.active && adjustmentBrush.maskId === m.id && adjustmentBrush.showOverlay)
    );
    if (overlayMask) {
      return {
        layerId: grabCutTargetLayer.id,
        canvas: renderAdjustmentMaskRubylithCanvas(
          overlayMask,
          srcCanvas.width,
          srcCanvas.height,
          imageCacheRef.current
        ),
      };
    }

    return null;
  }, [
    imageCacheVersion,
    grabCutTargetLayer,
    processedPhotoMap,
    leftModule,
    restorationMaskSrc,
    rightTab,
    landmarks,
    lightroom.adjustmentMasks,
    adjustmentBrush,
  ]);

  // Persist MCP preferences (always keeping `enabled` safe across cold restarts or synced)
  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEYS.mcpSettings,
        JSON.stringify({
          ...mcpSettings,
          enabled: false, // cold boot always starts disabled by security policy
        })
      );
    } catch {
      // ignore storage quota errors
    }
  }, [mcpSettings]);

  // runtimeSnapshotRef is declared above and updated synchronously after creativeTx below.

  const resolvePendingMcpApproval = useCallback((approved: boolean) => {
    const resolver = pendingApprovalResolveRef.current;
    pendingApprovalResolveRef.current = null;
    setPendingMcpApproval(null);
    resolver?.(approved);
  }, []);

  if (!commandEngineRef.current) {
    commandEngineRef.current = new LuminaCommandEngine({
      getState: () => {
        const cur = runtimeSnapshotRef.current;
        return {
          projectId: cur.activeProjectId,
          projectName: cur.activePhoto?.name ?? 'Projekt Lumina',
          stateRevision: cur.stateRevision,
          activePhoto: cur.activePhoto ?? null,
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
          renderedCanvas: latestCanvasRef.current,
          histogram: cur.histogram,
          landmarks: cur.landmarks,
        };
      },
      getMcpSettings: () => runtimeSnapshotRef.current.mcpSettings,
      approveProject: (projectId) => {
        setMcpSettings((prev) => {
          if (prev.approvedProjectIds.includes(projectId)) return prev;
          const next = {
            ...prev,
            approvedProjectIds: [...prev.approvedProjectIds, projectId],
          };
          runtimeSnapshotRef.current.mcpSettings = next;
          return next;
        });
      },
      setPreviewConsent: (allowed) => {
        setMcpSettings((prev) => {
          const next = { ...prev, allowImagePreview: allowed };
          runtimeSnapshotRef.current.mcpSettings = next;
          return next;
        });
      },
      applyLightroomAtomic: (nextLightroom) => {
        const cur = runtimeSnapshotRef.current;
        cur.lightroom = nextLightroom;
        setLightroom(nextLightroom);

        const snap: EditorSnapshot = cloneSnapshot({
          templateId: cur.activeTemplateId,
          canvasWidth: cur.canvasWidth,
          canvasHeight: cur.canvasHeight,
          lightroom: nextLightroom,
          retouch: cur.retouch,
          background: cur.background,
          layers: cur.layers,
          layerGroups: cur.layerGroups,
          guides: cur.guides,
        });
        const nextStack = historyRef.current.slice(0, historyIdxRef.current + 1);
        nextStack.push(snap);
        while (nextStack.length > MAX_EDITOR_HISTORY_STEPS) nextStack.shift();
        historyRef.current = nextStack;
        historyIdxRef.current = nextStack.length - 1;
        stateRevisionRef.current += 1;
        cur.historyIndex = historyIdxRef.current;
        cur.stateRevision = stateRevisionRef.current;
        setHistoryTick((t) => t + 1);
        scheduleAutoSave();
      },
      performUndo: () => {
        if (historyIdxRef.current <= 0) return false;
        disarmCreativeOnManualHistoryRef.current('manual_undo');
        historyIdxRef.current -= 1;
        const target = cloneSnapshot(historyRef.current[historyIdxRef.current]);
        target.layerGroups = target.layerGroups ?? [];
        target.guides = target.guides ?? [];
        runtimeSnapshotRef.current.lightroom = target.lightroom;
        runtimeSnapshotRef.current.retouch = target.retouch;
        runtimeSnapshotRef.current.background = target.background;
        runtimeSnapshotRef.current.layers = target.layers;
        runtimeSnapshotRef.current.layerGroups = target.layerGroups;
        runtimeSnapshotRef.current.guides = target.guides;
        runtimeSnapshotRef.current.canvasWidth = target.canvasWidth;
        runtimeSnapshotRef.current.canvasHeight = target.canvasHeight;
        runtimeSnapshotRef.current.activeTemplateId = target.templateId;
        stateRevisionRef.current += 1;
        runtimeSnapshotRef.current.historyIndex = historyIdxRef.current;
        runtimeSnapshotRef.current.stateRevision = stateRevisionRef.current;
        applySnapshotDirect(target);
        setHistoryTick((t) => t + 1);
        scheduleAutoSave();
        return true;
      },
      performRedo: () => {
        if (historyIdxRef.current >= historyRef.current.length - 1) return false;
        disarmCreativeOnManualHistoryRef.current('manual_redo');
        historyIdxRef.current += 1;
        const target = cloneSnapshot(historyRef.current[historyIdxRef.current]);
        target.layerGroups = target.layerGroups ?? [];
        target.guides = target.guides ?? [];
        runtimeSnapshotRef.current.lightroom = target.lightroom;
        runtimeSnapshotRef.current.retouch = target.retouch;
        runtimeSnapshotRef.current.background = target.background;
        runtimeSnapshotRef.current.layers = target.layers;
        runtimeSnapshotRef.current.layerGroups = target.layerGroups;
        runtimeSnapshotRef.current.guides = target.guides;
        runtimeSnapshotRef.current.canvasWidth = target.canvasWidth;
        runtimeSnapshotRef.current.canvasHeight = target.canvasHeight;
        runtimeSnapshotRef.current.activeTemplateId = target.templateId;
        stateRevisionRef.current += 1;
        runtimeSnapshotRef.current.historyIndex = historyIdxRef.current;
        runtimeSnapshotRef.current.stateRevision = stateRevisionRef.current;
        applySnapshotDirect(target);
        setHistoryTick((t) => t + 1);
        scheduleAutoSave();
        return true;
      },
      requestUserApproval: (pending, signal) =>
        new Promise<boolean>((resolve) => {
          if (signal?.aborted) {
            resolve(false);
            return;
          }
          if (pending.source === 'andy') {
            if (andyApprovalResolveRef.current) {
              andyApprovalResolveRef.current(false);
              andyApprovalResolveRef.current = null;
            }
            const onAbort = () => {
              if (andyApprovalResolveRef.current === finish) {
                andyApprovalResolveRef.current = null;
              }
              resolve(false);
            };
            const finish = (ok: boolean) => {
              signal?.removeEventListener('abort', onAbort);
              resolve(ok);
            };
            andyApprovalResolveRef.current = finish;
            signal?.addEventListener('abort', onAbort, { once: true });
            andyPhaseRef.current = 'awaiting-approval';
            setAndyPhase('awaiting-approval');
            return;
          }

          // Cancel any older dangling MCP request cleanly
          if (pendingApprovalResolveRef.current) {
            pendingApprovalResolveRef.current(false);
            pendingApprovalResolveRef.current = null;
          }
          const onAbort = () => {
            if (pendingApprovalResolveRef.current === finish) {
              pendingApprovalResolveRef.current = null;
              setPendingMcpApproval(null);
            }
            resolve(false);
          };
          const finish = (ok: boolean) => {
            signal?.removeEventListener('abort', onAbort);
            resolve(ok);
          };
          pendingApprovalResolveRef.current = finish;
          signal?.addEventListener('abort', onAbort, { once: true });
          setPendingMcpApproval(pending);
        }),
      appendAuditEntry: (entry) => {
        setMcpAuditLog((prev) => [entry, ...prev].slice(0, 200));
      },
      computeHistogramFromCanvas: computeHistogram,
    });
  }

  // Initialize Bridge client once and synchronize enabled state (disabled by default)
  useEffect(() => {
    if (!commandEngineRef.current) return;
    const bridge = new McpBridgeClient(commandEngineRef.current, (status) => {
      setMcpRuntimeStatus(status);
    });
    mcpBridgeClientRef.current = bridge;
    void bridge.syncEnabled(false);
    return () => {
      void bridge.syncEnabled(false);
      bridge.disconnectStream();
      mcpBridgeClientRef.current = null;
    };
  }, []);

  // Subscribe to Electron main process managed MCP server status (if desktop)
  useEffect(() => {
    const desktopApi = getDesktopMcpApi();
    if (!desktopApi) {
      setMcpManagedStatus({
        supported: false,
        running: false,
        transport: 'none',
        pid: null,
        serverScriptPath: '',
        serverScriptExists: false,
        discoveryPath: '',
        discoveryFileExists: false,
        aclVerified: false,
        httpUrl: null,
        lastError: null,
        startedAt: null,
        recentLogs: [],
      });
      return;
    }
    void desktopApi.getServerStatus().then((st) => setMcpManagedStatus(st)).catch(() => {});
    const unsub = desktopApi.onStatusChanged((st) => setMcpManagedStatus(st));
    return () => {
      unsub();
    };
  }, []);

  const handleToggleMcpEnabled = useCallback(
    async (enabled: boolean) => {
      setMcpSettings((prev) => {
        const next = { ...prev, enabled };
        runtimeSnapshotRef.current.mcpSettings = next;
        return next;
      });
      const status = await mcpBridgeClientRef.current?.syncEnabled(enabled);
      if (enabled) {
        if (status) {
          showToast(
            `Włączono Lumina AI Bridge (MCP) lokalnie na ${status.bridgeUrl}. Zatwierdź projekt przed połączeniem klienta.`
          );
        } else {
          showToast('Włączono integrację MCP.', 'info');
        }
      } else {
        const desktopApi = getDesktopMcpApi();
        if (desktopApi) {
          void desktopApi.stopServer().then((st) => setMcpManagedStatus(st)).catch(() => {});
        }
        if (pendingApprovalResolveRef.current) {
          resolvePendingMcpApproval(false);
        }
        showToast('Integracja MCP została wyłączona — dostęp natychmiast odcięto.');
      }
    },
    [resolvePendingMcpApproval, showToast]
  );

  const handleChangeMcpTransportMode = useCallback((mode: McpTransportMode) => {
    setMcpTransportMode(mode);
    setMcpSettings((prev) => {
      const next = { ...prev, httpTransportEnabled: mode === 'streamable-http' };
      runtimeSnapshotRef.current.mcpSettings = next;
      return next;
    });
  }, []);

  const handleStartMcpServer = useCallback(async () => {
    const desktopApi = getDesktopMcpApi();
    if (!desktopApi) {
      showToast(
        'Automatyczne uruchamianie serwera działa w aplikacji desktopowej Windows (Electron). W przeglądarce uruchom: npm run mcp',
        'info'
      );
      return;
    }
    setMcpServerBusy(true);
    try {
      if (!runtimeSnapshotRef.current.mcpSettings.enabled) {
        await handleToggleMcpEnabled(true);
      }
      const st = await desktopApi.startServer({ transport: mcpTransportMode });
      setMcpManagedStatus(st);
      await mcpBridgeClientRef.current?.refreshStatus();
      showToast(
        `Uruchomiono serwer MCP (${st.transport}) przy użyciu wbudowanego środowiska Electron.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nie udało się uruchomić serwera MCP.';
      showToast(msg, 'error');
    } finally {
      setMcpServerBusy(false);
    }
  }, [handleToggleMcpEnabled, mcpTransportMode, showToast]);

  const handleStopMcpServer = useCallback(async () => {
    const desktopApi = getDesktopMcpApi();
    if (!desktopApi) return;
    setMcpServerBusy(true);
    try {
      const st = await desktopApi.stopServer();
      setMcpManagedStatus(st);
      showToast('Zatrzymano proces serwera MCP.');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Nie udało się zatrzymać serwera MCP.',
        'error'
      );
    } finally {
      setMcpServerBusy(false);
    }
  }, [showToast]);

  const handleTestMcpConnection = useCallback(async () => {
    setMcpServerBusy(true);
    try {
      const desktopApi = getDesktopMcpApi();
      const diag = desktopApi
        ? await desktopApi.testConnection()
        : await mcpBridgeClientRef.current?.runWebDiagnostics();
      if (!diag) {
        showToast('Nie udało się uruchomić diagnostyki MCP.', 'error');
        return;
      }
      setMcpDiagnostics(diag);
      await mcpBridgeClientRef.current?.refreshStatus();
      showToast(diag.summary, diag.ok ? 'info' : 'error');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Błąd podczas testowania połączenia MCP.',
        'error'
      );
    } finally {
      setMcpServerBusy(false);
    }
  }, [showToast]);

  const handleCopyMcpClientConfig = useCallback(async () => {
    try {
      const desktopApi = getDesktopMcpApi();
      let configJson = '';
      if (desktopApi) {
        const snippet = await desktopApi.getClientConfig({ transport: mcpTransportMode });
        configJson = snippet.json;
      } else {
        const discoveryPath =
          mcpRuntimeStatus?.discoveryPath || '~/.photoclip-pro/mcp-bridge.json';
        configJson = JSON.stringify(
          mcpTransportMode === 'streamable-http'
            ? {
                mcpServers: {
                  'lumina-studio-pro': {
                    url: 'http://127.0.0.1:41741/mcp',
                    headers: {
                      Authorization: 'Bearer <USTAW_LUMINA_MCP_HTTP_TOKEN>',
                    },
                  },
                },
              }
            : {
                mcpServers: {
                  'lumina-studio-pro': {
                    command: 'node',
                    args: ['dist-electron/lumina-mcp-server.mjs'],
                    env: {
                      PHOTOCLIP_MCP_DISCOVERY_PATH: discoveryPath,
                    },
                  },
                },
              },
          null,
          2
        );
      }

      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(configJson);
        showToast('Skopiowano konfigurację klienta MCP do schowka (bez tokenu sesyjnego).');
      } else {
        showToast('Schowek jest niedostępny w tym oknie.', 'error');
      }
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Nie udało się skopiować konfiguracji MCP.',
        'error'
      );
    }
  }, [mcpRuntimeStatus?.discoveryPath, mcpTransportMode, showToast]);

  const handleToggleApproveCurrentProject = useCallback(() => {
    setMcpSettings((prev) => {
      const exists = prev.approvedProjectIds.includes(activeProjectId);
      const nextApproved = exists
        ? prev.approvedProjectIds.filter((id) => id !== activeProjectId)
        : [...prev.approvedProjectIds, activeProjectId];
      const next = { ...prev, approvedProjectIds: nextApproved };
      runtimeSnapshotRef.current.mcpSettings = next;
      showToast(
        exists
          ? 'Cofnięto dostęp MCP do bieżącego projektu.'
          : 'Zatwierdzono bieżący projekt dla lokalnego MCP.'
      );
      return next;
    });
  }, [activeProjectId, showToast]);

  const handleRefreshAndyStatus = useCallback(async (forceRefresh = false) => {
    const client = andyClientRef.current;
    if (!client) return;
    setAndyStatusLoading(true);
    try {
      const st = await client.getStatus(undefined, forceRefresh);
      setAndyStatus(st);
      setAndyDiagnosticsEnabled(Boolean(st.diagnosticsEnabled));
      if (!st.diagnosticsEnabled) {
        setAndyDiagnosticReport(null);
      }
      if (st.activeJob) {
        setAndyActiveJobId(st.activeJob.jobId);
        andyActiveJobIdRef.current = st.activeJob.jobId;
        setAndyCancelPending(st.activeJob.cancelPending);
      }
      setAndyDiagnosticMessage(st.rateLimited ? st.diagnosticMessage : null);
      const curPhase = andyPhaseRef.current;
      if (
        curPhase === 'engine-unavailable' ||
        curPhase === 'unauthorized' ||
        curPhase === 'engine-reachable' ||
        curPhase === 'rate-limited' ||
        curPhase === 'ready' ||
        curPhase === 'error'
      ) {
        andyPhaseRef.current = st.connectionState;
        setAndyPhase(st.connectionState);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Nie udało się sprawdzić statusu Andy AI Engine.';
      setAndyDiagnosticMessage(msg);
      if (
        andyPhaseRef.current !== 'queued' &&
        andyPhaseRef.current !== 'processing' &&
        andyPhaseRef.current !== 'plan-ready' &&
        andyPhaseRef.current !== 'executing-plan' &&
        andyPhaseRef.current !== 'blueprint-ready' &&
        andyPhaseRef.current !== 'awaiting-approval'
      ) {
        const is429 = err instanceof AndyAssistantRequestError && err.httpStatus === 429;
        const nextPhase: AndyWorkflowPhase = is429 ? 'rate-limited' : 'engine-unavailable';
        andyPhaseRef.current = nextPhase;
        setAndyPhase(nextPhase);
      }
    } finally {
      setAndyStatusLoading(false);
    }
  }, []);

  const handleSaveAndyConfig = useCallback(
    async (input: {
      engineUrl?: string;
      token?: string;
      clearToken?: boolean;
      modelId?: string;
    }) => {
      const client = andyClientRef.current;
      if (!client) return;
      setAndyStatusLoading(true);
      try {
        const st = await client.updateConfig(input);
        setAndyStatus(st);
        setAndyDiagnosticsEnabled(Boolean(st.diagnosticsEnabled));
        if (!st.diagnosticsEnabled) {
          setAndyDiagnosticReport(null);
        }
        setAndyDiagnosticMessage(null);
        const curPhase = andyPhaseRef.current;
        if (
          curPhase !== 'queued' &&
          curPhase !== 'processing' &&
          curPhase !== 'plan-ready' &&
          curPhase !== 'executing-plan' &&
          curPhase !== 'blueprint-ready' &&
          curPhase !== 'awaiting-approval'
        ) {
          andyPhaseRef.current = st.connectionState;
          setAndyPhase(st.connectionState);
        }
        showToast(
          input.clearToken
            ? 'Usunięto zapisany token klienta lumina.'
            : st.connectionState === 'ready'
              ? 'Połączenie z Andy AI Engine gotowe.'
              : st.diagnosticMessage
        );
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Nie udało się zapisać konfiguracji Andy AI.';
        setAndyDiagnosticMessage(msg);
        showToast(msg, 'error');
      } finally {
        setAndyStatusLoading(false);
      }
    },
    [showToast]
  );

  const handleToggleAndyDiagnostics = useCallback(
    async (enabled: boolean) => {
      const client = andyClientRef.current;
      if (!client) return;
      try {
        const st = await client.updateConfig({ diagnosticsEnabled: enabled });
        setAndyStatus(st);
        const active = Boolean(st.diagnosticsEnabled);
        setAndyDiagnosticsEnabled(active);
        if (!active) {
          setAndyDiagnosticReport(null);
        } else {
          const diag = await client.getLastDiagnosticReport().catch(() => null);
          if (diag?.ok) {
            setAndyDiagnosticReport(diag.report ?? null);
          }
        }
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Nie udało się zmienić ustawienia diagnostyki Andy AI.';
        showToast(msg, 'error');
      }
    },
    [showToast]
  );

  const confirmCancelActiveAndyJob = useCallback(
    async (
      jobId: string,
      targetPhase: 'cancelled' | 'stale' | 'error',
      messageOnConfirm?: string
    ): Promise<boolean> => {
      const client = andyClientRef.current;
      if (!client) return false;
      setAndyCancelPending(true);
      try {
        const res = await client.cancelInterpretJob(jobId);
        if (res.confirmed) {
          if (andyActiveJobIdRef.current === jobId) {
            setAndyActiveJobId(null);
            andyActiveJobIdRef.current = null;
          }
          setAndyCancelPending(false);
          setAndyQueuePosition(null);
          setAndyProposal(null);
          andyPhaseRef.current = targetPhase;
          setAndyPhase(targetPhase);
          if (messageOnConfirm) {
            setAndyDiagnosticMessage(messageOnConfirm);
          }
          return true;
        }
        return false;
      } catch (err) {
        setAndyCancelPending(true);
        const is429 = err instanceof AndyAssistantRequestError && err.httpStatus === 429;
        const msg =
          err instanceof Error
            ? err.message
            : 'Nie udało się potwierdzić anulowania zadania w Andy AI Engine.';
        const nextPhase: AndyWorkflowPhase = is429 ? 'rate-limited' : 'error';
        andyPhaseRef.current = nextPhase;
        setAndyPhase(nextPhase);
        setAndyDiagnosticMessage(
          `${msg} Zadanie ${jobId} pozostaje aktywne — możesz bezpiecznie ponowić anulowanie.`
        );
        return false;
      }
    },
    []
  );

  const appendCreativeAuditEntry = useCallback((entry: McpAuditEntry) => {
    setMcpAuditLog((prev) => [entry, ...prev].slice(0, 200));
  }, []);

  const getRenderedCanvasForCreative = useCallback(() => latestCanvasRef.current, []);

  const onExternalCreativeStaleDetected = useCallback(
    (_reason: string, _projectChanged: boolean) => {
      andyStaleCancelRef.current = true;
      const activeJob = andyActiveJobIdRef.current;
      andyJobAbortRef.current?.abort();
      andyJobAbortRef.current = null;
      if (andyApprovalResolveRef.current) {
        const res = andyApprovalResolveRef.current;
        andyApprovalResolveRef.current = null;
        res(false);
      }
      if (activeJob) {
        void confirmCancelActiveAndyJob(activeJob, 'stale');
        return;
      }
      setAndyActiveJobId(null);
      setAndyCancelPending(false);
      setAndyQueuePosition(null);
      setAndyProposal(null);
      andyPhaseRef.current = 'stale';
      setAndyPhase('stale');
    },
    [confirmCancelActiveAndyJob]
  );

  const creativeTx = useCreativeTransactionController({
    activeProjectId,
    activePhoto: activePhoto ?? null,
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
    getRenderedCanvas: getRenderedCanvasForCreative,
    scheduleAutoSave,
    cancelPendingAutoSave,
    appendAuditEntry: appendCreativeAuditEntry,
    showToast,
    andyPhaseRef,
    setAndyPhase,
    andyExpectedStateRef,
    setAndyDiagnosticMessage,
    fallbackConnectionPhase: andyStatus?.connectionState ?? 'engine-unavailable',
    onExternalStaleDetected: onExternalCreativeStaleDetected,
  });

  const {
    creativeCommitting,
    andyRouteNotice,
    setAndyRouteNotice,
    andyCreativePlan,
    setAndyCreativePlan,
    setAndyCreativeMeta,
    andyCreativeStepResults,
    andyCreativeProgress,
    andyCreativePreviewSession,
    andyLastCreativeReport,
    andyCreativeTransactionDiag,
    andyCreativeBlueprint,
    setAndyCreativeBlueprint,
    lastAiPlanUndoInfo,
    isCommitInFlight,
    handleExecuteCreativePlan,
    handleExecuteCreativePreview,
    handleCommitCreativePreview,
    handleUndoEntireAiPlan,
    handleDiscardCreativePlan,
    clearForNewCommand,
    cancelCreativeTransaction,
  } = creativeTx;

  runtimeSnapshotRef.current = {
    activeProjectId,
    activePhoto: activePhoto ?? null,
    activeTemplateId,
    canvasWidth,
    canvasHeight,
    lightroom,
    retouch,
    background,
    layers,
    layerGroups,
    guides,
    histogram,
    landmarks,
    mcpSettings,
    historyIndex: historyIdxRef.current,
    stateRevision: creativeTx.currentStateRevision,
  };

  isCreativeWorkingOrPreviewActiveRef.current = creativeTx.isCreativeWorkingOrPreviewActive;
  disarmCreativeOnManualHistoryRef.current = (reason: string) =>
    creativeTx.disarmCreativeWithoutRestore(reason, 'preserve');
  disarmCreativeOnProjectSwitchRef.current = (reason: string) =>
    creativeTx.disarmCreativeWithoutRestore(reason, 'stale');

  const applyProviderStatusSnapshot = useCallback((snap: AIProvidersStatusResponse) => {
    setProviderStatus(snap);
    setSelectedProviderId(snap.activeProvider);
    aiProviderRegistryRef.current?.setStatusSnapshot(snap);
  }, []);

  const handleRefreshProvidersStatus = useCallback(async () => {
    const pClient = aiProviderClientRef.current;
    if (!pClient) return;
    try {
      const snap = await pClient.getStatus(false);
      applyProviderStatusSnapshot(snap);
    } catch {
      // keep existing snapshot cleanly if backend is restarting
    }
  }, [applyProviderStatusSnapshot]);

  const handleSelectProvider = useCallback(
    async (providerId: AIProviderId, modelId?: string) => {
      const pClient = aiProviderClientRef.current;
      if (!pClient) return;
      setProviderBusy(true);
      try {
        const snap = await pClient.selectProvider(providerId, modelId);
        applyProviderStatusSnapshot(snap);
        setAndyDiagnosticMessage(null);
        if (
          andyPhaseRef.current === 'error' ||
          andyPhaseRef.current === 'rate-limited' ||
          andyPhaseRef.current === 'engine-unavailable' ||
          andyPhaseRef.current === 'ready'
        ) {
          const nextReady = Boolean(snap.providers[providerId]?.available);
          const nextPhase: AndyWorkflowPhase =
            providerId === 'andy-local'
              ? snap.andy?.connectionState ?? 'engine-unavailable'
              : nextReady
                ? 'ready'
                : 'unauthorized';
          andyPhaseRef.current = nextPhase;
          setAndyPhase(nextPhase);
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Nie udało się zmienić dostawcy AI.';
        showToast(msg, 'error');
      } finally {
        setProviderBusy(false);
      }
    },
    [applyProviderStatusSnapshot, showToast]
  );

  const handleSetCloudImageConsent = useCallback(
    async (providerId: 'chatgpt' | 'gemini', granted: boolean) => {
      const pClient = aiProviderClientRef.current;
      if (!pClient) return;
      setProviderBusy(true);
      try {
        const snap = await pClient.setCloudImageConsent(providerId, granted);
        applyProviderStatusSnapshot(snap);
        if (!granted) {
          setWantCloudImagePreview(false);
        }
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Nie udało się zapisać zgody prywatności.';
        showToast(msg, 'error');
      } finally {
        setProviderBusy(false);
      }
    },
    [applyProviderStatusSnapshot, showToast]
  );

  const handleStartChatGPTLogin = useCallback(async () => {
    const pClient = aiProviderClientRef.current;
    if (!pClient) return;
    setProviderBusy(true);
    try {
      const res = await pClient.startChatGPTAuth(true);
      applyProviderStatusSnapshot(res.status);
      if (res.browserOpened) {
        showToast('Otwarto oficjalną stronę logowania OpenAI w przeglądarce systemowej.');
      } else {
        showToast('Użyj linku „Otwórz logowanie OpenAI” w panelu ChatGPT, aby dokończyć autoryzację.');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Nie udało się uruchomić logowania ChatGPT.';
      setAndyDiagnosticMessage(msg);
      showToast(msg, 'error');
    } finally {
      setProviderBusy(false);
    }
  }, [applyProviderStatusSnapshot, showToast]);

  const handlePollChatGPTAuth = useCallback(async () => {
    const pClient = aiProviderClientRef.current;
    if (!pClient) return;
    try {
      const res = await pClient.pollChatGPTAuth();
      applyProviderStatusSnapshot(res.status);
      if (res.completed) {
        showToast(
          res.status.chatgpt.hasRequiredTokenScope
            ? 'Zalogowano przez ChatGPT (zakres chatgpt.tokens.use.direct potwierdzony).'
            : 'Zalogowano przez ChatGPT, ale brakuje wymaganego zakresu chatgpt.tokens.use.direct.',
          res.status.chatgpt.hasRequiredTokenScope ? 'info' : 'error'
        );
      }
    } catch {
      // ignore transient poll errors
    }
  }, [applyProviderStatusSnapshot, showToast]);

  const handleRefreshChatGPTModels = useCallback(async () => {
    const pClient = aiProviderClientRef.current;
    if (!pClient) return;
    setProviderBusy(true);
    try {
      const res = await pClient.refreshChatGPTModels();
      applyProviderStatusSnapshot(res.status);
      if (res.catalogError || res.models.length === 0) {
        const msg =
          res.catalogError ||
          'Katalog /v1/models konta ChatGPT nie zwrócił żadnego modelu z visibility="list".';
        setAndyDiagnosticMessage(msg);
        showToast(msg, 'error');
      } else if (res.status.chatgpt.migratedInvalidModelId) {
        const msg = `Zapisany model „${res.status.chatgpt.migratedInvalidModelId}” został unieważniony — wybierz model z listy konta (${res.models.length}).`;
        setAndyDiagnosticMessage(msg);
        showToast(msg);
      } else {
        setAndyDiagnosticMessage(null);
        showToast(`Pobrano listę modeli ChatGPT (${res.models.length}).`);
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Nie udało się odświeżyć modeli ChatGPT.';
      setAndyDiagnosticMessage(msg);
      showToast(msg, 'error');
    } finally {
      setProviderBusy(false);
    }
  }, [applyProviderStatusSnapshot, showToast]);

  const handleRunChatGPTDiagnosticTest = useCallback(async () => {
    const pClient = aiProviderClientRef.current;
    if (!pClient) return;
    setProviderBusy(true);
    try {
      const res = await pClient.runChatGPTDiagnosticTest(
        providerStatus?.chatgpt?.selectedModelId ?? undefined
      );
      applyProviderStatusSnapshot(res.status);
      if (res.report.ok) {
        const msg = `Test połączenia i inferencji ChatGPT (model: ${res.report.selectedModel}) zakończony sukcesem (${res.report.inferenceMs} ms, response.completed OK).`;
        setAndyDiagnosticMessage(msg);
        showToast(msg);
      } else {
        const msg =
          res.report.errorMessage ||
          `Test połączenia ChatGPT nie powiódł się (${res.report.errorCategory}: ${res.report.errorCode ?? 'błąd'}).`;
        setAndyDiagnosticMessage(msg);
        showToast(msg, 'error');
      }
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Nie udało się uruchomić testu połączenia ChatGPT.';
      setAndyDiagnosticMessage(msg);
      showToast(msg, 'error');
    } finally {
      setProviderBusy(false);
    }
  }, [applyProviderStatusSnapshot, providerStatus?.chatgpt?.selectedModelId, showToast]);

  const handleLogoutChatGPT = useCallback(async () => {
    const pClient = aiProviderClientRef.current;
    if (!pClient) return;
    setProviderBusy(true);
    try {
      const res = await pClient.logoutChatGPT();
      applyProviderStatusSnapshot(res.status);
      showToast('Wylogowano z ChatGPT i usunięto lokalne tokeny SIWC.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nie udało się wylogować z ChatGPT.';
      showToast(msg, 'error');
    } finally {
      setProviderBusy(false);
    }
  }, [applyProviderStatusSnapshot, showToast]);

  const handleAcknowledgeChatGPTPolicy = useCallback(
    async (acknowledged: boolean) => {
      const pClient = aiProviderClientRef.current;
      if (!pClient) return;
      try {
        const snap = await pClient.acknowledgeChatGPTPolicy(acknowledged);
        applyProviderStatusSnapshot(snap);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Nie udało się zapisać potwierdzenia zasad.';
        showToast(msg, 'error');
      }
    },
    [applyProviderStatusSnapshot, showToast]
  );

  // Automatic polling while Sign in with ChatGPT flow is pending
  useEffect(() => {
    if (providerStatus?.chatgpt?.authState !== 'pending') return;
    const timer = window.setInterval(() => {
      void handlePollChatGPTAuth();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [providerStatus?.chatgpt?.authState, handlePollChatGPTAuth]);

  const captureScaledCloudPreviewDataUrl = useCallback((): string | undefined => {
    const srcCanvas = latestCanvasRef.current;
    if (!srcCanvas || srcCanvas.width <= 0 || srcCanvas.height <= 0) return undefined;
    const maxDim = 768;
    const scale = Math.min(1, maxDim / Math.max(srcCanvas.width, srcCanvas.height));
    const targetW = Math.max(1, Math.round(srcCanvas.width * scale));
    const targetH = Math.max(1, Math.round(srcCanvas.height * scale));
    const tmp = document.createElement('canvas');
    tmp.width = targetW;
    tmp.height = targetH;
    const ctx = tmp.getContext('2d');
    if (!ctx) return undefined;
    ctx.drawImage(srcCanvas, 0, 0, targetW, targetH);
    return tmp.toDataURL('image/jpeg', 0.82);
  }, []);

  const handleCancelAndy = useCallback(() => {
    // Never abort or rollback while a commit is in flight
    if (isCommitInFlight()) {
      return;
    }
    andyStaleCancelRef.current = false;
    const jobId = andyActiveJobIdRef.current;
    const cloudReqId = activeCloudRequestIdRef.current;
    activeCloudRequestIdRef.current = null;
    andyExpectedStateRef.current = null;
    andyJobAbortRef.current?.abort();
    andyJobAbortRef.current = null;
    if (cloudReqId) {
      void aiProviderClientRef.current?.cancelPlanRequest(cloudReqId);
    }
    cancelCreativeTransaction();
    if (andyApprovalResolveRef.current) {
      const res = andyApprovalResolveRef.current;
      andyApprovalResolveRef.current = null;
      res(false);
    }
    if (jobId) {
      // Do NOT clear job_id or declare 'cancelled' before Engine confirms cancellation
      void confirmCancelActiveAndyJob(jobId, 'cancelled');
      return;
    }
    setAndyActiveJobId(null);
    setAndyCancelPending(false);
    setAndyQueuePosition(null);
    setAndyProposal(null);
    andyPhaseRef.current = 'cancelled';
    setAndyPhase('cancelled');
  }, [cancelCreativeTransaction, confirmCancelActiveAndyJob, isCommitInFlight]);

  const handleApproveAndyProposal = useCallback(() => {
    const resolver = andyApprovalResolveRef.current;
    if (!resolver) return;
    andyApprovalResolveRef.current = null;
    resolver(true);
  }, []);

  const handleRejectAndyProposal = useCallback(() => {
    const resolver = andyApprovalResolveRef.current;
    if (!resolver) return;
    andyApprovalResolveRef.current = null;
    resolver(false);
  }, []);

  const handleInterpretAndy = useCallback(
    async (commandOverride?: string) => {
      const client = andyClientRef.current;
      const engine = commandEngineRef.current;
      if (!client || !engine) return;

      if (isCommitInFlight()) {
        showToast(
          'Trwa zapisywanie zatwierdzonego planu w historii Undo — poczekaj chwilę.',
          'error'
        );
        return;
      }

      if (andyActiveJobIdRef.current) {
        showToast(
          'Poprzednie zadanie Andy AI nie zostało jeszcze zakończone ani potwierdzone jako anulowane.',
          'error'
        );
        return;
      }

      const text = (commandOverride ?? andyCommandText).trim();
      if (!text) return;

      const snap = engine.getState();
      if (!snap.activePhoto) {
        showToast('Wybierz lub wczytaj zdjęcie przed wysłaniem polecenia do Andy AI.', 'error');
        return;
      }

      // Discard ONLY any lingering uncommitted working preview (COMMITTED state is untouched)
      await clearForNewCommand();

      // Cancel any previous unfinished approval prompt cleanly
      andyJobAbortRef.current?.abort();
      if (andyApprovalResolveRef.current) {
        const oldRes = andyApprovalResolveRef.current;
        andyApprovalResolveRef.current = null;
        oldRes(false);
      }

      const ac = new AbortController();
      andyJobAbortRef.current = ac;
      andyStaleCancelRef.current = false;

      const expectedState: ExpectedProjectStateGuard = {
        projectId: snap.projectId,
        stateRevision: snap.stateRevision ?? stateRevisionRef.current,
        historyIndex: snap.historyIndex,
      };
      andyExpectedStateRef.current = expectedState;

      setAndyProposal(null);
      setAndyClarificationQuestion(null);
      setAndyDiagnosticMessage(null);
      setAndyQueuePosition(null);
      setAndyCancelPending(false);

      // Zadanie 1 — Task Router (deterministic vs automatic-photo vs creative-plan vs creative-studio-blueprint)
      const ctxStartMs = performance.now();
      const hasExistingMask = hasSubjectMaskOnLayers(snap.layers);
      const routed = routePhotographyTask(text, {
        canUndo: snap.canUndo,
        canRedo: snap.canRedo,
        hasActivePhoto: Boolean(snap.activePhoto),
        hasExistingMask,
        currentLightroom: snap.lightroom,
        canvasWidth: snap.canvasWidth,
        canvasHeight: snap.canvasHeight,
        templateId: snap.templateId,
        landmarks: snap.landmarks,
      });

      if (routed.route === 'creative-studio-blueprint') {
        andyExpectedStateRef.current = null;
        setAndyRouteNotice({
          route: 'creative-studio-blueprint',
          reason: routed.reason,
          qwenCallCount: 0,
        });
        setAndyCreativeBlueprint(routed.blueprint);
        andyPhaseRef.current = 'blueprint-ready';
        setAndyPhase('blueprint-ready');
        return;
      }

      if (routed.route === 'deterministic') {
        setAndyRouteNotice({
          route: 'deterministic',
          reason: routed.reason,
          qwenCallCount: 0,
        });
        if (routed.proposal.kind === 'clarification') {
          andyExpectedStateRef.current = null;
          setAndyProposal(routed.proposal);
          setAndyClarificationQuestion(routed.proposal.question);
          andyPhaseRef.current = 'clarification';
          setAndyPhase('clarification');
          return;
        }
        const execStartMs = performance.now();
        try {
          setAndyProposal(routed.proposal);
          await engine.execute(routed.proposal.tool, routed.proposal.compiledArgs, {
            source: 'andy',
            actor: 'Task Router (deterministycznie)',
            requestId: `det-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            expectedState,
            signal: ac.signal,
          });
          const execMs = Math.round(performance.now() - execStartMs);
          setLastProviderMeta({
            providerId: selectedProviderId,
            modelId: 'deterministic-router',
            imageAttached: false,
          });
          setLastProviderTiming({
            contextBuildMs: Math.round(performance.now() - ctxStartMs) - execMs,
            inferenceMs: 0,
            planValidationMs: 0,
            planExecutionMs: execMs,
            totalMs: Math.round(performance.now() - ctxStartMs),
          });
          andyExpectedStateRef.current = null;
          andyPhaseRef.current = 'executed';
          setAndyPhase('executed');
          showToast(
            routed.proposal.kind === 'history'
              ? `Wykonano operację historii (${routed.proposal.tool}) bez wywołania modelu AI.`
              : 'Zastosowano korekcję deterministyczną (+1 krok Undo, 0 wywołań AI).'
          );
        } catch (err) {
          if (err instanceof CommandExecutionError && err.code === 'STALE_STATE') {
            andyExpectedStateRef.current = null;
            setAndyProposal(null);
            andyPhaseRef.current = 'stale';
            setAndyPhase('stale');
            return;
          }
          if (err instanceof CommandExecutionError && err.code === 'USER_REJECTED') {
            andyExpectedStateRef.current = null;
            setAndyProposal(null);
            const fallbackPhase = andyStatus?.connectionState ?? 'engine-unavailable';
            andyPhaseRef.current = fallbackPhase;
            setAndyPhase(fallbackPhase);
            showToast('Propozycja deterministyczna została odrzucona — bez zmian na zdjęciu.');
            return;
          }
          if (err instanceof CommandExecutionError && err.code === 'CANCELLED') {
            andyExpectedStateRef.current = null;
            andyPhaseRef.current = 'cancelled';
            setAndyPhase('cancelled');
            return;
          }
          andyExpectedStateRef.current = null;
          andyPhaseRef.current = 'error';
          setAndyPhase('error');
          setAndyDiagnosticMessage(
            err instanceof Error ? err.message : 'Błąd wykonania operacji deterministycznej.'
          );
        } finally {
          if (andyJobAbortRef.current === ac) {
            andyJobAbortRef.current = null;
          }
        }
        return;
      }

      // Multi-Provider branch for ChatGPT (SIWC) & Gemini (Free Tier) via CreativePlanService
      if (selectedProviderId === 'chatgpt' || selectedProviderId === 'gemini') {
        const planService = creativePlanServiceRef.current;
        if (!planService) return;
        const cloudRequestId = `cloud-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
        activeCloudRequestIdRef.current = cloudRequestId;
        andyPhaseRef.current = 'processing';
        setAndyPhase('processing');

        try {
          const consentMap = providerStatus?.cloudImageConsentByProvider ?? {
            chatgpt: false,
            gemini: false,
          };
          const allowImg = Boolean(wantCloudImagePreview && consentMap[selectedProviderId]);
          const previewUrl = allowImg ? captureScaledCloudPreviewDataUrl() : undefined;

          const outcome = await planService.generateActionablePlan({
            requestId: cloudRequestId,
            command: text,
            selectedProviderId,
            selectedModelId:
              selectedProviderId === 'chatgpt'
                ? providerStatus?.chatgpt.selectedModelId ?? undefined
                : providerStatus?.gemini.selectedModelId,
            statusSnapshot: providerStatus,
            routerContext: {
              canUndo: snap.canUndo,
              canRedo: snap.canRedo,
              hasActivePhoto: Boolean(snap.activePhoto),
              hasExistingMask,
              currentLightroom: snap.lightroom,
              canvasWidth: snap.canvasWidth,
              canvasHeight: snap.canvasHeight,
              templateId: snap.templateId,
              landmarks: snap.landmarks,
            },
            hasExistingMask,
            buildAppContext: () => {
              const liveHistogram = snap.renderedCanvas
                ? computeHistogram(snap.renderedCanvas)
                : snap.histogram;
              return buildAndyInterpretAppContext({
                lightroom: snap.lightroom,
                canUndo: snap.canUndo,
                canRedo: snap.canRedo,
                historyIndex: snap.historyIndex,
                historyLength: snap.historyLength,
                histogram: liveHistogram,
                landmarks: snap.landmarks,
                retouch: snap.retouch,
                background: snap.background,
                layers: snap.layers,
                canvasWidth: snap.canvasWidth,
                canvasHeight: snap.canvasHeight,
                templateId: snap.templateId,
              });
            },
            currentLightroom: snap.lightroom,
            historyState: { canUndo: snap.canUndo, canRedo: snap.canRedo },
            wantImagePreview: allowImg,
            cloudImageConsentByProvider: consentMap,
            previewDataUrl: previewUrl,
            signal: ac.signal,
          });

          activeCloudRequestIdRef.current = null;
          if (ac.signal.aborted) return;

          const latestState = engine.getState();
          if (
            latestState.projectId !== expectedState.projectId ||
            (latestState.stateRevision ?? stateRevisionRef.current) !== expectedState.stateRevision ||
            latestState.historyIndex !== expectedState.historyIndex
          ) {
            andyExpectedStateRef.current = null;
            setAndyProposal(null);
            andyPhaseRef.current = 'stale';
            setAndyPhase('stale');
            return;
          }

          if (outcome.kind === 'creative-plan') {
            setLastProviderMeta({
              providerId: outcome.providerId,
              modelId: outcome.modelId,
              imageAttached: outcome.imageAttached,
            });
            setLastProviderTiming(outcome.timing);
            setAndyRouteNotice({
              route: 'creative-plan',
              reason: outcome.routeResult.reason,
              qwenCallCount: outcome.providerOutput ? 1 : 0,
            });
            setAndyCreativeMeta({
              contextBuildMs: outcome.timing.contextBuildMs,
              qwenInferenceMs: outcome.timing.inferenceMs,
              qwenCallCount: outcome.providerOutput ? 1 : 0,
              qwenDeviceUsed: outcome.providerOutput?.deviceUsed ?? outcome.modelId,
              providerId: outcome.providerId,
              modelId: outcome.modelId,
            });
            setAndyCreativePlan(outcome.plan);
            andyPhaseRef.current = 'plan-ready';
            setAndyPhase('plan-ready');
            return;
          }

          if (outcome.kind === 'automatic-photo') {
            setLastProviderMeta({
              providerId: outcome.providerId,
              modelId: outcome.modelId,
              imageAttached: outcome.imageAttached,
            });
            setAndyRouteNotice({
              route: outcome.routeResult.route,
              reason: outcome.routeResult.reason,
              qwenCallCount: 1,
            });

            if (outcome.compiled.kind === 'clarification') {
              setLastProviderTiming(outcome.timing);
              andyExpectedStateRef.current = null;
              setAndyProposal(outcome.compiled);
              setAndyClarificationQuestion(outcome.compiled.question);
              andyPhaseRef.current = 'clarification';
              setAndyPhase('clarification');
              return;
            }

            setAndyProposal(outcome.compiled);
            setAndyClarificationQuestion(null);
            const execStart = performance.now();
            await engine.execute(outcome.compiled.tool, outcome.compiled.compiledArgs, {
              source: 'andy',
              actor:
                selectedProviderId === 'chatgpt'
                  ? `ChatGPT (${outcome.modelId})`
                  : `Gemini (${outcome.modelId})`,
              requestId: outcome.providerOutput.requestId,
              expectedState,
              signal: ac.signal,
            });
            const execMs = Math.round(performance.now() - execStart);
            setLastProviderTiming({
              ...outcome.timing,
              planExecutionMs: execMs,
              totalMs: outcome.timing.contextBuildMs + outcome.timing.inferenceMs + outcome.timing.planValidationMs + execMs,
            });
            andyExpectedStateRef.current = null;
            andyPhaseRef.current = 'executed';
            setAndyPhase('executed');
            setAndyDiagnosticMessage(null);
            showToast(
              `Zastosowano korekcję przez ${selectedProviderId === 'chatgpt' ? 'ChatGPT' : 'Gemini'} (+1 krok Undo).`
            );
          }
        } catch (err) {
          activeCloudRequestIdRef.current = null;
          if (
            andyStaleCancelRef.current ||
            (err instanceof CommandExecutionError && err.code === 'STALE_STATE')
          ) {
            andyExpectedStateRef.current = null;
            setAndyProposal(null);
            andyPhaseRef.current = 'stale';
            setAndyPhase('stale');
            return;
          }
          if (
            ac.signal.aborted ||
            (err instanceof CommandExecutionError && err.code === 'CANCELLED')
          ) {
            andyExpectedStateRef.current = null;
            andyPhaseRef.current = 'cancelled';
            setAndyPhase('cancelled');
            return;
          }
          if (err instanceof CommandExecutionError && err.code === 'USER_REJECTED') {
            andyExpectedStateRef.current = null;
            setAndyProposal(null);
            andyPhaseRef.current = 'ready';
            setAndyPhase('ready');
            showToast('Propozycja AI została odrzucona — bez zmian na zdjęciu.');
            return;
          }
          andyExpectedStateRef.current = null;
          const is429 =
            err instanceof AIProviderClientError &&
            (err.httpStatus === 429 || err.quotaExhausted);
          const nextPhase: AndyWorkflowPhase = is429 ? 'rate-limited' : 'error';
          andyPhaseRef.current = nextPhase;
          setAndyPhase(nextPhase);
          const msg =
            err instanceof Error ? err.message : 'Błąd komunikacji z dostawcą AI.';
          setAndyDiagnosticMessage(msg);
          if (is429) {
            void handleRefreshProvidersStatus();
          }
        } finally {
          if (andyJobAbortRef.current === ac) {
            andyJobAbortRef.current = null;
          }
        }
        return;
      }

      const engineReadyForInference = andyStatus?.connectionState === 'ready';

      // If creative-plan and Engine is unavailable, create a local deterministic plan (0 Qwen calls)
      if (routed.route === 'creative-plan' && !engineReadyForInference) {
        const contextBuildMs = Math.round(performance.now() - ctxStartMs);
        const localPlan = buildCreativeExecutionPlan({
          requestId: `creative-local-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          goal: text,
          backgroundSpec: routed.backgroundSpec,
          currentLightroom: snap.lightroom,
          hasExistingMask,
          plannerSource: 'deterministic-router',
          wantsWarmTone: routed.wantsWarmTone,
          wantsCoolTone: routed.wantsCoolTone,
          intentKind: routed.intentKind,
          landmarks: snap.landmarks,
          requestedText: routed.requestedText,
          wantsNoText: routed.wantsNoText,
          requestedSubjectSide: routed.requestedSubjectSide,
          requestedTextSide: routed.requestedTextSide,
        });
        setLastProviderMeta({
          providerId: 'andy-local',
          modelId: 'deterministic-router',
          imageAttached: false,
        });
        setLastProviderTiming({
          contextBuildMs,
          inferenceMs: 0,
          planValidationMs: 0,
          planExecutionMs: 0,
          totalMs: contextBuildMs,
        });
        setAndyRouteNotice({
          route: 'creative-plan',
          reason: `${routed.reason} Engine jest offline — przygotowano plan lokalny bez Qwen.`,
          qwenCallCount: 0,
        });
        setAndyCreativeMeta({
          contextBuildMs,
          qwenInferenceMs: 0,
          qwenCallCount: 0,
          qwenDeviceUsed: null,
          providerId: 'andy-local',
          modelId: 'deterministic-router',
        });
        setAndyCreativePlan(localPlan);
        andyPhaseRef.current = 'plan-ready';
        setAndyPhase('plan-ready');
        return;
      }

      andyPhaseRef.current = 'queued';
      setAndyPhase('queued');

      let startedJobId: string | null = null;
      let jobFinishedOnEngine = false;

      try {
        const liveHistogram = snap.renderedCanvas
          ? computeHistogram(snap.renderedCanvas)
          : snap.histogram;
        const appContext = buildAndyInterpretAppContext({
          lightroom: snap.lightroom,
          canUndo: snap.canUndo,
          canRedo: snap.canRedo,
          historyIndex: snap.historyIndex,
          historyLength: snap.historyLength,
          histogram: liveHistogram,
          landmarks: snap.landmarks,
          retouch: snap.retouch,
          background: snap.background,
          layers: snap.layers,
          canvasWidth: snap.canvasWidth,
          canvasHeight: snap.canvasHeight,
          templateId: snap.templateId,
        });
        const contextBuildMs = Math.round(performance.now() - ctxStartMs);

        const qwenCommand =
          routed.route === 'creative-plan'
            ? `Zadanie wieloetapowe Lumina (${routed.intentKind}): aplikacja wykona osobno format, segmentację postaci i podmianę tła (${routed.backgroundSpec.labelPl}). Zaproponuj wyłącznie jedną akcję apply_adjustments (mode="delta" lub "set"), aby dopasować oświetlenie, cienie i balans bieli postaci do nowego tła. Polecenie użytkownika: "${text}"`
            : text;

        const qwenStartMs = performance.now();
        const started = await client.submitInterpretJob(
          {
            command: qwenCommand,
            appContext,
            timeoutSeconds: 90,
          },
          ac.signal
        );

        if (ac.signal.aborted) {
          if (started.jobId) {
            setAndyActiveJobId(started.jobId);
            andyActiveJobIdRef.current = started.jobId;
            void confirmCancelActiveAndyJob(started.jobId, 'cancelled');
          }
          return;
        }

        startedJobId = started.jobId;
        setAndyActiveJobId(started.jobId);
        andyActiveJobIdRef.current = started.jobId;
        setAndyQueuePosition(started.queuePosition ?? null);
        const startPhase: AndyWorkflowPhase =
          started.status === 'running' ? 'processing' : 'queued';
        andyPhaseRef.current = startPhase;
        setAndyPhase(startPhase);

        const startedAtMs = Date.now();
        const deadline = startedAtMs + 120_000;
        let finalPoll: Awaited<ReturnType<AndyAssistantClient['pollInterpretJob']>> | null =
          null;
        let pollIndex = 0;
        let consecutive429s = 0;
        let pendingRateLimitWaitMs: number | null = null;

        while (!ac.signal.aborted && Date.now() < deadline) {
          const elapsedMs = Date.now() - startedAtMs;
          const waitMs =
            pendingRateLimitWaitMs !== null
              ? pendingRateLimitWaitMs
              : pollIndex === 0
                ? 1500
                : elapsedMs < 15_000
                  ? 2000
                  : elapsedMs < 30_000
                    ? 3500
                    : 5000;
          pendingRateLimitWaitMs = null;

          const boundedWaitMs = Math.min(waitMs, Math.max(0, deadline - Date.now()));
          if (boundedWaitMs <= 0) break;

          await new Promise<void>((resolve) => {
            const timer = window.setTimeout(() => {
              ac.signal.removeEventListener('abort', onAbortWait);
              resolve();
            }, boundedWaitMs);
            const onAbortWait = () => {
              window.clearTimeout(timer);
              resolve();
            };
            ac.signal.addEventListener('abort', onAbortWait, { once: true });
          });

          if (ac.signal.aborted) return;

          const live = engine.getState();
          if (
            live.projectId !== expectedState.projectId ||
            (live.stateRevision ?? stateRevisionRef.current) !== expectedState.stateRevision ||
            live.historyIndex !== expectedState.historyIndex
          ) {
            andyStaleCancelRef.current = true;
            andyExpectedStateRef.current = null;
            await confirmCancelActiveAndyJob(started.jobId, 'stale');
            return;
          }

          pollIndex += 1;
          let poll: Awaited<ReturnType<AndyAssistantClient['pollInterpretJob']>>;
          try {
            poll = await client.pollInterpretJob(started.jobId, ac.signal);
            consecutive429s = 0;
            setAndyDiagnosticMessage(null);
          } catch (pollErr) {
            if (ac.signal.aborted) return;
            if (pollErr instanceof AndyAssistantRequestError && pollErr.httpStatus === 429) {
              consecutive429s += 1;
              const backoffMs =
                typeof pollErr.retryAfterSeconds === 'number' && pollErr.retryAfterSeconds > 0
                  ? Math.min(60_000, Math.max(1500, pollErr.retryAfterSeconds * 1000))
                  : Math.min(30_000, 5000 * Math.pow(2, consecutive429s - 1));
              if (consecutive429s <= 4 && Date.now() + backoffMs < deadline) {
                pendingRateLimitWaitMs = backoffMs;
                andyPhaseRef.current = 'rate-limited';
                setAndyPhase('rate-limited');
                setAndyDiagnosticMessage(
                  `${pollErr.message} Kolejne sprawdzenie statusu za ${Math.ceil(backoffMs / 1000)} s.`
                );
                continue;
              }
            }
            throw pollErr;
          }

          if (ac.signal.aborted) return;

          setAndyQueuePosition(poll.queuePosition ?? null);
          if (poll.status === 'queued') {
            andyPhaseRef.current = 'queued';
            setAndyPhase('queued');
            continue;
          }
          if (poll.status === 'running') {
            andyPhaseRef.current = 'processing';
            setAndyPhase('processing');
            continue;
          }
          if (poll.status === 'cancelled') {
            jobFinishedOnEngine = true;
            andyExpectedStateRef.current = null;
            setAndyActiveJobId(null);
            andyActiveJobIdRef.current = null;
            setAndyCancelPending(false);
            setAndyQueuePosition(null);
            const nextP: AndyWorkflowPhase = andyStaleCancelRef.current
              ? 'stale'
              : 'cancelled';
            andyPhaseRef.current = nextP;
            setAndyPhase(nextP);
            return;
          }
          if (
            poll.status === 'failed' ||
            poll.status === 'expired' ||
            poll.status === 'timed_out'
          ) {
            jobFinishedOnEngine = true;
            throw new Error(
              poll.errorMessage ||
                'Zadanie interpretacji zakończyło się błędem po stronie Andy AI Engine.'
            );
          }
          if (poll.status === 'completed') {
            jobFinishedOnEngine = true;
            finalPoll = poll;
            break;
          }
        }

        if (ac.signal.aborted) return;

        if (!finalPoll || !finalPoll.output) {
          andyExpectedStateRef.current = null;
          await confirmCancelActiveAndyJob(
            started.jobId,
            'error',
            'Przekroczono czas oczekiwania na wynik zadania w Andy AI Engine. Wysłano anulowanie zadania.'
          );
          return;
        }

        const qwenInferenceMs = Math.round(performance.now() - qwenStartMs);

        if (finalPoll.diagnosticReport !== undefined) {
          setAndyDiagnosticReport(finalPoll.diagnosticReport ?? null);
        }

        setAndyActiveJobId(null);
        andyActiveJobIdRef.current = null;
        setAndyCancelPending(false);
        setAndyQueuePosition(null);

        const latestBeforeCompile = engine.getState();
        if (
          latestBeforeCompile.projectId !== expectedState.projectId ||
          (latestBeforeCompile.stateRevision ?? stateRevisionRef.current) !==
            expectedState.stateRevision ||
          latestBeforeCompile.historyIndex !== expectedState.historyIndex
        ) {
          andyExpectedStateRef.current = null;
          setAndyProposal(null);
          andyPhaseRef.current = 'stale';
          setAndyPhase('stale');
          return;
        }

        const valStartMs = performance.now();
        const compiled = compileAndyProposal(
          finalPoll.output,
          latestBeforeCompile.lightroom,
          {
            canUndo: latestBeforeCompile.canUndo,
            canRedo: latestBeforeCompile.canRedo,
          }
        );
        const planValidationMs = Math.round(performance.now() - valStartMs);

        setAndyStatus((prev) => (prev ? { ...prev, inferenceConfirmed: true } : prev));
        const activeAndyModelId = finalPoll.modelId || andyStatus?.modelId || 'qwen3.5-9b-heretic';

        if (routed.route === 'creative-plan') {
          const qwenLightingArgs =
            compiled.kind === 'adjustments' ? compiled.compiledArgs : null;
          const creativePlan = buildCreativeExecutionPlan({
            requestId: finalPoll.requestId,
            goal: text,
            backgroundSpec: routed.backgroundSpec,
            currentLightroom: latestBeforeCompile.lightroom,
            hasExistingMask: hasSubjectMaskOnLayers(latestBeforeCompile.layers),
            plannerSource: 'qwen-assisted',
            qwenLightingArgs,
            wantsWarmTone: routed.wantsWarmTone,
            wantsCoolTone: routed.wantsCoolTone,
            intentKind: routed.intentKind,
            landmarks: latestBeforeCompile.landmarks,
            requestedText: routed.requestedText,
            wantsNoText: routed.wantsNoText,
            requestedSubjectSide: routed.requestedSubjectSide,
            requestedTextSide: routed.requestedTextSide,
          });
          setLastProviderMeta({
            providerId: 'andy-local',
            modelId: activeAndyModelId,
            imageAttached: false,
          });
          setLastProviderTiming({
            contextBuildMs,
            inferenceMs: qwenInferenceMs,
            planValidationMs,
            planExecutionMs: 0,
            totalMs: contextBuildMs + qwenInferenceMs + planValidationMs,
          });
          setAndyRouteNotice({
            route: 'creative-plan',
            reason: routed.reason,
            qwenCallCount: 1,
          });
          setAndyCreativeMeta({
            contextBuildMs,
            qwenInferenceMs,
            qwenCallCount: 1,
            qwenDeviceUsed: finalPoll.deviceUsed ?? null,
            providerId: 'andy-local',
            modelId: activeAndyModelId,
          });
          setAndyCreativePlan(creativePlan);
          andyPhaseRef.current = 'plan-ready';
          setAndyPhase('plan-ready');
          return;
        }

        setAndyRouteNotice({
          route: 'automatic-photo',
          reason: routed.reason,
          qwenCallCount: 1,
        });

        if (compiled.kind === 'clarification') {
          setLastProviderMeta({
            providerId: 'andy-local',
            modelId: activeAndyModelId,
            imageAttached: false,
          });
          setLastProviderTiming({
            contextBuildMs,
            inferenceMs: qwenInferenceMs,
            planValidationMs,
            planExecutionMs: 0,
            totalMs: contextBuildMs + qwenInferenceMs + planValidationMs,
          });
          andyExpectedStateRef.current = null;
          setAndyProposal(compiled);
          setAndyClarificationQuestion(compiled.question);
          andyPhaseRef.current = 'clarification';
          setAndyPhase('clarification');
          return;
        }

        setAndyProposal(compiled);
        setAndyClarificationQuestion(null);

        const execStartMs = performance.now();
        await engine.execute(compiled.tool, compiled.compiledArgs, {
          source: 'andy',
          actor: 'Andy AI (Qwen)',
          requestId: finalPoll.requestId,
          expectedState,
          signal: ac.signal,
        });
        const planExecutionMs = Math.round(performance.now() - execStartMs);
        setLastProviderMeta({
          providerId: 'andy-local',
          modelId: activeAndyModelId,
          imageAttached: false,
        });
        setLastProviderTiming({
          contextBuildMs,
          inferenceMs: qwenInferenceMs,
          planValidationMs,
          planExecutionMs,
          totalMs: contextBuildMs + qwenInferenceMs + planValidationMs + planExecutionMs,
        });

        andyExpectedStateRef.current = null;
        andyPhaseRef.current = 'executed';
        setAndyPhase('executed');
        setAndyDiagnosticMessage(null);
        showToast(
          compiled.kind === 'history'
            ? `Wykonano operację historii (${compiled.tool}) przez Andy AI.`
            : 'Zastosowano korekcję Andy AI (+1 krok Undo).'
        );
      } catch (err) {
        const resultStageTerminalErrors = new Set([
          'INVALID_OUTPUT_SCHEMA',
          'INVALID_MODEL_JSON',
          'INVALID_JOB_RESULT_CONTRACT',
          'EMPTY_JOB_RESULT',
          'ENGINE_INFERENCE_FAILED',
          'CONTRACT_MISMATCH',
          'REQUEST_ID_MISMATCH',
          'JOB_ID_MISMATCH',
          'MODEL_ID_MISMATCH',
          'CAPABILITY_MISMATCH',
        ]);
        const isTerminalResultFailure =
          err instanceof AndyAssistantRequestError && resultStageTerminalErrors.has(err.code);
        if (jobFinishedOnEngine || isTerminalResultFailure) {
          setAndyActiveJobId(null);
          andyActiveJobIdRef.current = null;
          setAndyCancelPending(false);
        }
        setAndyQueuePosition(null);

        if (
          andyStaleCancelRef.current ||
          (err instanceof CommandExecutionError && err.code === 'STALE_STATE')
        ) {
          andyExpectedStateRef.current = null;
          setAndyProposal(null);
          andyPhaseRef.current = 'stale';
          setAndyPhase('stale');
          return;
        }

        if (
          ac.signal.aborted ||
          (err instanceof CommandExecutionError && err.code === 'CANCELLED')
        ) {
          if (!andyActiveJobIdRef.current) {
            andyExpectedStateRef.current = null;
            andyPhaseRef.current = 'cancelled';
            setAndyPhase('cancelled');
          }
          return;
        }

        if (
          err instanceof CommandExecutionError &&
          err.code === 'USER_REJECTED'
        ) {
          andyExpectedStateRef.current = null;
          setAndyProposal(null);
          const fallbackPhase = andyStatus?.connectionState ?? 'ready';
          andyPhaseRef.current = fallbackPhase;
          setAndyPhase(fallbackPhase);
          showToast('Propozycja Andy AI została odrzucona — bez zmian na zdjęciu.');
          return;
        }

        if (startedJobId && !jobFinishedOnEngine && !isTerminalResultFailure) {
          const errMsg =
            err instanceof Error
              ? err.message
              : 'Nie udało się odczytać wyniku zadania z Andy AI Engine.';
          andyExpectedStateRef.current = null;
          await confirmCancelActiveAndyJob(startedJobId, 'error', errMsg);
          return;
        }

        andyExpectedStateRef.current = null;
        const is429 = err instanceof AndyAssistantRequestError && err.httpStatus === 429;
        const nextPhase: AndyWorkflowPhase = is429 ? 'rate-limited' : 'error';
        andyPhaseRef.current = nextPhase;
        setAndyPhase(nextPhase);
        const msg =
          err instanceof Error
            ? err.message
            : 'Nie udało się wykonać polecenia przez Andy AI Engine.';
        if (err instanceof AndyAssistantRequestError) {
          if (err.diagnosticReport !== undefined) {
            setAndyDiagnosticReport(err.diagnosticReport ?? null);
          }
          const zodDetails =
            err.zodErrors && err.zodErrors.length > 0
              ? `\nBłędy walidacji Zod (${err.zodErrors.length}):\n${err.zodErrors
                  .map((zErr, idx) => `${idx + 1}. ${zErr}`)
                  .join('\n')}`
              : '';
          setAndyDiagnosticMessage(`${msg}${zodDetails}`);
        } else {
          setAndyDiagnosticMessage(msg);
        }
        if (
          err instanceof AndyAssistantRequestError &&
          (err.code === 'ENGINE_UNAVAILABLE' ||
            err.code === 'UNAUTHORIZED' ||
            err.code === 'FORBIDDEN')
        ) {
          void handleRefreshAndyStatus(false);
        }
      } finally {
        if (andyJobAbortRef.current === ac) {
          andyJobAbortRef.current = null;
        }
      }
    },
    [
      andyCommandText,
      andyStatus?.connectionState,
      andyStatus?.modelId,
      captureScaledCloudPreviewDataUrl,
      clearForNewCommand,
      confirmCancelActiveAndyJob,
      handleRefreshAndyStatus,
      handleRefreshProvidersStatus,
      isCommitInFlight,
      providerStatus,
      selectedProviderId,
      setAndyCreativeBlueprint,
      setAndyCreativeMeta,
      setAndyCreativePlan,
      setAndyRouteNotice,
      showToast,
      wantCloudImagePreview,
    ]
  );

  const handleRunAndySyncDiagnostic = useCallback(async () => {
    const client = andyClientRef.current;
    const engine = commandEngineRef.current;
    if (!client || !engine) return;
    const snap = engine.getState();
    setAndyStatusLoading(true);
    try {
      const liveHistogram = snap.renderedCanvas
        ? computeHistogram(snap.renderedCanvas)
        : snap.histogram;
      const appContext = buildAndyInterpretAppContext({
        lightroom: snap.lightroom,
        canUndo: snap.canUndo,
        canRedo: snap.canRedo,
        historyIndex: snap.historyIndex,
        historyLength: snap.historyLength,
        histogram: liveHistogram,
        landmarks: snap.landmarks,
        retouch: snap.retouch,
        background: snap.background,
        layers: snap.layers,
        canvasWidth: snap.canvasWidth,
        canvasHeight: snap.canvasHeight,
        templateId: snap.templateId,
      });
      const res = await client.runSyncTest({
        command: 'Rozjaśnij cienie',
        appContext,
        timeoutSeconds: 30,
      });
      if (res.diagnosticReport !== undefined) {
        setAndyDiagnosticReport(res.diagnosticReport ?? null);
      }
      setAndyStatus((prev) => (prev ? { ...prev, inferenceConfirmed: true } : prev));
      setAndyDiagnosticMessage(
        `Test synchroniczny OK (request_id: ${res.requestId}). Intencja: „${res.output.intent}”, propozycji: ${res.output.proposed_actions.length} (zdjęcie niezmodyfikowane).`
      );
      showToast('Test diagnostyczny /api/v1/inference zakończony pomyślnie.');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Test diagnostyczny /api/v1/inference nie powiódł się.';
      if (err instanceof AndyAssistantRequestError) {
        if (err.diagnosticReport !== undefined) {
          setAndyDiagnosticReport(err.diagnosticReport ?? null);
        }
        const zodDetails =
          err.zodErrors && err.zodErrors.length > 0
            ? `\nBłędy walidacji Zod (${err.zodErrors.length}):\n${err.zodErrors
                .map((zErr, idx) => `${idx + 1}. ${zErr}`)
                .join('\n')}`
            : '';
        setAndyDiagnosticMessage(`${msg}${zodDetails}`);
      } else {
        setAndyDiagnosticMessage(msg);
      }
      showToast(msg, 'error');
    } finally {
      setAndyStatusLoading(false);
    }
  }, [showToast]);

  // Refresh Andy Engine & multi-provider status when opening Centrum AI.
  // Never cancel or revert active/completed AI work when switching tools or closing Centrum AI.
  useEffect(() => {
    if (leftModule === 'andy-ai') {
      void handleRefreshAndyStatus(false);
      void handleRefreshProvidersStatus();
    }
  }, [leftModule, handleRefreshAndyStatus, handleRefreshProvidersStatus]);

  const currentRoutePreview = andyCommandText.trim()
    ? routePhotographyTask(andyCommandText, {
        canUndo: historyIdxRef.current > 0,
        canRedo: historyIdxRef.current < historyRef.current.length - 1,
        hasActivePhoto: Boolean(activePhoto),
        hasExistingMask: hasSubjectMaskOnLayers(layers),
        currentLightroom: lightroom,
        canvasWidth,
        canvasHeight,
        templateId: activeTemplateId,
        landmarks,
      })
    : null;
  const canSubmitAndyWithoutEngine = Boolean(
    currentRoutePreview && currentRoutePreview.route !== 'automatic-photo'
  );
  const activeOrLastCreativePreview =
    andyCreativePreviewSession ?? andyLastCreativeReport;
  const andyCreativePreviewUi: AndyCreativePreviewUiData | null = activeOrLastCreativePreview
    ? {
        beforePreviewDataUrl: activeOrLastCreativePreview.beforePreviewDataUrl,
        afterPreviewDataUrl: activeOrLastCreativePreview.afterPreviewDataUrl,
        report: activeOrLastCreativePreview.report,
      }
    : null;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#121214] text-[#ECECEF] overflow-hidden">
      {/* Top Studio Header (Strict 3-zone contract) */}
      <TopBar
        activeModule={leftModule}
        isFaceInspectorActive={rightTab === 'retouch'}
        onSelectModule={handleSelectLeftModule}
        onOpenFaceInspector={() => setRightTab('retouch')}
        onOpenExport={() => setExportOpen(true)}
        canUndo={historyIdxRef.current > 0}
        canRedo={historyIdxRef.current < historyRef.current.length - 1}
        onUndo={handleUndo}
        onRedo={handleRedo}
      />

      {/* Main 3-Column Lightroom Workstation */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* Left Studio Modules Sidebar */}
        <LeftSidebar
          activeModule={leftModule}
          activeTemplateId={activeTemplateId}
          showSafeZones={showSafeZones}
          photos={photos}
          activePhotoId={activePhotoId}
          background={background}
          selectedLayer={selectedLayer}
          hasCutout={hasCutout}
          isBusy={isBusy}
          customColors={customColors}
          customGradients={customGradients}
          customTextTemplates={customTextTemplates}
          favoriteTextTemplateIds={favoriteTextTemplateIds}
          favoriteElementIds={favoriteElementIds}
          recentProjectsCount={recentProjects.length}
          hasCopiedLayer={hasCopiedLayer}
          bgEyedropperActive={bgEyedropperActive}
          preferences={preferences}
          onSelectPhoto={initializePhotoWorkspace}
          onUploadPhotos={handleUploadPhotos}
          onDeleteImportedPhoto={handleDeleteImportedPhoto}
          onSelectTemplate={handleSelectTemplate}
          onToggleSafeZones={() => setShowSafeZones((s) => !s)}
          onApplyQuickLayout={handleApplyQuickLayout}
          onApplyLightroomPreset={handleApplyLightroomPreset}
          onUpdateBackground={(patch) => setBackground((prev) => ({ ...prev, ...patch }))}
          onDeleteBackgroundLayer={handleDeleteBackgroundLayer}
          onToggleBgEyedropper={() => {
            setMaskBrush((prev) => ({ ...prev, active: false }));
            setBgEyedropperActive((prev) => !prev);
          }}
          onSaveCustomColor={(hex) => {
            if (!customColors.includes(hex)) {
              setCustomColors((prev) => [hex, ...prev]);
              showToast(`Zapisano własny kolor ${hex.toUpperCase()}.`);
            }
          }}
          onDeleteCustomColor={(hex) =>
            setCustomColors((prev) => prev.filter((c) => c !== hex))
          }
          onSaveCustomGradient={(name) => {
            const stops = (
              background.gradientStops.length === 3
                ? [background.gradientStops[0], background.gradientStops[1], background.gradientStops[2]]
                : [background.gradientStops[0] || '#0F172A', background.gradientStops[1] || '#3B82F6']
            ) as CustomGradient['stops'];
            const g: CustomGradient = {
              id: makeId('grad'),
              name,
              type: background.gradientType,
              angle: background.gradientAngle,
              stops,
            };
            setCustomGradients((prev) => [g, ...prev]);
            showToast(`Zapisano własny gradient „${name}”.`);
          }}
          onDeleteCustomGradient={(id) =>
            setCustomGradients((prev) => prev.filter((g) => g.id !== id))
          }
          onOpenGrabCutModal={handleOpenGrabCutModal}
          onOpenBiRefNetModal={handleOpenBiRefNetModal}
          onRestoreOriginalBackground={handleRestoreOriginalBackground}
          onAddText={handleAddText}
          onSaveCustomTextTemplate={(name, layer) => {
            const {
              id: _id,
              name: _n,
              type: _t,
              visible: _v,
              locked: _l,
              opacity: _o,
              blendMode: _b,
              x: _x,
              y: _y,
              width: _w,
              height: _h,
              rotation: _r,
              ...style
            } = layer;
            const tpl: TextTemplate = {
              id: makeId('txttpl'),
              name,
              isCustom: true,
              previewText: layer.text.slice(0, 22),
              style,
            };
            setCustomTextTemplates((prev) => [tpl, ...prev]);
            showToast(`Zapisano własny szablon tekstowy „${name}”.`);
          }}
          onDeleteCustomTextTemplate={(id) =>
            setCustomTextTemplates((prev) => prev.filter((t) => t.id !== id))
          }
          onApplyTextTemplateToSelected={(tpl) => {
            if (!selectedLayer || selectedLayer.type !== 'text') return;
            const { text: _ignoreText, ...styleWithoutText } = tpl.style;
            handleUpdateLayer(selectedLayer.id, styleWithoutText);
            setTimeout(() => commitHistory(), 20);
          }}
          onToggleFavoriteTextTemplate={(id) =>
            setFavoriteTextTemplateIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev]
            )
          }
          onToggleFavoriteElement={(id) =>
            setFavoriteElementIds((prev) =>
              prev.includes(id) ? prev.filter((x) => x !== id) : [id, ...prev]
            )
          }
          onCopySelectedLayer={handleCopySelectedLayer}
          onPasteLayer={handlePasteLayer}
          onDeleteSelectedLayer={handleDeleteSelectedLayer}
          onAddElement={handleAddElement}
          onUpdateSelectedLayer={(patch) => {
            if (!selectedLayerId) return;
            handleUpdateLayer(selectedLayerId, patch);
          }}
          onUpdatePreferences={(patch) =>
            setPreferences((prev) => ({ ...prev, ...patch }))
          }
          onClearRecentProjects={() => {
            const ids = recentProjects.map((p) => p.id);
            setRecentProjects([]);
            ids.forEach((id) => deleteRecentProjectFromDb(id).catch(() => {}));
            showToast('Wyczyszczono listę ostatnich projektów.');
          }}
          onCommitHistory={commitHistory}
          canvasWidth={canvasWidth}
          canvasHeight={canvasHeight}
          aiTargetPhotoLayer={grabCutTargetLayer}
          characterName={characterName}
          characterRefs={characterRefs}
          onChangeCharacterName={setCharacterName}
          onAddCharacterRefs={(items) =>
            setCharacterRefs((prev) => [...prev, ...items].slice(0, 5))
          }
          onRemoveCharacterRef={(id) =>
            setCharacterRefs((prev) => prev.filter((item) => item.id !== id))
          }
          onClearCharacterRefs={() => setCharacterRefs([])}
          onCaptureFullCanvas={handleCaptureFullCanvas}
          onAddAiLayer={handleAddAiLayer}
          onReplaceLayerWithAi={handleReplaceLayerWithAi}
          onSetAiBackgroundImage={handleSetAiBackgroundImage}
          onOpenAiAsNewProject={handleOpenAiAsNewProject}
          onShowToast={showToast}
          restorationSourceWidth={restorationSourceWidth}
          restorationSourceHeight={restorationSourceHeight}
          restorationToolMode={restorationToolMode}
          restorationBrushActive={restorationBrushActive}
          restorationBrushSize={restorationBrushSize}
          hasRepairMask={Boolean(restorationMaskSrc)}
          colorPins={colorPins}
          activePinColor={activePinColor}
          restorationProcessing={restorationProcessing}
          restorationStatus={restorationStatus}
          onChangeRestorationToolMode={(mode) => {
            setRestorationToolMode(mode);
            setRestorationBrushActive(false);
          }}
          onToggleRestorationBrush={(active) => {
            setMaskBrush((prev) => ({ ...prev, active: false }));
            setAdjustmentBrush((prev) => ({ ...prev, active: false }));
            setBgEyedropperActive(false);
            setRestorationBrushActive(active);
          }}
          onChangeRestorationBrushSize={setRestorationBrushSize}
          onAutoDetectScratches={handleAutoDetectScratches}
          onClearRepairMask={() => {
            setRestorationMaskSrc(null);
            setRestorationStatus(null);
          }}
          onApplyInpaint={handleApplyInpaint}
          onApplySharpen={handleApplySharpen}
          onChangeActivePinColor={setActivePinColor}
          onDeleteColorPin={(id) => setColorPins((prev) => prev.filter((p) => p.id !== id))}
          onClearColorPins={() => setColorPins([])}
          onApplyColorize={handleApplyColorize}
          onApplyUpscale={handleApplyUpscale}
          activeLightroom={lightroom}
          activeRetouch={retouch}
          brandKit={brandKit}
          customCompTemplates={customCompTemplates}
          guides={guides}
          showGuides={showGuides}
          onUpdateBrandKit={(patch) => setBrandKit((prev) => ({ ...prev, ...patch }))}
          onAddBrandLogoLayer={handleAddBrandLogoLayer}
          onApplyBrandColor={handleApplyBrandColor}
          onAddBrandText={handleAddBrandText}
          onSaveCompositionTemplate={handleSaveCompositionTemplate}
          onApplyCompositionTemplate={handleApplyCompositionTemplate}
          onDeleteCompositionTemplate={(id) =>
            setCustomCompTemplates((prev) => prev.filter((t) => t.id !== id))
          }
          onToggleShowGuides={() => setShowGuides((v) => !v)}
          onAddGuide={(orientation, position) =>
            setGuides((prev) => [...prev, { id: makeId('guide'), orientation, position }])
          }
          onClearGuides={() => setGuides([])}
          activeProjectId={activeProjectId}
          activeProjectName={activePhoto?.name ?? 'Projekt Lumina'}
          mcpSettings={mcpSettings}
          mcpRuntimeStatus={mcpRuntimeStatus}
          mcpManagedStatus={mcpManagedStatus}
          mcpDiagnostics={mcpDiagnostics}
          mcpTransportMode={mcpTransportMode}
          mcpServerBusy={mcpServerBusy}
          mcpAuditLog={mcpAuditLog}
          onToggleMcpEnabled={handleToggleMcpEnabled}
          onUpdateMcpSettings={(patch) =>
            setMcpSettings((prev) => {
              const next = { ...prev, ...patch };
              runtimeSnapshotRef.current.mcpSettings = next;
              return next;
            })
          }
          onChangeMcpTransportMode={handleChangeMcpTransportMode}
          onStartMcpServer={handleStartMcpServer}
          onStopMcpServer={handleStopMcpServer}
          onTestMcpConnection={handleTestMcpConnection}
          onCopyMcpClientConfig={handleCopyMcpClientConfig}
          onToggleApproveCurrentProject={handleToggleApproveCurrentProject}
          onClearMcpAuditLog={() => setMcpAuditLog([])}
          andyPanelProps={{
            status: andyStatus,
            statusLoading: andyStatusLoading,
            phase: andyPhase,
            commandText: andyCommandText,
            activeJobId: andyActiveJobId,
            cancelPending: andyCancelPending,
            queuePosition: andyQueuePosition,
            proposal: andyProposal,
            clarificationQuestion: andyClarificationQuestion,
            diagnosticMessage: andyDiagnosticMessage,
            diagnosticsEnabled: andyDiagnosticsEnabled,
            diagnosticReport: andyDiagnosticReport,
            activeProjectName: activePhoto?.name ?? 'Projekt Lumina',
            hasActivePhoto: Boolean(activePhoto),
            canSubmitWithoutEngine: canSubmitAndyWithoutEngine,
            routeNotice: andyRouteNotice,
            creativePlan: andyCreativePlan,
            creativePlanWillSkipSegmentation: hasSubjectMaskOnLayers(layers),
            creativeStepResults: andyCreativeStepResults,
            creativeProgress: andyCreativeProgress,
            creativePreview: andyCreativePreviewUi,
            creativeCommitting,
            creativeTransactionDiagnostics: andyCreativeTransactionDiag,
            creativeBlueprint: andyCreativeBlueprint,
            lastAiPlanUndoInfo,
            providerStatus,
            selectedProviderId,
            providerBusy,
            wantCloudImagePreview,
            lastProviderTiming,
            lastProviderMeta,
            onSelectProvider: handleSelectProvider,
            onRefreshProvidersStatus: handleRefreshProvidersStatus,
            onStartChatGPTLogin: handleStartChatGPTLogin,
            onPollChatGPTAuth: handlePollChatGPTAuth,
            onRefreshChatGPTModels: handleRefreshChatGPTModels,
            onRunChatGPTDiagnosticTest: handleRunChatGPTDiagnosticTest,
            onLogoutChatGPT: handleLogoutChatGPT,
            onAcknowledgeChatGPTPolicy: handleAcknowledgeChatGPTPolicy,
            onToggleWantCloudImagePreview: setWantCloudImagePreview,
            onSetCloudImageConsent: handleSetCloudImageConsent,
            onChangeCommandText: setAndyCommandText,
            onRefreshStatus: () => void handleRefreshAndyStatus(true),
            onSaveConfig: handleSaveAndyConfig,
            onToggleDiagnostics: handleToggleAndyDiagnostics,
            onInterpret: handleInterpretAndy,
            onCancel: handleCancelAndy,
            onApproveProposal: handleApproveAndyProposal,
            onRejectProposal: handleRejectAndyProposal,
            onExecuteCreativePlan: () => void handleExecuteCreativePlan(),
            onExecuteCreativePreview: () => void handleExecuteCreativePreview(),
            onCommitCreativePreview: () => void handleCommitCreativePreview(),
            onUndoEntireAiPlan: () => void handleUndoEntireAiPlan(),
            onDiscardCreativePlan: () => void handleDiscardCreativePlan(),
            onToggleBeforeAfterCanvas: () =>
              setBeforeAfter((prev) => ({
                ...prev,
                enabled: !prev.enabled,
                mode: 'split',
              })),
            onRunSyncDiagnostic: handleRunAndySyncDiagnostic,
          }}
        />

        {/* Center Real-time Multi-Layer Preview Viewport */}
        <InteractiveCanvas
          canvasWidth={canvasWidth}
          canvasHeight={canvasHeight}
          template={activeTemplate}
          background={background}
          bgImageEl={bgImageEl}
          layers={layers}
          selectedLayerId={selectedLayerId}
          processedPhotoMap={processedPhotoMap}
          photoMaskMap={photoMaskMap}
          photoOverlayLayer={photoOverlayLayer}
          originalImageEl={originalImageEl}
          beforeAfter={beforeAfter}
          showSafeZones={showSafeZones}
          showFaceGuides={showFaceGuides}
          snapToCenter={preferences.snapToCenter}
          eyedropperActive={bgEyedropperActive}
          maskBrush={maskBrush}
          landmarks={landmarks}
          canUndo={historyIdxRef.current > 0}
          canRedo={historyIdxRef.current < historyRef.current.length - 1}
          isBusy={isBusy}
          busyProgress={busyProgress}
          onSelectLayer={(id) => {
            setSelectedLayerId(id);
            const target = layers.find((l) => l.id === id);
            if (target?.type === 'text') setLeftModule('text');
            else if (target?.type === 'element') setLeftModule('elements');
          }}
          onUpdateLayer={handleUpdateLayer}
          onUpdateLayersBatch={handleUpdateLayersBatch}
          onUpdateLandmarks={(patch) => setLandmarks((prev) => ({ ...prev, ...patch }))}
          onCommitHistory={commitHistory}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onOpenBiRefNetModal={handleOpenBiRefNetModal}
          onUpdateBeforeAfter={(patch) => setBeforeAfter((prev) => ({ ...prev, ...patch }))}
          onRenderedCanvas={handleRenderedCanvas}
          onDropImageFile={handleUploadPhoto}
          onSelectTemplate={handleSelectTemplate}
          onPickColor={(hex) => {
            setBackground((prev) => ({ ...prev, mode: 'solid', visible: true, solidColor: hex }));
            setBgEyedropperActive(false);
            setTimeout(() => commitHistory(), 20);
            showToast(`Pobrano kolor tła ${hex.toUpperCase()} pipetą.`);
          }}
          onCancelEyedropper={() => setBgEyedropperActive(false)}
          onDuplicateLayer={handleDuplicateLayer}
          onDeleteLayer={handleDeleteLayer}
          onUpdateMaskBrush={(patch) => setMaskBrush((prev) => ({ ...prev, ...patch }))}
          onStartMaskEdit={handleStartMaskEdit}
          onInvertMask={handleInvertLayerMask}
          requestedZoom={requestedZoom}
          onZoomModeChange={setCurrentZoomMode}
          studioLights={lightroom.studioLights ?? []}
          selectedLightId={selectedLightId}
          onSelectLight={setSelectedLightId}
          onUpdateLight={handleUpdateStudioLight}
          onLightDragStateChange={setIsDraggingRelight}
          adjustmentMasks={lightroom.adjustmentMasks ?? []}
          selectedAdjMaskId={selectedAdjMaskId}
          adjustmentBrush={adjustmentBrush}
          onUpdateAdjMask={handleUpdateAdjMask}
          onUpdateAdjBrush={(patch) => setAdjustmentBrush((prev) => ({ ...prev, ...patch }))}
          activeLeftModule={leftModule}
          restorationToolMode={restorationToolMode}
          restorationBrushActive={restorationBrushActive}
          restorationBrushSize={restorationBrushSize}
          restorationMaskSrc={restorationMaskSrc}
          onCommitRepairMask={(url) => {
            ensureImageLoaded(url).catch(() => {});
            setRestorationMaskSrc(url);
          }}
          colorPins={colorPins}
          onAddColorPin={(nx, ny) =>
            setColorPins((prev) => [
              ...prev,
              { id: makeId('pin'), x: nx, y: ny, color: activePinColor, radius: 0.16 },
            ])
          }
          onMoveColorPin={(id, nx, ny) =>
            setColorPins((prev) => prev.map((p) => (p.id === id ? { ...p, x: nx, y: ny } : p)))
          }
          guides={guides}
          showGuides={showGuides}
          onUpdateGuide={(id, position) =>
            setGuides((prev) => prev.map((g) => (g.id === id ? { ...g, position } : g)))
          }
        />

        {/* Right Lightroom / CapCut Face Retouch / Layers Inspector */}
        <RightInspector
          activeTab={rightTab}
          onSelectTab={setRightTab}
          histogram={histogram}
          cameraMeta={activePhoto.cameraMeta}
          dimensionsLabel={`${canvasWidth} × ${canvasHeight} px`}
          lightroom={lightroom}
          retouch={retouch}
          landmarks={landmarks}
          showFaceGuides={showFaceGuides}
          layers={layers}
          background={background}
          selectedLayerId={selectedLayerId}
          maskBrush={maskBrush}
          isBusy={isBusy}
          onUpdateBackground={(patch) => setBackground((prev) => ({ ...prev, ...patch }))}
          onDeleteBackgroundLayer={handleDeleteBackgroundLayer}
          onEditBackgroundLayer={() => setLeftModule('background')}
          onUpdateLightroom={(patch) => setLightroom((prev) => ({ ...prev, ...patch }))}
          onUpdateHsl={(band, field, value) =>
            setLightroom((prev) => ({
              ...prev,
              hsl: {
                ...prev.hsl,
                [band]: { ...prev.hsl[band], [field]: value },
              },
            }))
          }
          onUpdateCurve={(ch, pts: ToneCurvePoint[]) =>
            setLightroom((prev) => ({
              ...prev,
              curveRgb: ch === 'rgb' ? pts : prev.curveRgb,
              curveR: ch === 'r' ? pts : prev.curveR,
              curveG: ch === 'g' ? pts : prev.curveG,
              curveB: ch === 'b' ? pts : prev.curveB,
            }))
          }
          onResetLightroom={() => {
            setLightroom(JSON.parse(JSON.stringify(DEFAULT_LIGHTROOM)));
            setSelectedLightId(null);
            setSelectedAdjMaskId(null);
            setTimeout(() => commitHistory(), 20);
          }}
          onApplyLightroomPreset={handleApplyLightroomPreset}
          onUpdateRetouch={(patch) => setRetouch((prev) => ({ ...prev, ...patch }))}
          onResetRetouch={() => {
            setRetouch({ ...DEFAULT_RETOUCH });
            setTimeout(() => commitHistory(), 20);
          }}
          onDetectFaceLocal={handleDetectFaceLocal}
          onToggleFaceGuides={() => setShowFaceGuides((g) => !g)}
          onOpenYuNetModal={handleOpenYuNetModal}
          onSelectLayer={(id) => {
            setSelectedLayerId(id);
            const target = layers.find((l) => l.id === id);
            if (target?.type === 'text') setLeftModule('text');
            else if (target?.type === 'element') setLeftModule('elements');
          }}
          onUpdateLayer={handleUpdateLayer}
          onMoveLayer={handleMoveLayer}
          onReorderLayer={handleReorderLayer}
          onDuplicateLayer={handleDuplicateLayer}
          onDeleteLayer={handleDeleteLayer}
          onOpenBiRefNetModal={handleOpenBiRefNetModal}
          onOpenGrabCutModal={handleOpenGrabCutModal}
          onCenterSelectedLayer={() => {
            if (!selectedLayerId) return;
            handleUpdateLayer(selectedLayerId, { x: canvasWidth / 2, y: canvasHeight / 2 });
            setTimeout(() => commitHistory(), 20);
          }}
          onUpdateMaskBrush={(patch) => setMaskBrush((prev) => ({ ...prev, ...patch }))}
          onStartMaskEdit={handleStartMaskEdit}
          onInvertMask={handleInvertLayerMask}
          onResetMask={handleResetLayerMask}
          onRemoveMask={handleRemoveLayerMask}
          onCommitHistory={commitHistory}
          denoiseProcessing={denoiseProcessing}
          denoiseProgress={denoiseProgress}
          denoiseError={denoiseError}
          denoiseCachedResult={denoiseCachedResult}
          denoiseSourceImageEl={denoiseSourceImageEl}
          beforeAfterEnabled={beforeAfter.enabled}
          isZoom100={currentZoomMode === 1}
          onChangeDenoiseMode={handleChangeDenoiseMode}
          onChangeDenoiseAmount={handleChangeDenoiseAmount}
          onApplyDenoise={handleApplyDenoise}
          onResetDenoise={handleResetDenoise}
          onCancelDenoise={handleCancelDenoise}
          onToggleBeforeAfter={() =>
            setBeforeAfter((prev) => ({ ...prev, enabled: !prev.enabled, mode: 'split' }))
          }
          onToggleZoom100={() =>
            setRequestedZoom({
              mode: currentZoomMode === 1 ? 'fit' : 1,
              tick: Date.now(),
            })
          }
          selectedLightId={selectedLightId}
          hasSubjectMask={hasSubjectMask}
          onSelectLight={setSelectedLightId}
          onAddLight={handleAddStudioLight}
          onUpdateLight={handleUpdateStudioLight}
          onDeleteLight={handleDeleteStudioLight}
          onApplyLightPreset={handleApplyStudioLightPreset}
          selectedAdjMaskId={selectedAdjMaskId}
          activeAdjBrushMaskId={adjustmentBrush.active ? adjustmentBrush.maskId : null}
          generatingAdjSource={generatingAdjSource}
          onSelectAdjMask={setSelectedAdjMaskId}
          onAddAdjMask={handleAddAdjMask}
          onUpdateAdjMask={handleUpdateAdjMask}
          onUpdateAdjMaskValues={handleUpdateAdjMaskValues}
          onDeleteAdjMask={handleDeleteAdjMask}
          onTogglePaintAdjMask={handleTogglePaintAdjMask}
          onResetAdjMaskValues={handleResetAdjMaskValues}
          onUpdateLandmarks={(patch) => setLandmarks((prev) => ({ ...prev, ...patch }))}
          layerGroups={layerGroups}
          onCreateLayerGroup={handleCreateLayerGroup}
          onUngroupLayers={handleUngroupLayers}
          onToggleGroupCollapse={handleToggleGroupCollapse}
          onToggleGroupVisible={handleToggleGroupVisible}
          onToggleGroupLock={handleToggleGroupLock}
          onAlignLayer={handleAlignLayer}
        />
      </div>

      {/* Bottom "Ostatnie" Recent Projects Bar */}
      <Filmstrip
        recentProjects={recentProjects}
        activeProjectId={activeProjectId}
        onSelectProject={handleOpenRecentProject}
        onSaveCurrentProject={() => persistCurrentProject(false)}
        onDeleteProject={handleDeleteRecentProject}
      />

      {/* Full-Resolution Export Modal */}
      <ExportModal
        isOpen={exportOpen}
        canvasWidth={canvasWidth}
        canvasHeight={canvasHeight}
        templateName={`${activeTemplate.name} (${activeTemplate.ratioLabel})`}
        defaultFormat={preferences.defaultExportFormat}
        onClose={() => setExportOpen(false)}
        onExport={handleExport}
        onExportMultiFormat={handleExportMultiFormat}
      />

      {/* Local Non-AI OpenCV.js GrabCut Background Removal Modal */}
      <GrabCutModal
        isOpen={grabCutOpen}
        targetLayer={grabCutTargetLayer}
        onClose={() => setGrabCutOpen(false)}
        onApplyMask={handleApplyGrabCutMask}
      />

      {/* Local Non-AI OpenCV YuNet ONNX Face Detection & Smart Crop Modal */}
      <YuNetCropModal
        isOpen={yuNetModal.open}
        initialMode={yuNetModal.mode}
        targetLayer={grabCutTargetLayer}
        onClose={() => setYuNetModal((prev) => ({ ...prev, open: false }))}
        onApplyCrop={handleApplyYuNetCrop}
      />

      {/* BiRefNet Lite Local ONNX Background Removal & Quality Comparison Modal */}
      <BiRefNetCompareModal
        isOpen={isBiRefNetModalOpen}
        targetLayer={grabCutTargetLayer}
        onClose={() => setIsBiRefNetModalOpen(false)}
        onAcceptMask={handleAcceptBiRefNetMask}
      />

      {/* Pending External MCP Client Approval Prompt */}
      {pendingMcpApproval && (
        <div className="fixed bottom-[104px] right-6 z-50 w-[340px] p-3.5 rounded-xl bg-[#16171E] border border-[#3B82F6] shadow-2xl space-y-2.5">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-[11px] font-semibold text-[#60A5FA] uppercase tracking-wide">
                Lumina AI Bridge (MCP)
              </div>
              <div className="text-[12.5px] font-semibold text-white mt-0.5">
                {pendingMcpApproval.title}
              </div>
            </div>
            <span className="px-1.5 py-0.5 rounded bg-[#1E293B] border border-[#334155] font-mono-num text-[10px] text-[#93C5FD]">
              {pendingMcpApproval.tool}
            </span>
          </div>
          <p className="text-[11px] text-[#CBD5E1] leading-relaxed">
            {pendingMcpApproval.description}
          </p>
          {pendingMcpApproval.payloadSummary.length > 0 && (
            <ul className="p-2 rounded bg-[#0F1016] border border-[#242633] space-y-1 text-[10.5px] text-[#E4E4E7]">
              {pendingMcpApproval.payloadSummary.map((line, idx) => (
                <li key={idx} className="leading-snug">
                  • {line}
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => resolvePendingMcpApproval(false)}
              className="px-3 py-1.5 rounded bg-[#23191D] hover:bg-[#3A2228] border border-[#7F1D1D] text-[11px] font-medium text-[#FCA5A5] cursor-pointer"
            >
              Odrzuć
            </button>
            <button
              type="button"
              onClick={() => resolvePendingMcpApproval(true)}
              className="px-3 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[11px] font-semibold text-white cursor-pointer"
            >
              Zatwierdź
            </button>
          </div>
        </div>
      )}

      {/* Subtle Studio Notification Toast */}
      {toast && (
        <div
          className={`fixed bottom-[104px] left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-lg border text-[12px] font-medium shadow-2xl max-w-md text-center ${
            toast.type === 'error'
              ? 'bg-[#2A1417] border-[#7F1D1D] text-[#FCA5A5]'
              : 'bg-[#1A1A22] border-[#323242] text-[#F4F4F5]'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}
