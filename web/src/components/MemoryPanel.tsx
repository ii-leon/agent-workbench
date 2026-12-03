import { useEffect, useState } from 'react';
import { Brain, Plus, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { MemoryNote } from '../types';

interface Props {
  onClose: () => void;
}

export default function MemoryPanel({ onClose }: Props) {
  const [notes, setNotes] = useState<MemoryNote[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const result = await api.listMemory();
      setNotes(result.notes);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  useEffect(() => { void load(); }, []);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    try {
      await api.addMemory('preference', text);
      setText('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <div className="modal user-panel" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-head">
          <div><h2><Brain size={17} /> What I remember about you</h2><p>Notes that stay with you across all projects and chats.</p></div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <form className="memory-add" onSubmit={(event) => void add(event)}>
          <input value={text} onChange={(event) => setText(event.target.value)} placeholder="Example: always analyze requirements before writing code" dir="auto" />
          <button className="btn btn-primary btn-tiny" type="submit"><Plus size={14} /> Save</button>
        </form>
        {error && <div className="auth-error" dir="auto">{error}</div>}
        <div className="memory-list">
          {notes.length === 0 && <div className="empty-note">No notes yet. Tell the agent your preferences and it will remember them.</div>}
          {notes.map((note) => (
            <div className="memory-item" key={note.id}>
              <span className={`memory-kind ${note.kind}`}>{note.kind}</span>
              <p dir="auto">{note.text}</p>
              <button type="button" className="input-action danger" onClick={() => void api.deleteMemory(note.id).then(load)} aria-label="Delete memory"><Trash2 size={14} /></button>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
