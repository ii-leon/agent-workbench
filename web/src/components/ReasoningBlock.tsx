import { useEffect, useState } from 'react';
import { Brain, ChevronDown } from 'lucide-react';

interface ReasoningBlockProps {
  text: string;
  streaming?: boolean;
}

export default function ReasoningBlock({ text, streaming }: ReasoningBlockProps) {
  const [open, setOpen] = useState(true);

  useEffect(() => {
    if (streaming) setOpen(true);
  }, [streaming]);

  return (
    <div className={`reasoning ${open ? 'expanded' : ''}`}>
      <button type="button" className="reasoning-head" onClick={() => setOpen((value) => !value)}>
        <Brain size={15} className={streaming ? 'brain-pulse' : ''} />
        <span>{streaming ? 'Thinking…' : 'Reasoning'}</span>
        {streaming && <span className="thinking-dots"><i /><i /><i /></span>}
        <ChevronDown size={15} className={`chevron ${open ? 'rotated' : ''}`} />
      </button>
      {open && (
        <div className="reasoning-body">
          {text ? text : <span className="reasoning-wait">Working through the problem…</span>}
          {streaming && text && <span className="stream-caret" />}
        </div>
      )}
    </div>
  );
}
