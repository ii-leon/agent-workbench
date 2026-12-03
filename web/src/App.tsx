import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertCircle,
  Brain,
  CheckCircle2,
  ChevronDown,
  Eye,
  Gauge,
  FolderOpen,
  Globe2,
  Info,
  Loader2,
  Menu,
  MessageSquare,
  Settings2,
  Shield,
  Sparkles,
  X,
} from 'lucide-react';
import { api, setActiveProjectHeader } from './api';
import AdminDashboard from './components/AdminDashboard';
import { AgentMascot, type OrbMood } from './components/AgentMascot';
import AuthScreen from './components/AuthScreen';
import Composer from './components/Composer';
import MemoryPanel from './components/MemoryPanel';
import MessageItem from './components/MessageItem';
import OrbStudio, { type StudioCommand, type StudioCommandAction, type StudioTab } from './components/OrbStudio';
import ResizeHandle from './components/ResizeHandle';
import SettingsModal from './components/SettingsModal';
import Sidebar from './components/Sidebar';
import { formatCost, formatTokenCount, usageLabel, usageSummaryLabel, type AgentEvent, type ApprovalDecision, type AuthUser, type GeneratedMedia, type MessageAttachment, type Project,
 type ProjectGateway, type ProjectPreviewMode, type PublicSettings, type QuestionAnswers, type Session, type StoredMessage, type Suggestion, type ThemePreference, type ToastTone, type TokenUsage } from './types';

const MESSAGE_PAGE_SIZE = 30;

function dropEmptyAssistant(session: Session): Session {
  const last = session.messages[session.messages.length - 1];
  if (last?.role !== 'assistant' || last.content || last.reasoning) return session;
  return { ...session, messages: session.messages.slice(0, -1) };
}

const GENERIC_SUGGESTION_LABELS = new Set([
  'suggestion', 'suggestions', 'next step', 'next steps', 'quick start', 'quick starts',
  'option', 'options', 'idea', 'ideas', 'task', 'tasks', 'action', 'actions', 'more',
]);

function cleanSuggestions(items: Suggestion[]): Suggestion[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const label = item.label.trim().replace(/\s+/g, ' ');
    const text = item.text.trim().replace(/\s+/g, ' ');
    const key = text.toLowerCase();
    if (!label || !text || seen.has(key)) return false;
    if (GENERIC_SUGGESTION_LABELS.has(label.toLowerCase())) return false;
    if (/^(tell me more|explain more|continue|go on|more|summarize|summary|what next|help me|can you|could you)/.test(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 4);
}

function fallbackSuggestions(input: { mode: 'start' | 'next'; messages?: Array<{ role: 'user' | 'assistant'; content: string }>; summary?: string }): Suggestion[] {
  const context = [input.summary || '', ...(input.messages || []).map((item) => item.content)].join(' ').toLowerCase();
  if (input.mode === 'start') {
    return [
      { label: 'Map the repo', text: 'Inspect the workspace and outline the project structure.' },
      { label: 'Find quick wins', text: 'Find three high-impact improvements and propose fixes.' },
      { label: 'Review for bugs', text: 'Review recent files for likely bugs and explain the risks.' },
      { label: 'Draft a plan', text: 'Create a focused plan for the next improvement.' },
    ];
  }
  const targeted: Suggestion[] = [];
  if (/(test|tests|build|error|fail|warning)/.test(context)) {
    targeted.push({ label: 'Run checks', text: 'Run the relevant checks and report any failures.' });
  }
  if (/(ui|css|layout|button|screen|drawer|modal|responsive|style)/.test(context)) {
    targeted.push({ label: 'Polish details', text: 'Refine the UI details without changing behavior.' });
  }
  if (/(api|server|endpoint|route|request|response)/.test(context)) {
    targeted.push({ label: 'Harden API', text: 'Review the API change for edge cases and errors.' });
  }
  const defaults: Suggestion[] = [
    { label: 'Verify change', text: 'Verify the latest change and report what still needs work.' },
    { label: 'Review edges', text: 'Find edge cases in the latest change and suggest fixes.' },
    { label: 'Polish result', text: 'Improve the result while preserving current behavior.' },
    { label: 'Write summary', text: 'Summarize what changed and why in a few clear points.' },
  ];
  return [...targeted, ...defaults].filter((item, index, list) => list.findIndex((candidate) => candidate.text === item.text) === index).slice(0, 4);
}

function patchMessage(session: Session, id: string, patch: (message: StoredMessage) => StoredMessage): Session {
  let found = false;
  const messages = session.messages.map((message) => {
    if (message.id !== id) return message;
    found = true;
    return patch(message);
  });
  return found ? { ...session, messages } : session;
}

function clampWidth(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function defaultSidebarWidth(): number {
  return typeof window !== 'undefined' && window.innerWidth <= 1100 ? 232 : 260;
}

function defaultRightWidth(): number {
  return typeof window !== 'undefined' && window.innerWidth <= 1100 ? 340 : 380;
}

function maxRightWidth(): number {
  return Math.max(280, Math.min(760, Math.round((typeof window === 'undefined' ? 1440 : window.innerWidth) * 0.55)));
}

function readStoredWidth(key: string, fallback: number): number {
  if (typeof window === 'undefined') return fallback;
  const raw = Number(window.localStorage.getItem(key));
  return Number.isFinite(raw) && raw > 0 ? raw : fallback;
}

type ResolvedTheme = 'light' | 'dark' | 'midnight';

function readThemePreference(): ThemePreference {
  if (typeof window === 'undefined') return 'dark';
  const raw = window.localStorage.getItem('aw-theme');
  return raw === 'light' || raw === 'dark' || raw === 'midnight' || raw === 'system' ? raw : 'dark';
}

function resolvedTheme(theme: ThemePreference): ResolvedTheme {
  if (theme !== 'system') return theme;
  return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function applyTheme(theme: ThemePreference): void {
  const resolved = resolvedTheme(theme);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved === 'light' ? 'light' : 'dark';
  document.querySelector('meta[name="theme-color"]')?.setAttribute(
    'content',
    resolved === 'light' ? '#f2f1ee' : resolved === 'midnight' ? '#0d0b12' : '#0a0a0b',
  );
}

function orbMoodForPhase(phase: string | undefined): OrbMood {
  if (phase === 'thinking') return 'think';
  if (phase === 'writing') return 'talk';
  if (phase === 'tool' || phase === 'working') return 'play';
  if (phase === 'finalizing') return 'happy';
  return 'idle';
}

function bufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

export default function App() {
  const [user, setUser] = useState<AuthUser | null | undefined>(undefined);
  const [projects, setProjects] = useState<Project[]>([]);
  const [activeProjectId, setActiveProjectId] = useState('');
  const [workspaceReady, setWorkspaceReady] = useState(false);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<{ phase: string; message: string } | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [toast, setToastState] = useState<{ message: string; tone: ToastTone } | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsAdminPreview, setSettingsAdminPreview] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [studioOpen, setStudioOpen] = useState(false);
  const [studioTab, setStudioTab] = useState<StudioTab>('orb');
  const [studioCommand, setStudioCommand] = useState<StudioCommand | null>(null);
  const [pendingVoiceCommand, setPendingVoiceCommand] = useState('');
  const [composerOrbVisible, setComposerOrbVisible] = useState(() => {
    try { return window.localStorage.getItem('aw-composer-orb') !== 'hidden'; } catch { return true; }
  });
  const [previewMode, setPreviewMode] = useState('static');
  const [previewSetting, setPreviewSetting] = useState<ProjectPreviewMode>('auto');
  const [previewGateway, setPreviewGateway] = useState<ProjectGateway | null>(null);
  const [isDesktop, setIsDesktop] = useState(() => typeof window === 'undefined' || window.innerWidth > 860);
  const [previewFile, setPreviewFile] = useState('index.html');
  const [previewFiles, setPreviewFiles] = useState<string[]>([]);
  const [previewScripts, setPreviewScripts] = useState<string[]>([]);
  const [showLatestPrompt, setShowLatestPrompt] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [filesVersion, setFilesVersion] = useState(0);
  const [sidebarWidth, setSidebarWidth] = useState(() => clampWidth(readStoredWidth('aw-sidebar-width', defaultSidebarWidth()), 200, 420));
  const [rightWidth, setRightWidth] = useState(() => clampWidth(readStoredWidth('aw-right-width', defaultRightWidth()), 280, maxRightWidth()));
  const [theme, setTheme] = useState<ThemePreference>(readThemePreference);
  const [usageOpen, setUsageOpen] = useState(() => {
    try { return window.localStorage.getItem('aw-usage-open') === '1'; } catch { return false; }
  });

  const shellRef = useRef<HTMLDivElement>(null);
  const headerMenuRef = useRef<HTMLDivElement>(null);
  const suggestionKeyRef = useRef('');
  const activeIdRef = useRef<string | null>(null);
  const localRunRef = useRef(false);
  const previewSettingRef = useRef(previewSetting);
  const isDesktopRef = useRef(isDesktop);
  const scrollRef = useRef<HTMLDivElement>(null);
  const autoScroll = useRef(true);
  const scrollAdjustRef = useRef<{ element: HTMLDivElement; previousHeight: number } | null>(null);
  const loadingOlderRef = useRef(false);
  const lastOlderLoadRef = useRef(0);
  const streamBufferRef = useRef<{
    tokens: Map<string, string>;
    reasoning: Map<string, string>;
    frame: number | null;
  }>({ tokens: new Map(), reasoning: new Map(), frame: null });

  const openSettings = (adminPreview = false) => {
    setSettingsAdminPreview(adminPreview);
    setSettingsOpen(true);
  };

  const setToast = useCallback((message: string | null, tone: ToastTone = 'info') => {
    setToastState(message ? { message, tone } : null);
  }, []);
  const toastError = useCallback((error: unknown) => {
    setToast(error instanceof Error ? error.message : String(error), 'error');
  }, [setToast]);
  const openStudioWindow = useCallback((target: StudioTab = 'orb') => {
    setStudioCommand({
      id: `studio-ui-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      action: 'open',
      target: target === 'orb' ? undefined : target,
    });
    setStudioTab(target);
    setStudioOpen(true);
    setHeaderMenuOpen(false);
    setFilesOpen(false);
    setPreviewOpen(false);
    setMemoryOpen(false);
    setAdminOpen(false);
  }, []);

  useEffect(() => { activeIdRef.current = activeId; }, [activeId]);
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const update = () => applyTheme(theme);
    window.localStorage.setItem('aw-theme', theme);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [theme]);
  useEffect(() => {
    try { window.localStorage.setItem('aw-usage-open', usageOpen ? '1' : '0'); } catch {}
  }, [usageOpen]);
  useEffect(() => {
    if (!headerMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!headerMenuRef.current?.contains(event.target as Node)) setHeaderMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setHeaderMenuOpen(false);
    };
    const media = window.matchMedia('(min-width: 641px)');
    const closeOnDesktop = () => { if (media.matches) setHeaderMenuOpen(false); };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    media.addEventListener('change', closeOnDesktop);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      media.removeEventListener('change', closeOnDesktop);
    };
  }, [headerMenuOpen]);
  useEffect(() => {
    previewSettingRef.current = previewSetting;
  }, [previewSetting]);
  useEffect(() => {
    isDesktopRef.current = isDesktop;
  }, [isDesktop]);
  useEffect(() => {
    const openBrowserPreview = () => {
      if (isDesktopRef.current && previewSettingRef.current !== 'never') openStudioWindow('browser');
    };
    window.addEventListener('aw-open-browser-preview', openBrowserPreview);
    return () => window.removeEventListener('aw-open-browser-preview', openBrowserPreview);
  }, [openStudioWindow]);
  useEffect(() => {
    const media = window.matchMedia('(min-width: 861px)');
    const update = () => setIsDesktop(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const update = () => {
      setSidebarWidth((previous) => clampWidth(previous, 200, 420));
      setRightWidth((previous) => clampWidth(previous, 280, maxRightWidth()));
    };
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === activeId) || null,
    [sessions, activeId],
  );
  const usageSummary = activeSession?.usageSummary;
  const allProviderOptions = useMemo(
    () => [...(settings?.freeAgent ? [settings.freeAgent] : []), ...(settings?.presets || []), ...(settings?.customProviders || [])],
    [settings],
  );
  const provider = useMemo(
    () => allProviderOptions.find((item) => item.id === settings?.activeProvider),
    [allProviderOptions, settings?.activeProvider],
  );
  const composerAgents = useMemo(() => {
    const policy = settings?.modelPolicy;
    const hidden = new Set(policy?.hiddenModels || []);
    const disabled = new Set(policy?.disabledProviders || []);
    return allProviderOptions
      .filter((item) => !disabled.has(item.id))
      .map((item) => ({
        id: item.id,
        name: item.name,
        model: item.model,
        short: item.short,
        accent: item.accent,
        models: [item.model, ...item.models].filter((model) => !hidden.has(model) && !hidden.has(`${item.id}/${model}`)),
      }));
  }, [allProviderOptions, settings?.modelPolicy]);

  const suggestionInput = useMemo(() => {
    const sessionMessages = activeSession?.messages || [];
    const recent = sessionMessages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
      .slice(-6)
      .map((message) => ({
        role: message.role === 'user' ? 'user' as const : 'assistant' as const,
        content: message.content.slice(0, 240),
      }))
      .filter((message) => message.content.trim());
    const lastAssistant = [...sessionMessages].reverse().find((message) => message.role === 'assistant' && message.content.trim());
    const lastUser = [...sessionMessages].reverse().find((message) => message.role === 'user');
    return {
      mode: sessionMessages.length ? 'next' as const : 'start' as const,
      key: [
        activeProjectId,
        activeId || 'none',
        settings?.activeProvider || '',
        provider?.model || '',
        lastUser?.id || '',
        lastAssistant?.id || '',
        activeSession?.summary || '',
      ].join('|'),
      messages: recent,
      summary: activeSession?.summary,
    };
  }, [activeProjectId, activeId, settings?.activeProvider, provider?.model, activeSession?.messages, activeSession?.summary]);

  useEffect(() => {
    if (!user || !workspaceReady || running) return;
    const key = suggestionInput.key;
    if (key === suggestionKeyRef.current) return;
    suggestionKeyRef.current = key;
    let cancelled = false;
    setSuggestions([]);
    void api.suggestions({
      mode: suggestionInput.mode,
      messages: suggestionInput.messages,
      summary: suggestionInput.summary,
    }).then((result) => {
      if (cancelled) return;
      const polished = cleanSuggestions(result.suggestions || []);
      setSuggestions(polished.length >= 2 ? polished : fallbackSuggestions(suggestionInput));
    }).catch(() => {
      if (!cancelled) setSuggestions(fallbackSuggestions(suggestionInput));
    });
    return () => { cancelled = true; };
  }, [user, workspaceReady, running, suggestionInput]);

  const refreshSessions = useCallback(async () => {
    try {
      const result = await api.listSessions();
      setSessions((previous) => {
        const loaded = new Map(previous.filter((session) => session.messages.length).map((session) => [session.id, session]));
        return result.sessions.map((session) => {
          const full = loaded.get(session.id);
          return full ? { ...session, messages: full.messages, plan: full.plan, summary: full.summary } : session;
        });
      });
    } catch {
      // Keep the current list if a refresh fails.
    }
  }, []);

  const loadPreview = useCallback(async () => {
    try {
      const [info, gateway, setting] = await Promise.all([api.previewInfo(), api.projectGateway(), api.projectPreviewMode()]);
      setPreviewFiles(info.files);
      setPreviewScripts(info.scripts);
      setPreviewFile((current) => (info.files.includes(current) ? current : info.files[0] || ''));
      setPreviewGateway(gateway);
      setPreviewSetting(setting.mode);
      setPreviewMode((current) => (current === 'browser' ? current : gateway.mode === 'proxy' ? 'port' : 'static'));
    } catch {
      // Preview discovery is optional.
    }
  }, []);

  const updateGatewayVisibility = useCallback(async (visibility: 'private' | 'public') => {
    setPreviewGateway((current) => (current ? { ...current, visibility } : current));
    try {
      const info = await api.setProjectGatewayVisibility(visibility);
      setPreviewGateway(info);
      setToast(visibility === 'public' ? 'Gateway is public. Anyone with the link can open it.' : 'Gateway is private.', 'success');
    } catch (error) {
      void loadPreview();
      toastError(error);
    }
  }, [loadPreview, setToast, toastError]);

  const refreshFilesPreview = useCallback(() => {
    void loadPreview();
  }, [loadPreview]);

  const flushStream = useCallback(() => {
    const buffer = streamBufferRef.current;
    buffer.frame = null;
    if (!buffer.tokens.size && !buffer.reasoning.size) return;
    const tokens = new Map(buffer.tokens);
    const reasoning = new Map(buffer.reasoning);
    buffer.tokens.clear();
    buffer.reasoning.clear();
    setSessions((previous) => previous.map((session) => {
      let messages = session.messages;
      if (tokens.size) {
        messages = messages.map((message) => {
          const text = tokens.get(message.id);
          return text ? { ...message, content: message.content + text } : message;
        });
      }
      if (reasoning.size) {
        messages = messages.map((message) => {
          const text = reasoning.get(message.id);
          return text ? { ...message, reasoning: (message.reasoning || '') + text } : message;
        });
      }
      return messages === session.messages ? session : { ...session, messages };
    }));
  }, []);

  const queueStreamFlush = useCallback(() => {
    const buffer = streamBufferRef.current;
    if (buffer.frame !== null) return;
    buffer.frame = window.requestAnimationFrame(() => flushStream());
  }, [flushStream]);

  const handleEvent = useCallback((event: AgentEvent) => {
    const sessionId = String(event.sessionId || '');
    if (!sessionId) return;
    if (sessionId !== activeIdRef.current) {
      if (event.type === 'done') void refreshSessions();
      return;
    }

    switch (event.type) {
      case 'status':
        setStatus({ phase: String(event.phase), message: String(event.message) });
        return;
      case 'studio_window': {
        const actions: StudioCommandAction[] = ['open', 'minimize', 'maximize', 'restore', 'move', 'close', 'show-orb'];
        const tabs: StudioTab[] = ['orb', 'browser', 'files', 'search', 'weather'];
        const action = actions.includes(event.action as StudioCommandAction) ? event.action as StudioCommandAction : 'open';
        const target = tabs.includes(event.target as StudioTab) ? event.target as StudioTab : undefined;
        setStudioCommand({
          id: String(event.messageId || `${event.type}-${Date.now()}-${Math.random()}`),
          action,
          target,
          x: typeof event.x === 'number' ? event.x : undefined,
          y: typeof event.y === 'number' ? event.y : undefined,
        });
        if (target) setStudioTab(target);
        if (action === 'show-orb') setStudioTab('orb');
        setStudioOpen(true);
        setFilesOpen(false);
        setPreviewOpen(false);
        return;
      }
      case 'stream_reset': {
        const id = String(event.messageId);
        const buffer = streamBufferRef.current;
        if (buffer.frame !== null) {
          window.cancelAnimationFrame(buffer.frame);
          buffer.frame = null;
        }
        buffer.tokens.delete(id);
        buffer.reasoning.delete(id);
        setSessions((previous) => previous.map((session) => (
          session.id === sessionId ? patchMessage(session, id, (message) => ({ ...message, content: '', reasoning: '' })) : session
        )));
        return;
      }
      case 'done':
        localRunRef.current = false;
        setRunning(false);
        setStatus(null);
        if (event.ok === false) setSessions((previous) => previous.map((session) => (
          session.id === sessionId ? dropEmptyAssistant(session) : session
        )));
        void refreshSessions();
        void loadPreview();
        return;
      case 'error':
        localRunRef.current = false;
        setRunning(false);
        setStatus(null);
        setSessions((previous) => previous.map((session) => (
          session.id === sessionId ? dropEmptyAssistant(session) : session
        )));
        setToast(String(event.message), 'error');
        return;
      case 'notice':
        setToast(String(event.text), 'info');
        return;
      default:
        break;
    }

    setSessions((previous) => previous.map((session) => {
      if (session.id !== sessionId) return session;
      switch (event.type) {
        case 'turn_start':
          return {
            ...session,
            messageCount: (session.messageCount ?? session.messages.length) + 1,
            messages: [...session.messages, {
              id: String(event.messageId),
              role: 'assistant',
              content: '',
              reasoning: '',
              createdAt: Date.now(),
            }],
          };
        case 'token': {
          const id = String(event.messageId);
          const buffer = streamBufferRef.current;
          buffer.tokens.set(id, (buffer.tokens.get(id) || '') + String(event.text || ''));
          queueStreamFlush();
          return session;
        }
        case 'thinking': {
          const id = String(event.messageId);
          const buffer = streamBufferRef.current;
          buffer.reasoning.set(id, (buffer.reasoning.get(id) || '') + String(event.text || ''));
          queueStreamFlush();
          return session;
        }
        case 'turn_end':
          streamBufferRef.current.tokens.delete(String(event.messageId));
          streamBufferRef.current.reasoning.delete(String(event.messageId));
          return patchMessage(session, String(event.messageId), (message) => ({
            ...message,
            content: String(event.text || ''),
            reasoning: String(event.reasoning || '') || message.reasoning,
            ...(event.usage ? { usage: event.usage as TokenUsage } : {}),
          }));
        case 'tool_call':
          return {
            ...session,
            messageCount: (session.messageCount ?? session.messages.length) + 1,
            messages: [...session.messages, event.message as StoredMessage],
          };
        case 'tool_result':
          return patchMessage(session, String(event.messageId), (message) => ({
            ...message,
            content: String(event.content || ''),
            toolOk: Boolean(event.ok),
            durationMs: Number(event.durationMs || 0),
            diff: (event.diff as StoredMessage['diff']) || message.diff,
            image: (event.image as string | undefined) || message.image,
            imagePath: (event.imagePath as string | undefined) || message.imagePath,
            audio: (event.audio as string | undefined) || message.audio,
            video: (event.video as string | undefined) || message.video,
            videoPath: (event.videoPath as string | undefined) || message.videoPath,
          }));
        case 'approval_request': {
          const payload = event.payload as {
            risk: 'low' | 'medium' | 'high';
            description: string;
            preview: NonNullable<StoredMessage['approval']>['preview'];
          };
          return patchMessage(session, String(event.messageId), (message) => ({
            ...message,
            approval: {
              id: String(event.approvalId),
              status: 'pending',
              risk: payload.risk,
              description: payload.description,
              preview: payload.preview,
            },
          }));
        }
        case 'approval_resolved':
          return {
            ...session,
            messages: session.messages.map((message) => (
              message.approval?.id === String(event.approvalId)
                ? { ...message, approval: { ...message.approval, status: event.decision === 'reject' ? 'rejected' : 'approved' } }
                : message
            )),
          };
        case 'question_request': {
          const payload = event.payload as NonNullable<StoredMessage['question']>['payload'];
          return patchMessage(session, String(event.messageId), (message) => ({
            ...message,
            question: {
              id: String(event.questionId),
              status: 'pending',
              payload,
            },
          }));
        }
        case 'question_resolved':
          return {
            ...session,
            messages: session.messages.map((message) => (
              message.question?.id === String(event.questionId)
                ? {
                    ...message,
                    question: {
                      ...message.question,
                      status: 'answered',
                      answers: event.answers as QuestionAnswers,
                    },
                  }
                : message
            )),
          };
        case 'plan':
          return { ...session, plan: event.steps as Session['plan'] };
        case 'summary': {
          const message = event.message as StoredMessage;
          return {
            ...session,
            messageCount: (session.messageCount ?? session.messages.length) + 1,
            messages: [...session.messages, message],
            summary: message.content,
          };
        }
        default:
          return session;
      }
    }));
  }, [refreshSessions, loadPreview, queueStreamFlush, setToast, openStudioWindow]);

  const handleEventRef = useRef(handleEvent);
  useEffect(() => { handleEventRef.current = handleEvent; }, [handleEvent]);

  const loadWorkspace = useCallback(async (projectId: string) => {
    setWorkspaceReady(false);
    setActiveProjectHeader(projectId);
    window.localStorage.setItem('aw-project', projectId);
    try {
      const [sessionResult, settingsResult] = await Promise.all([api.listSessions(), api.getSettings()]);
      setSettings(settingsResult);
      void loadPreview();
      if (sessionResult.sessions.length) {
        const first = sessionResult.sessions[0];
        setSessions(sessionResult.sessions);
        setActiveId(first.id);
        try {
          const page = await api.getMessages(first.id, undefined, MESSAGE_PAGE_SIZE);
          setSessions((previous) => previous.map((session) => (
            session.id === first.id
              ? {
                  ...session,
                  messages: page.messages,
                  messageCount: page.total,
                  plan: page.plan,
                  summary: page.summary,
                }
              : session
          )));
        } catch {
          // The summary is still usable if the first message cannot be loaded.
        }
      } else {
        const created = await api.createSession();
        setSessions([created.session]);
        setActiveId(created.session.id);
      }
      setWorkspaceReady(true);
    } catch (error) {
      toastError(error);
    }
  }, [loadPreview]);

  useEffect(() => {
    let cancelled = false;
    void api.me()
      .then((result) => { if (!cancelled) setUser(result.user); })
      .catch(() => { if (!cancelled) setUser(null); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        let result = await api.listProjects();
        if (!result.projects.length) {
          const created = await api.createProject('My first project');
          result = await api.listProjects();
        }
        if (cancelled) return;
        const stored = window.localStorage.getItem('aw-project') || '';
        const chosen = [stored, result.activeProjectId || '', result.projects[0]?.id || '']
          .find((id) => result.projects.some((project) => project.id === id)) || result.projects[0].id;
        setProjects(result.projects);
        setActiveProjectId(chosen);
        await api.activateProject(chosen);
      } catch (error) {
        toastError(error);
      }
    })();
    return () => { cancelled = true; };
  }, [user]);

  useEffect(() => {
    if (!user || !activeProjectId) return;
    void loadWorkspace(activeProjectId);
  }, [user, activeProjectId, loadWorkspace]);

  useEffect(() => {
    if (!user) return;
    const source = new EventSource('/api/events');
    source.onmessage = (event) => {
      try {
        handleEventRef.current(JSON.parse(event.data) as AgentEvent);
      } catch {
        // Ignore malformed events.
      }
    };
    return () => source.close();
  }, [user]);

  useEffect(() => {
    if (!activeId || localRunRef.current) return;
    let cancelled = false;
    setRunning(false);
    setStatus(null);
    void api.activeRuns()
      .then((result) => {
        if (cancelled) return;
        if (!result.active.includes(activeId)) return;
        setRunning(true);
        setStatus({ phase: 'working', message: 'Reconnected to the running agent…' });
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, [activeId]);

  useEffect(() => {
    if (!running || !activeId) return;
    const timer = window.setInterval(() => {
      void api.activeRuns()
        .then((result) => {
          if (result.active.includes(activeId)) return;
          setRunning(false);
          setStatus(null);
          void refreshSessions();
        })
        .catch(() => undefined);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [running, activeId, refreshSessions]);

  useEffect(() => {
    const element = scrollRef.current;
    if (element && autoScroll.current) element.scrollTop = element.scrollHeight;
  }, [activeSession?.messages, status]);

  useLayoutEffect(() => {
    const pending = scrollAdjustRef.current;
    if (!pending) return;
    scrollAdjustRef.current = null;
    pending.element.scrollTop += pending.element.scrollHeight - pending.previousHeight;
  }, [activeSession?.messages.length]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const changePreviewSetting = async (mode: ProjectPreviewMode) => {
    try {
      const result = await api.setProjectPreviewMode(mode);
      setPreviewSetting(result.mode);
      if (mode === 'never') setPreviewOpen(false);
    } catch (error) {
      toastError(error);
    }
  };

  const switchProject = async (id: string) => {
    if (id === activeProjectId || running) return;
    setActiveId(null);
    setSessions([]);
    setSettings(null);
    setPreviewOpen(false);
    setPreviewMode('static');
    setActiveProjectId(id);
    setFilesVersion((value) => value + 1);
  };

  const createNewProject = async () => {
    if (running) return;
    try {
      const result = await api.createProject(`Project ${projects.length + 1}`);
      const list = await api.listProjects();
      setProjects(list.projects);
      setActiveProjectId(result.project.id);
      setFilesVersion((value) => value + 1);
    } catch (error) {
      toastError(error);
    }
  };

  const removeProject = async (id: string) => {
    if (running || projects.length <= 1) return;
    try {
      await api.deleteProject(id);
      const list = await api.listProjects();
      setProjects(list.projects);
      if (id === activeProjectId) {
        const next = list.projects[0]?.id || '';
        setActiveId(null);
        setSessions([]);
        setActiveProjectId(next);
        setFilesVersion((value) => value + 1);
      }
    } catch (error) {
      toastError(error);
    }
  };

  const logout = async () => {
    try { await api.logout(); } catch { /* clear local state anyway */ }
    setActiveProjectHeader('');
    window.localStorage.removeItem('aw-project');
    setUser(null);
    setProjects([]);
    setActiveProjectId('');
    setSessions([]);
    setSettings(null);
    setActiveId(null);
  };

  const waitForRunClear = async (id: string) => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const runs = await api.activeRuns();
      if (!runs.active.includes(id)) return true;
      await new Promise((resolve) => window.setTimeout(resolve, 200));
    }
    return false;
  };

  const send = useCallback(async (text: string, attachments: MessageAttachment[] = []) => {
    if (!activeId || running) return;
    setSuggestions([]);
    suggestionKeyRef.current = '';
    localRunRef.current = true;
    const localId = `local-user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setRunning(true);
    setStatus({ phase: 'thinking', message: 'Starting…' });
    autoScroll.current = true;
    setSessions((previous) => previous.map((session) => (
      session.id === activeId
        ? {
            ...session,
            title: session.title === 'New conversation' ? text.slice(0, 60) : session.title,
            updatedAt: Date.now(),
            messageCount: (session.messageCount ?? session.messages.length) + 1,
            messages: [...session.messages, {
              id: localId,
              role: 'user' as const,
              content: text,
              createdAt: Date.now(),
              ...(attachments.length ? { attachments } : {}),
            }],
          }
        : session
    )));
    try {
      let result: { messageId: string };
      try {
        result = await api.sendMessage(activeId, text, attachments);
      } catch (error) {
        const activeRunError = error instanceof Error && /already active/i.test(error.message);
        if (!activeRunError || !(await waitForRunClear(activeId))) throw error;
        result = await api.sendMessage(activeId, text, attachments);
      }
      setSessions((previous) => previous.map((session) => (
        session.id === activeId
          ? {
              ...session,
              messages: session.messages.map((message) => (
                message.id === localId ? { ...message, id: result.messageId } : message
              )),
            }
          : session
      )));
    } catch (error) {
      localRunRef.current = false;
      setSessions((previous) => previous.map((session) => (
        session.id === activeId
          ? { ...session, messages: session.messages.filter((message) => message.id !== localId) }
          : session
      )));
      setRunning(false);
      setStatus(null);
      toastError(error);
    }
  }, [activeId, running]);

  const forceSend = useCallback(async (text: string, attachments: MessageAttachment[] = []) => {
    if (!activeId) throw new Error('No active conversation.');
    setSuggestions([]);
    suggestionKeyRef.current = '';
    try {
      await api.cancel(activeId);
      await waitForRunClear(activeId);
    } catch {
      void 0;
    }
    localRunRef.current = false;
    setRunning(false);
    setStatus(null);
    localRunRef.current = true;
    const localId = `local-user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setRunning(true);
    setStatus({ phase: 'thinking', message: 'Starting…' });
    autoScroll.current = true;
    setSessions((previous) => previous.map((session) => (
      session.id === activeId
        ? {
            ...session,
            title: session.title === 'New conversation' ? text.slice(0, 60) : session.title,
            updatedAt: Date.now(),
            messageCount: (session.messageCount ?? session.messages.length) + 1,
            messages: [...session.messages, {
              id: localId,
              role: 'user' as const,
              content: text,
              createdAt: Date.now(),
              ...(attachments.length ? { attachments } : {}),
            }],
          }
        : session
    )));
    try {
      const result = await api.sendMessage(activeId, text, attachments);
      setSessions((previous) => previous.map((session) => (
        session.id === activeId
          ? {
              ...session,
              messages: session.messages.map((message) => (
                message.id === localId ? { ...message, id: result.messageId } : message
              )),
            }
          : session
      )));
      setToast('Stopped the current task and sent your queued message.', 'success');
    } catch (error) {
      localRunRef.current = false;
      setSessions((previous) => previous.map((session) => (
        session.id === activeId
          ? { ...session, messages: session.messages.filter((message) => message.id !== localId) }
          : session
      )));
      setRunning(false);
      setStatus(null);
      throw error;
    }
  }, [activeId]);

  const uploadAttachments = useCallback(async (files: File[], folder: boolean): Promise<MessageAttachment[]> => {
    if (!files.length) return [];
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const payload = await Promise.all(files.map(async (file) => {
      const relative = (folder && file.webkitRelativePath ? file.webkitRelativePath : file.name)
        .replace(/\\/g, '/')
        .replace(/^\/+/, '');
      return {
        path: `uploads/${stamp}/${relative}`,
        base64: bufferToBase64(await file.arrayBuffer()),
      };
    }));
    const result = await api.workspaceUpload(payload, '.');
    setFilesVersion((value) => value + 1);
    void loadPreview();
    return result.files.map((item, index) => ({
      name: files[index]?.name || item.path.split('/').pop() || item.path,
      path: item.path,
      size: item.size,
      mime: files[index]?.type || 'application/octet-stream',
    }));
  }, [loadPreview]);

  const switchAgent = useCallback(async (id: string, model?: string) => {
    const next = await api.setActiveProvider(id, model);
    setSettings(next);
    const name = [...(next.presets || []), ...(next.customProviders || [])].find((item) => item.id === id)?.name || id;
    setToast(`Switched to ${name}${model ? ` · ${model}` : ''}.`, 'success');
  }, []);

  const stop = async () => {
    if (!activeId) return;
    localRunRef.current = false;
    try {
      await api.cancel(activeId);
      setRunning(false);
      setStatus(null);
      void refreshSessions();
    } catch (error) {
      toastError(error);
    }
  };

  const editMessage = useCallback(async (id: string, content: string, rerun = false) => {
    if (!activeId) throw new Error('No active conversation.');
    if (rerun && running) throw new Error('Stop the active run before rerunning.');
    const snapshot = activeSession;
    if (rerun) {
      setSuggestions([]);
      suggestionKeyRef.current = '';
      localRunRef.current = true;
      setRunning(true);
      setStatus({ phase: 'thinking', message: 'Restarting from edited prompt…' });
      autoScroll.current = true;
      setSessions((previous) => previous.map((session) => {
        if (session.id !== activeId) return session;
        const index = session.messages.findIndex((message) => message.id === id);
        if (index < 0) return session;
        const messages = session.messages.slice(0, index + 1).map((message) => (
          message.id === id ? { ...message, content, editedAt: Date.now() } : message
        ));
        return { ...session, messages, messageCount: messages.length, plan: [], summary: undefined, updatedAt: Date.now() };
      }));
    }
    try {
      const result = await api.updateMessage(activeId, id, content, rerun);
      setSessions((previous) => previous.map((session) => {
        if (session.id !== activeId) return session;
        if (!rerun) {
          return {
            ...session,
            messages: session.messages.map((message) => (message.id === id ? result.message : message)),
          };
        }
        const index = session.messages.findIndex((message) => message.id === id);
        const messages = index >= 0
          ? session.messages.slice(0, index + 1).map((message) => (message.id === id ? result.message : message))
          : session.messages.map((message) => (message.id === id ? result.message : message));
        return { ...session, messages, messageCount: messages.length, plan: [], summary: undefined };
      }));
      setToast(rerun ? 'Prompt updated and agent restarted.' : 'Message updated.', 'success');
    } catch (error) {
      if (rerun) {
        localRunRef.current = false;
        setRunning(false);
        setStatus(null);
        if (snapshot) {
          setSessions((previous) => previous.map((session) => (
            session.id === activeId
              ? {
                  ...session,
                  messages: snapshot.messages,
                  messageCount: snapshot.messageCount ?? snapshot.messages.length,
                  plan: snapshot.plan,
                  summary: snapshot.summary,
                  updatedAt: snapshot.updatedAt,
                }
              : session
          )));
        }
      }
      toastError(error);
      throw error;
    }
  }, [activeId, activeSession, running]);

  const deleteMessage = useCallback(async (id: string) => {
    if (!activeId) throw new Error('No active conversation.');
    await api.deleteMessage(activeId, id);
    setSessions((previous) => previous.map((session) => ({
      ...session,
      messages: session.messages.filter((message) => message.id !== id),
    })));
    setToast('Message deleted.', 'success');
  }, [activeId]);

  const decide = async (approvalId: string, decision: ApprovalDecision) => {
    try {
      await api.resolveApproval(approvalId, decision);
    } catch (error) {
      toastError(error);
    }
  };

  const queueVoiceCommand = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    if (!activeId) {
      setToast('Start a conversation before sending a voice command.', 'info');
      return;
    }
    if (running) {
      setToast('Orb is still working. Voice command was not sent.', 'info');
      return;
    }
    setPendingVoiceCommand(clean);
  };

  const approveVoiceCommand = () => {
    const text = pendingVoiceCommand.trim();
    if (!text || !activeId || running) return;
    setPendingVoiceCommand('');
    void send(text);
  };

  const answerQuestion = async (questionId: string, answers: QuestionAnswers) => {
    try {
      await api.resolveQuestion(questionId, answers);
    } catch (error) {
      toastError(error);
    }
  };

  const newSession = async () => {
    try {
      const created = await api.createSession();
      setSessions((previous) => [created.session, ...previous]);
      setActiveId(created.session.id);
      setShowLatestPrompt(false);
      setStatus(null);
      setSidebarOpen(false);
      autoScroll.current = true;
    } catch (error) {
      toastError(error);
    }
  };

  const removeSession = async (id: string) => {
    if (!window.confirm('Delete this conversation?')) return;
    try {
      await api.deleteSession(id);
      const remaining = sessions.filter((session) => session.id !== id);
      if (!remaining.length) {
        const created = await api.createSession();
        setSessions([created.session]);
        setActiveId(created.session.id);
      } else {
        setSessions(remaining);
        if (activeId === id) setActiveId(remaining[0].id);
      }
    } catch (error) {
      toastError(error);
    }
  };

  const selectSession = async (id: string) => {
    const selected = sessions.find((session) => session.id === id);
    setActiveId(id);
    setShowLatestPrompt(false);
    setStatus(null);
    setSidebarOpen(false);
    autoScroll.current = true;
    if (selected && selected.messages.length === 0 && (selected.messageCount ?? 0) > 0) {
      try {
        const page = await api.getMessages(id, undefined, MESSAGE_PAGE_SIZE);
        setSessions((previous) => previous.map((session) => (
          session.id === id
            ? {
                ...session,
                messages: page.messages,
                messageCount: page.total,
                plan: page.plan,
                summary: page.summary,
              }
            : session
        )));
      } catch {
        // Keep the summary if the first message cannot be loaded.
      }
    }
  };

  const sessionMessages = activeSession?.messages || [];
  const generatedMediaByAssistant = useMemo(() => {
    const result = new Map<string, GeneratedMedia[]>();
    let pending: GeneratedMedia[] = [];
    for (const message of sessionMessages) {
      if (message.role === 'tool') {
        const toolName = message.toolName || '';
        const rawPrompt = typeof message.toolArgs?.prompt === 'string' ? message.toolArgs.prompt.trim() : '';
        const prompt = rawPrompt || 'Generated media';
        const fileSource = message.image || (message.imagePath ? api.workspaceImageUrl(message.imagePath) : '');
        const videoSource = message.video || (message.videoPath ? api.workspacePreviewUrl(message.videoPath) : '');
        if (toolName === 'generate_image' && fileSource) {
          pending.push({ id: message.id, kind: 'image', source: fileSource, prompt, ok: message.toolOk });
        } else if ((toolName === 'generate_video' || toolName === 'video') && videoSource) {
          pending.push({ id: message.id, kind: 'video', source: videoSource, prompt, ok: message.toolOk });
        } else if ((toolName === 'music' || toolName === 'generate_audio') && message.audio) {
          pending.push({ id: message.id, kind: 'audio', source: message.audio, prompt, ok: message.toolOk });
        }
        continue;
      }
      if (message.role === 'assistant') {
        if (pending.length) result.set(message.id, pending);
        pending = [];
        continue;
      }
      if (message.role === 'user') pending = [];
    }
    return result;
  }, [sessionMessages]);

  if (user === undefined) {
    return <div className="boot-screen"><div className="boot-spinner" /><span>Loading…</span></div>;
  }
  if (user === null) {
    return <AuthScreen onAuthenticated={setUser} />;
  }

  const messages = sessionMessages;
  const visibleMessages = messages;
  const hiddenMessages = Math.max(0, (activeSession?.messageCount ?? messages.length) - messages.length);
  const lastUserMessage = [...messages].reverse().find((message) => message.role === 'user');
  const lastAgentMessageId = [...visibleMessages].reverse().find((message) => message.role === 'assistant' || message.role === 'summary')?.id;
  const showEmpty = messages.length === 0;
  const messageSuggestions = !running && !showEmpty && lastAgentMessageId ? suggestions : [];
  const statusMood = running ? orbMoodForPhase(status?.phase) : 'idle';
  const studioSpeech = status?.message || [...messages].reverse().find((message) => message.role === 'assistant' && message.content)?.content || '';
  const pendingStudioQuestion = [...messages].reverse().find((message) => message.question?.status === 'pending')?.question ?? null;
  const pendingStudioApproval = [...messages].reverse().find((message) => message.approval?.status === 'pending')?.approval ?? null;

  const openStudio = openStudioWindow;

  const loadOlder = async () => {
    const session = activeSession;
    const first = messages[0];
    if (!session || !first || hiddenMessages <= 0 || loadingOlderRef.current) return;
    if (Date.now() - lastOlderLoadRef.current < 250) return;
    lastOlderLoadRef.current = Date.now();
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const page = await api.getMessages(session.id, first.id, MESSAGE_PAGE_SIZE);
      if (page.messages.length) {
        const element = scrollRef.current;
        if (element) scrollAdjustRef.current = { element, previousHeight: element.scrollHeight };
        setSessions((previous) => previous.map((item) => (
          item.id === session.id
            ? {
                ...item,
                messages: [...page.messages, ...item.messages],
                messageCount: page.total,
                plan: page.plan,
                summary: page.summary,
              }
            : item
        )));
      }
    } catch {
      // Keep the current window if an older message cannot be loaded.
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  };

  const liveResizeSidebar = (value: number) => {
    shellRef.current?.style.setProperty('--sidebar-w', `${value}px`);
  };
  const liveResizeRight = (value: number) => {
    shellRef.current?.style.setProperty('--right-w', `${value}px`);
  };
  const commitSidebar = (value: number) => {
    setSidebarWidth(value);
    window.localStorage.setItem('aw-sidebar-width', String(value));
  };
  const commitRight = (value: number) => {
    setRightWidth(value);
    window.localStorage.setItem('aw-right-width', String(value));
  };

  return (
    <div
      className="app-shell"
      ref={shellRef}
      style={{ '--sidebar-w': `${sidebarWidth}px`, '--right-w': `${rightWidth}px` } as CSSProperties}
    >
      <nav className="work-rail" aria-label="Workspace navigation">
        <button type="button" className="rail-brand" onClick={() => openStudio('orb')} title="Open Orb studio" aria-label="Open Orb studio">
          <AgentMascot size={27} mood={statusMood} />
        </button>
        <span className="rail-divider" />
        <button
          type="button"
          className={`rail-btn ${!memoryOpen && !filesOpen && !previewOpen && !adminOpen ? 'active' : ''}`}
          onClick={() => { setMemoryOpen(false); setFilesOpen(false); setPreviewOpen(false); setAdminOpen(false); }}
          title="Conversations"
          aria-label="Conversations"
        >
          <MessageSquare size={18} />
        </button>
        <button
          type="button"
          className={`rail-btn ${studioOpen && studioTab === 'files' ? 'active' : ''}`}
          onClick={() => openStudio('files')}
          title="Files"
          aria-label="Files"
        >
          <FolderOpen size={18} />
        </button>
        <button
          type="button"
          className={`rail-btn ${memoryOpen ? 'active' : ''}`}
          onClick={() => { setMemoryOpen((value) => !value); setFilesOpen(false); setPreviewOpen(false); setAdminOpen(false); }}
          title="Memory"
          aria-label="Memory"
        >
          <Brain size={18} />
        </button>
        {user.role === 'admin' && (
          <button
            type="button"
            className={`rail-btn ${adminOpen ? 'active' : ''}`}
            onClick={() => { setAdminOpen((value) => !value); setFilesOpen(false); setPreviewOpen(false); setMemoryOpen(false); }}
            title="Admin"
            aria-label="Admin"
          >
            <Shield size={18} />
          </button>
        )}
        <span className="rail-spacer" />
        <button type="button" className={`rail-btn ${settingsOpen ? 'active' : ''}`} onClick={() => openSettings()} title="Settings" aria-label="Settings">
          <Settings2 size={18} />
        </button>
      </nav>
      {isDesktop && (
        <ResizeHandle
          side="left"
          value={sidebarWidth}
          min={200}
          max={420}
          label="Resize sidebar"
          onResize={liveResizeSidebar}
          onCommit={commitSidebar}
        />
      )}
      {isDesktop && (filesOpen || previewOpen) && (
        <ResizeHandle
          side="right"
          value={rightWidth}
          min={280}
          max={maxRightWidth()}
          label={filesOpen ? 'Resize files panel' : 'Resize preview panel'}
          onResize={liveResizeRight}
          onCommit={commitRight}
        />
      )}
      <Sidebar
        sessions={sessions}
        activeId={activeId}
        projects={projects}
        activeProjectId={activeProjectId}
        providerName={provider?.name || 'Agent'}
        running={running}
        user={user}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        onSelect={selectSession}
        onNew={() => void newSession()}
        onDelete={(id) => void removeSession(id)}
        onSwitchProject={(id) => void switchProject(id)}
        onCreateProject={() => void createNewProject()}
        onDeleteProject={(id) => void removeProject(id)}
        onSettings={() => openSettings()}
        onLogout={() => void logout()}
      />

      <main className="main-area">
        <header className="topbar">
          <div className="topbar-leading">
            <button type="button" className="icon-btn topbar-menu mobile-only" onClick={() => setSidebarOpen(true)} aria-label="Open menu"><Menu size={20} /></button>
            <div className="breadcrumb">
              <span>{projects.find((project) => project.id === activeProjectId)?.name || 'Workspace'}</span>
              <span className="breadcrumb-divider">/</span>
              <strong>{activeSession?.title || 'New mission'}</strong>
            </div>
          </div>
          <div className="topbar-actions">
            <div className="header-usage-wrap">
              <button type="button" className={`usage-chip${usageOpen ? ' active' : ''}`} aria-expanded={usageOpen} aria-label="Toggle conversation usage" onClick={() => setUsageOpen((value) => !value)}>
                <Gauge size={14} />
                <span className="usage-chip-label">Usage</span>
                <span className="usage-chip-value">{usageSummary?.totalTokens ? formatTokenCount(usageSummary.totalTokens) : '—'}</span>
                <ChevronDown size={12} className={`usage-chevron${usageOpen ? ' rotated' : ''}`} />
              </button>
              {usageOpen && (
                <div className="usage-popover">
                  <div className="usage-popover-head">
                    <span><Gauge size={13} /> Conversation usage</span>
                    <strong>{usageSummaryLabel(usageSummary) || 'No usage recorded yet'}</strong>
                  </div>
                  {usageSummary?.totalTokens ? (
                    <div className="usage-details">
                      <div className="usage-grid">
                        <div className="usage-stat"><span>Total tokens</span><strong>{formatTokenCount(usageSummary.totalTokens)}</strong></div>
                        <div className="usage-stat"><span>Input</span><strong>{formatTokenCount(usageSummary.inputTokens)}</strong></div>
                        <div className="usage-stat"><span>Output</span><strong>{formatTokenCount(usageSummary.outputTokens)}</strong></div>
                        <div className="usage-stat"><span>Cost</span><strong>{formatCost(usageSummary.costUsd)}</strong></div>
                      </div>
                      {usageSummary.contextLength !== undefined && usageSummary.contextLength > 0 && usageSummary.contextRemaining !== undefined && (
                        <div className="usage-context">
                          <span>Context left</span>
                          <div className="usage-context-track"><div style={{ width: `${Math.max(0, Math.min(100, (usageSummary.contextRemaining / usageSummary.contextLength) * 100))}%` }} /></div>
                          <strong>{formatTokenCount(usageSummary.contextRemaining)} / {formatTokenCount(usageSummary.contextLength)}</strong>
                        </div>
                      )}
                      {usageSummary.byModel.length > 0 && (
                        <div className="usage-models">
                          {usageSummary.byModel.map((usage) => (
                            <div className="usage-model" key={`${usage.provider || ''}:${usage.model || 'model'}`}>
                              <span className="usage-model-name">{usage.model || usage.provider || 'model'}</span>
                              <span className="usage-model-value">{usageLabel(usage)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="usage-empty">No usage recorded yet</div>
                  )}
                </div>
              )}
            </div>
            <div className={`status-pill ${running ? 'busy' : ''}`} aria-live="polite">
              {running ? <><button type="button" className="status-orb-btn" onClick={() => openStudio('orb')} aria-label="Open Orb studio"><AgentMascot size={14} mood={statusMood} track={false} /></button><span className="status-text">{status?.message || 'Working…'}</span></> : <><span className="ready-dot" />Ready</>}
            </div>
            <label className="header-mode" title="Auto preview">
              <Eye size={13} />
              <select value={previewSetting} onChange={(event) => void changePreviewSetting(event.target.value as ProjectPreviewMode)} aria-label="Auto preview mode">
                <option value="auto">Auto</option>
                <option value="always">Always</option>
                <option value="never">Never</option>
              </select>
            </label>
            <button type="button" className={`topbar-btn ${studioOpen && studioTab === 'browser' ? 'active' : ''}`} onClick={() => openStudio('browser')} title="Browser"><Globe2 size={16} /><span>Browser</span></button>
            <button type="button" className={`topbar-btn ${studioOpen && studioTab === 'files' ? 'active' : ''}`} onClick={() => openStudio('files')} title="Files"><FolderOpen size={16} /><span>Files</span></button>
            <button
              type="button"
              className={`topbar-btn admin-header-btn ${settingsOpen && settingsAdminPreview ? 'active' : ''}`}
              onClick={() => openSettings(true)}
              title="Admin preview"
              aria-label="Admin preview"
            >
              <Shield size={16} /><span>Admin</span>
            </button>
            <div className="header-actions-wrap" ref={headerMenuRef}>
              <button
                type="button"
                className="icon-btn header-settings"
                onClick={() => {
                  if (window.matchMedia('(max-width: 640px)').matches) setHeaderMenuOpen((value) => !value);
                  else openSettings();
                }}
                title={headerMenuOpen ? 'Close actions' : 'Settings'}
                aria-label={headerMenuOpen ? 'Close actions' : 'Settings'}
                aria-haspopup="menu"
                aria-expanded={headerMenuOpen}
              >
                <Settings2 size={18} />
              </button>
              {headerMenuOpen && (
                <div className="header-actions-menu" role="menu" aria-label="Workspace actions">
                  <button type="button" role="menuitem" onClick={() => openStudioWindow('browser')}><Globe2 size={15} /> Browser</button>
                  <button type="button" role="menuitem" onClick={() => openStudioWindow('files')}><FolderOpen size={15} /> Files</button>
                  <button type="button" role="menuitem" onClick={() => { openSettings(); setHeaderMenuOpen(false); }}><Settings2 size={15} /> Settings</button>
                </div>
              )}
            </div>
          </div>
        </header>

        <div
          className="chat-scroll"
          ref={scrollRef}
          onScroll={(event) => {
            const element = event.currentTarget;
            const distanceFromBottom = element.scrollHeight - element.scrollTop - element.clientHeight;
            autoScroll.current = distanceFromBottom < 140;
            setShowLatestPrompt(distanceFromBottom > 200);
          }}
          onWheel={(event) => {
            const element = event.currentTarget;
            if (event.deltaY < 0 && element.scrollTop <= 8 && hiddenMessages > 0) void loadOlder();
          }}
        >
          {showEmpty ? (
            <div className="start-sheet">
              <div className="hero-frame">
                <button type="button" className="hero-orbit-button" onClick={() => openStudio('orb')} aria-label="Open Orb studio">
                  <span className="hero-orbit">
                    <span className="hero-ring" aria-hidden="true" />
                    <AgentMascot size={128} mood={statusMood} />
                  </span>
                </button>
                <span className="hero-eyebrow">Agent ready</span>
                <h1>Your workspace, in motion.</h1>
                <p>Give one clear instruction. The agent reads, builds, and reports every step.</p>
              </div>
              {suggestions.length > 0 && (
                <div className="launch-grid" aria-label="Suggested missions">
                  {suggestions.map((item, index) => (
                    <button type="button" key={`${item.label}-${item.text}`} className="launch-card" onClick={() => void send(item.text)} disabled={running}>
                      <span className="launch-index">{String(index + 1).padStart(2, '0')}</span>
                      <span className="launch-copy"><strong>{item.label}</strong><small dir="auto">{item.text}</small></span>
                      <Sparkles size={15} />
                    </button>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <div className="message-list">
              {showLatestPrompt && lastUserMessage && (
                <div className="latest-prompt">
                  <span>Your last prompt</span>
                  <p dir="auto">{lastUserMessage.content}</p>
                </div>
              )}
              {hiddenMessages > 0 && (
                <button type="button" className="load-earlier" onClick={() => void loadOlder()} disabled={loadingOlder}>
                  {loadingOlder
                    ? <><Loader2 size={13} className="spin" /> Loading earlier messages…</>
                    : <>Load {Math.min(MESSAGE_PAGE_SIZE, hiddenMessages)} earlier messages · {hiddenMessages} hidden</>}
                </button>
              )}
              {visibleMessages.map((message) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  streaming={running && message.role === 'assistant' && message.id === messages[messages.length - 1]?.id}
                  onDecide={(id, decision) => void decide(id, decision)}
                  onAnswer={(id, answers) => void answerQuestion(id, answers)}
                  projectId={activeProjectId}
                  generatedMedia={generatedMediaByAssistant.get(message.id)}
                  suggestions={message.id === lastAgentMessageId ? messageSuggestions : []}
                  onSuggestion={(text) => void send(text)}
                  editable={!running && message.role === 'user'}
                  onEdit={(id, content, rerun) => editMessage(id, content, rerun).catch(() => undefined)}
                  onDelete={(id) => deleteMessage(id).catch((error) => toastError(error))}
                />
              ))}
              {running && status && (
                <div className="working-strip" aria-live="polite"><span className="working-orb"><AgentMascot size={18} mood={statusMood} track={false} /></span><span dir="auto">{status.message}</span></div>
              )}
            </div>
          )}
        </div>

        {composerOrbVisible ? (
          <div className="composer-orb-wrap">
            <button type="button" className="composer-orb-button" onClick={() => openStudio('orb')} aria-label="Open Orb Studio" title="Open Orb Studio">
              <AgentMascot size={76} mood={statusMood} track />
              <span>Open Orb Studio</span>
            </button>
            <button
              type="button"
              className="composer-orb-hide"
              onClick={() => {
                setComposerOrbVisible(false);
                try { window.localStorage.setItem('aw-composer-orb', 'hidden'); } catch {}
              }}
              aria-label="Hide Orb"
              title="Hide Orb"
            >
              <X size={11} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="composer-orb-restore"
            onClick={() => {
              setComposerOrbVisible(true);
              try { window.localStorage.removeItem('aw-composer-orb'); } catch {}
            }}
            aria-label="Show Orb"
            title="Show Orb"
          >
            <Sparkles size={12} />
            <span>Show Orb</span>
          </button>
        )}

        <Composer
          running={running}
          providerName={provider?.name || 'Agent'}
          activeProvider={settings?.activeProvider || ''}
          agents={composerAgents}
          modelPolicy={settings?.modelPolicy}
          plan={activeSession?.plan || []}
          onSend={(text, attachments) => void send(text, attachments)}
          onForceSend={forceSend}
          onStop={() => void stop()}
          onAttach={uploadAttachments}
          onSwitchAgent={switchAgent}
          onToast={(message) => setToast(message)}
        />
      </main>

      {settingsOpen && settings && (
        <SettingsModal
          settings={settings}
          user={user}
          isAdmin={user?.role === 'admin'}
          theme={theme}
          initialTab={settingsAdminPreview ? 'models' : 'account'}
          adminPreview={settingsAdminPreview}
          onThemeChange={setTheme}
          onClose={() => setSettingsOpen(false)}
          onSaved={(next) => setSettings(next)}
        />
      )}
      {memoryOpen && <MemoryPanel onClose={() => setMemoryOpen(false)} />}
      {adminOpen && user && (
        <AdminDashboard
          currentUserId={user.id}
          onClose={() => setAdminOpen(false)}
          onToast={(message) => setToast(message)}
          onSettingsChanged={() => void api.getSettings().then(setSettings).catch((error) => toastError(error))}
        />
      )}
      <OrbStudio
        open={studioOpen}
        tab={studioTab}
        onTab={setStudioTab}
        onClose={() => setStudioOpen(false)}
        mood={statusMood}
        speech={studioSpeech}
        canSend={Boolean(activeId) && !running}
        files={previewFiles}
        onSend={(text) => void send(text)}
        onToast={(message) => setToast(message)}
        question={pendingStudioQuestion}
        approval={pendingStudioApproval}
        pendingVoiceCommand={pendingVoiceCommand}
        command={studioCommand}
        onAnswer={(id, answers) => void answerQuestion(id, answers)}
        onDecide={(approvalId, decision) => void decide(approvalId, decision)}
        onVoiceCommand={queueVoiceCommand}
        onApproveVoice={approveVoiceCommand}
        onRejectVoice={() => setPendingVoiceCommand('')}
      />
      {toast && (
        <div
          className={`toast ${toast.tone}`}
          role={toast.tone === 'error' ? 'alert' : 'status'}
          aria-live={toast.tone === 'error' ? 'assertive' : 'polite'}
          aria-atomic="true"
        >
          {toast.tone === 'error'
            ? <AlertCircle size={16} />
            : toast.tone === 'success'
              ? <CheckCircle2 size={16} />
              : <Info size={16} />}
          <span dir="auto">{toast.message}</span>
          <button type="button" onClick={() => setToast(null)} aria-label="Dismiss notification"><X size={15} /></button>
        </div>
      )}
    </div>
  );
}
