import { Check, CheckCheck, ShieldAlert, Terminal, X } from 'lucide-react';
import type { ApprovalDecision, ApprovalPreview } from '../types';

interface ApprovalCardProps {
  approval: NonNullable<import('../types').StoredMessage['approval']>;
  onDecide: (decision: ApprovalDecision) => void;
}

function Preview({ preview }: { preview: ApprovalPreview }) {
  if (preview.kind === 'diff') {
    const changes = preview.lines.filter((line) => line.type !== 'context').length;
    return (
      <div className="diff-wrap">
        <div className="diff-head">
          <span className="diff-path">{preview.path}</span>
          <span className="diff-count">{changes} changed {changes === 1 ? 'line' : 'lines'}</span>
        </div>
        <div className="diff-body">
          {preview.lines.length === 0 && <div className="diff-empty">No textual changes to preview.</div>}
          {preview.lines.map((line, index) => (
            <div key={index} className={`diff-line diff-${line.type}`}>
              <span className="diff-sign">{line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}</span>
              <span className="diff-num">{line.newLine ?? line.oldLine ?? ''}</span>
              <span className="diff-text">{line.text || ' '}</span>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (preview.kind === 'command') {
    return (
      <div className="command-preview">
        <div className="command-head"><Terminal size={14} /> Command <span>{preview.cwd}</span></div>
        <pre>{preview.command}</pre>
      </div>
    );
  }
  return <div className="text-preview">{preview.text}</div>;
}

export default function ApprovalCard({ approval, onDecide }: ApprovalCardProps) {
  const pending = approval.status === 'pending';

  return (
    <div className={`approval-card risk-${approval.risk} ${pending ? '' : 'approval-done'}`}>
      <div className="approval-head">
        <ShieldAlert size={17} />
        <div className="approval-title">
          <strong>{pending ? 'Approval required' : approval.status === 'approved' ? 'Approved' : 'Rejected'}</strong>
          <span>{approval.description}</span>
        </div>
        <span className={`risk-badge ${approval.risk}`}>{approval.risk}</span>
      </div>
      <Preview preview={approval.preview} />
      {pending ? (
        <div className="approval-actions">
          <button type="button" className="btn btn-ghost-danger" onClick={() => onDecide('reject')}><X size={15} /> Reject</button>
          <button type="button" className="btn btn-subtle" onClick={() => onDecide('approve_all')}><CheckCheck size={15} /> Approve all</button>
          <button type="button" className="btn btn-primary" onClick={() => onDecide('approve')}><Check size={15} /> Approve</button>
        </div>
      ) : (
        <div className="approval-note">This action was {approval.status}.</div>
      )}
    </div>
  );
}
