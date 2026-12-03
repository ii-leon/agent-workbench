import { useState } from 'react';
import { ChevronDown, ListChecks } from 'lucide-react';
import { AgentMascot, type OrbMood } from './AgentMascot';
import type { PlanStep } from '../types';

function statusLabel(status: PlanStep['status']): string {
  if (status === 'completed') return 'Done';
  if (status === 'in_progress') return 'In progress';
  return 'Planned';
}

function orbMoodForStep(status: PlanStep['status']): OrbMood {
  if (status === 'completed') return 'happy';
  if (status === 'in_progress') return 'play';
  return 'think';
}

export default function PlanPanel({ steps }: { steps: PlanStep[] }) {
  const [open, setOpen] = useState(false);
  if (!steps.length) return null;
  const completed = steps.filter((step) => step.status === 'completed').length;
  const percent = Math.round((completed / steps.length) * 100);
  const current = steps.find((step) => step.status === 'in_progress');

  return (
    <div className={`plan-panel${open ? ' is-open' : ''}`}>
      <button type="button" className="plan-head" aria-expanded={open} aria-label="Toggle task plan" onClick={() => setOpen((value) => !value)}>
        <span className="plan-title"><ListChecks size={14} /> Task plan</span>
        {current && !open && <span className="plan-current" dir="auto">{current.text}</span>}
        <span className="plan-count">{completed}/{steps.length} · {percent}%</span>
        <ChevronDown size={14} className={`plan-chevron${open ? ' rotated' : ''}`} />
      </button>
      <div
        className="plan-progress"
        role="progressbar"
        aria-label="Task plan progress"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
      >
        <div style={{ width: `${percent}%` }} />
      </div>
      {open && (
        <div className="plan-steps">
          {steps.map((step) => (
            <div key={step.id} className={`plan-step ${step.status}`}>
              <span className="plan-step-icon">
                <AgentMascot size={15} mood={orbMoodForStep(step.status)} track={false} />
              </span>
              <span className="plan-step-text" dir="auto">{step.text}</span>
              <span className="plan-step-state">{statusLabel(step.status)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
