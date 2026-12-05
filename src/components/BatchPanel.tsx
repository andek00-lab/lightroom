import React, { useRef, useState } from 'react';
import {
  Check,
  CheckSquare,
  Download,
  FolderArchive,
  Layers,
  Loader2,
  Sliders,
  Square,
  Upload,
} from 'lucide-react';
import {
  FaceRetouchSettings,
  LightroomSettings,
  SamplePhoto,
} from '../types/editor';
import { DEFAULT_LIGHTROOM, LIGHTROOM_PRESETS } from '../data/presets';
import {
  BatchProcessedFile,
  BatchResizeMode,
  runBatchProcessing,
} from '../engine/batchProcessor';
import { StudioSlider } from './StudioSlider';

interface BatchPanelProps {
  photos: SamplePhoto[];
  activeLightroom: LightroomSettings;
  activeRetouch: FaceRetouchSettings;
  onUploadPhotos: (files: FileList | File[]) => void;
  onApplyPresetToCurrent: (values: Partial<LightroomSettings>) => void;
  onShowToast: (text: string, type?: 'info' | 'error') => void;
}

export const BatchPanel: React.FC<BatchPanelProps> = ({
  photos,
  activeLightroom,
  activeRetouch,
  onUploadPhotos,
  onApplyPresetToCurrent,
  onShowToast,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    photos.slice(0, 3).map((p) => p.id)
  );
  const [settingsSource, setSettingsSource] = useState<'current' | 'preset'>('current');
  const [selectedPresetId, setSelectedPresetId] = useState<string>(
    LIGHTROOM_PRESETS[0]?.id ?? ''
  );
  const [includeRetouch, setIncludeRetouch] = useState(false);
  const [resizeMode, setResizeMode] = useState<BatchResizeMode>('max-side');
  const [targetWidth, setTargetWidth] = useState(1920);
  const [targetHeight, setTargetHeight] = useState(1080);
  const [format, setFormat] = useState<'jpeg' | 'png'>('jpeg');
  const [quality, setQuality] = useState(92);
  const [filePrefix, setFilePrefix] = useState('seria');

  const [isRunning, setIsRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number; label: string }>({
    done: 0,
    total: 0,
    label: '',
  });
  const [results, setResults] = useState<BatchProcessedFile[]>([]);
  const [zipBlob, setZipBlob] = useState<Blob | null>(null);

  const selectedPhotos = photos.filter((p) => selectedIds.includes(p.id));

  const togglePhoto = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const selectAll = () => setSelectedIds(photos.map((p) => p.id));
  const clearAll = () => setSelectedIds([]);

  const triggerDownload = (blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  };

  const handleRunBatch = async () => {
    if (selectedPhotos.length === 0) {
      onShowToast('Zaznacz co najmniej jedno zdjęcie do obróbki seryjnej.', 'error');
      return;
    }

    const preset = LIGHTROOM_PRESETS.find((p) => p.id === selectedPresetId);
    const effectiveLightroom: LightroomSettings =
      settingsSource === 'current'
        ? activeLightroom
        : { ...DEFAULT_LIGHTROOM, ...(preset?.values ?? {}) };

    setIsRunning(true);
    setResults([]);
    setZipBlob(null);
    setProgress({ done: 0, total: selectedPhotos.length, label: 'Start...' });

    try {
      const out = await runBatchProcessing({
        photos: selectedPhotos,
        lightroom: effectiveLightroom,
        applyRetouch: includeRetouch,
        retouch: activeRetouch,
        resizeMode,
        targetWidth,
        targetHeight,
        format,
        quality: quality / 100,
        filePrefix,
        onProgress: (done, total, currentName) => {
          setProgress({ done, total, label: currentName });
        },
      });
      setResults(out.files);
      setZipBlob(out.zipBlob);
      triggerDownload(out.zipBlob, `${filePrefix.trim() || 'photoclip-seria'}.zip`);
      onShowToast(`Przetworzono ${out.files.length} zdjęć i pobrano archiwum ZIP.`);
    } catch (err) {
      onShowToast(
        err instanceof Error ? err.message : 'Błąd podczas obróbki seryjnej.',
        'error'
      );
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center gap-2">
          <Layers className="w-4 h-4 text-[#38BDF8]" />
          <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Obróbka seryjna zdjęć</h3>
        </div>
        <p className="text-[11px] text-[#8E8E98] mt-1 leading-relaxed">
          Zaznacz grupę zdjęć, zsynchronizuj ustawienia lub preset, zmień rozmiar i wyeksportuj całą paczkę w ZIP.
        </p>
      </div>

      {/* Upload multiple files straight into batch */}
      <input
        ref={fileInputRef}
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
        onClick={() => fileInputRef.current?.click()}
        className="w-full py-2 px-3 rounded-md border border-dashed border-[#343442] hover:border-[#3B82F6] bg-[#131317] hover:bg-[#191921] text-[11px] font-medium text-[#D4D4D8] flex items-center justify-center gap-1.5 cursor-pointer"
      >
        <Upload className="w-3.5 h-3.5 text-[#60A5FA]" />
        Dodaj wiele zdjęć do serii
      </button>

      {/* Multi-photo picker */}
      <div className="space-y-2">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-semibold text-[#E4E4E7]">
            Wybrane ({selectedPhotos.length}/{photos.length})
          </span>
          <div className="flex items-center gap-2 text-[10px]">
            <button type="button" onClick={selectAll} className="text-[#60A5FA] hover:underline cursor-pointer">
              Wszystkie
            </button>
            <button type="button" onClick={clearAll} className="text-[#8E8E98] hover:text-white cursor-pointer">
              Wyczyść
            </button>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-1.5 max-h-44 overflow-y-auto pr-0.5">
          {photos.map((photo) => {
            const checked = selectedIds.includes(photo.id);
            return (
              <button
                key={photo.id}
                type="button"
                onClick={() => togglePhoto(photo.id)}
                title={photo.name}
                className={`relative aspect-square rounded overflow-hidden border transition-all cursor-pointer ${
                  checked
                    ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]/50'
                    : 'border-[#272730] opacity-70 hover:opacity-100'
                }`}
              >
                <img src={photo.src} alt={photo.name} className="w-full h-full object-cover" />
                <div className="absolute top-1 left-1 rounded bg-black/75 p-0.5 text-white">
                  {checked ? (
                    <CheckSquare className="w-3 h-3 text-[#60A5FA]" />
                  ) : (
                    <Square className="w-3 h-3 text-[#A1A1AA]" />
                  )}
                </div>
                <div className="absolute inset-x-0 bottom-0 bg-black/70 px-1 py-0.5 text-[8px] text-white truncate">
                  {photo.name}
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Sync / Preset Selection */}
      <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[#F4F4F5]">
          <Sliders className="w-3.5 h-3.5 text-[#60A5FA]" />
          Ustawienia korekcji dla serii
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setSettingsSource('current')}
            className={`py-1.5 px-2 rounded border text-[10px] font-medium cursor-pointer ${
              settingsSource === 'current'
                ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white'
                : 'bg-[#18181F] border-[#2C2C34] text-[#9A9AA6]'
            }`}
          >
            Synchronizuj bieżące
          </button>
          <button
            type="button"
            onClick={() => setSettingsSource('preset')}
            className={`py-1.5 px-2 rounded border text-[10px] font-medium cursor-pointer ${
              settingsSource === 'preset'
                ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white'
                : 'bg-[#18181F] border-[#2C2C34] text-[#9A9AA6]'
            }`}
          >
            Nałóż preset
          </button>
        </div>

        {settingsSource === 'preset' && (
          <div className="space-y-1.5">
            <select
              value={selectedPresetId}
              onChange={(e) => setSelectedPresetId(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded bg-[#101014] border border-[#2C2C34] text-[11px] text-white"
            >
              {LIGHTROOM_PRESETS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => {
                const p = LIGHTROOM_PRESETS.find((x) => x.id === selectedPresetId);
                if (p) onApplyPresetToCurrent(p.values);
              }}
              className="w-full py-1 px-2 rounded bg-[#1B1B24] hover:bg-[#242430] border border-[#2E2E3A] text-[10px] text-[#93C5FD] cursor-pointer"
            >
              Podejrzyj preset na bieżącym zdjęciu
            </button>
          </div>
        )}

        <label className="flex items-center justify-between gap-2 pt-1 text-[10px] text-[#C8C8D2] cursor-pointer">
          <span>Uwzględnij retusz twarzy i cery</span>
          <input
            type="checkbox"
            checked={includeRetouch}
            onChange={(e) => setIncludeRetouch(e.target.checked)}
            className="accent-[#3B82F6] w-3.5 h-3.5"
          />
        </label>
      </div>

      {/* Batch Resize */}
      <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
        <div className="text-[11px] font-semibold text-[#F4F4F5]">Seryjna zmiana rozmiaru</div>

        <select
          value={resizeMode}
          onChange={(e) => setResizeMode(e.target.value as BatchResizeMode)}
          className="w-full px-2.5 py-1.5 rounded bg-[#101014] border border-[#2C2C34] text-[11px] text-white"
        >
          <option value="original">Oryginalna rozdzielczość</option>
          <option value="max-side">Maksymalny bok (proporcjonalnie)</option>
          <option value="exact-cover">Dokładny wymiar (Wypełnij / Przytnij)</option>
          <option value="exact-contain">Dokładny wymiar (Dopasuj w ramce)</option>
        </select>

        {resizeMode !== 'original' && (
          <>
            <div className="grid grid-cols-2 gap-1.5">
              <div>
                <label className="text-[10px] text-[#8E8E98]">
                  {resizeMode === 'max-side' ? 'Maks. bok (px)' : 'Szerokość (px)'}
                </label>
                <input
                  type="number"
                  min={128}
                  max={4096}
                  value={targetWidth}
                  onChange={(e) => setTargetWidth(Number(e.target.value) || 1080)}
                  className="w-full mt-0.5 px-2 py-1 rounded bg-[#101014] border border-[#2C2C34] text-[11px] font-mono-num text-white"
                />
              </div>
              {resizeMode !== 'max-side' && (
                <div>
                  <label className="text-[10px] text-[#8E8E98]">Wysokość (px)</label>
                  <input
                    type="number"
                    min={128}
                    max={4096}
                    value={targetHeight}
                    onChange={(e) => setTargetHeight(Number(e.target.value) || 1080)}
                    className="w-full mt-0.5 px-2 py-1 rounded bg-[#101014] border border-[#2C2C34] text-[11px] font-mono-num text-white"
                  />
                </div>
              )}
            </div>

            <div className="flex flex-wrap gap-1">
              {[
                { label: '1920px', w: 1920, h: 1080, mode: 'max-side' as const },
                { label: '1080×1080', w: 1080, h: 1080, mode: 'exact-cover' as const },
                { label: '1080×1350', w: 1080, h: 1350, mode: 'exact-cover' as const },
                { label: '1080×1920', w: 1080, h: 1920, mode: 'exact-cover' as const },
              ].map((sz) => (
                <button
                  key={sz.label}
                  type="button"
                  onClick={() => {
                    setResizeMode(sz.mode);
                    setTargetWidth(sz.w);
                    setTargetHeight(sz.h);
                  }}
                  className="px-2 py-0.5 rounded bg-[#1A1A22] hover:bg-[#23232E] border border-[#2C2C36] text-[10px] font-mono-num text-[#A1A1AA] hover:text-white cursor-pointer"
                >
                  {sz.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>

      {/* Export Settings */}
      <div className="p-3 rounded-lg bg-[#131317] border border-[#282832] space-y-2.5">
        <div className="grid grid-cols-2 gap-1.5">
          {(['jpeg', 'png'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              onClick={() => setFormat(fmt)}
              className={`py-1.5 rounded border text-[11px] font-semibold uppercase cursor-pointer ${
                format === fmt
                  ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white'
                  : 'bg-[#18181F] border-[#2C2C34] text-[#9A9AA6]'
              }`}
            >
              {fmt === 'jpeg' ? 'JPG' : 'PNG'}
            </button>
          ))}
        </div>

        {format === 'jpeg' && (
          <StudioSlider
            label="Jakość JPG"
            value={quality}
            min={65}
            max={100}
            defaultValue={92}
            unit="%"
            onChange={setQuality}
          />
        )}

        <div>
          <label className="text-[10px] text-[#8E8E98]">Prefiks nazw plików</label>
          <input
            type="text"
            value={filePrefix}
            onChange={(e) => setFilePrefix(e.target.value)}
            placeholder="np. sesja-klienta"
            className="w-full mt-0.5 px-2.5 py-1.5 rounded bg-[#101014] border border-[#2C2C34] text-[11px] text-white"
          />
        </div>
      </div>

      <button
        type="button"
        disabled={isRunning || selectedPhotos.length === 0}
        onClick={handleRunBatch}
        className="w-full py-2.5 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-[12px] font-semibold text-white flex items-center justify-center gap-2 cursor-pointer"
      >
        {isRunning ? (
          <Loader2 className="w-4 h-4 animate-spin" />
        ) : (
          <FolderArchive className="w-4 h-4" />
        )}
        {isRunning
          ? `Przetwarzanie (${progress.done}/${progress.total})...`
          : `Przetwórz i pobierz ZIP (${selectedPhotos.length})`}
      </button>

      {isRunning && progress.total > 0 && (
        <div className="space-y-1">
          <div className="h-1.5 w-full rounded bg-[#1D1D24] overflow-hidden">
            <div
              className="h-full bg-[#38BDF8] transition-all"
              style={{ width: `${Math.round((progress.done / progress.total) * 100)}%` }}
            />
          </div>
          <div className="text-[10px] text-[#9A9AA6] truncate">{progress.label}</div>
        </div>
      )}

      {results.length > 0 && (
        <div className="p-2.5 rounded-lg bg-[#101816] border border-[#166534]/50 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-semibold text-[#86EFAC]">
            <span className="flex items-center gap-1">
              <Check className="w-3.5 h-3.5" />
              Gotowe ({results.length})
            </span>
            {zipBlob && (
              <button
                type="button"
                onClick={() => triggerDownload(zipBlob, `${filePrefix.trim() || 'photoclip-seria'}.zip`)}
                className="text-[10px] text-[#60A5FA] hover:underline cursor-pointer"
              >
                Pobierz ZIP ponownie
              </button>
            )}
          </div>
          <div className="space-y-1 max-h-36 overflow-y-auto">
            {results.map((f) => (
              <div
                key={f.id}
                className="flex items-center justify-between gap-2 p-1 rounded bg-[#141418] text-[10px]"
              >
                <div className="flex items-center gap-1.5 min-w-0">
                  <img src={f.previewUrl} alt={f.name} className="w-6 h-6 rounded object-cover shrink-0" />
                  <span className="text-[#E4E4E7] truncate">{f.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      new Blob([new Uint8Array(f.data)], {
                        type: format === 'png' ? 'image/png' : 'image/jpeg',
                      }),
                      f.name
                    )
                  }
                  className="p-1 text-[#60A5FA] hover:text-white cursor-pointer shrink-0"
                  title="Pobierz pojedynczy plik"
                >
                  <Download className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
