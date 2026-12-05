import React, { useEffect, useState } from 'react';
import { CheckSquare, Download, FolderArchive, Square, X } from 'lucide-react';
import { CANVAS_TEMPLATES } from '../data/presets';

interface ExportModalProps {
  isOpen: boolean;
  canvasWidth: number;
  canvasHeight: number;
  templateName: string;
  defaultFormat?: 'png' | 'jpeg';
  onClose: () => void;
  onExport: (format: 'png' | 'jpeg', quality: number, scale: number, fileName: string) => void;
  onExportMultiFormat?: (
    templateIds: string[],
    format: 'png' | 'jpeg',
    quality: number,
    fileNamePrefix: string
  ) => void;
}

const SOCIAL_MULTI_FORMATS = CANVAS_TEMPLATES.filter((t) => t.id !== 'custom-free');

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  canvasWidth,
  canvasHeight,
  templateName,
  defaultFormat = 'png',
  onClose,
  onExport,
  onExportMultiFormat,
}) => {
  const [tab, setTab] = useState<'single' | 'multi'>('single');
  const [format, setFormat] = useState<'png' | 'jpeg'>(defaultFormat);
  const [quality, setQuality] = useState(94);
  const [scale, setScale] = useState(1);
  const [fileName, setFileName] = useState('photoclip-projekt');
  const [selectedFormatIds, setSelectedFormatIds] = useState<string[]>([
    'yt-thumb',
    'ig-reels',
    'ig-portrait',
    'ig-square',
  ]);

  useEffect(() => {
    if (isOpen) {
      setFormat(defaultFormat);
    }
  }, [isOpen, defaultFormat]);

  if (!isOpen) return null;

  const outW = Math.round(canvasWidth * scale);
  const outH = Math.round(canvasHeight * scale);

  const toggleSocialId = (id: string) => {
    setSelectedFormatIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-[#1A1A1E] border border-[#2E2E36] rounded-xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#26262C]">
          <h2 className="text-[15px] font-semibold text-white">Eksportuj projekt</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-[#8E8E98] hover:text-white rounded transition-colors cursor-pointer"
            aria-label="Zamknij"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Mode Tabs */}
        {onExportMultiFormat && (
          <div className="grid grid-cols-2 border-b border-[#26262C] bg-[#141418]">
            <button
              type="button"
              onClick={() => setTab('single')}
              className={`py-2.5 text-[12px] font-semibold border-b-2 cursor-pointer ${
                tab === 'single'
                  ? 'border-[#3B82F6] text-white bg-[#1A1A20]'
                  : 'border-transparent text-[#8E8E98] hover:text-white'
              }`}
            >
              Pojedynczy eksport
            </button>
            <button
              type="button"
              onClick={() => setTab('multi')}
              className={`py-2.5 text-[12px] font-semibold border-b-2 cursor-pointer ${
                tab === 'multi'
                  ? 'border-[#3B82F6] text-white bg-[#1A1A20]'
                  : 'border-transparent text-[#8E8E98] hover:text-white'
              }`}
            >
              Wiele formatów Social (ZIP)
            </button>
          </div>
        )}

        <div className="p-5 space-y-4">
          <div>
            <label className="block text-[12px] text-[#A1A1AA] mb-1.5">
              {tab === 'multi' ? 'Prefiks paczki plików' : 'Nazwa pliku'}
            </label>
            <input
              type="text"
              value={fileName}
              onChange={(e) => setFileName(e.target.value)}
              className="w-full px-3 py-2 text-[13px] bg-[#121215] border border-[#2C2C34] rounded-md text-white focus:outline-none focus:border-[#3B82F6]"
            />
          </div>

          <div>
            <label className="block text-[12px] text-[#A1A1AA] mb-1.5">Format pliku</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setFormat('png')}
                className={`py-2 px-3 text-[12px] font-medium rounded-md border transition-colors cursor-pointer ${
                  format === 'png'
                    ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                    : 'bg-[#131316] border-[#2B2B33] text-[#A1A1AA] hover:text-white'
                }`}
              >
                PNG (Bezstratny / Alfa)
              </button>
              <button
                type="button"
                onClick={() => setFormat('jpeg')}
                className={`py-2 px-3 text-[12px] font-medium rounded-md border transition-colors cursor-pointer ${
                  format === 'jpeg'
                    ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                    : 'bg-[#131316] border-[#2B2B33] text-[#A1A1AA] hover:text-white'
                }`}
              >
                JPG (Social / Web)
              </button>
            </div>
          </div>

          {tab === 'single' ? (
            <div>
              <label className="block text-[12px] text-[#A1A1AA] mb-1.5">Skala rozdzielczości</label>
              <div className="grid grid-cols-3 gap-2">
                {[1, 1.5, 2].map((s) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setScale(s)}
                    className={`py-1.5 text-[12px] font-mono-num rounded-md border transition-colors cursor-pointer ${
                      scale === s
                        ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                        : 'bg-[#131316] border-[#2B2B33] text-[#A1A1AA] hover:text-white'
                    }`}
                  >
                    {s}x
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-[12px]">
                <span className="text-[#A1A1AA]">Formaty Social Media</span>
                <span className="font-mono-num text-[11px] text-[#60A5FA]">
                  Wybrano: {selectedFormatIds.length}
                </span>
              </div>
              <div className="space-y-1.5 max-h-44 overflow-y-auto pr-0.5">
                {SOCIAL_MULTI_FORMATS.map((tpl) => {
                  const checked = selectedFormatIds.includes(tpl.id);
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => toggleSocialId(tpl.id)}
                      className={`w-full flex items-center justify-between px-3 py-2 rounded-md border text-[12px] cursor-pointer ${
                        checked
                          ? 'bg-[#2563EB]/15 border-[#3B82F6] text-white'
                          : 'bg-[#131316] border-[#2B2B33] text-[#A1A1AA] hover:text-white'
                      }`}
                    >
                      <span className="flex items-center gap-2">
                        {checked ? (
                          <CheckSquare className="w-3.5 h-3.5 text-[#60A5FA]" />
                        ) : (
                          <Square className="w-3.5 h-3.5" />
                        )}
                        <span>{tpl.name}</span>
                      </span>
                      <span className="font-mono-num text-[11px] text-[#8E8E98]">
                        {tpl.width}×{tpl.height}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {format === 'jpeg' && (
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-[12px] text-[#A1A1AA]">Jakość kompresji JPG</label>
                <span className="font-mono-num text-[12px] text-[#60A5FA]">{quality}%</span>
              </div>
              <input
                type="range"
                min={60}
                max={100}
                value={quality}
                onChange={(e) => setQuality(Number(e.target.value))}
                className="lr-slider"
              />
            </div>
          )}

          {tab === 'single' && (
            <div className="pt-2 border-t border-[#26262C] flex items-center justify-between text-[12px] text-[#8E8E98]">
              <span>Szablon: {templateName}</span>
              <span className="font-mono-num text-[#ECECEF]">
                {outW} × {outH} px
              </span>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 bg-[#151518] border-t border-[#26262C] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-[12px] font-medium text-[#A1A1AA] hover:text-white rounded-md transition-colors cursor-pointer"
          >
            Anuluj
          </button>
          {tab === 'single' ? (
            <button
              type="button"
              onClick={() => {
                onExport(format, quality / 100, scale, fileName.trim() || 'photoclip-projekt');
                onClose();
              }}
              className="flex items-center gap-2 px-4 py-2 text-[12px] font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md transition-colors cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              Pobierz {format.toUpperCase()}
            </button>
          ) : (
            <button
              type="button"
              disabled={selectedFormatIds.length === 0}
              onClick={() => {
                onExportMultiFormat?.(
                  selectedFormatIds,
                  format,
                  quality / 100,
                  fileName.trim() || 'photoclip-social'
                );
                onClose();
              }}
              className="flex items-center gap-2 px-4 py-2 text-[12px] font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 rounded-md transition-colors cursor-pointer"
            >
              <FolderArchive className="w-3.5 h-3.5" />
              Pobierz paczkę ZIP ({selectedFormatIds.length})
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
