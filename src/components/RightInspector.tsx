import React, { useState } from 'react';
import {
  AlignCenterHorizontal,
  AlignCenterVertical,
  AlignEndHorizontal,
  AlignEndVertical,
  AlignStartHorizontal,
  AlignStartVertical,
  ArrowDown,
  ArrowUp,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Contrast,
  Copy,
  Crop,
  Eraser,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  FolderPlus,
  Image as ImageIcon,
  Lock,
  Paintbrush,
  RotateCcw,
  ScanFace,
  Scissors,
  Shapes,
  Square,
  SquareDashedBottom,
  Trash2,
  Type as TypeIcon,
  Ungroup,
  Unlock,
} from 'lucide-react';
import {
  AdjustmentMask,
  AdjustmentMaskSource,
  AdjustmentMaskValues,
  BackgroundSettings,
  BlendMode,
  DenoiseMode,
  EditorLayer,
  FaceLandmarks,
  FaceMaskPreviewLayer,
  FaceRetouchSettings,
  HistogramData,
  LayerGroup,
  LightroomSettings,
  MaskBrushSettings,
  RightTabId,
  StudioLight,
  ToneCurvePoint,
} from '../types/editor';
import { LIGHTROOM_PRESETS, RETOUCH_PRESETS, StudioLightPreset } from '../data/presets';
import { CachedDenoiseResult, DenoiseProgress } from '../engine/denoiseEngine';
import { getEffectiveFacePersons } from '../engine/faceMeshEngine';
import { AdjustmentMasksSection } from './AdjustmentMasksSection';
import { DenoiseSection } from './DenoiseSection';
import { HistogramView } from './HistogramView';
import { StudioRelightSection } from './StudioRelightSection';
import { StudioSlider } from './StudioSlider';
import { ToneCurveEditor } from './ToneCurveEditor';

interface RightInspectorProps {
  activeTab: RightTabId;
  onSelectTab: (tab: RightTabId) => void;
  histogram: HistogramData;
  cameraMeta: string;
  dimensionsLabel: string;
  lightroom: LightroomSettings;
  retouch: FaceRetouchSettings;
  landmarks: FaceLandmarks;
  showFaceGuides: boolean;
  layers: EditorLayer[];
  background: BackgroundSettings;
  selectedLayerId: string | null;
  maskBrush: MaskBrushSettings;
  isBusy: boolean;
  onUpdateBackground: (patch: Partial<BackgroundSettings>) => void;
  onDeleteBackgroundLayer: () => void;
  onEditBackgroundLayer: () => void;
  onUpdateLightroom: (patch: Partial<LightroomSettings>) => void;
  onUpdateHsl: (
    band: keyof LightroomSettings['hsl'],
    field: 'hue' | 'saturation' | 'luminance',
    value: number
  ) => void;
  onUpdateCurve: (channel: 'rgb' | 'r' | 'g' | 'b', pts: ToneCurvePoint[]) => void;
  onResetLightroom: () => void;
  onApplyLightroomPreset: (values: Partial<LightroomSettings>) => void;
  onUpdateRetouch: (patch: Partial<FaceRetouchSettings>) => void;
  onResetRetouch: () => void;
  onDetectFaceLocal: () => void;
  onToggleFaceGuides: () => void;
  onOpenYuNetModal: (mode: 'detect' | 'crop') => void;
  onSelectLayer: (id: string) => void;
  onUpdateLayer: (id: string, patch: Partial<EditorLayer>) => void;
  onMoveLayer: (id: string, direction: 'up' | 'down') => void;
  onReorderLayer: (fromId: string, toId: string) => void;
  onDuplicateLayer: (id: string) => void;
  onDeleteLayer: (id: string) => void;
  onOpenBiRefNetModal: () => void;
  onOpenGrabCutModal: () => void;
  onCenterSelectedLayer: () => void;
  onUpdateMaskBrush: (patch: Partial<MaskBrushSettings>) => void;
  onStartMaskEdit: (layerId: string, fillVisible?: boolean) => void;
  onInvertMask: (layerId: string) => void;
  onResetMask: (layerId: string, fillVisible: boolean) => void;
  onRemoveMask: (layerId: string) => void;
  onCommitHistory: () => void;
  denoiseProcessing: boolean;
  denoiseProgress: DenoiseProgress | null;
  denoiseError: string | null;
  denoiseCachedResult: CachedDenoiseResult | null;
  denoiseSourceImageEl: HTMLImageElement | null;
  beforeAfterEnabled: boolean;
  isZoom100: boolean;
  onChangeDenoiseMode: (mode: DenoiseMode) => void;
  onChangeDenoiseAmount: (amount: number) => void;
  onApplyDenoise: () => void;
  onResetDenoise: () => void;
  onCancelDenoise: () => void;
  onToggleBeforeAfter: () => void;
  onToggleZoom100: () => void;
  selectedLightId: string | null;
  hasSubjectMask: boolean;
  onSelectLight: (id: string | null) => void;
  onAddLight: () => void;
  onUpdateLight: (id: string, patch: Partial<StudioLight>) => void;
  onDeleteLight: (id: string) => void;
  onApplyLightPreset: (presetId: StudioLightPreset['id']) => void;
  // Adjustment Masks
  selectedAdjMaskId: string | null;
  activeAdjBrushMaskId: string | null;
  generatingAdjSource: AdjustmentMaskSource | null;
  onSelectAdjMask: (id: string | null) => void;
  onAddAdjMask: (source: AdjustmentMaskSource) => void;
  onUpdateAdjMask: (id: string, patch: Partial<AdjustmentMask>) => void;
  onUpdateAdjMaskValues: (id: string, patch: Partial<AdjustmentMaskValues>) => void;
  onDeleteAdjMask: (id: string) => void;
  onTogglePaintAdjMask: (id: string) => void;
  onResetAdjMaskValues: (id: string) => void;
  // Dense Face Mesh & Multi-face
  onUpdateLandmarks: (patch: Partial<FaceLandmarks>) => void;
  // Layer Grouping & Alignment
  layerGroups: LayerGroup[];
  onCreateLayerGroup: (layerIds: string[]) => void;
  onUngroupLayers: (groupId: string) => void;
  onToggleGroupCollapse: (groupId: string) => void;
  onToggleGroupVisible: (groupId: string) => void;
  onToggleGroupLock: (groupId: string) => void;
  onAlignLayer: (alignment: 'left' | 'center-h' | 'right' | 'top' | 'center-v' | 'bottom') => void;
}

const HSL_BANDS: Array<{
  key: keyof LightroomSettings['hsl'];
  label: string;
  swatch: string;
}> = [
  { key: 'red', label: 'Czerwony', swatch: '#EF4444' },
  { key: 'orange', label: 'Pomarańczowy', swatch: '#F97316' },
  { key: 'yellow', label: 'Żółty', swatch: '#EAB308' },
  { key: 'green', label: 'Zielony', swatch: '#22C55E' },
  { key: 'blue', label: 'Niebieski', swatch: '#3B82F6' },
  { key: 'purple', label: 'Fioletowy', swatch: '#A855F7' },
];

const LIPSTICK_SHADES = ['#C94B5C', '#B8334E', '#D96B52', '#A85B5B', '#D44874', '#9E2A2B'];
const BLUSH_SHADES = ['#E57A7A', '#E8927C', '#D96B8A', '#C98A7A'];

export const RightInspector: React.FC<RightInspectorProps> = ({
  activeTab,
  onSelectTab,
  histogram,
  cameraMeta,
  dimensionsLabel,
  lightroom,
  retouch,
  landmarks,
  showFaceGuides,
  layers,
  background,
  selectedLayerId,
  maskBrush,
  isBusy,
  onUpdateBackground,
  onDeleteBackgroundLayer,
  onEditBackgroundLayer,
  onUpdateLightroom,
  onUpdateHsl,
  onUpdateCurve,
  onResetLightroom,
  onApplyLightroomPreset,
  onUpdateRetouch,
  onResetRetouch,
  onDetectFaceLocal,
  onToggleFaceGuides,
  onOpenYuNetModal,
  onSelectLayer,
  onUpdateLayer,
  onMoveLayer,
  onReorderLayer,
  onDuplicateLayer,
  onDeleteLayer,
  onOpenBiRefNetModal,
  onOpenGrabCutModal,
  onCenterSelectedLayer,
  onUpdateMaskBrush,
  onStartMaskEdit,
  onInvertMask,
  onResetMask,
  onRemoveMask,
  onCommitHistory,
  denoiseProcessing,
  denoiseProgress,
  denoiseError,
  denoiseCachedResult,
  denoiseSourceImageEl,
  beforeAfterEnabled,
  isZoom100,
  onChangeDenoiseMode,
  onChangeDenoiseAmount,
  onApplyDenoise,
  onResetDenoise,
  onCancelDenoise,
  onToggleBeforeAfter,
  onToggleZoom100,
  selectedLightId,
  hasSubjectMask,
  onSelectLight,
  onAddLight,
  onUpdateLight,
  onDeleteLight,
  onApplyLightPreset,
  selectedAdjMaskId,
  activeAdjBrushMaskId,
  generatingAdjSource,
  onSelectAdjMask,
  onAddAdjMask,
  onUpdateAdjMask,
  onUpdateAdjMaskValues,
  onDeleteAdjMask,
  onTogglePaintAdjMask,
  onResetAdjMaskValues,
  onUpdateLandmarks,
  layerGroups,
  onCreateLayerGroup,
  onUngroupLayers,
  onToggleGroupCollapse,
  onToggleGroupVisible,
  onToggleGroupLock,
  onAlignLayer,
}) => {
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    wb: true,
    tone: true,
    adjMasks: false,
    relight: true,
    presence: true,
    color: true,
    curve: false,
    hsl: false,
    effects: true,
  });
  const [hslBand, setHslBand] = useState<keyof LightroomSettings['hsl']>('orange');
  const [retouchSubTab, setRetouchSubTab] = useState<'skin' | 'reshape' | 'eyes' | 'makeup'>('skin');
  const [dragLayerId, setDragLayerId] = useState<string | null>(null);
  const [checkedLayerIds, setCheckedLayerIds] = useState<string[]>([]);

  const toggleSec = (k: string) =>
    setOpenSections((prev) => ({ ...prev, [k]: !prev[k] }));

  const selectedLayer = layers.find((l) => l.id === selectedLayerId) ?? null;
  // Display top-most layer first in the Layers panel (standard Photoshop/Canva order)
  const layersTopFirst = [...layers].reverse();

  // Multi-face effective values (either global retouch or active face override merged on global)
  const facePersons = getEffectiveFacePersons(landmarks);
  const activeFaceId = landmarks.activeFaceId ?? 'all';
  const activeFacePerson =
    activeFaceId !== 'all'
      ? facePersons.find((f) => f.id === activeFaceId) ?? null
      : null;
  const effectiveRetouch: FaceRetouchSettings = activeFacePerson?.retouchOverrides
    ? { ...retouch, ...activeFacePerson.retouchOverrides }
    : retouch;

  const handleRetouchFieldChange = (patch: Partial<FaceRetouchSettings>) => {
    if (activeFacePerson && landmarks.faces && landmarks.faces.length > 0) {
      const nextFaces = landmarks.faces.map((f) =>
        f.id === activeFacePerson.id
          ? {
              ...f,
              retouchOverrides: { ...(f.retouchOverrides ?? {}), ...patch },
            }
          : f
      );
      onUpdateLandmarks({ faces: nextFaces });
    } else {
      onUpdateRetouch(patch);
    }
  };

  return (
    <aside className="w-[312px] bg-[#18181C] border-l border-[#26262C] flex flex-col shrink-0 overflow-hidden">
      {/* Right Inspector Tab Strip */}
      <div className="grid grid-cols-3 border-b border-[#26262C] bg-[#151518] shrink-0">
        {(
          [
            { id: 'develop', label: 'Lightroom' },
            { id: 'retouch', label: 'Twarz i cera' },
            { id: 'layers', label: `Warstwy (${layers.length})` },
          ] as const
        ).map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onSelectTab(tab.id)}
              className={`py-2.5 text-[11px] font-semibold transition-colors whitespace-nowrap border-b-2 cursor-pointer ${
                active
                  ? 'border-[#3B82F6] text-white bg-[#1A1A20]'
                  : 'border-transparent text-[#8E8E98] hover:text-[#E4E4E7]'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: ADOBE LIGHTROOM DEVELOP */}
      {activeTab === 'develop' && (
        <div className="flex-1 overflow-y-auto">
          <HistogramView
            data={histogram}
            cameraMeta={cameraMeta}
            dimensionsLabel={dimensionsLabel}
          />

          <div className="px-3.5 py-2 border-b border-[#26262C] flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-[#8E8E98]">
              Korekcja lokalna (niedestrukcyjna)
            </span>
            <button
              type="button"
              onClick={onResetLightroom}
              className="flex items-center gap-1 py-1 px-2.5 rounded bg-[#1B1B20] hover:bg-[#25252C] border border-[#2C2C34] text-[11px] text-[#A1A1AA] hover:text-white cursor-pointer"
              title="Resetuj wszystkie suwaki Lightroom"
            >
              <RotateCcw className="w-3 h-3" />
              Reset
            </button>
          </div>

          {/* Accordion: Balans Bieli */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('wb')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span>Balans bieli (WB)</span>
              {openSections.wb ? <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />}
            </button>
            {openSections.wb && (
              <div className="px-3.5 pb-3">
                <StudioSlider
                  label="Temperatura"
                  value={lightroom.temperature}
                  min={-100}
                  max={100}
                  trackGradient="linear-gradient(90deg, #2563EB 0%, #3F3F46 50%, #F59E0B 100%)"
                  onChange={(v) => onUpdateLightroom({ temperature: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Tinta"
                  value={lightroom.tint}
                  min={-100}
                  max={100}
                  trackGradient="linear-gradient(90deg, #16A34A 0%, #3F3F46 50%, #DB2777 100%)"
                  onChange={(v) => onUpdateLightroom({ tint: v })}
                  onCommit={onCommitHistory}
                />
              </div>
            )}
          </div>

          {/* Accordion: Ton (Light) */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('tone')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span>Ton (Światło)</span>
              {openSections.tone ? <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />}
            </button>
            {openSections.tone && (
              <div className="px-3.5 pb-3">
                <StudioSlider
                  label="Ekspozycja"
                  value={lightroom.exposure}
                  min={-3}
                  max={3}
                  step={0.05}
                  unit=" EV"
                  onChange={(v) => onUpdateLightroom({ exposure: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Kontrast"
                  value={lightroom.contrast}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ contrast: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Światła (Highlights)"
                  value={lightroom.highlights}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ highlights: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Cienie (Shadows)"
                  value={lightroom.shadows}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ shadows: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Biele (Whites)"
                  value={lightroom.whites}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ whites: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Czernie (Blacks)"
                  value={lightroom.blacks}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ blacks: v })}
                  onCommit={onCommitHistory}
                />
              </div>
            )}
          </div>

          {/* Accordion: Maski korekcyjne (Niezależne maski lokalne) */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('adjMasks')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <span>Maski korekcyjne</span>
                {(lightroom.adjustmentMasks?.length ?? 0) > 0 && (
                  <span className="font-mono-num text-[10px] px-1.5 py-0.5 rounded bg-[#2563EB]/20 text-[#93C5FD]">
                    {lightroom.adjustmentMasks?.filter((m) => m.enabled).length ?? 0}/
                    {lightroom.adjustmentMasks?.length ?? 0}
                  </span>
                )}
              </span>
              {openSections.adjMasks ? (
                <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />
              )}
            </button>
            {openSections.adjMasks && (
              <AdjustmentMasksSection
                masks={lightroom.adjustmentMasks ?? []}
                selectedMaskId={selectedAdjMaskId}
                activeBrushMaskId={activeAdjBrushMaskId}
                generatingSource={generatingAdjSource}
                onSelectMask={onSelectAdjMask}
                onAddMask={onAddAdjMask}
                onUpdateMask={onUpdateAdjMask}
                onUpdateMaskValues={onUpdateAdjMaskValues}
                onDeleteMask={onDeleteAdjMask}
                onTogglePaintMask={onTogglePaintAdjMask}
                onResetMaskValues={onResetAdjMaskValues}
                onCommitHistory={onCommitHistory}
              />
            )}
          </div>

          {/* Accordion: Oświetlenie studyjne (Relight) */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('relight')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span className="flex items-center gap-2">
                <span>Oświetlenie studyjne</span>
                {(lightroom.studioLights?.length ?? 0) > 0 && (
                  <span className="font-mono-num text-[10px] px-1.5 py-0.5 rounded bg-[#2563EB]/20 text-[#93C5FD]">
                    {lightroom.studioLights?.length ?? 0}/3
                  </span>
                )}
              </span>
              {openSections.relight ? (
                <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />
              )}
            </button>
            {openSections.relight && (
              <StudioRelightSection
                lights={lightroom.studioLights ?? []}
                selectedLightId={selectedLightId}
                hasSubjectMask={hasSubjectMask}
                onSelectLight={onSelectLight}
                onAddLight={onAddLight}
                onUpdateLight={onUpdateLight}
                onDeleteLight={onDeleteLight}
                onApplyPreset={onApplyLightPreset}
                onCommitHistory={onCommitHistory}
              />
            )}
          </div>

          {/* Accordion: Obecność (Presence) */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('presence')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span>Obecność i Kolor</span>
              {openSections.presence ? <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />}
            </button>
            {openSections.presence && (
              <div className="px-3.5 pb-3">
                <StudioSlider
                  label="Tekstura"
                  value={lightroom.texture}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ texture: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Przejrzystość (Clarity)"
                  value={lightroom.clarity}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ clarity: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Usuwanie zamglenia"
                  value={lightroom.dehaze}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ dehaze: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Jaskrawość (Vibrance)"
                  value={lightroom.vibrance}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ vibrance: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Nasycenie"
                  value={lightroom.saturation}
                  min={-100}
                  max={100}
                  trackGradient="linear-gradient(90deg, #52525B 0%, #3F3F46 50%, #F97316 100%)"
                  onChange={(v) => onUpdateLightroom({ saturation: v })}
                  onCommit={onCommitHistory}
                />
              </div>
            )}
          </div>

          {/* Accordion: Kolorystyka (Desaturacja & Czarno-białe) */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('color')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span>Kolorystyka</span>
              {openSections.color ? (
                <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />
              )}
            </button>
            {openSections.color && (
              <div className="px-3.5 pb-3 space-y-2.5">
                <StudioSlider
                  label="Desaturacja"
                  value={lightroom.desaturation ?? 0}
                  min={0}
                  max={100}
                  defaultValue={0}
                  unit="%"
                  trackGradient="linear-gradient(90deg, #F97316 0%, #71717A 100%)"
                  onChange={(v) =>
                    onUpdateLightroom({
                      desaturation: v,
                      ...(v < 100 && lightroom.blackAndWhite ? { blackAndWhite: false } : {}),
                    })
                  }
                  onCommit={onCommitHistory}
                />

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateLightroom({
                        vibrance: 0,
                        saturation: 0,
                        desaturation: 100,
                        blackAndWhite: true,
                      });
                      onCommitHistory();
                    }}
                    className={`flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded border text-[11px] font-semibold transition-colors cursor-pointer ${
                      lightroom.blackAndWhite
                        ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                        : 'bg-[#23232A] hover:bg-[#2C2C36] border-[#343440] text-[#ECECEF]'
                    }`}
                  >
                    <Contrast className="w-3.5 h-3.5" />
                    Konwertuj na czarno-białe
                  </button>

                  {lightroom.blackAndWhite && (
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateLightroom({
                          blackAndWhite: false,
                          desaturation: 0,
                        });
                        onCommitHistory();
                      }}
                      title="Wyłącz filtr czarno-biały i przywróć kolory"
                      className="py-2 px-2.5 rounded bg-[#1B1B22] hover:bg-[#262630] border border-[#2F2F3B] text-[11px] text-[#D4D4D8] hover:text-white cursor-pointer"
                    >
                      Kolor
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Accordion: Krzywa Tonalna */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('curve')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span>Krzywa tonalna</span>
              {openSections.curve ? <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />}
            </button>
            {openSections.curve && (
              <div className="px-3.5 pb-3">
                <ToneCurveEditor
                  curveRgb={lightroom.curveRgb}
                  curveR={lightroom.curveR}
                  curveG={lightroom.curveG}
                  curveB={lightroom.curveB}
                  onChange={onUpdateCurve}
                  onCommit={onCommitHistory}
                />
              </div>
            )}
          </div>

          {/* Accordion: HSL Mikser Kolorów */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('hsl')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span>HSL / Mikser kolorów</span>
              {openSections.hsl ? <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />}
            </button>
            {openSections.hsl && (
              <div className="px-3.5 pb-3 space-y-2">
                <div className="flex items-center justify-between gap-1 py-1">
                  {HSL_BANDS.map((band) => (
                    <button
                      key={band.key}
                      type="button"
                      onClick={() => setHslBand(band.key)}
                      title={band.label}
                      className={`w-8 h-6 rounded border transition-transform cursor-pointer ${
                        hslBand === band.key
                          ? 'border-white scale-105'
                          : 'border-[#2E2E36] opacity-75 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: band.swatch }}
                    />
                  ))}
                </div>
                <div className="text-[11px] text-[#9A9AA6]">
                  Pasmo: <span className="text-white font-medium">{HSL_BANDS.find((b) => b.key === hslBand)?.label}</span>
                </div>
                <StudioSlider
                  label="Odcień (Hue)"
                  value={lightroom.hsl[hslBand].hue}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateHsl(hslBand, 'hue', v)}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Nasycenie"
                  value={lightroom.hsl[hslBand].saturation}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateHsl(hslBand, 'saturation', v)}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Luminancja"
                  value={lightroom.hsl[hslBand].luminance}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateHsl(hslBand, 'luminance', v)}
                  onCommit={onCommitHistory}
                />
              </div>
            )}
          </div>

          {/* Accordion: Szczegóły i Efekty */}
          <div className="border-b border-[#26262C]">
            <button
              type="button"
              onClick={() => toggleSec('effects')}
              className="w-full px-3.5 py-2.5 flex items-center justify-between text-[12px] font-semibold text-[#E4E4E7] hover:bg-[#1E1E24] cursor-pointer"
            >
              <span>Szczegóły i Efekty</span>
              {openSections.effects ? <ChevronDown className="w-3.5 h-3.5 text-[#71717A]" /> : <ChevronRight className="w-3.5 h-3.5 text-[#71717A]" />}
            </button>
            {openSections.effects && (
              <div className="px-3.5 pb-3">
                <StudioSlider
                  label="Wyostrzanie"
                  value={lightroom.sharpening}
                  min={0}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ sharpening: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Redukcja szumu"
                  value={lightroom.noiseReduction}
                  min={0}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ noiseReduction: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Winieta"
                  value={lightroom.vignette}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ vignette: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Ziarno filmu"
                  value={lightroom.grain}
                  min={0}
                  max={100}
                  onChange={(v) => onUpdateLightroom({ grain: v })}
                  onCommit={onCommitHistory}
                />

                <DenoiseSection
                  mode={lightroom.denoiseMode ?? 'standard'}
                  amount={lightroom.denoiseAmount ?? 0}
                  isProcessing={denoiseProcessing}
                  progress={denoiseProgress}
                  errorMessage={denoiseError}
                  cachedResult={denoiseCachedResult}
                  sourceImageEl={denoiseSourceImageEl}
                  landmarks={landmarks}
                  beforeAfterEnabled={beforeAfterEnabled}
                  isZoom100={isZoom100}
                  onChangeMode={onChangeDenoiseMode}
                  onChangeAmount={onChangeDenoiseAmount}
                  onApply={onApplyDenoise}
                  onReset={onResetDenoise}
                  onCancel={onCancelDenoise}
                  onToggleBeforeAfter={onToggleBeforeAfter}
                  onToggleZoom100={onToggleZoom100}
                  onCommitHistory={onCommitHistory}
                />
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: MODUŁ TWARZ I CERA (WSZYSTKO DOTYCZĄCE TWARZY I CERY — 100% LOKALNIE) */}
      {activeTab === 'retouch' && (
        <div className="flex-1 overflow-y-auto px-3.5 py-3.5 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Twarz i cera</h3>
                <p className="text-[10px] text-[#8E8E98]">
                  Lokalna detekcja YuNet ONNX, retusz skóry, kształt, oczy, makijaż i tonacja cery
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  onUpdateRetouch({ enabled: !retouch.enabled });
                  onCommitHistory();
                }}
                className={`px-2.5 py-1 text-[11px] font-semibold rounded border cursor-pointer shrink-0 ${
                  retouch.enabled
                    ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                    : 'bg-[#141418] border-[#2C2C34] text-[#8E8E98]'
                }`}
              >
                {retouch.enabled ? 'Włączony' : 'Wyłączony'}
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={onDetectFaceLocal}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[11px] font-semibold text-white cursor-pointer"
              >
                <ScanFace className="w-3.5 h-3.5" />
                Wykryj twarz (ONNX)
              </button>
              <button
                type="button"
                onClick={onToggleFaceGuides}
                className={`px-2.5 py-2 rounded border text-[11px] font-medium cursor-pointer ${
                  showFaceGuides
                    ? 'bg-[#2563EB]/20 border-[#3B82F6] text-[#93C5FD]'
                    : 'bg-[#1D1D23] border-[#2D2D36] text-[#A1A1AA] hover:text-white'
                }`}
                title="Pokaż / kalibruj maskę twarzy na podglądzie"
              >
                Siatka
              </button>
              <button
                type="button"
                onClick={onResetRetouch}
                className="p-2 rounded bg-[#1D1D23] hover:bg-[#272730] border border-[#2D2D36] text-[#A1A1AA] hover:text-white cursor-pointer"
                title="Resetuj retusz twarzy i cery"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onOpenYuNetModal('crop')}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-[#162436] hover:bg-[#1D314A] border border-[#38BDF8]/40 text-[11px] font-medium text-[#E0F2FE] cursor-pointer"
              >
                <Crop className="w-3.5 h-3.5 text-[#38BDF8]" />
                Kadruj do twarzy
              </button>
              <button
                type="button"
                disabled={isBusy}
                onClick={() => onOpenYuNetModal('detect')}
                className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-[#1B1F2A] hover:bg-[#232938] border border-[#323B50] text-[11px] font-medium text-[#D4D4D8] cursor-pointer"
              >
                <ScanFace className="w-3.5 h-3.5 text-[#38BDF8]" />
                Detekcja YuNet
              </button>
            </div>

            {!landmarks.detected && (
              <div className="p-2.5 rounded bg-[#261F17] border border-[#4D3B23] text-[11px] text-[#FCD34D]">
                Nie wykryto twarzy na tym zdjęciu. Kliknij „Wykryj twarz (ONNX)” lub przełącz na portret.
              </div>
            )}

            {/* Multi-Face Selector & Dense Mesh + Anatomical Mask Preview */}
            {landmarks.detected && (
              <div className="p-2.5 rounded-md bg-[#121216] border border-[#262630] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[10.5px] font-semibold text-[#E4E4E7]">
                    Wykryte osoby ({facePersons.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateLandmarks({ showMesh: !(landmarks.showMesh ?? true) })
                    }
                    className={`px-2 py-0.5 rounded text-[10px] border cursor-pointer ${
                      (landmarks.showMesh ?? true)
                        ? 'bg-[#2563EB]/20 border-[#3B82F6] text-[#93C5FD]'
                        : 'bg-[#18181E] border-[#2C2C34] text-[#8E8E98]'
                    }`}
                  >
                    Siatka 76 pkt
                  </button>
                </div>

                {facePersons.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      onClick={() => onUpdateLandmarks({ activeFaceId: 'all' })}
                      className={`px-2 py-1 rounded text-[10px] font-medium border cursor-pointer ${
                        activeFaceId === 'all'
                          ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                          : 'bg-[#191920] border-[#2C2C36] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      Wszystkie ({facePersons.length})
                    </button>
                    {facePersons.map((fp) => {
                      const isSel = activeFaceId === fp.id;
                      return (
                        <div key={fp.id} className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => onUpdateLandmarks({ activeFaceId: fp.id })}
                            className={`px-2 py-1 rounded-l text-[10px] font-medium border cursor-pointer ${
                              isSel
                                ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                                : 'bg-[#191920] border-[#2C2C36] text-[#D4D4D8] hover:text-white'
                            } ${!fp.enabled ? 'opacity-45 line-through' : ''}`}
                          >
                            {fp.label}
                          </button>
                          {landmarks.faces && landmarks.faces.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextFaces = landmarks.faces!.map((x) =>
                                  x.id === fp.id ? { ...x, enabled: !x.enabled } : x
                                );
                                onUpdateLandmarks({ faces: nextFaces });
                                onCommitHistory();
                              }}
                              title={fp.enabled ? 'Wyłącz retusz tej osoby' : 'Włącz retusz tej osoby'}
                              className="px-1.5 py-1 rounded-r bg-[#191920] border border-l-0 border-[#2C2C36] text-[#9A9AA6] hover:text-white cursor-pointer"
                            >
                              {fp.enabled ? (
                                <Eye className="w-3 h-3 text-[#60A5FA]" />
                              ) : (
                                <EyeOff className="w-3 h-3" />
                              )}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                <div className="space-y-1 pt-1 border-t border-[#22222A]">
                  <div className="text-[10px] text-[#8E8E98]">Podgląd maski anatomicznej</div>
                  <div className="grid grid-cols-5 gap-1">
                    {(
                      [
                        { id: 'none', label: 'Brak' },
                        { id: 'skin', label: 'Skóra' },
                        { id: 'lips', label: 'Usta' },
                        { id: 'eyes', label: 'Oczy' },
                        { id: 'hair', label: 'Włosy' },
                      ] as Array<{ id: FaceMaskPreviewLayer; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => onUpdateLandmarks({ maskPreviewLayer: m.id })}
                        className={`py-1 rounded text-[10px] border cursor-pointer ${
                          (landmarks.maskPreviewLayer ?? 'none') === m.id
                            ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white'
                            : 'bg-[#17171D] border-[#2A2A34] text-[#9A9AA6] hover:text-white'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* CapCut One-Click Retouch Presets */}
          <div>
            <div className="text-[11px] text-[#8E8E98] mb-1.5">
              Presety retuszu {activeFacePerson ? `(${activeFacePerson.label})` : '(Twarz i cera)'}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {RETOUCH_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    handleRetouchFieldChange(p.values);
                    onCommitHistory();
                  }}
                  className="px-2.5 py-1 text-[11px] font-medium rounded bg-[#202027] hover:bg-[#2B2B35] border border-[#2E2E38] text-[#E4E4E7] transition-colors cursor-pointer"
                >
                  {p.name}
                </button>
              ))}
            </div>
          </div>

          {/* Category Sub-Tabs */}
          <div className="grid grid-cols-4 gap-1 p-1 bg-[#121215] rounded-md border border-[#26262C]">
            {(
              [
                { id: 'skin', label: 'Skóra' },
                { id: 'reshape', label: 'Kształt' },
                { id: 'eyes', label: 'Oczy' },
                { id: 'makeup', label: 'Makijaż' },
              ] as const
            ).map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setRetouchSubTab(st.id)}
                className={`py-1.5 text-[11px] font-medium rounded transition-colors cursor-pointer ${
                  retouchSubTab === st.id
                    ? 'bg-[#2A2A34] text-white'
                    : 'text-[#8E8E98] hover:text-[#D4D4D8]'
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          {/* Sub-tab: Skóra + Koloryt Cery */}
          {retouchSubTab === 'skin' && (
            <div className="space-y-3">
              <div className="space-y-0.5">
                <StudioSlider
                  label="Wygładzanie skóry"
                  value={effectiveRetouch.smooth}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ smooth: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Rozjaśnienie cery"
                  value={effectiveRetouch.brighten}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ brighten: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Wyrównanie kolorytu"
                  value={effectiveRetouch.evenTone}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ evenTone: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Redukcja cieni pod oczami"
                  value={effectiveRetouch.darkCircles}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ darkCircles: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Matowienie (Anty-błysk)"
                  value={effectiveRetouch.matte}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ matte: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Usuwanie niedoskonałości"
                  value={effectiveRetouch.blemish}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ blemish: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Blask włosów (Maska włosów)"
                  value={effectiveRetouch.hairShine ?? 0}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ hairShine: v })}
                  onCommit={onCommitHistory}
                />
              </div>

              <div className="border-t border-[#26262C] pt-3 space-y-1.5">
                <div className="text-[11px] font-semibold text-[#D4D4D8]">
                  Koloryt cery (Balans i HSL skóry)
                </div>
                <StudioSlider
                  label="Ocieplenie skóry (Temp)"
                  value={lightroom.temperature}
                  min={-100}
                  max={100}
                  trackGradient="linear-gradient(90deg, #2563EB 0%, #3F3F46 50%, #F59E0B 100%)"
                  onChange={(v) => onUpdateLightroom({ temperature: v })}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Odcień cery (HSL)"
                  value={lightroom.hsl.orange.hue}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateHsl('orange', 'hue', v)}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Nasycenie cery (HSL)"
                  value={lightroom.hsl.orange.saturation}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateHsl('orange', 'saturation', v)}
                  onCommit={onCommitHistory}
                />
                <StudioSlider
                  label="Jasność cery (HSL)"
                  value={lightroom.hsl.orange.luminance}
                  min={-100}
                  max={100}
                  onChange={(v) => onUpdateHsl('orange', 'luminance', v)}
                  onCommit={onCommitHistory}
                />

                <div className="pt-1">
                  <div className="text-[10.5px] text-[#8E8E98] mb-1.5">
                    Presety tonacji cery (Lightroom)
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {LIGHTROOM_PRESETS.filter((p) => p.group === 'face').map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => onApplyLightroomPreset(preset.values)}
                        className="px-2 py-1 text-[10.5px] rounded bg-[#1B1B22] hover:bg-[#252530] border border-[#2C2C36] text-[#D4D4D8] hover:text-white cursor-pointer"
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Sub-tab: Kształt Twarzy */}
          {retouchSubTab === 'reshape' && (
            <div className="space-y-0.5">
              <StudioSlider
                label="Wyszczuplanie twarzy"
                value={effectiveRetouch.slimFace}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ slimFace: v })}
                onCommit={onCommitHistory}
              />
              <StudioSlider
                label="V-Line (Podbródek)"
                value={effectiveRetouch.vLine}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ vLine: v })}
                onCommit={onCommitHistory}
              />
              <StudioSlider
                label="Powiększanie oczu"
                value={effectiveRetouch.eyeEnlarge}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ eyeEnlarge: v })}
                onCommit={onCommitHistory}
              />
              <StudioSlider
                label="Wyszczuplanie nosa"
                value={effectiveRetouch.noseSlim}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ noseSlim: v })}
                onCommit={onCommitHistory}
              />
              <StudioSlider
                label="Pełniejsze usta"
                value={effectiveRetouch.lipPlump}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ lipPlump: v })}
                onCommit={onCommitHistory}
              />
            </div>
          )}

          {/* Sub-tab: Oczy i Uśmiech */}
          {retouchSubTab === 'eyes' && (
            <div className="space-y-0.5">
              <StudioSlider
                label="Rozjaśnienie i blask oczu"
                value={effectiveRetouch.eyeBrighten}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ eyeBrighten: v })}
                onCommit={onCommitHistory}
              />
              <StudioSlider
                label="Wybielanie zębów"
                value={effectiveRetouch.teethWhiten}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ teethWhiten: v })}
                onCommit={onCommitHistory}
              />
              <StudioSlider
                label="Redukcja cieni pod oczami"
                value={effectiveRetouch.darkCircles}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ darkCircles: v })}
                onCommit={onCommitHistory}
              />
            </div>
          )}

          {/* Sub-tab: Makijaż CapCut */}
          {retouchSubTab === 'makeup' && (
            <div className="space-y-2.5">
              <div>
                <StudioSlider
                  label="Pomadka / Usta"
                  value={effectiveRetouch.lipstick}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ lipstick: v })}
                  onCommit={onCommitHistory}
                />
                <div className="flex items-center gap-1.5 mt-1">
                  {LIPSTICK_SHADES.map((shade) => (
                    <button
                      key={shade}
                      type="button"
                      onClick={() =>
                        handleRetouchFieldChange({
                          lipstickColor: shade,
                          lipstick: Math.max(25, effectiveRetouch.lipstick),
                        })
                      }
                      className={`w-6 h-6 rounded-full border cursor-pointer ${
                        effectiveRetouch.lipstickColor === shade ? 'border-white scale-110' : 'border-[#34343E]'
                      }`}
                      style={{ backgroundColor: shade }}
                    />
                  ))}
                </div>
              </div>

              <div>
                <StudioSlider
                  label="Róż na policzkach"
                  value={effectiveRetouch.blush}
                  min={0}
                  max={100}
                  onChange={(v) => handleRetouchFieldChange({ blush: v })}
                  onCommit={onCommitHistory}
                />
                <div className="flex items-center gap-1.5 mt-1">
                  {BLUSH_SHADES.map((shade) => (
                    <button
                      key={shade}
                      type="button"
                      onClick={() =>
                        handleRetouchFieldChange({
                          blushColor: shade,
                          blush: Math.max(22, effectiveRetouch.blush),
                        })
                      }
                      className={`w-6 h-6 rounded-full border cursor-pointer ${
                        effectiveRetouch.blushColor === shade ? 'border-white scale-110' : 'border-[#34343E]'
                      }`}
                      style={{ backgroundColor: shade }}
                    />
                  ))}
                </div>
              </div>

              <StudioSlider
                label="Konturowanie policzków"
                value={effectiveRetouch.contour}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ contour: v })}
                onCommit={onCommitHistory}
              />
              <StudioSlider
                label="Podkreślenie brwi"
                value={effectiveRetouch.brows}
                min={0}
                max={100}
                onChange={(v) => handleRetouchFieldChange({ brows: v })}
                onCommit={onCommitHistory}
              />
            </div>
          )}
        </div>
      )}

      {/* TAB 3: MODUŁ WARSTWY (KOLEJNOŚĆ, EDYCJA, MIESZANIE, MASKI) */}
      {activeTab === 'layers' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          <div className="p-3 border-b border-[#26262C] grid grid-cols-2 gap-1.5 shrink-0">
            <button
              type="button"
              disabled={isBusy}
              onClick={onOpenBiRefNetModal}
              className="flex items-center justify-center gap-1.5 py-2 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[11px] font-semibold text-white cursor-pointer"
              title="Usuń tło lokalnym modelem BiRefNet Lite"
            >
              <Eraser className="w-3.5 h-3.5" />
              Usuń tło
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={onOpenGrabCutModal}
              className="flex items-center justify-center gap-1.5 py-2 px-2 rounded bg-[#1D2430] hover:bg-[#253042] border border-[#38BDF8]/40 disabled:opacity-50 text-[11px] font-medium text-[#E0F2FE] cursor-pointer"
              title="Lokalne wycinanie OpenCV GrabCut bez AI"
            >
              <Scissors className="w-3.5 h-3.5 text-[#38BDF8]" />
              GrabCut
            </button>
          </div>

          {/* Layer Alignment & Grouping Action Bar */}
          <div className="px-2.5 py-2 border-b border-[#26262C] bg-[#141418] space-y-1.5 shrink-0">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[10px] text-[#8E8E98]">Wyrównaj warstwę:</span>
              <div className="flex items-center gap-0.5">
                {(
                  [
                    { id: 'left', title: 'Wyrównaj do lewej', icon: <AlignStartHorizontal className="w-3.5 h-3.5" /> },
                    { id: 'center-h', title: 'Wyśrodkuj poziomo', icon: <AlignCenterHorizontal className="w-3.5 h-3.5" /> },
                    { id: 'right', title: 'Wyrównaj do prawej', icon: <AlignEndHorizontal className="w-3.5 h-3.5" /> },
                    { id: 'top', title: 'Wyrównaj do góry', icon: <AlignStartVertical className="w-3.5 h-3.5" /> },
                    { id: 'center-v', title: 'Wyśrodkuj pionowo', icon: <AlignCenterVertical className="w-3.5 h-3.5" /> },
                    { id: 'bottom', title: 'Wyrównaj do dołu', icon: <AlignEndVertical className="w-3.5 h-3.5" /> },
                  ] as const
                ).map((a) => (
                  <button
                    key={a.id}
                    type="button"
                    disabled={!selectedLayer}
                    onClick={() => onAlignLayer(a.id)}
                    title={a.title}
                    className="p-1 rounded bg-[#1D1D24] hover:bg-[#272732] border border-[#2C2C36] text-[#D4D4D8] hover:text-white disabled:opacity-35 cursor-pointer"
                  >
                    {a.icon}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-1.5">
              <button
                type="button"
                disabled={checkedLayerIds.length < 2}
                onClick={() => {
                  onCreateLayerGroup(checkedLayerIds);
                  setCheckedLayerIds([]);
                }}
                className="flex-1 flex items-center justify-center gap-1 py-1 px-2 rounded bg-[#1D2536] hover:bg-[#26324A] border border-[#3B82F6]/40 disabled:opacity-35 text-[10px] font-medium text-[#93C5FD] cursor-pointer"
              >
                <FolderPlus className="w-3 h-3" />
                Grupuj zaznaczone ({checkedLayerIds.length})
              </button>
              {checkedLayerIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setCheckedLayerIds([])}
                  className="px-2 py-1 rounded bg-[#1C1C22] border border-[#2E2E38] text-[10px] text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Odznacz
                </button>
              )}
            </div>
          </div>

          {/* Layer Stack List (Top -> Bottom z-order) */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {(() => {
              const renderedGroupHeaders = new Set<string>();
              return layersTopFirst.map((layer, visualIdx) => {
                const isSelected = layer.id === selectedLayerId;
                const isTop = visualIdx === 0;
                const isBottom = visualIdx === layersTopFirst.length - 1;
                const isChecked = checkedLayerIds.includes(layer.id);
                const group = layer.groupId
                  ? layerGroups.find((g) => g.id === layer.groupId) ?? null
                  : null;
                const showGroupHeader = group && !renderedGroupHeaders.has(group.id);
                if (group) renderedGroupHeaders.add(group.id);

                if (group && group.collapsed && !showGroupHeader) {
                  return null;
                }

                return (
                  <React.Fragment key={layer.id}>
                    {showGroupHeader && group && (
                      <div className="flex items-center justify-between gap-1.5 px-2 py-1.5 rounded-md bg-[#161B26] border border-[#2B374D] text-[#E0F2FE]">
                        <button
                          type="button"
                          onClick={() => onToggleGroupCollapse(group.id)}
                          className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer"
                        >
                          {group.collapsed ? (
                            <Folder className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                          ) : (
                            <FolderOpen className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                          )}
                          <span className="text-[11px] font-semibold truncate">{group.name}</span>
                        </button>
                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onToggleGroupVisible(group.id)}
                            title={group.visible ? 'Ukryj grupę' : 'Pokaż grupę'}
                            className="p-1 text-[#93C5FD] hover:text-white cursor-pointer"
                          >
                            {group.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => onToggleGroupLock(group.id)}
                            title={group.locked ? 'Odblokuj grupę' : 'Zablokuj grupę'}
                            className="p-1 text-[#93C5FD] hover:text-white cursor-pointer"
                          >
                            {group.locked ? <Lock className="w-3 h-3 text-[#F59E0B]" /> : <Unlock className="w-3 h-3" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => onUngroupLayers(group.id)}
                            title="Rozgrupuj warstwy"
                            className="p-1 text-[#93C5FD] hover:text-red-300 cursor-pointer"
                          >
                            <Ungroup className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    )}

                    {(!group || !group.collapsed) && (
                      <div
                        draggable
                        onDragStart={() => setDragLayerId(layer.id)}
                        onDragOver={(e) => e.preventDefault()}
                        onDrop={() => {
                          if (dragLayerId && dragLayerId !== layer.id) {
                            onReorderLayer(dragLayerId, layer.id);
                          }
                          setDragLayerId(null);
                        }}
                        onClick={() => onSelectLayer(layer.id)}
                        className={`group flex items-center gap-1.5 px-2 py-2 rounded-md border transition-colors cursor-pointer ${
                          group ? 'ml-3' : ''
                        } ${
                          isSelected
                            ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                            : 'bg-[#1D1D23] border-[#282830] text-[#D4D4D8] hover:bg-[#23232B]'
                        } ${!layer.visible ? 'opacity-50' : ''}`}
                      >
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCheckedLayerIds((prev) =>
                              prev.includes(layer.id)
                                ? prev.filter((x) => x !== layer.id)
                                : [...prev, layer.id]
                            );
                          }}
                          title="Zaznacz do grupowania"
                          className="p-0.5 text-[#71717A] hover:text-white shrink-0 cursor-pointer"
                        >
                          {isChecked ? (
                            <CheckSquare className="w-3.5 h-3.5 text-[#60A5FA]" />
                          ) : (
                            <Square className="w-3.5 h-3.5" />
                          )}
                        </button>

                        <div className="w-6 h-6 rounded bg-[#131317] border border-[#2C2C34] flex items-center justify-center shrink-0">
                          {layer.type === 'photo' && <ImageIcon className="w-3.5 h-3.5 text-[#60A5FA]" />}
                          {layer.type === 'text' && <TypeIcon className="w-3.5 h-3.5 text-[#FACC15]" />}
                          {layer.type === 'element' && <Shapes className="w-3.5 h-3.5 text-[#34D399]" />}
                        </div>

                        {layer.type === 'photo' && layer.maskSrc && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (maskBrush.active && maskBrush.layerId === layer.id) {
                                onUpdateMaskBrush({ active: false });
                              } else {
                                onStartMaskEdit(layer.id, true);
                              }
                            }}
                            title={
                              maskBrush.active && maskBrush.layerId === layer.id
                                ? 'Zakończ malowanie maski'
                                : 'Maluj maskę warstwy pędzlem'
                            }
                            className={`w-6 h-6 rounded border overflow-hidden shrink-0 cursor-pointer relative bg-[#111114] ${
                              maskBrush.active && maskBrush.layerId === layer.id
                                ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]'
                                : 'border-[#383846] hover:border-[#60A5FA]'
                            } ${layer.maskEnabled === false ? 'opacity-40' : ''}`}
                          >
                            <img
                              src={layer.maskSrc}
                              alt="Maska"
                              className="w-full h-full object-cover"
                            />
                          </button>
                        )}

                        <div className="flex-1 min-w-0">
                          <div className="text-[12px] font-medium truncate">{layer.name}</div>
                          <div className="font-mono-num text-[10px] text-[#71717A]">
                            {Math.round(layer.width)}×{Math.round(layer.height)} · {layer.opacity}%
                            {layer.type === 'photo' && layer.maskSrc ? ' · Maska' : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            disabled={isTop}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMoveLayer(layer.id, 'up');
                            }}
                            className="p-1 text-[#8E8E98] hover:text-white disabled:opacity-25 cursor-pointer"
                            title="Przesuń warstwę wyżej"
                          >
                            <ArrowUp className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={isBottom}
                            onClick={(e) => {
                              e.stopPropagation();
                              onMoveLayer(layer.id, 'down');
                            }}
                            className="p-1 text-[#8E8E98] hover:text-white disabled:opacity-25 cursor-pointer"
                            title="Przesuń warstwę niżej"
                          >
                            <ArrowDown className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateLayer(layer.id, { visible: !layer.visible });
                              onCommitHistory();
                            }}
                            className="p-1 text-[#8E8E98] hover:text-white cursor-pointer"
                            title={layer.visible ? 'Ukryj warstwę' : 'Pokaż warstwę'}
                          >
                            {layer.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onUpdateLayer(layer.id, { locked: !layer.locked });
                            }}
                            className="p-1 text-[#8E8E98] hover:text-white cursor-pointer"
                            title={layer.locked ? 'Odblokuj' : 'Zablokuj'}
                          >
                            {layer.locked ? <Lock className="w-3 h-3 text-[#F59E0B]" /> : <Unlock className="w-3 h-3" />}
                          </button>
                        </div>
                      </div>
                    )}
                  </React.Fragment>
                );
              });
            })()}

            {/* Editable & Deletable "Warstwa Tło" (Color / Gradient / Background Image) */}
            {(background.mode === 'solid' ||
              background.mode === 'gradient' ||
              background.mode === 'image') && (
              <div
                onClick={onEditBackgroundLayer}
                className={`flex items-center gap-2 px-2.5 py-2 rounded-md bg-[#1D1D23] border border-[#2D2D38] hover:border-[#3B82F6]/60 text-[#E4E4E7] transition-colors cursor-pointer ${
                  background.visible === false ? 'opacity-50' : ''
                }`}
                title="Kliknij, aby edytować Warstwę Tło w panelu Tło"
              >
                {background.mode === 'solid' && (
                  <div
                    className="w-6 h-6 rounded border border-[#383846] shrink-0"
                    style={{ backgroundColor: background.solidColor }}
                  />
                )}
                {background.mode === 'gradient' && (
                  <div
                    className="w-6 h-6 rounded border border-[#383846] shrink-0"
                    style={{
                      background:
                        background.gradientType === 'radial'
                          ? `radial-gradient(circle, ${background.gradientStops.join(', ')})`
                          : `linear-gradient(${background.gradientAngle}deg, ${background.gradientStops.join(', ')})`,
                    }}
                  />
                )}
                {background.mode === 'image' && (
                  <div className="w-6 h-6 rounded border border-[#383846] overflow-hidden shrink-0 bg-[#121215] flex items-center justify-center">
                    {background.imageSrc ? (
                      <img
                        src={background.imageSrc}
                        alt="Tło"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <ImageIcon className="w-3.5 h-3.5 text-[#60A5FA]" />
                    )}
                  </div>
                )}

                <div className="flex-1 min-w-0">
                  <div className="text-[12px] font-medium truncate">Warstwa Tło</div>
                  <div className="font-mono-num text-[10px] text-[#8E8E98] truncate">
                    {background.mode === 'solid'
                      ? `Kolor · ${background.solidColor.toUpperCase()}`
                      : background.mode === 'gradient'
                      ? `Gradient · ${background.gradientType === 'radial' ? 'Radialny' : `${background.gradientAngle}°`}`
                      : `Obraz${background.imageName ? ` · ${background.imageName}` : ''}`}
                    {background.visible === false ? ' · Ukryta' : ''}
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateBackground({ visible: background.visible === false });
                      onCommitHistory();
                    }}
                    className="p-1 text-[#8E8E98] hover:text-white cursor-pointer"
                    title={background.visible === false ? 'Pokaż Warstwę Tło' : 'Ukryj Warstwę Tło'}
                  >
                    {background.visible === false ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteBackgroundLayer();
                    }}
                    className="p-1 text-[#8E8E98] hover:text-red-400 cursor-pointer"
                    title="Usuń Warstwę Tło (odsłoń Canvas)"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* Non-deletable Base Canvas (Transparency Checkerboard) */}
            <div className="flex items-center gap-2 px-2.5 py-2 rounded-md bg-[#141418] border border-[#23232A] text-[#8E8E98]">
              <div className="w-6 h-6 rounded checkerboard-bg border border-[#303038] shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-[11px] font-medium text-[#D4D4D8] truncate">
                  Canvas (Szachownica)
                </div>
                <div className="text-[9px] text-[#71717A] truncate">
                  Płótno bazowe · Nieusuwalne
                </div>
              </div>
              <span title="Nieusuwalne płótno bazowe" className="shrink-0">
                <Lock className="w-3 h-3 opacity-50" />
              </span>
            </div>
          </div>

          {/* Selected Layer Properties Footer */}
          {selectedLayer && (
            <div className="p-3.5 border-t border-[#26262C] bg-[#151519] space-y-2.5 shrink-0 max-h-[60%] overflow-y-auto">
              <div className="flex items-center justify-between gap-2">
                <input
                  type="text"
                  value={selectedLayer.name}
                  onChange={(e) => onUpdateLayer(selectedLayer.id, { name: e.target.value })}
                  className="flex-1 min-w-0 px-2 py-1 text-[12px] font-medium bg-[#101013] border border-[#2B2B33] rounded text-white"
                />
                <button
                  type="button"
                  onClick={() => onDuplicateLayer(selectedLayer.id)}
                  className="p-1.5 rounded bg-[#202028] hover:bg-[#2B2B36] text-[#D4D4D8] cursor-pointer"
                  title="Duplikuj warstwę"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteLayer(selectedLayer.id)}
                  disabled={layers.length <= 1}
                  className="p-1.5 rounded bg-[#202028] hover:bg-red-950/70 text-[#D4D4D8] hover:text-red-400 disabled:opacity-30 cursor-pointer"
                  title="Usuń warstwę"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>

              {/* Photo Layer Mask ("Maska warstwy") Panel */}
              {selectedLayer.type === 'photo' && (
                <div className="p-2.5 rounded-md bg-[#111115] border border-[#282832] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-[#E4E4E7] flex items-center gap-1.5">
                      <SquareDashedBottom className="w-3.5 h-3.5 text-[#38BDF8]" />
                      Maska warstwy (Pędzel)
                    </span>
                    {selectedLayer.maskSrc && (
                      <button
                        type="button"
                        onClick={() => {
                          onUpdateLayer(selectedLayer.id, {
                            maskEnabled: selectedLayer.maskEnabled === false ? true : false,
                          });
                          onCommitHistory();
                        }}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium border cursor-pointer ${
                          selectedLayer.maskEnabled !== false
                            ? 'bg-[#2563EB]/20 border-[#3B82F6] text-[#93C5FD]'
                            : 'bg-[#1A1A20] border-[#2E2E38] text-[#8E8E98]'
                        }`}
                      >
                        {selectedLayer.maskEnabled !== false ? 'Aktywna' : 'Wyłączona'}
                      </button>
                    )}
                  </div>

                  {!selectedLayer.maskSrc ? (
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => onStartMaskEdit(selectedLayer.id, true)}
                        className="flex items-center justify-center gap-1.5 py-1.5 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[11px] font-semibold text-white cursor-pointer"
                      >
                        <Paintbrush className="w-3.5 h-3.5" />
                        Dodaj maskę
                      </button>
                      <button
                        type="button"
                        onClick={() => onStartMaskEdit(selectedLayer.id, false)}
                        className="flex items-center justify-center gap-1 py-1.5 px-2 rounded bg-[#1B1B22] hover:bg-[#252530] border border-[#2E2E38] text-[11px] text-[#D4D4D8] cursor-pointer"
                        title="Ukryj całe zdjęcie i odkrywaj fragmenty pędzlem"
                      >
                        Ukryj wszystko
                      </button>
                    </div>
                  ) : (
                    <>
                      {(() => {
                        const isPaintingThis =
                          maskBrush.active && maskBrush.layerId === selectedLayer.id;
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              if (isPaintingThis) {
                                onUpdateMaskBrush({ active: false });
                              } else {
                                onStartMaskEdit(selectedLayer.id, true);
                              }
                            }}
                            className={`w-full flex items-center justify-center gap-1.5 py-1.5 px-2 rounded text-[11px] font-semibold border transition-colors cursor-pointer ${
                              isPaintingThis
                                ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                                : 'bg-[#1D1D25] hover:bg-[#262632] border-[#343442] text-[#ECECEF]'
                            }`}
                          >
                            <Paintbrush className="w-3.5 h-3.5" />
                            {isPaintingThis ? 'Zakończ malowanie (Esc)' : 'Maluj maskę na płótnie'}
                          </button>
                        );
                      })()}

                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            onUpdateMaskBrush({ mode: 'hide' });
                            if (!maskBrush.active || maskBrush.layerId !== selectedLayer.id) {
                              onStartMaskEdit(selectedLayer.id, true);
                            }
                          }}
                          className={`py-1.5 px-2 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                            maskBrush.mode === 'hide'
                              ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#FCA5A5]'
                              : 'bg-[#18181E] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                          }`}
                        >
                          Ukryj (Czarny)
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            onUpdateMaskBrush({ mode: 'reveal' });
                            if (!maskBrush.active || maskBrush.layerId !== selectedLayer.id) {
                              onStartMaskEdit(selectedLayer.id, true);
                            }
                          }}
                          className={`py-1.5 px-2 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                            maskBrush.mode === 'reveal'
                              ? 'bg-[#10B981]/20 border-[#10B981] text-[#6EE7B7]'
                              : 'bg-[#18181E] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                          }`}
                        >
                          Odkryj (Biały)
                        </button>
                      </div>

                      <StudioSlider
                        label="Rozmiar pędzla"
                        value={maskBrush.size}
                        min={8}
                        max={300}
                        defaultValue={48}
                        unit="px"
                        onChange={(v) => onUpdateMaskBrush({ size: Math.round(v) })}
                      />

                      <StudioSlider
                        label="Twardość krawędzi"
                        value={maskBrush.hardness}
                        min={0}
                        max={100}
                        defaultValue={65}
                        unit="%"
                        onChange={(v) => onUpdateMaskBrush({ hardness: Math.round(v) })}
                      />

                      <StudioSlider
                        label="Krycie pędzla"
                        value={maskBrush.opacity}
                        min={10}
                        max={100}
                        defaultValue={100}
                        unit="%"
                        onChange={(v) => onUpdateMaskBrush({ opacity: Math.round(v) })}
                      />

                      <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                        <button
                          type="button"
                          onClick={() => onUpdateMaskBrush({ showOverlay: !maskBrush.showOverlay })}
                          className={`flex items-center justify-center gap-1 py-1 px-1.5 rounded border text-[10.5px] cursor-pointer ${
                            maskBrush.showOverlay
                              ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#FCA5A5]'
                              : 'bg-[#18181E] border-[#2B2B34] text-[#A1A1AA] hover:text-white'
                          }`}
                          title="Pokaż ukryty obszar maski na czerwono"
                        >
                          <Eye className="w-3 h-3" />
                          Podgląd maski
                        </button>
                        <button
                          type="button"
                          onClick={() => onInvertMask(selectedLayer.id)}
                          className="flex items-center justify-center gap-1 py-1 px-1.5 rounded bg-[#18181E] hover:bg-[#23232C] border border-[#2B2B34] text-[10.5px] text-[#D4D4D8] cursor-pointer"
                        >
                          <Contrast className="w-3 h-3" />
                          Odwróć
                        </button>
                      </div>

                      <div className="grid grid-cols-3 gap-1">
                        <button
                          type="button"
                          onClick={() => onResetMask(selectedLayer.id, true)}
                          className="py-1 px-1 rounded bg-[#18181E] hover:bg-[#23232C] border border-[#2B2B34] text-[10px] text-[#A1A1AA] hover:text-white cursor-pointer"
                        >
                          Odkryj całość
                        </button>
                        <button
                          type="button"
                          onClick={() => onResetMask(selectedLayer.id, false)}
                          className="py-1 px-1 rounded bg-[#18181E] hover:bg-[#23232C] border border-[#2B2B34] text-[10px] text-[#A1A1AA] hover:text-white cursor-pointer"
                        >
                          Ukryj całość
                        </button>
                        <button
                          type="button"
                          onClick={() => onRemoveMask(selectedLayer.id)}
                          className="py-1 px-1 rounded bg-[#18181E] hover:bg-red-950/70 border border-[#2B2B34] hover:border-red-800/70 text-[10px] text-[#A1A1AA] hover:text-red-300 cursor-pointer"
                        >
                          Usuń maskę
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-[#A1A1AA]">Tryb mieszania</span>
                <select
                  value={selectedLayer.blendMode}
                  onChange={(e) => {
                    onUpdateLayer(selectedLayer.id, { blendMode: e.target.value as BlendMode });
                    onCommitHistory();
                  }}
                  className="px-2 py-1 text-[11px] bg-[#101013] border border-[#2C2C34] rounded text-white"
                >
                  <option value="source-over">Normalny</option>
                  <option value="multiply">Mnożenie</option>
                  <option value="screen">Ekran</option>
                  <option value="overlay">Nakładka</option>
                  <option value="soft-light">Łagodne światło</option>
                </select>
              </div>

              <StudioSlider
                label="Krycie warstwy"
                value={selectedLayer.opacity}
                min={0}
                max={100}
                defaultValue={100}
                unit="%"
                onChange={(v) => onUpdateLayer(selectedLayer.id, { opacity: v })}
                onCommit={onCommitHistory}
              />

              <StudioSlider
                label="Obrót"
                value={selectedLayer.rotation}
                min={-180}
                max={180}
                defaultValue={0}
                unit="°"
                onChange={(v) => onUpdateLayer(selectedLayer.id, { rotation: v })}
                onCommit={onCommitHistory}
              />

              <button
                type="button"
                onClick={onCenterSelectedLayer}
                className="w-full py-1.5 text-[11px] font-medium text-[#D4D4D8] bg-[#202028] hover:bg-[#2A2A34] border border-[#2F2F39] rounded cursor-pointer"
              >
                Wyśrodkuj na płótnie
              </button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
};
