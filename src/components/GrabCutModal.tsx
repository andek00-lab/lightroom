import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BoxSelect,
  Check,
  Eraser,
  Eye,
  Loader2,
  Paintbrush,
  RotateCcw,
  Scissors,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { PhotoLayer } from '../types/editor';
import { StudioSlider } from './StudioSlider';
import {
  GrabCutRectNorm,
  GrabCutRefinementOptions,
  GrabCutSession,
  createGrabCutSession,
  initOpenCv,
  pushSeedSnapshot,
  refineGrabCutAlpha,
  renderRefinedCutoutToCanvas,
  renderRefinedMaskToDataUrl,
  runGrabCutWithBrushSeeds,
  runGrabCutWithRect,
  stampSeedStroke,
  undoSeedStroke,
} from '../engine/grabCutRemoval';

interface GrabCutModalProps {
  isOpen: boolean;
  targetLayer: PhotoLayer | null;
  onClose: () => void;
  onApplyMask: (layerId: string, maskDataUrl: string) => void;
}

type GrabCutTool = 'rect' | 'keep' | 'remove';
type PreviewBgMode = 'checkerboard' | 'white' | 'dark';

export const GrabCutModal: React.FC<GrabCutModalProps> = ({
  isOpen,
  targetLayer,
  onClose,
  onApplyMask,
}) => {
  const [tool, setTool] = useState<GrabCutTool>('rect');
  const [previewBg, setPreviewBg] = useState<PreviewBgMode>('checkerboard');
  const [showGhostOriginal, setShowGhostOriginal] = useState(false);

  const [iterations, setIterations] = useState(5);
  const [brushSize, setBrushSize] = useState(24);
  const [refine, setRefine] = useState<GrabCutRefinementOptions>({
    smooth: 2,
    feather: 1,
    defringe: 35,
    alphaMatting: true,
  });

  const [isInitializing, setIsInitializing] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [hasGrabCutNative, setHasGrabCutNative] = useState(true);
  const [hasSegmentation, setHasSegmentation] = useState(false);
  const [canUndoStroke, setCanUndoStroke] = useState(false);
  const [engineLabel, setEngineLabel] = useState<string>('OpenCV.js GrabCut');

  const [origPreviewUrl, setOrigPreviewUrl] = useState<string>('');
  const [workDims, setWorkDims] = useState<{ w: number; h: number }>({ w: 640, h: 480 });
  const [stageViewport, setStageViewport] = useState<{ w: number; h: number }>({ w: 640, h: 480 });
  const [rectBox, setRectBox] = useState<GrabCutRectNorm | null>(null);
  const [cursorPos, setCursorPos] = useState<{ x: number; y: number; visible: boolean }>({
    x: 0,
    y: 0,
    visible: false,
  });

  const sessionRef = useRef<GrabCutSession | null>(null);
  const latestAlphaRef = useRef<Float32Array | null>(null);
  const cutoutCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const strokeOverlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const stageBoxRef = useRef<HTMLDivElement | null>(null);

  const dragModeRef = useRef<
    | { kind: 'rect'; startU: number; startV: number }
    | { kind: 'brush'; mode: 'keep' | 'remove'; lastU: number; lastV: number }
    | null
  >(null);

  // Track exact available preview viewport dimensions for crisp aspect-ratio fit
  useEffect(() => {
    if (!isOpen) return;
    const el = stageContainerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const pad = 40;
      setStageViewport({
        w: Math.max(180, rect.width - pad),
        h: Math.max(180, rect.height - pad),
      });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [isOpen]);

  // Close modal on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  // Render current refined alpha onto cutout canvas
  const refreshCutoutPreview = useCallback(() => {
    const session = sessionRef.current;
    const canvas = cutoutCanvasRef.current;
    if (!session || !canvas) return;

    if (!session.hasSegmentation) {
      // Draw untouched working original image
      if (canvas.width !== session.workWidth || canvas.height !== session.workHeight) {
        canvas.width = session.workWidth;
        canvas.height = session.workHeight;
      }
      const ctx = canvas.getContext('2d')!;
      const imgData = new ImageData(
        new Uint8ClampedArray(session.rgba),
        session.workWidth,
        session.workHeight
      );
      ctx.putImageData(imgData, 0, 0);
      latestAlphaRef.current = null;
      return;
    }

    const alpha = refineGrabCutAlpha(session, refine);
    latestAlphaRef.current = alpha;
    renderRefinedCutoutToCanvas(session, alpha, canvas);
  }, [refine]);

  // Clear temporary brush overlay canvas
  const clearStrokeOverlay = useCallback(() => {
    const ov = strokeOverlayCanvasRef.current;
    if (!ov) return;
    const ctx = ov.getContext('2d');
    ctx?.clearRect(0, 0, ov.width, ov.height);
  }, []);

  // Load original untouched photo into GrabCut session and warm up OpenCV.js WASM locally
  useEffect(() => {
    if (!isOpen || !targetLayer) return;

    let cancelled = false;
    setTool('rect');
    setHasSegmentation(false);
    setCanUndoStroke(false);
    setRectBox(null);
    latestAlphaRef.current = null;
    sessionRef.current = null;
    setIsInitializing(true);

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = async () => {
      if (cancelled) return;
      const session = createGrabCutSession(img, targetLayer.cropBox);
      sessionRef.current = session;
      setWorkDims({ w: session.workWidth, h: session.workHeight });

      // Generate local data URL for optional ghost original background overlay
      const tmp = document.createElement('canvas');
      tmp.width = session.workWidth;
      tmp.height = session.workHeight;
      const tctx = tmp.getContext('2d')!;
      tctx.putImageData(
        new ImageData(new Uint8ClampedArray(session.rgba), session.workWidth, session.workHeight),
        0,
        0
      );
      setOrigPreviewUrl(tmp.toDataURL('image/png'));

      const { hasGrabCut } = await initOpenCv();
      if (cancelled) return;
      setHasGrabCutNative(hasGrabCut);
      setEngineLabel(hasGrabCut ? 'OpenCV.js GrabCut' : 'Klasyczna segmentacja GMM');
      setIsInitializing(false);

      requestAnimationFrame(() => {
        if (!cancelled) {
          refreshCutoutPreview();
          clearStrokeOverlay();
        }
      });
    };
    img.onerror = () => {
      if (!cancelled) setIsInitializing(false);
    };
    img.src = targetLayer.imageSrc;

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, targetLayer?.id, targetLayer?.imageSrc]);

  // Live 60fps preview update whenever edge sliders (Wygładzanie, Feather, Defringe, Alpha Matting) change
  useEffect(() => {
    if (!isOpen || !sessionRef.current) return;
    refreshCutoutPreview();
  }, [isOpen, refine, refreshCutoutPreview]);

  const clientToNorm = (clientX: number, clientY: number) => {
    const box = stageBoxRef.current?.getBoundingClientRect();
    if (!box || box.width <= 0 || box.height <= 0) {
      return { u: 0.5, v: 0.5, localX: 0, localY: 0, boxW: 1, boxH: 1 };
    }
    const localX = Math.max(0, Math.min(box.width, clientX - box.left));
    const localY = Math.max(0, Math.min(box.height, clientY - box.top));
    return {
      u: localX / box.width,
      v: localY / box.height,
      localX,
      localY,
      boxW: box.width,
      boxH: box.height,
    };
  };

  const drawOverlayStroke = (
    fromNorm: { u: number; v: number },
    toNorm: { u: number; v: number },
    radiusWorkPx: number,
    mode: 'keep' | 'remove'
  ) => {
    const ov = strokeOverlayCanvasRef.current;
    const session = sessionRef.current;
    if (!ov || !session) return;
    if (ov.width !== session.workWidth || ov.height !== session.workHeight) {
      ov.width = session.workWidth;
      ov.height = session.workHeight;
    }
    const ctx = ov.getContext('2d')!;
    ctx.save();
    ctx.strokeStyle = mode === 'keep' ? 'rgba(16, 185, 129, 0.7)' : 'rgba(239, 68, 68, 0.7)';
    ctx.lineWidth = Math.max(3, radiusWorkPx * 2);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(fromNorm.u * session.workWidth, fromNorm.v * session.workHeight);
    ctx.lineTo(toNorm.u * session.workWidth, toNorm.v * session.workHeight);
    ctx.stroke();
    ctx.restore();
  };

  const executeRectGrabCut = async (rect: GrabCutRectNorm, iters = iterations) => {
    const session = sessionRef.current;
    if (!session) return;
    setIsProcessing(true);
    try {
      await runGrabCutWithRect(session, rect, iters);
      setHasSegmentation(true);
      setCanUndoStroke(false);
      setEngineLabel(
        session.engineUsed === 'opencv-grabcut'
          ? 'OpenCV.js GrabCut'
          : 'Klasyczna segmentacja GMM'
      );
      refreshCutoutPreview();
    } finally {
      setIsProcessing(false);
    }
  };

  const executeBrushGrabCut = async (iters = Math.min(4, iterations)) => {
    const session = sessionRef.current;
    if (!session) return;
    setIsProcessing(true);
    try {
      await runGrabCutWithBrushSeeds(session, iters);
      setHasSegmentation(true);
      clearStrokeOverlay();
      refreshCutoutPreview();
    } finally {
      setIsProcessing(false);
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isInitializing || isProcessing || !sessionRef.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const pt = clientToNorm(e.clientX, e.clientY);

    if (tool === 'rect') {
      dragModeRef.current = { kind: 'rect', startU: pt.u, startV: pt.v };
      setRectBox({ x: pt.u, y: pt.v, w: 0, h: 0 });
      return;
    }

    const session = sessionRef.current;
    pushSeedSnapshot(session);
    setCanUndoStroke(session.seedHistory.length > 0);
    const radiusWork = Math.max(
      2,
      (brushSize / 2) * (session.workWidth / Math.max(1, pt.boxW))
    );
    const mode = tool === 'keep' ? 'keep' : 'remove';
    stampSeedStroke(session, { u: pt.u, v: pt.v }, { u: pt.u, v: pt.v }, radiusWork, mode);
    drawOverlayStroke({ u: pt.u, v: pt.v }, { u: pt.u, v: pt.v }, radiusWork, mode);
    dragModeRef.current = { kind: 'brush', mode, lastU: pt.u, lastV: pt.v };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const pt = clientToNorm(e.clientX, e.clientY);
    setCursorPos({ x: pt.localX, y: pt.localY, visible: true });

    const drag = dragModeRef.current;
    const session = sessionRef.current;
    if (!drag || !session) return;

    if (drag.kind === 'rect') {
      const x = Math.min(drag.startU, pt.u);
      const y = Math.min(drag.startV, pt.v);
      const w = Math.abs(pt.u - drag.startU);
      const h = Math.abs(pt.v - drag.startV);
      setRectBox({ x, y, w, h });
      return;
    }

    const radiusWork = Math.max(
      2,
      (brushSize / 2) * (session.workWidth / Math.max(1, pt.boxW))
    );
    stampSeedStroke(
      session,
      { u: drag.lastU, v: drag.lastV },
      { u: pt.u, v: pt.v },
      radiusWork,
      drag.mode
    );
    drawOverlayStroke(
      { u: drag.lastU, v: drag.lastV },
      { u: pt.u, v: pt.v },
      radiusWork,
      drag.mode
    );
    drag.lastU = pt.u;
    drag.lastV = pt.v;
  };

  const handlePointerUp = async (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragModeRef.current;
    dragModeRef.current = null;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (!drag) return;

    if (drag.kind === 'rect') {
      const pt = clientToNorm(e.clientX, e.clientY);
      const x = Math.min(drag.startU, pt.u);
      const y = Math.min(drag.startV, pt.v);
      const w = Math.abs(pt.u - drag.startU);
      const h = Math.abs(pt.v - drag.startV);
      if (w < 0.03 || h < 0.03) {
        setRectBox(sessionRef.current?.lastRect ?? null);
        return;
      }
      const nextRect = { x, y, w, h };
      setRectBox(nextRect);
      await executeRectGrabCut(nextRect, iterations);
      return;
    }

    await executeBrushGrabCut(Math.min(4, iterations));
  };

  const handleUndoLastStroke = async () => {
    const session = sessionRef.current;
    if (!session || isProcessing) return;
    if (!undoSeedStroke(session)) return;
    setCanUndoStroke(session.seedHistory.length > 0);
    if (session.lastRect) {
      const savedSeeds = new Uint8Array(session.userBrushSeeds);
      const savedHistory = session.seedHistory.map((h) => new Uint8Array(h));
      await runGrabCutWithRect(session, session.lastRect, iterations);
      session.userBrushSeeds.set(savedSeeds);
      session.seedHistory = savedHistory;
      if (savedSeeds.some((v) => v !== 0)) {
        await runGrabCutWithBrushSeeds(session, Math.min(4, iterations));
      }
      refreshCutoutPreview();
    } else {
      await executeBrushGrabCut(Math.min(4, iterations));
    }
  };

  const handleResetAll = () => {
    const session = sessionRef.current;
    if (!session || isProcessing) return;
    session.cvMaskData.fill(0);
    session.userBrushSeeds.fill(0);
    session.seedHistory = [];
    session.rawBinaryAlpha.fill(1);
    session.hasSegmentation = false;
    session.lastRect = null;
    setHasSegmentation(false);
    setCanUndoStroke(false);
    setRectBox(null);
    setTool('rect');
    clearStrokeOverlay();
    refreshCutoutPreview();
  };

  const handleApply = () => {
    const session = sessionRef.current;
    const alpha = latestAlphaRef.current;
    if (!session || !alpha || !targetLayer || !session.hasSegmentation) return;
    const maskUrl = renderRefinedMaskToDataUrl(
      alpha,
      session.workWidth,
      session.workHeight,
      targetLayer.width,
      targetLayer.height
    );
    onApplyMask(targetLayer.id, maskUrl);
  };

  if (!isOpen || !targetLayer) return null;

  const previewBgClass =
    previewBg === 'checkerboard'
      ? 'checkerboard-bg'
      : previewBg === 'white'
      ? 'bg-white'
      : 'bg-[#121215]';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[86vh] max-h-[820px] bg-[#16161B] border border-[#2C2C36] rounded-xl overflow-hidden flex flex-col shadow-2xl">
        {/* Modal Header */}
        <div className="h-12 px-4 bg-[#1A1A21] border-b border-[#26262F] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-[#0EA5E9]/15 border border-[#38BDF8]/30 flex items-center justify-center shrink-0">
              <Scissors className="w-4 h-4 text-[#38BDF8]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-[13px] font-semibold text-white truncate">
                  Usuń tło (bez AI) — {engineLabel}
                </h2>
                <span className="px-1.5 py-0.5 rounded bg-[#10B981]/15 border border-[#10B981]/30 text-[10px] font-medium text-[#6EE7B7] shrink-0">
                  100% lokalnie · bez chmury
                </span>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-[#8E8E98] hover:text-white rounded-md hover:bg-[#25252E] transition-colors cursor-pointer"
            aria-label="Zamknij"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Main Body: Left Preview Stage + Right Controls */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Preview Workspace */}
          <div className="flex-1 flex flex-col min-w-0 bg-[#0F0F12]">
            {/* Top Preview Toolbar */}
            <div className="px-3.5 py-2 bg-[#141419] border-b border-[#24242D] flex items-center justify-between gap-2 flex-wrap shrink-0">
              {/* Tools */}
              <div className="flex items-center gap-1 bg-[#101014] p-1 rounded-md border border-[#262630]">
                <button
                  type="button"
                  onClick={() => setTool('rect')}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    tool === 'rect'
                      ? 'bg-[#2563EB] text-white'
                      : 'text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  <BoxSelect className="w-3.5 h-3.5" />
                  Prostokąt
                </button>
                <button
                  type="button"
                  onClick={() => setTool('keep')}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    tool === 'keep'
                      ? 'bg-[#059669] text-white'
                      : 'text-[#A1A1AA] hover:text-[#6EE7B7]'
                  }`}
                >
                  <Paintbrush className="w-3.5 h-3.5" />
                  Zachowaj
                </button>
                <button
                  type="button"
                  onClick={() => setTool('remove')}
                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                    tool === 'remove'
                      ? 'bg-[#DC2626] text-white'
                      : 'text-[#A1A1AA] hover:text-[#FCA5A5]'
                  }`}
                >
                  <Eraser className="w-3.5 h-3.5" />
                  Usuń
                </button>
              </div>

              {/* Undo / Reset */}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!canUndoStroke || isProcessing}
                  onClick={handleUndoLastStroke}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-[#1D1D24] hover:bg-[#272732] border border-[#2D2D38] disabled:opacity-35 text-[11px] text-[#D4D4D8] cursor-pointer"
                  title="Cofnij ostatnie pociągnięcie pędzlem"
                >
                  <Undo2 className="w-3 h-3" />
                  Cofnij pędzel
                </button>
                <button
                  type="button"
                  disabled={!hasSegmentation || isProcessing}
                  onClick={handleResetAll}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-[#1D1D24] hover:bg-[#272732] border border-[#2D2D38] disabled:opacity-35 text-[11px] text-[#D4D4D8] cursor-pointer"
                  title="Resetuj zaznaczenie i maskę"
                >
                  <RotateCcw className="w-3 h-3" />
                  Resetuj
                </button>
              </div>

              {/* Preview Background Switcher (Szachownica / Białe / Ciemne) */}
              <div className="flex items-center gap-2">
                {hasSegmentation && (
                  <button
                    type="button"
                    onClick={() => setShowGhostOriginal((v) => !v)}
                    className={`flex items-center gap-1 px-2 py-1 rounded border text-[11px] transition-colors cursor-pointer ${
                      showGhostOriginal
                        ? 'bg-[#2563EB]/20 border-[#3B82F6] text-[#93C5FD]'
                        : 'bg-[#1D1D24] border-[#2D2D38] text-[#9A9AA6] hover:text-white'
                    }`}
                    title="Pokaż półprzezroczysty podgląd usuniętego tła podczas korekty"
                  >
                    <Eye className="w-3 h-3" />
                    Oryginał 25%
                  </button>
                )}

                <div className="flex items-center gap-0.5 bg-[#101014] p-0.5 rounded-md border border-[#262630]">
                  {(
                    [
                      { id: 'checkerboard', label: 'Szachownica' },
                      { id: 'white', label: 'Białe' },
                      { id: 'dark', label: 'Ciemne' },
                    ] as const
                  ).map((bg) => (
                    <button
                      key={bg.id}
                      type="button"
                      onClick={() => setPreviewBg(bg.id)}
                      className={`px-2 py-1 rounded text-[10px] font-medium transition-colors cursor-pointer ${
                        previewBg === bg.id
                          ? 'bg-[#2A2A35] text-white'
                          : 'text-[#8E8E98] hover:text-[#D4D4D8]'
                      }`}
                    >
                      {bg.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Canvas Stage Container */}
            <div
              ref={stageContainerRef}
              className="flex-1 relative flex items-center justify-center p-5 overflow-hidden select-none"
            >
              {(() => {
                const fitScale = Math.min(
                  stageViewport.w / Math.max(1, workDims.w),
                  stageViewport.h / Math.max(1, workDims.h)
                );
                const displayW = Math.max(120, Math.floor(workDims.w * fitScale));
                const displayH = Math.max(120, Math.floor(workDims.h * fitScale));
                return (
                  <div
                    ref={stageBoxRef}
                    onPointerDown={handlePointerDown}
                    onPointerMove={handlePointerMove}
                    onPointerUp={handlePointerUp}
                    onPointerLeave={() => setCursorPos((p) => ({ ...p, visible: false }))}
                    style={{ width: displayW, height: displayH }}
                    className={`relative shrink-0 shadow-2xl rounded-md overflow-hidden border border-[#2E2E3A] ${previewBgClass} ${
                      tool === 'rect' ? 'cursor-crosshair' : 'cursor-none'
                    }`}
                  >
                {/* Optional dimmed original image behind transparent regions to aid brush recovery */}
                {hasSegmentation && showGhostOriginal && origPreviewUrl && (
                  <img
                    src={origPreviewUrl}
                    alt=""
                    className="absolute inset-0 w-full h-full object-fill opacity-25 pointer-events-none"
                  />
                )}

                {/* Cutout / Original Image Canvas */}
                <canvas
                  ref={cutoutCanvasRef}
                  className="absolute inset-0 w-full h-full block pointer-events-none"
                />

                {/* Temporary Stroke Feedback Overlay Canvas */}
                <canvas
                  ref={strokeOverlayCanvasRef}
                  className="absolute inset-0 w-full h-full block pointer-events-none"
                />

                {/* Active GrabCut Selection Rectangle */}
                {rectBox && rectBox.w > 0 && rectBox.h > 0 && (
                  <div
                    style={{
                      left: `${rectBox.x * 100}%`,
                      top: `${rectBox.y * 100}%`,
                      width: `${rectBox.w * 100}%`,
                      height: `${rectBox.h * 100}%`,
                    }}
                    className={`absolute pointer-events-none border-2 ${
                      hasSegmentation
                        ? 'border-[#38BDF8]/55 border-dashed'
                        : 'border-[#38BDF8] shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]'
                    }`}
                  />
                )}

                {/* Initial Prompt Overlay before first rectangle */}
                {!hasSegmentation && !rectBox && !isInitializing && (
                  <div className="absolute inset-x-0 bottom-4 flex justify-center pointer-events-none">
                    <div className="px-3.5 py-1.5 rounded-md bg-[#121216]/90 border border-[#38BDF8]/40 text-[12px] text-[#E4E4E7] shadow-xl">
                      Kliknij i przeciągnij prostokąt wokół postaci lub głównego obiektu
                    </div>
                  </div>
                )}

                {/* Brush Cursor Ring */}
                {tool !== 'rect' && cursorPos.visible && (
                  <div
                    style={{
                      left: cursorPos.x,
                      top: cursorPos.y,
                      width: brushSize,
                      height: brushSize,
                    }}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2 pointer-events-none ${
                      tool === 'keep'
                        ? 'border-[#10B981] bg-[#10B981]/15'
                        : 'border-[#EF4444] bg-[#EF4444]/15'
                    }`}
                  />
                )}

                {/* Initializing / Processing WASM Spinner */}
                {(isInitializing || isProcessing) && (
                  <div className="absolute inset-0 bg-black/55 flex items-center justify-center pointer-events-none">
                    <div className="px-4 py-2.5 rounded-lg bg-[#1A1A22] border border-[#323240] flex items-center gap-2.5 text-[12px] text-white shadow-xl">
                      <Loader2 className="w-4 h-4 text-[#38BDF8] animate-spin" />
                      <span>
                        {isInitializing
                          ? 'Ładowanie lokalnego silnika OpenCV.js...'
                          : 'Segmentacja GrabCut (OpenCV.js)...'}
                      </span>
                    </div>
                  </div>
                )}
                  </div>
                );
              })()}
            </div>
          </div>

          {/* Right Parameters Panel */}
          <div className="w-[292px] bg-[#18181D] border-l border-[#26262F] flex flex-col shrink-0">
            <div className="flex-1 overflow-y-auto p-4 space-y-5">
              {/* Step 1: GrabCut Rectangle & Iterations */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[12px] font-semibold text-[#F4F4F5]">
                    1. Zaznaczenie (GrabCut)
                  </h3>
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${
                      hasSegmentation
                        ? 'bg-[#10B981]/15 text-[#6EE7B7]'
                        : 'bg-[#262630] text-[#9A9AA6]'
                    }`}
                  >
                    {hasSegmentation ? 'Gotowe' : 'Oczekuje'}
                  </span>
                </div>
                <p className="text-[11px] text-[#8E8E98] leading-relaxed">
                  Obrysuj obiekt prostokątem, aby algorytm {hasGrabCutNative ? 'GrabCut (OpenCV.js)' : 'segmentacji'} oddzielił go od tła.
                </p>
                <StudioSlider
                  label="Iteracje GrabCut"
                  value={iterations}
                  min={1}
                  max={8}
                  defaultValue={5}
                  onChange={(v) => setIterations(Math.round(v))}
                />
                {hasSegmentation && rectBox && (
                  <button
                    type="button"
                    disabled={isProcessing}
                    onClick={() => executeRectGrabCut(rectBox, iterations)}
                    className="w-full py-1.5 px-2.5 rounded bg-[#22222B] hover:bg-[#2B2B36] border border-[#32323E] text-[11px] font-medium text-[#E4E4E7] disabled:opacity-50 cursor-pointer"
                  >
                    Przelicz ponownie prostokąt
                  </button>
                )}
              </div>

              {/* Step 2: Correction Brushes */}
              <div className="border-t border-[#26262F] pt-4 space-y-2.5">
                <h3 className="text-[12px] font-semibold text-[#F4F4F5]">
                  2. Korekta pędzlami
                </h3>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setTool('keep')}
                    className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded border text-[11px] font-semibold transition-colors cursor-pointer ${
                      tool === 'keep'
                        ? 'bg-[#10B981]/20 border-[#10B981] text-[#6EE7B7]'
                        : 'bg-[#1E1E25] border-[#2C2C36] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    <Paintbrush className="w-3.5 h-3.5" />
                    Zachowaj
                  </button>
                  <button
                    type="button"
                    onClick={() => setTool('remove')}
                    className={`flex items-center justify-center gap-1.5 py-2 px-2 rounded border text-[11px] font-semibold transition-colors cursor-pointer ${
                      tool === 'remove'
                        ? 'bg-[#EF4444]/20 border-[#EF4444] text-[#FCA5A5]'
                        : 'bg-[#1E1E25] border-[#2C2C36] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    <Eraser className="w-3.5 h-3.5" />
                    Usuń
                  </button>
                </div>
                <StudioSlider
                  label="Rozmiar pędzla"
                  value={brushSize}
                  min={4}
                  max={120}
                  defaultValue={24}
                  unit="px"
                  onChange={(v) => setBrushSize(Math.round(v))}
                />
              </div>

              {/* Step 3: Edge Refinement & Alpha Matting */}
              <div className="border-t border-[#26262F] pt-4 space-y-3">
                <h3 className="text-[12px] font-semibold text-[#F4F4F5]">
                  3. Krawędzie i włosy
                </h3>

                <label className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-[#121216] border border-[#282832] cursor-pointer">
                  <div className="flex items-center gap-2 min-w-0">
                    <Sparkles className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                    <div>
                      <div className="text-[11px] font-medium text-[#ECECEF]">
                        Alpha Matting (włosy)
                      </div>
                      <div className="text-[10px] text-[#71717A]">
                        Lokalny filtr kierunkowy krawędzi
                      </div>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={refine.alphaMatting}
                    onChange={(e) =>
                      setRefine((prev) => ({ ...prev, alphaMatting: e.target.checked }))
                    }
                    className="accent-[#38BDF8] w-4 h-4 cursor-pointer"
                  />
                </label>

                <StudioSlider
                  label="Wygładzanie"
                  value={refine.smooth}
                  min={0}
                  max={10}
                  defaultValue={2}
                  onChange={(v) => setRefine((prev) => ({ ...prev, smooth: Math.round(v) }))}
                />

                <StudioSlider
                  label="Feather (rozmycie)"
                  value={refine.feather}
                  min={0}
                  max={20}
                  defaultValue={1}
                  unit="px"
                  onChange={(v) => setRefine((prev) => ({ ...prev, feather: Math.round(v) }))}
                />

                <StudioSlider
                  label="Usuwanie poświaty (Defringe)"
                  value={refine.defringe}
                  min={0}
                  max={100}
                  defaultValue={35}
                  unit="%"
                  onChange={(v) => setRefine((prev) => ({ ...prev, defringe: Math.round(v) }))}
                />
              </div>

              <div className="p-2.5 rounded-md bg-[#121216] border border-[#24242D] text-[10px] text-[#8E8E98] leading-relaxed">
                Wynik zostanie zapisany jako <strong className="text-[#D4D4D8]">niedestrukcyjna maska warstwy</strong>. Oryginalne zdjęcie pozostaje nienaruszone i w pełni edytowalne.
              </div>
            </div>

            {/* Footer Apply / Cancel */}
            <div className="p-3.5 bg-[#141419] border-t border-[#26262F] flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-2 rounded-md bg-[#22222A] hover:bg-[#2C2C36] text-[12px] font-medium text-[#D4D4D8] transition-colors cursor-pointer"
              >
                Anuluj
              </button>
              <button
                type="button"
                disabled={!hasSegmentation || isProcessing}
                onClick={handleApply}
                className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-40 text-[12px] font-semibold text-white transition-colors cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                Zastosuj maskę
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
