import React, { useRef, useState } from 'react';
import { ToneCurvePoint } from '../types/editor';
import { buildCurveLut } from '../engine/imageProcessing';
import { DEFAULT_CURVE } from '../data/presets';

interface ToneCurveEditorProps {
  curveRgb: ToneCurvePoint[];
  curveR: ToneCurvePoint[];
  curveG: ToneCurvePoint[];
  curveB: ToneCurvePoint[];
  onChange: (channel: 'rgb' | 'r' | 'g' | 'b', points: ToneCurvePoint[]) => void;
  onCommit?: () => void;
}

export const ToneCurveEditor: React.FC<ToneCurveEditorProps> = ({
  curveRgb,
  curveR,
  curveG,
  curveB,
  onChange,
  onCommit,
}) => {
  const [channel, setChannel] = useState<'rgb' | 'r' | 'g' | 'b'>('rgb');
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const activePoints =
    channel === 'rgb' ? curveRgb : channel === 'r' ? curveR : channel === 'g' ? curveG : curveB;

  const strokeColor =
    channel === 'rgb'
      ? '#E4E4E7'
      : channel === 'r'
      ? '#EF4444'
      : channel === 'g'
      ? '#22C55E'
      : '#3B82F6';

  const size = 216;
  const lut = buildCurveLut(activePoints);
  let pathD = '';
  for (let i = 0; i < 256; i += 4) {
    const x = (i / 255) * size;
    const y = (1 - lut[i] / 255) * size;
    pathD += i === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
  }

  const updatePointFromPointer = (clientX: number, clientY: number, idx: number) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, 1 - (clientY - rect.top) / rect.height));
    const next = activePoints.map((p, i) => {
      if (i !== idx) return p;
      // Keep endpoints horizontally pinned to 0 and 1, allow vertical lift/drop (Matte look!)
      if (idx === 0) return { x: 0, y: ny };
      if (idx === activePoints.length - 1) return { x: 1, y: ny };
      const minX = activePoints[idx - 1].x + 0.05;
      const maxX = activePoints[idx + 1].x - 0.05;
      return { x: Math.max(minX, Math.min(maxX, nx)), y: ny };
    });
    onChange(channel, next);
  };

  return (
    <div className="pt-1 pb-2">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1 bg-[#141417] p-0.5 rounded border border-[#26262C]">
          {(
            [
              { id: 'rgb', label: 'RGB', dot: '#E4E4E7' },
              { id: 'r', label: 'R', dot: '#EF4444' },
              { id: 'g', label: 'G', dot: '#22C55E' },
              { id: 'b', label: 'B', dot: '#3B82F6' },
            ] as const
          ).map((ch) => (
            <button
              key={ch.id}
              type="button"
              onClick={() => setChannel(ch.id)}
              className={`px-2 py-0.5 text-[11px] font-medium rounded transition-colors ${
                channel === ch.id
                  ? 'bg-[#2A2A32] text-white'
                  : 'text-[#8E8E98] hover:text-[#D4D4D8]'
              }`}
            >
              {ch.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => {
            onChange(channel, DEFAULT_CURVE.map((p) => ({ ...p })));
            onCommit?.();
          }}
          className="text-[11px] text-[#8E8E98] hover:text-white transition-colors"
        >
          Resetuj krzywą
        </button>
      </div>

      <div className="bg-[#101013] border border-[#26262C] rounded p-2 flex justify-center">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${size} ${size}`}
          className="w-full max-w-[216px] aspect-square touch-none cursor-crosshair select-none"
          onPointerMove={(e) => {
            if (dragIdx === null) return;
            updatePointFromPointer(e.clientX, e.clientY, dragIdx);
          }}
          onPointerUp={() => {
            if (dragIdx !== null) {
              setDragIdx(null);
              onCommit?.();
            }
          }}
          onPointerLeave={() => {
            if (dragIdx !== null) {
              setDragIdx(null);
              onCommit?.();
            }
          }}
        >
          {/* 4x4 Lightroom grid */}
          {[0.25, 0.5, 0.75].map((f) => (
            <React.Fragment key={f}>
              <line x1={size * f} y1={0} x2={size * f} y2={size} stroke="#222228" strokeWidth="1" />
              <line x1={0} y1={size * f} x2={size} y2={size * f} stroke="#222228" strokeWidth="1" />
            </React.Fragment>
          ))}
          {/* Reference linear diagonal */}
          <line x1={0} y1={size} x2={size} y2={0} stroke="#2D2D36" strokeDasharray="3 3" strokeWidth="1" />
          {/* Active spline */}
          <path d={pathD} fill="none" stroke={strokeColor} strokeWidth="2" />
          {/* Control nodes */}
          {activePoints.map((pt, idx) => (
            <circle
              key={idx}
              cx={pt.x * size}
              cy={(1 - pt.y) * size}
              r={dragIdx === idx ? 6 : 4.5}
              fill={dragIdx === idx ? '#3B82F6' : '#18181B'}
              stroke={strokeColor}
              strokeWidth="2"
              className="cursor-grab active:cursor-grabbing"
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                setDragIdx(idx);
              }}
            />
          ))}
        </svg>
      </div>
    </div>
  );
};
