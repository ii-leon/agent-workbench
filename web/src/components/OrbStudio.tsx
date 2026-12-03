import { useCallback, useEffect, useRef, useState, type CSSProperties, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CloudSun,
  Clock3,
  FileCode2,
  FolderTree,
  Globe2,
  MapPin,
  Minus,
  MessageSquare,
  Moon,
  Search,
  Send,
  ShieldAlert,
  Sparkles,
  Square,
  Wind,
  X,
  type LucideIcon,
} from 'lucide-react';
import AgentMascot, { type OrbLook, type OrbMood } from './AgentMascot';
import ApprovalCard from './ApprovalCard';
import QuestionCard from './QuestionCard';
import StudioBrowser from './StudioBrowser';
import { StudioVoiceControl } from './StudioVoiceControl';
import StudioFiles from './StudioFiles';
import type { ApprovalDecision, StoredMessage } from '../types';

export type StudioTab = 'orb' | 'browser' | 'files' | 'search' | 'weather';
export type StudioCommandAction = 'open' | 'minimize' | 'maximize' | 'restore' | 'move' | 'close' | 'show-orb';
export interface StudioCommand {
  id: string;
  action: StudioCommandAction;
  target?: StudioTab;
  x?: number;
  y?: number;
}

type WindowTab = Exclude<StudioTab, 'orb'>;
type StudioApproval = NonNullable<StoredMessage['approval']>;
type StudioQuestion = NonNullable<StoredMessage['question']>;
type WindowState = {
  id: WindowTab;
  x: number;
  y: number;
  z: number;
  minimized: boolean;
  maximized: boolean;
};
type SpeechEntry = { id: number; text: string };

export interface OrbStudioProps {
  open: boolean;
  tab: StudioTab;
  onTab: (tab: StudioTab) => void;
  onClose: () => void;
  mood: OrbMood;
  speech: string;
  canSend: boolean;
  files: string[];
  onSend: (text: string) => void;
  onToast: (message: string) => void;
  question: StudioQuestion | null;
  approval: StudioApproval | null;
  pendingVoiceCommand: string;
  command: StudioCommand | null;
  onAnswer: (questionId: string, answers: import('../types').QuestionAnswers) => void;
  onDecide: (approvalId: string, decision: ApprovalDecision) => void;
  onVoiceCommand: (text: string) => void;
  onApproveVoice: () => void;
  onRejectVoice: () => void;
}

const WINDOW_TABS: WindowTab[] = ['browser', 'files', 'search', 'weather'];
const ALL_TABS: StudioTab[] = ['orb', ...WINDOW_TABS];

const TAB_META: Record<StudioTab, { label: string; icon: LucideIcon }> = {
  orb: { label: 'Orb', icon: Sparkles },
  browser: { label: 'Browser', icon: Globe2 },
  files: { label: 'Files', icon: FolderTree },
  search: { label: 'Search', icon: Search },
  weather: { label: 'Weather', icon: CloudSun },
};

const WINDOW_POSITIONS: Record<WindowTab, [number, number]> = {
  browser: [24, 30],
  files: [320, 52],
  search: [700, 70],
  weather: [1010, 34],
};

const AMBIENT_STATES: Array<{ mood: OrbMood; look: OrbLook }> = [
  { mood: 'idle', look: 'center' },
  { mood: 'blink', look: 'center' },
  { mood: 'think', look: 'up' },
  { mood: 'look-left', look: 'left' },
  { mood: 'wink', look: 'center' },
  { mood: 'look-right', look: 'right' },
  { mood: 'sleep', look: 'down' },
  { mood: 'play', look: 'center' },
];

function initialWindows(): WindowState[] {
  return WINDOW_TABS.map((id, index) => ({
    id,
    x: WINDOW_POSITIONS[id][0],
    y: WINDOW_POSITIONS[id][1],
    z: index + 1,
    minimized: true,
    maximized: false,
  }));
}

function sanitizeSpeech(value: string): string {
  return value.replace(/\s+/g, ' ').trim().slice(0, 320);
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function isWindowTab(value: StudioTab | undefined): value is WindowTab {
  return value !== undefined && value !== 'orb';
}

function detectLook(value: string): OrbLook | null {
  const text = value.toLowerCase();
  if (/right|يمين/i.test(text)) return 'right';
  if (/left|يسار/i.test(text)) return 'left';
  if (/up|أعلى|فوق/i.test(text)) return 'up';
  if (/down|أسفل|تحت/i.test(text)) return 'down';
  return null;
}

export function OrbStudio({
  open,
  tab,
  onTab,
  onClose,
  mood,
  speech,
  canSend,
  files,
  onSend,
  onToast,
  question,
  approval,
  pendingVoiceCommand,
  command,
  onAnswer,
  onDecide,
  onVoiceCommand,
  onApproveVoice,
  onRejectVoice,
}: OrbStudioProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const zRef = useRef(WINDOW_TABS.length + 1);
  const dragRef = useRef<{ id: WindowTab; pointerId: number; startX: number; startY: number; originX: number; originY: number } | null>(null);
  const entryIdRef = useRef(0);
  const lastCommandIdRef = useRef('');

  const [activeTab, setActiveTab] = useState<StudioTab>('orb');
  const [windows, setWindows] = useState<WindowState[]>(initialWindows);
  const [railOpen, setRailOpen] = useState(true);
  const [voiceActive, setVoiceActive] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);
  const [draft, setDraft] = useState('');
  const [selectedFile, setSelectedFile] = useState('');
  const [speechEntries, setSpeechEntries] = useState<SpeechEntry[]>([]);
  const [ambientIndex, setAmbientIndex] = useState(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [clock, setClock] = useState(() => new Date());

  const openWindow = useCallback((id: WindowTab) => {
    const z = ++zRef.current;
    setWindows((current) => current.map((window) => (window.id === id ? { ...window, minimized: false, z } : window)));
    setActiveTab(id);
    onTab(id);
  }, [onTab]);

  const bringToFront = useCallback((id: WindowTab) => {
    const z = ++zRef.current;
    setWindows((current) => current.map((window) => (window.id === id ? { ...window, z } : window)));
  }, []);

  const addLiveSpeech = useCallback((text: string) => {
    const clean = sanitizeSpeech(text);
    if (!clean) return;
    setSpeechEntries((current) => [...current, { id: ++entryIdRef.current, text: clean }].slice(-32));
  }, []);

  const handleTranscript = useCallback((text: string) => {
    const clean = sanitizeSpeech(text);
    if (!clean) return;
    addLiveSpeech(`You said: ${clean}`);
    onVoiceCommand(clean);
  }, [addLiveSpeech, onVoiceCommand]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setClock(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setInterval(() => setAmbientIndex((value) => (value + 1) % AMBIENT_STATES.length), 2600);
    return () => window.clearInterval(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const text = sanitizeSpeech(speech);
    if (!text) return;
    setSpeechEntries((current) => {
      if (current[current.length - 1]?.text === text) return current;
      return [...current, { id: ++entryIdRef.current, text }].slice(-32);
    });
  }, [open, speech]);

  useEffect(() => {
    if (!open) return;
    if (tab === 'orb') {
      setActiveTab('orb');
      return;
    }
    openWindow(tab);
  }, [open, tab, openWindow]);

  useEffect(() => {
    if (!open) return;
    const node = rootRef.current;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
        return;
      }
      if (event.key !== 'Tab' || !node) return;
      const focusable = Array.from(node.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])')).filter((element) => element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const visibleFiles = files;

  const ambient = AMBIENT_STATES[ambientIndex];
  const speechText = sanitizeSpeech(speech);
  const laughing = /haha|hehe|lol|laugh|ضحك|ههه/i.test(speechText);
  const stageMood: OrbMood = voiceActive ? 'talk' : laughing ? 'happy' : mood === 'idle' ? ambient.mood : mood;
  const stageLook: OrbLook = voiceActive ? 'center' : detectLook(speechText) ?? (mood === 'idle' ? ambient.look : 'center');
  const searchTerm = searchQuery.trim().toLowerCase();
  const searchResults = (searchTerm ? visibleFiles.filter((file) => file.toLowerCase().includes(searchTerm)) : visibleFiles).slice(0, 60);
  const hour = clock.getHours();
  const isDay = hour >= 6 && hour < 18;
  const WeatherIcon = isDay ? CloudSun : Moon;
  const timeLabel = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' }).format(clock);
  const dateLabel = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' }).format(clock);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !canSend) return;
    onSend(text);
    setDraft('');
  };

  const submitSearch = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const query = searchQuery.trim();
    if (!query || !canSend) return;
    onSend(`Search for ${query}`);
  };

  const showOrb = () => {
    setActiveTab('orb');
    onTab('orb');
  };

  const minimizeWindow = (id: WindowTab) => {
    setWindows((current) => current.map((window) => (window.id === id ? { ...window, minimized: true, maximized: false } : window)));
  };

  const toggleMaximize = (id: WindowTab) => {
    setWindows((current) => current.map((window) => (window.id === id ? { ...window, maximized: !window.maximized } : window)));
    bringToFront(id);
  };

  const setMaximized = (id: WindowTab, maximized: boolean) => {
    setWindows((current) => current.map((window) => (window.id === id ? { ...window, maximized } : window)));
    bringToFront(id);
  };

  const moveWindow = (id: WindowTab, x: number, y: number) => {
    const bounds = bodyRef.current?.getBoundingClientRect();
    const maxX = Math.max(4, (bounds?.width ?? window.innerWidth) - 180);
    const maxY = Math.max(4, (bounds?.height ?? window.innerHeight) - 72);
    setWindows((current) => current.map((item) => (item.id === id ? { ...item, x: clamp(x, 4, maxX), y: clamp(y, 4, maxY) } : item)));
    bringToFront(id);
  };

  const closeWindow = (id: WindowTab) => {
    setWindows((current) => current.map((window) => (window.id === id ? { ...window, minimized: true, maximized: false } : window)));
    if (activeTab === id) showOrb();
  };

  const startDrag = (event: ReactPointerEvent<HTMLElement>, id: WindowTab) => {
    if ((event.target as HTMLElement).closest('button')) return;
    if (window.matchMedia?.('(max-width: 860px)').matches) return;
    const state = windows.find((window) => window.id === id);
    if (!state || state.maximized) return;
    dragRef.current = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: state.x,
      originY: state.y,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    bringToFront(id);
  };

  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const bounds = bodyRef.current?.getBoundingClientRect();
    const maxX = Math.max(4, (bounds?.width ?? window.innerWidth) - 180);
    const maxY = Math.max(4, (bounds?.height ?? window.innerHeight) - 72);
    const x = clamp(drag.originX + event.clientX - drag.startX, 4, maxX);
    const y = clamp(drag.originY + event.clientY - drag.startY, 4, maxY);
    setWindows((current) => current.map((window) => (window.id === drag.id ? { ...window, x, y } : window)));
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (dragRef.current?.pointerId === event.pointerId) dragRef.current = null;
  };

  useEffect(() => {
    if (!open || !command) return;
    const id = String(command.id);
    if (lastCommandIdRef.current === id) return;
    lastCommandIdRef.current = id;
    if (command.action === 'show-orb') {
      showOrb();
      return;
    }
    if (!isWindowTab(command.target)) return;
    if (command.action === 'open') openWindow(command.target);
    else if (command.action === 'minimize') minimizeWindow(command.target);
    else if (command.action === 'maximize') setMaximized(command.target, true);
    else if (command.action === 'restore') setMaximized(command.target, false);
    else if (command.action === 'move') {
      const x = Number.isFinite(command.x) ? Number(command.x) : 32;
      const y = Number.isFinite(command.y) ? Number(command.y) : 32;
      moveWindow(command.target, x, y);
    }
    else if (command.action === 'close') closeWindow(command.target);
  }, [open, command, openWindow, showOrb, minimizeWindow, setMaximized, moveWindow, closeWindow]);

  if (!open) return null;

  const renderWindow = (id: WindowTab) => {
    if (id === 'files') {
      return <StudioFiles selectedFile={selectedFile} onSelectFile={setSelectedFile} onToast={onToast} />;
    }

    if (id === 'browser') {
      return <StudioBrowser onToast={onToast} />;
    }

    if (id === 'search') {
      return (
        <div className="orb-search-app">
          <form className="orb-search-form" onSubmit={submitSearch}>
            <Search size={15} aria-hidden="true" />
            <input value={searchQuery} onChange={(event) => setSearchQuery(event.target.value)} placeholder="Search files or ask the web…" aria-label="Search" disabled={!canSend} dir="auto" />
            <button type="submit" aria-label="Ask Orb to search" disabled={!canSend || !searchQuery.trim()}><Send size={13} /></button>
          </form>
          <div className="orb-search-results">
            {searchResults.length ? searchResults.map((file) => (
              <button
                key={file}
                type="button"
                onClick={() => { setSelectedFile(file); openWindow('files'); }}
              >
                <FileCode2 size={13} />
                <span>{file}</span>
              </button>
            )) : <p className="orb-search-empty">No matching files. Ask Orb to search the web.</p>}
          </div>
          <button type="button" className="orb-search-action" onClick={() => onSend(searchQuery.trim() ? `Search the web for ${searchQuery.trim()}` : 'Search the web for Orb Studio ideas')} disabled={!canSend}>
            <Globe2 size={13} /> Ask Orb to search the web
          </button>
        </div>
      );
    }

    return (
      <div className="orb-weather-app">
        <div className="orb-weather-hero">
          <WeatherIcon size={46} aria-hidden="true" />
          <strong>{isDay ? 'Daylight' : 'Nightfall'}</strong>
          <span>{dateLabel} · {timeLabel}</span>
        </div>
        <div className="orb-weather-grid">
          <div className="orb-weather-cell"><span><Clock3 size={11} /> Local time</span><strong>{timeLabel}</strong></div>
          <div className="orb-weather-cell"><span><MapPin size={11} /> Location</span><strong>This device</strong></div>
          <div className="orb-weather-cell"><span><Wind size={11} /> Sky</span><strong>{isDay ? 'Clear view' : 'After dark'}</strong></div>
          <div className="orb-weather-cell"><span><CloudSun size={11} /> Mode</span><strong>{isDay ? 'Day' : 'Night'}</strong></div>
        </div>
        <p className="orb-weather-note">Live conditions need a connected weather source. Ask Orb and it will bring the forecast here.</p>
        <button type="button" className="orb-weather-action" onClick={() => onSend('What is the live weather right now?')} disabled={!canSend}>
          <CloudSun size={13} /> Ask Orb for live weather
        </button>
      </div>
    );
  };

  return (
    <div className="orb-studio" role="dialog" aria-modal="true" aria-label="Orb Studio" ref={rootRef}>
      <button type="button" className="orb-studio-backdrop" onClick={onClose} aria-label="Close Orb Studio" />
      <div className="orb-studio-window" data-active-tab={activeTab}>
        <aside className={`orb-studio-rail${railOpen ? '' : ' is-collapsed'}`} aria-label="Orb Studio panel">
          <div className="orb-studio-rail-head">
            <button
              type="button"
              className="orb-studio-rail-toggle"
              onClick={() => setRailOpen((value) => !value)}
              aria-label={railOpen ? 'Collapse panel' : 'Expand panel'}
              title={railOpen ? 'Collapse panel' : 'Expand panel'}
            >
              {railOpen ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
            </button>
            <button type="button" className="orb-studio-close" onClick={onClose} aria-label="Close Orb Studio" title="Close"><X size={15} /></button>
          </div>
          {ALL_TABS.map((id) => {
            const { label, icon: Icon } = TAB_META[id];
            const minimized = id !== 'orb' && windows.find((window) => window.id === id)?.minimized;
            return (
              <button
                key={id}
                type="button"
                className={`orb-studio-rail-tab${activeTab === id ? ' active' : ''}${minimized ? ' minimized' : ''}`}
                onClick={() => (id === 'orb' ? showOrb() : openWindow(id))}
                aria-label={`Open ${label}`}
                title={label}
              >
                <Icon size={14} />
                <span>{label}</span>
              </button>
            );
          })}
          <span className="orb-studio-rail-spacer" />
          <span className="orb-studio-rail-mark"><Sparkles size={14} /><span>Orb Studio</span></span>
        </aside>

        <div className="orb-studio-body" ref={bodyRef}>
          <div className={`orb-stage${question ? ' has-question' : ''}`}>
            <button type="button" className="orb-stage-face" onClick={() => { showOrb(); onToast('Orb is listening.'); }} aria-label="Focus Orb">
              <AgentMascot size={question ? 108 : 176} mood={stageMood} look={stageLook} track={false} />
            </button>
            <div className="orb-speech-stack" role="status" aria-live="polite">
              {speechEntries.length ? speechEntries.map((entry, index) => (
                <p key={entry.id} className={`orb-stage-speech ${index === speechEntries.length - 1 ? 'is-latest' : 'is-older'}`}>{entry.text}</p>
              )) : <p className="orb-stage-speech is-older">Ask Orb anything; its words will stay here.</p>}
            </div>
            <StudioVoiceControl
              enabled={open}
              onSpeech={addLiveSpeech}
              onTranscript={handleTranscript}
              onActive={setVoiceActive}
              onToast={onToast}
            />
            {pendingVoiceCommand ? (
              <div className="orb-studio-approval">
                <div className="orb-studio-approval-head"><ShieldAlert size={14} /><strong>Voice command needs confirmation</strong></div>
                <p dir="auto">{pendingVoiceCommand}</p>
                <div className="orb-studio-approval-actions">
                  <button type="button" onClick={onRejectVoice}>Cancel</button>
                  <button type="button" className="is-primary" onClick={onApproveVoice}><Check size={13} /> Send to Orb</button>
                </div>
              </div>
            ) : null}
            {approval ? (
              <div className="orb-studio-approval"><ApprovalCard approval={approval} onDecide={(decision) => onDecide(approval.id, decision)} /></div>
            ) : null}
            {question ? (
              <div className="orb-studio-question">
                <QuestionCard key={question.id} question={question} onAnswer={onAnswer} />
              </div>
            ) : null}
          </div>

          {windows.filter((window) => !window.minimized).map((window) => {
            const { label, icon: Icon } = TAB_META[window.id];
            const style = {
              '--win-x': `${window.x}px`,
              '--win-y': `${window.y}px`,
              '--win-z': `${window.z}`,
            } as CSSProperties;
            return (
              <section
                key={window.id}
                className={`orb-app-window orb-app-window--${window.id}${window.maximized ? ' maximized' : ''}`}
                style={style}
                onPointerDown={() => bringToFront(window.id)}
              >
                <header
                  className="orb-app-window-bar"
                  onPointerDown={(event) => startDrag(event, window.id)}
                  onPointerMove={moveDrag}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                >
                  <div className="orb-app-window-title">
                    <span className="orb-app-window-dots"><i /><i /><i /></span>
                    <Icon size={13} />
                    <span>{label}</span>
                  </div>
                  <div className="orb-app-window-actions" onPointerDown={(event) => event.stopPropagation()}>
                    <button type="button" onClick={() => minimizeWindow(window.id)} aria-label={`Minimize ${label}`} title="Minimize"><Minus size={12} /></button>
                    <button type="button" onClick={() => toggleMaximize(window.id)} aria-label={`Maximize ${label}`} title="Maximize"><Square size={11} /></button>
                    <button type="button" onClick={() => closeWindow(window.id)} aria-label={`Close ${label}`} title="Close"><X size={12} /></button>
                  </div>
                </header>
                <div className="orb-app-window-body">{renderWindow(window.id)}</div>
              </section>
            );
          })}
        </div>

        {chatOpen ? (
          <form className="orb-chat" onSubmit={submit}>
            <MessageSquare size={15} aria-hidden="true" />
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              placeholder={canSend ? 'Tell Orb what to do…' : 'Start a conversation to talk to Orb…'}
              aria-label="Message Orb"
              disabled={!canSend}
              dir="auto"
            />
            <button type="submit" disabled={!canSend || !draft.trim()} aria-label="Send message"><Send size={14} /></button>
            <button type="button" onClick={() => setChatOpen(false)} aria-label="Hide chat"><X size={14} /></button>
          </form>
        ) : null}
        <button
          type="button"
          className="orb-chat-toggle"
          onClick={() => setChatOpen((value) => !value)}
          aria-label={chatOpen ? 'Hide chat' : 'Show chat'}
          title={chatOpen ? 'Hide chat' : 'Show chat'}
        >
          <MessageSquare size={13} />
        </button>
      </div>
    </div>
  );
}

export default OrbStudio;
