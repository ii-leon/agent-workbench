import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';

interface ResizeHandleProps {
  side: 'left' | 'right';
  value: number;
  min: number;
  max: number;
  label: string;
  onResize: (value: number) => void;
  onCommit: (value: number) => void;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export default function ResizeHandle({ side, value, min, max, label, onResize, onCommit }: ResizeHandleProps) {
  const [displayValue, setDisplayValue] = useState(value);
  const dragging = useRef(false);
  const startX = useRef(0);
  const startValue = useRef(value);
  const currentValue = useRef(value);

  useEffect(() => {
    setDisplayValue(value);
    currentValue.current = value;
  }, [value]);

  const apply = (next: number) => {
    const bounded = clamp(Math.round(next), min, max);
    currentValue.current = bounded;
    setDisplayValue(bounded);
    onResize(bounded);
  };

  const stop = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    document.body.classList.remove('resizing-panels');
    onCommit(currentValue.current);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragging.current = true;
    startX.current = event.clientX;
    startValue.current = currentValue.current;
    event.currentTarget.setPointerCapture(event.pointerId);
    document.body.classList.add('resizing-panels');
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    const delta = side === 'left' ? event.clientX - startX.current : startX.current - event.clientX;
    apply(startValue.current + delta);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 40 : 16;
    let next = currentValue.current;
    if (event.key === 'ArrowLeft') next += side === 'left' ? -step : step;
    else if (event.key === 'ArrowRight') next += side === 'left' ? step : -step;
    else if (event.key === 'Home') next = min;
    else if (event.key === 'End') next = max;
    else return;
    event.preventDefault();
    apply(next);
    onCommit(currentValue.current);
  };

  return (
    <div
      className={`resize-handle resize-handle-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={displayValue}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={stop}
      onPointerCancel={stop}
      onKeyDown={onKeyDown}
    >
      <span className="resize-grip" />
    </div>
  );
}
