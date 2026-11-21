import React from 'react';
import { Clock, Save, Trash2 } from 'lucide-react';
import { RecentProject } from '../types/editor';

interface FilmstripProps {
  recentProjects: RecentProject[];
  activeProjectId: string | null;
  onSelectProject: (project: RecentProject) => void;
  onSaveCurrentProject: () => void;
  onDeleteProject: (id: string) => void;
}

function formatRecentTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'przed chwilą';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} min temu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} godz. temu`;
  const d = new Date(ts);
  return d.toLocaleDateString('pl-PL', { day: '2-digit', month: '2-digit' });
}

export const Filmstrip: React.FC<FilmstripProps> = ({
  recentProjects,
  activeProjectId,
  onSelectProject,
  onSaveCurrentProject,
  onDeleteProject,
}) => {
  return (
    <div className="h-[88px] bg-[#151518] border-t border-[#26262C] px-4 flex items-center gap-3 shrink-0 overflow-x-auto">
      {/* "Ostatnie" tile replacing "Dodaj zdjęcie" — click to save current project immediately */}
      <button
        type="button"
        onClick={onSaveCurrentProject}
        title="Kliknij, aby zapisać bieżący projekt w Ostatnich (projekty zapisują się też automatycznie)"
        className="h-[64px] px-3.5 rounded-md border border-[#32323E] hover:border-[#3B82F6] bg-[#1A1A20] hover:bg-[#202028] flex flex-col items-center justify-center gap-1 shrink-0 text-[#D4D4D8] hover:text-white transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-1.5">
          <Clock className="w-4 h-4 text-[#60A5FA]" />
          {recentProjects.length > 0 && (
            <span className="text-[10px] font-mono-num text-[#93C5FD] font-semibold">
              {recentProjects.length}
            </span>
          )}
        </div>
        <span className="text-[10px] font-medium whitespace-nowrap">Ostatnie</span>
      </button>

      <div className="h-10 w-[1px] bg-[#26262C] shrink-0" />

      {/* Saved Recent Projects Strip */}
      {recentProjects.length === 0 ? (
        <div className="flex items-center gap-2.5 text-[11px] text-[#7E7E8A] py-1">
          <Save className="w-3.5 h-3.5 text-[#52525E] shrink-0" />
          <span>
            Tu zapisują się Twoje ostatnie projekty. Wprowadź pierwszą zmianę lub kliknij{' '}
            <button
              type="button"
              onClick={onSaveCurrentProject}
              className="text-[#60A5FA] hover:underline font-medium cursor-pointer"
            >
              Ostatnie
            </button>
            , aby zapisać bieżącą sesję.
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2.5 overflow-x-auto py-1">
          {recentProjects.map((project) => {
            const isActive = project.id === activeProjectId;
            return (
              <div
                key={project.id}
                className={`group relative h-[64px] w-[112px] rounded overflow-hidden border-2 transition-all shrink-0 bg-[#101013] ${
                  isActive
                    ? 'border-[#3B82F6] ring-1 ring-[#3B82F6]/40'
                    : 'border-[#272730] hover:border-[#4B4B58] opacity-85 hover:opacity-100'
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectProject(project)}
                  className="w-full h-full block cursor-pointer"
                  title={`${project.name} (${project.templateRatioLabel}) · ${formatRecentTime(project.updatedAt)}`}
                >
                  <img
                    src={project.thumbnail || project.photoSrc}
                    alt={project.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                  {/* Format badge */}
                  <span className="absolute top-1 left-1 px-1 py-[1px] rounded bg-black/75 text-[8px] font-mono-num text-[#E4E4E7] border border-white/10">
                    {project.templateRatioLabel}
                  </span>
                  <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/90 via-black/60 to-transparent px-1.5 py-0.5 text-left">
                    <div className="text-[9px] font-medium text-white truncate leading-tight">
                      {project.name}
                    </div>
                    <div className="text-[8px] text-[#A1A1AA] truncate leading-tight">
                      {formatRecentTime(project.updatedAt)}
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteProject(project.id);
                  }}
                  title="Usuń z ostatnich"
                  className="absolute top-1 right-1 p-1 rounded bg-black/75 hover:bg-red-600 text-[#D4D4D8] hover:text-white opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
                >
                  <Trash2 className="w-2.5 h-2.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
