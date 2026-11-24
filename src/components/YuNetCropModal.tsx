import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Check,
  Crop,
  Eye,
  EyeOff,
  Loader2,
  RotateCcw,
  ScanFace,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { PhotoLayer } from '../types/editor';
import {
  CropAspectId,
  FaceCropAlignment,
  YUNET_CROP_ASPECTS,
  YuNetDetectionResult,
  YuNetFaceDetection,
  computeFaceAwareCrop,
  detectFacesYuNet,
} from '../engine/yunetFaceDetection';

interface CropBox {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

interface YuNetCropModalProps {
  isOpen: boolean;
  initialMode: 'detect' | 'crop';
  targetLayer: PhotoLayer | null;
  onClose: () => void;
  onApplyCrop: (
    layerId: string,
    cropBox: CropBox | undefined,
    aspect: (typeof YUNET_CROP_ASPECTS)[number] | null
  ) => void;
}

type DragMode =
  | { kind: 'move'; startClientX: number; startClientY: number; startCrop: CropBox }
  | {
      kind: 'resize';
      corner: 'nw' | 'ne' | 'sw' | 'se';
      startClientX: number;
      startClientY: number;
      startCrop: CropBox;
    };

export const YuNetCropModal: React.FC<YuNetCropModalProps> = ({
  isOpen,
  initialMode,
  targetLayer,
  onClose,
  onApplyCrop,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 640, height: 480 });

  const [isDetecting, setIsDetecting] = useState(false);
  const [detectError, setDetectError] = useState<string | null>(null);
  const [result, setResult] = useState<YuNetDetectionResult | null>(null);
  const [selectedFaceId, setSelectedFaceId] = useState<string | null>(null);
  const [scoreThreshold, setScoreThreshold] = useState<number>(0.55);

  const [aspectId, setAspectId] = useState<CropAspectId>('4:5');
  const [alignment, setAlignment] = useState<FaceCropAlignment>('center');
  const [lockAspect, setLockAspect] = useState<boolean>(true);
  const [showDetections, setShowDetections] = useState<boolean>(true);
  const [showSafeMargins, setShowSafeMargins] = useState<boolean>(true);

  const [cropBox, setCropBox] = useState<CropBox>({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
  const [dragState, setDragState] = useState<DragMode | null>(null);

  const selectedAspect = useMemo(
    () => YUNET_CROP_ASPECTS.find((a) => a.id === aspectId) ?? YUNET_CROP_ASPECTS[2],
    [aspectId]
  );

  const selectedFace: YuNetFaceDetection | null = useMemo(() => {
    if (!result || result.faces.length === 0) return null;
    return result.faces.find((f) => f.id === selectedFaceId) ?? result.faces[0];
  }, [result, selectedFaceId]);

  // Measure available preview stage for exact pixel-accurate overlay coordinates
  useEffect(() => {
    if (!isOpen || !stageRef.current) return;
    const el = stageRef.current;
    const update = () => {
      setStageSize({
        width: Math.max(240, el.clientWidth - 32),
        height: Math.max(240, el.clientHeight - 32),
      });
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, [isOpen]);

  const runDetection = useCallback(
    async (
      customThreshold?: number,
      overrideAspect?: (typeof YUNET_CROP_ASPECTS)[number],
      overrideAlign?: FaceCropAlignment
    ) => {
      if (!targetLayer) return;
      setIsDetecting(true);
      setDetectError(null);
      try {
        const res = await detectFacesYuNet(targetLayer.imageSrc, {
          scoreThreshold: customThreshold ?? scoreThreshold,
        });
        setResult(res);
        const firstFace = res.faces[0] ?? null;
        setSelectedFaceId(firstFace ? firstFace.id : null);

        // Compute initial smart face-aware crop
        if (targetLayer.cropBox && initialMode === 'detect' && !overrideAspect) {
          setCropBox(targetLayer.cropBox);
        } else {
          const asp = overrideAspect ?? selectedAspect;
          const aln = overrideAlign ?? alignment;
          setCropBox(
            computeFaceAwareCrop({
              imageWidth: res.imageWidth,
              imageHeight: res.imageHeight,
              face: firstFace,
              aspectRatio: asp.ratio,
              alignment: aln,
            })
          );
        }
      } catch (err) {
        setDetectError(
          err instanceof Error ? err.message : 'Błąd uruchamiania modelu OpenCV YuNet ONNX.'
        );
      } finally {
        setIsDetecting(false);
      }
    },
    [targetLayer, scoreThreshold, initialMode, selectedAspect, alignment]
  );

  // Trigger initial local YuNet detection whenever modal opens for a layer
  useEffect(() => {
    if (!isOpen || !targetLayer) return;
    setResult(null);
    setSelectedFaceId(null);
    setDetectError(null);
    runDetection(0.55);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, targetLayer?.id]);

  // Recompute face-aware crop helper
  const recalculateSmartCrop = useCallback(
    (
      face: YuNetFaceDetection | null,
      asp: (typeof YUNET_CROP_ASPECTS)[number],
      aln: FaceCropAlignment
    ) => {
      if (!result) return;
      setCropBox(
        computeFaceAwareCrop({
          imageWidth: result.imageWidth,
          imageHeight: result.imageHeight,
          face,
          aspectRatio: asp.ratio,
          alignment: aln,
        })
      );
    },
    [result]
  );

  const imgW = result?.imageWidth ?? targetLayer?.width ?? 1000;
  const imgH = result?.imageHeight ?? targetLayer?.height ?? 1000;

  const displayScale = Math.min(stageSize.width / Math.max(1, imgW), stageSize.height / Math.max(1, imgH));
  const displayW = Math.max(120, Math.round(imgW * displayScale));
  const displayH = Math.max(120, Math.round(imgH * displayScale));

  // Mouse drag / corner resize handlers for manual crop correction
  useEffect(() => {
    if (!dragState) return;
    const onMove = (e: MouseEvent) => {
      const dxNorm = (e.clientX - dragState.startClientX) / Math.max(1, displayW);
      const dyNorm = (e.clientY - dragState.startClientY) / Math.max(1, displayH);
      const s = dragState.startCrop;

      if (dragState.kind === 'move') {
        const nx = Math.max(0, Math.min(1 - s.w, s.x + dxNorm));
        const ny = Math.max(0, Math.min(1 - s.h, s.y + dyNorm));
        setCropBox({ x: nx, y: ny, w: s.w, h: s.h });
        return;
      }

      // Corner resize
      const minFrac = 0.08;
      let left = s.x;
      let right = s.x + s.w;
      let top = s.y;
      let bottom = s.y + s.h;

      if (dragState.corner.includes('w')) left = Math.min(right - minFrac, Math.max(0, s.x + dxNorm));
      if (dragState.corner.includes('e')) right = Math.max(left + minFrac, Math.min(1, s.x + s.w + dxNorm));
      if (dragState.corner.includes('n')) top = Math.min(bottom - minFrac, Math.max(0, s.y + dyNorm));
      if (dragState.corner.includes('s')) bottom = Math.max(top + minFrac, Math.min(1, s.y + s.h + dyNorm));

      if (!lockAspect) {
        setCropBox({ x: left, y: top, w: right - left, h: bottom - top });
        return;
      }

      // Aspect-locked resize anchored at opposite corner
      const targetNormAspect = selectedAspect.ratio * (imgH / Math.max(1, imgW));
      let wNorm = right - left;
      let hNorm = bottom - top;
      if (Math.abs(dxNorm) >= Math.abs(dyNorm)) {
        hNorm = wNorm / targetNormAspect;
      } else {
        wNorm = hNorm * targetNormAspect;
      }

      const anchorRight = s.x + s.w;
      const anchorBottom = s.y + s.h;
      const anchorLeft = s.x;
      const anchorTop = s.y;

      const maxW = dragState.corner.includes('w') ? anchorRight : 1 - anchorLeft;
      const maxH = dragState.corner.includes('n') ? anchorBottom : 1 - anchorTop;
      if (wNorm > maxW) {
        wNorm = maxW;
        hNorm = wNorm / targetNormAspect;
      }
      if (hNorm > maxH) {
        hNorm = maxH;
        wNorm = hNorm * targetNormAspect;
      }
      if (wNorm < minFrac) {
        wNorm = minFrac;
        hNorm = wNorm / targetNormAspect;
      }

      const finalX = dragState.corner.includes('w') ? anchorRight - wNorm : anchorLeft;
      const finalY = dragState.corner.includes('n') ? anchorBottom - hNorm : anchorTop;

      setCropBox({
        x: Math.max(0, finalX),
        y: Math.max(0, finalY),
        w: Math.min(1 - Math.max(0, finalX), wNorm),
        h: Math.min(1 - Math.max(0, finalY), hNorm),
      });
    };

    const onUp = () => setDragState(null);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [dragState, displayW, displayH, lockAspect, selectedAspect, imgW, imgH]);

  if (!isOpen || !targetLayer) return null;

  const cropPxX = Math.round(cropBox.x * imgW);
  const cropPxY = Math.round(cropBox.y * imgH);
  const cropPxW = Math.round(cropBox.w * imgW);
  const cropPxH = Math.round(cropBox.h * imgH);

  // Safe anatomical margin box around selected face (forehead & chin protection)
  const safeNormBox = selectedFace
    ? {
        x: Math.max(0, selectedFace.normBox.x - selectedFace.normBox.width * 0.3),
        y: Math.max(0, selectedFace.normBox.y - selectedFace.normBox.height * 0.55),
        x2: Math.min(1, selectedFace.normBox.x + selectedFace.normBox.width * 1.3),
        y2: Math.min(1, selectedFace.normBox.y + selectedFace.normBox.height * 1.35),
      }
    : null;

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl h-[86vh] bg-[#16161B] border border-[#2C2C38] rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="h-12 px-4 border-b border-[#262630] flex items-center justify-between shrink-0 bg-[#131317]">
          <div className="flex items-center gap-2.5">
            <ScanFace className="w-4 h-4 text-[#38BDF8]" />
            <h2 className="text-[13px] font-semibold text-[#F4F4F5]">
              Wykrywanie twarzy i inteligentne kadrowanie — OpenCV YuNet (ONNX)
            </h2>
            <span className="text-[10px] font-mono-num px-2 py-0.5 rounded bg-[#142334] border border-[#23486B] text-[#7DD3FC]">
              100% lokalnie
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-[#9A9AA6] hover:text-white hover:bg-[#23232C] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Preview Canvas Stage */}
          <div
            ref={stageRef}
            className="flex-1 bg-[#0D0D10] flex items-center justify-center p-4 overflow-hidden relative"
          >
            <div
              className="relative select-none shadow-2xl border border-[#2A2A34] bg-black"
              style={{ width: displayW, height: displayH }}
            >
              <img
                src={targetLayer.imageSrc}
                alt={targetLayer.name}
                draggable={false}
                className="w-full h-full object-fill block pointer-events-none"
              />

              {/* Darkened mask outside crop area using 4 outer rectangles */}
              <div
                className="absolute left-0 right-0 top-0 bg-black/60 pointer-events-none"
                style={{ height: `${cropBox.y * 100}%` }}
              />
              <div
                className="absolute left-0 right-0 bottom-0 bg-black/60 pointer-events-none"
                style={{ top: `${(cropBox.y + cropBox.h) * 100}%` }}
              />
              <div
                className="absolute left-0 bg-black/60 pointer-events-none"
                style={{
                  top: `${cropBox.y * 100}%`,
                  height: `${cropBox.h * 100}%`,
                  width: `${cropBox.x * 100}%`,
                }}
              />
              <div
                className="absolute right-0 bg-black/60 pointer-events-none"
                style={{
                  top: `${cropBox.y * 100}%`,
                  height: `${cropBox.h * 100}%`,
                  left: `${(cropBox.x + cropBox.w) * 100}%`,
                }}
              />

              {/* Safe Headroom / Chin Margin Visualization */}
              {showSafeMargins && safeNormBox && (
                <div
                  className="absolute border border-dashed border-[#34D399]/75 pointer-events-none"
                  style={{
                    left: `${safeNormBox.x * 100}%`,
                    top: `${safeNormBox.y * 100}%`,
                    width: `${(safeNormBox.x2 - safeNormBox.x) * 100}%`,
                    height: `${(safeNormBox.y2 - safeNormBox.y) * 100}%`,
                  }}
                >
                  <span className="absolute -top-4 left-0 text-[9px] font-medium px-1 rounded bg-[#052E16]/85 text-[#86EFAC] whitespace-nowrap">
                    Bezpieczny margines (czoło / podbródek)
                  </span>
                </div>
              )}

              {/* Detected YuNet Face Boxes & 5 Landmarks */}
              {showDetections &&
                result?.faces.map((face, idx) => {
                  const isSelected = selectedFace?.id === face.id;
                  const landmarks = [
                    { pt: face.landmarks.rightEye, color: '#38BDF8', label: 'P. oko' },
                    { pt: face.landmarks.leftEye, color: '#38BDF8', label: 'L. oko' },
                    { pt: face.landmarks.noseTip, color: '#FACC15', label: 'Nos' },
                    { pt: face.landmarks.rightMouth, color: '#F472B6', label: 'P. usta' },
                    { pt: face.landmarks.leftMouth, color: '#F472B6', label: 'L. usta' },
                  ];
                  return (
                    <React.Fragment key={face.id}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedFaceId(face.id);
                          recalculateSmartCrop(face, selectedAspect, alignment);
                        }}
                        title={`Wybierz Twarz #${idx + 1} (${Math.round(face.score * 100)}%)`}
                        className={`absolute z-10 border-2 transition-colors cursor-pointer ${
                          isSelected
                            ? 'border-[#38BDF8] bg-[#38BDF8]/10'
                            : 'border-[#F59E0B]/80 hover:border-[#38BDF8] bg-transparent'
                        }`}
                        style={{
                          left: `${face.normBox.x * 100}%`,
                          top: `${face.normBox.y * 100}%`,
                          width: `${face.normBox.width * 100}%`,
                          height: `${face.normBox.height * 100}%`,
                        }}
                      >
                        <span
                          className={`absolute -top-5 left-0 px-1.5 py-0.5 rounded text-[9px] font-mono-num font-semibold whitespace-nowrap ${
                            isSelected
                              ? 'bg-[#0284C7] text-white'
                              : 'bg-[#78350F]/90 text-[#FDE68A]'
                          }`}
                        >
                          #{idx + 1} · {Math.round(face.score * 100)}%
                        </span>
                      </button>

                      {/* 5 YuNet Facial Landmarks */}
                      {landmarks.map((lm, lmIdx) => (
                        <div
                          key={`${face.id}-lm-${lmIdx}`}
                          title={lm.label}
                          className="absolute z-10 w-2 h-2 -ml-1 -mt-1 rounded-full border border-black/80 pointer-events-none"
                          style={{
                            left: `${lm.pt.nx * 100}%`,
                            top: `${lm.pt.ny * 100}%`,
                            backgroundColor: lm.color,
                          }}
                        />
                      ))}
                    </React.Fragment>
                  );
                })}

              {/* Interactive Draggable Crop Frame */}
              <div
                onMouseDown={(e) => {
                  e.preventDefault();
                  setDragState({
                    kind: 'move',
                    startClientX: e.clientX,
                    startClientY: e.clientY,
                    startCrop: { ...cropBox },
                  });
                }}
                className="absolute z-20 border-2 border-white cursor-move"
                style={{
                  left: `${cropBox.x * 100}%`,
                  top: `${cropBox.y * 100}%`,
                  width: `${cropBox.w * 100}%`,
                  height: `${cropBox.h * 100}%`,
                }}
              >
                {/* Rule of Thirds Grid */}
                <div className="absolute inset-0 pointer-events-none">
                  <div className="absolute left-1/3 top-0 bottom-0 w-px bg-white/25" />
                  <div className="absolute left-2/3 top-0 bottom-0 w-px bg-white/25" />
                  <div className="absolute top-1/3 left-0 right-0 h-px bg-white/25" />
                  <div className="absolute top-2/3 left-0 right-0 h-px bg-white/25" />
                </div>

                {/* Live Pixel Dimension Pill */}
                <div className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-[9px] font-mono-num text-[#E4E4E7] pointer-events-none">
                  {cropPxW} × {cropPxH} px ({lockAspect ? selectedAspect.label : 'Ręczny'})
                </div>

                {/* 4 Resize Corner Handles */}
                {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                  <div
                    key={corner}
                    onMouseDown={(e) => {
                      e.stopPropagation();
                      e.preventDefault();
                      setDragState({
                        kind: 'resize',
                        corner,
                        startClientX: e.clientX,
                        startClientY: e.clientY,
                        startCrop: { ...cropBox },
                      });
                    }}
                    className={`absolute w-3.5 h-3.5 bg-[#38BDF8] border border-[#0B1120] rounded-sm ${
                      corner === 'nw'
                        ? '-top-1.5 -left-1.5 cursor-nwse-resize'
                        : corner === 'ne'
                        ? '-top-1.5 -right-1.5 cursor-nesw-resize'
                        : corner === 'sw'
                        ? '-bottom-1.5 -left-1.5 cursor-nesw-resize'
                        : '-bottom-1.5 -right-1.5 cursor-nwse-resize'
                    }`}
                  />
                ))}
              </div>

              {isDetecting && (
                <div className="absolute inset-0 z-30 bg-black/65 flex flex-col items-center justify-center gap-2">
                  <Loader2 className="w-6 h-6 animate-spin text-[#38BDF8]" />
                  <span className="text-[12px] font-medium text-[#E0F2FE]">
                    Uruchamianie OpenCV YuNet ONNX...
                  </span>
                </div>
              )}
            </div>
          </div>

          {/* Right Controls Sidebar */}
          <aside className="w-[316px] bg-[#18181E] border-l border-[#262630] p-4 flex flex-col justify-between overflow-y-auto shrink-0">
            <div className="space-y-4">
              {/* Section 1: YuNet Face Detection */}
              <div className="p-3 rounded-lg bg-[#121216] border border-[#272733] space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
                    <ScanFace className="w-3.5 h-3.5 text-[#38BDF8]" />
                    Detekcja YuNet
                  </span>
                  {result && (
                    <span className="text-[10px] font-mono-num text-[#34D399]">
                      {result.inferenceMs} ms
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  disabled={isDetecting}
                  onClick={() => runDetection(scoreThreshold)}
                  className="w-full py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {isDetecting ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <ScanFace className="w-3.5 h-3.5" />
                  )}
                  Wykryj twarz
                </button>

                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[10px] text-[#9A9AA6]">
                    <span>Próg pewności detekcji</span>
                    <span className="font-mono-num text-[#E4E4E7]">
                      {Math.round(scoreThreshold * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.3}
                    max={0.85}
                    step={0.05}
                    value={scoreThreshold}
                    onChange={(e) => setScoreThreshold(Number(e.target.value))}
                    className="w-full accent-[#38BDF8] cursor-pointer"
                  />
                </div>

                {detectError && (
                  <div className="p-2 rounded bg-[#450A0A]/50 border border-[#7F1D1D] text-[10px] text-[#FCA5A5]">
                    {detectError}
                  </div>
                )}

                {result && (
                  <div className="space-y-2 pt-1 border-t border-[#22222C]">
                    <div className="flex items-center justify-between text-[10px]">
                      <span className="text-[#9A9AA6]">Wykryte twarze:</span>
                      <span className="font-semibold text-[#ECECEF]">
                        {result.faces.length} ({result.imageWidth}×{result.imageHeight})
                      </span>
                    </div>

                    {result.faces.length === 0 ? (
                      <div className="p-2 rounded bg-[#272013] border border-[#78350F]/60 text-[10px] text-[#FDE68A]">
                        Nie wykryto wyraźnej twarzy. Możesz zmniejszyć próg pewności albo ustawić
                        kadr ręcznie na podglądzie.
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {result.faces.length > 1 && (
                          <div className="flex items-center gap-1 text-[10px] text-[#93C5FD]">
                            <Users className="w-3 h-3" />
                            <span>Wybierz docelową twarz:</span>
                          </div>
                        )}
                        <div className="flex flex-wrap gap-1">
                          {result.faces.map((f, idx) => {
                            const active = selectedFace?.id === f.id;
                            return (
                              <button
                                key={f.id}
                                type="button"
                                onClick={() => {
                                  setSelectedFaceId(f.id);
                                  recalculateSmartCrop(f, selectedAspect, alignment);
                                }}
                                className={`px-2 py-1 rounded border text-[10px] font-mono-num cursor-pointer transition-colors ${
                                  active
                                    ? 'bg-[#0284C7]/25 border-[#38BDF8] text-white font-semibold'
                                    : 'bg-[#191921] border-[#2C2C38] text-[#A1A1AA] hover:text-white'
                                }`}
                              >
                                Twarz #{idx + 1} ({Math.round(f.score * 100)}%)
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-between text-[10px] text-[#8E8E98]">
                      <span className="truncate" title={result.modelSource}>
                        Źródło: {result.modelSource}
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowDetections((v) => !v)}
                        className="flex items-center gap-1 text-[#93C5FD] hover:underline shrink-0 cursor-pointer"
                      >
                        {showDetections ? (
                          <Eye className="w-3 h-3" />
                        ) : (
                          <EyeOff className="w-3 h-3" />
                        )}
                        {showDetections ? 'Ukryj punkty' : 'Pokaż punkty'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Section 2: Smart Face Crop ("Kadruj do twarzy") */}
              <div className="p-3 rounded-lg bg-[#121216] border border-[#272733] space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
                    <Crop className="w-3.5 h-3.5 text-[#38BDF8]" />
                    Kadruj do twarzy
                  </span>
                </div>

                {/* Target Aspect Ratios: 16:9, 9:16, 4:5, 1:1 */}
                <div className="space-y-1.5">
                  <span className="text-[10px] text-[#9A9AA6]">Format kadru</span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {YUNET_CROP_ASPECTS.map((asp) => (
                      <button
                        key={asp.id}
                        type="button"
                        onClick={() => {
                          setAspectId(asp.id);
                          setLockAspect(true);
                          recalculateSmartCrop(selectedFace, asp, alignment);
                        }}
                        className={`py-1.5 rounded border text-[11px] font-mono-num transition-colors cursor-pointer ${
                          aspectId === asp.id
                            ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white font-semibold'
                            : 'bg-[#191921] border-[#2C2C38] text-[#A1A1AA] hover:text-white'
                        }`}
                      >
                        {asp.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Alignment Variants: Left / Center / Right */}
                <div className="space-y-1.5">
                  <span className="text-[10px] text-[#9A9AA6]">Położenie twarzy w kadrze</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'left', label: 'Po lewej', icon: AlignLeft },
                        { id: 'center', label: 'Centralnie', icon: AlignCenter },
                        { id: 'right', label: 'Po prawej', icon: AlignRight },
                      ] as const
                    ).map((opt) => {
                      const Icon = opt.icon;
                      const active = alignment === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => {
                            setAlignment(opt.id);
                            recalculateSmartCrop(selectedFace, selectedAspect, opt.id);
                          }}
                          className={`py-1.5 px-1.5 rounded border text-[10px] font-medium flex flex-col items-center gap-1 transition-colors cursor-pointer ${
                            active
                              ? 'bg-[#0284C7]/25 border-[#38BDF8] text-white'
                              : 'bg-[#191921] border-[#2C2C38] text-[#A1A1AA] hover:text-white'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5" />
                          <span>{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => recalculateSmartCrop(selectedFace, selectedAspect, alignment)}
                  className="w-full py-1.5 px-2.5 rounded-md bg-[#1D2430] hover:bg-[#253042] border border-[#38BDF8]/40 text-[11px] font-medium text-[#E0F2FE] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <Crop className="w-3.5 h-3.5 text-[#38BDF8]" />
                  Przelicz automatyczny kadr
                </button>

                <div className="space-y-1.5 pt-1 border-t border-[#22222C]">
                  <label className="flex items-center justify-between text-[10px] text-[#C4C4CE] cursor-pointer">
                    <span>Blokuj proporcje ({selectedAspect.label})</span>
                    <input
                      type="checkbox"
                      checked={lockAspect}
                      onChange={(e) => setLockAspect(e.target.checked)}
                      className="accent-[#38BDF8] cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between text-[10px] text-[#C4C4CE] cursor-pointer">
                    <span className="flex items-center gap-1">
                      <ShieldCheck className="w-3 h-3 text-[#34D399]" />
                      Pokaż margines czoła/brody
                    </span>
                    <input
                      type="checkbox"
                      checked={showSafeMargins}
                      onChange={(e) => setShowSafeMargins(e.target.checked)}
                      className="accent-[#34D399] cursor-pointer"
                    />
                  </label>
                </div>
              </div>

              <p className="text-[10px] leading-relaxed text-[#7E7E8A]">
                Możesz przeciągać białą ramkę kadru lub jej narożniki na podglądzie, aby ręcznie
                skorygować kompozycję. Oryginalne zdjęcie pozostaje nienaruszone.
              </p>
            </div>

            {/* Footer Action Buttons */}
            <div className="pt-4 border-t border-[#262630] space-y-2 shrink-0">
              <button
                type="button"
                onClick={() =>
                  onApplyCrop(
                    targetLayer.id,
                    cropBox,
                    lockAspect ? selectedAspect : null
                  )
                }
                className="w-full py-2.5 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-[12px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                <Check className="w-4 h-4" />
                Zastosuj niedestrukcyjny kadr
              </button>

              {targetLayer.cropBox && (
                <button
                  type="button"
                  onClick={() => onApplyCrop(targetLayer.id, undefined, null)}
                  className="w-full py-1.5 px-3 rounded-md bg-[#1D1D24] hover:bg-[#272731] border border-[#32323E] text-[11px] font-medium text-[#D4D4D8] flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Usuń kadrowanie (przywróć oryginał)
                </button>
              )}

              <button
                type="button"
                onClick={onClose}
                className="w-full py-1.5 px-3 rounded-md bg-transparent hover:bg-[#22222A] text-[11px] text-[#9A9AA6] hover:text-white cursor-pointer"
              >
                Anuluj
              </button>
            </div>
          </aside>
        </div>
      </div>
    </div>
  );
};
