import React, { useRef, useState } from 'react';
import {
  BookmarkPlus,
  LayoutTemplate,
  Palette,
  Plus,
  Ruler,
  Shapes,
  Trash2,
  Type as TypeIcon,
  Upload,
} from 'lucide-react';
import {
  BrandKitData,
  BrandLogoItem,
  CanvasGuide,
  CustomCompositionTemplate,
  EditorLayer,
} from '../types/editor';
import { TEXT_FONTS } from '../data/presets';

interface BrandKitPanelProps {
  brandKit: BrandKitData;
  customTemplates: CustomCompositionTemplate[];
  selectedLayer: EditorLayer | null;
  guides: CanvasGuide[];
  showGuides: boolean;
  onUpdateBrandKit: (patch: Partial<BrandKitData>) => void;
  onAddBrandLogoLayer: (logo: BrandLogoItem) => void;
  onApplyBrandColor: (hex: string, target: 'auto' | 'text' | 'element' | 'background') => void;
  onAddBrandText: (role: 'heading' | 'body') => void;
  onSaveCompositionTemplate: (name: string) => void;
  onApplyCompositionTemplate: (tpl: CustomCompositionTemplate) => void;
  onDeleteCompositionTemplate: (id: string) => void;
  onToggleShowGuides: () => void;
  onAddGuide: (orientation: 'horizontal' | 'vertical', position: number) => void;
  onClearGuides: () => void;
}

export const BrandKitPanel: React.FC<BrandKitPanelProps> = ({
  brandKit,
  customTemplates,
  selectedLayer,
  guides,
  showGuides,
  onUpdateBrandKit,
  onAddBrandLogoLayer,
  onApplyBrandColor,
  onAddBrandText,
  onSaveCompositionTemplate,
  onApplyCompositionTemplate,
  onDeleteCompositionTemplate,
  onToggleShowGuides,
  onAddGuide,
  onClearGuides,
}) => {
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const [newColorHex, setNewColorHex] = useState('#3B82F6');
  const [colorTarget, setColorTarget] = useState<'auto' | 'text' | 'element' | 'background'>('auto');
  const [newTplName, setNewTplName] = useState('');

  const handleUploadLogos = async (files: FileList) => {
    const added: BrandLogoItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (!f.type.startsWith('image/')) continue;
      const src = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.readAsDataURL(f);
      });
      if (src) {
        added.push({
          id: `logo-${Date.now()}-${i}`,
          name: f.name.replace(/\.[a-z0-9]+$/i, ''),
          src,
        });
      }
    }
    if (added.length > 0) {
      onUpdateBrandKit({ logos: [...brandKit.logos, ...added] });
    }
  };

  return (
    <div className="space-y-5">
      <div>
        <div className="flex items-center gap-2">
          <Shapes className="w-4 h-4 text-[#38BDF8]" />
          <h3 className="text-[13px] font-semibold text-[#F4F4F5]">
            Studio graficzne i Brand Kit
          </h3>
        </div>
        <p className="text-[11px] text-[#8E8E98] mt-1 leading-relaxed">
          Własne logo, kolory i fonty marki, prowadnice kompozycji oraz szablony wielokrotnego użytku.
        </p>
      </div>

      {/* Brand Name */}
      <div>
        <label className="text-[11px] text-[#A1A1AA]">Nazwa marki / projektu</label>
        <input
          type="text"
          value={brandKit.brandName}
          onChange={(e) => onUpdateBrandKit({ brandName: e.target.value })}
          className="w-full mt-1 px-2.5 py-1.5 rounded bg-[#121215] border border-[#2C2C34] text-[12px] text-white"
        />
      </div>

      {/* 1. BRAND LOGOS */}
      <div className="border-t border-[#26262C] pt-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-[12px] font-semibold text-[#F4F4F5]">Logotypy marki</h4>
          <button
            type="button"
            onClick={() => logoInputRef.current?.click()}
            className="flex items-center gap-1 px-2 py-1 rounded bg-[#1D2536] hover:bg-[#253149] border border-[#3B82F6]/50 text-[10px] font-semibold text-[#93C5FD] cursor-pointer"
          >
            <Upload className="w-3 h-3" />
            Dodaj logo
          </button>
        </div>
        <input
          ref={logoInputRef}
          type="file"
          accept="image/png,image/svg+xml,image/webp,image/jpeg"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleUploadLogos(e.target.files);
            }
            e.target.value = '';
          }}
        />

        {brandKit.logos.length === 0 ? (
          <div className="p-2.5 rounded bg-[#131317] border border-[#24242C] text-[10px] text-[#7E7E8A] text-center">
            Wgraj logo PNG/SVG, aby dodawać je jednym kliknięciem do grafik.
          </div>
        ) : (
          <div className="grid grid-cols-2 gap-2">
            {brandKit.logos.map((logo) => (
              <div
                key={logo.id}
                className="group relative rounded border border-[#2B2B35] hover:border-[#3B82F6] bg-[#121216] p-2 flex flex-col items-center gap-1"
              >
                <button
                  type="button"
                  onClick={() => onAddBrandLogoLayer(logo)}
                  className="w-full flex flex-col items-center gap-1 cursor-pointer"
                  title="Wstaw logo na płótno"
                >
                  <img
                    src={logo.src}
                    alt={logo.name}
                    className="h-10 max-w-full object-contain"
                  />
                  <span className="text-[10px] text-[#D4D4D8] truncate w-full text-center">
                    {logo.name}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateBrandKit({
                      logos: brandKit.logos.filter((l) => l.id !== logo.id),
                    })
                  }
                  className="absolute top-1 right-1 p-0.5 rounded bg-black/75 text-[#8E8E98] hover:text-red-400 opacity-0 group-hover:opacity-100 cursor-pointer"
                  title="Usuń logo z Brand Kit"
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 2. BRAND COLORS */}
      <div className="border-t border-[#26262C] pt-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
            <Palette className="w-3.5 h-3.5 text-[#60A5FA]" />
            Kolory marki
          </h4>
          <div className="flex items-center gap-1">
            <input
              type="color"
              value={newColorHex}
              onChange={(e) => setNewColorHex(e.target.value)}
              className="w-6 h-5 bg-transparent border border-[#343440] rounded cursor-pointer"
            />
            <button
              type="button"
              onClick={() => {
                if (!brandKit.colors.includes(newColorHex)) {
                  onUpdateBrandKit({ colors: [...brandKit.colors, newColorHex] });
                }
              }}
              className="p-1 rounded bg-[#1E1E26] hover:bg-[#2A2A35] border border-[#30303C] text-white cursor-pointer"
              title="Dodaj kolor do zestawu marki"
            >
              <Plus className="w-3 h-3" />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-4 gap-1 text-[10px]">
          {(
            [
              { id: 'auto', label: 'Auto' },
              { id: 'text', label: 'Tekst' },
              { id: 'element', label: 'Kształt' },
              { id: 'background', label: 'Tło' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setColorTarget(t.id)}
              className={`py-1 rounded border cursor-pointer ${
                colorTarget === t.id
                  ? 'bg-[#2563EB]/25 border-[#3B82F6] text-white'
                  : 'bg-[#15151A] border-[#282832] text-[#9A9AA6]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap gap-1.5">
          {brandKit.colors.map((hex) => (
            <div key={hex} className="group relative">
              <button
                type="button"
                onClick={() => onApplyBrandColor(hex, colorTarget)}
                title={`Zastosuj ${hex} (${
                  colorTarget === 'auto'
                    ? selectedLayer?.type === 'text'
                      ? 'Tekst'
                      : selectedLayer?.type === 'element'
                      ? 'Kształt'
                      : 'Tło'
                    : colorTarget
                })`}
                className="w-8 h-7 rounded border border-white/15 hover:scale-105 transition-transform cursor-pointer"
                style={{ backgroundColor: hex }}
              />
              {brandKit.colors.length > 1 && (
                <button
                  type="button"
                  onClick={() =>
                    onUpdateBrandKit({
                      colors: brandKit.colors.filter((c) => c !== hex),
                    })
                  }
                  className="absolute -top-1 -right-1 w-3.5 h-3.5 rounded-full bg-black/85 text-white text-[9px] leading-none hidden group-hover:flex items-center justify-center cursor-pointer"
                  title="Usuń kolor"
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* 3. BRAND FONTS */}
      <div className="border-t border-[#26262C] pt-3.5 space-y-2.5">
        <h4 className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
          <TypeIcon className="w-3.5 h-3.5 text-[#60A5FA]" />
          Fonty marki
        </h4>

        <div className="space-y-2">
          <div>
            <label className="text-[10px] text-[#8E8E98]">Font nagłówkowy</label>
            <select
              value={brandKit.headingFont}
              onChange={(e) => onUpdateBrandKit({ headingFont: e.target.value })}
              className="w-full mt-0.5 px-2 py-1.5 rounded bg-[#121215] border border-[#2C2C34] text-[11px] text-white"
            >
              {TEXT_FONTS.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="text-[10px] text-[#8E8E98]">Font treści / podpisów</label>
            <select
              value={brandKit.bodyFont}
              onChange={(e) => onUpdateBrandKit({ bodyFont: e.target.value })}
              className="w-full mt-0.5 px-2 py-1.5 rounded bg-[#121215] border border-[#2C2C34] text-[11px] text-white"
            >
              {TEXT_FONTS.map((f) => (
                <option key={f.name} value={f.name}>
                  {f.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={() => onAddBrandText('heading')}
              className="py-1.5 px-2 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[10px] font-semibold text-white cursor-pointer"
            >
              + Nagłówek marki
            </button>
            <button
              type="button"
              onClick={() => onAddBrandText('body')}
              className="py-1.5 px-2 rounded bg-[#1B1B24] hover:bg-[#252532] border border-[#2E2E3A] text-[10px] font-semibold text-[#E4E4E7] cursor-pointer"
            >
              + Tekst marki
            </button>
          </div>
        </div>
      </div>

      {/* 4. GUIDES */}
      <div className="border-t border-[#26262C] pt-3.5 space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
            <Ruler className="w-3.5 h-3.5 text-[#38BDF8]" />
            Prowadnice i siatka
          </h4>
          <button
            type="button"
            onClick={onToggleShowGuides}
            className={`px-2 py-0.5 rounded text-[10px] border cursor-pointer ${
              showGuides
                ? 'bg-[#2563EB]/25 border-[#3B82F6] text-[#93C5FD]'
                : 'bg-[#17171C] border-[#2C2C34] text-[#8E8E98]'
            }`}
          >
            {showGuides ? 'Widoczne' : 'Ukryte'}
          </button>
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => onAddGuide('vertical', 0.5)}
            className="py-1.5 px-2 rounded bg-[#16161C] hover:bg-[#202029] border border-[#2C2C34] text-[10px] text-[#D4D4D8] cursor-pointer"
          >
            + Linia pionowa (50%)
          </button>
          <button
            type="button"
            onClick={() => onAddGuide('horizontal', 0.5)}
            className="py-1.5 px-2 rounded bg-[#16161C] hover:bg-[#202029] border border-[#2C2C34] text-[10px] text-[#D4D4D8] cursor-pointer"
          >
            + Linia pozioma (50%)
          </button>
          <button
            type="button"
            onClick={() => {
              onAddGuide('vertical', 0.3333);
              onAddGuide('vertical', 0.6667);
              onAddGuide('horizontal', 0.3333);
              onAddGuide('horizontal', 0.6667);
            }}
            className="py-1.5 px-2 rounded bg-[#16161C] hover:bg-[#202029] border border-[#2C2C34] text-[10px] text-[#93C5FD] cursor-pointer"
          >
            + Siatka trójpodziału
          </button>
          <button
            type="button"
            disabled={guides.length === 0}
            onClick={onClearGuides}
            className="py-1.5 px-2 rounded bg-[#16161C] hover:bg-red-500/15 border border-[#2C2C34] text-[10px] text-[#A1A1AA] hover:text-red-300 disabled:opacity-40 cursor-pointer"
          >
            Usuń wszystkie ({guides.length})
          </button>
        </div>
        <p className="text-[10px] text-[#7E7E8A]">
          Przeciągaj prowadnice bezpośrednio na płótnie. Warstwy automatycznie się do nich przyciągają.
        </p>
      </div>

      {/* 5. REUSABLE COMPOSITION TEMPLATES */}
      <div className="border-t border-[#26262C] pt-3.5 space-y-2.5">
        <h4 className="text-[12px] font-semibold text-[#F4F4F5] flex items-center gap-1.5">
          <LayoutTemplate className="w-3.5 h-3.5 text-[#60A5FA]" />
          Szablony kompozycji
        </h4>

        <div className="flex gap-1.5">
          <input
            type="text"
            value={newTplName}
            onChange={(e) => setNewTplName(e.target.value)}
            placeholder="Nazwa szablonu..."
            className="flex-1 min-w-0 px-2.5 py-1.5 rounded bg-[#121215] border border-[#2C2C34] text-[11px] text-white"
          />
          <button
            type="button"
            onClick={() => {
              onSaveCompositionTemplate(
                newTplName.trim() || `Szablon ${customTemplates.length + 1}`
              );
              setNewTplName('');
            }}
            className="px-2.5 py-1.5 rounded bg-[#2563EB] hover:bg-[#1D4ED8] text-[10px] font-semibold text-white flex items-center gap-1 shrink-0 cursor-pointer"
            title="Zapisz obecny układ warstw jako szablon wielokrotnego użytku"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            Zapisz
          </button>
        </div>

        {customTemplates.length === 0 ? (
          <div className="p-2.5 rounded bg-[#131317] border border-[#24242C] text-[10px] text-[#7E7E8A] text-center">
            Ułóż napisy, elementy i tło, a następnie zapisz kompozycję jako własny szablon.
          </div>
        ) : (
          <div className="space-y-1.5">
            {customTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex items-center justify-between gap-2 p-2 rounded bg-[#131317] border border-[#272730] hover:border-[#3B82F6]"
              >
                <button
                  type="button"
                  onClick={() => onApplyCompositionTemplate(tpl)}
                  className="flex-1 min-w-0 text-left cursor-pointer"
                >
                  <div className="text-[11px] font-medium text-white truncate">{tpl.name}</div>
                  <div className="text-[9px] text-[#8E8E98]">
                    {tpl.canvasWidth}×{tpl.canvasHeight} · {tpl.overlayLayers.length} warstw
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteCompositionTemplate(tpl.id)}
                  className="p-1 text-[#8E8E98] hover:text-red-400 cursor-pointer"
                  title="Usuń szablon"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
