import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  X,
  Sparkles,
  Check,
  RotateCcw,
  Sliders,
  ShieldCheck,
  AlertCircle,
  Paintbrush,
  Eraser,
  Undo2,
  Eye,
  SplitSquareHorizontal,
} from 'lucide-react';
import { PhotoLayer } from '../types/editor';
import { StudioSlider } from './StudioSlider';
import {
  BiRefNetRefinementOptions,
  BiRefNetSessionData,
  buildFullResBiRefNetMaskDataUrl,
  refineBiRefNetAlpha,
  renderRefinedRgbaDataUrl,
  runBiRefNetSegmentation,
  stampBiRefNetBrushStroke,
} from '../engine/birefnetRemoval';
import { removeBackgroundPrecise } from '../engine/backgroundRemoval';
import type { BiRefNetBackendPreference } from '../engine/birefnet.worker';

interface BiRefNetCompareModalProps {
  targetLayer: PhotoLayer | null;
  isOpen: boolean;
  onClose: () => void;
  onAcceptMask: (layerId: string, maskDataUrl: string, openCanvasBrush?: boolean) => void;
}

const DEFAULT_REFINE: BiRefNetRefinementOptions = {
  guidedMatting: true,
  smooth: 0,
  feather: 0,
  defringe: 25,
  expand: 0,
};

type ViewTab = 'birefnet' | 'current' | 'ab-split' | 'before-after';
type PreviewBg = 'checkerboard' | 'white' | 'black' | 'color';

export const BiRefNetCompareModal: React.FC<BiRefNetCompareModalProps> = ({
  targetLayer,
  isOpen,
  onClose,
  onAcceptMask,
}) => {
  const imageSrc = targetLayer?.imageSrc || '';

  const [loading, setLoading] = useState(false);
  const [stage, setStage] = useState('Inicjalizacja...');
  const [percent, setPercent] = useState(0);
  const [backendPref, setBackendPref] = useState<BiRefNetBackendPreference>('auto');

  const [session, setSession] = useState<BiRefNetSessionData | null>(null);
  const [birefnetDataUrl, setBirefnetDataUrl] = useState<string | null>(null);
  const [refinedAlpha, setRefinedAlpha] = useState<Float32Array | null>(null);

  const [currentAiDataUrl, setCurrentAiDataUrl] = useState<string | null>(null);
  const [currentAiMeta, setCurrentAiMeta] = useState<{ timeMs: number; engine: string } | null>(null);
  const [currentAiLoading, setCurrentAiLoading] = useState(false);

  const [viewTab, setViewTab] = useState<ViewTab>('birefnet');
  const [splitPos, setSplitPos] = useState(50);
  const [previewBg, setPreviewBg] = useState<PreviewBg>('checkerboard');
  const [customBgColor, setCustomBgColor] = useState('#2563EB');

  const [refine, setRefine] = useState<BiRefNetRefinementOptions>(DEFAULT_REFINE);
  const [brushTool, setBrushTool] = useState<'none' | 'keep' | 'remove'>('none');
  const [brushSize, setBrushSize] = useState(28);
  const [brushVersion, setBrushVersion] = useState(0);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const isDrawingRef = useRef(false);
  const lastNormRef = useRef<{ x: number; y: number } | null>(null);
  const previewImgRef = useRef<HTMLDivElement | null>(null);

  const resetModalState = useCallback(() => {
    setSession(null);
    setBirefnetDataUrl(null);
    setRefinedAlpha(null);
    setCurrentAiDataUrl(null);
    setCurrentAiMeta(null);
    setErrorMsg(null);
    setRefine(DEFAULT_REFINE);
    setBrushTool('none');
    setBrushVersion(0);
    setViewTab('birefnet');
  }, []);

  const handleRunTest = useCallback(
    async (prefOverride?: BiRefNetBackendPreference) => {
      if (!imageSrc) return;
      const pref = prefOverride ?? backendPref;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setLoading(true);
      setErrorMsg(null);
      setPercent(2);
      setStage('Uruchamianie BiRefNet Lite ONNX...');
      setBirefnetDataUrl(null);
      setSession(null);
      setRefinedAlpha(null);
      setBrushVersion(0);

      // Run Obecny Moduł AI comparison in parallel (non-blocking if it takes longer or fails)
      setCurrentAiLoading(true);
      const tCur0 = performance.now();
      removeBackgroundPrecise(imageSrc)
        .then((res) => {
          if (!controller.signal.aborted) {
            setCurrentAiDataUrl(res.cutoutDataUrl);
            setCurrentAiMeta({
              timeMs: Math.round(performance.now() - tCur0),
              engine: res.engine,
            });
          }
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            setCurrentAiDataUrl(null);
            setCurrentAiMeta(null);
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setCurrentAiLoading(false);
        });

      try {
        const segSession = await runBiRefNetSegmentation(
          imageSrc,
          (p) => {
            setStage(p.stage);
            setPercent(p.percent);
          },
          controller.signal,
          pref
        );
        if (controller.signal.aborted) return;

        const alpha = refineBiRefNetAlpha(segSession, refine);
        const url = renderRefinedRgbaDataUrl(segSession, alpha);
        setSession(segSession);
        setRefinedAlpha(alpha);
        setBirefnetDataUrl(url);
        setLoading(false);
      } catch (err: unknown) {
        const isAbort =
          (err instanceof DOMException && err.name === 'AbortError') ||
          (err instanceof Error && err.message.toLowerCase().includes('anulowana'));
        if (isAbort) {
          setErrorMsg('Operacja została anulowana przez użytkownika.');
        } else {
          setErrorMsg(
            err instanceof Error ? err.message : 'Nie udało się przetworzyć obrazu przez BiRefNet Lite.'
          );
        }
        setLoading(false);
      } finally {
        if (abortRef.current === controller) abortRef.current = null;
      }
    },
    [imageSrc, backendPref, refine]
  );

  // Start test automatically when modal opens on a layer
  useEffect(() => {
    if (isOpen && targetLayer?.imageSrc) {
      resetModalState();
      handleRunTest();
    }
    return () => {
      abortRef.current?.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, targetLayer?.id]);

  // Recompute refined preview instantly whenever sliders or brush strokes change (no model re-run)
  useEffect(() => {
    if (!session) return;
    const alpha = refineBiRefNetAlpha(session, refine);
    const url = renderRefinedRgbaDataUrl(session, alpha);
    setRefinedAlpha(alpha);
    setBirefnetDataUrl(url);
  }, [session, refine, brushVersion]);

  const handleCancel = () => {
    abortRef.current?.abort();
    setLoading(false);
  };

  const getNormalizedPointer = (clientX: number, clientY: number) => {
    const el = previewImgRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!session || brushTool === 'none' || (viewTab !== 'birefnet' && viewTab !== 'ab-split' && viewTab !== 'before-after')) {
      return;
    }
    const norm = getNormalizedPointer(e.clientX, e.clientY);
    if (!norm) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    session.seedHistory.push(new Uint8Array(session.userBrushSeeds));
    if (session.seedHistory.length > 20) session.seedHistory.shift();

    isDrawingRef.current = true;
    lastNormRef.current = norm;
    stampBiRefNetBrushStroke(session, norm, norm, brushTool, brushSize);
    setBrushVersion((v) => v + 1);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawingRef.current || !session || brushTool === 'none') return;
    const norm = getNormalizedPointer(e.clientX, e.clientY);
    if (!norm || !lastNormRef.current) return;
    stampBiRefNetBrushStroke(session, lastNormRef.current, norm, brushTool, brushSize);
    lastNormRef.current = norm;
    setBrushVersion((v) => v + 1);
  };

  const handlePointerUp = () => {
    isDrawingRef.current = false;
    lastNormRef.current = null;
  };

  const handleUndoBrush = () => {
    if (!session || session.seedHistory.length === 0) return;
    const prev = session.seedHistory.pop();
    if (prev) {
      session.userBrushSeeds.set(prev);
      setBrushVersion((v) => v + 1);
    }
  };

  const handleResetRefinement = () => {
    if (session) {
      session.userBrushSeeds.fill(0);
      session.seedHistory = [];
    }
    setRefine(DEFAULT_REFINE);
    setBrushVersion((v) => v + 1);
  };

  const handleAccept = (openCanvasBrush = false) => {
    if (!targetLayer || !session || !refinedAlpha) return;
    const maskDataUrl = buildFullResBiRefNetMaskDataUrl(session, refinedAlpha);
    onAcceptMask(targetLayer.id, maskDataUrl, openCanvasBrush);
    onClose();
  };

  if (!isOpen || !targetLayer) return null;

  const canUndoBrush = Boolean(session && session.seedHistory.length > 0);
  const bgStyle: React.CSSProperties =
    previewBg === 'white'
      ? { backgroundColor: '#FFFFFF' }
      : previewBg === 'black'
      ? { backgroundColor: '#0A0A0D' }
      : previewBg === 'color'
      ? { backgroundColor: customBgColor }
      : {};

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-3">
      <div className="bg-[#16161B] border border-[#2A2A34] rounded-xl w-full max-w-6xl h-[88vh] max-h-[860px] shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="h-12 px-5 border-b border-[#26262F] bg-[#141418] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-md bg-indigo-500/20 border border-indigo-400/35 flex items-center justify-center text-indigo-300 shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex items-center gap-2.5">
              <h2 className="text-[13px] font-semibold text-white truncate">
                BiRefNet Lite – Test i porównanie jakości
              </h2>
              <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-[10px] font-medium text-emerald-300 shrink-0">
                100% lokalnie · ONNX Runtime · MIT
              </span>
              {session && (
                <span className="px-1.5 py-0.5 rounded bg-[#1E293B] border border-[#334155] text-[10px] font-mono text-[#93C5FD] shrink-0">
                  {session.telemetry.backend === 'webgpu' ? 'WebGPU' : 'WASM'} {session.telemetry.matteSize}×
                  {session.telemetry.matteSize} · {session.telemetry.fromCache ? 'Cache' : 'Pobrano'}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <select
              value={backendPref}
              disabled={loading}
              onChange={(e) => {
                const next = e.target.value as BiRefNetBackendPreference;
                setBackendPref(next);
                handleRunTest(next);
              }}
              className="bg-[#1F1F27] border border-[#30303C] rounded px-2 py-1 text-[11px] text-[#E4E4E7] outline-none cursor-pointer"
              title="Wybierz silnik uruchomienia BiRefNet Lite"
            >
              <option value="auto">Auto (WebGPU / WASM)</option>
              <option value="wasm">WebAssembly (512×512)</option>
              <option value="webgpu">WebGPU (768×768)</option>
            </select>
            <button
              type="button"
              onClick={() => {
                abortRef.current?.abort();
                onClose();
              }}
              className="p-1.5 rounded-md text-[#8E8E98] hover:text-white hover:bg-[#25252E] transition-colors cursor-pointer"
              aria-label="Zamknij"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Main Workspace */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          {/* Left Stage */}
          <div className="flex-1 flex flex-col min-w-0 bg-[#0E0E11]">
            {/* Top Toolbar */}
            <div className="px-3.5 py-2 bg-[#141418] border-b border-[#24242D] flex items-center justify-between gap-2 flex-wrap shrink-0">
              {/* View / Comparison Mode */}
              <div className="flex items-center gap-1 bg-[#101014] p-0.5 rounded-md border border-[#262630]">
                {(
                  [
                    { id: 'birefnet', label: 'BiRefNet Lite' },
                    { id: 'current', label: 'Obecny AI' },
                    { id: 'ab-split', label: 'Porównanie A | B' },
                    { id: 'before-after', label: 'Przed / Po' },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    disabled={loading}
                    onClick={() => setViewTab(tab.id)}
                    className={`px-2.5 py-1 rounded text-[11px] font-medium transition-colors cursor-pointer ${
                      viewTab === tab.id
                        ? 'bg-indigo-600 text-white'
                        : 'text-[#9A9AA6] hover:text-white'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* Background Switcher */}
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] text-[#71717A] hidden sm:inline">Tło:</span>
                <div className="flex items-center gap-0.5 bg-[#101014] p-0.5 rounded-md border border-[#262630]">
                  {(
                    [
                      { id: 'checkerboard', label: 'Szachownica' },
                      { id: 'white', label: 'Białe' },
                      { id: 'black', label: 'Czarne' },
                      { id: 'color', label: 'Kolor' },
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
                {previewBg === 'color' && (
                  <input
                    type="color"
                    value={customBgColor}
                    onChange={(e) => setCustomBgColor(e.target.value)}
                    className="w-6 h-6 rounded border border-[#343440] bg-transparent cursor-pointer"
                    title="Wybierz kolor tła podglądu"
                  />
                )}
              </div>

              {/* Brush quick tools */}
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={loading || !session}
                  onClick={() => setBrushTool((t) => (t === 'keep' ? 'none' : 'keep'))}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                    brushTool === 'keep'
                      ? 'bg-emerald-600/25 border-emerald-500 text-emerald-300'
                      : 'bg-[#1D1D24] border-[#2D2D38] text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  <Paintbrush className="w-3 h-3" />
                  Zachowaj
                </button>
                <button
                  type="button"
                  disabled={loading || !session}
                  onClick={() => setBrushTool((t) => (t === 'remove' ? 'none' : 'remove'))}
                  className={`flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium border transition-colors cursor-pointer ${
                    brushTool === 'remove'
                      ? 'bg-red-600/25 border-red-500 text-red-300'
                      : 'bg-[#1D1D24] border-[#2D2D38] text-[#A1A1AA] hover:text-white'
                  }`}
                >
                  <Eraser className="w-3 h-3" />
                  Usuń
                </button>
                <button
                  type="button"
                  disabled={!canUndoBrush || loading}
                  onClick={handleUndoBrush}
                  className="p-1.5 rounded bg-[#1D1D24] border border-[#2D2D38] text-[#D4D4D8] disabled:opacity-35 cursor-pointer"
                  title="Cofnij pociągnięcie pędzlem"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Stage Canvas */}
            <div
              ref={stageContainerRef}
              className="flex-1 relative flex flex-col items-center justify-center p-4 overflow-hidden select-none"
            >
              {errorMsg && (
                <div className="max-w-lg w-full flex items-start gap-3 p-4 rounded-lg bg-red-950/50 border border-red-800/70 text-red-200 text-[12px] mb-3">
                  <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
                  <div className="flex-1 min-w-0">
                    <p className="font-semibold">Błąd przetwarzania BiRefNet Lite</p>
                    <p className="text-[11px] opacity-90 mt-1 break-words">{errorMsg}</p>
                    <button
                      type="button"
                      onClick={() => handleRunTest()}
                      className="mt-2.5 px-3 py-1 rounded bg-red-800/60 hover:bg-red-700/70 text-[11px] font-medium text-white cursor-pointer"
                    >
                      Spróbuj ponownie
                    </button>
                  </div>
                </div>
              )}

              {loading ? (
                <div className="flex flex-col items-center justify-center text-center space-y-3.5">
                  <div className="w-12 h-12 rounded-full border-3 border-indigo-500/20 border-t-indigo-500 animate-spin" />
                  <div className="space-y-1">
                    <p className="text-[13px] font-medium text-white">{stage}</p>
                    <p className="text-[11px] text-[#A1A1AA] font-mono">{percent}% ukończono</p>
                  </div>
                  <div className="w-72 bg-[#25252E] h-1.5 rounded-full overflow-hidden">
                    <div
                      className="bg-indigo-500 h-full transition-all duration-200"
                      style={{ width: `${percent}%` }}
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleCancel}
                    className="px-4 py-1.5 rounded-md bg-[#24242D] hover:bg-[#30303C] border border-[#343442] text-[12px] font-medium text-[#E4E4E7] cursor-pointer"
                  >
                    Anuluj przetwarzanie
                  </button>
                </div>
              ) : (
                birefnetDataUrl && (
                  <>
                    <div
                      ref={previewImgRef}
                      onPointerDown={handlePointerDown}
                      onPointerMove={handlePointerMove}
                      onPointerUp={handlePointerUp}
                      onPointerCancel={handlePointerUp}
                      style={bgStyle}
                      className={`relative max-w-full max-h-full aspect-auto rounded-lg border border-[#2A2A35] overflow-hidden shadow-2xl ${
                        previewBg === 'checkerboard' ? 'checkerboard-bg' : ''
                      } ${brushTool !== 'none' ? 'cursor-crosshair' : 'cursor-default'}`}
                    >
                      {/* Base image depending on viewTab */}
                      {viewTab === 'birefnet' && (
                        <img
                          src={birefnetDataUrl}
                          alt="BiRefNet Lite wynik"
                          draggable={false}
                          className="max-h-[58vh] max-w-full w-auto h-auto object-contain block"
                        />
                      )}

                      {viewTab === 'current' && (
                        <div className="relative">
                          {currentAiLoading && !currentAiDataUrl ? (
                            <div className="p-16 text-[12px] text-[#A1A1AA]">
                              Trwa przetwarzanie porównawczego modułu AI...
                            </div>
                          ) : (
                            <img
                              src={currentAiDataUrl || imageSrc}
                              alt="Obecny moduł AI"
                              draggable={false}
                              className="max-h-[58vh] max-w-full w-auto h-auto object-contain block"
                            />
                          )}
                        </div>
                      )}

                      {(viewTab === 'ab-split' || viewTab === 'before-after') && (
                        <div className="relative inline-block">
                          {/* Right side: BiRefNet Lite */}
                          <img
                            src={birefnetDataUrl}
                            alt="BiRefNet Lite"
                            draggable={false}
                            className="max-h-[58vh] max-w-full w-auto h-auto object-contain block"
                          />
                          {/* Left side clipped: Current AI or Original */}
                          <div
                            className="absolute inset-0 overflow-hidden pointer-events-none"
                            style={{ clipPath: `inset(0 ${100 - splitPos}% 0 0)` }}
                          >
                            <img
                              src={
                                viewTab === 'before-after'
                                  ? imageSrc
                                  : currentAiDataUrl || imageSrc
                              }
                              alt={viewTab === 'before-after' ? 'Oryginał' : 'Obecny moduł AI'}
                              draggable={false}
                              className="w-full h-full object-contain block"
                            />
                          </div>
                          {/* Divider line */}
                          <div
                            className="absolute top-0 bottom-0 w-0.5 bg-white shadow-[0_0_6px_rgba(0,0,0,0.8)] pointer-events-none"
                            style={{ left: `${splitPos}%` }}
                          >
                            <div className="absolute top-1/2 -translate-x-1/2 -translate-y-1/2 w-6 h-6 rounded-full bg-white text-[#111] flex items-center justify-center shadow-lg">
                              <SplitSquareHorizontal className="w-3.5 h-3.5" />
                            </div>
                          </div>
                          <div className="absolute top-2 left-2 px-2 py-0.5 rounded bg-black/70 text-[10px] font-semibold text-white pointer-events-none">
                            {viewTab === 'before-after' ? 'Oryginał' : 'A: Obecny AI'}
                          </div>
                          <div className="absolute top-2 right-2 px-2 py-0.5 rounded bg-indigo-600/90 text-[10px] font-semibold text-white pointer-events-none">
                            B: BiRefNet Lite
                          </div>
                        </div>
                      )}
                    </div>

                    {(viewTab === 'ab-split' || viewTab === 'before-after') && (
                      <div className="mt-3 flex items-center gap-3 w-full max-w-md px-2">
                        <Eye className="w-3.5 h-3.5 text-[#8E8E98] shrink-0" />
                        <input
                          type="range"
                          min={0}
                          max={100}
                          value={splitPos}
                          onChange={(e) => setSplitPos(Number(e.target.value))}
                          className="lr-slider flex-1"
                        />
                        <span className="text-[11px] font-mono text-[#A1A1AA] w-9 text-right">
                          {splitPos}%
                        </span>
                      </div>
                    )}
                  </>
                )
              )}
            </div>
          </div>

          {/* Right Panel: Dopracuj maskę + Porównanie silników */}
          <div className="w-[300px] shrink-0 bg-[#141418] border-l border-[#26262F] flex flex-col">
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {/* Refinement Section */}
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
                    <Sliders className="w-3.5 h-3.5 text-indigo-400" />
                    Dopracuj maskę
                  </h3>
                  <button
                    type="button"
                    disabled={!session}
                    onClick={handleResetRefinement}
                    className="flex items-center gap-1 text-[10px] text-[#8E8E98] hover:text-white disabled:opacity-40 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Resetuj
                  </button>
                </div>

                {brushTool !== 'none' && (
                  <div className="p-2 rounded bg-[#1A1A22] border border-[#2C2C38]">
                    <StudioSlider
                      label="Rozmiar pędzla"
                      value={brushSize}
                      min={6}
                      max={120}
                      defaultValue={28}
                      unit="px"
                      onChange={(v) => setBrushSize(Math.round(v))}
                    />
                  </div>
                )}

                <label className="flex items-center justify-between gap-2 p-2.5 rounded-md bg-[#111115] border border-[#262630] cursor-pointer">
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-[#ECECEF]">
                      Guided Matting (włosy)
                    </div>
                    <div className="text-[10px] text-[#71717A]">
                      Dopasowuje krawędzie do zdjęcia 1:1
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={refine.guidedMatting}
                    onChange={(e) =>
                      setRefine((prev) => ({ ...prev, guidedMatting: e.target.checked }))
                    }
                    className="accent-indigo-500 w-4 h-4 cursor-pointer"
                  />
                </label>

                <StudioSlider
                  label="Wygładzanie krawędzi"
                  value={refine.smooth}
                  min={0}
                  max={10}
                  defaultValue={0}
                  onChange={(v) => setRefine((prev) => ({ ...prev, smooth: Math.round(v) }))}
                />

                <StudioSlider
                  label="Feather (miękkość)"
                  value={refine.feather}
                  min={0}
                  max={20}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) => setRefine((prev) => ({ ...prev, feather: Math.round(v) }))}
                />

                <StudioSlider
                  label="Defringe (poświata)"
                  value={refine.defringe}
                  min={0}
                  max={100}
                  defaultValue={25}
                  unit="%"
                  onChange={(v) => setRefine((prev) => ({ ...prev, defringe: Math.round(v) }))}
                />

                <StudioSlider
                  label="Rozszerz / Zwęż maskę"
                  value={refine.expand}
                  min={-10}
                  max={10}
                  defaultValue={0}
                  unit="px"
                  onChange={(v) => setRefine((prev) => ({ ...prev, expand: Math.round(v) }))}
                />
              </div>

              {/* Engine Telemetry & Quality Comparison */}
              <div className="border-t border-[#26262F] pt-3.5 space-y-2">
                <h4 className="text-[11px] font-semibold text-[#E4E4E7] flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  Porównanie silników A vs B
                </h4>

                <div className="p-2.5 rounded-md bg-[#111115] border border-[#24242D] space-y-1.5 text-[10px] text-[#A1A1AA]">
                  <div className="flex justify-between">
                    <span>B (BiRefNet Lite):</span>
                    <span className="font-mono text-[#E4E4E7]">
                      {session
                        ? `${(session.telemetry.inferenceMs / 1000).toFixed(2)}s (${session.telemetry.backend.toUpperCase()})`
                        : loading
                        ? 'Analiza...'
                        : '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>A (Obecny AI):</span>
                    <span className="font-mono text-[#E4E4E7]">
                      {currentAiMeta
                        ? `${(currentAiMeta.timeMs / 1000).toFixed(2)}s (${currentAiMeta.engine})`
                        : currentAiLoading
                        ? 'Analiza...'
                        : 'Niedostępny'}
                    </span>
                  </div>
                  {session && (
                    <>
                      <div className="flex justify-between">
                        <span>Sesja ONNX:</span>
                        <span className="font-mono text-[#93C5FD]">
                          {session.telemetry.sessionCreateMs === 0
                            ? '0 ms (z pamięci)'
                            : `${(session.telemetry.sessionCreateMs / 1000).toFixed(2)}s`}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span>Rozdzielczość oryg.:</span>
                        <span className="font-mono text-[#D4D4D8]">
                          {session.origWidth}×{session.origHeight} px
                        </span>
                      </div>
                      <div className="text-[9px] text-emerald-400 pt-1">
                        ✓ SHA-256 i struktura protobuf ONNX zweryfikowane
                      </div>
                      {session.telemetry.fallbackReason && (
                        <div className="text-[9px] text-amber-300 pt-0.5 leading-snug">
                          Fallback do WASM: {session.telemetry.fallbackReason}
                        </div>
                      )}
                    </>
                  )}
                </div>

                <div className="p-2.5 rounded-md bg-[#111115] border border-[#24242D] text-[10px] text-[#8E8E98] leading-relaxed">
                  Wynik zapisze się jako <strong className="text-[#D4D4D8]">niedestrukcyjna maska alfa</strong>.
                  Możesz ją dalej malować w zakładce <strong className="text-[#D4D4D8]">Warstwy</strong>, cofać (Undo/Redo) i eksportować w pełnej rozdzielczości PNG.
                </div>
              </div>
            </div>

            {/* Footer Actions */}
            <div className="p-3.5 bg-[#121216] border-t border-[#26262F] space-y-2 shrink-0">
              <button
                type="button"
                disabled={!session || !refinedAlpha || loading}
                onClick={() => handleAccept(false)}
                className="w-full flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-indigo-600 hover:bg-indigo-500 disabled:opacity-45 text-[12px] font-semibold text-white transition-colors cursor-pointer"
              >
                <Check className="w-3.5 h-3.5" />
                Zaakceptuj jako maskę
              </button>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!session || !refinedAlpha || loading}
                  onClick={() => handleAccept(true)}
                  className="py-1.5 px-2 rounded-md bg-[#1D2430] hover:bg-[#253042] border border-[#38BDF8]/35 disabled:opacity-40 text-[11px] font-medium text-[#BAE6FD] cursor-pointer"
                  title="Zastosuj maskę i przejdź od razu do pędzla maski na płótnie"
                >
                  Akceptuj + Pędzel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current?.abort();
                    onClose();
                  }}
                  className="py-1.5 px-2 rounded-md bg-[#202028] hover:bg-[#2A2A34] text-[11px] font-medium text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  Odrzuć
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
