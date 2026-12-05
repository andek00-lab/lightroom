import React, { useEffect, useRef, useState } from 'react';
import {
  Columns2,
  Compass,
  Contrast,
  Copy,
  Crop,
  Eraser,
  Eye,
  Loader2,
  Maximize2,
  Paintbrush,
  Pipette,
  Redo2,
  RotateCw,
  Sparkles,
  SplitSquareHorizontal,
  SquareDashedBottom,
  Sun,
  Sunrise,
  Trash2,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  AdjustmentBrushSettings,
  AdjustmentMask,
  BackgroundSettings,
  BeforeAfterState,
  CanvasGuide,
  CanvasTemplate,
  ColorHintPin,
  EditorLayer,
  FaceLandmarks,
  MaskBrushSettings,
  PhotoLayer,
  RestorationToolMode,
  StudioLight,
  TextLayer,
} from '../types/editor';
import { CANVAS_TEMPLATES } from '../data/presets';
import { renderCompositionToCanvas } from '../engine/canvasRenderer';
import { BgRemovalProgress } from '../engine/backgroundRemoval';
import { getMaskDimensions, stampMaskBrushStroke } from '../engine/layerMask';
import { stampAdjustmentBrushStroke } from '../engine/adjustmentMasks';
import { getEffectiveFacePersons } from '../engine/faceMeshEngine';

interface InteractiveCanvasProps {
  canvasWidth: number;
  canvasHeight: number;
  template: CanvasTemplate;
  background: BackgroundSettings;
  bgImageEl?: HTMLImageElement | null;
  layers: EditorLayer[];
  selectedLayerId: string | null;
  processedPhotoMap: Map<string, HTMLCanvasElement>;
  photoMaskMap: Map<string, CanvasImageSource>;
  photoOverlayLayer?: { layerId: string; canvas: HTMLCanvasElement } | null;
  originalImageEl: HTMLImageElement | null;
  beforeAfter: BeforeAfterState;
  showSafeZones: boolean;
  showFaceGuides: boolean;
  snapToCenter?: boolean;
  eyedropperActive?: boolean;
  maskBrush: MaskBrushSettings;
  landmarks: FaceLandmarks;
  canUndo: boolean;
  canRedo: boolean;
  isBusy: boolean;
  busyProgress: BgRemovalProgress | null;
  onSelectLayer: (id: string | null) => void;
  onUpdateLayer: (id: string, patch: Partial<EditorLayer>) => void;
  onUpdateLayersBatch?: (updates: Array<{ id: string; patch: Partial<EditorLayer> }>) => void;
  onUpdateLandmarks: (patch: Partial<FaceLandmarks>) => void;
  onCommitHistory: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onOpenBiRefNetModal: () => void;
  onUpdateBeforeAfter: (patch: Partial<BeforeAfterState>) => void;
  onRenderedCanvas: (canvas: HTMLCanvasElement) => void;
  onDropImageFile: (file: File) => void;
  onSelectTemplate: (tpl: CanvasTemplate) => void;
  onPickColor?: (hex: string) => void;
  onCancelEyedropper?: () => void;
  onDuplicateLayer?: (id: string) => void;
  onDeleteLayer?: (id: string) => void;
  onUpdateMaskBrush: (patch: Partial<MaskBrushSettings>) => void;
  onStartMaskEdit: (layerId: string, fillVisible?: boolean) => void;
  onInvertMask: (layerId: string) => void;
  requestedZoom?: { mode: 'fit' | number; tick: number } | null;
  onZoomModeChange?: (mode: 'fit' | number) => void;
  studioLights?: StudioLight[];
  selectedLightId?: string | null;
  onSelectLight?: (id: string | null) => void;
  onUpdateLight?: (id: string, patch: Partial<StudioLight>) => void;
  onLightDragStateChange?: (dragging: boolean) => void;
  // Adjustment Masks
  adjustmentMasks?: AdjustmentMask[];
  selectedAdjMaskId?: string | null;
  adjustmentBrush?: AdjustmentBrushSettings;
  onUpdateAdjMask?: (id: string, patch: Partial<AdjustmentMask>) => void;
  onUpdateAdjBrush?: (patch: Partial<AdjustmentBrushSettings>) => void;
  // Restoration interactive tools
  activeLeftModule?: string;
  restorationToolMode?: RestorationToolMode;
  restorationBrushActive?: boolean;
  restorationBrushSize?: number;
  restorationMaskSrc?: string | null;
  onCommitRepairMask?: (dataUrl: string) => void;
  colorPins?: ColorHintPin[];
  onAddColorPin?: (nx: number, ny: number) => void;
  onMoveColorPin?: (id: string, nx: number, ny: number) => void;
  // Guides
  guides?: CanvasGuide[];
  showGuides?: boolean;
  onUpdateGuide?: (id: string, position: number) => void;
}

type HandleType = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'rotate';

export const InteractiveCanvas: React.FC<InteractiveCanvasProps> = ({
  canvasWidth,
  canvasHeight,
  template,
  background,
  bgImageEl,
  layers,
  selectedLayerId,
  processedPhotoMap,
  photoMaskMap,
  photoOverlayLayer = null,
  originalImageEl,
  beforeAfter,
  showSafeZones,
  showFaceGuides,
  snapToCenter = true,
  eyedropperActive = false,
  maskBrush,
  landmarks,
  canUndo,
  canRedo,
  isBusy,
  busyProgress,
  onSelectLayer,
  onUpdateLayer,
  onUpdateLayersBatch,
  onUpdateLandmarks,
  onCommitHistory,
  onUndo,
  onRedo,
  onOpenBiRefNetModal,
  onUpdateBeforeAfter,
  onRenderedCanvas,
  onDropImageFile,
  onSelectTemplate,
  onPickColor,
  onCancelEyedropper,
  onDuplicateLayer,
  onDeleteLayer,
  onUpdateMaskBrush,
  onStartMaskEdit,
  onInvertMask,
  requestedZoom,
  onZoomModeChange,
  studioLights = [],
  selectedLightId = null,
  onSelectLight,
  onUpdateLight,
  onLightDragStateChange,
  adjustmentMasks = [],
  selectedAdjMaskId = null,
  adjustmentBrush,
  onUpdateAdjMask,
  onUpdateAdjBrush,
  activeLeftModule,
  restorationToolMode,
  restorationBrushActive = false,
  restorationBrushSize = 24,
  restorationMaskSrc = null,
  onCommitRepairMask,
  colorPins = [],
  onAddColorPin,
  onMoveColorPin,
  guides = [],
  showGuides = true,
  onUpdateGuide,
}) => {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const afterCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const beforeCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const liveMaskRef = useRef<{
    layerId: string;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    layerW: number;
    layerH: number;
    lastNorm: { u: number; v: number };
  } | null>(null);
  const liveExtraBrushRef = useRef<{
    target: 'adj' | 'repair';
    maskId?: string;
    layerId: string;
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    layerW: number;
    layerH: number;
    lastNorm: { u: number; v: number };
  } | null>(null);

  const [viewportSize, setViewportSize] = useState({ w: 800, h: 600 });
  const [zoomMode, setZoomMode] = useState<'fit' | number>('fit');
  const [snapGuideX, setSnapGuideX] = useState(false);
  const [snapGuideY, setSnapGuideY] = useState(false);
  const [isRotatingLayer, setIsRotatingLayer] = useState(false);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isHoldingOriginal, setIsHoldingOriginal] = useState(false);
  const [showSmartCropPopover, setShowSmartCropPopover] = useState(false);
  const [zoomHudVisible, setZoomHudVisible] = useState(false);
  const [fontReadyTick, setFontReadyTick] = useState(0);
  const [brushCursor, setBrushCursor] = useState<{ clientX: number; clientY: number } | null>(null);
  const [hoverSample, setHoverSample] = useState<{
    clientX: number;
    clientY: number;
    hex: string;
    r: number;
    g: number;
    b: number;
  } | null>(null);
  const zoomHudTimerRef = useRef<number | null>(null);

  useEffect(() => {
    onZoomModeChange?.(zoomMode);
  }, [zoomMode, onZoomModeChange]);

  useEffect(() => {
    if (!requestedZoom) return;
    setZoomMode(requestedZoom.mode);
    setZoomHudVisible(true);
    if (zoomHudTimerRef.current) window.clearTimeout(zoomHudTimerRef.current);
    zoomHudTimerRef.current = window.setTimeout(() => setZoomHudVisible(false), 1200);
  }, [requestedZoom]);

  // Measure viewport container
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setViewportSize({
          w: Math.max(200, entry.contentRect.width),
          h: Math.max(200, entry.contentRect.height),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Compute display scale
  const pad = 44;
  const fitScale = Math.min(
    (viewportSize.w - pad * 2) / Math.max(1, canvasWidth),
    (viewportSize.h - pad * 2) / Math.max(1, canvasHeight),
    1.2
  );
  const scale = zoomMode === 'fit' ? Math.max(0.12, fitScale) : zoomMode;
  const displayW = Math.round(canvasWidth * scale);
  const displayH = Math.round(canvasHeight * scale);

  const scaleRef = useRef(scale);
  scaleRef.current = scale;

  const triggerZoomHud = () => {
    setZoomHudVisible(true);
    if (zoomHudTimerRef.current) window.clearTimeout(zoomHudTimerRef.current);
    zoomHudTimerRef.current = window.setTimeout(() => setZoomHudVisible(false), 1200);
  };

  useEffect(() => {
    return () => {
      if (zoomHudTimerRef.current) window.clearTimeout(zoomHudTimerRef.current);
    };
  }, []);

  const stepZoom = (direction: 'in' | 'out', factor = 1.12) => {
    setZoomMode((prev) => {
      const current = prev === 'fit' ? scaleRef.current : prev;
      const next = direction === 'in' ? current * factor : current / factor;
      return Math.max(0.15, Math.min(4, Number(next.toFixed(3))));
    });
    triggerZoomHud();
  };

  // Shift + Scroll to Zoom In / Zoom Out on the active photo (handles Windows Shift+Wheel deltaX conversion)
  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.shiftKey) return;
      if (layers.length === 0) return;
      e.preventDefault();
      const rawDelta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
      if (rawDelta === 0) return;
      stepZoom(rawDelta < 0 ? 'in' : 'out', 1.1);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [layers.length]);

  // Keyboard shortcuts: + / - to zoom, 0 to fit, mask brush shortcuts ([ ] X Esc)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
        e.preventDefault();
        stepZoom('in', 1.15);
      } else if (e.key === '-' || e.key === '_' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        stepZoom('out', 1.15);
      } else if (e.key === '0' && (e.ctrlKey || e.metaKey || e.shiftKey)) {
        e.preventDefault();
        setZoomMode('fit');
        triggerZoomHud();
      } else if (e.key === 'Escape' && eyedropperActive) {
        e.preventDefault();
        setHoverSample(null);
        onCancelEyedropper?.();
      } else if (maskBrush.active) {
        if (e.key === 'Escape' || e.key === 'Enter') {
          e.preventDefault();
          onUpdateMaskBrush({ active: false });
        } else if (e.key === '[') {
          e.preventDefault();
          onUpdateMaskBrush({ size: Math.max(8, maskBrush.size - 8) });
        } else if (e.key === ']') {
          e.preventDefault();
          onUpdateMaskBrush({ size: Math.min(300, maskBrush.size + 8) });
        } else if (e.key.toLowerCase() === 'x') {
          e.preventDefault();
          onUpdateMaskBrush({ mode: maskBrush.mode === 'hide' ? 'reveal' : 'hide' });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [eyedropperActive, onCancelEyedropper, maskBrush.active, maskBrush.size, maskBrush.mode, onUpdateMaskBrush]);

  useEffect(() => {
    if (!eyedropperActive) {
      setHoverSample(null);
    }
  }, [eyedropperActive]);

  useEffect(() => {
    if (!maskBrush.active) {
      setBrushCursor(null);
      liveMaskRef.current = null;
    }
  }, [maskBrush.active]);

  // Re-render canvas automatically whenever Google/CDN webfonts finish loading
  const activeTextFontKey = layers
    .filter((l): l is TextLayer => l.type === 'text')
    .map((l) => `${l.italic ? 'italic' : 'normal'}:${l.fontWeight}:${l.fontFamily}`)
    .join('|');

  useEffect(() => {
    const fontsApi = document.fonts;
    if (!fontsApi) return;
    let cancelled = false;
    const bump = () => {
      if (!cancelled) setFontReadyTick((t) => t + 1);
    };
    fontsApi.addEventListener?.('loadingdone', bump);

    if (activeTextFontKey) {
      const specs = activeTextFontKey.split('|');
      Promise.allSettled(
        specs.map((spec) => {
          const [style, weight, ...familyParts] = spec.split(':');
          const family = familyParts.join(':');
          return fontsApi.load(`${style === 'italic' ? 'italic ' : ''}${weight} 48px "${family}"`);
        })
      ).then(bump);
    }

    return () => {
      cancelled = true;
      fontsApi.removeEventListener?.('loadingdone', bump);
    };
  }, [activeTextFontKey]);

  const renderPreviewNow = (
    liveOverride?: { layerId: string; canvas: HTMLCanvasElement } | null,
    overlayOverride?: { layerId: string; canvas: HTMLCanvasElement } | null
  ) => {
    const c = afterCanvasRef.current;
    if (!c) return;
    renderCompositionToCanvas({
      targetCanvas: c,
      width: canvasWidth,
      height: canvasHeight,
      background,
      bgImageEl,
      layers,
      processedPhotoMap,
      photoMaskMap,
      liveMaskOverride: liveOverride ?? null,
      maskOverlayLayerId: maskBrush.active && maskBrush.showOverlay ? maskBrush.layerId : null,
      photoOverlayLayer: overlayOverride ?? photoOverlayLayer,
      studioLights,
      forExport: false,
    });
  };

  // Render live multi-layer AFTER composition
  useEffect(() => {
    const c = afterCanvasRef.current;
    if (!c) return;
    renderCompositionToCanvas({
      targetCanvas: c,
      width: canvasWidth,
      height: canvasHeight,
      background,
      bgImageEl,
      layers,
      processedPhotoMap,
      photoMaskMap,
      liveMaskOverride: liveMaskRef.current
        ? { layerId: liveMaskRef.current.layerId, canvas: liveMaskRef.current.canvas }
        : null,
      maskOverlayLayerId: maskBrush.active && maskBrush.showOverlay ? maskBrush.layerId : null,
      photoOverlayLayer,
      studioLights,
      forExport: false,
    });
    onRenderedCanvas(c);
  }, [
    canvasWidth,
    canvasHeight,
    background,
    bgImageEl,
    layers,
    processedPhotoMap,
    photoMaskMap,
    maskBrush.active,
    maskBrush.showOverlay,
    maskBrush.layerId,
    photoOverlayLayer,
    studioLights,
    onRenderedCanvas,
    fontReadyTick,
  ]);

  // Render clean unedited BEFORE original image for Before/After comparison
  useEffect(() => {
    const bc = beforeCanvasRef.current;
    if (!bc || !originalImageEl) return;
    if (bc.width !== canvasWidth || bc.height !== canvasHeight) {
      bc.width = canvasWidth;
      bc.height = canvasHeight;
    }
    const ctx = bc.getContext('2d')!;
    ctx.fillStyle = '#121215';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    // Draw original image matching main photo layer placement or centered cover/contain
    const mainPhoto = layers.find(
      (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'extracted-bg')
    );
    if (mainPhoto) {
      ctx.save();
      ctx.translate(mainPhoto.x, mainPhoto.y);
      ctx.rotate((mainPhoto.rotation * Math.PI) / 180);
      ctx.drawImage(
        originalImageEl,
        -mainPhoto.width / 2,
        -mainPhoto.height / 2,
        mainPhoto.width,
        mainPhoto.height
      );
      ctx.restore();
    } else {
      const s = Math.min(
        canvasWidth / originalImageEl.naturalWidth,
        canvasHeight / originalImageEl.naturalHeight
      );
      const dw = originalImageEl.naturalWidth * s;
      const dh = originalImageEl.naturalHeight * s;
      ctx.drawImage(originalImageEl, (canvasWidth - dw) / 2, (canvasHeight - dh) / 2, dw, dh);
    }
  }, [canvasWidth, canvasHeight, originalImageEl, layers, beforeAfter.enabled, isHoldingOriginal]);

  // Hit-testing layers from top to bottom in rotated local space
  const hitTestLayer = (canvasX: number, canvasY: number): EditorLayer | null => {
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if (!layer.visible || layer.locked) continue;
      const dx = canvasX - layer.x;
      const dy = canvasY - layer.y;
      const rad = (-layer.rotation * Math.PI) / 180;
      const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
      const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
      if (Math.abs(lx) <= layer.width / 2 + 6 && Math.abs(ly) <= layer.height / 2 + 6) {
        return layer;
      }
    }
    return null;
  };

  // Drag / Move / Transform state
  const dragStateRef = useRef<{
    kind:
      | 'move'
      | 'handle'
      | 'face'
      | 'light-pos'
      | 'light-angle'
      | 'adj-linear-start'
      | 'adj-linear-end'
      | 'adj-radial-center'
      | 'adj-radial-rx'
      | 'adj-radial-ry'
      | 'guide'
      | 'color-pin';
    layerId?: string;
    lightId?: string;
    adjMaskId?: string;
    guideId?: string;
    guideOrientation?: 'horizontal' | 'vertical';
    pinId?: string;
    handle?: HandleType;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
    origW: number;
    origH: number;
    origRot: number;
    origFontSize?: number;
    origFaceX?: number;
    origFaceY?: number;
    centerClientX?: number;
    centerClientY?: number;
    startAngle?: number;
    groupMemberOrigins?: Array<{ id: string; origX: number; origY: number }>;
  } | null>(null);

  const stageRef = useRef<HTMLDivElement | null>(null);

  const clientToCanvas = (clientX: number, clientY: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left) / scale,
      y: (clientY - rect.top) / scale,
    };
  };

  const sampleColorAtClientPoint = (clientX: number, clientY: number) => {
    const c = afterCanvasRef.current;
    if (!c) return null;
    const pt = clientToCanvas(clientX, clientY);
    const px = Math.max(0, Math.min(c.width - 1, Math.floor(pt.x)));
    const py = Math.max(0, Math.min(c.height - 1, Math.floor(pt.y)));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    let [r, g, b, a] = ctx.getImageData(px, py, 1, 1).data;
    // Fallback to original image canvas if sampled pixel is transparent
    if (a < 10 && beforeCanvasRef.current && beforeCanvasRef.current.width === c.width) {
      const bctx = beforeCanvasRef.current.getContext('2d', { willReadFrequently: true });
      if (bctx) {
        const d = bctx.getImageData(px, py, 1, 1).data;
        if (d[3] >= 10) {
          r = d[0];
          g = d[1];
          b = d[2];
        }
      }
    }
    const toHex = (n: number) => n.toString(16).padStart(2, '0').toUpperCase();
    return {
      clientX,
      clientY,
      hex: `#${toHex(r)}${toHex(g)}${toHex(b)}`,
      r,
      g,
      b,
    };
  };

  const canvasPointToLayerNorm = (layer: PhotoLayer, cx: number, cy: number) => {
    const dx = cx - layer.x;
    const dy = cy - layer.y;
    const rad = (-layer.rotation * Math.PI) / 180;
    const lx = dx * Math.cos(rad) - dy * Math.sin(rad);
    const ly = dx * Math.sin(rad) + dy * Math.cos(rad);
    return {
      u: (lx + layer.width / 2) / Math.max(1, layer.width),
      v: (ly + layer.height / 2) / Math.max(1, layer.height),
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (eyedropperActive) {
      e.preventDefault();
      e.stopPropagation();
      const sample = sampleColorAtClientPoint(e.clientX, e.clientY);
      if (sample) {
        onPickColor?.(sample.hex);
      }
      setHoverSample(null);
      return;
    }

    if (maskBrush.active && maskBrush.layerId) {
      const maskTarget = layers.find(
        (l): l is PhotoLayer => l.id === maskBrush.layerId && l.type === 'photo'
      );
      if (maskTarget && !maskTarget.locked) {
        e.preventDefault();
        e.stopPropagation();
        const { w: maskW, h: maskH } = getMaskDimensions(maskTarget.width, maskTarget.height);
        const maskCanvas = document.createElement('canvas');
        maskCanvas.width = maskW;
        maskCanvas.height = maskH;
        const mctx = maskCanvas.getContext('2d')!;
        const existingMask = photoMaskMap.get(maskTarget.id);
        if (existingMask) {
          mctx.drawImage(existingMask, 0, 0, maskW, maskH);
        } else {
          mctx.fillStyle = '#FFFFFF';
          mctx.fillRect(0, 0, maskW, maskH);
        }

        const pt = clientToCanvas(e.clientX, e.clientY);
        const norm = canvasPointToLayerNorm(maskTarget, pt.x, pt.y);
        stampMaskBrushStroke(mctx, maskW, maskH, maskTarget.width, maskTarget.height, norm, norm, {
          mode: maskBrush.mode,
          size: maskBrush.size,
          hardness: maskBrush.hardness,
          opacity: maskBrush.opacity,
        });

        liveMaskRef.current = {
          layerId: maskTarget.id,
          canvas: maskCanvas,
          ctx: mctx,
          layerW: maskTarget.width,
          layerH: maskTarget.height,
          lastNorm: norm,
        };
        setBrushCursor({ clientX: e.clientX, clientY: e.clientY });
        e.currentTarget.setPointerCapture(e.pointerId);
        renderPreviewNow({ layerId: maskTarget.id, canvas: maskCanvas });
        return;
      }
    }

    // Adjustment Mask Brush painting
    if (adjustmentBrush?.active && adjustmentBrush.maskId) {
      const targetPhoto =
        layers.find((l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')) ??
        layers.find((l): l is PhotoLayer => l.type === 'photo');
      const adjMask = adjustmentMasks.find((m) => m.id === adjustmentBrush.maskId);
      if (targetPhoto && adjMask) {
        e.preventDefault();
        e.stopPropagation();
        const bw = 512;
        const bh = Math.max(64, Math.round((512 * targetPhoto.height) / Math.max(1, targetPhoto.width)));
        const bCanvas = document.createElement('canvas');
        bCanvas.width = bw;
        bCanvas.height = bh;
        const bCtx = bCanvas.getContext('2d')!;
        if (adjMask.brushDataUrl) {
          const prevImg = new Image();
          prevImg.src = adjMask.brushDataUrl;
          if (prevImg.complete && prevImg.naturalWidth > 0) {
            bCtx.drawImage(prevImg, 0, 0, bw, bh);
          }
        }
        const pt = clientToCanvas(e.clientX, e.clientY);
        const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
        stampAdjustmentBrushStroke(bCtx, bw, bh, targetPhoto.width, targetPhoto.height, norm, norm, {
          mode: adjustmentBrush.mode,
          size: adjustmentBrush.size,
          hardness: adjustmentBrush.hardness,
          opacity: adjustmentBrush.opacity,
        });
        liveExtraBrushRef.current = {
          target: 'adj',
          maskId: adjMask.id,
          layerId: targetPhoto.id,
          canvas: bCanvas,
          ctx: bCtx,
          layerW: targetPhoto.width,
          layerH: targetPhoto.height,
          lastNorm: norm,
        };
        setBrushCursor({ clientX: e.clientX, clientY: e.clientY });
        e.currentTarget.setPointerCapture(e.pointerId);
        return;
      }
    }

    // Restoration Brush painting (scratch / unwanted object removal)
    if (restorationBrushActive) {
      const targetPhoto =
        layers.find((l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')) ??
        layers.find((l): l is PhotoLayer => l.type === 'photo');
      if (targetPhoto) {
        e.preventDefault();
        e.stopPropagation();
        const bw = 768;
        const bh = Math.max(64, Math.round((768 * targetPhoto.height) / Math.max(1, targetPhoto.width)));
        const rCanvas = document.createElement('canvas');
        rCanvas.width = bw;
        rCanvas.height = bh;
        const rCtx = rCanvas.getContext('2d')!;
        if (restorationMaskSrc) {
          const prevImg = new Image();
          prevImg.src = restorationMaskSrc;
          if (prevImg.complete && prevImg.naturalWidth > 0) {
            rCtx.drawImage(prevImg, 0, 0, bw, bh);
          }
        }
        const pt = clientToCanvas(e.clientX, e.clientY);
        const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
        rCtx.save();
        rCtx.fillStyle = 'rgba(239, 68, 68, 0.85)';
        rCtx.beginPath();
        rCtx.arc(norm.u * bw, norm.v * bh, Math.max(2, (restorationBrushSize * 0.5 * bw) / targetPhoto.width), 0, Math.PI * 2);
        rCtx.fill();
        rCtx.restore();

        liveExtraBrushRef.current = {
          target: 'repair',
          layerId: targetPhoto.id,
          canvas: rCanvas,
          ctx: rCtx,
          layerW: targetPhoto.width,
          layerH: targetPhoto.height,
          lastNorm: norm,
        };
        setBrushCursor({ clientX: e.clientX, clientY: e.clientY });
        e.currentTarget.setPointerCapture(e.pointerId);
        renderPreviewNow(null, { layerId: targetPhoto.id, canvas: rCanvas });
        return;
      }
    }

    // Colorization Pin Placement on click
    if (activeLeftModule === 'restoration' && restorationToolMode === 'colorize' && onAddColorPin) {
      const targetPhoto =
        layers.find((l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')) ??
        layers.find((l): l is PhotoLayer => l.type === 'photo');
      if (targetPhoto) {
        const pt = clientToCanvas(e.clientX, e.clientY);
        const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
        if (norm.u >= 0 && norm.u <= 1 && norm.v >= 0 && norm.v <= 1) {
          onAddColorPin(norm.u, norm.v);
          return;
        }
      }
    }

    if (isDraggingSplit || editingTextId) return;
    const pt = clientToCanvas(e.clientX, e.clientY);
    const hit = hitTestLayer(pt.x, pt.y);
    if (!hit) {
      onSelectLayer(null);
      return;
    }
    onSelectLayer(hit.id);
    if (hit.locked) return;

    const groupMemberOrigins = hit.groupId
      ? layers
          .filter((l) => l.groupId === hit.groupId && !l.locked)
          .map((l) => ({ id: l.id, origX: l.x, origY: l.y }))
      : undefined;

    e.currentTarget.setPointerCapture(e.pointerId);
    dragStateRef.current = {
      kind: 'move',
      layerId: hit.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: hit.x,
      origY: hit.y,
      origW: hit.width,
      origH: hit.height,
      origRot: hit.rotation,
      groupMemberOrigins,
    };
  };

  const handleTransformHandleDown = (
    e: React.PointerEvent<HTMLDivElement>,
    layer: EditorLayer,
    handle: HandleType
  ) => {
    e.stopPropagation();
    if (layer.locked) return;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect) return;
    const centerClientX = rect.left + layer.x * scale;
    const centerClientY = rect.top + layer.y * scale;
    const startAngle = Math.atan2(e.clientY - centerClientY, e.clientX - centerClientX);

    stageRef.current?.setPointerCapture(e.pointerId);
    if (handle === 'rotate') {
      setIsRotatingLayer(true);
    }
    dragStateRef.current = {
      kind: 'handle',
      layerId: layer.id,
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origX: layer.x,
      origY: layer.y,
      origW: layer.width,
      origH: layer.height,
      origRot: layer.rotation,
      origFontSize: layer.type === 'text' ? layer.fontSize : undefined,
      centerClientX,
      centerClientY,
      startAngle,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (eyedropperActive) {
      const sample = sampleColorAtClientPoint(e.clientX, e.clientY);
      if (sample) setHoverSample(sample);
      return;
    }

    if (maskBrush.active) {
      setBrushCursor({ clientX: e.clientX, clientY: e.clientY });
      const activeMask = liveMaskRef.current;
      if (activeMask) {
        const maskTarget = layers.find(
          (l): l is PhotoLayer => l.id === activeMask.layerId && l.type === 'photo'
        );
        if (maskTarget) {
          const pt = clientToCanvas(e.clientX, e.clientY);
          const norm = canvasPointToLayerNorm(maskTarget, pt.x, pt.y);
          stampMaskBrushStroke(
            activeMask.ctx,
            activeMask.canvas.width,
            activeMask.canvas.height,
            activeMask.layerW,
            activeMask.layerH,
            activeMask.lastNorm,
            norm,
            {
              mode: maskBrush.mode,
              size: maskBrush.size,
              hardness: maskBrush.hardness,
              opacity: maskBrush.opacity,
            }
          );
          activeMask.lastNorm = norm;
          renderPreviewNow({ layerId: activeMask.layerId, canvas: activeMask.canvas });
        }
      }
      return;
    }

    if (adjustmentBrush?.active || restorationBrushActive) {
      setBrushCursor({ clientX: e.clientX, clientY: e.clientY });
      const eb = liveExtraBrushRef.current;
      if (eb) {
        const targetPhoto = layers.find((l): l is PhotoLayer => l.id === eb.layerId && l.type === 'photo');
        if (targetPhoto) {
          const pt = clientToCanvas(e.clientX, e.clientY);
          const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
          if (eb.target === 'adj' && adjustmentBrush) {
            stampAdjustmentBrushStroke(
              eb.ctx,
              eb.canvas.width,
              eb.canvas.height,
              eb.layerW,
              eb.layerH,
              eb.lastNorm,
              norm,
              {
                mode: adjustmentBrush.mode,
                size: adjustmentBrush.size,
                hardness: adjustmentBrush.hardness,
                opacity: adjustmentBrush.opacity,
              }
            );
          } else {
            // Repair brush line segment in translucent red
            const rPx = Math.max(2, (restorationBrushSize * 0.5 * eb.canvas.width) / Math.max(1, eb.layerW));
            eb.ctx.save();
            eb.ctx.strokeStyle = 'rgba(239, 68, 68, 0.85)';
            eb.ctx.lineWidth = rPx * 2;
            eb.ctx.lineCap = 'round';
            eb.ctx.beginPath();
            eb.ctx.moveTo(eb.lastNorm.u * eb.canvas.width, eb.lastNorm.v * eb.canvas.height);
            eb.ctx.lineTo(norm.u * eb.canvas.width, norm.v * eb.canvas.height);
            eb.ctx.stroke();
            eb.ctx.restore();
            renderPreviewNow(null, { layerId: eb.layerId, canvas: eb.canvas });
          }
          eb.lastNorm = norm;
        }
      }
      return;
    }

    if (isDraggingSplit) {
      const rect = stageRef.current?.getBoundingClientRect();
      if (rect) {
        const pct = Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
        onUpdateBeforeAfter({ position: Math.round(pct) });
      }
      return;
    }

    const ds = dragStateRef.current;
    if (!ds) return;

    if (ds.kind === 'guide' && ds.guideId && ds.guideOrientation) {
      const pt = clientToCanvas(e.clientX, e.clientY);
      const pos =
        ds.guideOrientation === 'vertical'
          ? Math.max(0.01, Math.min(0.99, pt.x / Math.max(1, canvasWidth)))
          : Math.max(0.01, Math.min(0.99, pt.y / Math.max(1, canvasHeight)));
      onUpdateGuide?.(ds.guideId, Number(pos.toFixed(4)));
      return;
    }

    if (ds.kind === 'color-pin' && ds.pinId) {
      const targetPhoto =
        layers.find((l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')) ??
        layers.find((l): l is PhotoLayer => l.type === 'photo');
      if (!targetPhoto) return;
      const pt = clientToCanvas(e.clientX, e.clientY);
      const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
      onMoveColorPin?.(
        ds.pinId,
        Math.max(0.01, Math.min(0.99, norm.u)),
        Math.max(0.01, Math.min(0.99, norm.v))
      );
      return;
    }

    if (
      (ds.kind === 'adj-linear-start' ||
        ds.kind === 'adj-linear-end' ||
        ds.kind === 'adj-radial-center' ||
        ds.kind === 'adj-radial-rx' ||
        ds.kind === 'adj-radial-ry') &&
      ds.adjMaskId
    ) {
      const targetPhoto =
        layers.find((l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')) ??
        layers.find((l): l is PhotoLayer => l.type === 'photo');
      const mask = adjustmentMasks.find((m) => m.id === ds.adjMaskId);
      if (!targetPhoto || !mask) return;
      const pt = clientToCanvas(e.clientX, e.clientY);
      const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
      const u = Math.max(0.01, Math.min(0.99, norm.u));
      const v = Math.max(0.01, Math.min(0.99, norm.v));

      if (ds.kind === 'adj-linear-start' && mask.linear) {
        onUpdateAdjMask?.(mask.id, { linear: { ...mask.linear, startX: u, startY: v } });
      } else if (ds.kind === 'adj-linear-end' && mask.linear) {
        onUpdateAdjMask?.(mask.id, { linear: { ...mask.linear, endX: u, endY: v } });
      } else if (ds.kind === 'adj-radial-center' && mask.radial) {
        onUpdateAdjMask?.(mask.id, { radial: { ...mask.radial, centerX: u, centerY: v } });
      } else if (ds.kind === 'adj-radial-rx' && mask.radial) {
        onUpdateAdjMask?.(mask.id, {
          radial: { ...mask.radial, radiusX: Math.max(0.04, Math.min(0.9, Math.abs(u - mask.radial.centerX))) },
        });
      } else if (ds.kind === 'adj-radial-ry' && mask.radial) {
        onUpdateAdjMask?.(mask.id, {
          radial: { ...mask.radial, radiusY: Math.max(0.04, Math.min(0.9, Math.abs(v - mask.radial.centerY))) },
        });
      }
      return;
    }

    if (ds.kind === 'face') {
      const mainPhoto = layers.find(
        (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
      );
      if (!mainPhoto) return;
      const dx = (e.clientX - ds.startClientX) / scale / mainPhoto.width;
      const dy = (e.clientY - ds.startClientY) / scale / mainPhoto.height;
      const shiftX = (ds.origFaceX ?? 0.5) + dx - landmarks.faceCenterX;
      const shiftY = (ds.origFaceY ?? 0.45) + dy - landmarks.faceCenterY;
      onUpdateLandmarks({
        faceCenterX: Math.max(0.1, Math.min(0.9, landmarks.faceCenterX + shiftX)),
        faceCenterY: Math.max(0.1, Math.min(0.9, landmarks.faceCenterY + shiftY)),
        leftEyeX: landmarks.leftEyeX + shiftX,
        leftEyeY: landmarks.leftEyeY + shiftY,
        rightEyeX: landmarks.rightEyeX + shiftX,
        rightEyeY: landmarks.rightEyeY + shiftY,
        noseX: landmarks.noseX + shiftX,
        noseY: landmarks.noseY + shiftY,
        mouthX: landmarks.mouthX + shiftX,
        mouthY: landmarks.mouthY + shiftY,
        chinY: landmarks.chinY + shiftY,
      });
      return;
    }

    if (ds.kind === 'light-pos' && ds.lightId) {
      const targetPhoto =
        layers.find(
          (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
        ) ?? layers.find((l): l is PhotoLayer => l.type === 'photo');
      if (!targetPhoto) return;
      const pt = clientToCanvas(e.clientX, e.clientY);
      const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
      const u = Math.max(0.02, Math.min(0.98, norm.u));
      const v = Math.max(0.02, Math.min(0.98, norm.v));
      onUpdateLight?.(ds.lightId, {
        x: Number(u.toFixed(4)),
        y: Number(v.toFixed(4)),
      });
      return;
    }

    if (ds.kind === 'light-angle' && ds.lightId) {
      const targetPhoto =
        layers.find(
          (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
        ) ?? layers.find((l): l is PhotoLayer => l.type === 'photo');
      const light = studioLights.find((l) => l.id === ds.lightId);
      if (!targetPhoto || !light) return;
      const pt = clientToCanvas(e.clientX, e.clientY);
      const norm = canvasPointToLayerNorm(targetPhoto, pt.x, pt.y);
      const dxPx = (norm.u - light.x) * targetPhoto.width;
      const dyPx = (norm.v - light.y) * targetPhoto.height;
      if (Math.hypot(dxPx, dyPx) > 4) {
        const rawDeg = Math.round((Math.atan2(dyPx, dxPx) * 180) / Math.PI);
        const angle = ((rawDeg % 360) + 360) % 360;
        onUpdateLight?.(ds.lightId, { angle });
      }
      return;
    }

    if (!ds.layerId) return;

    if (ds.kind === 'move') {
      const dx = (e.clientX - ds.startClientX) / scale;
      const dy = (e.clientY - ds.startClientY) / scale;
      let nextX = ds.origX + dx;
      let nextY = ds.origY + dy;

      const snapThreshold = 10 / scale;
      let snappedX = false;
      let snappedY = false;

      // Snap to user canvas guides first
      if (showGuides && guides.length > 0) {
        for (const g of guides) {
          if (g.orientation === 'vertical') {
            const gx = g.position * canvasWidth;
            if (Math.abs(nextX - gx) < snapThreshold) {
              nextX = gx;
              snappedX = true;
            }
          } else {
            const gy = g.position * canvasHeight;
            if (Math.abs(nextY - gy) < snapThreshold) {
              nextY = gy;
              snappedY = true;
            }
          }
        }
      }

      // Smart snap to canvas center (configurable in Ustawienia)
      if (snapToCenter) {
        if (!snappedX && Math.abs(nextX - canvasWidth / 2) < snapThreshold) {
          nextX = canvasWidth / 2;
          snappedX = true;
        }
        if (!snappedY && Math.abs(nextY - canvasHeight / 2) < snapThreshold) {
          nextY = canvasHeight / 2;
          snappedY = true;
        }
      }
      setSnapGuideX(snappedX);
      setSnapGuideY(snappedY);

      if (ds.groupMemberOrigins && ds.groupMemberOrigins.length > 1 && onUpdateLayersBatch) {
        const appliedDx = nextX - ds.origX;
        const appliedDy = nextY - ds.origY;
        onUpdateLayersBatch(
          ds.groupMemberOrigins.map((m) => ({
            id: m.id,
            patch: { x: m.origX + appliedDx, y: m.origY + appliedDy },
          }))
        );
      } else {
        onUpdateLayer(ds.layerId, { x: nextX, y: nextY });
      }
      return;
    }

    if (ds.kind === 'handle' && ds.handle) {
      if (ds.handle === 'rotate') {
        const curAngle = Math.atan2(
          e.clientY - (ds.centerClientY ?? 0),
          e.clientX - (ds.centerClientX ?? 0)
        );
        const degDelta = ((curAngle - (ds.startAngle ?? 0)) * 180) / Math.PI;
        let nextRot = Math.round(ds.origRot + degDelta);
        let normalized = ((nextRot + 180) % 360 + 360) % 360 - 180;
        if (e.shiftKey) {
          normalized = Math.round(normalized / 15) * 15;
        } else {
          // Gentle magnetic snap to cardinal angles (0, ±90, ±180) within 2°
          for (const snapDeg of [-180, -90, 0, 90, 180]) {
            if (Math.abs(normalized - snapDeg) <= 2) {
              normalized = snapDeg === -180 ? 180 : snapDeg;
              break;
            }
          }
        }
        onUpdateLayer(ds.layerId, { rotation: normalized });
        return;
      }

      // Rotate pointer delta into layer's local coordinate system
      const rawDx = (e.clientX - ds.startClientX) / scale;
      const rawDy = (e.clientY - ds.startClientY) / scale;
      const rad = (-ds.origRot * Math.PI) / 180;
      const localDx = rawDx * Math.cos(rad) - rawDy * Math.sin(rad);
      const localDy = rawDx * Math.sin(rad) + rawDy * Math.cos(rad);

      let newW = ds.origW;
      let newH = ds.origH;
      const h = ds.handle;
      const aspect = ds.origW / Math.max(1, ds.origH);

      if (h.includes('e')) newW = Math.max(36, ds.origW + localDx * 2);
      if (h.includes('w')) newW = Math.max(36, ds.origW - localDx * 2);
      if (h.includes('s')) newH = Math.max(24, ds.origH + localDy * 2);
      if (h.includes('n')) newH = Math.max(24, ds.origH - localDy * 2);

      // Proportional scaling on corner handles
      if (h === 'nw' || h === 'ne' || h === 'se' || h === 'sw') {
        const scaleW = newW / ds.origW;
        const scaleH = newH / ds.origH;
        const uniform = Math.max(0.12, (scaleW + scaleH) * 0.5);
        newW = Math.max(36, ds.origW * uniform);
        newH = Math.max(24, newW / aspect);

        if (ds.origFontSize) {
          onUpdateLayer(ds.layerId, {
            width: newW,
            height: newH,
            fontSize: Math.max(12, Math.min(1000, Math.round(ds.origFontSize * uniform))),
          } as Partial<TextLayer>);
          return;
        }
      }

      onUpdateLayer(ds.layerId, { width: newW, height: newH });
    }
  };

  const handleStagePointerUp = () => {
    if (liveMaskRef.current) {
      const finished = liveMaskRef.current;
      liveMaskRef.current = null;
      const maskUrl = finished.canvas.toDataURL('image/png');
      onUpdateLayer(finished.layerId, { maskSrc: maskUrl, maskEnabled: true });
      setTimeout(() => onCommitHistory(), 20);
    }
    if (liveExtraBrushRef.current) {
      const eb = liveExtraBrushRef.current;
      liveExtraBrushRef.current = null;
      const url = eb.canvas.toDataURL('image/png');
      if (eb.target === 'adj' && eb.maskId) {
        onUpdateAdjMask?.(eb.maskId, { brushDataUrl: url });
        setTimeout(() => onCommitHistory(), 20);
      } else if (eb.target === 'repair') {
        onCommitRepairMask?.(url);
      }
    }
    if (isDraggingSplit) {
      setIsDraggingSplit(false);
    }
    if (isRotatingLayer) {
      setIsRotatingLayer(false);
    }
    if (dragStateRef.current) {
      const finishedKind = dragStateRef.current.kind;
      dragStateRef.current = null;
      setSnapGuideX(false);
      setSnapGuideY(false);
      if (finishedKind === 'light-pos' || finishedKind === 'light-angle') {
        onLightDragStateChange?.(false);
      }
      onCommitHistory();
    }
  };

  const selectedLayer = layers.find((l) => l.id === selectedLayerId && l.visible) ?? null;
  const activeMaskLayer =
    layers.find((l): l is PhotoLayer => l.id === maskBrush.layerId && l.type === 'photo') ?? null;
  const targetPhotoForToolbar =
    selectedLayer?.type === 'photo'
      ? selectedLayer
      : layers.find((l): l is PhotoLayer => l.type === 'photo') ?? null;
  const mainPhotoForGuides = layers.find(
    (l): l is PhotoLayer => l.type === 'photo' && (l.role === 'main' || l.role === 'subject-cutout')
  );
  const targetPhotoForLights =
    mainPhotoForGuides ?? layers.find((l): l is PhotoLayer => l.type === 'photo') ?? null;

  const showSplitOverlay = beforeAfter.enabled && beforeAfter.mode === 'split';
  const showSideBySide = beforeAfter.enabled && beforeAfter.mode === 'side-by-side';

  return (
    <div className="InteractiveCanvas flex-1 flex flex-col min-w-0 bg-[#111114] overflow-hidden relative">
      {/* Smart Crop Suggestion Popover Menu */}
      {showSmartCropPopover && (
        <div className="absolute top-14 left-4 z-50 w-80 bg-[#1A1A20] border border-[#32323E] rounded-xl shadow-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-[13px] font-semibold text-white flex items-center gap-1.5">
              <Crop className="w-4 h-4 text-[#38BDF8]" />
              Smart Crop (Sugerowane formaty)
            </h4>
            <button
              type="button"
              onClick={() => setShowSmartCropPopover(false)}
              className="text-[12px] text-[#8E8E98] hover:text-white cursor-pointer"
            >
              ✕
            </button>
          </div>
          <p className="text-[11px] text-[#A1A1AA]">
            Wybierz standardowy format jednym kliknięciem:
          </p>
          <div className="space-y-1.5">
            {CANVAS_TEMPLATES.filter((t) => t.category !== 'original').map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => {
                  onSelectTemplate(tpl);
                  setShowSmartCropPopover(false);
                }}
                className={`w-full text-left px-3.5 py-2 rounded-md border transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                  template.id === tpl.id
                    ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                    : 'bg-[#141418] border-[#25252E] text-[#D4D4D8] hover:bg-[#1E1E26]'
                }`}
              >
                <div>
                  <div className="text-[12px] font-medium">{tpl.name}</div>
                  <div className="text-[10px] text-[#8E8E98]">{tpl.description}</div>
                </div>
                <span className="font-mono-num text-[11px] text-[#93C5FD] shrink-0 font-bold">
                  {tpl.ratioLabel}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Studio Workspace Action Toolbar */}
      <div className="h-11 bg-[#16161A] border-b border-[#26262C] px-3.5 flex items-center justify-between gap-3 shrink-0 overflow-x-auto">
        {/* Left: Local BiRefNet Background Removal + Smart Crop + Mask */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isBusy}
            onClick={onOpenBiRefNetModal}
            title="Usuń tło lokalnym modelem BiRefNet Lite (włosy, krawędzie, maska)"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[12px] font-semibold text-white transition-colors whitespace-nowrap cursor-pointer"
          >
            <Eraser className="w-3.5 h-3.5" />
            Usuń tło
          </button>

          <button
            type="button"
            onClick={() => setShowSmartCropPopover((prev) => !prev)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#1F1F26] hover:bg-[#2A2A34] border border-[#2D2D38] text-[12px] font-medium text-[#ECECEF] transition-colors whitespace-nowrap cursor-pointer"
            title="Smart Crop — sugeruj proporcje (9:16, 16:9, 1:1)"
          >
            <Crop className="w-3.5 h-3.5 text-[#38BDF8]" />
            Smart Crop
          </button>

          {targetPhotoForToolbar && (
            <button
              type="button"
              onClick={() => {
                if (maskBrush.active) {
                  onUpdateMaskBrush({ active: false });
                } else {
                  onStartMaskEdit(targetPhotoForToolbar.id, true);
                }
              }}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded border text-[12px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
                maskBrush.active
                  ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                  : 'bg-[#1F1F26] hover:bg-[#2A2A34] border-[#2D2D38] text-[#ECECEF]'
              }`}
              title="Maska warstwy — maluj pędzlem, aby ukrywać lub odkrywać fragmenty zdjęcia"
            >
              <SquareDashedBottom className={`w-3.5 h-3.5 ${maskBrush.active ? 'text-white' : 'text-[#34D399]'}`} />
              Maska warstwy
            </button>
          )}

          <div className="h-5 w-[1px] bg-[#282830] mx-0.5" />

          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            className="p-1.5 rounded text-[#A1A1AA] hover:text-white hover:bg-[#23232B] disabled:opacity-30 transition-colors cursor-pointer"
            title="Cofnij (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            className="p-1.5 rounded text-[#A1A1AA] hover:text-white hover:bg-[#23232B] disabled:opacity-30 transition-colors cursor-pointer"
            title="Ponów (Ctrl+Y)"
          >
            <Redo2 className="w-4 h-4" />
          </button>
        </div>

        {/* Center: Adjustable Before / After Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onUpdateBeforeAfter({ enabled: !beforeAfter.enabled })}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded border text-[12px] font-medium transition-colors whitespace-nowrap cursor-pointer ${
              beforeAfter.enabled
                ? 'bg-[#2563EB]/20 border-[#3B82F6] text-white'
                : 'bg-[#1C1C22] border-[#2C2C35] text-[#D4D4D8] hover:text-white'
            }`}
          >
            <SplitSquareHorizontal className="w-3.5 h-3.5" />
            Przed / Po
          </button>

          {beforeAfter.enabled && (
            <>
              <div className="flex items-center gap-1 bg-[#121215] p-0.5 rounded border border-[#282830]">
                <button
                  type="button"
                  onClick={() => onUpdateBeforeAfter({ mode: 'split' })}
                  className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                    beforeAfter.mode === 'split' ? 'bg-[#2A2A34] text-white' : 'text-[#8E8E98]'
                  }`}
                >
                  Suwak
                </button>
                <button
                  type="button"
                  onClick={() => onUpdateBeforeAfter({ mode: 'side-by-side' })}
                  className={`flex items-center gap-1 px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                    beforeAfter.mode === 'side-by-side' ? 'bg-[#2A2A34] text-white' : 'text-[#8E8E98]'
                  }`}
                >
                  <Columns2 className="w-3 h-3" />
                  Obok
                </button>
              </div>

              {beforeAfter.mode === 'split' && (
                <div className="flex items-center gap-2 bg-[#121215] px-2.5 py-1 rounded border border-[#282830]">
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={beforeAfter.position}
                    onChange={(e) => onUpdateBeforeAfter({ position: Number(e.target.value) })}
                    className="lr-slider w-24"
                    title="Regulacja podziału Przed / Po"
                  />
                  <span className="font-mono-num text-[11px] text-[#93C5FD] w-8 text-right">
                    {beforeAfter.position}%
                  </span>
                </div>
              )}
            </>
          )}

          {!beforeAfter.enabled && (
            <button
              type="button"
              onMouseDown={() => setIsHoldingOriginal(true)}
              onMouseUp={() => setIsHoldingOriginal(false)}
              onMouseLeave={() => setIsHoldingOriginal(false)}
              className="px-2.5 py-1.5 rounded bg-[#1B1B20] hover:bg-[#24242C] border border-[#2A2A33] text-[11px] text-[#A1A1AA] hover:text-white whitespace-nowrap cursor-pointer"
              title="Przytrzymaj przycisk myszy, aby podejrzeć oryginał"
            >
              Podgląd oryginału
            </button>
          )}
        </div>

        {/* Right: Zoom & Format info */}
        <div className="flex items-center gap-1 shrink-0">
          <span className="font-mono-num text-[11px] text-[#8E8E98] hidden xl:inline mr-1.5">
            {template.ratioLabel} · {canvasWidth}×{canvasHeight}
          </span>
          <button
            type="button"
            onClick={() => stepZoom('out', 1.18)}
            className="flex items-center gap-1 px-2 py-1 rounded text-[#A1A1AA] hover:text-white hover:bg-[#23232B] transition-colors cursor-pointer"
            title="Pomniejsz (Shift + Scroll w dół lub klawisz -)"
          >
            <ZoomOut className="w-3.5 h-3.5" />
            <span className="text-[11px] hidden sm:inline">−</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setZoomMode('fit');
              triggerZoomHud();
            }}
            className="font-mono-num px-2 py-1 rounded text-[11px] text-[#D4D4D8] hover:bg-[#23232B] cursor-pointer"
            title="Dopasuj do ekranu (Shift + Scroll przybliża/oddala)"
          >
            {Math.round(scale * 100)}%
          </button>
          <button
            type="button"
            onClick={() => stepZoom('in', 1.18)}
            className="flex items-center gap-1 px-2 py-1 rounded text-[#A1A1AA] hover:text-white hover:bg-[#23232B] transition-colors cursor-pointer"
            title="Powiększ (Shift + Scroll w górę lub klawisz +)"
          >
            <ZoomIn className="w-3.5 h-3.5" />
            <span className="text-[11px] hidden sm:inline">+</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setZoomMode('fit');
              triggerZoomHud();
            }}
            className="p-1.5 rounded text-[#A1A1AA] hover:text-white hover:bg-[#23232B] cursor-pointer"
            title="Dopasuj płótno"
          >
            <Maximize2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Darkroom Preview Viewport */}
      <div
        ref={viewportRef}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f && f.type.startsWith('image/')) onDropImageFile(f);
        }}
        className="relative flex-1 flex overflow-auto p-6"
      >
        {showSideBySide ? (
          <div className="m-auto flex items-center justify-center gap-5 shrink-0">
            <div className="relative shadow-2xl border border-[#2C2C34]" style={{ width: Math.round(displayW * 0.72), height: Math.round(displayH * 0.72) }}>
              <canvas ref={beforeCanvasRef} className="w-full h-full block" />
              <div className="absolute top-3 left-3 px-2 py-0.5 rounded bg-black/75 text-[11px] font-semibold text-white">
                PRZED
              </div>
            </div>
            <div className="relative shadow-2xl border border-[#2C2C34]" style={{ width: Math.round(displayW * 0.72), height: Math.round(displayH * 0.72) }}>
              <canvas ref={afterCanvasRef} className="w-full h-full block" />
              <div className="absolute top-3 left-3 px-2 py-0.5 rounded bg-[#2563EB]/90 text-[11px] font-semibold text-white">
                PO
              </div>
            </div>
          </div>
        ) : (
          <div
            ref={stageRef}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerUp}
            onPointerLeave={() => {
              if (eyedropperActive) setHoverSample(null);
              if (maskBrush.active) setBrushCursor(null);
            }}
            onDoubleClick={(e) => {
              if (eyedropperActive || maskBrush.active) return;
              const pt = clientToCanvas(e.clientX, e.clientY);
              const hit = hitTestLayer(pt.x, pt.y);
              if (hit && hit.type === 'text') {
                setEditingTextId(hit.id);
              }
            }}
            style={{ width: displayW, height: displayH }}
            className={`m-auto shrink-0 relative shadow-[0_24px_64px_rgba(0,0,0,0.65)] ring-1 select-none touch-none bg-[#121215] ${
              maskBrush.active
                ? 'cursor-none ring-[#38BDF8]'
                : eyedropperActive
                ? 'cursor-crosshair ring-[#3B82F6]'
                : 'ring-[#2E2E36]'
            }`}
          >
            {/* AFTER (Edited Live Multi-Layer Canvas) */}
            <canvas
              ref={afterCanvasRef}
              className="w-full h-full block"
              style={{ opacity: isHoldingOriginal ? 0 : 1 }}
            />

            {/* BEFORE (Original Photo Overlay — for Hold-to-Compare OR Split Curtain) */}
            <div
              className="absolute inset-0 pointer-events-none overflow-hidden"
              style={{
                display: showSplitOverlay || isHoldingOriginal ? 'block' : 'none',
                clipPath: isHoldingOriginal
                  ? 'inset(0 0 0 0)'
                  : `inset(0 ${100 - beforeAfter.position}% 0 0)`,
              }}
            >
              <canvas ref={beforeCanvasRef} className="w-full h-full block" />
            </div>

            {isHoldingOriginal && (
              <div className="absolute top-3 left-3 px-2.5 py-1 rounded bg-black/80 text-[11px] font-semibold text-white pointer-events-none">
                ORYGINAŁ (PRZED)
              </div>
            )}

            {/* Interactive Split Divider Handle */}
            {showSplitOverlay && (
              <>
                <div className="absolute top-3 left-3 px-2 py-0.5 rounded bg-black/75 text-[11px] font-semibold text-white pointer-events-none">
                  PRZED
                </div>
                <div className="absolute top-3 right-3 px-2 py-0.5 rounded bg-[#2563EB]/90 text-[11px] font-semibold text-white pointer-events-none">
                  PO
                </div>
                <div
                  style={{ left: `${beforeAfter.position}%` }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    stageRef.current?.setPointerCapture(e.pointerId);
                    setIsDraggingSplit(true);
                  }}
                  className="absolute top-0 bottom-0 -translate-x-1/2 w-6 cursor-ew-resize z-30 flex items-center justify-center"
                >
                  <div className="w-[2px] h-full bg-white shadow-[0_0_8px_rgba(0,0,0,0.8)]" />
                  <div className="absolute w-7 h-7 rounded-full bg-white text-[#111827] shadow-lg flex items-center justify-center border border-[#3B82F6]">
                    <SplitSquareHorizontal className="w-3.5 h-3.5" />
                  </div>
                </div>
              </>
            )}

            {/* Social Media Safe Zones Overlay */}
            {showSafeZones && template.safeZone === 'reels' && (
              <div className="absolute inset-0 pointer-events-none z-10">
                <div className="absolute inset-x-0 top-0 h-[12%] bg-red-500/10 border-b border-dashed border-red-400/60 flex items-end justify-center pb-1">
                  <span className="text-[10px] text-red-200/90 font-medium">Górny pasek Reels / TikTok</span>
                </div>
                <div className="absolute right-0 top-[42%] bottom-[22%] w-[16%] bg-red-500/10 border-l border-dashed border-red-400/60" />
                <div className="absolute inset-x-0 bottom-0 h-[22%] bg-red-500/10 border-t border-dashed border-red-400/60 flex items-start justify-center pt-1">
                  <span className="text-[10px] text-red-200/90 font-medium">Strefa opisu i przycisków 9:16</span>
                </div>
              </div>
            )}
            {showSafeZones && (template.safeZone === 'fb-ads' || template.safeZone === 'youtube') && (
              <div className="absolute inset-[6%] border border-dashed border-[#60A5FA]/70 pointer-events-none z-10">
                <span className="absolute top-1 left-2 text-[10px] text-[#93C5FD]">
                  Bezpieczny margines {template.ratioLabel}
                </span>
              </div>
            )}

            {/* Center Alignment Snap Guides */}
            {snapGuideX && (
              <div className="absolute top-0 bottom-0 left-1/2 w-[1px] bg-[#38BDF8] pointer-events-none z-20" />
            )}
            {snapGuideY && (
              <div className="absolute left-0 right-0 top-1/2 h-[1px] bg-[#38BDF8] pointer-events-none z-20" />
            )}

            {/* Canvas Guides (Prowadnice) */}
            {showGuides &&
              guides.map((g) => (
                <div
                  key={g.id}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    stageRef.current?.setPointerCapture(e.pointerId);
                    dragStateRef.current = {
                      kind: 'guide',
                      guideId: g.id,
                      guideOrientation: g.orientation,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origX: 0,
                      origY: 0,
                      origW: 0,
                      origH: 0,
                      origRot: 0,
                    };
                  }}
                  style={
                    g.orientation === 'vertical'
                      ? { left: `${g.position * 100}%`, top: 0, bottom: 0, width: 9, transform: 'translateX(-50%)' }
                      : { top: `${g.position * 100}%`, left: 0, right: 0, height: 9, transform: 'translateY(-50%)' }
                  }
                  className={`absolute z-[22] flex items-center justify-center ${
                    g.orientation === 'vertical' ? 'cursor-ew-resize' : 'cursor-ns-resize'
                  }`}
                  title="Przeciągnij prowadnicę"
                >
                  <div
                    className={`${
                      g.orientation === 'vertical' ? 'w-[1px] h-full border-l' : 'h-[1px] w-full border-t'
                    } border-dashed border-[#22D3EE]/85 pointer-events-none`}
                  />
                </div>
              ))}

            {/* Optional Dense 76-pt Face Mesh & Multi-Face Overlay */}
            {showFaceGuides && landmarks.detected && mainPhotoForGuides && (() => {
              const persons = getEffectiveFacePersons(
                landmarks,
                mainPhotoForGuides.width / Math.max(1, mainPhotoForGuides.height)
              );
              const showDenseMesh = landmarks.showMesh ?? true;
              const toPath = (pts: Array<{ x: number; y: number }>, closed = false) =>
                pts
                  .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${(p.x * 100).toFixed(2)} ${(p.y * 100).toFixed(2)}`)
                  .join(' ') + (closed ? ' Z' : '');

              return (
                <div
                  className="absolute pointer-events-none z-20"
                  style={{
                    left: (mainPhotoForGuides.x - mainPhotoForGuides.width / 2) * scale,
                    top: (mainPhotoForGuides.y - mainPhotoForGuides.height / 2) * scale,
                    width: mainPhotoForGuides.width * scale,
                    height: mainPhotoForGuides.height * scale,
                  }}
                >
                  {showDenseMesh && (
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full pointer-events-none"
                    >
                      {persons.map((fp) => {
                        const isSel = !landmarks.activeFaceId || landmarks.activeFaceId === fp.id;
                        const strokeMain = isSel ? 'rgba(52, 211, 153, 0.85)' : 'rgba(148, 163, 184, 0.45)';
                        return (
                          <g key={fp.id} opacity={fp.enabled ? 1 : 0.35}>
                            <path d={toPath(fp.contours.jawline)} fill="none" stroke={strokeMain} strokeWidth="0.32" />
                            <path d={toPath(fp.contours.forehead)} fill="none" stroke={strokeMain} strokeWidth="0.28" strokeDasharray="0.8 0.6" />
                            <path d={toPath(fp.contours.leftBrow)} fill="none" stroke="#60A5FA" strokeWidth="0.3" />
                            <path d={toPath(fp.contours.rightBrow)} fill="none" stroke="#60A5FA" strokeWidth="0.3" />
                            <path d={toPath(fp.contours.leftEye, true)} fill="none" stroke="#38BDF8" strokeWidth="0.32" />
                            <path d={toPath(fp.contours.rightEye, true)} fill="none" stroke="#38BDF8" strokeWidth="0.32" />
                            <path d={toPath(fp.contours.nose)} fill="none" stroke={strokeMain} strokeWidth="0.28" />
                            <path d={toPath(fp.contours.outerLip, true)} fill="none" stroke="#F472B6" strokeWidth="0.32" />
                            <path d={toPath(fp.contours.innerLip, true)} fill="none" stroke="#F472B6" strokeWidth="0.22" />
                            {fp.densePoints.map((pt, idx) => (
                              <circle
                                key={idx}
                                cx={pt.x * 100}
                                cy={pt.y * 100}
                                r="0.35"
                                fill="#E0F2FE"
                              />
                            ))}
                          </g>
                        );
                      })}
                    </svg>
                  )}

                  {persons.map((fp) => (
                    <button
                      key={`badge-${fp.id}`}
                      type="button"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onUpdateLandmarks({ activeFaceId: fp.id });
                      }}
                      style={{
                        left: `${fp.faceCenterX * 100}%`,
                        top: `${Math.max(2, (fp.faceCenterY - fp.faceRadiusY) * 100 - 3)}%`,
                      }}
                      className={`absolute -translate-x-1/2 -translate-y-full px-1.5 py-0.5 rounded text-[9px] font-semibold pointer-events-auto cursor-pointer border ${
                        landmarks.activeFaceId === fp.id
                          ? 'bg-[#2563EB] border-white text-white'
                          : 'bg-black/75 border-[#34D399]/60 text-[#A7F3D0]'
                      }`}
                    >
                      {fp.label}
                    </button>
                  ))}

                  {/* Draggable primary Face Oval */}
                  <div
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      stageRef.current?.setPointerCapture(e.pointerId);
                      dragStateRef.current = {
                        kind: 'face',
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        origX: 0,
                        origY: 0,
                        origW: 0,
                        origH: 0,
                        origRot: 0,
                        origFaceX: landmarks.faceCenterX,
                        origFaceY: landmarks.faceCenterY,
                      };
                    }}
                    style={{
                      left: `${(landmarks.faceCenterX - landmarks.faceRadiusX) * 100}%`,
                      top: `${(landmarks.faceCenterY - landmarks.faceRadiusY) * 100}%`,
                      width: `${landmarks.faceRadiusX * 200}%`,
                      height: `${landmarks.faceRadiusY * 200}%`,
                    }}
                    className="absolute rounded-full border border-dashed border-[#34D399]/70 bg-[#34D399]/5 pointer-events-auto cursor-move"
                    title="Przeciągnij, aby ręcznie skorygować maskę twarzy"
                  />
                </div>
              );
            })()}

            {/* Adjustment Mask Linear / Radial Interactive Handles */}
            {!isHoldingOriginal &&
              !showSplitOverlay &&
              !maskBrush.active &&
              targetPhotoForLights &&
              (() => {
                const selAdj = adjustmentMasks.find(
                  (m) => m.id === selectedAdjMaskId && m.enabled && (m.source === 'linear' || m.source === 'radial')
                );
                if (!selAdj) return null;
                return (
                  <div
                    className="absolute pointer-events-none z-[24] overflow-visible"
                    style={{
                      left: targetPhotoForLights.x * scale,
                      top: targetPhotoForLights.y * scale,
                      width: targetPhotoForLights.width * scale,
                      height: targetPhotoForLights.height * scale,
                      transform: `translate(-50%, -50%) rotate(${targetPhotoForLights.rotation}deg)`,
                    }}
                  >
                    {selAdj.source === 'linear' && selAdj.linear && (
                      <>
                        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full">
                          <line
                            x1={selAdj.linear.startX * 100}
                            y1={selAdj.linear.startY * 100}
                            x2={selAdj.linear.endX * 100}
                            y2={selAdj.linear.endY * 100}
                            stroke="#38BDF8"
                            strokeWidth="0.5"
                            strokeDasharray="1.5 1"
                          />
                        </svg>
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            stageRef.current?.setPointerCapture(e.pointerId);
                            dragStateRef.current = {
                              kind: 'adj-linear-start',
                              adjMaskId: selAdj.id,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origX: 0,
                              origY: 0,
                              origW: 0,
                              origH: 0,
                              origRot: 0,
                            };
                          }}
                          style={{
                            left: `${selAdj.linear.startX * 100}%`,
                            top: `${selAdj.linear.startY * 100}%`,
                          }}
                          title="Początek gradientu (100%)"
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-[#38BDF8] border-2 border-white shadow pointer-events-auto cursor-grab"
                        />
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            stageRef.current?.setPointerCapture(e.pointerId);
                            dragStateRef.current = {
                              kind: 'adj-linear-end',
                              adjMaskId: selAdj.id,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origX: 0,
                              origY: 0,
                              origW: 0,
                              origH: 0,
                              origRot: 0,
                            };
                          }}
                          style={{
                            left: `${selAdj.linear.endX * 100}%`,
                            top: `${selAdj.linear.endY * 100}%`,
                          }}
                          title="Koniec gradientu (0%)"
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-[#18181F] border-2 border-[#38BDF8] shadow pointer-events-auto cursor-grab"
                        />
                      </>
                    )}

                    {selAdj.source === 'radial' && selAdj.radial && (
                      <>
                        <div
                          style={{
                            left: `${(selAdj.radial.centerX - selAdj.radial.radiusX) * 100}%`,
                            top: `${(selAdj.radial.centerY - selAdj.radial.radiusY) * 100}%`,
                            width: `${selAdj.radial.radiusX * 200}%`,
                            height: `${selAdj.radial.radiusY * 200}%`,
                          }}
                          className="absolute rounded-full border border-dashed border-[#FBBF24] pointer-events-none"
                        />
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            stageRef.current?.setPointerCapture(e.pointerId);
                            dragStateRef.current = {
                              kind: 'adj-radial-center',
                              adjMaskId: selAdj.id,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origX: 0,
                              origY: 0,
                              origW: 0,
                              origH: 0,
                              origRot: 0,
                            };
                          }}
                          style={{
                            left: `${selAdj.radial.centerX * 100}%`,
                            top: `${selAdj.radial.centerY * 100}%`,
                          }}
                          title="Przesuń maskę radialną"
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-4 h-4 rounded-full bg-[#FBBF24] border-2 border-white shadow pointer-events-auto cursor-move"
                        />
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            stageRef.current?.setPointerCapture(e.pointerId);
                            dragStateRef.current = {
                              kind: 'adj-radial-rx',
                              adjMaskId: selAdj.id,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origX: 0,
                              origY: 0,
                              origW: 0,
                              origH: 0,
                              origRot: 0,
                            };
                          }}
                          style={{
                            left: `${(selAdj.radial.centerX + selAdj.radial.radiusX) * 100}%`,
                            top: `${selAdj.radial.centerY * 100}%`,
                          }}
                          title="Zmień szerokość elipsy"
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-[#18181F] border-2 border-[#FBBF24] shadow pointer-events-auto cursor-ew-resize"
                        />
                        <div
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            stageRef.current?.setPointerCapture(e.pointerId);
                            dragStateRef.current = {
                              kind: 'adj-radial-ry',
                              adjMaskId: selAdj.id,
                              startClientX: e.clientX,
                              startClientY: e.clientY,
                              origX: 0,
                              origY: 0,
                              origW: 0,
                              origH: 0,
                              origRot: 0,
                            };
                          }}
                          style={{
                            left: `${selAdj.radial.centerX * 100}%`,
                            top: `${(selAdj.radial.centerY + selAdj.radial.radiusY) * 100}%`,
                          }}
                          title="Zmień wysokość elipsy"
                          className="absolute -translate-x-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-[#18181F] border-2 border-[#FBBF24] shadow pointer-events-auto cursor-ns-resize"
                        />
                      </>
                    )}
                  </div>
                );
              })()}

            {/* Colorization Hint Pins Overlay */}
            {activeLeftModule === 'restoration' &&
              restorationToolMode === 'colorize' &&
              targetPhotoForLights &&
              colorPins.length > 0 && (
                <div
                  className="absolute pointer-events-none z-[26]"
                  style={{
                    left: targetPhotoForLights.x * scale,
                    top: targetPhotoForLights.y * scale,
                    width: targetPhotoForLights.width * scale,
                    height: targetPhotoForLights.height * scale,
                    transform: `translate(-50%, -50%) rotate(${targetPhotoForLights.rotation}deg)`,
                  }}
                >
                  {colorPins.map((pin, idx) => (
                    <div
                      key={pin.id}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        stageRef.current?.setPointerCapture(e.pointerId);
                        dragStateRef.current = {
                          kind: 'color-pin',
                          pinId: pin.id,
                          startClientX: e.clientX,
                          startClientY: e.clientY,
                          origX: 0,
                          origY: 0,
                          origW: 0,
                          origH: 0,
                          origRot: 0,
                        };
                      }}
                      style={{
                        left: `${pin.x * 100}%`,
                        top: `${pin.y * 100}%`,
                        backgroundColor: pin.color,
                      }}
                      title={`Punkt koloru #${idx + 1} — przeciągnij, aby przesunąć`}
                      className="absolute -translate-x-1/2 -translate-y-1/2 w-5 h-5 rounded-full border-2 border-white shadow-lg pointer-events-auto cursor-grab flex items-center justify-center text-[9px] font-bold text-white drop-shadow"
                    >
                      {idx + 1}
                    </div>
                  ))}
                </div>
              )}

            {/* Virtual Studio Lighting (Relight) On-Canvas Interactive Handles (Never Exported) */}
            {!isHoldingOriginal &&
              !showSplitOverlay &&
              !maskBrush.active &&
              !eyedropperActive &&
              targetPhotoForLights &&
              studioLights.length > 0 && (
              <div
                className="absolute pointer-events-none z-[25] overflow-visible"
                style={{
                  left: targetPhotoForLights.x * scale,
                  top: targetPhotoForLights.y * scale,
                  width: targetPhotoForLights.width * scale,
                  height: targetPhotoForLights.height * scale,
                  transform: `translate(-50%, -50%) rotate(${targetPhotoForLights.rotation}deg)`,
                }}
              >
                {studioLights.map((light, idx) => {
                  const activeSelId = selectedLightId ?? studioLights[0]?.id ?? null;
                  const isSel = light.id === activeSelId;
                  const leftPct = `${light.x * 100}%`;
                  const topPct = `${light.y * 100}%`;
                  const sizeNorm = Math.max(0, Math.min(1, light.size / 100));
                  const maxPhotoDisp =
                    Math.max(targetPhotoForLights.width, targetPhotoForLights.height) * scale;
                  const spotDiameter = Math.round((0.14 + sizeNorm * 0.72) * maxPhotoDisp * 1.4);
                  const accentColor = light.useCustomColor
                    ? light.color
                    : light.type === 'directional'
                    ? '#38BDF8'
                    : light.type === 'rim'
                    ? '#A78BFA'
                    : light.type === 'backlight'
                    ? '#FB923C'
                    : '#FBBF24';

                  return (
                    <React.Fragment key={light.id}>
                      {/* Spot or Backlight area boundary circle */}
                      {isSel && light.enabled && (light.type === 'spot' || light.type === 'backlight') && (
                        <div
                          style={{
                            left: leftPct,
                            top: topPct,
                            width: spotDiameter,
                            height: spotDiameter,
                            borderColor: accentColor,
                          }}
                          className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-dashed pointer-events-none ${
                            light.type === 'backlight' ? 'opacity-45 ring-2 ring-inset ring-white/10' : 'opacity-55'
                          }`}
                        />
                      )}

                      {/* Directional angle arrow + draggable tip */}
                      {isSel && light.type === 'directional' && (
                        <div
                          style={{
                            left: leftPct,
                            top: topPct,
                            width: 78,
                            transform: `translateY(-50%) rotate(${light.angle}deg)`,
                            transformOrigin: '0 50%',
                          }}
                          className="absolute h-6 flex items-center pointer-events-none"
                        >
                          <div
                            style={{ backgroundColor: accentColor }}
                            className="w-full h-[2px] opacity-85 shadow-[0_0_6px_rgba(0,0,0,0.85)]"
                          />
                          <div
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              stageRef.current?.setPointerCapture(e.pointerId);
                              onSelectLight?.(light.id);
                              onLightDragStateChange?.(true);
                              dragStateRef.current = {
                                kind: 'light-angle',
                                lightId: light.id,
                                startClientX: e.clientX,
                                startClientY: e.clientY,
                                origX: light.x,
                                origY: light.y,
                                origW: 0,
                                origH: 0,
                                origRot: light.angle,
                              };
                            }}
                            style={{ borderColor: accentColor }}
                            title={`Obróć kierunek światła (${light.angle}°)`}
                            className="w-4 h-4 -ml-2 rounded-full bg-[#14141A] border-2 shadow-lg pointer-events-auto cursor-crosshair shrink-0 flex items-center justify-center hover:scale-125 transition-transform"
                          >
                            <span
                              style={{ backgroundColor: accentColor }}
                              className="w-1.5 h-1.5 rounded-full"
                            />
                          </div>
                        </div>
                      )}

                      {/* Main draggable light source bulb node */}
                      <button
                        type="button"
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          stageRef.current?.setPointerCapture(e.pointerId);
                          onSelectLight?.(light.id);
                          onLightDragStateChange?.(true);
                          dragStateRef.current = {
                            kind: 'light-pos',
                            lightId: light.id,
                            startClientX: e.clientX,
                            startClientY: e.clientY,
                            origX: light.x,
                            origY: light.y,
                            origW: 0,
                            origH: 0,
                            origRot: light.angle,
                          };
                        }}
                        style={{
                          left: leftPct,
                          top: topPct,
                          borderColor: isSel ? accentColor : 'rgba(255,255,255,0.45)',
                        }}
                        title={`Źródło światła ${idx + 1} (${light.intensity}%) — przeciągnij, aby przesunąć`}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full border-2 flex items-center justify-center shadow-[0_2px_10px_rgba(0,0,0,0.85)] pointer-events-auto cursor-grab active:cursor-grabbing transition-transform ${
                          isSel ? 'bg-[#181820] scale-110' : 'bg-[#141418]/85 hover:scale-105'
                        } ${!light.enabled ? 'opacity-45' : ''}`}
                      >
                        {light.type === 'spot' && (
                          <Sun className="w-3.5 h-3.5" style={{ color: accentColor }} />
                        )}
                        {light.type === 'directional' && (
                          <Compass className="w-3.5 h-3.5" style={{ color: accentColor }} />
                        )}
                        {light.type === 'rim' && (
                          <Sparkles className="w-3.5 h-3.5" style={{ color: accentColor }} />
                        )}
                        {light.type === 'backlight' && (
                          <Sunrise className="w-3.5 h-3.5" style={{ color: accentColor }} />
                        )}
                        <span className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full bg-[#111115] border border-[#32323E] text-[9px] font-mono-num font-bold text-white flex items-center justify-center">
                          {idx + 1}
                        </span>
                      </button>
                    </React.Fragment>
                  );
                })}
              </div>
            )}

            {/* Small Precision Transform Handles on Active Selected Layer */}
            {selectedLayer &&
              !selectedLayer.locked &&
              !showSplitOverlay &&
              !isHoldingOriginal &&
              !eyedropperActive &&
              !maskBrush.active && (
              <div
                style={{
                  left: selectedLayer.x * scale,
                  top: selectedLayer.y * scale,
                  width: selectedLayer.width * scale,
                  height: selectedLayer.height * scale,
                  transform: `translate(-50%, -50%) rotate(${selectedLayer.rotation}deg)`,
                }}
                className="absolute border border-[#3B82F6] pointer-events-none z-20"
              >
                {/* 8 Small Square Transform Handles (Corners + Mid-Edges) */}
                {(
                  [
                    { h: 'nw' as const, cls: '-top-1 -left-1 cursor-nwse-resize' },
                    { h: 'n' as const, cls: '-top-1 left-1/2 -translate-x-1/2 cursor-ns-resize' },
                    { h: 'ne' as const, cls: '-top-1 -right-1 cursor-nesw-resize' },
                    { h: 'e' as const, cls: 'top-1/2 -right-1 -translate-y-1/2 cursor-ew-resize' },
                    { h: 'se' as const, cls: '-bottom-1 -right-1 cursor-nwse-resize' },
                    { h: 's' as const, cls: '-bottom-1 left-1/2 -translate-x-1/2 cursor-ns-resize' },
                    { h: 'sw' as const, cls: '-bottom-1 -left-1 cursor-nesw-resize' },
                    { h: 'w' as const, cls: 'top-1/2 -left-1 -translate-y-1/2 cursor-ew-resize' },
                  ] as const
                ).map(({ h, cls }) => (
                  <div
                    key={h}
                    onPointerDown={(e) => handleTransformHandleDown(e, selectedLayer, h)}
                    className={`absolute w-2.5 h-2.5 bg-white border-[1.5px] border-[#2563EB] rounded-[1px] shadow pointer-events-auto ${cls}`}
                  />
                ))}

                {/* Prominent Top Rotation Handle on Selection Frame */}
                <div className="absolute -top-9 left-1/2 -translate-x-1/2 flex flex-col items-center pointer-events-none">
                  {isRotatingLayer && (
                    <div className="mb-1 px-1.5 py-0.5 rounded bg-[#2563EB] text-white font-mono-num text-[10px] font-semibold shadow-md whitespace-nowrap">
                      {selectedLayer.rotation}°
                    </div>
                  )}
                  <div
                    onPointerDown={(e) => handleTransformHandleDown(e, selectedLayer, 'rotate')}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      onUpdateLayer(selectedLayer.id, { rotation: 0 });
                      onCommitHistory();
                    }}
                    className={`w-6 h-6 rounded-full border-[1.5px] flex items-center justify-center shadow-md pointer-events-auto cursor-grab active:cursor-grabbing transition-transform hover:scale-110 ${
                      isRotatingLayer
                        ? 'bg-[#2563EB] border-white text-white scale-110'
                        : 'bg-white border-[#2563EB] text-[#1D4ED8]'
                    }`}
                    title="Obróć swobodnie (Shift = co 15°, dwuklik = 0°)"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                  </div>
                  <div className="w-[1.5px] h-2.5 bg-[#3B82F6]" />
                </div>

                {/* On-Canvas Action Bar & Dimension Readout below Selection Frame */}
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute -bottom-9 left-1/2 -translate-x-1/2 flex items-center gap-1 px-1.5 py-1 rounded-md bg-[#14141A]/95 border border-[#2F2F3B] shadow-xl pointer-events-auto whitespace-nowrap"
                >
                  <span className="px-1 font-mono-num text-[10px] text-[#D4D4D8]">
                    {Math.round(selectedLayer.width)}×{Math.round(selectedLayer.height)}
                    {selectedLayer.rotation !== 0 ? ` · ${selectedLayer.rotation}°` : ''}
                  </span>
                  {selectedLayer.type === 'photo' && (
                    <>
                      <span className="w-[1px] h-3.5 bg-[#2C2C36]" />
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onStartMaskEdit(selectedLayer.id, true);
                        }}
                        title="Maska warstwy — ukryj lub odkryj fragmenty pędzlem"
                        className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[#2563EB]/25 text-[10px] font-medium text-[#D4D4D8] hover:text-[#34D399] transition-colors cursor-pointer"
                      >
                        <Paintbrush className="w-3 h-3" />
                        Maska
                      </button>
                    </>
                  )}
                  {(selectedLayer.type === 'text' ||
                    selectedLayer.type === 'element' ||
                    layers.length > 1) && (
                    <>
                      <span className="w-[1px] h-3.5 bg-[#2C2C36]" />
                      {onDuplicateLayer && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDuplicateLayer(selectedLayer.id);
                          }}
                          title="Duplikuj warstwę na płótnie (Ctrl+C / Ctrl+V)"
                          className="p-1 rounded hover:bg-[#2563EB]/25 text-[#D4D4D8] hover:text-[#60A5FA] transition-colors cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                      )}
                      {onDeleteLayer && (selectedLayer.type !== 'photo' || layers.length > 1) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDeleteLayer(selectedLayer.id);
                          }}
                          title="Usuń warstwę z płótna (Del)"
                          className="p-1 rounded hover:bg-red-500/20 text-[#D4D4D8] hover:text-red-400 transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Inline Double-Click Text Editor Overlay */}
            {editingTextId && (() => {
              const tLayer = layers.find((l): l is TextLayer => l.id === editingTextId && l.type === 'text');
              if (!tLayer) return null;
              return (
                <div
                  style={{
                    left: tLayer.x * scale,
                    top: tLayer.y * scale,
                    transform: 'translate(-50%, -50%)',
                  }}
                  className="absolute z-40"
                >
                  <textarea
                    autoFocus
                    rows={2}
                    value={tLayer.text}
                    onChange={(e) => onUpdateLayer(tLayer.id, { text: e.target.value })}
                    onBlur={() => {
                      setEditingTextId(null);
                      onCommitHistory();
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        setEditingTextId(null);
                        onCommitHistory();
                      }
                    }}
                    className="min-w-[220px] px-3 py-2 text-[14px] text-center bg-[#121216]/95 border-2 border-[#3B82F6] rounded-md text-white shadow-2xl focus:outline-none"
                  />
                </div>
              );
            })()}
          </div>
        )}

        {/* Active Layer Mask Brush Bar & Circular Brush Cursor */}
        {maskBrush.active && activeMaskLayer && (
          <div className="fixed top-[104px] left-1/2 -translate-x-1/2 z-40 px-3 py-2 rounded-xl bg-[#15151C]/95 border border-[#3B82F6] shadow-2xl flex items-center gap-2.5 text-[11px] text-[#ECECEF] max-w-[92vw] overflow-x-auto">
            <div className="flex items-center gap-1.5 pr-2 border-r border-[#2C2C38] shrink-0">
              <Paintbrush className="w-3.5 h-3.5 text-[#38BDF8]" />
              <span className="font-semibold text-white max-w-[110px] truncate">
                {activeMaskLayer.name}
              </span>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => onUpdateMaskBrush({ mode: 'hide' })}
                className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                  maskBrush.mode === 'hide'
                    ? 'bg-[#EF4444]/25 border-[#EF4444] text-[#FCA5A5]'
                    : 'bg-[#1D1D26] border-[#2E2E3A] text-[#A1A1AA] hover:text-white'
                }`}
                title="Ukryj fragmenty zdjęcia (skrót: X)"
              >
                Ukryj
              </button>
              <button
                type="button"
                onClick={() => onUpdateMaskBrush({ mode: 'reveal' })}
                className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer ${
                  maskBrush.mode === 'reveal'
                    ? 'bg-[#10B981]/25 border-[#10B981] text-[#6EE7B7]'
                    : 'bg-[#1D1D26] border-[#2E2E3A] text-[#A1A1AA] hover:text-white'
                }`}
                title="Odkryj fragmenty zdjęcia (skrót: X)"
              >
                Odkryj
              </button>
            </div>

            <div className="flex items-center gap-1.5 pl-1 shrink-0">
              <span className="text-[#A1A1AA] text-[10.5px]">Rozmiar</span>
              <input
                type="range"
                min={8}
                max={300}
                value={maskBrush.size}
                onChange={(e) => onUpdateMaskBrush({ size: Number(e.target.value) })}
                className="lr-slider w-20"
                title="Rozmiar pędzla ([ / ])"
              />
              <span className="font-mono-num text-[10.5px] text-[#93C5FD] w-10">
                {maskBrush.size}px
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[#A1A1AA] text-[10.5px]">Twardość</span>
              <input
                type="range"
                min={0}
                max={100}
                value={maskBrush.hardness}
                onChange={(e) => onUpdateMaskBrush({ hardness: Number(e.target.value) })}
                className="lr-slider w-16"
              />
              <span className="font-mono-num text-[10.5px] text-[#D4D4D8] w-8">
                {maskBrush.hardness}%
              </span>
            </div>

            <button
              type="button"
              onClick={() => onUpdateMaskBrush({ showOverlay: !maskBrush.showOverlay })}
              className={`flex items-center gap-1 px-2 py-1 rounded border text-[10.5px] shrink-0 cursor-pointer ${
                maskBrush.showOverlay
                  ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#FCA5A5]'
                  : 'bg-[#1D1D26] border-[#2E2E3A] text-[#A1A1AA] hover:text-white'
              }`}
              title="Pokaż ukryty obszar maski na czerwono"
            >
              <Eye className="w-3 h-3" />
              Podgląd
            </button>

            <button
              type="button"
              onClick={() => onInvertMask(activeMaskLayer.id)}
              className="flex items-center gap-1 px-2 py-1 rounded bg-[#1D1D26] hover:bg-[#272734] border border-[#2E2E3A] text-[10.5px] text-[#D4D4D8] shrink-0 cursor-pointer"
              title="Odwróć maskę"
            >
              <Contrast className="w-3 h-3" />
              Odwróć
            </button>

            <button
              type="button"
              onClick={() => onUpdateMaskBrush({ active: false })}
              className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[11px] font-semibold text-white shrink-0 cursor-pointer"
            >
              Gotowe (Esc)
            </button>
          </div>
        )}

        {maskBrush.active && brushCursor && (
          <div
            style={{
              left: brushCursor.clientX,
              top: brushCursor.clientY,
              width: Math.max(8, maskBrush.size * scale),
              height: Math.max(8, maskBrush.size * scale),
              transform: 'translate(-50%, -50%)',
            }}
            className={`pointer-events-none fixed z-50 rounded-full border-2 shadow-[0_0_0_1px_rgba(0,0,0,0.75)] ${
              maskBrush.mode === 'hide' ? 'border-[#F87171]' : 'border-[#34D399]'
            }`}
          />
        )}

        {/* Active Adjustment Mask Brush Bar & Cursor */}
        {adjustmentBrush?.active && adjustmentBrush.maskId && (
          <div className="fixed top-[104px] left-1/2 -translate-x-1/2 z-40 px-3 py-2 rounded-xl bg-[#15151C]/95 border border-[#38BDF8] shadow-2xl flex items-center gap-2.5 text-[11px] text-[#ECECEF]">
            <span className="font-semibold text-white">Pędzel korekcyjny</span>
            <button
              type="button"
              onClick={() => onUpdateAdjBrush?.({ mode: 'paint' })}
              className={`px-2 py-1 rounded border text-[11px] cursor-pointer ${
                adjustmentBrush.mode === 'paint'
                  ? 'bg-[#10B981]/25 border-[#10B981] text-[#6EE7B7]'
                  : 'bg-[#1D1D26] border-[#2E2E3A] text-[#A1A1AA]'
              }`}
            >
              Dodaj
            </button>
            <button
              type="button"
              onClick={() => onUpdateAdjBrush?.({ mode: 'erase' })}
              className={`px-2 py-1 rounded border text-[11px] cursor-pointer ${
                adjustmentBrush.mode === 'erase'
                  ? 'bg-[#EF4444]/25 border-[#EF4444] text-[#FCA5A5]'
                  : 'bg-[#1D1D26] border-[#2E2E3A] text-[#A1A1AA]'
              }`}
            >
              Wymaż
            </button>
            <input
              type="range"
              min={8}
              max={260}
              value={adjustmentBrush.size}
              onChange={(e) => onUpdateAdjBrush?.({ size: Number(e.target.value) })}
              className="lr-slider w-20"
            />
            <span className="font-mono-num text-[10.5px] text-[#93C5FD] w-10">
              {adjustmentBrush.size}px
            </span>
            <button
              type="button"
              onClick={() => onUpdateAdjBrush?.({ active: false, maskId: null })}
              className="px-2.5 py-1 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[11px] font-semibold text-white cursor-pointer"
            >
              Gotowe
            </button>
          </div>
        )}

        {(adjustmentBrush?.active || restorationBrushActive) && brushCursor && (
          <div
            style={{
              left: brushCursor.clientX,
              top: brushCursor.clientY,
              width: Math.max(
                8,
                (restorationBrushActive ? restorationBrushSize : adjustmentBrush?.size ?? 48) * scale
              ),
              height: Math.max(
                8,
                (restorationBrushActive ? restorationBrushSize : adjustmentBrush?.size ?? 48) * scale
              ),
              transform: 'translate(-50%, -50%)',
            }}
            className={`pointer-events-none fixed z-50 rounded-full border-2 shadow-[0_0_0_1px_rgba(0,0,0,0.75)] ${
              restorationBrushActive ? 'border-[#EF4444]' : 'border-[#38BDF8]'
            }`}
          />
        )}

        {/* Active Eyedropper Top Banner & Live Floating Color Loupe */}
        {eyedropperActive && (
          <div className="fixed top-[104px] left-1/2 -translate-x-1/2 z-40 px-3.5 py-2 rounded-lg bg-[#16161C]/95 border border-[#3B82F6] shadow-2xl flex items-center gap-3 text-[11px] text-[#ECECEF]">
            <Pipette className="w-3.5 h-3.5 text-[#60A5FA] shrink-0" />
            <span>Najedź na zdjęcie i kliknij, aby pobrać kolor tła</span>
            <button
              type="button"
              onClick={() => onCancelEyedropper?.()}
              className="flex items-center gap-1 px-2 py-0.5 rounded bg-[#262632] hover:bg-[#343444] text-[10px] text-[#D4D4D8] hover:text-white cursor-pointer"
            >
              <X className="w-3 h-3" />
              Anuluj (Esc)
            </button>
          </div>
        )}

        {eyedropperActive && hoverSample && (
          <div
            style={{
              left: hoverSample.clientX + 18,
              top: hoverSample.clientY - 26,
            }}
            className="pointer-events-none fixed z-50 flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-[#121216]/95 border border-[#3B82F6] shadow-2xl"
          >
            <span
              className="w-6 h-6 rounded-full border-2 border-white/80 shadow-inner shrink-0"
              style={{ backgroundColor: hoverSample.hex }}
            />
            <div className="leading-tight">
              <div className="font-mono-num text-[11px] font-bold text-white">
                {hoverSample.hex}
              </div>
              <div className="font-mono-num text-[9px] text-[#A1A1AA]">
                RGB({hoverSample.r}, {hoverSample.g}, {hoverSample.b})
              </div>
            </div>
          </div>
        )}

        {/* Transient Zoom Readout HUD */}
        {zoomHudVisible && (
          <div className="pointer-events-none fixed bottom-[106px] right-[332px] z-30 px-3 py-1.5 rounded-md bg-[#16161B]/95 border border-[#32323E] shadow-xl flex items-center gap-2 text-[11px] text-[#E4E4E7]">
            <span className="font-mono-num font-semibold text-[#60A5FA]">
              {Math.round(scale * 100)}%
            </span>
            <span className="text-[#71717A]">·</span>
            <span className="text-[#A1A1AA]">Shift + Scroll</span>
          </div>
        )}

        {/* Busy AI Processing Overlay (Usuń tło / Wyodrębnij warstwy) */}
        {isBusy && (
          <div className="absolute inset-0 z-40 bg-black/65 flex items-center justify-center p-4">
            <div className="w-full max-w-xs bg-[#1A1A20] border border-[#2F2F38] rounded-xl p-5 space-y-3 shadow-2xl">
              <div className="flex items-center gap-2.5">
                <Loader2 className="w-4 h-4 text-[#3B82F6] animate-spin shrink-0" />
                <span className="text-[13px] font-semibold text-white">
                  {busyProgress?.stage || 'Przetwarzanie AI...'}
                </span>
              </div>
              <div className="w-full h-1.5 bg-[#272730] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#3B82F6] transition-all duration-200"
                  style={{ width: `${busyProgress?.percent ?? 45}%` }}
                />
              </div>
              <div className="flex items-center justify-between font-mono-num text-[11px] text-[#8E8E98]">
                <span>Silnik AI Studio</span>
                <span>{busyProgress?.percent ?? 45}%</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
