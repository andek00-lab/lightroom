import React, { useState } from 'react';
import { HistogramData } from '../types/editor';

interface HistogramViewProps {
  data: HistogramData;
  cameraMeta: string;
  dimensionsLabel: string;
}

function buildAreaPath(bins: number[], w: number, h: number, normalizeMax = false): string {
  if (!bins.length) return '';
  const peak = normalizeMax ? Math.max(0.01, ...bins) : 1;
  const step = w / (bins.length - 1);
  let d = `M 0 ${h}`;
  for (let i = 0; i < bins.length; i++) {
    const x = i * step;
    const val = Math.min(1, bins[i] / peak);
    const y = h - val * (h - 5);
    d += ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  d += ` L ${w} ${h} Z`;
  return d;
}

function buildLinePath(bins: number[], w: number, h: number, normalizeMax = false): string {
  if (!bins.length) return '';
  const peak = normalizeMax ? Math.max(0.01, ...bins) : 1;
  const step = w / (bins.length - 1);
  let d = '';
  for (let i = 0; i < bins.length; i++) {
    const x = i * step;
    const val = Math.min(1, bins[i] / peak);
    const y = h - val * (h - 5);
    d += `${i === 0 ? 'M' : ' L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return d;
}

export const HistogramView: React.FC<HistogramViewProps> = ({
  data,
  cameraMeta,
  dimensionsLabel,
}) => {
  const [mode, setMode] = useState<'rgb' | 'luma'>('rgb');
  const w = 260;
  const h = 76;

  // Calculate average perceived brightness (0..100%) from luminance bins
  let lumaSum = 0;
  let lumaWeight = 0;
  for (let i = 0; i < data.luma.length; i++) {
    const wgt = data.luma[i];
    lumaSum += wgt * (i / Math.max(1, data.luma.length - 1));
    lumaWeight += wgt;
  }
  const avgBrightnessPct = lumaWeight > 0 ? Math.round((lumaSum / lumaWeight) * 100) : 0;

  return (
    <div className="border-b border-[#26262C] bg-[#161619] px-3.5 py-3">
      <div className="flex items-center justify-between gap-1.5 mb-2">
        <div className="inline-flex items-center p-0.5 rounded bg-[#101013] border border-[#25252D]">
          <button
            type="button"
            onClick={() => setMode('rgb')}
            className={`px-2 py-0.5 rounded-[3px] text-[10.5px] font-medium transition-colors cursor-pointer ${
              mode === 'rgb'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#8E8E98] hover:text-[#E4E4E7]'
            }`}
          >
            Histogram RGB
          </button>
          <button
            type="button"
            onClick={() => setMode('luma')}
            title="Histogram luminancji (jasności)"
            className={`px-2 py-0.5 rounded-[3px] text-[10.5px] font-medium transition-colors cursor-pointer ${
              mode === 'luma'
                ? 'bg-[#2563EB] text-white'
                : 'text-[#8E8E98] hover:text-[#E4E4E7]'
            }`}
          >
            Luminancja
          </button>
        </div>
        <span className="font-mono-num text-[10px] text-[#71717A] shrink-0">
          {dimensionsLabel}
        </span>
      </div>

      <div className="relative w-full h-[76px] bg-[#101012] border border-[#242429] rounded overflow-hidden">
        <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-full block" preserveAspectRatio="none">
          <defs>
            <linearGradient id="lumaTonalityGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="rgba(113, 113, 122, 0.55)" />
              <stop offset="50%" stopColor="rgba(212, 212, 216, 0.65)" />
              <stop offset="100%" stopColor="rgba(255, 255, 255, 0.85)" />
            </linearGradient>
          </defs>

          {/* Subtle Lightroom tonal zone vertical guides */}
          <line x1={w * 0.2} y1={0} x2={w * 0.2} y2={h} stroke="#232329" strokeWidth="1" />
          <line x1={w * 0.4} y1={0} x2={w * 0.4} y2={h} stroke="#232329" strokeWidth="1" />
          <line x1={w * 0.6} y1={0} x2={w * 0.6} y2={h} stroke="#232329" strokeWidth="1" />
          <line x1={w * 0.8} y1={0} x2={w * 0.8} y2={h} stroke="#232329" strokeWidth="1" />

          {mode === 'rgb' ? (
            <>
              <path d={buildAreaPath(data.r, w, h)} fill="rgba(239, 68, 68, 0.42)" />
              <path d={buildAreaPath(data.g, w, h)} fill="rgba(34, 197, 94, 0.38)" />
              <path d={buildAreaPath(data.b, w, h)} fill="rgba(59, 130, 246, 0.44)" />
              <path
                d={buildAreaPath(data.luma, w, h)}
                fill="rgba(228, 228, 231, 0.16)"
                stroke="rgba(244, 244, 245, 0.48)"
                strokeWidth="1"
              />
            </>
          ) : (
            <>
              <path d={buildAreaPath(data.luma, w, h, true)} fill="url(#lumaTonalityGrad)" />
              <path
                d={buildLinePath(data.luma, w, h, true)}
                fill="none"
                stroke="#FAFAFA"
                strokeWidth="1.4"
              />
            </>
          )}
        </svg>

        {mode === 'luma' && (
          <div className="absolute top-1 right-1.5 px-1.5 py-0.5 rounded bg-black/65 font-mono-num text-[9.5px] text-[#E4E4E7] pointer-events-none">
            Jasność śr. {avgBrightnessPct}%
          </div>
        )}
      </div>

      <div className="flex items-center justify-between mt-1.5 text-[10px] text-[#71717A]">
        <span>Czernie · Cienie · Ekspozycja · Światła · Biele</span>
      </div>
      <div className="mt-1 font-mono-num text-[10px] text-[#8E8E98] truncate">
        {cameraMeta}
      </div>
    </div>
  );
};
