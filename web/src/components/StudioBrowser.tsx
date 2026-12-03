import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type WheelEvent as ReactWheelEvent } from 'react';
import { ArrowLeft, ArrowRight, Copy, ExternalLink, Globe2, Lock, MousePointer2, Plus, RefreshCw, Unlock, X } from 'lucide-react';
import { api } from '../api';
import type { BrowserFrame } from '../types';

interface StudioBrowserProps {
  onToast?: (message: string) => void;
}

function mouseButton(event: ReactMouseEvent): string {
  if (event.button === 2) return 'right';
  if (event.button === 1) return 'middle';
  return 'left';
}

function modifierMask(event: ReactKeyboardEvent | ReactMouseEvent | ReactWheelEvent): number {
  return (event.altKey ? 1 : 0) | (event.ctrlKey ? 2 : 0) | (event.metaKey ? 4 : 0) | (event.shiftKey ? 8 : 0);
}

export default function StudioBrowser({ onToast }: StudioBrowserProps) {
  const [frames, setFrames] = useState<Record<string, BrowserFrame>>({});
  const [selectedTabId, setSelectedTabId] = useState('');
  const [address, setAddress] = useState('');
  const [viewport, setViewport] = useState('desktop');
  const [actionBusy, setActionBusy] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const imageRef = useRef<HTMLImageElement>(null);
  const addressFocused = useRef(false);

  const tabFrames = Object.values(frames);
  const frame = (selectedTabId ? frames[selectedTabId] : undefined)
    || tabFrames.find((item) => item.active)
    || tabFrames[0]
    || null;

  useEffect(() => {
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
          if (next.type === 'meta') return { ...previous, [tabId]: { ...next, data: previous[tabId]?.data } };
          return { ...previous, [tabId]: next };
        });
      } catch {}
    };
    return () => source.close();
  }, []);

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

  const locked = frame?.control === 'agent';
  const canInteract = interactive && !locked;

  const quickAction = async (action: string, value?: string) => {
    if (actionBusy) return;
    setActionBusy(true);
    try {
      await api.browserAction(action, value);
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error));
    } finally {
      setActionBusy(false);
    }
  };

  const sendInput = (payload: Record<string, unknown>) => {
    void api.browserInput({ tabId: selectedTabId || frame?.tabId, ...payload }).catch(() => undefined);
  };

  const focusTab = (tabId: string) => {
    setSelectedTabId(tabId);
    void api.browserFocus(tabId).catch(() => undefined);
  };

  const lockTab = (tabId: string, lockedTab: boolean) => {
    setFrames((previous) => previous[tabId]
      ? { ...previous, [tabId]: { ...previous[tabId], locked: lockedTab } }
      : previous);
    void api.browserLockTab(tabId, lockedTab).catch(() => undefined);
  };

  const closeTab = (tabId: string) => {
    void api.browserCloseTab(tabId).catch((error) => onToast?.(error instanceof Error ? error.message : String(error)));
  };

  const openAddress = async () => {
    if (!address.trim()) return;
    setActionBusy(true);
    try {
      await api.browserOpenUrl(address.trim());
      onToast?.('Opened a new browser tab.');
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error));
    } finally {
      setActionBusy(false);
    }
  };

  const openBlank = async () => {
    setActionBusy(true);
    try {
      await api.browserOpenUrl('');
      onToast?.('Opened a new tab.');
    } catch (error) {
      onToast?.(error instanceof Error ? error.message : String(error));
    } finally {
      setActionBusy(false);
    }
  };

  const copyAddress = async () => {
    if (!frame?.url) return;
    try {
      await navigator.clipboard.writeText(frame.url);
      onToast?.('Page URL copied.');
    } catch {
      onToast?.('Unable to copy the page URL.');
    }
  };

  const point = (event: ReactMouseEvent | ReactWheelEvent) => {
    const image = imageRef.current;
    if (!image || !frame) return null;
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      x: Math.round(((event.clientX - rect.left) / rect.width) * frame.width),
      y: Math.round(((event.clientY - rect.top) / rect.height) * frame.height),
    };
  };

  const handleMouseDown = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    event.currentTarget.focus();
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'mousePressed', ...position, button: mouseButton(event), buttons: event.buttons || 1, modifiers: modifierMask(event) });
  };

  const handleMouseUp = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'mouseReleased', ...position, button: mouseButton(event), buttons: 0, modifiers: modifierMask(event) });
  };

  const handleMouseMove = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'mouseMoved', ...position, button: 'none', buttons: event.buttons, modifiers: modifierMask(event) });
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    const position = point(event);
    if (!position) return;
    sendInput({ type: 'wheel', ...position, deltaX: event.deltaX, deltaY: event.deltaY, modifiers: modifierMask(event) });
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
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

  const handleKeyUp = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!canInteract) return;
    event.preventDefault();
    sendInput({ type: 'keyUp', key: event.key, code: event.code, keyCode: event.keyCode, modifiers: modifierMask(event) });
  };

  return (
    <div className="studio-browser">
      <div className="studio-browser-bar">
        <div className="studio-browser-nav">
          <button type="button" disabled={actionBusy} onClick={() => void quickAction('back')} title="Back" aria-label="Back"><ArrowLeft size={14} /></button>
          <button type="button" disabled={actionBusy} onClick={() => void quickAction('forward')} title="Forward" aria-label="Forward"><ArrowRight size={14} /></button>
          <button type="button" disabled={actionBusy} onClick={() => void quickAction('reload')} title="Reload" aria-label="Reload"><RefreshCw size={13} /></button>
        </div>
        <div className="studio-browser-address">
          <span className="studio-browser-live" />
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
        <div className="studio-browser-nav">
          <button type="button" disabled={actionBusy} onClick={() => void openBlank()} title="New tab" aria-label="New tab"><Plus size={14} /></button>
          <button type="button" disabled={!frame?.url} onClick={() => void copyAddress()} title="Copy URL" aria-label="Copy URL"><Copy size={13} /></button>
          <button type="button" disabled={!frame?.url} onClick={() => window.open(frame!.url, '_blank', 'noopener,noreferrer')} title="Open in new window" aria-label="Open in new window"><ExternalLink size={13} /></button>
        </div>
      </div>

      <div className="studio-browser-meta">
        <span><span className="studio-browser-live" /> {frame ? `${frame.width}×${frame.height}` : 'No frame'}</span>
        <span>{tabFrames.length}/8 tabs</span>
        <select value={viewport} aria-label="Browser viewport" onChange={(event) => { setViewport(event.target.value); void quickAction('viewport', event.target.value); }}>
          <option value="desktop">Desktop</option>
          <option value="mobile">Mobile</option>
          <option value="wide">Wide</option>
        </select>
      </div>

      {tabFrames.length ? (
        <div className="studio-browser-tabs" aria-label="Open agent browser tabs">
          {tabFrames.map((item) => (
            <div key={item.tabId} className={`studio-browser-tab${item.tabId === frame?.tabId ? ' active' : ''}${item.active ? ' agent-active' : ''}${item.locked ? ' locked' : ''}`}>
              <button type="button" onClick={() => focusTab(item.tabId)} title={item.url || item.title || item.tabId}>
                <span className="studio-browser-thumb">
                  {item.data ? <img src={`data:image/jpeg;base64,${item.data}`} alt="" draggable={false} /> : <Globe2 size={13} />}
                </span>
                <span dir="auto">{item.title || item.url || 'Tab'}</span>
              </button>
              <div>
                <button type="button" onClick={(event) => { event.stopPropagation(); lockTab(item.tabId, !item.locked); }} aria-label={item.locked ? 'Unlock tab' : 'Lock tab'} title={item.locked ? 'Unlock tab' : 'Lock tab'}>
                  {item.locked ? <Lock size={12} /> : <Unlock size={12} />}
                </button>
                <button type="button" onClick={(event) => { event.stopPropagation(); closeTab(item.tabId); }} disabled={tabFrames.length <= 1} aria-label="Close tab" title="Close tab"><X size={12} /></button>
              </div>
            </div>
          ))}
        </div>
      ) : null}

      <div className="studio-browser-stage">
        {!frame?.data ? (
          <div className="studio-browser-empty">
            <MousePointer2 size={28} />
            <strong>No browser tab yet</strong>
            <span>Ask Orb to open a site, or enter a URL above.</span>
          </div>
        ) : (
          <div
            className={`studio-browser-viewport${canInteract ? ' interactive' : ''}`}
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
            {locked ? <div className="studio-browser-overlay"><Lock size={14} /> Agent is controlling this page</div> : null}
            <button type="button" className={`studio-browser-control${interactive ? ' active' : ''}`} onClick={() => setInteractive((value) => !value)}>
              {interactive ? <><Unlock size={13} /> Release control</> : <><MousePointer2 size={13} /> Take control</>}
            </button>
          </div>
        )}
      </div>

      <div className="studio-browser-foot">
        <span dir="auto">{frame?.title || 'Waiting for a page'}</span>
        <span className={`studio-browser-state${locked ? ' agent' : interactive ? ' user' : ''}`}>
          {locked ? 'Agent control' : interactive ? 'You control' : 'Read only'}
        </span>
      </div>
    </div>
  );
}
