import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type WheelEvent } from 'react';
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Eye, Globe2, Lock, MonitorPlay, MousePointer2, Plus, RefreshCw, Unlock, X } from 'lucide-react';
import { api } from '../api';
import type { BrowserFrame, ProjectGateway, ToastTone } from '../types';

export type PreviewMode = 'static' | 'port' | 'browser';

interface PreviewPanelProps {
  projectId: string;
  open: boolean;
  onClose: () => void;
  files: string[];
  scripts: string[];
  mode: PreviewMode;
  onMode: (mode: PreviewMode) => void;
  gateway: ProjectGateway | null;
  onGatewayVisibility: (visibility: 'private' | 'public') => void;
  file: string;
  onFile: (file: string) => void;
  onRefreshFiles: () => void;
  browserInteractive: boolean;
  onTakeControl: () => void;
  onReleaseControl: () => void;
  onToast?: (message: string, tone?: ToastTone) => void;
}

function encodePath(value: string): string {
  return value.split('/').map(encodeURIComponent).join('/');
}

function mouseButton(event: MouseEvent): string {
  if (event.button === 2) return 'right';
  if (event.button === 1) return 'middle';
  return 'left';
}

function modifierMask(event: KeyboardEvent | MouseEvent | WheelEvent): number {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

export default function PreviewPanel({
  open,
  onClose,
  files,
  scripts,
  mode,
  onMode,
  gateway,
  onGatewayVisibility,
  file,
  onFile,
  onRefreshFiles,
  browserInteractive,
  onTakeControl,
  onReleaseControl,
  onToast,
}: PreviewPanelProps) {
  const [nonce, setNonce] = useState(0);
  const [frames, setFrames] = useState<Record<string, BrowserFrame>>({});
  const [selectedTabId, setSelectedTabId] = useState('');
  const [address, setAddress] = useState('');
  const [viewport, setViewport] = useState('desktop');
  const [actionBusy, setActionBusy] = useState(false);
  const imageRef = useRef<HTMLImageElement>(null);
  const addressFocused = useRef(false);

  const tabFrames = Object.values(frames);
  const frame = (selectedTabId ? frames[selectedTabId] : undefined)
    || tabFrames.find((item) => item.active)
    || tabFrames[0]
    || null;

  useEffect(() => {
    if (open) setNonce((value) => value + 1);
  }, [open, gateway?.port, gateway?.mode, mode, file]);

  useEffect(() => {
    if (!open || mode !== 'browser') return;
    const source = new EventSource('/api/browser/stream');
    source.onmessage = (event) => {
      try {
        const incoming = JSON.parse(event.data) as BrowserFrame;
        const tabId = incoming.tabId || 'main';
        const next = { ...incoming, tabId };
        setFrames((previous) => {
          if (next.closed) {
            const copy = { ...previous };
            delete copy[tabId];
            return copy;
          }
          if (next.type === 'meta') {
            return { ...previous, [tabId]: { ...next, data: previous[tabId]?.data } };
          }
          return { ...previous, [tabId]: next };
        });
      } catch {}
    };
    return () => source.close();
  }, [open, mode]);

  useEffect(() => {
    if (!tabFrames.length) {
      if (selectedTabId) setSelectedTabId('');
      return;
    }
    if (!selectedTabId || !frames[selectedTabId]) {
      setSelectedTabId(tabFrames.find((item) => item.active)?.tabId || tabFrames[0].tabId);
    }
  }, [frames, selectedTabId]);

  useEffect(() => {
    if (frame?.url && !addressFocused.current) setAddress(frame.url);
  }, [frame?.url]);

  const source = gateway
    ? mode === 'static'
      ? `${gateway.url}?file=${encodeURIComponent(encodePath(file || 'index.html'))}`
      : gateway.url
    : '';
  const framedSource = source ? `${source}${source.includes('?') ? '&' : '?'}v=${nonce}` : '';
  const canShow = Boolean(gateway && (mode === 'static' || gateway.mode === 'proxy'));
  const locked = frame?.control === 'agent';
  const canInteract = browserInteractive && !locked;

  const reload = () => {
    if (mode === 'static') onRefreshFiles();
    setNonce((value) => value + 1);
  };

  const sendInput = (payload: Record<string, unknown>) => {
    void api.browserInput({ tabId: selectedTabId || frame?.tabId, ...payload }).catch(() => undefined);
  };

  const focusTab = (tabId: string) => {
    setSelectedTabId(tabId);
    void api.browserFocus(tabId).catch(() => undefined);
  };

  const lockTab = (tabId: string, locked: boolean) => {
    setFrames((previous) => previous[tabId]
      ? { ...previous, [tabId]: { ...previous[tabId], locked } }
      : previous);
    void api.browserLockTab(tabId, locked).catch(() => undefined);
  };

  const closeTab = (tabId: string) => {
    void api.browserCloseTab(tabId).catch((error) => onToast?.(error instanceof Error ? error.message : String(error)));
  };

  const quickAction = async (action: string, value?: string) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await api.browserAction(action, value);
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const openAddress = async () => {
    if (!address.trim()) return;
    setActionBusy(true);
    try {
      await api.browserOpenUrl(address.trim());
      onToast?.('Opened a new browser tab.', 'success');
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const openBlank = async () => {
    setActionBusy(true);
    try {
      await api.browserOpenUrl('');
      onToast?.('Opened a new tab.', 'success');
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setActionBusy(false);
    }
  };

  const copyAddress = async () => {
    if (!frame?.url) return;
    try {
      await navigator.clipboard.writeText(frame.url);
      onToast?.('Page URL copied.', 'success');
    } catch {
      onToast?.('Unable to copy the page URL.', 'error');
    }
  };

  const copyGatewayUrl = async () => {
    if (!gateway?.url) return;
    try {
      await navigator.clipboard.writeText(gateway.url);
      onToast?.('Gateway link copied.', 'success');
    } catch {
      onToast?.('Unable to copy the gateway link.', 'error');
    }
  };

  const point = (event: MouseEvent | WheelEvent) => {
    const image = imageRef.current;
    if (!image || !frame) return null;
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.round(((event.clientX - rect.left) / rect.width) * frame.width),
      y: Math.round(((event.clientY - rect.top) / rect.height) * frame.height),
    };
  };

  const handleMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    event.currentTarget.focus();
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'mousePressed', ...position, button: mouseButton(event), buttons: event.buttons || 1, modifiers: modifierMask(event) });
  };

  const handleMouseUp = (event: MouseEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'mouseReleased', ...position, button: mouseButton(event), buttons: 0, modifiers: modifierMask(event) });
  };

  const handleMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'mouseMoved', ...position, button: 'none', buttons: event.buttons, modifiers: modifierMask(event) });
  };

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'wheel', ...position, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: modifierMask(event) });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
    sendInput({
      type: 'keyDown',
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      text: printable ? event.key : '',
      modifiers: modifierMask(event),
    });
  };

  const handleKeyUp = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    sendInput({ type: 'keyUp', key: event.key, code: event.code, keyCode: event.keyCode, modifiers: modifierMask(event) });
  };

  return (
    <>
      {open && <div className="scrim preview-scrim" onClick={onClose} />}
      <section className={`preview-panel ${open ? 'open' : ''}`} aria-label="Live preview" aria-busy={actionBusy}>
        <div className="preview-head">
          <div className="preview-heading">
            <div className="preview-title"><Eye size={17} /> Live preview</div>
            <span className="preview-subtitle" dir="auto">{mode === 'browser' ? 'Agent browser · real session' : 'Dedicated project gateway'}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close preview"><X size={18} /></button>
        </div>

        <div className="preview-tabs">
          <button type="button" className={mode === 'browser' ? 'active' : ''} onClick={() => onMode('browser')}>
            <MousePointer2 size={14} /> Agent browser
          </button>
          <button type="button" className={mode === 'static' ? 'active' : ''} onClick={() => onMode('static')}>
            <MonitorPlay size={14} /> Files
          </button>
          <button type="button" className={mode === 'port' ? 'active' : ''} onClick={() => onMode('port')}>
            <Globe2 size={14} /> Port
          </button>
        </div>

        {mode === 'browser' ? (
          <>
            <div className="browser-command-bar">
              <div className="browser-nav-group">
                <button type="button" className="browser-nav-btn" disabled={actionBusy} onClick={() => void quickAction('back')} title="Back" aria-label="Back"><ArrowLeft size={15} /></button>
                <button type="button" className="browser-nav-btn" disabled={actionBusy} onClick={() => void quickAction('forward')} title="Forward" aria-label="Forward"><ArrowRight size={15} /></button>
                <button type="button" className="browser-nav-btn" disabled={actionBusy} onClick={() => void quickAction('reload')} title="Reload" aria-label="Reload"><RefreshCw size={14} /></button>
              </div>
              <div className="browser-address">
                <span className="live-dot" />
                <input
                  value={address}
                  dir="auto"
                  placeholder="Enter a URL and press Enter"
                  aria-label="Browser address"
                  onFocus={() => { addressFocused.current = true; }}
                  onBlur={() => { addressFocused.current = false; }}
                  onChange={(event) => setAddress(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') void openAddress(); }}
                />
              </div>
              <div className="browser-nav-group">
                <button type="button" className="browser-nav-btn" disabled={actionBusy} onClick={() => void openBlank()} title="New tab" aria-label="New tab"><Plus size={15} /></button>
                <button type="button" className="browser-nav-btn" disabled={!frame?.url} onClick={() => void copyAddress()} title="Copy URL" aria-label="Copy URL"><Copy size={14} /></button>
                <button type="button" className="browser-nav-btn" disabled={!frame?.url} onClick={() => window.open(frame!.url, '_blank', 'noopener,noreferrer')} title="Open in new window" aria-label="Open in new window"><ExternalLink size={15} /></button>
              </div>
            </div>
            <div className="browser-meta-bar">
              <span className="browser-meta-item"><span className="live-dot" /> {frame ? `${frame.width}×${frame.height}` : 'No frame'}</span>
              <span className="browser-meta-item">{tabFrames.length}/8 tabs</span>
              <select
                className="browser-viewport"
                value={viewport}
                aria-label="Browser viewport"
                onChange={(event) => {
                  const next = event.target.value;
                  setViewport(next);
                  void quickAction('viewport', next);
                }}
              >
                <option value="desktop">Desktop</option>
                <option value="mobile">Mobile</option>
                <option value="wide">Wide</option>
              </select>
            </div>

            {tabFrames.length > 0 && (
              <div className="browser-tabs" aria-label="Open agent browser tabs">
                {tabFrames.map((item) => (
                  <div
                    key={item.tabId}
                    className={`browser-tab ${item.tabId === frame?.tabId ? 'active' : ''} ${item.active ? 'agent-active' : ''} ${item.locked ? 'locked' : ''}`}
                  >
                    <button
                      type="button"
                      className="browser-tab-main"
                      onClick={() => focusTab(item.tabId)}
                      title={item.url || item.title || item.tabId}
                    >
                      <span className="browser-tab-thumb">
                        {item.data ? <img src={`data:image/jpeg;base64,${item.data}`} alt="" draggable={false} /> : <Globe2 size={14} />}
                      </span>
                       <span className="browser-tab-label" dir="auto">{item.title || item.url || 'Tab'}</span>
                    </button>
                    <div className="browser-tab-actions">
                      <button
                        type="button"
                        className="browser-tab-action"
                        onClick={(event) => { event.stopPropagation(); lockTab(item.tabId, !item.locked); }}
                        aria-label={item.locked ? 'Unlock tab' : 'Lock tab'}
                        title={item.locked ? 'Unlock tab (allow agent/auto close)' : 'Lock tab (block agent/auto close)'}
                      >
                        {item.locked ? <Lock size={13} /> : <Unlock size={13} />}
                      </button>
                      <button
                        type="button"
                        className="browser-tab-action danger"
                        onClick={(event) => { event.stopPropagation(); closeTab(item.tabId); }}
                        disabled={tabFrames.length <= 1}
                        aria-label="Close tab"
                        title="Close tab"
                      >
                        <X size={13} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="preview-stage browser-stage">
              {!frame?.data ? (
                <div className="preview-empty">
                  <MousePointer2 size={26} />
                  <strong>No browser tab yet</strong>
                  <span>Ask the agent to open a site with browser-control. It will appear here live.</span>
                </div>
              ) : (
                <div
                  className={`browser-viewport ${canInteract ? 'interactive' : ''}`}
                  tabIndex={0}
                  onMouseDown={handleMouseDown}
                  onMouseUp={handleMouseUp}
                  onMouseMove={handleMouseMove}
                  onWheel={handleWheel}
                  onKeyDown={handleKeyDown}
                  onKeyUp={handleKeyUp}
                  onContextMenu={(event) => event.preventDefault()}
                >
                  <img ref={imageRef} src={`data:image/jpeg;base64,${frame.data}`} alt={frame.title || 'Agent browser'} draggable={false} />
                  {locked && (
                    <div className="browser-lock">
                      <div className="browser-lock-card"><Lock size={15} /><span>Agent is controlling this page</span></div>
                    </div>
                  )}
                  {!locked && (
                    <div className="browser-control-row">
                      <button type="button" className={`browser-control-btn ${browserInteractive ? 'active' : ''}`} onClick={browserInteractive ? onReleaseControl : onTakeControl}>
                        {browserInteractive ? <><Unlock size={14} /> Release control</> : <><MousePointer2 size={14} /> Take control</>}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="preview-foot">
              <span className="browser-title" dir="auto">{frame?.title || 'Waiting for a page'}</span>
              <span className={`browser-control-pill ${locked ? 'agent' : browserInteractive ? 'user' : ''}`}>
                {locked ? 'Agent control' : browserInteractive ? 'You control' : 'Read only'}
              </span>
            </div>
          </>
        ) : (
          <>
            <div className="preview-toolbar">
              {mode === 'static' ? (
                <>
                  <select value={file} onChange={(event) => onFile(event.target.value)} aria-label="Preview file">
                    {files.length === 0 && <option value="">No HTML files found</option>}
                    {files.map((item) => <option key={item} value={item}>{item}</option>)}
                  </select>
                  <span className="port-label">:{gateway?.port ?? '—'}</span>
                </>
              ) : (
                <span className="port-label">
                  {gateway?.upstreamPort ? `localhost:${gateway.upstreamPort} → :${gateway.port}` : `Reserved :${gateway?.port ?? '—'}`}
                </span>
              )}
              <select
                className="gateway-visibility"
                value={gateway?.visibility ?? 'private'}
                disabled={!gateway}
                onChange={(event) => onGatewayVisibility(event.target.value as 'private' | 'public')}
                aria-label="Gateway visibility"
                title="Gateway visibility"
              >
                <option value="private">Private</option>
                <option value="public">Public</option>
              </select>
              <button type="button" className="icon-btn" disabled={!gateway} onClick={() => void copyGatewayUrl()} aria-label="Copy gateway link" title="Copy gateway link"><Copy size={14} /></button>
              <button type="button" className="icon-btn" onClick={reload} aria-label="Reload preview" title="Reload preview"><RefreshCw size={15} /></button>
              <button type="button" className="icon-btn" disabled={!framedSource} onClick={() => window.open(framedSource, '_blank', 'noopener,noreferrer')} aria-label="Open in new tab" title="Open in new tab"><ExternalLink size={15} /></button>
            </div>

            <div className="preview-stage">
              {!gateway ? (
                <div className="preview-empty">
                  <Globe2 size={26} />
                  <strong>Preparing your private port…</strong>
                  <span>This project is getting its own isolated localhost gateway.</span>
                </div>
              ) : mode === 'static' && files.length === 0 ? (
                <div className="preview-empty">
                  <MonitorPlay size={26} />
                  <strong>Nothing to preview yet</strong>
                  <span>Ask the agent to create an HTML file. It will appear here automatically when the task finishes.</span>
                </div>
              ) : mode === 'port' && gateway.mode !== 'proxy' ? (
                <div className="preview-empty">
                  <Globe2 size={26} />
                  <strong>No dev server registered</strong>
                  <span>Ask the agent to start a local server on this project port; the gateway will detect it automatically.</span>
                </div>
              ) : !canShow ? (
                <div className="preview-empty"><Globe2 size={26} /><strong>Preview unavailable</strong></div>
              ) : (
                <iframe key={framedSource} src={framedSource} title="Workspace preview" sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-popups allow-downloads" />
              )}
            </div>

            <div className="preview-foot">
              {mode === 'static' ? (
                <span>Dedicated isolated port {gateway?.port ?? '—'} · <code>/preview/{file || 'index.html'}</code></span>
              ) : (
                <span className={`preview-status ${gateway?.mode === 'proxy' ? 'ok' : 'idle'}`}>
                  {gateway?.mode === 'proxy'
                    ? `Hardened gateway :${gateway.port} → 127.0.0.1:${gateway.upstreamPort}`
                    : `Dedicated gateway :${gateway?.port ?? '—'} · no upstream registered`}
                </span>
              )}
              {scripts.length > 0 && <span className="preview-scripts" title={scripts.join('\n')}>{scripts.length} run script{scripts.length > 1 ? 's' : ''}</span>}
            </div>
          </>
        )}
      </section>
    </>
  );
}
