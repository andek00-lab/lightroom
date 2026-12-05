import React from 'react';
import {
  AlertTriangle,
  Compass,
  Eye,
  EyeOff,
  Plus,
  Sparkles,
  Sun,
  Sunrise,
  Trash2,
} from 'lucide-react';
import { StudioLight, StudioLightType } from '../types/editor';
import { STUDIO_LIGHT_PRESETS, StudioLightPreset } from '../data/presets';
import { StudioSlider } from './StudioSlider';

interface StudioRelightSectionProps {
  lights: StudioLight[];
  selectedLightId: string | null;
  hasSubjectMask: boolean;
  onSelectLight: (id: string | null) => void;
  onAddLight: () => void;
  onUpdateLight: (id: string, patch: Partial<StudioLight>) => void;
  onDeleteLight: (id: string) => void;
  onApplyPreset: (presetId: StudioLightPreset['id']) => void;
  onCommitHistory: () => void;
}

const LIGHT_COLOR_SWATCHES = [
  '#FFFFFF',
  '#FFE4B5',
  '#FDBA74',
  '#FCA5A5',
  '#93C5FD',
  '#C4B5FD',
];

const LIGHT_TYPE_OPTIONS: Array<{ id: StudioLightType; label: string }> = [
  { id: 'spot', label: 'Punktowe' },
  { id: 'directional', label: 'Kierunkowe' },
  { id: 'rim', label: 'Konturowe' },
  { id: 'backlight', label: 'Z tyłu' },
];

export const StudioRelightSection: React.FC<StudioRelightSectionProps> = ({
  lights,
  selectedLightId,
  hasSubjectMask,
  onSelectLight,
  onAddLight,
  onUpdateLight,
  onDeleteLight,
  onApplyPreset,
  onCommitHistory,
}) => {
  const selectedLight =
    lights.find((l) => l.id === selectedLightId) ?? lights[0] ?? null;
  const maxReached = lights.length >= 3;

  return (
    <div className="px-3.5 pb-3.5 space-y-3">
      {/* Header action: Dodaj światło + counter */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          disabled={maxReached}
          onClick={onAddLight}
          title={
            maxReached
              ? 'Osiągnięto limit 3 źródeł światła na zdjęcie'
              : 'Dodaj nowe źródło światła na podglądzie'
          }
          className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 disabled:cursor-not-allowed text-[11px] font-semibold text-white transition-colors cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          Dodaj światło
        </button>
        <span className="font-mono-num text-[10.5px] px-2 py-1 rounded bg-[#141418] border border-[#2A2A34] text-[#A1A1AA]">
          {lights.length}/3
        </span>
      </div>

      {/* 4 Presety */}
      <div className="space-y-1.5">
        <div className="text-[10.5px] font-medium text-[#8E8E98]">Gotowe ustawienia</div>
        <div className="grid grid-cols-2 gap-1.5">
          {STUDIO_LIGHT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => onApplyPreset(preset.id)}
              title={preset.description}
              className="text-left px-2.5 py-1.5 rounded bg-[#1E1E25] hover:bg-[#262630] border border-[#2B2B36] hover:border-[#3B82F6]/60 text-[11px] font-medium text-[#E4E4E7] transition-colors cursor-pointer"
            >
              {preset.name}
            </button>
          ))}
        </div>
      </div>

      {/* Active lights list */}
      {lights.length === 0 ? (
        <p className="text-[10.5px] text-[#71717A] leading-relaxed">
          Kliknij „Dodaj światło” lub wybierz gotowy preset, aby ustawić wirtualną lampę na zdjęciu.
        </p>
      ) : (
        <div className="space-y-1">
          {lights.map((light, idx) => {
            const isSel = selectedLight?.id === light.id;
            const typeLabel =
              light.type === 'spot'
                ? 'Punktowe'
                : light.type === 'directional'
                ? 'Kierunkowe'
                : light.type === 'rim'
                ? 'Konturowe'
                : 'Z tyłu';
            return (
              <div
                key={light.id}
                onClick={() => onSelectLight(light.id)}
                className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border text-[11px] cursor-pointer transition-colors ${
                  isSel
                    ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                    : 'bg-[#141418] border-[#26262E] text-[#D4D4D8] hover:bg-[#1B1B22]'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="font-mono-num text-[10px] w-4 h-4 rounded-full bg-[#24242E] flex items-center justify-center text-[#93C5FD] shrink-0">
                    {idx + 1}
                  </span>
                  {light.type === 'spot' && (
                    <Sun className="w-3.5 h-3.5 text-[#FBBF24] shrink-0" />
                  )}
                  {light.type === 'directional' && (
                    <Compass className="w-3.5 h-3.5 text-[#38BDF8] shrink-0" />
                  )}
                  {light.type === 'rim' && (
                    <Sparkles className="w-3.5 h-3.5 text-[#A78BFA] shrink-0" />
                  )}
                  {light.type === 'backlight' && (
                    <Sunrise className="w-3.5 h-3.5 text-[#FB923C] shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="font-medium truncate leading-tight">
                      {typeLabel} · {light.intensity}%
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onUpdateLight(light.id, { enabled: !light.enabled });
                      onCommitHistory();
                    }}
                    title={light.enabled ? 'Wyłącz światło' : 'Włącz światło'}
                    className={`p-1 rounded hover:bg-[#272732] cursor-pointer ${
                      light.enabled ? 'text-[#E4E4E7]' : 'text-[#52525B]'
                    }`}
                  >
                    {light.enabled ? (
                      <Eye className="w-3.5 h-3.5" />
                    ) : (
                      <EyeOff className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onDeleteLight(light.id);
                    }}
                    title="Usuń źródło światła"
                    className="p-1 rounded hover:bg-red-950/50 text-[#71717A] hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Selected Light Parameters */}
      {selectedLight && (
        <div className="pt-2 border-t border-[#26262C] space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#E4E4E7]">Rodzaj światła</span>
            <button
              type="button"
              onClick={() => {
                onUpdateLight(selectedLight.id, { enabled: !selectedLight.enabled });
                onCommitHistory();
              }}
              className={`px-2 py-0.5 text-[10px] font-semibold rounded border cursor-pointer ${
                selectedLight.enabled
                  ? 'bg-[#2563EB]/20 border-[#3B82F6] text-[#93C5FD]'
                  : 'bg-[#141418] border-[#2C2C34] text-[#8E8E98]'
              }`}
            >
              {selectedLight.enabled ? 'Włączone' : 'Wyłączone'}
            </button>
          </div>

          <div className="grid grid-cols-2 gap-1">
            {LIGHT_TYPE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  onUpdateLight(selectedLight.id, { type: opt.id });
                  onCommitHistory();
                }}
                className={`py-1.5 px-2 rounded text-[10.5px] font-semibold border transition-colors cursor-pointer ${
                  selectedLight.type === opt.id
                    ? 'bg-[#2563EB] border-[#60A5FA] text-white'
                    : 'bg-[#1B1B22] border-[#2C2C36] text-[#A1A1AA] hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {selectedLight.type === 'rim' && !hasSubjectMask && (
            <div className="p-2.5 rounded-md bg-[#2A1D12] border border-[#78350F] text-[10.5px] text-[#FDE68A] flex items-start gap-2 leading-relaxed">
              <AlertTriangle className="w-4 h-4 text-[#FBBF24] shrink-0 mt-0.5" />
              <span>
                Brak maski postaci — światło konturowe nie jest symulowane na pełnym zdjęciu. Użyj najpierw narzędzia <strong>„Usuń tło”</strong> (BiRefNet) lub <strong>„GrabCut”</strong>, albo wczytaj PNG z przezroczystością.
              </span>
            </div>
          )}

          {selectedLight.type === 'backlight' && !hasSubjectMask && (
            <div className="p-2 rounded-md bg-[#1B1D24] border border-[#2F3544] text-[10px] text-[#CBD5E1] leading-relaxed">
              Wskazówka: po wycięciu tła (<strong>„Usuń tło”</strong> lub <strong>„GrabCut”</strong>) światło z tyłu tworzy poświatę za sylwetką i włosami. Bez maski działa jako miękka poświata studyjna.
            </div>
          )}

          <div>
            <StudioSlider
              label="Moc"
              value={selectedLight.intensity}
              min={0}
              max={100}
              defaultValue={58}
              unit="%"
              onChange={(v) => onUpdateLight(selectedLight.id, { intensity: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Temperatura"
              value={selectedLight.temperature}
              min={-100}
              max={100}
              defaultValue={0}
              trackGradient="linear-gradient(90deg, #38BDF8 0%, #52525B 50%, #F59E0B 100%)"
              onChange={(v) => onUpdateLight(selectedLight.id, { temperature: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Rozmiar źródła"
              value={selectedLight.size}
              min={10}
              max={100}
              defaultValue={50}
              unit="%"
              onChange={(v) => onUpdateLight(selectedLight.id, { size: v })}
              onCommit={onCommitHistory}
            />
            <StudioSlider
              label="Miękkość światła"
              value={selectedLight.softness}
              min={0}
              max={100}
              defaultValue={76}
              unit="%"
              onChange={(v) => onUpdateLight(selectedLight.id, { softness: v })}
              onCommit={onCommitHistory}
            />
            {selectedLight.type === 'directional' && (
              <StudioSlider
                label="Kierunek"
                value={selectedLight.angle}
                min={0}
                max={360}
                defaultValue={14}
                unit="°"
                onChange={(v) => onUpdateLight(selectedLight.id, { angle: v })}
                onCommit={onCommitHistory}
              />
            )}
          </div>

          {/* Optional custom color tint */}
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center justify-between">
              <label className="flex items-center gap-2 text-[11px] text-[#D4D4D8] cursor-pointer">
                <input
                  type="checkbox"
                  checked={selectedLight.useCustomColor}
                  onChange={(e) => {
                    onUpdateLight(selectedLight.id, { useCustomColor: e.target.checked });
                    onCommitHistory();
                  }}
                  className="accent-[#3B82F6] cursor-pointer"
                />
                <span>Barwa światła</span>
              </label>
              <input
                type="color"
                value={selectedLight.color}
                onChange={(e) =>
                  onUpdateLight(selectedLight.id, {
                    color: e.target.value,
                    useCustomColor: true,
                  })
                }
                onBlur={onCommitHistory}
                className="w-6 h-5 rounded border border-[#32323E] bg-transparent cursor-pointer"
                title="Wybierz barwę światła"
              />
            </div>

            {selectedLight.useCustomColor && (
              <div className="flex items-center gap-1.5 pt-0.5">
                {LIGHT_COLOR_SWATCHES.map((hex) => (
                  <button
                    key={hex}
                    type="button"
                    onClick={() => {
                      onUpdateLight(selectedLight.id, { color: hex, useCustomColor: true });
                      onCommitHistory();
                    }}
                    className={`w-6 h-5 rounded border cursor-pointer transition-transform ${
                      selectedLight.color.toUpperCase() === hex
                        ? 'border-white scale-105'
                        : 'border-[#32323E]'
                    }`}
                    style={{ backgroundColor: hex }}
                    title={hex}
                  />
                ))}
              </div>
            )}
          </div>

          <p className="text-[10px] text-[#71717A] leading-snug">
            Przeciągnij uchwyt na podglądzie zdjęcia, aby zmienić położenie{selectedLight.type === 'directional' ? ' lub grot strzałki, aby ustawić kąt' : ''}.
          </p>
        </div>
      )}
    </div>
  );
};
