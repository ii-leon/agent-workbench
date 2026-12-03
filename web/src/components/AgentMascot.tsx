import { useEffect, useRef, type CSSProperties } from 'react';

export type OrbMood = 'idle' | 'think' | 'talk' | 'play' | 'happy' | 'alert' | 'blink' | 'wink' | 'sleep' | 'look-left' | 'look-right' | 'look-up' | 'look-down';
export type OrbLook = 'center' | 'left' | 'right' | 'up' | 'down';

export interface AgentMascotProps {
  size?: number;
  className?: string;
  mood?: OrbMood;
  track?: boolean;
  look?: OrbLook;
}

const LOOK_OFFSETS: Record<OrbLook, [number, number]> = {
  center: [0, 0],
  left: [-0.09, 0],
  right: [0.09, 0],
  up: [0, -0.07],
  down: [0, 0.07],
};

type GazeState = { x: number; y: number; tx: number; ty: number };

const gazeStates = new Map<HTMLSpanElement, GazeState>();
let gazeFrame = 0;
let gazeListening = false;

function onPointerMove(event: PointerEvent) {
  gazeStates.forEach((state, node) => {
    const rect = node.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2);
    const y = (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2);
    state.tx = Math.max(-1, Math.min(1, x)) * rect.width * 0.07;
    state.ty = Math.max(-1, Math.min(1, y)) * rect.height * 0.07;
  });
}

function onPointerLeave() {
  gazeStates.forEach((state) => {
    state.tx = 0;
    state.ty = 0;
  });
}

function drawGaze() {
  gazeStates.forEach((state, node) => {
    state.x += (state.tx - state.x) * 0.12;
    state.y += (state.ty - state.y) * 0.12;
    node.style.setProperty('--orb-gx', `${state.x.toFixed(3)}px`);
    node.style.setProperty('--orb-gy', `${state.y.toFixed(3)}px`);
  });
  gazeFrame = window.requestAnimationFrame(drawGaze);
}

function subscribeGaze(node: HTMLSpanElement) {
  if (gazeStates.has(node)) return;
  gazeStates.set(node, { x: 0, y: 0, tx: 0, ty: 0 });
  if (gazeListening) return;
  gazeListening = true;
  window.addEventListener('pointermove', onPointerMove, { passive: true });
  window.addEventListener('pointerleave', onPointerLeave, { passive: true });
  gazeFrame = window.requestAnimationFrame(drawGaze);
}

function unsubscribeGaze(node: HTMLSpanElement) {
  if (!gazeStates.delete(node)) return;
  node.style.removeProperty('--orb-gx');
  node.style.removeProperty('--orb-gy');
  if (gazeStates.size) return;
  gazeListening = false;
  window.removeEventListener('pointermove', onPointerMove);
  window.removeEventListener('pointerleave', onPointerLeave);
  if (gazeFrame) window.cancelAnimationFrame(gazeFrame);
  gazeFrame = 0;
}

export function AgentMascot({ size = 28, className = '', mood = 'idle', track = true, look = 'center' }: AgentMascotProps) {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const node = ref.current;
    if (!node || !track || typeof window === 'undefined') return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    subscribeGaze(node);
    return () => unsubscribeGaze(node);
  }, [track]);

  const [lookX, lookY] = LOOK_OFFSETS[look];
  const style = {
    width: size,
    height: size,
    '--mascot-size': `${size}px`,
    '--orb-look-x': `${(lookX * size).toFixed(2)}px`,
    '--orb-look-y': `${(lookY * size).toFixed(2)}px`,
  } as CSSProperties;

  return (
    <span
      ref={ref}
      className={`agent-mascot${className ? ` ${className}` : ''}`}
      data-mood={mood}
      data-look={look}
      style={style}
      aria-hidden="true"
    >
      <span className="agent-mascot-surface" />
      <span className="agent-mascot-spec agent-mascot-spec-a" />
      <span className="agent-mascot-spec agent-mascot-spec-b" />
      <span className="agent-mascot-eyes">
        <span className="agent-mascot-eye">
          <span className="agent-mascot-eye-shape">
            <span className="agent-mascot-eye-pupil" />
          </span>
        </span>
        <span className="agent-mascot-eye">
          <span className="agent-mascot-eye-shape">
            <span className="agent-mascot-eye-pupil" />
          </span>
        </span>
      </span>
      <span className="agent-mascot-mouth" />
      <span className="agent-mascot-hands">
        <span className="agent-mascot-hand" />
        <span className="agent-mascot-hand" />
      </span>
    </span>
  );
}

export default AgentMascot;
