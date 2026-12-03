import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUp, ChevronDown, Clock3, FileText, FolderUp, Image as ImageIcon, Loader2, Paperclip, Pencil, RefreshCw, Sparkles, Square, Trash2, X, Zap } from 'lucide-react';
import { api } from '../api';
import type { MessageAttachment, ModelPolicy, PlanStep, ToastTone } from '../types';
import ModelLogo from './ModelLogo';
import PlanPanel from './PlanPanel';

export interface ComposerAgent {
  id: string;
  name: string;
  model?: string;
  short?: string;
  accent?: string;
  models?: string[];
}

interface ComposerProps {
  running: boolean;
  providerName: string;
  activeProvider: string;
  agents: ComposerAgent[];
  modelPolicy?: ModelPolicy;
  plan?: PlanStep[];
  onSend: (text: string, attachments: MessageAttachment[]) => void;
  onForceSend: (text: string, attachments: MessageAttachment[]) => Promise<void>;
  onStop: () => void;
  onAttach: (files: File[], folder: boolean) => Promise<MessageAttachment[]>;
  onSwitchAgent: (id: string, model?: string) => Promise<void>;
  onToast?: (message: string, tone?: ToastTone) => void;
}

interface QueuedMessage {
  id: string;
  text: string;
  attachments: MessageAttachment[];
}

interface PendingUpload {
  id: string;
  url?: string;
  isImage: boolean;
}

function isImageAttachment(attachment: MessageAttachment): boolean {
  return /^image\//i.test(attachment.mime) || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(attachment.name);
}

function isFreeModel(model: string): boolean {
  return /:free\b/i.test(model);
}

function sortedModels(models: string[], pinned: string[]): string[] {
  const pinnedSet = new Set(pinned);
  return [...new Set(models)].sort((left, right) => {
    const free = Number(isFreeModel(right)) - Number(isFreeModel(left));
    if (free) return free;
    const pin = Number(pinnedSet.has(right)) - Number(pinnedSet.has(left));
    if (pin) return pin;
    return left.localeCompare(right);
  });
}

export default function Composer({
  running, providerName, activeProvider, agents, modelPolicy, plan, onSend, onForceSend, onStop, onAttach, onSwitchAgent, onToast,
}: ComposerProps) {
  const [value, setValue] = useState('');
  const [attachments, setAttachments] = useState<MessageAttachment[]>([]);
  const [queue, setQueue] = useState<QueuedMessage[]>([]);
  const [uploading, setUploading] = useState(false);
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [switchView, setSwitchView] = useState<'models' | 'providers'>('models');
  const [modelDraft, setModelDraft] = useState('');
  const [modelQuery, setModelQuery] = useState('');
  const [liveModels, setLiveModels] = useState<string[]>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [switchAnchor, setSwitchAnchor] = useState<{ left: number; bottom: number; width: number; maxHeight: number } | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const previewUrls = useRef<string[]>([]);
  const switcherRef = useRef<HTMLDivElement>(null);
  const switcherPanelRef = useRef<HTMLDivElement>(null);
  const providerButtonRef = useRef<HTMLButtonElement>(null);
  const wasRunning = useRef(running);
  const modelCache = useRef<Record<string, string[]>>({});
  const current = agents.find((agent) => agent.id === activeProvider);
  const hiddenModels = useMemo(() => new Set(modelPolicy?.hiddenModels || []), [modelPolicy]);
  const savedModels = useMemo(
    () => (current?.models?.length ? current.models : current?.model ? [current.model] : []),
    [current],
  );
  const availableModels = useMemo(() => {
    const merged = [...new Set([...liveModels, ...savedModels])];
    return sortedModels(merged.filter((model) => !hiddenModels.has(model) && !hiddenModels.has(`${current?.id}/${model}`)), modelPolicy?.pinnedModels || []);
  }, [liveModels, savedModels, current, hiddenModels, modelPolicy]);
  const filteredModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    return query ? availableModels.filter((model) => model.toLowerCase().includes(query)) : availableModels;
  }, [availableModels, modelQuery]);

  const loadModels = useCallback(async (force = false) => {
    if (!activeProvider) return;
    if (!force && modelCache.current[activeProvider]) {
      setLiveModels(modelCache.current[activeProvider]);
      return;
    }
    setModelsLoading(true);
    setModelsError('');
    try {
      const result = await api.listModels({ provider: activeProvider });
      if (!result.ok) throw new Error(result.error || 'No models were returned.');
      const models = result.models || [];
      modelCache.current[activeProvider] = models;
      setLiveModels(models);
    } catch (error) {
      setLiveModels(modelCache.current[activeProvider] || []);
      setModelsError(error instanceof Error ? error.message : String(error));
    } finally {
      setModelsLoading(false);
    }
  }, [activeProvider]);

  const placeSwitcher = useCallback(() => {
    const rect = providerButtonRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(360, Math.max(280, window.innerWidth - 24));
    const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - width - 12));
    const bottom = Math.max(12, window.innerHeight - rect.top + 8);
    const maxHeight = Math.max(180, Math.min(440, rect.top - 80));
    setSwitchAnchor({ left, bottom, width, maxHeight });
  }, []);

  useLayoutEffect(() => {
    if (!switchOpen) {
      setSwitchAnchor(null);
      return;
    }
    placeSwitcher();
    window.addEventListener('resize', placeSwitcher);
    window.addEventListener('scroll', placeSwitcher, true);
    return () => {
      window.removeEventListener('resize', placeSwitcher);
      window.removeEventListener('scroll', placeSwitcher, true);
    };
  }, [switchOpen, placeSwitcher]);

  useEffect(() => {
    setModelDraft(current?.model || '');
  }, [current?.model, activeProvider]);

  useEffect(() => {
    setModelQuery('');
    if (switchOpen && switchView === 'models') void loadModels();
  }, [switchOpen, switchView, loadModels]);

  useEffect(() => {
    folderInput.current?.setAttribute('webkitdirectory', '');
    folderInput.current?.setAttribute('directory', '');
  }, []);

  useEffect(() => () => {
    previewUrls.current.forEach((url) => URL.revokeObjectURL(url));
    previewUrls.current = [];
  }, []);

  useEffect(() => {
    if (!switchOpen) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!switcherRef.current?.contains(target) && !switcherPanelRef.current?.contains(target)) setSwitchOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [switchOpen]);

  useEffect(() => {
    const wasActive = wasRunning.current;
    wasRunning.current = running;
    if (!wasActive || running || !queue.length) return;
    const next = queue[0];
    setQueue((previous) => previous.slice(1));
    onSend(next.text, next.attachments);
  }, [running, queue, onSend]);

  const resize = () => {
    const element = textarea.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 180)}px`;
  };

  const resetInput = () => {
    setValue('');
    setAttachments([]);
    window.setTimeout(resize, 0);
  };

  const releasePending = (pending: PendingUpload[]) => {
    pending.forEach((item) => {
      if (!item.url) return;
      URL.revokeObjectURL(item.url);
      previewUrls.current = previewUrls.current.filter((url) => url !== item.url);
    });
  };

  const addFiles = async (list: FileList | File[] | null, folder: boolean) => {
    if (!list?.length || uploading) return;
    const files = Array.from(list);
    const pending = files.map((file) => {
      const isImage = /^image\//i.test(file.type) || /\.(png|jpe?g|gif|webp|avif|bmp|svg)$/i.test(file.name);
      const url = isImage ? URL.createObjectURL(file) : undefined;
      if (url) previewUrls.current.push(url);
      return {
        id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        url,
        isImage,
      };
    });
    setPendingUploads(pending);
    setUploading(true);
    try {
      const added = await onAttach(files, folder);
      setAttachments((previous) => [...previous, ...added]);
      onToast?.(`Attached ${added.length} file${added.length === 1 ? '' : 's'}.`, 'success');
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      releasePending(pending);
      setPendingUploads([]);
      setUploading(false);
    }
  };

  const submit = () => {
    const text = value.trim() || (attachments.length ? 'Review the attached files.' : '');
    if (!text || uploading) return;
    if (running) {
      setQueue((previous) => [...previous, { id: `queued-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, text, attachments }]);
      onToast?.('Queued. It will send when the current task finishes.', 'success');
      resetInput();
      return;
    }
    onSend(text, attachments);
    resetInput();
  };

  const forceSend = async (item: QueuedMessage) => {
    setQueue((previous) => previous.filter((queued) => queued.id !== item.id));
    try {
      await onForceSend(item.text, item.attachments);
    } catch (error) {
      setQueue((previous) => [item, ...previous]);
      onToast?.(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const editQueued = (item: QueuedMessage) => {
    setQueue((previous) => previous.filter((queued) => queued.id !== item.id));
    setValue(item.text);
    setAttachments(item.attachments);
    window.setTimeout(() => {
      textarea.current?.focus();
      resize();
    }, 0);
  };

  const switchAgent = async (id: string, model?: string) => {
    try {
      await onSwitchAgent(id, model);
      setSwitchOpen(false);
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    void addFiles(Array.from(event.dataTransfer.files || []), false);
  };

  return (
    <div className={`composer-wrap${running ? ' is-running' : ''}`}>
      {plan && plan.length > 0 && <PlanPanel steps={plan} />}
      {queue.length > 0 && (
        <div className="composer-queue" aria-label="Queued messages">
          <div className="queue-head"><Clock3 size={13} /> Queue <span>{queue.length}</span></div>
          {queue.map((item, index) => (
            <div className="queued-item" key={item.id}>
              <span className="queue-index">{index + 1}</span>
              <span className="queue-text" title={item.text}>{item.text}</span>
              {item.attachments.length > 0 && <span className="queue-meta"><Paperclip size={10} /> {item.attachments.length}</span>}
              <div className="queue-actions">
                <button type="button" onClick={() => void forceSend(item)} title="Stop current task and send now" aria-label="Send queued message now"><Zap size={12} /></button>
                <button type="button" onClick={() => editQueued(item)} title="Edit queued message" aria-label="Edit queued message"><Pencil size={12} /></button>
                <button type="button" onClick={() => setQueue((previous) => previous.filter((queued) => queued.id !== item.id))} title="Delete queued message" aria-label="Delete queued message"><Trash2 size={12} /></button>
              </div>
            </div>
          ))}
        </div>
      )}
      <div
        className={`composer command-deck ${dragging ? 'is-dragging' : ''}`}
        aria-busy={uploading}
        onDragOver={(event) => { event.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <div className="composer-mode-row">
          <span className="mode-label mission-control-chip"><span className="mission-control-icon"><Sparkles size={12} /></span> Mission control</span>
          <span className="mode-context">{current?.model || providerName}</span>
          <span className="mode-spacer" />
          <span className="mode-hint">Drop files to add context</span>
        </div>
        {(attachments.length > 0 || (uploading && pendingUploads.length > 0)) && (
          <div className="composer-attachments" aria-label="Attachments">
            {uploading && pendingUploads.map((item) => (
              <span className={`composer-attachment is-uploading ${item.isImage ? 'is-image' : ''}`} key={item.id} aria-label="Uploading attachment">
                {item.isImage && item.url ? <img src={item.url} alt="" /> : <ImageIcon size={16} />}
                <span className="attachment-loader"><Loader2 size={14} className="spin" /></span>
              </span>
            ))}
            {attachments.map((attachment) => {
              const image = isImageAttachment(attachment);
              return (
                <span className={`composer-attachment ${image ? 'is-image' : ''}`} key={`${attachment.path}-${attachment.name}`}>
                  {image ? <img src={api.workspaceImageUrl(attachment.path)} alt="" /> : <FileText size={16} />}
                  <button type="button" onClick={() => setAttachments((previous) => previous.filter((item) => item !== attachment))} aria-label={`Remove ${attachment.name}`}>
                    <X size={11} />
                  </button>
                </span>
              );
            })}
          </div>
        )}
        <textarea
          ref={textarea}
          value={value}
          rows={1}
          dir="auto"
          aria-label="Message for agent"
          placeholder={running ? 'Agent is working… queue another message below.' : 'Describe a task for your agent…'}
          onChange={(event) => { setValue(event.target.value); resize(); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <div className="composer-bar">
          <div className="composer-tools">
            <div className="composer-agent-wrap" ref={switcherRef}>
              <button
                ref={providerButtonRef}
                type="button"
                className="composer-provider"
                onClick={() => setSwitchOpen((open) => !open)}
                aria-expanded={switchOpen}
                title={`Model: ${current?.model || 'default'} · Provider: ${providerName}`}
              >
                <ModelLogo provider={current?.id || activeProvider} model={current?.model} accent={current?.accent} size={14} />
                <span className="composer-provider-name">{current?.model || providerName}</span>
                <ChevronDown size={12} />
              </button>
              {switchOpen && switchAnchor && createPortal(
                <div
                  ref={switcherPanelRef}
                  className="composer-switcher"
                  role="dialog"
                  aria-label="Choose model"
                  style={{
                    '--switcher-left': `${switchAnchor.left}px`,
                    '--switcher-bottom': `${switchAnchor.bottom}px`,
                    '--switcher-width': `${switchAnchor.width}px`,
                    '--switcher-max-height': `${switchAnchor.maxHeight}px`,
                  } as CSSProperties}
                >
                  <div className="switcher-tabs">
                    <button type="button" className={switchView === 'models' ? 'active' : ''} onClick={() => setSwitchView('models')}>Models</button>
                    <button type="button" className={switchView === 'providers' ? 'active' : ''} onClick={() => setSwitchView('providers')}>Providers</button>
                  </div>
                  {switchView === 'models' ? (
                    <>
                      <div className="switcher-head switcher-head-row">
                        <span>
                          {modelsLoading ? <><Loader2 size={12} className="spin" /> Loading models…</> : liveModels.length ? 'Models · live from provider' : 'Models · saved'}
                        </span>
                        <button type="button" className="switcher-refresh" onClick={() => void loadModels(true)} disabled={modelsLoading} title="Refresh models" aria-label="Refresh models"><RefreshCw size={12} /></button>
                      </div>
                      {modelsError && <div className="switcher-error">{modelsError}</div>}
                      <input className="switcher-search" value={modelQuery} onChange={(event) => setModelQuery(event.target.value)} placeholder="Find a model" aria-label="Find a model" />
                      <div className="model-options composer-model-options">
                        {filteredModels.map((model) => (
                          <button
                            key={model}
                            type="button"
                            className={`model-option ${modelDraft === model ? 'active' : ''}`}
                            onClick={() => void switchAgent(activeProvider, model)}
                            title={`Use ${model}`}
                          >
                            <span className="model-option-copy"><ModelLogo provider={current?.id || activeProvider} model={model} accent={current?.accent} size={13} /> {model}</span>
                            {isFreeModel(model) && <em className="free-badge">FREE</em>}
                            {modelPolicy?.pinnedModels.includes(model) && <em className="pin-badge">PIN</em>}
                          </button>
                        ))}
                        {!modelsLoading && filteredModels.length === 0 && <div className="switcher-empty">No models found.</div>}
                      </div>
                      <div className="switcher-model">
                        <input value={modelDraft} onChange={(event) => setModelDraft(event.target.value)} placeholder="Custom model" aria-label="Custom model" />
                        <button type="button" className="btn btn-primary btn-tiny" disabled={!modelDraft.trim()} onClick={() => void switchAgent(activeProvider, modelDraft.trim())}>Apply</button>
                      </div>
                      <div className="switcher-note">Click a model to use it for the next message.</div>
                    </>
                  ) : (
                    <>
                      <div className="switcher-head">Providers</div>
                      <div className="switcher-list">
                        {agents.map((agent) => (
                          <button
                            key={agent.id}
                            type="button"
                            className={`switcher-item ${agent.id === activeProvider ? 'active' : ''}`}
                            onClick={() => void switchAgent(agent.id)}
                          >
                            <span className="switcher-logo"><ModelLogo provider={agent.id} model={agent.model} accent={agent.accent} size={14} /></span>
                            <span className="switcher-copy"><strong>{agent.name}</strong><small>{agent.model || 'Default model'}</small></span>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>,
                document.body,
              )}
            </div>
            <button type="button" className="composer-attach" onClick={() => fileInput.current?.click()} disabled={uploading} title="Attach files" aria-label="Attach files"><Paperclip size={16} /></button>
            <button type="button" className="composer-attach" onClick={() => folderInput.current?.click()} disabled={uploading} title="Attach folder" aria-label="Attach folder"><FolderUp size={16} /></button>
            <input ref={fileInput} type="file" multiple hidden onChange={(event) => { void addFiles(event.target.files, false); event.target.value = ''; }} />
            <input ref={folderInput} type="file" multiple hidden onChange={(event) => { void addFiles(event.target.files, true); event.target.value = ''; }} />
          </div>
          <span className="composer-hint" aria-live="polite">
            {uploading ? 'Uploading files…' : <><kbd>Enter</kbd> to {running ? 'queue' : 'send'} · <kbd>Shift+Enter</kbd> for a new line</>}
          </span>
          <div className="composer-send-wrap">
            {running ? (
              <button type="button" className="send-btn stop" onClick={onStop} aria-label="Stop agent"><Square size={14} fill="currentColor" /><span>Stop</span></button>
            ) : (
              <button type="button" className="send-btn" onClick={submit} disabled={(!value.trim() && attachments.length === 0) || uploading} aria-label="Send message">
                <ArrowUp size={16} />
                <span>Send</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
