import React, { useState } from 'react';
import {
  Brush,
  Eraser,
  Loader2,
  MapPin,
  Maximize2,
  Palette,
  Sparkles,
  Trash2,
  Wand2,
  Zap,
} from 'lucide-react';
import { ColorHintPin, PhotoLayer, RestorationToolMode } from '../types/editor';
import { StudioSlider } from './StudioSlider';

interface RestorationPanelProps {
  activePhotoLayer: PhotoLayer | null;
  sourceWidth: number;
  sourceHeight: number;
  toolMode: RestorationToolMode;
  brushActive: boolean;
  brushSize: number;
  hasRepairMask: boolean;
  colorPins: ColorHintPin[];
  activePinColor: string;
  isProcessing: boolean;
  statusMessage: string | null;
  onChangeToolMode: (mode: RestorationToolMode) => void;
  onToggleBrush: (active: boolean) => void;
  onChangeBrushSize: (size: number) => void;
  onAutoDetectScratches: (sensitivity: number) => void;
  onClearRepairMask: () => void;
  onApplyInpaint: (radius: number) => void;
  onApplySharpen: (strength: number, suppressGrain: number) => void;
  onChangeActivePinColor: (hex: string) => void;
  onDeleteColorPin: (id: string) => void;
  onClearColorPins: () => void;
  onApplyColorize: (intensity: number) => void;
  onApplyUpscale: (factor: 2 | 4, crispness: number) => void;
}

const TOOL_TABS: Array<{ id: RestorationToolMode; label: string; icon: React.ReactNode }> = [
  { id: 'scratch', label: 'Rysy i plamy', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'object-remove', label: 'Usuń obiekt', icon: <Eraser className="w-3.5 h-3.5" /> },
  { id: 'sharpen', label: 'Ostrość', icon: <Zap className="w-3.5 h-3.5" /> },
  { id: 'colorize', label: 'Koloryzacja', icon: <Palette className="w-3.5 h-3.5" /> },
  { id: 'upscale', label: 'Powiększ 2×/4×', icon: <Maximize2 className="w-3.5 h-3.5" /> },
];

const QUICK_PIN_COLORS = [
  '#E0A888', // skóra
  '#4A90D9', // niebo
  '#4E8C4A', // zieleń
  '#8B5A2B', // drewno / ziemia
  '#C93B3B', // czerwień / usta
  '#D4AF37', // złoto / odcień ciepły
];

export const RestorationPanel: React.FC<RestorationPanelProps> = ({
  activePhotoLayer,
  sourceWidth,
  sourceHeight,
  toolMode,
  brushActive,
  brushSize,
  hasRepairMask,
  colorPins,
  activePinColor,
  isProcessing,
  statusMessage,
  onChangeToolMode,
  onToggleBrush,
  onChangeBrushSize,
  onAutoDetectScratches,
  onClearRepairMask,
  onApplyInpaint,
  onApplySharpen,
  onChangeActivePinColor,
  onDeleteColorPin,
  onClearColorPins,
  onApplyColorize,
  onApplyUpscale,
}) => {
  const [scratchSensitivity, setScratchSensitivity] = useState(55);
  const [inpaintRadius, setInpaintRadius] = useState(5);
  const [sharpenStrength, setSharpenStrength] = useState(65);
  const [suppressGrain, setSuppressGrain] = useState(35);
  const [colorizeIntensity, setColorizeIntensity] = useState(85);
  const [upscaleFactor, setUpscaleFactor] = useState<2 | 4>(2);
  const [upscaleCrispness, setUpscaleCrispness] = useState(45);

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2">
          <Wand2 className="w-4 h-4 text-[#38BDF8]" />
          <h3 className="text-[13px] font-semibold text-[#F4F4F5]">
            Renowacja zdjęć i lokalne AI
          </h3>
        </div>
        <p className="text-[11px] text-[#8E8E98] mt-1 leading-relaxed">
          Narzędzia do fotografii archiwalnych i rodzinnych — 100% lokalnie na urządzeniu (bez wysyłania zdjęć).
        </p>
      </div>

      {!activePhotoLayer ? (
        <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] text-[11px] text-[#8E8E98]">
          Wybierz lub wgraj zdjęcie, aby rozpocząć renowację.
        </div>
      ) : (
        <>
          <div className="p-2 rounded bg-[#131317] border border-[#262630] flex items-center justify-between text-[10px] text-[#A1A1AA]">
            <span className="truncate max-w-[155px] text-white font-medium">
              {activePhotoLayer.name}
            </span>
            <span className="font-mono-num">
              {sourceWidth} × {sourceHeight} px
            </span>
          </div>

          {/* Tool Selector */}
          <div className="grid grid-cols-2 gap-1.5">
            {TOOL_TABS.map((tab) => {
              const active = toolMode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => onChangeToolMode(tab.id)}
                  className={`flex items-center gap-1.5 px-2.5 py-2 rounded-md border text-[11px] font-medium transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                      : 'bg-[#141418] border-[#282832] text-[#A1A1AA] hover:text-white hover:border-[#3A3A46]'
                  }`}
                >
                  {tab.icon}
                  <span className="truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>

          {statusMessage && (
            <div className="p-2 rounded bg-[#1D283A] border border-[#3B82F6]/40 text-[10px] text-[#BFDBFE] flex items-center gap-1.5">
              {isProcessing && <Loader2 className="w-3 h-3 animate-spin shrink-0" />}
              <span>{statusMessage}</span>
            </div>
          )}

          {/* 1. SCRATCHES & DUST */}
          {toolMode === 'scratch' && (
            <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-3">
              <div className="text-[11px] font-semibold text-[#F4F4F5]">
                Usuwanie rys, plam i zagięć
              </div>

              <StudioSlider
                label="Czułość detekcji rys"
                value={scratchSensitivity}
                min={15}
                max={95}
                defaultValue={55}
                unit="%"
                onChange={setScratchSensitivity}
              />

              <button
                type="button"
                disabled={isProcessing}
                onClick={() => onAutoDetectScratches(scratchSensitivity)}
                className="w-full py-2 px-3 rounded bg-[#1D2536] hover:bg-[#253149] border border-[#3B82F6]/60 text-[11px] font-semibold text-[#93C5FD] flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Wykryj automatycznie rysy i plamy
              </button>

              <div className="border-t border-[#22222A] pt-2.5 space-y-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onToggleBrush(!brushActive)}
                    className={`flex-1 py-1.5 px-2.5 rounded border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      brushActive
                        ? 'bg-[#EF4444] border-[#F87171] text-white'
                        : 'bg-[#1A1A22] border-[#2E2E3A] text-[#E4E4E7] hover:border-[#3B82F6]'
                    }`}
                  >
                    <Brush className="w-3.5 h-3.5" />
                    {brushActive ? 'Zakończ zaznaczanie' : 'Domaluj pędzlem'}
                  </button>
                  {hasRepairMask && (
                    <button
                      type="button"
                      onClick={onClearRepairMask}
                      title="Wyczyść maskę naprawczą"
                      className="p-1.5 rounded bg-[#1A1A22] border border-[#2E2E3A] text-[#A1A1AA] hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                <StudioSlider
                  label="Rozmiar pędzla"
                  value={brushSize}
                  min={4}
                  max={80}
                  defaultValue={22}
                  unit="px"
                  onChange={onChangeBrushSize}
                />

                <StudioSlider
                  label="Promień rekonstrukcji"
                  value={inpaintRadius}
                  min={2}
                  max={14}
                  defaultValue={5}
                  unit="px"
                  onChange={setInpaintRadius}
                />
              </div>

              <button
                type="button"
                disabled={isProcessing || !hasRepairMask}
                onClick={() => onApplyInpaint(inpaintRadius)}
                className="w-full py-2 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
                Usuń zaznaczone rysy i plamy
              </button>
            </div>
          )}

          {/* 2. UNWANTED OBJECT REMOVAL */}
          {toolMode === 'object-remove' && (
            <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-3">
              <div className="text-[11px] font-semibold text-[#F4F4F5]">
                Usuwanie niechcianych obiektów
              </div>
              <p className="text-[10px] text-[#8E8E98] leading-relaxed">
                Zamaluj obiekt na zdjęciu, a lokalny algorytm Inpainting (OpenCV Telea) zrekonstruuje tło.
              </p>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onToggleBrush(!brushActive)}
                  className={`flex-1 py-2 px-2.5 rounded border text-[11px] font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                    brushActive
                      ? 'bg-[#EF4444] border-[#F87171] text-white'
                      : 'bg-[#1B1B24] border-[#2E2E3A] text-white hover:border-[#3B82F6]'
                  }`}
                >
                  <Eraser className="w-3.5 h-3.5" />
                  {brushActive ? 'Zakończ malowanie' : 'Maluj obiekt na zdjęciu'}
                </button>
                {hasRepairMask && (
                  <button
                    type="button"
                    onClick={onClearRepairMask}
                    title="Wyczyść maskę"
                    className="p-2 rounded bg-[#1B1B24] border border-[#2E2E3A] text-[#A1A1AA] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <StudioSlider
                label="Rozmiar pędzla"
                value={brushSize}
                min={6}
                max={120}
                defaultValue={28}
                unit="px"
                onChange={onChangeBrushSize}
              />

              <StudioSlider
                label="Promień wypełnienia tła"
                value={inpaintRadius}
                min={3}
                max={18}
                defaultValue={7}
                unit="px"
                onChange={setInpaintRadius}
              />

              <button
                type="button"
                disabled={isProcessing || !hasRepairMask}
                onClick={() => onApplyInpaint(inpaintRadius)}
                className="w-full py-2 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eraser className="w-3.5 h-3.5" />}
                Usuń zaznaczony obiekt
              </button>
            </div>
          )}

          {/* 3. SHARPEN OLD PHOTO */}
          {toolMode === 'sharpen' && (
            <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-3">
              <div className="text-[11px] font-semibold text-[#F4F4F5]">
                Poprawa ostrości starych fotografii
              </div>
              <p className="text-[10px] text-[#8E8E98] leading-relaxed">
                Wieloskalowa dekonwolucja detali z tłumieniem ziarna papieru fotograficznego i ochroną przed obwódkami halo.
              </p>

              <StudioSlider
                label="Siła wyostrzenia detali"
                value={sharpenStrength}
                min={10}
                max={100}
                defaultValue={65}
                unit="%"
                onChange={setSharpenStrength}
              />

              <StudioSlider
                label="Tłumienie szumu/ziarna"
                value={suppressGrain}
                min={0}
                max={100}
                defaultValue={35}
                unit="%"
                onChange={setSuppressGrain}
              />

              <button
                type="button"
                disabled={isProcessing}
                onClick={() => onApplySharpen(sharpenStrength, suppressGrain)}
                className="w-full py-2 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                Zastosuj wyostrzenie archiwalne
              </button>
            </div>
          )}

          {/* 4. COLORIZATION */}
          {toolMode === 'colorize' && (
            <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-3">
              <div className="text-[11px] font-semibold text-[#F4F4F5]">
                Koloryzacja zdjęć czarno-białych
              </div>
              <p className="text-[10px] text-[#8E8E98] leading-relaxed">
                Automatyczne rozpoznawanie twarzy (skóra, usta, włosy) i nieba + opcjonalne punkty koloru na płótnie.
              </p>

              <StudioSlider
                label="Intensywność koloryzacji"
                value={colorizeIntensity}
                min={10}
                max={100}
                defaultValue={85}
                unit="%"
                onChange={setColorizeIntensity}
              />

              <div className="space-y-1.5 border-t border-[#22222A] pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-[#D4D4D8] flex items-center gap-1">
                    <MapPin className="w-3 h-3 text-[#38BDF8]" />
                    Kolor punktu wskazówki:
                  </span>
                  <input
                    type="color"
                    value={activePinColor}
                    onChange={(e) => onChangeActivePinColor(e.target.value)}
                    className="w-7 h-5 bg-transparent border border-[#343440] rounded cursor-pointer"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  {QUICK_PIN_COLORS.map((hex) => (
                    <button
                      key={hex}
                      type="button"
                      onClick={() => onChangeActivePinColor(hex)}
                      className={`w-6 h-5 rounded border cursor-pointer ${
                        activePinColor.toLowerCase() === hex.toLowerCase()
                          ? 'border-white scale-110'
                          : 'border-[#2E2E36]'
                      }`}
                      style={{ backgroundColor: hex }}
                      title={hex}
                    />
                  ))}
                </div>
                <div className="text-[10px] text-[#7DD3FC]">
                  Kliknij bezpośrednio na podgląd zdjęcia, aby postawić punkt koloru.
                </div>

                {colorPins.length > 0 && (
                  <div className="space-y-1 pt-1">
                    <div className="flex items-center justify-between text-[10px] text-[#A1A1AA]">
                      <span>Punkty koloru ({colorPins.length})</span>
                      <button
                        type="button"
                        onClick={onClearColorPins}
                        className="text-red-400 hover:underline cursor-pointer"
                      >
                        Wyczyść
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {colorPins.map((pin, idx) => (
                        <button
                          key={pin.id}
                          type="button"
                          onClick={() => onDeleteColorPin(pin.id)}
                          title="Kliknij, aby usunąć punkt"
                          className="flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#1B1B24] border border-[#2E2E3A] text-[10px] text-[#E4E4E7] hover:border-red-400 cursor-pointer"
                        >
                          <span
                            className="w-2.5 h-2.5 rounded-full border border-white/40"
                            style={{ backgroundColor: pin.color }}
                          />
                          #{idx + 1} ×
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <button
                type="button"
                disabled={isProcessing}
                onClick={() => onApplyColorize(colorizeIntensity)}
                className="w-full py-2 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Palette className="w-3.5 h-3.5" />}
                Koloryzuj zdjęcie
              </button>
            </div>
          )}

          {/* 5. UPSCALE 2x / 4x */}
          {toolMode === 'upscale' && (
            <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-3">
              <div className="text-[11px] font-semibold text-[#F4F4F5]">
                Zwiększanie rozdzielczości (Super-Res)
              </div>
              <p className="text-[10px] text-[#8E8E98] leading-relaxed">
                Wielokrokowe skalowanie z rekonstrukcją ostrych krawędzi i redukcją schodkowania (limit 4096 px).
              </p>

              <div className="grid grid-cols-2 gap-1.5">
                {([2, 4] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setUpscaleFactor(f)}
                    className={`py-2 px-2.5 rounded border text-[12px] font-mono-num font-semibold cursor-pointer ${
                      upscaleFactor === f
                        ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white'
                        : 'bg-[#17171D] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {f}× Skala
                  </button>
                ))}
              </div>

              <div className="p-2 rounded bg-[#101014] border border-[#24242C] flex items-center justify-between text-[10px]">
                <span className="text-[#8E8E98]">Wynik:</span>
                <span className="font-mono-num text-[#60A5FA]">
                  {Math.min(4096, sourceWidth * upscaleFactor)} ×{' '}
                  {Math.min(4096, sourceHeight * upscaleFactor)} px
                </span>
              </div>

              <StudioSlider
                label="Wyostrzenie krawędzi po skali"
                value={upscaleCrispness}
                min={0}
                max={90}
                defaultValue={45}
                unit="%"
                onChange={setUpscaleCrispness}
              />

              <button
                type="button"
                disabled={isProcessing}
                onClick={() => onApplyUpscale(upscaleFactor, upscaleCrispness)}
                className="w-full py-2 px-3 rounded bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-[11px] font-semibold text-white flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {isProcessing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Maximize2 className="w-3.5 h-3.5" />}
                Zwiększ rozdzielczość ({upscaleFactor}×)
              </button>
            </div>
          )}

          <p className="text-[10px] text-[#71717A] leading-relaxed">
            Każda zastosowana operacja zapisuje się w historii Cofnij / Ponów (Ctrl+Z).
          </p>
        </>
      )}
    </div>
  );
};
