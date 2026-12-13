import React from 'react';
import {
  Bot,
  ImagePlus,
  Layers,
  Palette,
  Redo2,
  ScanFace,
  Settings,
  Sparkles,
  Undo2,
  Wand2,
} from 'lucide-react';
import { LeftModuleId } from '../types/editor';

type TopBarNavId = LeftModuleId | 'face';

interface TopBarProps {
  activeModule: LeftModuleId;
  isFaceInspectorActive?: boolean;
  onSelectModule: (m: LeftModuleId) => void;
  onOpenFaceInspector: () => void;
  onOpenExport: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
}

const NAV_ITEMS: Array<{
  id: TopBarNavId;
  label: string;
  icon?: 'import' | 'ai' | 'andy' | 'face' | 'restoration' | 'batch' | 'brand-kit' | 'settings';
}> = [
  { id: 'import', label: 'Import', icon: 'import' },
  { id: 'create-ai', label: 'Stwórz z AI', icon: 'ai' },
  { id: 'andy-ai', label: 'Centrum AI', icon: 'andy' },
  { id: 'presets', label: 'Wywołaj' },
  { id: 'face', label: 'Twarz i cera', icon: 'face' },
  { id: 'restoration', label: 'Renowacja', icon: 'restoration' },
  { id: 'batch', label: 'Seryjna', icon: 'batch' },
  { id: 'brand-kit', label: 'Brand Kit', icon: 'brand-kit' },
  { id: 'templates', label: 'Szablony' },
  { id: 'background', label: 'Tło' },
  { id: 'text', label: 'Tekst' },
  { id: 'elements', label: 'Elementy' },
  { id: 'settings', label: 'Ustawienia', icon: 'settings' },
];

export const TopBar: React.FC<TopBarProps> = ({
  activeModule,
  isFaceInspectorActive = false,
  onSelectModule,
  onOpenFaceInspector,
  onOpenExport,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
}) => {
  return (
    <header className="h-12 bg-[#161619] border-b border-[#26262C] px-4 flex items-center justify-between gap-3 shrink-0">
      {/* Zone 1: Brand logo + wordmark */}
      <div className="flex items-center gap-2 shrink-0 select-none">
        <img
          src="/assets/aistudio/PhotoClip_e4eef5f9.png"
          alt="Logo PhotoClip Pro"
          className="w-8 h-8 rounded-lg object-cover object-top border border-[#2C2C36] bg-[#060E1F] shrink-0"
        />
        <span className="text-[14px] font-bold tracking-tight text-[#F4F4F5] whitespace-nowrap shrink-0">
          PhotoClip <span className="text-[#38BDF8]">Pro</span>
        </span>
      </div>

      {/* Zone 2: Clean single-line navigation links */}
      <nav className="flex items-center gap-3 overflow-x-auto no-scrollbar">
        {NAV_ITEMS.map((item) => {
          const isActive =
            item.id === 'face' ? isFaceInspectorActive : activeModule === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.id === 'face') {
                  onOpenFaceInspector();
                } else {
                  onSelectModule(item.id);
                }
              }}
              className={`relative py-3 text-[12px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1 ${
                isActive ? 'text-white' : 'text-[#9A9AA6] hover:text-[#E4E4E7]'
              }`}
            >
              {item.icon === 'import' && (
                <ImagePlus
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#60A5FA]' : 'text-[#8E8E98]'}`}
                />
              )}
              {item.icon === 'ai' && (
                <Wand2
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#38BDF8]' : 'text-[#38BDF8]/80'}`}
                />
              )}
              {item.icon === 'andy' && (
                <Bot
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#38BDF8]' : 'text-[#38BDF8]/80'}`}
                />
              )}
              {item.icon === 'face' && (
                <ScanFace
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#38BDF8]' : 'text-[#8E8E98]'}`}
                />
              )}
              {item.icon === 'restoration' && (
                <Sparkles
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#38BDF8]' : 'text-[#8E8E98]'}`}
                />
              )}
              {item.icon === 'batch' && (
                <Layers
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#38BDF8]' : 'text-[#8E8E98]'}`}
                />
              )}
              {item.icon === 'brand-kit' && (
                <Palette
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#38BDF8]' : 'text-[#8E8E98]'}`}
                />
              )}
              {item.icon === 'settings' && (
                <Settings
                  className={`w-3.5 h-3.5 ${isActive ? 'text-[#60A5FA]' : 'text-[#8E8E98]'}`}
                />
              )}
              {item.label}
              {isActive && (
                <span className="absolute left-0 right-0 bottom-0 h-[2px] bg-[#3B82F6]" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Zone 3: Undo / Redo + Primary Export button */}
      <div className="flex items-center gap-2 shrink-0">
        {onUndo && (
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            className="p-2 rounded bg-[#1D1D23] hover:bg-[#272730] border border-[#2D2D36] text-[#A1A1AA] hover:text-white disabled:opacity-30 transition-colors cursor-pointer"
            title="Cofnij (Ctrl+Z)"
          >
            <Undo2 className="w-4 h-4" />
          </button>
        )}
        {onRedo && (
          <button
            type="button"
            disabled={!canRedo}
            onClick={onRedo}
            className="p-2 rounded bg-[#1D1D23] hover:bg-[#272730] border border-[#2D2D36] text-[#A1A1AA] hover:text-white disabled:opacity-30 transition-colors cursor-pointer"
            title="Ponów (Ctrl+Y)"
          >
            <Redo2 className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={onOpenExport}
          className="px-4 py-1.5 text-[12px] font-semibold text-white bg-[#2563EB] hover:bg-[#1D4ED8] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          Eksportuj
        </button>
      </div>
    </header>
  );
};
