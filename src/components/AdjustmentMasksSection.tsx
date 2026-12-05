import React from 'react';
import {
  Brush,
  CircleDot,
  CloudSun,
  Contrast,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  MoveVertical,
  Paintbrush,
  RotateCcw,
  ScanFace,
  Sparkles,
  Trash2,
  User,
} from 'lucide-react';
import {
  AdjustmentMask,
  AdjustmentMaskSource,
  AdjustmentMaskValues,
} from '../types/editor';
import { StudioSlider } from './StudioSlider';

interface AdjustmentMasksSectionProps {
  masks: AdjustmentMask[];
  selectedMaskId: string | null;
  activeBrushMaskId: string | null;
  generatingSource: AdjustmentMaskSource | null;
  onSelectMask: (id: string | null) => void;
  onAddMask: (source: AdjustmentMaskSource) => void;
  onUpdateMask: (id: string, patch: Partial<AdjustmentMask>) => void;
  onUpdateMaskValues: (id: string, patch: Partial<AdjustmentMaskValues>) => void;
  onDeleteMask: (id: string) => void;
  onTogglePaintMask: (id: string) => void;
  onResetMaskValues: (id: string) => void;
  onCommitHistory: () => void;
}

const SOURCE_BADGES: Array<{
  source: AdjustmentMaskSource;
  label: string;
  icon: React.ReactNode;
}> = [
  { source: 'auto-sky', label: 'Niebo (Auto)', icon: <CloudSun className="w-3 h-3 text-[#38BDF8]" /> },
  { source: 'auto-subject', label: 'Postać (Auto)', icon: <User className="w-3 h-3 text-[#34D399]" /> },
  { source: 'auto-face', label: 'Twarz (Auto)', icon: <ScanFace className="w-3 h-3 text-[#F472B6]" /> },
  { source: 'auto-background', label: 'Tło (Auto)', icon: <Layers className="w-3 h-3 text-[#A78BFA]" /> },
  { source: 'linear', label: 'Gradient liniowy', icon: <MoveVertical className="w-3 h-3 text-[#60A5FA]" /> },
  { source: 'radial', label: 'Gradient radialny', icon: <CircleDot className="w-3 h-3 text-[#FBBF24]" /> },
  { source: 'brush', label: 'Pędzel korekcyjny', icon: <Brush className="w-3 h-3 text-[#FB7185]" /> },
];

export const AdjustmentMasksSection: React.FC<AdjustmentMasksSectionProps> = ({
  masks,
  selectedMaskId,
  activeBrushMaskId,
  generatingSource,
  onSelectMask,
  onAddMask,
  onUpdateMask,
  onUpdateMaskValues,
  onDeleteMask,
  onTogglePaintMask,
  onResetMaskValues,
  onCommitHistory,
}) => {
  const selectedMask = masks.find((m) => m.id === selectedMaskId) ?? masks[0] ?? null;

  return (
    <div className="px-3.5 pb-3.5 space-y-3">
      <div className="text-[10px] text-[#8E8E98] leading-relaxed">
        Niezależne maski korekcyjne — zmieniaj światło, kolory i ostrość tylko w wybranym fragmencie zdjęcia.
      </div>

      {/* Add mask buttons */}
      <div className="grid grid-cols-2 gap-1.5">
        {SOURCE_BADGES.map((item) => {
          const isLoading = generatingSource === item.source;
          return (
            <button
              key={item.source}
              type="button"
              disabled={generatingSource !== null}
              onClick={() => onAddMask(item.source)}
              className="flex items-center gap-1.5 px-2 py-1.5 rounded bg-[#141418] hover:bg-[#1E1E26] disabled:opacity-50 border border-[#2A2A34] hover:border-[#3B82F6] text-[10px] font-medium text-[#E4E4E7] transition-colors cursor-pointer text-left"
            >
              {isLoading ? <Loader2 className="w-3 h-3 animate-spin text-[#60A5FA] shrink-0" /> : item.icon}
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Mask list */}
      {masks.length === 0 ? (
        <div className="p-2.5 rounded bg-[#121216] border border-[#24242C] text-[10px] text-[#7E7E8A] text-center">
          Brak aktywnych masek korekcyjnych. Dodaj maskę powyżej.
        </div>
      ) : (
        <div className="space-y-1.5">
          {masks.map((m) => {
            const isSelected = selectedMask?.id === m.id;
            const isPainting = activeBrushMaskId === m.id;
            return (
              <div
                key={m.id}
                onClick={() => onSelectMask(m.id)}
                className={`flex items-center justify-between gap-1.5 px-2 py-1.5 rounded border cursor-pointer transition-colors ${
                  isSelected
                    ? 'bg-[#1D2536] border-[#3B82F6] text-white'
                    : 'bg-[#141418] border-[#262630] text-[#C8C8D2] hover:border-[#3A3A48]'
                }`}
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <Sparkles className="w-3 h-3 text-[#60A5FA] shrink-0" />
                  <span className="text-[11px] font-medium truncate">{m.name}</span>
                  {m.inverted && (
                    <span className="text-[9px] px-1 rounded bg-[#2563EB]/25 text-[#93C5FD] shrink-0">
                      Odwr.
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
                  {m.source === 'brush' && (
                    <button
                      type="button"
                      onClick={() => onTogglePaintMask(m.id)}
                      title={isPainting ? 'Zakończ malowanie pędzlem' : 'Maluj pędzlem na zdjęciu'}
                      className={`p-1 rounded border text-[10px] cursor-pointer ${
                        isPainting
                          ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                          : 'bg-[#1B1B22] border-[#2E2E38] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      <Paintbrush className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateMask(m.id, { showOverlay: !m.showOverlay });
                    }}
                    title="Podgląd obszaru maski (czerwona nakładka)"
                    className={`p-1 rounded border cursor-pointer ${
                      m.showOverlay
                        ? 'bg-red-500/25 border-red-400 text-red-200'
                        : 'bg-[#1B1B22] border-[#2E2E38] text-[#8E8E98] hover:text-white'
                    }`}
                  >
                    <Contrast className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      onUpdateMask(m.id, { enabled: !m.enabled });
                      onCommitHistory();
                    }}
                    title={m.enabled ? 'Wyłącz maskę' : 'Włącz maskę'}
                    className="p-1 rounded bg-[#1B1B22] border border-[#2E2E38] text-[#A1A1AA] hover:text-white cursor-pointer"
                  >
                    {m.enabled ? <Eye className="w-3 h-3 text-[#60A5FA]" /> : <EyeOff className="w-3 h-3" />}
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteMask(m.id)}
                    title="Usuń maskę"
                    className="p-1 rounded bg-[#1B1B22] border border-[#2E2E38] text-[#8E8E98] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected Mask Controls */}
      {selectedMask && (
        <div className="pt-2 border-t border-[#26262C] space-y-2.5">
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11px] font-semibold text-[#F4F4F5] truncate">
              {selectedMask.name}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => {
                  onUpdateMask(selectedMask.id, { inverted: !selectedMask.inverted });
                  onCommitHistory();
                }}
                className={`px-2 py-0.5 rounded text-[10px] border cursor-pointer ${
                  selectedMask.inverted
                    ? 'bg-[#2563EB]/25 border-[#3B82F6] text-[#93C5FD]'
                    : 'bg-[#17171C] border-[#2C2C34] text-[#A1A1AA] hover:text-white'
                }`}
              >
                Odwróć
              </button>
              <button
                type="button"
                onClick={() => onResetMaskValues(selectedMask.id)}
                className="p-1 rounded bg-[#17171C] border border-[#2C2C34] text-[#A1A1AA] hover:text-white cursor-pointer"
                title="Resetuj parametry tej maski"
              >
                <RotateCcw className="w-3 h-3" />
              </button>
            </div>
          </div>

          {selectedMask.source === 'linear' && (
            <p className="text-[10px] text-[#7DD3FC]">
              Przeciągaj punkty początku i końca gradientu bezpośrednio na podglądzie zdjęcia.
            </p>
          )}
          {selectedMask.source === 'radial' && (
            <p className="text-[10px] text-[#FCD34D]">
              Przeciągaj środek lub krawędź elipsy radialnej na podglądzie zdjęcia.
            </p>
          )}
          {selectedMask.source === 'brush' && (
            <button
              type="button"
              onClick={() => onTogglePaintMask(selectedMask.id)}
              className={`w-full py-1.5 px-2.5 rounded text-[11px] font-semibold border flex items-center justify-center gap-1.5 cursor-pointer ${
                activeBrushMaskId === selectedMask.id
                  ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                  : 'bg-[#1B1B22] hover:bg-[#23232D] border-[#30303C] text-[#E4E4E7]'
              }`}
            >
              <Brush className="w-3.5 h-3.5" />
              {activeBrushMaskId === selectedMask.id
                ? 'Zakończ malowanie pędzlem'
                : 'Maluj pędzlem na zdjęciu'}
            </button>
          )}

          <StudioSlider
            label="Krycie maski"
            value={selectedMask.opacity}
            min={0}
            max={100}
            defaultValue={100}
            unit="%"
            onChange={(v) => onUpdateMask(selectedMask.id, { opacity: v })}
            onCommit={onCommitHistory}
          />

          {(selectedMask.source === 'radial' || selectedMask.source === 'linear') && (
            <StudioSlider
              label="Wtopienie (Feather)"
              value={selectedMask.feather}
              min={0}
              max={100}
              defaultValue={45}
              unit="%"
              onChange={(v) => onUpdateMask(selectedMask.id, { feather: v })}
              onCommit={onCommitHistory}
            />
          )}

          <div className="pt-1 border-t border-[#22222A] space-y-1">
            <StudioSlider
              label="Ekspozycja"
              value={selectedMask.adjustments.exposure}
              min={-2.5}
              max={2.5}
              step={0.05}
              unit=" EV"
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { exposure: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Kontrast"
              value={selectedMask.adjustments.contrast}
              min={-100}
              max={100}
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { contrast: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Temperatura"
              value={selectedMask.adjustments.temperature}
              min={-100}
              max={100}
              trackGradient="linear-gradient(90deg, #2563EB 0%, #3F3F46 50%, #F59E0B 100%)"
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { temperature: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Tinta"
              value={selectedMask.adjustments.tint}
              min={-100}
              max={100}
              trackGradient="linear-gradient(90deg, #16A34A 0%, #3F3F46 50%, #DB2777 100%)"
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { tint: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Nasycenie"
              value={selectedMask.adjustments.saturation}
              min={-100}
              max={100}
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { saturation: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Jaskrawość"
              value={selectedMask.adjustments.vibrance}
              min={-100}
              max={100}
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { vibrance: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Przesunięcie barwy"
              value={selectedMask.adjustments.hueShift}
              min={-180}
              max={180}
              unit="°"
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { hueShift: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Ostrość lokalna"
              value={selectedMask.adjustments.sharpness}
              min={-100}
              max={100}
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { sharpness: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Przejrzystość"
              value={selectedMask.adjustments.clarity}
              min={-100}
              max={100}
              onChange={(v) => onUpdateMaskValues(selectedMask.id, { clarity: v })}
              onCommit={onCommitHistory}
            />
          </div>
        </div>
      )}
    </div>
  );
};
