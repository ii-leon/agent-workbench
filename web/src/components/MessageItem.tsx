import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, Download, ExternalLink, FileText, Film, Image as ImageIcon, Music2, Pencil, Sparkles, Trash2, UserRound } from 'lucide-react';
import { api } from '../api';
import { AgentMascot, type OrbMood } from './AgentMascot';
import { usageLabel, type ApprovalDecision, type GeneratedMedia, type MessageAttachment, type QuestionAnswers, type StoredMessage, type Suggestion } from '../types';
import ImageViewer from './ImageViewer';
import ToolCard from './ToolCard';

function CodeBlock({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const text = ref.current?.querySelector('pre')?.textContent || '';
    void navigator.clipboard?.writeText(text);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <div className="code-block" ref={ref}>
      <button type="button" className="copy-btn" onClick={copy}>{copied ? <Check size={13} /> : <Copy size={13} />}{copied ? 'Copied' : 'Copy'}</button>
      <pre>{children}</pre>
    </div>
  );
}

function Markdown({ content, streaming = false }: { content: string; streaming?: boolean }) {
  return (
    <div className={`markdown${streaming ? ' is-live' : ''}`} dir="auto">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
        }}
      >
        {content}
      </ReactMarkdown>
      {streaming && <span className="stream-caret" />}
    </div>
  );
}

type MediaKind = 'image' | 'video' | 'audio' | 'file';

function formatBytes(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(size) / Math.log(1024)));
  return `${(size / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function mediaKind(attachment: MessageAttachment): MediaKind {
  const mime = (attachment.mime || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  const name = attachment.name.toLowerCase();
  if (/\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(name)) return 'image';
  if (/\.(mp4|webm|mov|m4v|ogv)$/i.test(name)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(name)) return 'audio';
  return 'file';
}

function mediaUrl(path: string, projectId: string): string {
  if (!projectId) return api.workspaceImageUrl(path);
  const parts = path.split('/').filter(Boolean).map((part) => encodeURIComponent(part)).join('/');
  return `/preview/${encodeURIComponent(projectId)}/${parts}`;
}

function MediaCard({ attachment, projectId, onView }: { attachment: MessageAttachment; projectId: string; onView: () => void }) {
  const kind = mediaKind(attachment);
  const source = mediaUrl(attachment.path, projectId);
  const Icon = kind === 'image' ? ImageIcon : kind === 'video' ? Film : Music2;
  const label = kind === 'image' ? 'Image' : kind === 'video' ? 'Video' : 'Audio';
  return (
    <div className={`media-card media-${kind}`}>
      <div className="media-card-head">
        <span className="media-card-icon"><Icon size={13} /></span>
        <span className="media-card-meta">
          <strong title={attachment.name} dir="auto">{attachment.name}</strong>
          <em>{label} · {formatBytes(attachment.size)}</em>
        </span>
        <span className="media-card-actions">
          <a href={source} target="_blank" rel="noreferrer" title="Open file" aria-label="Open file"><ExternalLink size={13} /></a>
          <a href={source} download={attachment.name} title="Download file" aria-label="Download file"><Download size={13} /></a>
        </span>
      </div>
      <div className="media-card-body">
        {kind === 'image' && (
          <button type="button" className="media-image-button" onClick={onView} title={`View ${attachment.name}`}>
            <img src={source} alt={attachment.name} loading="lazy" />
            <span>View full size</span>
          </button>
        )}
        {kind === 'video' && <video src={source} controls playsInline preload="metadata" />}
        {kind === 'audio' && (
          <div className="media-audio">
            <Music2 size={18} />
            <audio src={source} controls preload="metadata" />
          </div>
        )}
      </div>
    </div>
  );
}

function AssistantMediaCard({ media }: { media: GeneratedMedia }) {
  const failed = media.ok === false;
  const label = media.kind === 'image' ? 'Generated image' : media.kind === 'video' ? 'Generated video' : 'Generated audio';
  const Icon = media.kind === 'audio' ? Music2 : media.kind === 'video' ? Film : ImageIcon;
  const tag = (
    <span className="generated-image-tag">
      <Sparkles size={11} />
      <span>{failed ? 'Failed' : 'Ready'}</span>
    </span>
  );
  const actions = !failed && (
    <div className="generated-image-actions">
      <a href={media.source} target="_blank" rel="noreferrer"><ExternalLink size={11} /> Open</a>
      <a href={media.source} download><Download size={11} /> Save</a>
    </div>
  );
  if (media.kind === 'audio') {
    return (
      <div className={`generated-audio ${failed ? 'failed' : 'done'}`}>
        <div className="generated-audio-head">
          <span className="generated-audio-icon"><Icon size={15} /></span>
          <span className="generated-audio-title">{label}</span>
          {tag}
        </div>
        <div className="generated-audio-player"><audio controls preload="metadata" src={media.source} /></div>
        <div className="generated-audio-foot">
          <div className="generated-image-prompt" dir="auto">{media.prompt}</div>
          {actions}
        </div>
      </div>
    );
  }
  return (
    <div className={`generated-image ${failed ? 'failed' : 'done'}`}>
      <div className="generated-image-frame">
        {media.kind === 'image' ? (
          <img src={media.source} alt={media.prompt} loading="lazy" />
        ) : (
          <video src={media.source} controls playsInline preload="metadata" />
        )}
        {tag}
      </div>
      <div className="generated-image-foot">
        <div className="generated-image-prompt" dir="auto">{media.prompt}</div>
        {actions}
      </div>
    </div>
  );
}

interface MessageItemProps {
  message: StoredMessage;
  streaming: boolean;
  editable: boolean;
  projectId: string;
  generatedMedia?: GeneratedMedia[];
  suggestions?: Suggestion[];
  onSuggestion?: (text: string) => void;
  onDecide: (approvalId: string, decision: ApprovalDecision) => void;
  onAnswer: (questionId: string, answers: QuestionAnswers) => void;
  onEdit?: (id: string, content: string, rerun: boolean) => void;
  onDelete?: (id: string) => void;
}

function MessageItem({ message, streaming, editable, projectId, generatedMedia = [], suggestions = [], onSuggestion, onDecide, onAnswer, onEdit, onDelete }: MessageItemProps) {

  const [showReasoning, setShowReasoning] = useState(true);
  const [viewer, setViewer] = useState<{ path: string; name: string } | null>(null);
  const [editing, setEditing] = useState(false);
  const [editValue, setEditValue] = useState(message.content);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setEditValue(message.content);
  }, [message.content]);

  const copy = () => {
    void navigator.clipboard?.writeText(message.content);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  const saveEdit = async (rerun = false) => {
    const content = editValue.trim();
    if (!content || !onEdit) return;
    setSaving(true);
    try {
      await onEdit(message.id, content, rerun);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!onDelete || !window.confirm('Delete this message?')) return;
    setSaving(true);
    try {
      await onDelete(message.id);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!streaming) setShowReasoning(false);
  }, [streaming]);

  if (message.role === 'user') {
    return (
      <>
        <div className="message user-message">
          <div className="user-avatar"><UserRound size={16} /></div>
          <div className="user-message-wrap">
            <div className="user-bubble" dir="auto">
              {editing ? (
                <div className="message-edit">
                  <textarea dir="auto" value={editValue} rows={3} onChange={(event) => setEditValue(event.target.value)} autoFocus />
                  <div className="message-edit-actions">
                    <button type="button" className="btn btn-subtle btn-tiny" disabled={saving || !editValue.trim()} onClick={() => void saveEdit(false)}>{saving ? 'Saving…' : 'Save'}</button>
                    <button type="button" className="btn btn-primary btn-tiny" disabled={saving || !editValue.trim()} onClick={() => void saveEdit(true)}>{saving ? 'Restarting…' : 'Save & rerun'}</button>
                    <button type="button" className="btn btn-ghost btn-tiny" onClick={() => { setEditing(false); setEditValue(message.content); }}>Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  {message.content}
                  {message.editedAt && <small className="edited-label">Edited</small>}
                </>
              )}
              {Boolean(message.attachments?.length) && (
                <div className="message-attachments">
                  {message.attachments!.map((attachment) => {
                    const kind = mediaKind(attachment);
                    const key = `${attachment.path}-${attachment.name}`;
                    if (kind !== 'file') {
                      return (
                        <MediaCard
                          key={key}
                          attachment={attachment}
                          projectId={projectId}
                          onView={() => setViewer({ path: attachment.path, name: attachment.name })}
                        />
                      );
                    }
                    return (
                      <span className="message-attachment" key={key} title={attachment.path}>
                        <FileText size={12} /> {attachment.name}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="message-actions">
              <button type="button" onClick={copy} title="Copy message" aria-label="Copy message">{copied ? <Check size={12} /> : <Copy size={12} />}</button>
              {editable && onEdit && <button type="button" disabled={saving || editing} onClick={() => setEditing(true)} title="Edit message" aria-label="Edit message"><Pencil size={12} /></button>}
              {editable && onDelete && <button type="button" className="danger" disabled={saving || editing} onClick={() => void remove()} title="Delete message" aria-label="Delete message"><Trash2 size={12} /></button>}
            </div>
          </div>
        </div>
        {viewer && <ImageViewer src={mediaUrl(viewer.path, projectId)} name={viewer.name} onClose={() => setViewer(null)} />}
      </>
    );
  }

  if (message.role === 'tool') {
    return (
      <div className="message tool-message">
        <ToolCard message={message} onDecide={onDecide} onAnswer={onAnswer} />
      </div>
    );
  }

  const isSummary = message.role === 'summary';
  const chatMessage = isSummary ? { ...message, role: 'assistant' as const } : message;

  const reasoning = chatMessage.reasoning || '';
  const empty = !chatMessage.content && !reasoning;
  const reasoningStreaming = streaming && !chatMessage.content;
  const usageText = usageLabel(chatMessage.usage);
  const orbMood: OrbMood = streaming ? (reasoningStreaming ? 'think' : 'talk') : isSummary ? 'happy' : 'idle';
  return (
    <div className={`message assistant-message${streaming ? ' is-streaming' : ''}${isSummary ? ' is-complete' : ''}`}>
      <div className="assistant-avatar"><AgentMascot size={20} mood={orbMood} track={false} /></div>
      <div className="assistant-body">
        {reasoning && (
          <div className="reasoning-inline">
            {showReasoning ? (
              <>
                <div className="reasoning-inline-head"><Sparkles size={11} /> {streaming ? 'Thinking live' : 'Reasoning'}</div>
                <div className="reasoning-inline-text" dir="auto">
                  {reasoning}
                  {reasoningStreaming && <span className="stream-caret" />}
                </div>
                <button type="button" className="reasoning-toggle" aria-expanded="true" onClick={() => setShowReasoning(false)}>Hide thoughts</button>
              </>
            ) : (
              <button type="button" className="reasoning-toggle" aria-expanded="false" onClick={() => setShowReasoning(true)}>Show thoughts</button>
            )}
          </div>
        )}
        {chatMessage.content && (
          <div className={streaming ? 'answer-surface is-live' : 'answer-surface'}>
            {streaming && <div className="answer-surface-head"><span className="live-dot" /> Live response</div>}
            <Markdown content={chatMessage.content} streaming={streaming} />
          </div>
        )}
        {generatedMedia.map((media) => <AssistantMediaCard key={media.id} media={media} />)}
        {isSummary && <div className="complete-badge"><Check size={12} /> Task complete</div>}
        {streaming && empty && (
          <div className="assistant-wait"><span /><span /><span /><em>{reasoning ? 'Thinking…' : 'Starting…'}</em></div>
        )}
        {usageText && <div className="usage-line" title={usageText}>{usageText}</div>}
        {!streaming && suggestions.length > 0 && onSuggestion && (
          <div className="message-suggestions" aria-label="Suggested next steps">
            <span className="message-suggestions-label"><Sparkles size={12} /> Next moves</span>
            <div className="message-suggestions-list">
              {suggestions.map((suggestion) => (
                <button
                  type="button"
                  key={`${suggestion.label}-${suggestion.text}`}
                  className="message-suggestion"
                  title={suggestion.text}
                  onClick={() => onSuggestion(suggestion.text)}
                >
                  <Sparkles size={11} /> <span>{suggestion.label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default memo(MessageItem);
