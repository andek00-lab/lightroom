import { legacyAiClient } from '../engine/providers/aiProviderClient';
import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlignCenter,
  AlignLeft,
  AlignRight,
  BookmarkPlus,
  Check,
  CheckCircle2,
  ChevronDown,
  ClipboardPaste,
  Copy,
  Eraser,
  FlipHorizontal,
  FlipVertical,
  ImagePlus,
  Italic,
  KeyRound,
  Keyboard,
  LayoutTemplate,
  Loader2,
  Pipette,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Scissors,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Square,
  Star,
  Trash2,
  Type as TypeIcon,
  Underline,
  Upload,
  XCircle,
} from 'lucide-react';
import {
  BackgroundSettings,
  BrandKitData,
  BrandLogoItem,
  CanvasGuide,
  CanvasTemplate,
  ColorHintPin,
  CustomCompositionTemplate,
  CustomGradient,
  EditorLayer,
  EditorPreferences,
  ElementLayer,
  ElementShapeKind,
  FaceRetouchSettings,
  LeftModuleId,
  LightroomSettings,
  PhotoLayer,
  RestorationToolMode,
  SamplePhoto,
  TextLayer,
  TextTemplate,
} from '../types/editor';
import {
  MCP_TOOL_NAMES,
  McpAuditEntry,
  McpBridgeSettings,
  McpDiagnosticsResult,
  McpManagedServerStatus,
  McpTransportMode,
} from '../shared/mcpContract';
import type { McpBridgeRuntimeStatus } from '../engine/mcpBridgeClient';
import { CreateAiPanel, CharacterReferenceImage } from './CreateAiPanel';
import { RestorationPanel } from './RestorationPanel';
import { BatchPanel } from './BatchPanel';
import { BrandKitPanel } from './BrandKitPanel';
import { AndyAssistantPanel, AndyAssistantPanelProps } from './AndyAssistantPanel';
import {
  BUILTIN_TEXT_TEMPLATES,
  CANVA_ELEMENTS,
  CANVAS_TEMPLATES,
  CanvaElementCatalogItem,
  LIGHTROOM_PRESETS,
  LightroomPresetGroup,
  STUDIO_GRADIENTS,
  STUDIO_SOLID_COLORS,
  TEXT_FONT_CATEGORIES,
  TEXT_FONTS,
  TextFontCategory,
  getCanvasFontFamily,
} from '../data/presets';
import { StudioSlider } from './StudioSlider';

interface LeftSidebarProps {
  activeModule: LeftModuleId;
  activeTemplateId: string;
  showSafeZones: boolean;
  photos: SamplePhoto[];
  activePhotoId: string;
  background: BackgroundSettings;
  selectedLayer: EditorLayer | null;
  hasCutout: boolean;
  isBusy: boolean;
  customColors: string[];
  customGradients: CustomGradient[];
  customTextTemplates: TextTemplate[];
  favoriteTextTemplateIds: string[];
  favoriteElementIds: string[];
  recentProjectsCount: number;
  hasCopiedLayer: boolean;
  bgEyedropperActive: boolean;
  preferences: EditorPreferences;
  onSelectPhoto: (photo: SamplePhoto) => void;
  onUploadPhotos: (files: FileList | File[]) => void;
  onDeleteImportedPhoto: (id: string) => void;
  onSelectTemplate: (tpl: CanvasTemplate) => void;
  onToggleSafeZones: () => void;
  onApplyQuickLayout: (layoutId: 'fb-promo' | 'reels-cover' | 'yt-thumb' | 'editorial-quote') => void;
  onApplyLightroomPreset: (values: Partial<LightroomSettings>) => void;
  onUpdateBackground: (patch: Partial<BackgroundSettings>) => void;
  onDeleteBackgroundLayer: () => void;
  onToggleBgEyedropper: () => void;
  onSaveCustomColor: (hex: string) => void;
  onDeleteCustomColor: (hex: string) => void;
  onSaveCustomGradient: (name: string) => void;
  onDeleteCustomGradient: (id: string) => void;
  onOpenGrabCutModal: () => void;
  onOpenBiRefNetModal: () => void;
  onRestoreOriginalBackground: () => void;
  onAddText: (template?: TextTemplate) => void;
  onSaveCustomTextTemplate: (name: string, layer: TextLayer) => void;
  onDeleteCustomTextTemplate: (id: string) => void;
  onApplyTextTemplateToSelected: (tpl: TextTemplate) => void;
  onToggleFavoriteTextTemplate: (id: string) => void;
  onToggleFavoriteElement: (id: string) => void;
  onCopySelectedLayer: () => void;
  onPasteLayer: () => void;
  onDeleteSelectedLayer: () => void;
  onAddElement: (item: CanvaElementCatalogItem) => void;
  onUpdateSelectedLayer: (patch: Partial<EditorLayer>) => void;
  onUpdatePreferences: (patch: Partial<EditorPreferences>) => void;
  onClearRecentProjects: () => void;
  onCommitHistory: () => void;
  canvasWidth: number;
  canvasHeight: number;
  aiTargetPhotoLayer: PhotoLayer | null;
  characterName: string;
  characterRefs: CharacterReferenceImage[];
  onChangeCharacterName: (name: string) => void;
  onAddCharacterRefs: (items: CharacterReferenceImage[]) => void;
  onRemoveCharacterRef: (id: string) => void;
  onClearCharacterRefs: () => void;
  onCaptureFullCanvas: () => string | null;
  onAddAiLayer: (dataUrl: string, name: string) => void;
  onReplaceLayerWithAi: (layerId: string, dataUrl: string) => void;
  onSetAiBackgroundImage: (dataUrl: string, name: string) => void;
  onOpenAiAsNewProject: (dataUrl: string, name: string) => void;
  onShowToast: (text: string, type?: 'info' | 'error') => void;
  // Restoration module
  restorationSourceWidth: number;
  restorationSourceHeight: number;
  restorationToolMode: RestorationToolMode;
  restorationBrushActive: boolean;
  restorationBrushSize: number;
  hasRepairMask: boolean;
  colorPins: ColorHintPin[];
  activePinColor: string;
  restorationProcessing: boolean;
  restorationStatus: string | null;
  onChangeRestorationToolMode: (mode: RestorationToolMode) => void;
  onToggleRestorationBrush: (active: boolean) => void;
  onChangeRestorationBrushSize: (size: number) => void;
  onAutoDetectScratches: (sensitivity: number) => void;
  onClearRepairMask: () => void;
  onApplyInpaint: (radius: number) => void;
  onApplySharpen: (strength: number, suppressGrain: number) => void;
  onChangeActivePinColor: (hex: string) => void;
  onDeleteColorPin: (id: string) => void;
  onClearColorPins: () => void;
  onApplyColorize: (intensity: number) => void;
  onApplyUpscale: (factor: 2 | 4, crispness: number) => void;
  // Batch module
  activeLightroom: LightroomSettings;
  activeRetouch: FaceRetouchSettings;
  // Brand Kit & Guides & Custom Composition Templates
  brandKit: BrandKitData;
  customCompTemplates: CustomCompositionTemplate[];
  guides: CanvasGuide[];
  showGuides: boolean;
  onUpdateBrandKit: (patch: Partial<BrandKitData>) => void;
  onAddBrandLogoLayer: (logo: BrandLogoItem) => void;
  onApplyBrandColor: (hex: string, target: 'auto' | 'text' | 'element' | 'background') => void;
  onAddBrandText: (role: 'heading' | 'body') => void;
  onSaveCompositionTemplate: (name: string) => void;
  onApplyCompositionTemplate: (tpl: CustomCompositionTemplate) => void;
  onDeleteCompositionTemplate: (id: string) => void;
  onToggleShowGuides: () => void;
  onAddGuide: (orientation: 'horizontal' | 'vertical', position: number) => void;
  onClearGuides: () => void;
  // Lumina AI Bridge (MCP)
  activeProjectId: string;
  activeProjectName: string;
  mcpSettings: McpBridgeSettings;
  mcpRuntimeStatus: McpBridgeRuntimeStatus | null;
  mcpManagedStatus: McpManagedServerStatus | null;
  mcpDiagnostics: McpDiagnosticsResult | null;
  mcpTransportMode: McpTransportMode;
  mcpServerBusy: boolean;
  mcpAuditLog: McpAuditEntry[];
  onToggleMcpEnabled: (enabled: boolean) => void;
  onUpdateMcpSettings: (patch: Partial<McpBridgeSettings>) => void;
  onChangeMcpTransportMode: (mode: McpTransportMode) => void;
  onStartMcpServer: () => void;
  onStopMcpServer: () => void;
  onTestMcpConnection: () => void;
  onCopyMcpClientConfig: () => void;
  onToggleApproveCurrentProject: () => void;
  onClearMcpAuditLog: () => void;
  // Andy AI Assistant (Qwen via Andy AI Engine)
  andyPanelProps: AndyAssistantPanelProps;
}

// Crisp mini SVG thumbnail for each Canva element in the Elements browser
const ElementMiniPreview: React.FC<{ shape: ElementShapeKind; fill: string; stroke: string }> = ({
  shape,
  fill,
  stroke,
}) => {
  const f = fill === 'transparent' ? 'none' : fill;
  const s = stroke === 'transparent' ? 'none' : stroke;
  return (
    <svg viewBox="0 0 64 44" className="w-12 h-8 shrink-0">
      {shape === 'rect' && <rect x="10" y="8" width="44" height="28" fill={f} stroke={s} strokeWidth="2" />}
      {shape === 'rounded-rect' && <rect x="10" y="8" width="44" height="28" rx="7" fill={f} stroke={s} strokeWidth="2" />}
      {(shape === 'pill' || shape === 'cta-button') && (
        <rect x="6" y="11" width="52" height="22" rx="11" fill={f} stroke={s} strokeWidth="2" />
      )}
      {shape === 'circle' && <circle cx="32" cy="22" r="15" fill={f} stroke={s} strokeWidth="2" />}
      {shape === 'ellipse' && <ellipse cx="32" cy="22" rx="22" ry="13" fill={f} stroke={s} strokeWidth="2" />}
      {shape === 'triangle' && <polygon points="32,6 52,38 12,38" fill={f} stroke={s} strokeWidth="2" />}
      {(shape === 'hexagon' || shape === 'polygon') && (
        <polygon points="32,5 49,14 49,30 32,39 15,30 15,14" fill={f} stroke={s} strokeWidth="2" />
      )}
      {shape === 'star' && (
        <polygon
          points="32,5 37,16 49,17 40,25 43,38 32,31 21,38 24,25 15,17 27,16"
          fill={f}
          stroke={s}
          strokeWidth="1.5"
        />
      )}
      {shape === 'line' && <line x1="8" y1="22" x2="56" y2="22" stroke={f !== 'none' ? f : s} strokeWidth="4" strokeLinecap="round" />}
      {shape === 'frame-corner' && (
        <g stroke={s} strokeWidth="2.5" fill="none">
          <path d="M10 18 V8 H20" />
          <path d="M44 8 H54 V18" />
          <path d="M54 26 V36 H44" />
          <path d="M20 36 H10 V26" />
        </g>
      )}
      {shape === 'rec-frame' && (
        <g>
          <path d="M10 16 V8 H18 M46 8 H54 V16 M54 28 V36 H46 M18 36 H10 V28" stroke="#fff" strokeWidth="2" fill="none" />
          <circle cx="19" cy="16" r="3.5" fill="#EF4444" />
        </g>
      )}
      {shape === 'arrow-right' && (
        <polygon points="8,16 36,16 36,8 56,22 36,36 36,28 8,28" fill={f} stroke={s} strokeWidth="1.5" />
      )}
      {shape === 'arrow-thick' && (
        <polygon points="8,13 34,13 34,6 56,22 34,38 34,31 8,31 16,22" fill={f} stroke={s} strokeWidth="1.5" />
      )}
      {shape === 'arrow-double' && (
        <polygon points="6,22 19,10 19,16 45,16 45,10 58,22 45,34 45,28 19,28 19,34" fill={f} stroke={s} strokeWidth="1.5" />
      )}
      {shape === 'arrow-curved' && (
        <g stroke={s} strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 34 Q28 4 52 18" />
          <path d="M43 10 L53 19 L41 25" />
        </g>
      )}
      {shape === 'arrow-handdrawn' && (
        <g stroke={s} strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 14 C22 36, 36 8, 52 28" />
          <path d="M43 22 L53 29 L42 35" />
        </g>
      )}
      {shape === 'arrow-pointer' && (
        <polygon points="10,8 40,8 54,22 40,36 10,36 22,22" fill={f} stroke={s} strokeWidth="1.5" />
      )}
      {shape === 'bubble-speech' && (
        <path d="M12 7 H52 Q56 7 56 11 V27 Q56 31 52 31 H27 L16 39 L19 31 H12 Q8 31 8 27 V11 Q8 7 12 7 Z" fill={f} stroke={s} strokeWidth="1.8" />
      )}
      {shape === 'bubble-rounded' && (
        <g>
          <ellipse cx="32" cy="19" rx="24" ry="13" fill={f} stroke={s} strokeWidth="1.8" />
          <polygon points="20,28 14,39 28,31" fill={f} />
        </g>
      )}
      {shape === 'bubble-thought' && (
        <g fill={f} stroke={s} strokeWidth="1.5">
          <circle cx="22" cy="19" r="9" />
          <circle cx="34" cy="15" r="10" />
          <circle cx="44" cy="20" r="8" />
          <circle cx="32" cy="24" r="9" />
          <circle cx="20" cy="34" r="3" />
          <circle cx="14" cy="39" r="2" />
        </g>
      )}
      {shape === 'bubble-shout' && (
        <polygon
          points="32,4 38,12 49,7 47,17 58,22 47,27 50,37 39,33 32,41 25,33 14,37 17,27 6,22 17,17 15,7 26,12"
          fill={f}
          stroke={s}
          strokeWidth="1.5"
        />
      )}
      {shape === 'bubble-chat' && (
        <path d="M16 10 H52 Q56 10 56 14 V30 Q56 34 52 34 H8 V18 Q8 10 16 10 Z" fill={f} stroke={s} strokeWidth="1.5" />
      )}
      {shape === 'badge-starburst' && (
        <polygon
          points="32,4 37,9 44,6 45,13 52,15 49,22 52,29 45,31 44,38 37,35 32,40 27,35 20,38 19,31 12,29 15,22 12,15 19,13 20,6 27,9"
          fill={f}
          stroke={s}
          strokeWidth="1.4"
        />
      )}
      {shape === 'ribbon-banner' && (
        <polygon points="6,11 58,11 52,22 58,33 6,33 12,22" fill={f} stroke={s} strokeWidth="1.5" />
      )}
      {shape === 'tag-price' && (
        <g>
          <polygon points="20,10 56,10 56,34 20,34 8,22" fill={f} stroke={s} strokeWidth="1.5" />
          <circle cx="20" cy="22" r="3" fill="#18181B" />
        </g>
      )}
      {shape === 'brush-underline' && (
        <path d="M8 28 Q26 14 56 20 Q34 34 8 30 Z" fill={f} />
      )}
      {shape === 'rating-stars' && (
        <g fill={f}>
          {[12, 22, 32, 42, 52].map((cx) => (
            <circle key={cx} cx={cx} cy="22" r="4" />
          ))}
        </g>
      )}
      {shape === 'check-badge' && (
        <g>
          <circle cx="32" cy="22" r="14" fill={f} stroke={s} strokeWidth="1.5" />
          <path d="M25 22 L30 27 L39 17" stroke="#fff" strokeWidth="3" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
    </svg>
  );
};

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  activeModule,
  activeTemplateId,
  showSafeZones,
  photos,
  activePhotoId,
  background,
  selectedLayer,
  hasCutout,
  isBusy,
  customColors,
  customGradients,
  customTextTemplates,
  favoriteTextTemplateIds,
  favoriteElementIds,
  recentProjectsCount,
  hasCopiedLayer,
  bgEyedropperActive,
  preferences,
  onSelectPhoto,
  onUploadPhotos,
  onDeleteImportedPhoto,
  onSelectTemplate,
  onToggleSafeZones,
  onApplyQuickLayout,
  onApplyLightroomPreset,
  onUpdateBackground,
  onDeleteBackgroundLayer,
  onToggleBgEyedropper,
  onSaveCustomColor,
  onDeleteCustomColor,
  onSaveCustomGradient,
  onDeleteCustomGradient,
  onOpenGrabCutModal,
  onOpenBiRefNetModal,
  onRestoreOriginalBackground,
  onAddText,
  onSaveCustomTextTemplate,
  onDeleteCustomTextTemplate,
  onApplyTextTemplateToSelected,
  onToggleFavoriteTextTemplate,
  onToggleFavoriteElement,
  onCopySelectedLayer,
  onPasteLayer,
  onDeleteSelectedLayer,
  onAddElement,
  onUpdateSelectedLayer,
  onUpdatePreferences,
  onClearRecentProjects,
  onCommitHistory,
  canvasWidth,
  canvasHeight,
  aiTargetPhotoLayer,
  characterName,
  characterRefs,
  onChangeCharacterName,
  onAddCharacterRefs,
  onRemoveCharacterRef,
  onClearCharacterRefs,
  onCaptureFullCanvas,
  onAddAiLayer,
  onReplaceLayerWithAi,
  onSetAiBackgroundImage,
  onOpenAiAsNewProject,
  onShowToast,
  restorationSourceWidth,
  restorationSourceHeight,
  restorationToolMode,
  restorationBrushActive,
  restorationBrushSize,
  hasRepairMask,
  colorPins,
  activePinColor,
  restorationProcessing,
  restorationStatus,
  onChangeRestorationToolMode,
  onToggleRestorationBrush,
  onChangeRestorationBrushSize,
  onAutoDetectScratches,
  onClearRepairMask,
  onApplyInpaint,
  onApplySharpen,
  onChangeActivePinColor,
  onDeleteColorPin,
  onClearColorPins,
  onApplyColorize,
  onApplyUpscale,
  activeLightroom,
  activeRetouch,
  brandKit,
  customCompTemplates,
  guides,
  showGuides,
  onUpdateBrandKit,
  onAddBrandLogoLayer,
  onApplyBrandColor,
  onAddBrandText,
  onSaveCompositionTemplate,
  onApplyCompositionTemplate,
  onDeleteCompositionTemplate,
  onToggleShowGuides,
  onAddGuide,
  onClearGuides,
  activeProjectId,
  activeProjectName,
  mcpSettings,
  mcpRuntimeStatus,
  mcpManagedStatus,
  mcpDiagnostics,
  mcpTransportMode,
  mcpServerBusy,
  mcpAuditLog,
  onToggleMcpEnabled,
  onUpdateMcpSettings,
  onChangeMcpTransportMode,
  onStartMcpServer,
  onStopMcpServer,
  onTestMcpConnection,
  onCopyMcpClientConfig,
  onToggleApproveCurrentProject,
  onClearMcpAuditLog,
  andyPanelProps,
}) => {
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const bgImageInputRef = useRef<HTMLInputElement | null>(null);
  const [isDraggingImport, setIsDraggingImport] = useState(false);
  const [newGradName, setNewGradName] = useState('');
  const [newTextTplName, setNewTextTplName] = useState('');
  const [presetGroup, setPresetGroup] = useState<'all' | LightroomPresetGroup>('all');
  const [textTplFilter, setTextTplFilter] = useState<'all' | 'favorites' | 'custom'>('all');
  const [elCategory, setElCategory] = useState<
    'all' | 'favorites' | 'shapes' | 'arrows' | 'bubbles' | 'social'
  >('all');
  const [elSearch, setElSearch] = useState('');
  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [fontSearch, setFontSearch] = useState('');
  const [fontCategory, setFontCategory] = useState<'all' | 'popular' | TextFontCategory>('all');

  // Settings module: Server-side AI API connection state
  const [apiStatus, setApiStatus] = useState<{
    loading: boolean;
    configured: boolean;
    model: string;
    imageModel: string;
    testResult?: { ok: boolean; latencyMs?: number; error?: string };
  }>({
    loading: false,
    configured: false,
    model: 'gemini-4-hydrogen',
    imageModel: 'gemini-nano-banana-2.1',
  });
  const [testingApi, setTestingApi] = useState(false);

  useEffect(() => {
    if (activeModule !== 'settings') return;
    let active = true;
    setApiStatus((prev) => ({ ...prev, loading: true }));
    legacyAiClient.authenticatedFetch('/api/ai/status')
      .then((r) => r.json())
      .then((data) => {
        if (!active) return;
        setApiStatus((prev) => ({
          ...prev,
          loading: false,
          configured: Boolean(data.configured),
          model: data.model || 'gemini-4-hydrogen',
          imageModel: data.imageModel || 'gemini-nano-banana-2.1',
        }));
      })
      .catch(() => {
        if (!active) return;
        setApiStatus((prev) => ({ ...prev, loading: false, configured: false }));
      });
    return () => {
      active = false;
    };
  }, [activeModule]);

  const handleTestApiConnection = async () => {
    setTestingApi(true);
    try {
      const resp = await legacyAiClient.authenticatedFetch('/api/ai/test', { method: 'POST' });
      const data = await resp.json();
      setApiStatus((prev) => ({
        ...prev,
        configured: data.ok ? true : prev.configured,
        testResult: {
          ok: Boolean(data.ok),
          latencyMs: data.latencyMs,
          error: data.error,
        },
      }));
    } catch {
      setApiStatus((prev) => ({
        ...prev,
        testResult: { ok: false, error: 'Brak odpowiedzi z serwera /api/ai/test.' },
      }));
    } finally {
      setTestingApi(false);
    }
  };

  const importedPhotos = photos.filter((p) => p.category === 'Import');
  const starterPhotos = photos.filter((p) => p.category !== 'Import');

  const selectedText = selectedLayer?.type === 'text' ? (selectedLayer as TextLayer) : null;
  const selectedElement = selectedLayer?.type === 'element' ? (selectedLayer as ElementLayer) : null;

  const filteredPresets = LIGHTROOM_PRESETS.filter(
    (p) => p.group !== 'face' && (presetGroup === 'all' || p.group === presetGroup)
  );

  const allTextTemplates = [...customTextTemplates, ...BUILTIN_TEXT_TEMPLATES];
  const favoriteTextTemplates = allTextTemplates.filter((t) =>
    favoriteTextTemplateIds.includes(t.id)
  );

  const filteredFonts = TEXT_FONTS.filter((f) => {
    const matchCat =
      fontCategory === 'all'
        ? true
        : fontCategory === 'popular'
        ? Boolean(f.popular)
        : f.category === fontCategory;
    const q = fontSearch.trim().toLowerCase();
    const matchQuery = !q || f.label.toLowerCase().includes(q) || f.name.toLowerCase().includes(q);
    return matchCat && matchQuery;
  });

  const filteredElements = CANVA_ELEMENTS.filter((el) => {
    const matchCat =
      elCategory === 'all'
        ? true
        : elCategory === 'favorites'
        ? favoriteElementIds.includes(el.id)
        : el.category === elCategory;
    const matchQuery = el.name.toLowerCase().includes(elSearch.trim().toLowerCase());
    return matchCat && matchQuery;
  });

  return (
    <aside className="w-[288px] bg-[#18181C] border-r border-[#26262C] flex flex-col shrink-0 overflow-hidden">
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5">
        {/* MODULE: STWÓRZ Z AI (GEMINI NANO BANANA 2.1) */}
        {activeModule === 'create-ai' && (
          <CreateAiPanel
            canvasWidth={canvasWidth}
            canvasHeight={canvasHeight}
            targetPhotoLayer={aiTargetPhotoLayer}
            photos={photos}
            characterName={characterName}
            characterRefs={characterRefs}
            onChangeCharacterName={onChangeCharacterName}
            onAddCharacterRefs={onAddCharacterRefs}
            onRemoveCharacterRef={onRemoveCharacterRef}
            onClearCharacterRefs={onClearCharacterRefs}
            onCaptureFullCanvas={onCaptureFullCanvas}
            onAddAsLayer={onAddAiLayer}
            onReplaceActiveLayer={onReplaceLayerWithAi}
            onSetAsBackgroundImage={onSetAiBackgroundImage}
            onOpenAsNewProject={onOpenAiAsNewProject}
            onShowToast={onShowToast}
          />
        )}

        {/* MODULE: ANDY AI (LOKALNY ASYSTENT FOTOGRAFICZNY QWEN) */}
        {activeModule === 'andy-ai' && <AndyAssistantPanel {...andyPanelProps} />}

        {/* MODULE: RENOWACJA ZDJĘĆ I LOKALNE AI */}
        {activeModule === 'restoration' && (
          <RestorationPanel
            activePhotoLayer={aiTargetPhotoLayer}
            sourceWidth={restorationSourceWidth}
            sourceHeight={restorationSourceHeight}
            toolMode={restorationToolMode}
            brushActive={restorationBrushActive}
            brushSize={restorationBrushSize}
            hasRepairMask={hasRepairMask}
            colorPins={colorPins}
            activePinColor={activePinColor}
            isProcessing={restorationProcessing}
            statusMessage={restorationStatus}
            onChangeToolMode={onChangeRestorationToolMode}
            onToggleBrush={onToggleRestorationBrush}
            onChangeBrushSize={onChangeRestorationBrushSize}
            onAutoDetectScratches={onAutoDetectScratches}
            onClearRepairMask={onClearRepairMask}
            onApplyInpaint={onApplyInpaint}
            onApplySharpen={onApplySharpen}
            onChangeActivePinColor={onChangeActivePinColor}
            onDeleteColorPin={onDeleteColorPin}
            onClearColorPins={onClearColorPins}
            onApplyColorize={onApplyColorize}
            onApplyUpscale={onApplyUpscale}
          />
        )}

        {/* MODULE: OBRÓBKA SERYJNA ZDJĘĆ */}
        {activeModule === 'batch' && (
          <BatchPanel
            photos={photos}
            activeLightroom={activeLightroom}
            activeRetouch={activeRetouch}
            onUploadPhotos={onUploadPhotos}
            onApplyPresetToCurrent={onApplyLightroomPreset}
            onShowToast={onShowToast}
          />
        )}

        {/* MODULE: STUDIO GRAFICZNE I BRAND KIT */}
        {activeModule === 'brand-kit' && (
          <BrandKitPanel
            brandKit={brandKit}
            customTemplates={customCompTemplates}
            selectedLayer={selectedLayer}
            guides={guides}
            showGuides={showGuides}
            onUpdateBrandKit={onUpdateBrandKit}
            onAddBrandLogoLayer={onAddBrandLogoLayer}
            onApplyBrandColor={onApplyBrandColor}
            onAddBrandText={onAddBrandText}
            onSaveCompositionTemplate={onSaveCompositionTemplate}
            onApplyCompositionTemplate={onApplyCompositionTemplate}
            onDeleteCompositionTemplate={onDeleteCompositionTemplate}
            onToggleShowGuides={onToggleShowGuides}
            onAddGuide={onAddGuide}
            onClearGuides={onClearGuides}
          />
        )}

        {/* MODULE: IMPORT ZDJĘĆ */}
        {activeModule === 'import' && (
          <>
            <div>
              <h3 className="text-[13px] font-semibold text-[#F4F4F5] mb-1">Import zdjęć</h3>
              <p className="text-[11px] text-[#8E8E98] mb-3">
                Wgraj własne zdjęcia z komputera lub wybierz gotowe ujęcia ze studia.
              </p>

              <input
                ref={importInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files && e.target.files.length > 0) {
                    onUploadPhotos(e.target.files);
                  }
                  e.target.value = '';
                }}
              />

              <button
                type="button"
                onClick={() => importInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDraggingImport(true);
                }}
                onDragLeave={() => setIsDraggingImport(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setIsDraggingImport(false);
                  if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                    onUploadPhotos(e.dataTransfer.files);
                  }
                }}
                className={`w-full py-5 px-4 rounded-lg border-2 border-dashed transition-colors flex flex-col items-center justify-center gap-2 cursor-pointer ${
                  isDraggingImport
                    ? 'border-[#3B82F6] bg-[#2563EB]/15 text-white'
                    : 'border-[#343440] hover:border-[#3B82F6] bg-[#131317] hover:bg-[#1A1A22] text-[#D4D4D8]'
                }`}
              >
                <div className="w-9 h-9 rounded-full bg-[#2563EB]/15 border border-[#3B82F6]/30 flex items-center justify-center">
                  <Upload className="w-4 h-4 text-[#60A5FA]" />
                </div>
                <div className="text-center">
                  <div className="text-[12px] font-semibold text-white">Wybierz zdjęcia z dysku</div>
                  <div className="text-[10px] text-[#8E8E98] mt-0.5">
                    lub przeciągnij pliki JPG, PNG, WebP
                  </div>
                </div>
              </button>
            </div>

            {importedPhotos.length > 0 && (
              <div className="border-t border-[#26262C] pt-4">
                <div className="flex items-center justify-between mb-2.5">
                  <h4 className="text-[12px] font-semibold text-[#F4F4F5]">
                    Zaimportowane ({importedPhotos.length})
                  </h4>
                  <button
                    type="button"
                    onClick={() => importInputRef.current?.click()}
                    className="flex items-center gap-1 text-[10px] text-[#60A5FA] hover:underline cursor-pointer"
                  >
                    <ImagePlus className="w-3 h-3" />
                    Dodaj więcej
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {importedPhotos.map((photo) => {
                    const isActive = photo.id === activePhotoId;
                    return (
                      <div
                        key={photo.id}
                        className={`group relative rounded-md overflow-hidden border transition-all bg-[#101013] ${
                          isActive
                            ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                            : 'border-[#2B2B35] hover:border-[#4B4B58]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectPhoto(photo)}
                          className="w-full block text-left cursor-pointer"
                          title={`${photo.name} — ${photo.cameraMeta}`}
                        >
                          <div className="aspect-[4/3] w-full overflow-hidden bg-[#0E0E11]">
                            <img
                              src={photo.src}
                              alt={photo.name}
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="px-2 py-1.5">
                            <div className="text-[10px] font-medium text-[#ECECEF] truncate">
                              {photo.name}
                            </div>
                            <div className="text-[9px] text-[#7E7E8A] truncate">
                              {photo.cameraMeta}
                            </div>
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteImportedPhoto(photo.id);
                          }}
                          title="Usuń z listy importu"
                          className="absolute top-1.5 right-1.5 p-1 rounded bg-black/75 hover:bg-red-600 text-[#D4D4D8] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="border-t border-[#26262C] pt-4">
              <h4 className="text-[12px] font-semibold text-[#F4F4F5] mb-2.5">
                Biblioteka startowa
              </h4>
              <div className="grid grid-cols-2 gap-2">
                {starterPhotos.map((photo) => {
                  const isActive = photo.id === activePhotoId;
                  return (
                    <button
                      key={photo.id}
                      type="button"
                      onClick={() => onSelectPhoto(photo)}
                      className={`group rounded-md overflow-hidden border text-left transition-all cursor-pointer bg-[#101013] ${
                        isActive
                          ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                          : 'border-[#2B2B35] hover:border-[#4B4B58]'
                      }`}
                      title={`${photo.name} — ${photo.cameraMeta}`}
                    >
                      <div className="aspect-[4/3] w-full overflow-hidden bg-[#0E0E11]">
                        <img
                          src={photo.src}
                          alt={photo.name}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                        />
                      </div>
                      <div className="px-2 py-1.5">
                        <div className="text-[10px] font-medium text-[#ECECEF] truncate">
                          {photo.name}
                        </div>
                        <div className="text-[9px] text-[#7E7E8A] truncate">{photo.category}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        {/* MODULE: WYWOŁAJ / PRESETY LIGHTROOM (LOKALNE) */}
        {activeModule === 'presets' && (
          <>
            <div>
              <div className="flex items-center justify-between mb-1">
                <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Presety Lightroom</h3>
                <span className="text-[10px] font-mono-num text-[#71717A]">
                  {filteredPresets.length}
                </span>
              </div>
              <p className="text-[11px] text-[#8E8E98] mb-3">
                Lokalne, niedestrukcyjne style kolorystyczne dla aktywnego zdjęcia.
              </p>

              <div className="flex flex-wrap gap-1 mb-3">
                {(
                  [
                    { id: 'all', label: 'Wszystkie' },
                    { id: 'film', label: 'Film / Kolor' },
                    { id: 'social', label: 'Social' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setPresetGroup(tab.id)}
                    className={`px-2 py-1 text-[10px] font-medium rounded transition-colors cursor-pointer ${
                      presetGroup === tab.id
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#202026] text-[#9A9AA6] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="grid grid-cols-2 gap-2">
                {filteredPresets.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => onApplyLightroomPreset(preset.values)}
                    className="group text-left p-2.5 rounded-md bg-[#1E1E24] hover:bg-[#26262E] border border-[#2B2B33] hover:border-[#3E3E4A] transition-colors cursor-pointer"
                  >
                    <div
                      className="h-1.5 w-8 rounded-full mb-2"
                      style={{ backgroundColor: preset.accent }}
                    />
                    <div className="text-[11px] font-medium text-[#ECECEF] leading-tight line-clamp-2">
                      {preset.name}
                    </div>
                    <div className="text-[9px] text-[#71717A] mt-1">{preset.category}</div>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {/* MODULE 1: SZABLONY (9:16, 16:9, FB ADS) */}
        {activeModule === 'templates' && (
          <>
            <div>
              <div className="flex items-center justify-between mb-3">
                <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Formaty Social Media</h3>
                <button
                  type="button"
                  onClick={onToggleSafeZones}
                  className={`text-[11px] px-2 py-1 rounded border transition-colors cursor-pointer ${
                    showSafeZones
                      ? 'bg-[#2563EB]/20 border-[#3B82F6] text-[#93C5FD]'
                      : 'bg-[#1D1D22] border-[#2C2C34] text-[#9A9AA6] hover:text-white'
                  }`}
                >
                  Strefy bezp.
                </button>
              </div>
              <div className="space-y-1.5">
                {CANVAS_TEMPLATES.map((tpl) => {
                  const active = activeTemplateId === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => onSelectTemplate(tpl)}
                      className={`w-full text-left px-3 py-2.5 rounded-md border transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                        active
                          ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                          : 'bg-[#1D1D22] border-[#292930] text-[#D4D4D8] hover:bg-[#24242B]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="text-[12px] font-medium truncate">{tpl.name}</div>
                        <div className="text-[10px] text-[#8E8E98] mt-0.5 truncate">
                          {tpl.description}
                        </div>
                      </div>
                      <span className="font-mono-num text-[11px] text-[#93C5FD] shrink-0">
                        {tpl.ratioLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="border-t border-[#26262C] pt-4">
              <h3 className="text-[13px] font-semibold text-[#F4F4F5] mb-1">
                Gotowe układy kampanii
              </h3>
              <p className="text-[11px] text-[#8E8E98] mb-3">
                Automatycznie ustawia format, napisy i elementy CTA na osobnych warstwach.
              </p>
              <div className="grid grid-cols-1 gap-2">
                {[
                  { id: 'fb-promo' as const, title: 'FB Ads — Promocja -40%', meta: '1200×628 · CTA + Badge' },
                  { id: 'reels-cover' as const, title: 'Okładka Reels / TikTok', meta: '9:16 · Tytuł + Dymek' },
                  { id: 'yt-thumb' as const, title: 'Miniatura YouTube Impact', meta: '16:9 · Kontrast + Strzałka' },
                  { id: 'editorial-quote' as const, title: 'Editorial Post / Cytat', meta: '4:5 · Serif + Ramka' },
                ].map((lay) => (
                  <button
                    key={lay.id}
                    type="button"
                    onClick={() => onApplyQuickLayout(lay.id)}
                    className="flex items-center gap-2.5 text-left px-3 py-2.5 rounded-md bg-[#1D1D22] hover:bg-[#25252C] border border-[#2B2B33] transition-colors cursor-pointer"
                  >
                    <LayoutTemplate className="w-4 h-4 text-[#60A5FA] shrink-0" />
                    <div className="min-w-0">
                      <div className="text-[12px] font-medium text-[#ECECEF] truncate">{lay.title}</div>
                      <div className="text-[10px] text-[#8E8E98]">{lay.meta}</div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </>
        )}

        {/* MODULE 3: TŁO (WŁASNE KOLORY I GRADIENTY + USUŃ TŁO BiRefNet / GrabCut) */}
        {activeModule === 'background' && (
          <>
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onOpenBiRefNetModal}
                  className="flex flex-col items-center justify-center gap-1 py-2 px-2 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[11px] font-semibold text-white text-center leading-tight transition-colors cursor-pointer"
                  title="Lokalny model BiRefNet Lite do precyzyjnego usuwania tła, włosów i krawędzi"
                >
                  <Eraser className="w-3.5 h-3.5 shrink-0" />
                  <span>Usuń tło (BiRefNet)</span>
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={onOpenGrabCutModal}
                  className="flex flex-col items-center justify-center gap-1 py-2 px-2 rounded-md bg-[#1D2430] hover:bg-[#253042] border border-[#38BDF8]/45 disabled:opacity-50 text-[11px] font-semibold text-[#E0F2FE] text-center leading-tight transition-colors cursor-pointer"
                  title="Lokalna segmentacja OpenCV.js GrabCut bez użycia modeli AI"
                >
                  <Scissors className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  <span>GrabCut (bez AI)</span>
                </button>
              </div>
              {hasCutout && (
                <button
                  type="button"
                  onClick={onRestoreOriginalBackground}
                  className="w-full py-1.5 px-3 rounded-md bg-[#202026] hover:bg-[#292931] border border-[#303039] text-[11px] text-[#A1A1AA] hover:text-white transition-colors cursor-pointer"
                >
                  Przywróć oryginalne tło zdjęcia
                </button>
              )}
            </div>

            <div className="border-t border-[#26262C] pt-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-[#F4F4F5]">Warstwa Tło</h3>
                {(background.mode === 'solid' ||
                  background.mode === 'gradient' ||
                  background.mode === 'image') && (
                  <button
                    type="button"
                    onClick={onDeleteBackgroundLayer}
                    className="flex items-center gap-1 text-[10px] text-red-400 hover:text-red-300 cursor-pointer"
                    title="Usuń Warstwę Tło i odsłoń nieusuwalny Canvas (szachownica)"
                  >
                    <Trash2 className="w-3 h-3" />
                    Usuń Warstwę Tło
                  </button>
                )}
              </div>
              <div className="grid grid-cols-4 gap-1 p-1 bg-[#121215] rounded-md border border-[#26262C]">
                {(
                  [
                    { id: 'transparent', label: 'Canvas' },
                    { id: 'solid', label: 'Kolor' },
                    { id: 'gradient', label: 'Gradient' },
                    { id: 'image', label: 'Obraz' },
                  ] as const
                ).map((m) => {
                  const isActive =
                    m.id === 'transparent'
                      ? background.mode === 'transparent' || background.mode === 'photo'
                      : background.mode === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        if (m.id === 'transparent') {
                          onDeleteBackgroundLayer();
                        } else {
                          onUpdateBackground({ mode: m.id, visible: true });
                          onCommitHistory();
                        }
                      }}
                      className={`py-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                        isActive
                          ? 'bg-[#2A2A34] text-white'
                          : 'text-[#8E8E98] hover:text-[#D4D4D8]'
                      }`}
                    >
                      {m.label}
                    </button>
                  );
                })}
              </div>
              {(background.mode === 'transparent' || background.mode === 'photo') && (
                <p className="text-[10px] text-[#8E8E98]">
                  Aktywny jest bazowy <strong className="text-[#D4D4D8]">Canvas (Szachownica)</strong> — nieusuwalne tło przezroczyste. Wybierz Kolor, Gradient lub Obraz, aby utworzyć usuwalną Warstwę Tło.
                </p>
              )}
            </div>

            {/* Solid Color Controls */}
            {background.mode === 'solid' && (
              <div className="space-y-3">
                <div className="flex items-center gap-1.5">
                  <input
                    type="color"
                    value={background.solidColor}
                    onChange={(e) => onUpdateBackground({ solidColor: e.target.value })}
                    onBlur={onCommitHistory}
                    className="w-10 h-9 rounded bg-transparent border border-[#34343E] cursor-pointer shrink-0"
                  />
                  <input
                    type="text"
                    value={background.solidColor}
                    onChange={(e) => onUpdateBackground({ solidColor: e.target.value })}
                    className="flex-1 min-w-0 px-2 py-1.5 font-mono-num text-[12px] bg-[#121215] border border-[#2C2C34] rounded text-white uppercase"
                  />
                  <button
                    type="button"
                    onClick={onToggleBgEyedropper}
                    title="Pipeta — pobierz kolor bezpośrednio ze zdjęcia"
                    className={`px-2.5 py-2 border rounded text-[11px] transition-colors cursor-pointer shrink-0 ${
                      bgEyedropperActive
                        ? 'bg-[#2563EB] border-[#60A5FA] text-white shadow-[0_0_12px_rgba(59,130,246,0.45)]'
                        : 'bg-[#23232B] hover:bg-[#2E2E38] border-[#32323D] text-[#ECECEF]'
                    }`}
                  >
                    <Pipette className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onSaveCustomColor(background.solidColor)}
                    title="Zapisz kolor do moich kolorów"
                    className="px-2.5 py-2 bg-[#23232B] hover:bg-[#2E2E38] border border-[#32323D] rounded text-[11px] text-[#ECECEF] cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={onToggleBgEyedropper}
                  className={`w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                    bgEyedropperActive
                      ? 'bg-[#2563EB]/20 border-[#3B82F6] text-[#93C5FD]'
                      : 'bg-[#15151A] hover:bg-[#1E1E26] border-[#2C2C36] text-[#D4D4D8]'
                  }`}
                >
                  <Pipette className="w-3.5 h-3.5 text-[#60A5FA]" />
                  {bgEyedropperActive
                    ? 'Pipeta aktywna — kliknij punkt na zdjęciu'
                    : 'Pobierz kolor ze zdjęcia (Pipeta)'}
                </button>

                <div>
                  <div className="text-[11px] text-[#8E8E98] mb-2">Kolory studyjne</div>
                  <div className="grid grid-cols-6 gap-1.5">
                    {STUDIO_SOLID_COLORS.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => {
                          onUpdateBackground({ solidColor: hex, mode: 'solid' });
                          onCommitHistory();
                        }}
                        className={`h-7 rounded border transition-transform hover:scale-105 cursor-pointer ${
                          background.solidColor.toLowerCase() === hex.toLowerCase()
                            ? 'border-white ring-1 ring-[#3B82F6]'
                            : 'border-[#33333D]'
                        }`}
                        style={{ backgroundColor: hex }}
                        title={hex}
                      />
                    ))}
                  </div>
                </div>

                {customColors.length > 0 && (
                  <div>
                    <div className="text-[11px] text-[#8E8E98] mb-2">Moje zapisane kolory</div>
                    <div className="grid grid-cols-6 gap-1.5">
                      {customColors.map((hex) => (
                        <div key={hex} className="relative group">
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateBackground({ solidColor: hex, mode: 'solid' });
                              onCommitHistory();
                            }}
                            className="w-full h-7 rounded border border-[#383844] cursor-pointer"
                            style={{ backgroundColor: hex }}
                            title={hex}
                          />
                          <button
                            type="button"
                            onClick={() => onDeleteCustomColor(hex)}
                            className="hidden group-hover:flex absolute -top-1 -right-1 w-4 h-4 rounded-full bg-black/80 text-white items-center justify-center text-[9px] cursor-pointer"
                            title="Usuń kolor"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Gradient Controls */}
            {background.mode === 'gradient' && (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-1.5">
                  {(['linear', 'radial'] as const).map((gt) => (
                    <button
                      key={gt}
                      type="button"
                      onClick={() => {
                        onUpdateBackground({ gradientType: gt });
                        onCommitHistory();
                      }}
                      className={`py-1.5 text-[11px] font-medium rounded border cursor-pointer ${
                        background.gradientType === gt
                          ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                          : 'bg-[#131317] border-[#2A2A32] text-[#9A9AA6]'
                      }`}
                    >
                      {gt === 'linear' ? 'Liniowy' : 'Radialny'}
                    </button>
                  ))}
                </div>

                {background.gradientType === 'linear' && (
                  <StudioSlider
                    label="Kąt gradientu"
                    value={background.gradientAngle}
                    min={0}
                    max={360}
                    defaultValue={135}
                    unit="°"
                    onChange={(v) => onUpdateBackground({ gradientAngle: v })}
                    onCommit={onCommitHistory}
                  />
                )}

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[11px] text-[#A1A1AA]">Kolory przejścia</span>
                    {background.gradientStops.length < 3 ? (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBackground({
                            gradientStops: [...background.gradientStops, '#EC4899'],
                          })
                        }
                        className="text-[11px] text-[#60A5FA] hover:underline cursor-pointer"
                      >
                        + 3. kolor
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          onUpdateBackground({
                            gradientStops: background.gradientStops.slice(0, 2),
                          })
                        }
                        className="text-[11px] text-[#8E8E98] hover:text-white cursor-pointer"
                      >
                        Usuń 3. kolor
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {background.gradientStops.map((stop, idx) => (
                      <label
                        key={idx}
                        className="flex items-center gap-1.5 bg-[#121215] border border-[#2C2C34] rounded px-1.5 py-1 cursor-pointer"
                      >
                        <input
                          type="color"
                          value={stop}
                          onChange={(e) => {
                            const next = [...background.gradientStops];
                            next[idx] = e.target.value;
                            onUpdateBackground({ gradientStops: next });
                          }}
                          onBlur={onCommitHistory}
                          className="w-5 h-5 bg-transparent border-0 cursor-pointer"
                        />
                        <span className="font-mono-num text-[10px] text-[#D4D4D8] uppercase truncate">
                          {stop}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>

                {/* Save Custom Gradient */}
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={newGradName}
                    onChange={(e) => setNewGradName(e.target.value)}
                    placeholder="Nazwa mojego gradientu..."
                    className="flex-1 px-2.5 py-1.5 text-[11px] bg-[#121215] border border-[#2C2C34] rounded text-white placeholder-[#686872]"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      onSaveCustomGradient(newGradName.trim() || `Gradient ${customGradients.length + 1}`);
                      setNewGradName('');
                    }}
                    className="px-2.5 py-1.5 bg-[#23232B] hover:bg-[#2F2F3A] border border-[#343440] rounded text-[11px] text-white cursor-pointer whitespace-nowrap"
                  >
                    Zapisz
                  </button>
                </div>

                <div>
                  <div className="text-[11px] text-[#8E8E98] mb-2">Gotowe gradienty</div>
                  <div className="grid grid-cols-2 gap-2">
                    {STUDIO_GRADIENTS.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => {
                          onUpdateBackground({
                            mode: 'gradient',
                            gradientType: g.type,
                            gradientAngle: g.angle,
                            gradientStops: [...g.stops],
                          });
                          onCommitHistory();
                        }}
                        className="group text-left rounded-md overflow-hidden border border-[#2C2C35] hover:border-[#60A5FA] transition-colors cursor-pointer"
                      >
                        <div
                          className="h-9 w-full"
                          style={{
                            background:
                              g.type === 'radial'
                                ? `radial-gradient(circle, ${g.stops.join(', ')})`
                                : `linear-gradient(${g.angle}deg, ${g.stops.join(', ')})`,
                          }}
                        />
                        <div className="px-2 py-1 bg-[#141418] text-[10px] text-[#D4D4D8] truncate">
                          {g.name}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>

                {customGradients.length > 0 && (
                  <div>
                    <div className="text-[11px] text-[#8E8E98] mb-2">Moje zapisane gradienty</div>
                    <div className="grid grid-cols-2 gap-2">
                      {customGradients.map((g) => (
                        <div
                          key={g.id}
                          className="relative group rounded-md overflow-hidden border border-[#2C2C35]"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              onUpdateBackground({
                                mode: 'gradient',
                                gradientType: g.type,
                                gradientAngle: g.angle,
                                gradientStops: [...g.stops],
                              });
                              onCommitHistory();
                            }}
                            className="w-full text-left cursor-pointer"
                          >
                            <div
                              className="h-8 w-full"
                              style={{
                                background:
                                  g.type === 'radial'
                                    ? `radial-gradient(circle, ${g.stops.join(', ')})`
                                    : `linear-gradient(${g.angle}deg, ${g.stops.join(', ')})`,
                              }}
                            />
                            <div className="px-2 py-1 bg-[#141418] text-[10px] text-[#D4D4D8] truncate">
                              {g.name}
                            </div>
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteCustomGradient(g.id)}
                            className="hidden group-hover:flex absolute top-1 right-1 w-4 h-4 rounded bg-black/80 text-white items-center justify-center text-[10px] cursor-pointer"
                            title="Usuń gradient"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Background Image Controls ("Warstwa Tło: Obraz") */}
            {background.mode === 'image' && (
              <div className="space-y-3">
                <input
                  ref={bgImageInputRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === 'string') {
                        onUpdateBackground({
                          mode: 'image',
                          visible: true,
                          imageSrc: reader.result,
                          imageName: file.name,
                        });
                        onCommitHistory();
                      }
                    };
                    reader.readAsDataURL(file);
                    e.target.value = '';
                  }}
                />
                <button
                  type="button"
                  onClick={() => bgImageInputRef.current?.click()}
                  className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-md bg-[#23232C] hover:bg-[#2C2C38] border border-[#343442] text-[11px] font-semibold text-white cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5 text-[#60A5FA]" />
                  Wgraj obraz dla Warstwy Tło
                </button>

                {background.imageSrc && (
                  <div className="rounded-md overflow-hidden border border-[#2C2C36] bg-[#121215]">
                    <img
                      src={background.imageSrc}
                      alt="Podgląd Warstwy Tło"
                      className="w-full h-24 object-cover"
                    />
                    <div className="px-2.5 py-1.5 flex items-center justify-between text-[10px] text-[#A1A1AA]">
                      <span className="truncate">{background.imageName || 'Obraz tła'}</span>
                      <button
                        type="button"
                        onClick={onDeleteBackgroundLayer}
                        className="text-red-400 hover:text-red-300 shrink-0 ml-2 cursor-pointer"
                      >
                        Usuń
                      </button>
                    </div>
                  </div>
                )}

                <div>
                  <div className="text-[11px] text-[#8E8E98] mb-2">
                    Lub wybierz zdjęcie z biblioteki
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {photos.slice(0, 6).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          onUpdateBackground({
                            mode: 'image',
                            visible: true,
                            imageSrc: p.src,
                            imageName: p.name,
                          });
                          onCommitHistory();
                        }}
                        className={`rounded overflow-hidden border transition-colors cursor-pointer ${
                          background.imageSrc === p.src
                            ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]'
                            : 'border-[#2B2B34] hover:border-[#4B4B5C]'
                        }`}
                        title={p.name}
                      >
                        <img src={p.src} alt={p.name} className="w-full h-12 object-cover" />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Subject Outline & Shadow (after Background Removal) */}
            <div className="border-t border-[#26262C] pt-4 space-y-2">
              <h3 className="text-[12px] font-semibold text-[#F4F4F5]">Wykończenie wyciętej postaci</h3>
              <p className="text-[11px] text-[#71717A]">
                Działa po użyciu „Usuń tło” (BiRefNet) lub „GrabCut (bez AI)”.
              </p>
              <StudioSlider
                label="Obrys postaci (YouTube / Ads)"
                value={background.subjectOutlineWidth}
                min={0}
                max={20}
                defaultValue={0}
                unit="px"
                onChange={(v) => onUpdateBackground({ subjectOutlineWidth: v })}
                onCommit={onCommitHistory}
              />
              {background.subjectOutlineWidth > 0 && (
                <div className="flex items-center justify-between py-1">
                  <span className="text-[12px] text-[#A1A1AA]">Kolor obrysu</span>
                  <input
                    type="color"
                    value={background.subjectOutlineColor}
                    onChange={(e) => onUpdateBackground({ subjectOutlineColor: e.target.value })}
                    onBlur={onCommitHistory}
                    className="w-8 h-6 bg-transparent border border-[#32323D] rounded cursor-pointer"
                  />
                </div>
              )}
              <StudioSlider
                label="Cień pod postacią"
                value={background.subjectShadowOpacity}
                min={0}
                max={100}
                defaultValue={0}
                unit="%"
                onChange={(v) => onUpdateBackground({ subjectShadowOpacity: v })}
                onCommit={onCommitHistory}
              />
              {background.subjectShadowOpacity > 0 && (
                <StudioSlider
                  label="Rozmycie cienia"
                  value={background.subjectShadowBlur}
                  min={0}
                  max={60}
                  defaultValue={24}
                  unit="px"
                  onChange={(v) => onUpdateBackground({ subjectShadowBlur: v })}
                  onCommit={onCommitHistory}
                />
              )}
            </div>
          </>
        )}

        {/* MODULE 4: TEKST (EDYCJA ZAAWANSOWANA + SZABLONY + WŁASNE SZABLONY) */}
        {activeModule === 'text' && (
          <>
            <button
              type="button"
              onClick={() => onAddText()}
              className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-[12px] font-semibold text-white transition-colors cursor-pointer"
            >
              <TypeIcon className="w-4 h-4" />
              Dodaj nowy napis
            </button>

            {/* Selected Text Advanced Editor */}
            {selectedText && (
              <div className="border-t border-[#26262C] pt-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-[12px] font-semibold text-[#60A5FA]">Edycja wybranego napisu</h3>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={onCopySelectedLayer}
                      title="Kopiuj zaznaczony napis (Ctrl+C)"
                      className="p-1 rounded bg-[#141418] hover:bg-[#24242E] border border-[#2A2A32] text-[#A1A1AA] hover:text-white cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={onPasteLayer}
                      disabled={!hasCopiedLayer}
                      title="Wklej napis (Ctrl+V)"
                      className="p-1 rounded bg-[#141418] hover:bg-[#24242E] border border-[#2A2A32] text-[#A1A1AA] hover:text-white disabled:opacity-40 cursor-pointer"
                    >
                      <ClipboardPaste className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      onClick={onDeleteSelectedLayer}
                      title="Usuń zaznaczony napis (Del)"
                      className="p-1 rounded bg-[#141418] hover:bg-red-500/20 border border-[#2A2A32] hover:border-red-500/40 text-[#A1A1AA] hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <textarea
                  rows={2}
                  value={selectedText.text}
                  onChange={(e) => onUpdateSelectedLayer({ text: e.target.value })}
                  onBlur={onCommitHistory}
                  className="w-full px-2.5 py-2 text-[13px] bg-[#121215] border border-[#2F2F38] rounded-md text-white focus:outline-none focus:border-[#3B82F6] resize-none"
                />

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] text-[#8E8E98]">Krój pisma</label>
                    <span className="text-[10px] text-[#686876] font-mono-num">
                      {TEXT_FONTS.length} czcionek
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setFontPickerOpen((open) => !open)}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 text-[13px] bg-[#121215] border rounded-md text-white transition-colors cursor-pointer ${
                      fontPickerOpen
                        ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]/30'
                        : 'border-[#2E2E36] hover:border-[#42424E]'
                    }`}
                  >
                    <span
                      className="truncate text-left"
                      style={{ fontFamily: getCanvasFontFamily(selectedText.fontFamily) }}
                    >
                      {TEXT_FONTS.find((f) => f.name === selectedText.fontFamily)?.label ||
                        selectedText.fontFamily}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[#8E8E98] shrink-0 transition-transform ${
                        fontPickerOpen ? 'rotate-180 text-[#60A5FA]' : ''
                      }`}
                    />
                  </button>

                  {fontPickerOpen && (
                    <div className="mt-1.5 rounded-md bg-[#121215] border border-[#2F2F38] p-2 space-y-2 shadow-lg">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="text"
                          value={fontSearch}
                          onChange={(e) => setFontSearch(e.target.value)}
                          placeholder="Szukaj (Poppins, Gagalin, Inter, Arial...)"
                          className="w-full pl-8 pr-2.5 py-1.5 text-[11px] bg-[#1A1A20] border border-[#2C2C34] rounded text-white placeholder-[#686876] focus:outline-none focus:border-[#3B82F6]"
                        />
                      </div>

                      <div className="flex flex-wrap gap-1">
                        {TEXT_FONT_CATEGORIES.map((cat) => (
                          <button
                            key={cat.id}
                            type="button"
                            onClick={() => setFontCategory(cat.id)}
                            className={`px-2 py-0.5 text-[10px] rounded border transition-colors cursor-pointer ${
                              fontCategory === cat.id
                                ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white font-medium'
                                : 'bg-[#19191F] border-[#292932] text-[#9A9AA6] hover:text-white'
                            }`}
                          >
                            {cat.label}
                          </button>
                        ))}
                      </div>

                      <div className="max-h-[240px] overflow-y-auto space-y-0.5 pr-0.5">
                        {filteredFonts.length === 0 ? (
                          <div className="py-4 text-center text-[11px] text-[#71717A]">
                            Brak pasujących czcionek
                          </div>
                        ) : (
                          filteredFonts.map((f) => {
                            const active = selectedText.fontFamily === f.name;
                            return (
                              <button
                                key={f.name}
                                type="button"
                                onClick={() => {
                                  document.fonts
                                    ?.load(`${selectedText.fontWeight} 48px "${f.name}"`)
                                    .catch(() => {});
                                  onUpdateSelectedLayer({ fontFamily: f.name });
                                  onCommitHistory();
                                  setFontPickerOpen(false);
                                }}
                                className={`w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded text-left transition-colors cursor-pointer ${
                                  active
                                    ? 'bg-[#2563EB]/20 text-white border border-[#3B82F6]/60'
                                    : 'text-[#E4E4E7] hover:bg-[#1E1E26] border border-transparent'
                                }`}
                              >
                                <span
                                  className="text-[14px] leading-snug truncate"
                                  style={{ fontFamily: getCanvasFontFamily(f.name) }}
                                >
                                  {f.label}
                                </span>
                                {active ? (
                                  <Check className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
                                ) : (
                                  <span className="text-[9px] uppercase tracking-wider text-[#686876] shrink-0">
                                    {f.category === 'sans'
                                      ? 'Sans'
                                      : f.category === 'display'
                                      ? 'Display'
                                      : f.category === 'serif'
                                      ? 'Szeryf'
                                      : f.category === 'script'
                                      ? 'Script'
                                      : 'Sys'}
                                  </span>
                                )}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </div>

                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12px] text-[#A1A1AA]">Rozmiar czcionki</span>
                    <div className="flex items-center gap-1">
                      <input
                        type="number"
                        min={12}
                        max={1000}
                        value={Math.round(selectedText.fontSize)}
                        onChange={(e) => {
                          const parsed = Number(e.target.value);
                          if (!Number.isNaN(parsed)) {
                            onUpdateSelectedLayer({
                              fontSize: Math.max(12, Math.min(1000, Math.round(parsed))),
                            });
                          }
                        }}
                        onBlur={onCommitHistory}
                        className="w-16 px-1.5 py-0.5 text-right font-mono-num text-[11px] bg-[#121215] border border-[#2E2E36] rounded text-[#60A5FA] focus:outline-none focus:border-[#3B82F6]"
                      />
                      <span className="text-[10px] text-[#71717A] font-mono-num">px</span>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={12}
                    max={1000}
                    step={1}
                    value={Math.min(1000, Math.max(12, selectedText.fontSize))}
                    onChange={(e) =>
                      onUpdateSelectedLayer({ fontSize: parseInt(e.target.value, 10) })
                    }
                    onMouseUp={onCommitHistory}
                    onTouchEnd={onCommitHistory}
                    className="lr-slider"
                  />
                </div>

                <StudioSlider
                  label="Grubość (Weight)"
                  value={selectedText.fontWeight}
                  min={400}
                  max={900}
                  step={100}
                  defaultValue={700}
                  onChange={(v) => onUpdateSelectedLayer({ fontWeight: v })}
                  onCommit={onCommitHistory}
                />

                {/* Style & Alignment bar */}
                <div className="flex items-center justify-between gap-1">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSelectedLayer({ italic: !selectedText.italic });
                        onCommitHistory();
                      }}
                      className={`p-1.5 rounded border cursor-pointer ${
                        selectedText.italic
                          ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                          : 'bg-[#141418] border-[#2A2A32] text-[#A1A1AA]'
                      }`}
                      title="Kursywa"
                    >
                      <Italic className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSelectedLayer({ underline: !selectedText.underline });
                        onCommitHistory();
                      }}
                      className={`p-1.5 rounded border cursor-pointer ${
                        selectedText.underline
                          ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                          : 'bg-[#141418] border-[#2A2A32] text-[#A1A1AA]'
                      }`}
                      title="Podkreślenie"
                    >
                      <Underline className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSelectedLayer({ uppercase: !selectedText.uppercase });
                        onCommitHistory();
                      }}
                      className={`px-2 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                        selectedText.uppercase
                          ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                          : 'bg-[#141418] border-[#2A2A32] text-[#A1A1AA]'
                      }`}
                      title="Wielkie litery"
                    >
                      AA
                    </button>
                  </div>

                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: 'left', icon: AlignLeft },
                        { id: 'center', icon: AlignCenter },
                        { id: 'right', icon: AlignRight },
                      ] as const
                    ).map(({ id, icon: Icon }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          onUpdateSelectedLayer({ align: id });
                          onCommitHistory();
                        }}
                        className={`p-1.5 rounded border cursor-pointer ${
                          selectedText.align === id
                            ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                            : 'bg-[#141418] border-[#2A2A32] text-[#A1A1AA]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                      </button>
                    ))}
                  </div>
                </div>

                <StudioSlider
                  label="Odstęp liter"
                  value={selectedText.letterSpacing}
                  min={-4}
                  max={24}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) => onUpdateSelectedLayer({ letterSpacing: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Interlinia"
                  value={selectedText.lineHeight}
                  min={0.85}
                  max={2.0}
                  step={0.05}
                  defaultValue={1.15}
                  onChange={(v) => onUpdateSelectedLayer({ lineHeight: v })}
                  onCommit={onCommitHistory}
                />

                {/* Text Color / Gradient */}
                <div className="space-y-2 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] text-[#A1A1AA]">Wypełnienie tekstu</span>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSelectedLayer({ useGradient: !selectedText.useGradient });
                        onCommitHistory();
                      }}
                      className="text-[11px] text-[#60A5FA] hover:underline cursor-pointer"
                    >
                      {selectedText.useGradient ? 'Przełącz na kolor' : 'Użyj gradientu'}
                    </button>
                  </div>
                  {!selectedText.useGradient ? (
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        value={selectedText.color}
                        onChange={(e) => onUpdateSelectedLayer({ color: e.target.value })}
                        onBlur={onCommitHistory}
                        className="w-9 h-7 bg-transparent border border-[#343440] rounded cursor-pointer"
                      />
                      <span className="font-mono-num text-[11px] text-[#D4D4D8] uppercase">
                        {selectedText.color}
                      </span>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      <label className="flex items-center gap-1.5 bg-[#121215] border border-[#2C2C34] rounded px-2 py-1 cursor-pointer">
                        <input
                          type="color"
                          value={selectedText.gradientFrom}
                          onChange={(e) => onUpdateSelectedLayer({ gradientFrom: e.target.value })}
                          className="w-5 h-5 bg-transparent border-0"
                        />
                        <span className="text-[10px] text-[#A1A1AA]">Od</span>
                      </label>
                      <label className="flex items-center gap-1.5 bg-[#121215] border border-[#2C2C34] rounded px-2 py-1 cursor-pointer">
                        <input
                          type="color"
                          value={selectedText.gradientTo}
                          onChange={(e) => onUpdateSelectedLayer({ gradientTo: e.target.value })}
                          className="w-5 h-5 bg-transparent border-0"
                        />
                        <span className="text-[10px] text-[#A1A1AA]">Do</span>
                      </label>
                    </div>
                  )}
                </div>

                {/* Stroke & Shadow & Highlight Box */}
                <StudioSlider
                  label="Kontur (Obrys)"
                  value={selectedText.strokeWidth}
                  min={0}
                  max={14}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) => onUpdateSelectedLayer({ strokeWidth: v })}
                  onCommit={onCommitHistory}
                />
                {selectedText.strokeWidth > 0 && (
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[#A1A1AA]">Kolor konturu</span>
                    <input
                      type="color"
                      value={selectedText.strokeColor}
                      onChange={(e) => onUpdateSelectedLayer({ strokeColor: e.target.value })}
                      className="w-8 h-6 bg-transparent border border-[#343440] rounded cursor-pointer"
                    />
                  </div>
                )}

                <StudioSlider
                  label="Cień tekstu"
                  value={selectedText.shadowBlur}
                  min={0}
                  max={40}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) => onUpdateSelectedLayer({ shadowBlur: v })}
                  onCommit={onCommitHistory}
                />

                <div className="flex items-center justify-between pt-1">
                  <span className="text-[12px] text-[#A1A1AA]">Tło pod napisem</span>
                  <div className="flex items-center gap-2">
                    {selectedText.bgEnabled && (
                      <input
                        type="color"
                        value={selectedText.bgColor.startsWith('#') ? selectedText.bgColor : '#E11D48'}
                        onChange={(e) => onUpdateSelectedLayer({ bgColor: e.target.value })}
                        className="w-7 h-6 bg-transparent border border-[#343440] rounded cursor-pointer"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSelectedLayer({ bgEnabled: !selectedText.bgEnabled });
                        onCommitHistory();
                      }}
                      className={`px-2.5 py-1 text-[11px] rounded border cursor-pointer ${
                        selectedText.bgEnabled
                          ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                          : 'bg-[#141418] border-[#2C2C34] text-[#8E8E98]'
                      }`}
                    >
                      {selectedText.bgEnabled ? 'Wł.' : 'Wył.'}
                    </button>
                  </div>
                </div>

                {/* Save Selected Text as Custom Template */}
                <div className="pt-2 border-t border-[#26262C] space-y-1.5">
                  <div className="text-[11px] font-medium text-[#D4D4D8]">
                    Zapisz styl jako własny szablon
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newTextTplName}
                      onChange={(e) => setNewTextTplName(e.target.value)}
                      placeholder="Np. Mój styl FB Ads..."
                      className="flex-1 px-2.5 py-1.5 text-[11px] bg-[#121215] border border-[#2C2C34] rounded text-white placeholder-[#686872]"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        onSaveCustomTextTemplate(
                          newTextTplName.trim() || `Szablon ${customTextTemplates.length + 1}`,
                          selectedText
                        );
                        setNewTextTplName('');
                      }}
                      className="flex items-center gap-1 px-2.5 py-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] rounded text-[11px] font-medium text-white cursor-pointer whitespace-nowrap"
                    >
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      Zapisz
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Text Templates with Ulubione / Moje / Wszystkie tabs */}
            <div className="border-t border-[#26262C] pt-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-[12px] font-semibold text-[#F4F4F5]">Szablony tekstowe</h3>
                <span className="text-[10px] text-[#71717A] font-mono-num">
                  ★ {favoriteTextTemplates.length}
                </span>
              </div>

              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: 'Wszystkie' },
                    { id: 'favorites', label: `★ Ulubione (${favoriteTextTemplates.length})` },
                    { id: 'custom', label: `Moje (${customTextTemplates.length})` },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setTextTplFilter(tab.id)}
                    className={`px-2 py-1 text-[10px] font-medium rounded transition-colors cursor-pointer ${
                      textTplFilter === tab.id
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#202026] text-[#9A9AA6] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {(() => {
                const list =
                  textTplFilter === 'favorites'
                    ? favoriteTextTemplates
                    : textTplFilter === 'custom'
                    ? customTextTemplates
                    : allTextTemplates;

                if (list.length === 0) {
                  return (
                    <div className="py-5 px-3 text-center rounded-md bg-[#131317] border border-[#24242C] text-[11px] text-[#7E7E8A]">
                      {textTplFilter === 'favorites'
                        ? 'Kliknij gwiazdkę ★ przy dowolnym szablonie, aby dodać go do Ulubionych.'
                        : 'Brak zapisanych własnych szablonów. Zaznacz napis i zapisz jego styl powyżej.'}
                    </div>
                  );
                }

                return (
                  <div className="grid grid-cols-1 gap-2">
                    {list.map((tpl) => {
                      const isFav = favoriteTextTemplateIds.includes(tpl.id);
                      return (
                        <div
                          key={tpl.id}
                          className="group relative flex items-center gap-1.5 px-3 py-2.5 rounded-md bg-[#131317] hover:bg-[#1D1D24] border border-[#272730] hover:border-[#3B82F6] transition-colors"
                        >
                          <button
                            type="button"
                            onClick={() =>
                              tpl.isCustom && selectedText
                                ? onApplyTextTemplateToSelected(tpl)
                                : onAddText(tpl)
                            }
                            className="flex-1 text-left min-w-0 cursor-pointer"
                          >
                            <div
                              className="text-[16px] leading-tight truncate"
                              style={{
                                fontFamily: getCanvasFontFamily(tpl.style.fontFamily),
                                fontWeight: tpl.style.fontWeight,
                                fontStyle: tpl.style.italic ? 'italic' : 'normal',
                                color: tpl.style.useGradient
                                  ? tpl.style.gradientFrom
                                  : tpl.style.color,
                              }}
                            >
                              {tpl.previewText || tpl.name}
                            </div>
                            <div className="text-[10px] text-[#71717A] mt-1 flex items-center gap-1.5">
                              <span className="truncate">{tpl.name}</span>
                              {tpl.isCustom && (
                                <span className="text-[9px] text-[#60A5FA] shrink-0">• Własny</span>
                              )}
                            </div>
                          </button>

                          <div className="flex items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onToggleFavoriteTextTemplate(tpl.id);
                              }}
                              title={isFav ? 'Usuń z Ulubionych' : 'Dodaj do Ulubionych'}
                              className={`p-1 rounded transition-colors cursor-pointer ${
                                isFav
                                  ? 'text-[#FACC15]'
                                  : 'text-[#686876] hover:text-[#FACC15]'
                              }`}
                            >
                              <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-[#FACC15]' : ''}`} />
                            </button>
                            {tpl.isCustom && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onDeleteCustomTextTemplate(tpl.id);
                                }}
                                className="p-1 text-[#71717A] hover:text-red-400 cursor-pointer"
                                title="Usuń własny szablon"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          </>
        )}

        {/* MODULE 5: ELEMENTY (BIBLIOTEKA CANVA) */}
        {activeModule === 'elements' && (
          <>
            {/* Selected Element Properties Inspector */}
            {selectedElement && (
              <div className="pb-4 border-b border-[#26262C] space-y-3">
                <h3 className="text-[12px] font-semibold text-[#60A5FA]">
                  Styl wybranego elementu
                </h3>

                {/* Rectangle -> Polygon conversion & side count */}
                {(selectedElement.shape === 'rect' ||
                  selectedElement.shape === 'rounded-rect' ||
                  selectedElement.shape === 'polygon' ||
                  selectedElement.shape === 'hexagon') && (
                  <div className="p-2.5 rounded-md bg-[#121215] border border-[#2C2C34] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-[#D4D4D8]">
                        Kształt: Prostokąt / Wielokąt
                      </span>
                      {(selectedElement.shape === 'polygon' || selectedElement.shape === 'hexagon') &&
                        Math.abs(selectedElement.width - selectedElement.height) > 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const side = Math.round((selectedElement.width + selectedElement.height) / 2);
                              onUpdateSelectedLayer({ width: side, height: side });
                              onCommitHistory();
                            }}
                            className="px-1.5 py-0.5 text-[10px] rounded bg-[#1E293B] hover:bg-[#2563EB] text-[#93C5FD] hover:text-white border border-[#334155] transition-colors cursor-pointer"
                            title="Wyrównaj szerokość i wysokość do kształtu foremnego 1:1"
                          >
                            Foremny 1:1
                          </button>
                        )}
                    </div>

                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          { id: 'rect', label: 'Prostokąt' },
                          { id: 'rounded-rect', label: 'Zaokrąglony' },
                          { id: 'polygon', label: 'Wielokąt' },
                        ] as const
                      ).map((mode) => {
                        const isActive =
                          mode.id === 'polygon'
                            ? selectedElement.shape === 'polygon' || selectedElement.shape === 'hexagon'
                            : selectedElement.shape === mode.id;
                        return (
                          <button
                            key={mode.id}
                            type="button"
                            onClick={() => {
                              if (mode.id === 'polygon') {
                                onUpdateSelectedLayer({
                                  shape: 'polygon',
                                  polygonSides:
                                    selectedElement.polygonSides ??
                                    (selectedElement.shape === 'hexagon' ? 6 : 5),
                                });
                              } else if (mode.id === 'rounded-rect') {
                                onUpdateSelectedLayer({
                                  shape: 'rounded-rect',
                                  cornerRadius: Math.max(12, selectedElement.cornerRadius || 24),
                                });
                              } else {
                                onUpdateSelectedLayer({ shape: 'rect' });
                              }
                              onCommitHistory();
                            }}
                            className={`py-1.5 px-1.5 text-[11px] font-medium rounded border transition-colors cursor-pointer ${
                              isActive
                                ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                                : 'bg-[#18181D] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                            }`}
                          >
                            {mode.label}
                          </button>
                        );
                      })}
                    </div>

                    {selectedElement.shape === 'rounded-rect' && (
                      <StudioSlider
                        label="Zaokrąglenie rogów"
                        value={Math.max(4, selectedElement.cornerRadius || 24)}
                        min={4}
                        max={120}
                        defaultValue={24}
                        unit="px"
                        onChange={(v) => onUpdateSelectedLayer({ cornerRadius: v })}
                        onCommit={onCommitHistory}
                      />
                    )}

                    {(selectedElement.shape === 'polygon' || selectedElement.shape === 'hexagon') && (
                      <div className="space-y-2 pt-0.5">
                        <StudioSlider
                          label="Liczba boków wielokąta"
                          value={selectedElement.polygonSides ?? (selectedElement.shape === 'hexagon' ? 6 : 5)}
                          min={3}
                          max={16}
                          defaultValue={6}
                          onChange={(v) =>
                            onUpdateSelectedLayer({ shape: 'polygon', polygonSides: Math.round(v) })
                          }
                          onCommit={onCommitHistory}
                        />
                        <div className="flex flex-wrap gap-1">
                          {[3, 4, 5, 6, 7, 8, 10, 12].map((n) => {
                            const cur =
                              selectedElement.polygonSides ?? (selectedElement.shape === 'hexagon' ? 6 : 5);
                            return (
                              <button
                                key={n}
                                type="button"
                                onClick={() => {
                                  onUpdateSelectedLayer({ shape: 'polygon', polygonSides: n });
                                  onCommitHistory();
                                }}
                                className={`flex-1 min-w-[26px] py-1 text-[10px] font-medium rounded border cursor-pointer ${
                                  cur === n
                                    ? 'bg-[#2563EB]/25 border-[#3B82F6] text-[#93C5FD]'
                                    : 'bg-[#18181D] border-[#2A2A32] text-[#A1A1AA] hover:text-white'
                                }`}
                              >
                                {n}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Star -> More arms & inner depth */}
                {selectedElement.shape === 'star' && (
                  <div className="p-2.5 rounded-md bg-[#121215] border border-[#2C2C34] space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-medium text-[#D4D4D8]">
                        Ramiona gwiazdy
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            const next = Math.max(3, (selectedElement.starPoints ?? 5) - 1);
                            onUpdateSelectedLayer({ starPoints: next });
                            onCommitHistory();
                          }}
                          className="w-6 h-5 flex items-center justify-center rounded bg-[#18181D] border border-[#2C2C34] text-[12px] text-[#D4D4D8] hover:border-[#3B82F6] cursor-pointer"
                          title="Odejmij 1 ramię"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            const next = Math.min(24, (selectedElement.starPoints ?? 5) + 1);
                            onUpdateSelectedLayer({ starPoints: next });
                            onCommitHistory();
                          }}
                          className="w-6 h-5 flex items-center justify-center rounded bg-[#18181D] border border-[#2C2C34] text-[12px] text-[#D4D4D8] hover:border-[#3B82F6] cursor-pointer"
                          title="Dodaj 1 ramię"
                        >
                          +
                        </button>
                      </div>
                    </div>

                    <StudioSlider
                      label="Liczba ramion"
                      value={selectedElement.starPoints ?? 5}
                      min={3}
                      max={24}
                      defaultValue={5}
                      onChange={(v) => onUpdateSelectedLayer({ starPoints: Math.round(v) })}
                      onCommit={onCommitHistory}
                    />

                    <div className="flex flex-wrap gap-1">
                      {[4, 5, 6, 8, 10, 12, 16, 20].map((pts) => {
                        const cur = selectedElement.starPoints ?? 5;
                        return (
                          <button
                            key={pts}
                            type="button"
                            onClick={() => {
                              onUpdateSelectedLayer({ starPoints: pts });
                              onCommitHistory();
                            }}
                            className={`flex-1 min-w-[26px] py-1 text-[10px] font-medium rounded border cursor-pointer ${
                              cur === pts
                                ? 'bg-[#2563EB]/25 border-[#3B82F6] text-[#93C5FD]'
                                : 'bg-[#18181D] border-[#2A2A32] text-[#A1A1AA] hover:text-white'
                            }`}
                          >
                            {pts}
                          </button>
                        );
                      })}
                    </div>

                    <StudioSlider
                      label="Wcięcie / ostrość ramion"
                      value={selectedElement.starInnerRatio ?? 44}
                      min={15}
                      max={85}
                      defaultValue={44}
                      unit="%"
                      onChange={(v) => onUpdateSelectedLayer({ starInnerRatio: Math.round(v) })}
                      onCommit={onCommitHistory}
                    />
                  </div>
                )}

                {/* Circle -> Ellipse */}
                {(selectedElement.shape === 'circle' || selectedElement.shape === 'ellipse') && (
                  <div className="p-2.5 rounded-md bg-[#121215] border border-[#2C2C34] space-y-2.5">
                    <span className="block text-[11px] font-medium text-[#D4D4D8]">
                      Koło / Elipsa
                    </span>

                    <div className="grid grid-cols-3 gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          const side = Math.max(
                            40,
                            Math.round((selectedElement.width + selectedElement.height) / 2)
                          );
                          onUpdateSelectedLayer({
                            shape: 'circle',
                            width: side,
                            height: side,
                          });
                          onCommitHistory();
                        }}
                        className={`py-1.5 px-1 text-[10.5px] font-medium rounded border transition-colors cursor-pointer ${
                          Math.abs(selectedElement.width - selectedElement.height) <= 2
                            ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                            : 'bg-[#18181D] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        Koło 1:1
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const base = Math.max(selectedElement.width, selectedElement.height, 160);
                          onUpdateSelectedLayer({
                            shape: 'ellipse',
                            width: base,
                            height: Math.max(40, Math.round(base * 0.56)),
                          });
                          onCommitHistory();
                        }}
                        className={`py-1.5 px-1 text-[10.5px] font-medium rounded border transition-colors cursor-pointer ${
                          selectedElement.width > selectedElement.height + 2
                            ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                            : 'bg-[#18181D] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        Elipsa pozioma
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const base = Math.max(selectedElement.width, selectedElement.height, 160);
                          onUpdateSelectedLayer({
                            shape: 'ellipse',
                            width: Math.max(40, Math.round(base * 0.56)),
                            height: base,
                          });
                          onCommitHistory();
                        }}
                        className={`py-1.5 px-1 text-[10.5px] font-medium rounded border transition-colors cursor-pointer ${
                          selectedElement.height > selectedElement.width + 2
                            ? 'bg-[#2563EB] border-[#3B82F6] text-white'
                            : 'bg-[#18181D] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        Elipsa pionowa
                      </button>
                    </div>

                    <StudioSlider
                      label="Szerokość (X)"
                      value={Math.round(selectedElement.width)}
                      min={36}
                      max={1400}
                      defaultValue={200}
                      unit="px"
                      onChange={(v) =>
                        onUpdateSelectedLayer({
                          shape: Math.abs(v - selectedElement.height) > 2 ? 'ellipse' : 'circle',
                          width: v,
                        })
                      }
                      onCommit={onCommitHistory}
                    />

                    <StudioSlider
                      label="Wysokość (Y)"
                      value={Math.round(selectedElement.height)}
                      min={24}
                      max={1400}
                      defaultValue={200}
                      unit="px"
                      onChange={(v) =>
                        onUpdateSelectedLayer({
                          shape: Math.abs(selectedElement.width - v) > 2 ? 'ellipse' : 'circle',
                          height: v,
                        })
                      }
                      onCommit={onCommitHistory}
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <label className="flex items-center justify-between bg-[#121215] border border-[#2C2C34] rounded px-2 py-1.5 cursor-pointer">
                    <span className="text-[11px] text-[#A1A1AA]">Wypełnienie</span>
                    <input
                      type="color"
                      value={selectedElement.fill === 'transparent' ? '#3B82F6' : selectedElement.fill}
                      onChange={(e) => onUpdateSelectedLayer({ fill: e.target.value })}
                      onBlur={onCommitHistory}
                      className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between bg-[#121215] border border-[#2C2C34] rounded px-2 py-1.5 cursor-pointer">
                    <span className="text-[11px] text-[#A1A1AA]">Obrys</span>
                    <input
                      type="color"
                      value={selectedElement.stroke === 'transparent' ? '#FFFFFF' : selectedElement.stroke}
                      onChange={(e) => onUpdateSelectedLayer({ stroke: e.target.value })}
                      onBlur={onCommitHistory}
                      className="w-6 h-5 bg-transparent border-0 cursor-pointer"
                    />
                  </label>
                </div>

                <StudioSlider
                  label="Grubość obrysu"
                  value={selectedElement.strokeWidth}
                  min={0}
                  max={20}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) => onUpdateSelectedLayer({ strokeWidth: v })}
                  onCommit={onCommitHistory}
                />

                <StudioSlider
                  label="Cień elementu"
                  value={selectedElement.shadowBlur}
                  min={0}
                  max={40}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) => onUpdateSelectedLayer({ shadowBlur: v })}
                  onCommit={onCommitHistory}
                />

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateSelectedLayer({ flipX: !selectedElement.flipX });
                      onCommitHistory();
                    }}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded border text-[11px] cursor-pointer ${
                      selectedElement.flipX
                        ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                        : 'bg-[#141418] border-[#2C2C34] text-[#A1A1AA]'
                    }`}
                  >
                    <FlipHorizontal className="w-3.5 h-3.5" />
                    Odbij poziom
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateSelectedLayer({ flipY: !selectedElement.flipY });
                      onCommitHistory();
                    }}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-1.5 rounded border text-[11px] cursor-pointer ${
                      selectedElement.flipY
                        ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                        : 'bg-[#141418] border-[#2C2C34] text-[#A1A1AA]'
                    }`}
                  >
                    <FlipVertical className="w-3.5 h-3.5" />
                    Odbij pion
                  </button>
                </div>

                {/* Inner Bubble / Badge / CTA Text */}
                <div className="space-y-1.5 pt-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[#A1A1AA]">Tekst wewnątrz (dymek / CTA)</span>
                    <input
                      type="color"
                      value={selectedElement.labelColor || '#111827'}
                      onChange={(e) => onUpdateSelectedLayer({ labelColor: e.target.value })}
                      className="w-6 h-5 bg-transparent border border-[#343440] rounded cursor-pointer"
                    />
                  </div>
                  <input
                    type="text"
                    value={selectedElement.labelText || ''}
                    onChange={(e) => onUpdateSelectedLayer({ labelText: e.target.value })}
                    onBlur={onCommitHistory}
                    placeholder="Wpisz tekst w kształcie..."
                    className="w-full px-2.5 py-1.5 text-[12px] bg-[#121215] border border-[#2C2C34] rounded text-white placeholder-[#686872]"
                  />
                </div>
              </div>
            )}

            {/* Search & Category Filters */}
            <div className="space-y-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#71717A] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={elSearch}
                  onChange={(e) => setElSearch(e.target.value)}
                  placeholder="Szukaj kształtów, strzałek, dymków..."
                  className="w-full pl-8 pr-3 py-1.5 text-[12px] bg-[#121215] border border-[#2C2C34] rounded-md text-white placeholder-[#686872] focus:outline-none focus:border-[#3B82F6]"
                />
              </div>

              <div className="flex flex-wrap gap-1">
                {(
                  [
                    { id: 'all', label: 'Wszystkie' },
                    { id: 'favorites', label: `★ Ulubione (${favoriteElementIds.length})` },
                    { id: 'shapes', label: 'Kształty' },
                    { id: 'arrows', label: 'Strzałki' },
                    { id: 'bubbles', label: 'Dymki' },
                    { id: 'social', label: 'Ads' },
                  ] as const
                ).map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => setElCategory(cat.id)}
                    className={`px-2.5 py-1 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                      elCategory === cat.id
                        ? 'bg-[#2563EB] text-white'
                        : 'bg-[#202026] text-[#9A9AA6] hover:text-white'
                    }`}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredElements.length === 0 ? (
              <div className="py-6 px-3 text-center rounded-md bg-[#131317] border border-[#24242C] text-[11px] text-[#7E7E8A]">
                {elCategory === 'favorites'
                  ? 'Kliknij gwiazdkę ★ przy dowolnym elemencie, aby dodać go do Ulubionych.'
                  : 'Brak pasujących elementów.'}
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2">
                {filteredElements.map((item) => {
                  const isFav = favoriteElementIds.includes(item.id);
                  return (
                    <div
                      key={item.id}
                      className="group relative rounded-md bg-[#141418] hover:bg-[#22222A] border border-[#272730] hover:border-[#3B82F6] transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onAddElement(item)}
                        className="w-full flex flex-col items-center justify-center p-2.5 cursor-pointer gap-1.5"
                      >
                        <ElementMiniPreview
                          shape={item.shape}
                          fill={item.defaultFill}
                          stroke={item.defaultStroke}
                        />
                        <span className="text-[11px] text-[#D4D4D8] text-center leading-tight line-clamp-1">
                          {item.name}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleFavoriteElement(item.id);
                        }}
                        title={isFav ? 'Usuń z Ulubionych' : 'Dodaj do Ulubionych'}
                        className={`absolute top-1 right-1 p-1 rounded transition-opacity cursor-pointer ${
                          isFav
                            ? 'text-[#FACC15] opacity-100'
                            : 'text-[#71717A] hover:text-[#FACC15] opacity-0 group-hover:opacity-100'
                        }`}
                      >
                        <Star className={`w-3 h-3 ${isFav ? 'fill-[#FACC15]' : ''}`} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* MODULE 6: USTAWIENIA (POŁĄCZENIE API, SKRÓTY KLAWIATUROWE, PREFERENCJE) */}
        {activeModule === 'settings' && (
          <>
            {/* 1. Połączenie AI / API Key (Server Proxy) */}
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-[#60A5FA]" />
                <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Połączenie API Key (AI)</h3>
              </div>

              <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[#A1A1AA]">Status klucza serwera</span>
                  {apiStatus.loading ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#9A9AA6]">
                      <Loader2 className="w-3 h-3 animate-spin" />
                      Sprawdzanie...
                    </span>
                  ) : apiStatus.configured ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#34D399]">
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      Połączono
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#F87171]">
                      <XCircle className="w-3.5 h-3.5" />
                      Brak klucza
                    </span>
                  )}
                </div>

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#8E8E98]">Analiza AI</span>
                  <span className="font-mono-num text-[#D4D4D8]">{apiStatus.model}</span>
                </div>

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#8E8E98]">Stwórz z AI</span>
                  <span className="font-mono-num text-[#7DD3FC]">{apiStatus.imageModel}</span>
                </div>

                <div className="flex items-center justify-between text-[11px]">
                  <span className="text-[#8E8E98]">Tryb połączenia</span>
                  <span className="text-[#D4D4D8]">Bezpieczne proxy (/api/ai/*)</span>
                </div>

                <button
                  type="button"
                  disabled={testingApi}
                  onClick={handleTestApiConnection}
                  className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[11px] font-semibold text-white transition-colors cursor-pointer"
                >
                  {testingApi ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-3.5 h-3.5" />
                  )}
                  {testingApi ? 'Testowanie połączenia...' : 'Testuj połączenie AI'}
                </button>

                {apiStatus.testResult && (
                  <div
                    className={`p-2 rounded text-[10px] border ${
                      apiStatus.testResult.ok
                        ? 'bg-[#052E16]/40 border-[#166534] text-[#86EFAC]'
                        : 'bg-[#450A0A]/40 border-[#7F1D1D] text-[#FCA5A5]'
                    }`}
                  >
                    {apiStatus.testResult.ok
                      ? `Połączenie aktywne (${apiStatus.testResult.latencyMs ?? 0} ms). Moduł „Stwórz z AI” jest gotowy do pracy (pozostałe narzędzia działają lokalnie).`
                      : apiStatus.testResult.error || 'Błąd połączenia z API AI.'}
                  </div>
                )}

                <p className="text-[10px] leading-relaxed text-[#7E7E8A]">
                  Ze względów bezpieczeństwa klucz <span className="font-mono-num text-[#A1A1AA]">GEMINI_API_KEY</span> jest przechowywany wyłącznie po stronie serwera (panel Secrets / zmienne środowiskowe), nigdy w przeglądarce.
                </p>
              </div>
            </div>

            {/* 2. Skróty klawiaturowe */}
            <div className="border-t border-[#26262C] pt-4 space-y-2.5">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-[#60A5FA]" />
                <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Skróty klawiaturowe</h3>
              </div>

              <div className="rounded-lg bg-[#131317] border border-[#282832] divide-y divide-[#22222A]">
                {[
                  { action: 'Kopiuj zaznaczony tekst / warstwę', keys: 'Ctrl + C' },
                  { action: 'Wklej tekst / warstwę', keys: 'Ctrl + V' },
                  { action: 'Usuń zaznaczony tekst / warstwę', keys: 'Del / Backspace' },
                  { action: 'Edycja tekstu na płótnie', keys: 'Dwuklik' },
                  { action: 'Przesuń warstwę precyzyjnie', keys: 'Strzałki (Shift = 16px)' },
                  { action: 'Cofnij zmianę', keys: 'Ctrl + Z' },
                  { action: 'Ponów zmianę', keys: 'Ctrl + Y' },
                  { action: 'Powiększ / pomniejsz zdjęcie', keys: 'Shift + Scroll' },
                  { action: 'Zoom skokowy', keys: '+ / -' },
                  { action: 'Dopasuj kadr do okna', keys: 'Shift + 0' },
                  { action: 'Maska: przełącz Ukryj / Odkryj', keys: 'X' },
                  { action: 'Maska: rozmiar pędzla', keys: '[ / ]' },
                  { action: 'Zakończ malowanie maski', keys: 'Esc / Enter' },
                ].map((item) => (
                  <div
                    key={item.action}
                    className="flex items-center justify-between gap-2 px-2.5 py-2 text-[11px]"
                  >
                    <span className="text-[#C8C8D2] leading-tight">{item.action}</span>
                    <kbd className="px-1.5 py-0.5 rounded bg-[#1F1F27] border border-[#323240] font-mono-num text-[10px] text-[#93C5FD] whitespace-nowrap shrink-0">
                      {item.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>

            {/* 3. Inne ustawienia robocze & pamięć */}
            <div className="border-t border-[#26262C] pt-4 space-y-3">
              <div className="flex items-center gap-2">
                <SlidersHorizontal className="w-4 h-4 text-[#60A5FA]" />
                <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Preferencje i pamięć</h3>
              </div>

              <div className="space-y-2">
                <label className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-[#131317] border border-[#282832] cursor-pointer">
                  <div>
                    <div className="text-[11px] font-medium text-[#ECECEF]">Auto-zapis w Ostatnich</div>
                    <div className="text-[10px] text-[#7E7E8A]">
                      Zapisuje projekt po każdej edycji
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={preferences.autoSaveRecent}
                    onChange={(e) => onUpdatePreferences({ autoSaveRecent: e.target.checked })}
                    className="accent-[#3B82F6] w-4 h-4 cursor-pointer"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-[#131317] border border-[#282832] cursor-pointer">
                  <div>
                    <div className="text-[11px] font-medium text-[#ECECEF]">Przyciąganie do środka</div>
                    <div className="text-[10px] text-[#7E7E8A]">
                      Linie pomocnicze podczas przesuwania
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={preferences.snapToCenter}
                    onChange={(e) => onUpdatePreferences({ snapToCenter: e.target.checked })}
                    className="accent-[#3B82F6] w-4 h-4 cursor-pointer"
                  />
                </label>

                <div className="p-2.5 rounded-md bg-[#131317] border border-[#282832] space-y-1.5">
                  <div className="text-[11px] font-medium text-[#ECECEF]">
                    Domyślny format eksportu
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['png', 'jpeg'] as const).map((fmt) => (
                      <button
                        key={fmt}
                        type="button"
                        onClick={() => onUpdatePreferences({ defaultExportFormat: fmt })}
                        className={`py-1.5 text-[11px] font-medium rounded border uppercase cursor-pointer transition-colors ${
                          preferences.defaultExportFormat === fmt
                            ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                            : 'bg-[#1A1A22] border-[#2C2C36] text-[#9A9AA6] hover:text-white'
                        }`}
                      >
                        {fmt}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-md bg-[#131317] border border-[#282832] space-y-2">
                <div className="text-[11px] font-medium text-[#D4D4D8]">Zapisane dane lokalne</div>
                <div className="grid grid-cols-2 gap-y-1 text-[10px] text-[#8E8E98]">
                  <span>Ostatnie projekty:</span>
                  <span className="text-right font-mono-num text-[#ECECEF]">
                    {recentProjectsCount}
                  </span>
                  <span>Ulubione szablony tekstu:</span>
                  <span className="text-right font-mono-num text-[#ECECEF]">
                    {favoriteTextTemplateIds.length}
                  </span>
                  <span>Ulubione elementy:</span>
                  <span className="text-right font-mono-num text-[#ECECEF]">
                    {favoriteElementIds.length}
                  </span>
                  <span>Własne szablony tekstu:</span>
                  <span className="text-right font-mono-num text-[#ECECEF]">
                    {customTextTemplates.length}
                  </span>
                </div>
                {recentProjectsCount > 0 && (
                  <button
                    type="button"
                    onClick={onClearRecentProjects}
                    className="w-full mt-1 py-1.5 px-2.5 rounded border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 text-[11px] font-medium text-red-300 transition-colors cursor-pointer"
                  >
                    Wyczyść historię Ostatnich
                  </button>
                )}
              </div>
            </div>

            {/* 4. Lumina AI Bridge (MCP) */}
            <div className="border-t border-[#26262C] pt-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Plug className="w-4 h-4 text-[#38BDF8]" />
                  <h3 className="text-[13px] font-semibold text-[#F4F4F5]">
                    Lumina AI Bridge (MCP)
                  </h3>
                </div>
                <span
                  className={`px-1.5 py-0.5 rounded text-[9.5px] font-semibold uppercase tracking-wide border ${
                    mcpSettings.enabled
                      ? 'bg-[#052E16]/60 border-[#166534] text-[#4ADE80]'
                      : 'bg-[#18181D] border-[#2C2C36] text-[#71717A]'
                  }`}
                >
                  {mcpSettings.enabled ? 'Aktywny' : 'Wyłączony'}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
                <label className="flex items-center justify-between gap-2 cursor-pointer">
                  <div>
                    <div className="text-[11px] font-medium text-[#ECECEF]">
                      Włącz lokalny serwer MCP
                    </div>
                    <div className="text-[10px] text-[#7E7E8A]">
                      Domyślnie wyłączone · wyłącznie localhost (127.0.0.1)
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={mcpSettings.enabled}
                    onChange={(e) => onToggleMcpEnabled(e.target.checked)}
                    className="accent-[#3B82F6] w-4 h-4 cursor-pointer"
                  />
                </label>

                <div className="pt-2 border-t border-[#22222A] space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[10.5px]">
                    <span className="text-[#8E8E98]">Bieżący projekt:</span>
                    <span className="text-[#E4E4E7] font-medium truncate max-w-[140px]">
                      {activeProjectName}
                    </span>
                  </div>

                  <button
                    type="button"
                    disabled={!mcpSettings.enabled}
                    onClick={onToggleApproveCurrentProject}
                    className={`w-full py-1.5 px-2.5 rounded text-[11px] font-medium border flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      mcpSettings.approvedProjectIds.includes(activeProjectId)
                        ? 'bg-[#052E16]/50 border-[#166534] text-[#86EFAC]'
                        : 'bg-[#1D1D25] border-[#323240] text-[#D4D4D8] hover:border-[#3B82F6]'
                    }`}
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {mcpSettings.approvedProjectIds.includes(activeProjectId)
                      ? 'Projekt zatwierdzony dla MCP (kliknij, aby cofnąć)'
                      : 'Zatwierdź bieżący projekt dla MCP'}
                  </button>
                </div>

                <label className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#22222A] cursor-pointer">
                  <div>
                    <div className="text-[11px] font-medium text-[#ECECEF]">
                      Zgoda na podgląd zdjęcia
                    </div>
                    <div className="text-[10px] text-[#7E7E8A]">
                      Zezwala na get_image_preview
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!mcpSettings.enabled}
                    checked={mcpSettings.allowImagePreview}
                    onChange={(e) =>
                      onUpdateMcpSettings({ allowImagePreview: e.target.checked })
                    }
                    className="accent-[#3B82F6] w-4 h-4 cursor-pointer disabled:opacity-40"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 pt-1.5 border-t border-[#22222A] cursor-pointer">
                  <div>
                    <div className="text-[11px] font-medium text-[#ECECEF]">
                      Potwierdzaj zmiany ręcznie
                    </div>
                    <div className="text-[10px] text-[#7E7E8A]">
                      Pytaj przed apply_adjustments, undo, redo
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!mcpSettings.enabled}
                    checked={mcpSettings.requireWriteApproval}
                    onChange={(e) =>
                      onUpdateMcpSettings({ requireWriteApproval: e.target.checked })
                    }
                    className="accent-[#3B82F6] w-4 h-4 cursor-pointer disabled:opacity-40"
                  />
                </label>

                <div className="pt-2 border-t border-[#22222A] space-y-2">
                  <div className="flex items-center justify-between gap-2 text-[10.5px]">
                    <span className="text-[#8E8E98]">Transport MCP:</span>
                    <div className="inline-flex rounded bg-[#18181F] border border-[#2D2D38] p-0.5">
                      <button
                        type="button"
                        onClick={() => onChangeMcpTransportMode('stdio')}
                        className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors ${
                          mcpTransportMode === 'stdio'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        stdio (zalecany)
                      </button>
                      <button
                        type="button"
                        onClick={() => onChangeMcpTransportMode('streamable-http')}
                        className={`px-2 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors ${
                          mcpTransportMode === 'streamable-http'
                            ? 'bg-[#2563EB] text-white'
                            : 'text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        HTTP lokalny
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={mcpServerBusy || Boolean(mcpManagedStatus?.running)}
                      onClick={onStartMcpServer}
                      className="py-1.5 px-2 rounded text-[10.5px] font-medium bg-[#052E16]/70 hover:bg-[#064E3B] border border-[#166534] text-[#86EFAC] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Play className="w-3 h-3" />
                      Uruchom serwer MCP
                    </button>
                    <button
                      type="button"
                      disabled={mcpServerBusy || !mcpManagedStatus?.running}
                      onClick={onStopMcpServer}
                      className="py-1.5 px-2 rounded text-[10.5px] font-medium bg-[#2B1418] hover:bg-[#3F1D22] border border-[#7F1D1D] text-[#FCA5A5] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                    >
                      <Square className="w-3 h-3" />
                      Zatrzymaj serwer MCP
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={mcpServerBusy}
                      onClick={onTestMcpConnection}
                      className="py-1.5 px-2 rounded text-[10.5px] font-medium bg-[#182235] hover:bg-[#1E2E4A] border border-[#2D4A78] text-[#93C5FD] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-40"
                    >
                      {mcpServerBusy ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Activity className="w-3 h-3" />
                      )}
                      Testuj połączenie MCP
                    </button>
                    <button
                      type="button"
                      onClick={onCopyMcpClientConfig}
                      className="py-1.5 px-2 rounded text-[10.5px] font-medium bg-[#1D1D25] hover:bg-[#252532] border border-[#323240] text-[#E4E4E7] flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Copy className="w-3 h-3" />
                      Kopiuj konfigurację klienta MCP
                    </button>
                  </div>
                </div>

                <div className="p-2 rounded bg-[#0E1117] border border-[#242B3A] space-y-1 text-[10px]">
                  <div className="flex items-center justify-between">
                    <span className="text-[#8E8E98]">Serwer MCP:</span>
                    <span
                      className={`font-mono-num font-semibold ${
                        mcpManagedStatus?.running ? 'text-[#4ADE80]' : 'text-[#A1A1AA]'
                      }`}
                    >
                      {mcpManagedStatus?.supported === false
                        ? 'Tryb przeglądarki (zewnętrzny)'
                        : mcpManagedStatus?.running
                          ? `Uruchomiony (PID ${mcpManagedStatus.pid ?? '?'})`
                          : 'Zatrzymany'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[#8E8E98]">Aktualny transport:</span>
                    <span className="font-mono-num text-[#7DD3FC]">
                      {mcpManagedStatus?.running
                        ? mcpManagedStatus.transport
                        : `${mcpTransportMode} (gotowy)`}
                    </span>
                  </div>
                  {mcpManagedStatus?.httpUrl && (
                    <div className="flex items-center justify-between">
                      <span className="text-[#8E8E98]">Endpoint HTTP:</span>
                      <span className="font-mono-num text-[#93C5FD]">
                        {mcpManagedStatus.httpUrl}
                      </span>
                    </div>
                  )}
                  {mcpSettings.enabled && mcpRuntimeStatus && (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="text-[#8E8E98]">Bridge lokalny:</span>
                        <span className="font-mono-num text-[#7DD3FC]">
                          {mcpRuntimeStatus.bridgeUrl}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[#8E8E98]">Połączenie okna:</span>
                        <span className="font-mono-num text-[#4ADE80]">
                          {mcpRuntimeStatus.connectedClients > 0 ? 'Aktywne (SSE)' : 'Łączenie...'}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-[#8E8E98]">Ochrona pliku (ACL):</span>
                        <span
                          className={`font-mono-num ${
                            mcpRuntimeStatus.aclVerified ? 'text-[#4ADE80]' : 'text-[#FBBF24]'
                          }`}
                        >
                          {mcpRuntimeStatus.aclVerified ? 'Zweryfikowana' : 'Standardowa'}
                        </span>
                      </div>
                    </>
                  )}
                  {(mcpRuntimeStatus?.discoveryPath || mcpManagedStatus?.discoveryPath) && (
                    <div className="text-[#71717A] break-all pt-1">
                      Plik odkrywania:{' '}
                      <span className="font-mono-num text-[#A1A1AA]">
                        {mcpRuntimeStatus?.discoveryPath || mcpManagedStatus?.discoveryPath}
                      </span>
                    </div>
                  )}
                  {mcpManagedStatus?.serverScriptPath && (
                    <div className="text-[#71717A] break-all">
                      Serwer poza app.asar:{' '}
                      <span
                        className={`font-mono-num ${
                          mcpManagedStatus.serverScriptExists ? 'text-[#86EFAC]' : 'text-[#FCA5A5]'
                        }`}
                      >
                        {mcpManagedStatus.serverScriptPath}
                      </span>
                    </div>
                  )}
                </div>

                {mcpDiagnostics && (
                  <div
                    className={`p-2 rounded border space-y-1.5 text-[10px] ${
                      mcpDiagnostics.ok
                        ? 'bg-[#052E16]/30 border-[#166534]'
                        : 'bg-[#2B1418]/50 border-[#7F1D1D]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#F4F4F5]">
                        Diagnostyka narzędzi ({mcpDiagnostics.toolsCount}/{mcpDiagnostics.expectedToolsCount})
                      </span>
                      <span className="font-mono-num text-[#A1A1AA]">
                        {mcpDiagnostics.durationMs} ms
                      </span>
                    </div>
                    <p className="text-[#D4D4D8] leading-snug">{mcpDiagnostics.summary}</p>
                    <div className="flex flex-wrap gap-1 pt-0.5">
                      {MCP_TOOL_NAMES.map((toolName) => {
                        const present = mcpDiagnostics.toolsFound.includes(toolName);
                        return (
                          <span
                            key={toolName}
                            className={`px-1.5 py-0.5 rounded font-mono-num text-[9px] border ${
                              present
                                ? 'bg-[#052E16]/70 border-[#166534] text-[#86EFAC]'
                                : 'bg-[#450A0A]/70 border-[#7F1D1D] text-[#FCA5A5]'
                            }`}
                          >
                            {present ? '✓ ' : '✗ '}
                            {toolName}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                <p className="text-[10px] leading-relaxed text-[#7E7E8A]">
                  Pliki źródłowe są chronione przed nadpisaniem. Token sesyjny nie jest ujawniany w logach ani kopiowanej konfiguracji. Każda zaakceptowana zmiana AI tworzy dokładnie 1 krok Undo.
                </p>
              </div>

              {/* Rejestr operacji AI */}
              <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-[#E4E4E7]">
                    Rejestr operacji AI ({mcpAuditLog.length})
                  </span>
                  {mcpAuditLog.length > 0 && (
                    <button
                      type="button"
                      onClick={onClearMcpAuditLog}
                      className="text-[10px] text-[#9A9AA6] hover:text-white cursor-pointer"
                    >
                      Wyczyść
                    </button>
                  )}
                </div>

                {mcpAuditLog.length === 0 ? (
                  <p className="text-[10px] text-[#71717A]">
                    Brak zarejestrowanych operacji MCP w tej sesji.
                  </p>
                ) : (
                  <div className="max-h-44 overflow-y-auto space-y-1.5 pr-1">
                    {mcpAuditLog.slice(0, 30).map((entry) => (
                      <div
                        key={entry.id}
                        className="p-2 rounded bg-[#18181F] border border-[#252530] text-[10px] space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-mono-num font-semibold text-[#93C5FD]">
                            {entry.tool}
                          </span>
                          <span
                            className={`px-1 rounded text-[9px] font-semibold uppercase ${
                              entry.status === 'success'
                                ? 'bg-[#052E16] text-[#4ADE80]'
                                : entry.status === 'rejected'
                                ? 'bg-[#451A03] text-[#FBBF24]'
                                : 'bg-[#450A0A] text-[#F87171]'
                            }`}
                          >
                            {entry.status}
                          </span>
                        </div>
                        <div className="text-[#D4D4D8] leading-snug">{entry.summary}</div>
                        <div className="flex items-center justify-between text-[#71717A] font-mono-num text-[9px]">
                          <span>{new Date(entry.timestamp).toLocaleTimeString('pl-PL')}</span>
                          <span>
                            {entry.durationMs} ms
                            {entry.undoStepCreated ? ' · +1 Undo' : ''}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </aside>
  );
};
