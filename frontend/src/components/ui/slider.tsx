import type { CSSProperties } from 'react';

/**
 * A slider in the console's style: a thin track filled with the accent up to a round knob like the Toggle's. A real
 * range input underneath keeps the keyboard and screen readers as with the OS's own.
 */
export function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  onChange,
  onRelease,
  disabled = false,
  title,
  className = '',
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  onChange: (value: number) => void;
  /** The pointer or key let go: the moment to act on the value, such as playing a sound at it. */
  onRelease?: () => void;
  disabled?: boolean;
  title?: string;
  className?: string;
}) {
  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      type="range"
      aria-label={label}
      title={title}
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(Number(event.target.value))}
      onPointerUp={() => onRelease?.()}
      onKeyUp={() => onRelease?.()}
      style={{ '--fill': `${fill}%` } as CSSProperties}
      className={`slider ${className}`}
    />
  );
}
