import React from 'react';

interface StudioSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  trackGradient?: string;
  onChange: (value: number) => void;
  onCommit?: () => void;
}

export const StudioSlider: React.FC<StudioSliderProps> = ({
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue = 0,
  unit = '',
  trackGradient,
  onChange,
  onCommit,
}) => {
  const formatted =
    step < 1
      ? `${value > 0 ? '+' : ''}${value.toFixed(2)}${unit}`
      : `${value > 0 && min < 0 ? '+' : ''}${Math.round(value)}${unit}`;

  const isModified = Math.abs(value - defaultValue) > 0.001;

  return (
    <div
      className="group py-1.5 select-none"
      onDoubleClick={() => {
        onChange(defaultValue);
        onCommit?.();
      }}
      title="Kliknij dwukrotnie, aby zresetować"
    >
      <div className="flex items-center justify-between mb-1.5 gap-2">
        <span
          className={`text-[12px] leading-none transition-colors ${
            isModified ? 'text-[#ECECEF] font-medium' : 'text-[#A1A1AA]'
          }`}
        >
          {label}
        </span>
        <button
          type="button"
          onClick={() => {
            if (isModified) {
              onChange(defaultValue);
              onCommit?.();
            }
          }}
          className={`font-mono-num text-[11px] leading-none px-1 py-0.5 rounded transition-colors ${
            isModified
              ? 'text-[#60A5FA] hover:bg-[#27272E]'
              : 'text-[#71717A]'
          }`}
        >
          {formatted}
        </button>
      </div>
      <div className="relative flex items-center h-3.5">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => onChange(parseFloat(e.target.value))}
          onMouseUp={() => onCommit?.()}
          onTouchEnd={() => onCommit?.()}
          className="lr-slider"
          style={trackGradient ? { background: trackGradient } : undefined}
        />
      </div>
    </div>
  );
};
