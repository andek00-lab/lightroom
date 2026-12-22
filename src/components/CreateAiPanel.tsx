import { legacyAiClient } from '../engine/providers/aiProviderClient';
import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  Download,
  FolderOpen,
  Globe,
  Image as ImageIcon,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { PhotoLayer, SamplePhoto } from '../types/editor';
import { imageToDataUrl } from '../engine/backgroundRemoval';

export interface CharacterReferenceImage {
  id: string;
  dataUrl: string;
  name: string;
}

export interface GeneratedAiAsset {
  id: string;
  dataUrl: string;
  prompt: string;
  mode: 'generate' | 'edit';
  aspectRatio: string;
  imageSize: '1K' | '2K' | '4K';
  note?: string;
  createdAt: number;
}

interface CreateAiPanelProps {
  canvasWidth: number;
  canvasHeight: number;
  targetPhotoLayer: PhotoLayer | null;
  photos: SamplePhoto[];
  characterName: string;
  characterRefs: CharacterReferenceImage[];
  onChangeCharacterName: (name: string) => void;
  onAddCharacterRefs: (items: CharacterReferenceImage[]) => void;
  onRemoveCharacterRef: (id: string) => void;
  onClearCharacterRefs: () => void;
  onCaptureFullCanvas: () => string | null;
  onAddAsLayer: (dataUrl: string, name: string) => void;
  onReplaceActiveLayer: (layerId: string, dataUrl: string) => void;
  onSetAsBackgroundImage: (dataUrl: string, name: string) => void;
  onOpenAsNewProject: (dataUrl: string, name: string) => void;
  onShowToast: (text: string, type?: 'info' | 'error') => void;
}

const MAX_CHARACTER_REFS = 5;
const STANDARD_RATIOS = ['1:1', '3:4', '4:3', '9:16', '16:9'] as const;
const PANORAMIC_RATIOS = ['1:4', '4:1', '1:8', '8:1'] as const;
const IMAGE_SIZES = ['1K', '2K', '4K'] as const;

const GENERATE_CHIPS = [
  {
    label: 'Portret studyjny',
    prompt:
      'Profesjonalny portret studyjny postaci, miękkie oświetlenie typu Rembrandt, ciemne tło gradientowe, obiektyw 85mm f/1.4, fotorealizm',
  },
  {
    label: 'Plener miejski',
    prompt:
      'Postać na nowoczesnej europejskiej ulicy o złotej godzinie, naturalne światło słoneczne, lekko rozmyte tło bokeh, styl editorial',
  },
  {
    label: 'Scena kinowa',
    prompt:
      'Postać w kawiarni wieczorem przy ciepłym świetle lamp, kinowa kolorystyka 35mm, naturalny uśmiech i detale twarzy',
  },
  {
    label: 'Plakat cyberpunk',
    prompt:
      'Postać na futurystycznej ulicy nocą w deszczu, odbicia neonów cyjanowych i magentowych, dynamiczne kinowe ujęcie',
  },
];

const EDIT_CHIPS = [
  {
    label: 'Złota godzina',
    prompt:
      'Zmień oświetlenie sceny na ciepłe, miękkie światło złotej godziny tuż przed zachodem słońca, zachowaj naturalne rysy i detale',
  },
  {
    label: 'Tło studyjne',
    prompt:
      'Zamień tło na eleganckie gładkie tło fotograficzne w kolorze głębokiego grafitu z subtelnym rozświetleniem za postacią',
  },
  {
    label: 'Styl filmowy 35mm',
    prompt:
      'Nadaj zdjęciu analogowy wygląd kliszy Kodak Portra 400 z naturalnym ziarnem, ciepłymi tonami skóry i delikatnym kontrastem',
  },
  {
    label: 'Zmień stylizację',
    prompt:
      'Zmień strój postaci na elegancką ciemną marynarkę i zachowaj dokładnie rysy twarzy oraz fryzurę',
  },
];

function findClosestRatio(width: number, height: number): string {
  const target = width / Math.max(1, height);
  const candidates: Array<{ label: string; value: number }> = [
    { label: '1:1', value: 1 },
    { label: '3:4', value: 3 / 4 },
    { label: '4:3', value: 4 / 3 },
    { label: '9:16', value: 9 / 16 },
    { label: '16:9', value: 16 / 9 },
    { label: '1:4', value: 1 / 4 },
    { label: '4:1', value: 4 },
    { label: '1:8', value: 1 / 8 },
    { label: '8:1', value: 8 },
  ];
  let best = candidates[0];
  let bestDiff = Math.abs(target - best.value);
  for (const c of candidates) {
    const diff = Math.abs(target - c.value);
    if (diff < bestDiff) {
      best = c;
      bestDiff = diff;
    }
  }
  return best.label;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export const CreateAiPanel: React.FC<CreateAiPanelProps> = ({
  canvasWidth,
  canvasHeight,
  targetPhotoLayer,
  photos,
  characterName,
  characterRefs,
  onChangeCharacterName,
  onAddCharacterRefs,
  onRemoveCharacterRef,
  onClearCharacterRefs,
  onCaptureFullCanvas,
  onAddAsLayer,
  onReplaceActiveLayer,
  onSetAsBackgroundImage,
  onOpenAsNewProject,
  onShowToast,
}) => {
  const [mode, setMode] = useState<'generate' | 'edit'>('generate');
  const [editSource, setEditSource] = useState<'layer' | 'canvas'>('layer');
  const [prompt, setPrompt] = useState('');
  const [aspectRatio, setAspectRatio] = useState<string>('1:1');
  const [showMoreRatios, setShowMoreRatios] = useState(false);
  const [imageSize, setImageSize] = useState<'1K' | '2K' | '4K'>('1K');
  const [useWebSearch, setUseWebSearch] = useState(false);

  const [isDraggingRef, setIsDraggingRef] = useState(false);
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false);
  const refInputRef = useRef<HTMLInputElement | null>(null);

  const [isGenerating, setIsGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [history, setHistory] = useState<GeneratedAiAsset[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);

  const selectedAsset = useMemo(
    () => history.find((item) => item.id === selectedAssetId) ?? history[0] ?? null,
    [history, selectedAssetId]
  );

  const activeLayerPreviewSrc = useMemo(() => {
    if (!targetPhotoLayer) return null;
    return targetPhotoLayer.useCutout && targetPhotoLayer.cutoutSrc
      ? targetPhotoLayer.cutoutSrc
      : targetPhotoLayer.imageSrc;
  }, [targetPhotoLayer]);

  const remainingRefSlots = Math.max(0, MAX_CHARACTER_REFS - characterRefs.length);

  const handleUploadReferenceFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, remainingRefSlots);

    if (files.length === 0) {
      if (remainingRefSlots === 0) {
        onShowToast(`Osiągnięto limit ${MAX_CHARACTER_REFS} zdjęć referencyjnych postaci.`, 'error');
      }
      return;
    }

    try {
      const prepared: CharacterReferenceImage[] = [];
      for (const file of files) {
        const raw = await readFileAsDataUrl(file);
        const normalized = await imageToDataUrl(raw, 960, 'image/jpeg', 0.88);
        prepared.push({
          id: `cref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          dataUrl: normalized,
          name: file.name.replace(/\.[^.]+$/, ''),
        });
      }
      onAddCharacterRefs(prepared);
      onShowToast(
        prepared.length === 1
          ? `Dodano referencję postaci „${prepared[0].name}”.`
          : `Dodano ${prepared.length} obrazy referencyjne postaci.`
      );
    } catch {
      onShowToast('Nie udało się przetworzyć wybranego obrazu referencyjnego.', 'error');
    }
  };

  const handleAddSrcAsReference = async (src: string, name: string) => {
    if (remainingRefSlots <= 0) {
      onShowToast(`Możesz dodać maksymalnie ${MAX_CHARACTER_REFS} referencji postaci.`, 'error');
      return;
    }
    try {
      const normalized = await imageToDataUrl(src, 960, 'image/jpeg', 0.88);
      onAddCharacterRefs([
        {
          id: `cref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
          dataUrl: normalized,
          name,
        },
      ]);
      onShowToast(`Dodano „${name}” jako referencję postaci.`);
    } catch {
      onShowToast('Nie udało się wczytać obrazu do referencji postaci.', 'error');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = prompt.trim();
    if (!clean) {
      setErrorMsg('Wpisz opis tego, co AI ma wygenerować lub zmienić.');
      return;
    }

    setErrorMsg(null);
    setIsGenerating(true);

    try {
      let sourceDataUrl: string | undefined;
      if (mode === 'edit') {
        if (editSource === 'canvas') {
          const canvasSnap = onCaptureFullCanvas();
          if (!canvasSnap) {
            throw new Error('Płótno nie jest jeszcze gotowe do przechwycenia.');
          }
          sourceDataUrl = await imageToDataUrl(canvasSnap, 1536, 'image/png', 0.92);
        } else {
          if (!activeLayerPreviewSrc) {
            throw new Error('Brak aktywnej warstwy zdjęcia do edycji.');
          }
          sourceDataUrl = await imageToDataUrl(activeLayerPreviewSrc, 1536, 'image/png', 0.92);
        }
      }

      const resp = await legacyAiClient.authenticatedFetch('/api/ai/create-image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: clean,
          mode,
          imageDataUrl: sourceDataUrl,
          referenceImages: characterRefs.map((r) => ({ dataUrl: r.dataUrl, name: r.name })),
          characterName: characterName.trim() || undefined,
          aspectRatio,
          imageSize,
          useWebSearch,
        }),
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || !data.imageDataUrl) {
        throw new Error(data.error || `Błąd serwera (${resp.status}) podczas tworzenia obrazu AI.`);
      }

      const created: GeneratedAiAsset = {
        id: `ai-${Date.now().toString(36)}`,
        dataUrl: data.imageDataUrl,
        prompt: clean,
        mode,
        aspectRatio: data.aspectRatio || aspectRatio,
        imageSize: (data.imageSize || imageSize) as '1K' | '2K' | '4K',
        note: data.note,
        createdAt: Date.now(),
      };

      setHistory((prev) => [created, ...prev].slice(0, 12));
      setSelectedAssetId(created.id);
      onShowToast(
        mode === 'generate'
          ? 'Wygenerowano nowy obraz AI. Wybierz, jak chcesz go użyć na płótnie.'
          : 'Zakończono edycję obrazu przez AI. Wybierz sposób wstawienia wyniku.'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Nie udało się wygenerować obrazu AI.';
      setErrorMsg(msg);
      onShowToast(msg, 'error');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleDownloadAsset = (asset: GeneratedAiAsset) => {
    const a = document.createElement('a');
    a.href = asset.dataUrl;
    a.download = `photoclip-ai-${asset.id}.png`;
    a.click();
  };

  const shortAssetName = (asset: GeneratedAiAsset) => {
    const clean = asset.prompt.replace(/\s+/g, ' ').trim();
    return clean.length > 26 ? `AI: ${clean.slice(0, 26)}…` : `AI: ${clean}`;
  };

  return (
    <div className="space-y-4">
      <div>
        <div className="flex items-center justify-between gap-2 mb-1">
          <div className="flex items-center gap-1.5">
            <Wand2 className="w-4 h-4 text-[#38BDF8]" />
            <h3 className="text-[13px] font-semibold text-[#F4F4F5]">Stwórz z AI</h3>
          </div>
          <span className="text-[9px] font-mono-num px-1.5 py-0.5 rounded bg-[#142334] border border-[#23486B] text-[#7DD3FC]">
            Nano Banana 2.1
          </span>
        </div>
        <p className="text-[11px] text-[#8E8E98]">
          Twórz spójne obrazy postaci na podstawie zdjęć referencyjnych lub edytuj aktywne zdjęcie.
        </p>
      </div>

      {/* Mode Switcher */}
      <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-[#111115] border border-[#262630]">
        <button
          type="button"
          onClick={() => {
            setMode('generate');
            setErrorMsg(null);
          }}
          className={`py-1.5 px-2 rounded text-[11px] font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
            mode === 'generate'
              ? 'bg-[#2563EB] text-white'
              : 'text-[#9A9AA6] hover:text-white'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5" />
          Generuj obraz
        </button>
        <button
          type="button"
          onClick={() => {
            setMode('edit');
            setErrorMsg(null);
          }}
          className={`py-1.5 px-2 rounded text-[11px] font-semibold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
            mode === 'edit'
              ? 'bg-[#2563EB] text-white'
              : 'text-[#9A9AA6] hover:text-white'
          }`}
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Edytuj zdjęcie
        </button>
      </div>

      {/* CHARACTER REFERENCE IMAGES PANEL */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setIsDraggingRef(true);
        }}
        onDragLeave={() => setIsDraggingRef(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDraggingRef(false);
          if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            handleUploadReferenceFiles(e.dataTransfer.files);
          }
        }}
        className={`p-2.5 rounded-lg border transition-colors space-y-2.5 ${
          isDraggingRef
            ? 'bg-[#172536] border-[#38BDF8]'
            : 'bg-[#131318] border-[#282834]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5 text-[#38BDF8]" />
            <span className="text-[11px] font-semibold text-[#F4F4F5]">
              Referencje postaci
            </span>
            <span className="text-[10px] font-mono-num px-1.5 py-0.5 rounded bg-[#1E1E26] border border-[#2D2D38] text-[#93C5FD]">
              {characterRefs.length}/{MAX_CHARACTER_REFS}
            </span>
          </div>
          {characterRefs.length > 0 && (
            <button
              type="button"
              onClick={onClearCharacterRefs}
              className="text-[10px] text-[#8E8E98] hover:text-red-300 cursor-pointer"
            >
              Wyczyść
            </button>
          )}
        </div>

        <input
          type="text"
          value={characterName}
          onChange={(e) => onChangeCharacterName(e.target.value)}
          placeholder="Nazwa lub cecha postaci (opcjonalnie, np. Kasia)"
          className="w-full rounded bg-[#0F0F13] border border-[#272732] focus:border-[#3B82F6] focus:outline-none px-2 py-1.5 text-[10px] text-[#ECECEF] placeholder-[#686876]"
        />

        <input
          ref={refInputRef}
          type="file"
          accept="image/*"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleUploadReferenceFiles(e.target.files);
            }
            e.target.value = '';
          }}
        />

        {/* Reference Slots */}
        <div className="grid grid-cols-5 gap-1.5">
          {Array.from({ length: MAX_CHARACTER_REFS }).map((_, idx) => {
            const item = characterRefs[idx];
            if (item) {
              return (
                <div
                  key={item.id}
                  className="group relative aspect-square rounded-md overflow-hidden border border-[#3B82F6]/60 bg-[#0E0E12]"
                  title={item.name}
                >
                  <img
                    src={item.dataUrl}
                    alt={item.name}
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute bottom-0.5 left-0.5 px-1 rounded bg-black/75 text-[8px] font-mono-num text-[#93C5FD]">
                    #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => onRemoveCharacterRef(item.id)}
                    title="Usuń obraz referencyjny"
                    className="absolute top-0.5 right-0.5 p-0.5 rounded bg-black/80 hover:bg-red-600 text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                  >
                    <X className="w-2.5 h-2.5" />
                  </button>
                </div>
              );
            }
            return (
              <button
                key={`empty-${idx}`}
                type="button"
                onClick={() => refInputRef.current?.click()}
                title="Kliknij lub upuść zdjęcie referencyjne postaci"
                className="aspect-square rounded-md border border-dashed border-[#323240] hover:border-[#38BDF8] bg-[#101014] hover:bg-[#181B24] flex items-center justify-center text-[#686876] hover:text-[#38BDF8] transition-colors cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
            );
          })}
        </div>

        {/* Add Reference Source Buttons */}
        <div className="grid grid-cols-3 gap-1">
          <button
            type="button"
            disabled={remainingRefSlots === 0}
            onClick={() => refInputRef.current?.click()}
            className="py-1 px-1.5 rounded bg-[#1B1B23] hover:bg-[#252530] border border-[#2C2C38] disabled:opacity-45 text-[10px] font-medium text-[#D4D4D8] flex items-center justify-center gap-1 cursor-pointer"
            title="Wgraj zdjęcia postaci z komputera"
          >
            <Upload className="w-3 h-3 text-[#60A5FA]" />
            Z dysku
          </button>

          <button
            type="button"
            disabled={remainingRefSlots === 0 || !activeLayerPreviewSrc}
            onClick={() => {
              if (activeLayerPreviewSrc && targetPhotoLayer) {
                handleAddSrcAsReference(activeLayerPreviewSrc, targetPhotoLayer.name);
              }
            }}
            className="py-1 px-1.5 rounded bg-[#1B1B23] hover:bg-[#252530] border border-[#2C2C38] disabled:opacity-45 text-[10px] font-medium text-[#D4D4D8] flex items-center justify-center gap-1 cursor-pointer"
            title="Dodaj aktywną warstwę zdjęcia jako referencję"
          >
            <UserCheck className="w-3 h-3 text-[#38BDF8]" />
            Z warstwy
          </button>

          <button
            type="button"
            disabled={remainingRefSlots === 0}
            onClick={() => setLibraryPickerOpen((v) => !v)}
            className={`py-1 px-1.5 rounded border disabled:opacity-45 text-[10px] font-medium flex items-center justify-center gap-1 cursor-pointer transition-colors ${
              libraryPickerOpen
                ? 'bg-[#1D2D44] border-[#3B82F6] text-white'
                : 'bg-[#1B1B23] hover:bg-[#252530] border-[#2C2C38] text-[#D4D4D8]'
            }`}
            title="Wybierz ze zdjęć w bibliotece Import"
          >
            <FolderOpen className="w-3 h-3 text-[#34D399]" />
            Z kolekcji
          </button>
        </div>

        {/* Library Photo Picker Dropdown */}
        {libraryPickerOpen && (
          <div className="p-2 rounded bg-[#0E0E12] border border-[#262632] space-y-1.5">
            <div className="flex items-center justify-between text-[10px] text-[#9A9AA6]">
              <span>Kliknij zdjęcie, aby dodać do referencji:</span>
              <button
                type="button"
                onClick={() => setLibraryPickerOpen(false)}
                className="text-[#8E8E98] hover:text-white cursor-pointer"
              >
                Zamknij
              </button>
            </div>
            <div className="grid grid-cols-4 gap-1.5 max-h-[116px] overflow-y-auto">
              {photos.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    handleAddSrcAsReference(p.src, p.name);
                    setLibraryPickerOpen(false);
                  }}
                  title={p.name}
                  className="aspect-square rounded overflow-hidden border border-[#282834] hover:border-[#38BDF8] bg-[#16161B] cursor-pointer"
                >
                  <img
                    src={p.src}
                    alt={p.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </button>
              ))}
            </div>
          </div>
        )}

        <p className="text-[10px] leading-snug text-[#7E7E8A]">
          {characterRefs.length > 0
            ? `Aktywne referencje (${characterRefs.length}) pomogą zachować rysy twarzy i wygląd tej samej postaci.`
            : 'Dodaj 1–5 ujęć postaci (lub upuść pliki tutaj), aby AI zachowało jej wygląd na nowych obrazach.'}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-3.5">
        {/* Edit Source Picker */}
        {mode === 'edit' && (
          <div className="p-2.5 rounded-md bg-[#131317] border border-[#282832] space-y-2">
            <div className="text-[11px] font-medium text-[#D4D4D8]">Obraz bazowy do edycji</div>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setEditSource('layer')}
                className={`py-1.5 px-2 rounded border text-[10px] font-medium transition-colors cursor-pointer ${
                  editSource === 'layer'
                    ? 'bg-[#1D2D44] border-[#3B82F6] text-white'
                    : 'bg-[#191920] border-[#2C2C36] text-[#9A9AA6] hover:text-white'
                }`}
              >
                Aktywna warstwa
              </button>
              <button
                type="button"
                onClick={() => setEditSource('canvas')}
                className={`py-1.5 px-2 rounded border text-[10px] font-medium transition-colors cursor-pointer ${
                  editSource === 'canvas'
                    ? 'bg-[#1D2D44] border-[#3B82F6] text-white'
                    : 'bg-[#191920] border-[#2C2C36] text-[#9A9AA6] hover:text-white'
                }`}
              >
                Całe płótno
              </button>
            </div>

            {editSource === 'layer' ? (
              targetPhotoLayer && activeLayerPreviewSrc ? (
                <div className="flex items-center gap-2 pt-1">
                  <img
                    src={activeLayerPreviewSrc}
                    alt={targetPhotoLayer.name}
                    className="w-10 h-10 rounded object-cover border border-[#2C2C36] checkerboard-bg shrink-0"
                  />
                  <div className="min-w-0">
                    <div className="text-[10px] font-medium text-[#ECECEF] truncate">
                      {targetPhotoLayer.name}
                    </div>
                    <div className="text-[9px] text-[#7E7E8A]">
                      AI zmodyfikuje to zdjęcie według opisu
                    </div>
                  </div>
                </div>
              ) : (
                <div className="text-[10px] text-[#FCA5A5] pt-1">
                  Brak warstwy zdjęcia na płótnie. Przełącz na „Generuj obraz” lub zaimportuj zdjęcie.
                </div>
              )
            ) : (
              <div className="text-[10px] text-[#8E8E98] pt-0.5">
                AI otrzyma aktualny widok płótna ({canvasWidth}×{canvasHeight} px) wraz z tłem i elementami.
              </div>
            )}
          </div>
        )}

        {/* Prompt Input */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <label className="text-[11px] font-medium text-[#D4D4D8]">
              {mode === 'generate' ? 'Opisz scenę lub obraz (Prompt)' : 'Opisz zmiany na zdjęciu'}
            </label>
            {prompt && (
              <button
                type="button"
                onClick={() => setPrompt('')}
                className="text-[10px] text-[#7E7E8A] hover:text-[#E4E4E7] cursor-pointer"
              >
                Wyczyść
              </button>
            )}
          </div>
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            rows={4}
            placeholder={
              characterRefs.length > 0
                ? 'Np. Postać stoi na tarasie w Paryżu o zachodzie słońca, ubrana w beżowy trencz, naturalne światło...'
                : mode === 'generate'
                ? 'Np. Nowoczesny portret w miękkim świetle studyjnym, tło granatowe, wysoka ostrość...'
                : 'Np. Zmień tło na paryską kawiarnię wieczorem, dodaj ciepłe światło latarni...'
            }
            className="w-full rounded-md bg-[#111115] border border-[#2C2C36] focus:border-[#3B82F6] focus:outline-none px-2.5 py-2 text-[11px] leading-relaxed text-[#F4F4F5] placeholder-[#686876] resize-y"
          />

          {/* Quick Prompt Inspiration Chips */}
          <div className="flex flex-wrap gap-1 pt-0.5">
            {(mode === 'generate' ? GENERATE_CHIPS : EDIT_CHIPS).map((chip) => (
              <button
                key={chip.label}
                type="button"
                onClick={() => setPrompt(chip.prompt)}
                className="px-2 py-1 rounded bg-[#1E1E26] hover:bg-[#282834] border border-[#2C2C38] text-[10px] text-[#C4C4CE] hover:text-white transition-colors cursor-pointer"
              >
                {chip.label}
              </button>
            ))}
          </div>
        </div>

        {/* Aspect Ratio & Quality */}
        <div className="p-2.5 rounded-md bg-[#131317] border border-[#282832] space-y-2.5">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#D4D4D8]">Proporcje obrazu</span>
              <button
                type="button"
                onClick={() => setAspectRatio(findClosestRatio(canvasWidth, canvasHeight))}
                className="text-[10px] text-[#60A5FA] hover:underline cursor-pointer"
                title="Dobierz proporcje najbliższe aktualnemu płótnu"
              >
                Dopasuj do płótna
              </button>
            </div>
            <div className="grid grid-cols-5 gap-1">
              {STANDARD_RATIOS.map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => setAspectRatio(ratio)}
                  className={`py-1 rounded border text-[10px] font-mono-num transition-colors cursor-pointer ${
                    aspectRatio === ratio
                      ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white font-semibold'
                      : 'bg-[#191920] border-[#2C2C36] text-[#9A9AA6] hover:text-white'
                  }`}
                >
                  {ratio}
                </button>
              ))}
            </div>

            <div className="flex items-center justify-between pt-0.5">
              <button
                type="button"
                onClick={() => setShowMoreRatios((v) => !v)}
                className="text-[10px] text-[#8E8E98] hover:text-[#D4D4D8] cursor-pointer"
              >
                {showMoreRatios ? 'Ukryj panoramiczne ▴' : 'Więcej proporcji (1:4, 4:1, 1:8, 8:1) ▾'}
              </button>
            </div>

            {showMoreRatios && (
              <div className="grid grid-cols-4 gap-1 pt-0.5">
                {PANORAMIC_RATIOS.map((ratio) => (
                  <button
                    key={ratio}
                    type="button"
                    onClick={() => setAspectRatio(ratio)}
                    className={`py-1 rounded border text-[10px] font-mono-num transition-colors cursor-pointer ${
                      aspectRatio === ratio
                        ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white font-semibold'
                        : 'bg-[#191920] border-[#2C2C36] text-[#9A9AA6] hover:text-white'
                    }`}
                  >
                    {ratio}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="border-t border-[#23232C] pt-2 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-medium text-[#D4D4D8]">Rozdzielczość</span>
              <span className="text-[10px] font-mono-num text-[#7E7E8A]">{imageSize}</span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {IMAGE_SIZES.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  onClick={() => setImageSize(sz)}
                  className={`py-1 rounded border text-[10px] font-mono-num transition-colors cursor-pointer ${
                    imageSize === sz
                      ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white font-semibold'
                      : 'bg-[#191920] border-[#2C2C36] text-[#9A9AA6] hover:text-white'
                  }`}
                >
                  {sz}
                </button>
              ))}
            </div>
          </div>

          <label className="border-t border-[#23232C] pt-2 flex items-center justify-between gap-2 cursor-pointer">
            <span className="flex items-center gap-1.5 text-[10px] text-[#B4B4BE]">
              <Globe className="w-3.5 h-3.5 text-[#60A5FA]" />
              Wyszukiwarka Google (kontekst z sieci)
            </span>
            <input
              type="checkbox"
              checked={useWebSearch}
              onChange={(e) => setUseWebSearch(e.target.checked)}
              className="accent-[#3B82F6] w-3.5 h-3.5 cursor-pointer"
            />
          </label>
        </div>

        {/* Submit Button */}
        <button
          type="submit"
          disabled={isGenerating}
          className="w-full py-2.5 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-[12px] font-semibold text-white flex items-center justify-center gap-2 transition-colors cursor-pointer"
        >
          {isGenerating ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              {mode === 'generate' ? 'Generowanie obrazu AI...' : 'Przetwarzanie edycji AI...'}
            </>
          ) : (
            <>
              <Sparkles className="w-4 h-4" />
              {mode === 'generate' ? 'Generuj obraz z AI' : 'Zastosuj edycję AI'}
            </>
          )}
        </button>
      </form>

      {/* Error Message */}
      {errorMsg && (
        <div className="p-2.5 rounded-md bg-[#450A0A]/50 border border-[#7F1D1D] text-[11px] leading-relaxed text-[#FCA5A5]">
          {errorMsg}
        </div>
      )}

      {/* Result Preview & Canvas Actions */}
      {selectedAsset && (
        <div className="border-t border-[#26262C] pt-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
              <Check className="w-3.5 h-3.5 text-[#34D399]" />
              Wynik AI ({selectedAsset.aspectRatio} · {selectedAsset.imageSize})
            </span>
            <button
              type="button"
              onClick={() => handleDownloadAsset(selectedAsset)}
              title="Pobierz wygenerowany plik PNG"
              className="p-1 rounded bg-[#1E1E26] hover:bg-[#2A2A35] text-[#C4C4CE] hover:text-white cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="rounded-lg overflow-hidden border border-[#2F2F3B] checkerboard-bg bg-[#0E0E12] flex items-center justify-center max-h-[210px]">
            <img
              src={selectedAsset.dataUrl}
              alt={selectedAsset.prompt}
              className="max-h-[208px] w-auto object-contain"
            />
          </div>

          {selectedAsset.note && (
            <p className="text-[10px] leading-relaxed text-[#A1A1AA] bg-[#131317] border border-[#24242C] rounded p-2">
              {selectedAsset.note}
            </p>
          )}

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onAddAsLayer(selectedAsset.dataUrl, shortAssetName(selectedAsset))}
              className="py-1.5 px-2 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-[11px] font-semibold text-white flex items-center justify-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Jako warstwa
            </button>

            {targetPhotoLayer ? (
              <button
                type="button"
                onClick={() => onReplaceActiveLayer(targetPhotoLayer.id, selectedAsset.dataUrl)}
                className="py-1.5 px-2 rounded-md bg-[#22222A] hover:bg-[#2C2C38] border border-[#343442] text-[11px] font-medium text-[#ECECEF] flex items-center justify-center gap-1 cursor-pointer"
              >
                <RefreshCw className="w-3 h-3 text-[#38BDF8]" />
                Zastąp warstwę
              </button>
            ) : (
              <button
                type="button"
                onClick={() =>
                  onSetAsBackgroundImage(selectedAsset.dataUrl, shortAssetName(selectedAsset))
                }
                className="py-1.5 px-2 rounded-md bg-[#22222A] hover:bg-[#2C2C38] border border-[#343442] text-[11px] font-medium text-[#ECECEF] flex items-center justify-center gap-1 cursor-pointer"
              >
                <ImageIcon className="w-3 h-3 text-[#60A5FA]" />
                Jako tło
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                onSetAsBackgroundImage(selectedAsset.dataUrl, shortAssetName(selectedAsset))
              }
              className="py-1.5 px-2 rounded-md bg-[#1B1B22] hover:bg-[#262630] border border-[#2C2C36] text-[10px] font-medium text-[#D4D4D8] flex items-center justify-center gap-1 cursor-pointer"
            >
              <Layers className="w-3 h-3 text-[#60A5FA]" />
              Warstwa Tło
            </button>

            <button
              type="button"
              onClick={() =>
                onOpenAsNewProject(selectedAsset.dataUrl, shortAssetName(selectedAsset))
              }
              className="py-1.5 px-2 rounded-md bg-[#1B1B22] hover:bg-[#262630] border border-[#2C2C36] text-[10px] font-medium text-[#D4D4D8] flex items-center justify-center gap-1 cursor-pointer"
            >
              <ImageIcon className="w-3 h-3 text-[#34D399]" />
              Nowy projekt
            </button>

            <button
              type="button"
              disabled={remainingRefSlots === 0}
              onClick={() =>
                handleAddSrcAsReference(selectedAsset.dataUrl, shortAssetName(selectedAsset))
              }
              className="col-span-2 py-1.5 px-2 rounded-md bg-[#142232] hover:bg-[#1A2D42] border border-[#284C72] disabled:opacity-45 text-[10px] font-medium text-[#BAE6FD] flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <UserCheck className="w-3.5 h-3.5 text-[#38BDF8]" />
              Użyj jako referencję postaci ({characterRefs.length}/{MAX_CHARACTER_REFS})
            </button>
          </div>
        </div>
      )}

      {/* Session Generations Strip */}
      {history.length > 1 && (
        <div className="border-t border-[#26262C] pt-3 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[#D4D4D8]">
              Wygenerowane w sesji ({history.length})
            </span>
            <button
              type="button"
              onClick={() => {
                setHistory([]);
                setSelectedAssetId(null);
              }}
              className="text-[10px] text-[#7E7E8A] hover:text-red-300 flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              Wyczyść
            </button>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            {history.map((item) => {
              const active = selectedAsset?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSelectedAssetId(item.id)}
                  title={item.prompt}
                  className={`aspect-square rounded overflow-hidden border bg-[#0E0E12] checkerboard-bg cursor-pointer transition-all ${
                    active
                      ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]/50'
                      : 'border-[#2A2A34] hover:border-[#4B4B58]'
                  }`}
                >
                  <img
                    src={item.dataUrl}
                    alt={item.prompt}
                    className="w-full h-full object-cover"
                  />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
