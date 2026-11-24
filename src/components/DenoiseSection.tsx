import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Columns2,
  Cpu,
  Loader2,
  RotateCcw,
  Sparkles,
  X,
  ZoomIn,
} from 'lucide-react';
import { DenoiseMode, FaceLandmarks } from '../types/editor';
import { CachedDenoiseResult, DenoiseProgress } from '../engine/denoiseEngine';
import { StudioSlider } from './StudioSlider';

interface DenoiseSectionProps {
  mode: DenoiseMode;
  amount: number;
  isProcessing: boolean;
  progress: DenoiseProgress | null;
  errorMessage: string | null;
  cachedResult: CachedDenoiseResult | null;
  sourceImageEl: HTMLImageElement | null;
  landmarks: FaceLandmarks;
  beforeAfterEnabled: boolean;
  isZoom100: boolean;
  onChangeMode: (mode: DenoiseMode) => void;
  onChangeAmount: (amount: number) => void;
  onApply: () => void;
  onReset: () => void;
  onCancel: () => void;
  onToggleBeforeAfter: () => void;
  onToggleZoom100: () => void;
  onCommitHistory: () => void;
}

export const DenoiseSection: React.FC<DenoiseSectionProps> = ({
  mode,
  amount,
  isProcessing,
  progress,
  errorMessage,
  cachedResult,
  sourceImageEl,
  landmarks,
  beforeAfterEnabled,
  isZoom100,
  onChangeMode,
  onChangeAmount,
  onApply,
  onReset,
  onCancel,
  onToggleBeforeAfter,
  onToggleZoom100,
  onCommitHistory,
}) => {
  const [showLoupe, setShowLoupe] = useState(false);
  const [splitPos, setSplitPos] = useState(50);
  const [focusNorm, setFocusNorm] = useState<{ x: number; y: number }>({ x: 0.5, y: 0.42 });
  const [dragAction, setDragAction] = useState<
    | null
    | { kind: 'split' }
    | { kind: 'pan'; startX: number; startY: number; startFocusX: number; startFocusY: number }
  >(null);

  const loupeCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Center initial 100% inspection crop near eyes/face when detected
  useEffect(() => {
    if (landmarks.detected) {
      setFocusNorm({
        x: Math.max(0.05, Math.min(0.95, landmarks.faceCenterX)),
        y: Math.max(0.05, Math.min(0.95, (landmarks.leftEyeY + landmarks.noseY) * 0.5)),
      });
    } else {
      setFocusNorm({ x: 0.5, y: 0.5 });
    }
  }, [sourceImageEl, landmarks.detected, landmarks.faceCenterX, landmarks.leftEyeY, landmarks.noseY]);

  // Auto-open 100% loupe preview once denoise result becomes ready
  useEffect(() => {
    if (cachedResult && amount > 0) {
      setShowLoupe(true);
    }
  }, [cachedResult, amount]);

  // Draw crisp 1:1 pixel (100% zoom) Before / After split preview inside loupe canvas
  useEffect(() => {
    if (!showLoupe) return;
    const canvas = loupeCanvasRef.current;
    if (!canvas || !sourceImageEl || sourceImageEl.naturalWidth === 0) return;

    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imgW = sourceImageEl.naturalWidth;
    const imgH = sourceImageEl.naturalHeight;

    // 1:1 native pixel window centered at focusNorm
    const sx = Math.max(0, Math.min(Math.max(0, imgW - w), Math.round(focusNorm.x * imgW - w / 2)));
    const sy = Math.max(0, Math.min(Math.max(0, imgH - h), Math.round(focusNorm.y * imgH - h / 2)));
    const sw = Math.min(w, imgW - sx);
    const sh = Math.min(h, imgH - sy);

    ctx.clearRect(0, 0, w, h);
    // Checkerboard base for transparent PNGs
    const cSz = 10;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#D4D4D8';
    for (let cy = 0; cy < h; cy += cSz) {
      for (let cx = 0; cx < w; cx += cSz) {
        if (((cx / cSz + cy / cSz) & 1) === 1) ctx.fillRect(cx, cy, cSz, cSz);
      }
    }

    const splitPx = Math.round((splitPos / 100) * w);

    // LEFT: Before (Original 1:1)
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, splitPx, h);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sourceImageEl, sx, sy, sw, sh, 0, 0, sw, sh);
    ctx.restore();

    // RIGHT: After (Original mixed with cached Denoise according to Amount 0..100)
    ctx.save();
    ctx.beginPath();
    ctx.rect(splitPx, 0, w - splitPx, h);
    ctx.clip();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sourceImageEl, sx, sy, sw, sh, 0, 0, sw, sh);
    if (cachedResult && amount > 0) {
      ctx.globalAlpha = Math.max(0, Math.min(1, amount / 100));
      ctx.drawImage(cachedResult.canvas, sx, sy, sw, sh, 0, 0, sw, sh);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }, [showLoupe, sourceImageEl, cachedResult, amount, splitPos, focusNorm]);

  // Interactive drag for split line & 1:1 pan
  useEffect(() => {
    if (!dragAction) return;
    const onMove = (e: MouseEvent) => {
      const canvas = loupeCanvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      if (dragAction.kind === 'split') {
        const pct = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 100;
        setSplitPos(Math.max(4, Math.min(96, pct)));
      } else if (sourceImageEl) {
        const dx = (e.clientX - dragAction.startX) / Math.max(1, sourceImageEl.naturalWidth);
        const dy = (e.clientY - dragAction.startY) / Math.max(1, sourceImageEl.naturalHeight);
        setFocusNorm({
          x: Math.max(0.05, Math.min(0.95, dragAction.startFocusX - dx * 1.4)),
          y: Math.max(0.05, Math.min(0.95, dragAction.startFocusY - dy * 1.4)),
        });
      }
    };
    const onUp = () => setDragAction(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragAction, sourceImageEl]);

  return (
    <div className="mt-2 pt-2.5 border-t border-[#24242B] space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-semibold text-[#F4F4F5] tracking-tight">
          Odszumianie
        </span>
        {cachedResult && cachedResult.mode === mode ? (
          <span
            className="text-[9px] font-mono-num px-1.5 py-0.5 rounded bg-[#102A22] border border-[#1E5B45] text-[#6EE7B7] truncate max-w-[165px]"
            title={`${cachedResult.engineLabel} · ${cachedResult.elapsedMs} ms`}
          >
            {mode === 'ai' ? 'NAFNet AI' : 'OpenCV'} · {cachedResult.elapsedMs} ms
          </span>
        ) : (
          <span className="text-[9px] font-mono-num text-[#71717A]">
            {mode === 'ai' ? 'NAFNet SIDD ONNX' : 'OpenCV Bilateral'}
          </span>
        )}
      </div>

      {/* Mode Selector: Standard (no AI) vs AI (NAFNet ONNX) */}
      <div className="grid grid-cols-2 gap-1 p-0.5 rounded-md bg-[#121215] border border-[#26262E]">
        <button
          type="button"
          disabled={isProcessing}
          onClick={() => onChangeMode('standard')}
          className={`py-1.5 px-2 rounded text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
            mode === 'standard'
              ? 'bg-[#2563EB] text-white font-semibold'
              : 'text-[#9A9AA6] hover:text-white'
          }`}
          title="Klasyczne odszumianie OpenCV YCrCb Bilateral bez AI"
        >
          <Cpu className="w-3 h-3 shrink-0" />
          <span>Standard</span>
        </button>
        <button
          type="button"
          disabled={isProcessing}
          onClick={() => onChangeMode('ai')}
          className={`py-1.5 px-2 rounded text-[11px] font-medium flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50 ${
            mode === 'ai'
              ? 'bg-[#2563EB] text-white font-semibold'
              : 'text-[#9A9AA6] hover:text-white'
          }`}
          title="Lokalny model neuronowy NAFNet-SIDD-width32 ONNX (MIT)"
        >
          <Sparkles className="w-3 h-3 shrink-0" />
          <span>AI (NAFNet)</span>
        </button>
      </div>

      {/* Amount 0..100 Slider (instant blend once cached) */}
      <StudioSlider
        label="Amount"
        value={amount}
        min={0}
        max={100}
        step={1}
        defaultValue={0}
        unit="%"
        onChange={onChangeAmount}
        onCommit={onCommitHistory}
      />

      {/* Quick Inspection Controls: Before / After + 100% Zoom */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => {
            setShowLoupe((v) => !v);
            onToggleBeforeAfter();
          }}
          className={`py-1.5 px-2 rounded border text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
            beforeAfterEnabled || showLoupe
              ? 'bg-[#1D3557]/50 border-[#3B82F6] text-[#BFDBFE]'
              : 'bg-[#151519] border-[#2A2A32] text-[#C4C4CE] hover:text-white'
          }`}
          title="Przełącz porównanie Przed / Po na płótnie oraz lupę 1:1"
        >
          <Columns2 className="w-3 h-3 shrink-0" />
          <span>Przed / Po</span>
        </button>
        <button
          type="button"
          onClick={() => {
            setShowLoupe(true);
            onToggleZoom100();
          }}
          className={`py-1.5 px-2 rounded border text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
            isZoom100
              ? 'bg-[#1D3557]/50 border-[#3B82F6] text-[#BFDBFE]'
              : 'bg-[#151519] border-[#2A2A32] text-[#C4C4CE] hover:text-white'
          }`}
          title="Powiększ płótno do 100% (1:1 pikseli) i włącz lupę szczegółów"
        >
          <ZoomIn className="w-3 h-3 shrink-0" />
          <span>Powiększenie 100%</span>
        </button>
      </div>

      {/* Interactive 1:1 (100% Pixel) Before / After Loupe Preview */}
      {showLoupe && sourceImageEl && (
        <div className="rounded-md border border-[#2C2C36] bg-[#101014] overflow-hidden">
          <div className="px-2 py-1 flex items-center justify-between bg-[#15151B] border-b border-[#24242D] text-[9px] text-[#9A9AA6]">
            <span>Lupa 100% (1:1) · Przeciągnij kadr lub suwak</span>
            <button
              type="button"
              onClick={() => setShowLoupe(false)}
              className="text-[#8E8E98] hover:text-white cursor-pointer"
              title="Ukryj lupę"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
          <div
            className="relative w-full h-[132px] select-none cursor-grab active:cursor-grabbing"
            onMouseDown={(e) => {
              e.preventDefault();
              setDragAction({
                kind: 'pan',
                startX: e.clientX,
                startY: e.clientY,
                startFocusX: focusNorm.x,
                startFocusY: focusNorm.y,
              });
            }}
          >
            <canvas
              ref={loupeCanvasRef}
              width={256}
              height={132}
              className="w-full h-full block"
            />

            {/* Before / After Badges */}
            <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-[9px] font-semibold text-white pointer-events-none">
              PRZED
            </span>
            <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-[#2563EB]/85 text-[9px] font-semibold text-white pointer-events-none">
              PO ({amount}%)
            </span>

            {/* Draggable Split Divider */}
            <div
              onMouseDown={(e) => {
                e.stopPropagation();
                e.preventDefault();
                setDragAction({ kind: 'split' });
              }}
              className="absolute top-0 bottom-0 w-3 -ml-1.5 cursor-ew-resize flex items-center justify-center group"
              style={{ left: `${splitPos}%` }}
            >
              <div className="w-[1.5px] h-full bg-white shadow" />
              <div className="absolute w-4 h-4 rounded-full bg-white text-[#121215] border border-black/40 shadow flex items-center justify-center text-[8px] font-bold">
                ⇄
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Progress Bar & Cancel Button */}
      {isProcessing && (
        <div className="p-2 rounded bg-[#141821] border border-[#273859] space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[10px] text-[#BFDBFE]">
            <span className="flex items-center gap-1.5 truncate">
              <Loader2 className="w-3 h-3 animate-spin shrink-0 text-[#38BDF8]" />
              <span className="truncate">{progress?.stage || 'Przetwarzanie...'}</span>
            </span>
            <span className="font-mono-num shrink-0">{progress?.percent ?? 0}%</span>
          </div>
          <div className="h-1.5 w-full rounded bg-[#1E293B] overflow-hidden">
            <div
              className="h-full bg-[#3B82F6] transition-all duration-150"
              style={{ width: `${Math.max(4, progress?.percent ?? 0)}%` }}
            />
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="w-full py-1 rounded bg-[#2A191B] hover:bg-[#3B2124] border border-[#7F1D1D] text-[10px] font-medium text-[#FCA5A5] cursor-pointer"
          >
            Anuluj przetwarzanie
          </button>
        </div>
      )}

      {errorMessage && (
        <div className="p-2 rounded bg-[#450A0A]/50 border border-[#7F1D1D] text-[10px] text-[#FCA5A5]">
          {errorMessage}
        </div>
      )}

      {/* Apply / Reset Action Buttons */}
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          disabled={isProcessing}
          onClick={onApply}
          className="py-1.5 px-2.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
        >
          <Check className="w-3.5 h-3.5 shrink-0" />
          <span>Zastosuj</span>
        </button>
        <button
          type="button"
          disabled={isProcessing || (amount === 0 && !cachedResult)}
          onClick={onReset}
          className="py-1.5 px-2.5 rounded bg-[#18181D] hover:bg-[#23232B] border border-[#2C2C34] disabled:opacity-45 text-[11px] font-medium text-[#D4D4D8] flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
        >
          <RotateCcw className="w-3 h-3 shrink-0" />
          <span>Resetuj</span>
        </button>
      </div>
    </div>
  );
};
