import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Brain,
  Check,
  Download,
  Eye,
  EyeOff,
  ExternalLink,
  FolderOpen,
  FileText,
  KeyRound,
  Link2,
  Loader2,
  PlugZap,
  Plus,
  RefreshCw,
  Save,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  UserRound,
  X,
} from 'lucide-react';
import { api } from '../api';
import type { AuthUser, ProviderPublic, PublicSettings, SkillDetail, SkillInfo, SkillInstallResult, SkillUploadFile, ThemePreference } from '../types';
import AccountPanel from './AccountPanel';
import { AgentMascot } from './AgentMascot';

type SettingsTab = 'account' | 'general' | 'models' | 'connections' | 'skills';

interface SettingsModalProps {
  settings: PublicSettings;
  user: AuthUser;
  isAdmin: boolean;
  theme: ThemePreference;
  initialTab?: SettingsTab;
  adminPreview?: boolean;
  onThemeChange: (theme: ThemePreference) => void;
  onClose: () => void;
  onSaved: (settings: PublicSettings) => void;
}

interface CustomDraft {
  id: string;
  name: string;
  protocol: 'openai' | 'anthropic' | 'gemini';
}

interface KeyDraft {
  id: string;
  label: string;
  key: string;
}

interface ConnectionOption {
  id: string;
  name: string;
  url: string;
  mark: string;
  accent: string;
  kind: 'web' | 'bot-ready' | 'quick';
}

interface GmailConnectionStatus {
  connected: boolean;
  email?: string;
  scopes?: string;
  connectedAt?: string;
}

function base64url(value: ArrayBuffer | Uint8Array): string {
  const bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomOpaque(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return base64url(bytes);
}

const TEXT_SKILL_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'css']);

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

function skillFilePath(file: File): string {
  const relative = file.webkitRelativePath || file.name;
  const parts = relative.split('/').filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join('/') : relative;
}

function skillSuggestedName(files: File[], archive?: File | null): string {
  const source = archive || files[0];
  if (!source) return '';
  const relative = source.webkitRelativePath || source.name;
  const parts = relative.split('/').filter(Boolean);
  const first = parts.length > 1 ? parts[0] : source.name.replace(/\.(zip|tar|tgz|gz)$/i, '');
  return first.replace(/\.md$/i, '');
}

function formatSkillSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const CONNECTIONS: ConnectionOption[] = [
  { id: 'gmail', name: 'Gmail', url: 'https://mail.google.com/', mark: 'M', accent: '#ea4335', kind: 'web' },
  { id: 'outlook', name: 'Outlook', url: 'https://outlook.office.com/mail/', mark: 'O', accent: '#0f6cbd', kind: 'web' },
  { id: 'discord', name: 'Discord', url: 'https://discord.com/app', mark: 'D', accent: '#5865f2', kind: 'web' },
  { id: 'telegram', name: 'Telegram', url: 'https://web.telegram.org/k/', mark: 'T', accent: '#229ed9', kind: 'quick' },
  { id: 'slack', name: 'Slack', url: 'https://app.slack.com/client/', mark: 'S', accent: '#611f69', kind: 'web' },
  { id: 'drive', name: 'Drive', url: 'https://drive.google.com/', mark: 'G', accent: '#4f7fb5', kind: 'web' },
  { id: 'calendar', name: 'Calendar', url: 'https://calendar.google.com/', mark: 'C', accent: '#4285f4', kind: 'web' },
  { id: 'github', name: 'GitHub', url: 'https://github.com/', mark: 'GH', accent: '#24292f', kind: 'web' },
];

export default function SettingsModal({ settings, user, isAdmin, theme, initialTab = 'account', adminPreview = false, onThemeChange, onClose, onSaved }: SettingsModalProps) {
  const adminView = isAdmin || adminPreview;
  const [active, setActive] = useState(settings.activeProvider);
  const [customs, setCustoms] = useState<CustomDraft[]>(
    settings.customProviders.map((p) => ({ id: p.id, name: p.name, protocol: p.protocol })),
  );
  const allProviders = useMemo(
    () => [...(settings.freeAgent ? [settings.freeAgent] : []), ...settings.presets, ...settings.customProviders],
    [settings],
  );
  const orderedProviders = useMemo(() => {
    const customIds = new Set(customs.map((item) => item.id));
    return [...allProviders].sort((left, right) => {
      if (left.id === active) return -1;
      if (right.id === active) return 1;
      const leftScore = (left.hasKey ? 2 : 0) + (customIds.has(left.id) ? 1 : 0);
      const rightScore = (right.hasKey ? 2 : 0) + (customIds.has(right.id) ? 1 : 0);
      if (leftScore !== rightScore) return rightScore - leftScore;
      return left.name.localeCompare(right.name);
    });
  }, [active, allProviders, customs]);
  const [keys, setKeys] = useState<Record<string, string>>(
    Object.fromEntries(allProviders.map((p) => [p.id, p.maskedKey])),
  );
  const [keyDrafts, setKeyDrafts] = useState<Record<string, KeyDraft[]>>(
    Object.fromEntries(allProviders.map((p) => [
      p.id,
      p.keys.length
        ? p.keys.map((key) => ({ id: key.id, label: key.label, key: key.maskedKey }))
        : [{ id: 'key-1', label: 'Key 1', key: '' }],
    ])),
  );
  const [models, setModels] = useState<Record<string, string>>(
    Object.fromEntries(allProviders.map((p) => [p.id, p.model])),
  );
  const [baseUrls, setBaseUrls] = useState<Record<string, string>>(
    Object.fromEntries(allProviders.map((p) => [p.id, p.baseUrl])),
  );
  const [modelLists, setModelLists] = useState<Record<string, string[]>>(
    Object.fromEntries(allProviders.map((p) => [p.id, p.models])),
  );
  const [modelQuery, setModelQuery] = useState('');
  const [thinking, setThinking] = useState<Record<string, boolean>>(
    Object.fromEntries(allProviders.map((p) => [p.id, p.supportsThinking])),
  );
  const [approvalMode, setApprovalMode] = useState(settings.approvalMode);
  const [maxSteps, setMaxSteps] = useState(settings.maxSteps);
  const [temperature, setTemperature] = useState(settings.temperature);
  const [reasoningBudget, setReasoningBudget] = useState(settings.reasoningBudget);
  const [extraInstructions, setExtraInstructions] = useState(settings.extraInstructions);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>(initialTab);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [skillLoading, setSkillLoading] = useState(false);
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillError, setSkillError] = useState('');
  const [skillNotice, setSkillNotice] = useState('');
  const [skillFiles, setSkillFiles] = useState<File[]>([]);
  const [skillName, setSkillName] = useState('');
  const [skillUrl, setSkillUrl] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<SkillDetail | null>(null);
  const [skillPreview, setSkillPreview] = useState('');
  const skillFilesRef = useRef<HTMLInputElement>(null);
  const skillArchiveRef = useRef<HTMLInputElement>(null);
  const [connecting, setConnecting] = useState('');
  const [connectError, setConnectError] = useState('');
  const [gmailConfigured, setGmailConfigured] = useState(false);
  const [gmailStatus, setGmailStatus] = useState<GmailConnectionStatus>({ connected: false });
  const [gmailBusy, setGmailBusy] = useState(false);
  const oauthTimer = useRef<number | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testingKeys, setTestingKeys] = useState(false);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const current: ProviderPublic | undefined = allProviders.find((p) => p.id === active) || settings.presets[0];
  const isCustom = customs.some((c) => c.id === active);
  const options = modelLists[active] || current?.models || [];
  const filteredModels = options.filter((model) => model.toLowerCase().includes(modelQuery.trim().toLowerCase()));
  const currentKeys = keyDrafts[active] || [];
  const modelSourceLabel = (model: string) => current?.sources?.find((source) => source.models.includes(model))?.label || '';

  const setProviderKeyDrafts = (providerId: string, list: KeyDraft[]) => {
    setKeyDrafts((prev) => ({ ...prev, [providerId]: list }));
    setKeys((prev) => ({ ...prev, [providerId]: list[0]?.key || '' }));
  };

  const patchKey = (index: number, patch: Partial<KeyDraft>) => {
    setProviderKeyDrafts(active, currentKeys.map((item, i) => (i === index ? { ...item, ...patch } : item)));
  };

  const addKey = () => {
    const id = `key-${Date.now().toString(36)}`;
    setProviderKeyDrafts(active, [...currentKeys, { id, label: `Key ${currentKeys.length + 1}`, key: '' }]);
  };

  const removeKey = (index: number) => {
    const next = currentKeys.filter((_, i) => i !== index);
    setProviderKeyDrafts(active, next.length ? next : [{ id: 'key-1', label: 'Key 1', key: '' }]);
  };

  const moveKey = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= currentKeys.length) return;
    const next = [...currentKeys];
    [next[index], next[target]] = [next[target], next[index]];
    setProviderKeyDrafts(active, next);
  };

  const openConnection = async (option: ConnectionOption) => {
    setConnecting(option.id);
    setConnectError('');
    try {
      if (option.id === 'telegram') await api.connectTelegram();
      else await api.browserOpenOrFocusUrl(option.url);
      window.dispatchEvent(new Event('aw-open-browser-preview'));
      onClose();
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : String(error));
    } finally {
      setConnecting('');
    }
  };

  const startGmailOAuth = async () => {
    setConnectError('');
    if (!gmailConfigured) {
      setConnectError('Gmail OAuth is not configured; ask an admin to add the credentials.');
      return;
    }
    if (!globalThis.crypto?.subtle) {
      setConnectError('OAuth requires HTTPS or localhost for cryptographic PKCE.');
      return;
    }
    setGmailBusy(true);
    try {
      const verifier = randomOpaque();
      const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      const state = randomOpaque();
      const { url, redirectUri } = await api.gmailOAuthUrl(state, challenge);
      localStorage.setItem('aw.oauth.gmail.pending', JSON.stringify({ state, verifier, redirectUri }));
      localStorage.removeItem('aw.oauth.gmail.callback');
      const popup = window.open(url, 'gmail-oauth', 'width=520,height=680');
      if (!popup) throw new Error('Allow pop-ups to complete Google consent.');
      const deadline = Date.now() + 180_000;
      if (oauthTimer.current !== null) window.clearInterval(oauthTimer.current);
      oauthTimer.current = window.setInterval(() => {
        void (async () => {
          try {
            const raw = localStorage.getItem('aw.oauth.gmail.callback');
            if (!raw) {
              if (popup.closed) throw new Error('The Google window closed before consent completed.');
              if (Date.now() > deadline) throw new Error('Timed out waiting for Google consent.');
              return;
            }
            const payload = JSON.parse(raw) as { state?: string; code?: string };
            if (payload.state !== state || !payload.code) return;
            if (oauthTimer.current !== null) window.clearInterval(oauthTimer.current);
            oauthTimer.current = null;
            localStorage.removeItem('aw.oauth.gmail.callback');
            localStorage.removeItem('aw.oauth.gmail.pending');
            const status = await api.exchangeGmailCode(payload.code, verifier);
            setGmailStatus(status);
          } catch (error) {
            if (oauthTimer.current !== null) window.clearInterval(oauthTimer.current);
            oauthTimer.current = null;
            localStorage.removeItem('aw.oauth.gmail.callback');
            localStorage.removeItem('aw.oauth.gmail.pending');
            setConnectError(error instanceof Error ? error.message : String(error));
          } finally {
            if (oauthTimer.current === null) setGmailBusy(false);
          }
        })();
      }, 600);
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : String(error));
      setGmailBusy(false);
    }
  };

  const disconnectGmail = async () => {
    setConnectError('');
    try {
      await api.disconnectGmail();
      setGmailStatus({ connected: false });
    } catch (error) {
      setConnectError(error instanceof Error ? error.message : String(error));
    }
  };

  const loadSkills = async () => {
    setSkillLoading(true);
    setSkillError('');
    try {
      const result = await api.listSkills();
      setSkills(result.skills);
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : String(error));
    } finally {
      setSkillLoading(false);
    }
  };

  const applySkillResult = (result: SkillInstallResult, message: string) => {
    setSkills(result.skills);
    setSelectedSkill(result.skill);
    setSkillPreview(result.skill.content);
    setSkillNotice(message);
    setSkillError('');
    setSkillFiles([]);
    setSkillUrl('');
    if (skillFilesRef.current) skillFilesRef.current.value = '';
    if (skillArchiveRef.current) skillArchiveRef.current.value = '';
  };

  const previewSkill = async (name: string) => {
    setSkillBusy(true);
    setSkillError('');
    setSkillNotice('');
    try {
      const result = await api.getSkill(name);
      setSelectedSkill(result.skill);
      setSkillPreview(result.skill.content);
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : String(error));
    } finally {
      setSkillBusy(false);
    }
  };

  const installSkillFiles = async () => {
    if (!skillFiles.length) {
      setSkillError('Choose at least one file first.');
      return;
    }
    setSkillBusy(true);
    setSkillError('');
    setSkillNotice('');
    try {
      const files: SkillUploadFile[] = await Promise.all(skillFiles.map(async (file) => {
        const extension = file.name.split('.').pop()?.toLowerCase() || '';
        const isText = TEXT_SKILL_EXTENSIONS.has(extension);
        return {
          path: skillFilePath(file),
          content: isText ? await file.text() : await fileToBase64(file),
          encoding: isText ? 'utf8' : 'base64',
        };
      }));
      const result = await api.installSkillFiles(files, skillName.trim() || skillSuggestedName(skillFiles) || undefined);
      applySkillResult(result, `Installed skill ${result.skill.name}.`);
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : String(error));
    } finally {
      setSkillBusy(false);
    }
  };

  const installSkillArchive = async (file: File) => {
    setSkillBusy(true);
    setSkillError('');
    setSkillNotice('');
    try {
      const archive = await fileToBase64(file);
      const result = await api.installSkillArchive(archive, skillName.trim() || skillSuggestedName([], file) || undefined);
      applySkillResult(result, `Installed skill ${result.skill.name} from archive.`);
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : String(error));
    } finally {
      setSkillBusy(false);
    }
  };

  const importSkillFromUrl = async () => {
    const url = skillUrl.trim();
    if (!url) {
      setSkillError('Paste a GitHub or raw markdown URL first.');
      return;
    }
    setSkillBusy(true);
    setSkillError('');
    setSkillNotice('');
    try {
      const result = await api.importSkillFromUrl(url, skillName.trim() || undefined);
      applySkillResult(result, `Imported skill ${result.skill.name}.`);
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : String(error));
    } finally {
      setSkillBusy(false);
    }
  };

  const deleteUserSkill = async (skill: SkillInfo) => {
    if (skill.source !== 'user') return;
    if (!window.confirm(`Delete user skill "${skill.name}"?`)) return;
    setSkillBusy(true);
    setSkillError('');
    setSkillNotice('');
    try {
      const result = await api.deleteSkill(skill.name);
      setSkills(result.skills);
      if (selectedSkill?.name === skill.name) {
        setSelectedSkill(null);
        setSkillPreview('');
      }
      setSkillNotice(`Deleted skill ${skill.name}.`);
    } catch (error) {
      setSkillError(error instanceof Error ? error.message : String(error));
    } finally {
      setSkillBusy(false);
    }
  };

  const testAllKeys = async () => {
    setTestingKeys(true);
    setTestResult(null);
    try {
      const result = await api.testKeys({
        provider: active,
        model: models[active],
        baseUrl: baseUrls[active],
        keys: currentKeys,
      });
      const summary = result.results
        .map((item) => `${item.label}: ${item.exhausted ? 'rate limited' : item.ok ? 'OK' : 'failed'}`)
        .join(' · ');
      setTestResult({ ok: result.ok, text: summary || 'No keys to test.' });
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingKeys(false);
    }
  };

  const fetchModels = async () => {
    if (!current) return;
    setFetchingModels(true);
    setTestResult(null);
    try {
      const result = await api.listModels({ provider: active, apiKey: keys[active], baseUrl: baseUrls[active] });
      if (result.ok && result.models) {
        setModelLists((prev) => ({ ...prev, [active]: result.models || [] }));
        setTestResult({ ok: true, text: `Loaded ${result.models.length} models from ${current.name}.` });
      } else {
        setTestResult({ ok: false, text: result.error || 'No models were returned.' });
      }
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setFetchingModels(false);
    }
  };

  useEffect(() => {
    setModelQuery('');
    setTestResult(null);
    if (current?.protocol === 'openai' && baseUrls[active]) void fetchModels();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  useEffect(() => {
    void api.gmailConnection().then(setGmailStatus).catch(() => undefined);
    void api.gmailOAuthConfig().then((config) => setGmailConfigured(config.configured)).catch(() => undefined);
    return () => {
      if (oauthTimer.current !== null) window.clearInterval(oauthTimer.current);
    };
  }, []);

  useEffect(() => {
    if (settingsTab !== 'skills') return;
    setSkillLoading(true);
    setSkillError('');
    void api.listSkills()
      .then((result) => setSkills(result.skills))
      .catch((error) => setSkillError(error instanceof Error ? error.message : String(error)))
      .finally(() => setSkillLoading(false));
  }, [settingsTab]);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    modalRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        return;
      }
      if (event.key !== 'Tab') return;
      const root = modalRef.current;
      if (!root) return;
      const focusable = Array.from(root.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])',
      )).filter((element) => element.offsetParent !== null);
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
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previous?.focus();
    };
  }, [onClose]);

  const addCustom = () => {
    const id = `custom-${Date.now().toString(36)}`;
    const draft: CustomDraft = { id, name: 'My API', protocol: 'openai' };
    setCustoms((prev) => [...prev, draft]);
    setKeys((prev) => ({ ...prev, [id]: '' }));
    setKeyDrafts((prev) => ({ ...prev, [id]: [{ id: 'key-1', label: 'Key 1', key: '' }] }));
    setModels((prev) => ({ ...prev, [id]: '' }));
    setBaseUrls((prev) => ({ ...prev, [id]: 'https://api.example.com/v1' }));
    setModelLists((prev) => ({ ...prev, [id]: [] }));
    setThinking((prev) => ({ ...prev, [id]: false }));
    setActive(id);
  };

  const removeCustom = (id: string) => {
    setCustoms((prev) => prev.filter((item) => item.id !== id));
    if (active === id) setActive(settings.presets[0].id);
  };

  const patchCustom = (patch: Partial<CustomDraft>) => {
    setCustoms((prev) => prev.map((item) => (item.id === active ? { ...item, ...patch } : item)));
  };

  const payload = () => ({
    activeProvider: active,
    approvalMode,
    maxSteps,
    temperature,
    reasoningBudget,
    extraInstructions,
    providers: {
      ...Object.fromEntries(
        settings.presets.map((preset) => [
          preset.id,
          { apiKey: keyDrafts[preset.id]?.[0]?.key || keys[preset.id], apiKeys: keyDrafts[preset.id] || [], model: models[preset.id], baseUrl: baseUrls[preset.id], enableThinking: thinking[preset.id] },
        ]),
      ),
      ...(settings.freeAgent ? { [settings.freeAgent.id]: { model: models[settings.freeAgent.id] } } : {}),
    },
    customProviders: customs.map((item) => ({
      id: item.id,
      name: item.name,
      protocol: item.protocol,
      baseUrl: baseUrls[item.id],
      apiKey: keyDrafts[item.id]?.[0]?.key || keys[item.id],
      apiKeys: keyDrafts[item.id] || [],
      model: models[item.id],
    })),
  });

  const test = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const result = await api.testProvider({
        provider: active,
        apiKey: keys[active],
        model: models[active],
        baseUrl: baseUrls[active],
      });
      setTestResult({ ok: result.ok, text: result.ok ? `Connected. ${result.reply}` : result.error || 'Failed' });
    } catch (err) {
      setTestResult({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTesting(false);
    }
  };

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      if (isAdmin) {
        onSaved(await api.saveSettings(payload()));
      } else {
        await api.saveSettings({
          approvalMode,
          maxSteps,
          temperature,
          reasoningBudget,
          extraInstructions,
        });
        onSaved(await api.setActiveProvider(active, current?.managed ? models[active] : undefined));
      }
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const canSave = settingsTab === 'general' || settingsTab === 'models' || settingsTab === 'connections';

  return (
    <div className="modal-layer" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="settings-modal" role="dialog" aria-modal="true" aria-labelledby="settings-title" ref={modalRef} tabIndex={-1}>
        <div className="modal-head">
          <div className="modal-title-group">
            <span className="modal-title-icon"><AgentMascot size={20} /></span>
            <div>
              <span className="modal-eyebrow">Workspace console</span>
              <div className="modal-title" id="settings-title">Settings</div>
              <p className="modal-subtitle">{adminView ? 'Configure models, keys, and integrations.' : 'Choose a provider and tune your session.'}</p>
              {adminPreview && !isAdmin && <span className="admin-preview-badge">Admin preview</span>}
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close settings"><X size={19} /></button>
        </div>

        <div className="settings-tabs" role="tablist" aria-label="Settings sections">
          <button
            type="button"
            id="settings-tab-account"
            role="tab"
            aria-selected={settingsTab === 'account'}
            aria-controls="settings-panel-account"
            className={settingsTab === 'account' ? 'active' : ''}
            onClick={() => setSettingsTab('account')}
          >
            <UserRound size={14} /> Account
          </button>
          <button
            type="button"
            id="settings-tab-general"
            role="tab"
            aria-selected={settingsTab === 'general'}
            aria-controls="settings-panel-general"
            className={settingsTab === 'general' ? 'active' : ''}
            onClick={() => setSettingsTab('general')}
          >
            <SlidersHorizontal size={14} /> General
          </button>
          <button
            type="button"
            id="settings-tab-models"
            role="tab"
            aria-selected={settingsTab === 'models'}
            aria-controls="settings-panel-models"
            className={settingsTab === 'models' ? 'active' : ''}
            onClick={() => setSettingsTab('models')}
          >
            <Brain size={14} /> Models
          </button>
          <button
            type="button"
            id="settings-tab-connections"
            role="tab"
            aria-selected={settingsTab === 'connections'}
            aria-controls="settings-panel-connections"
            className={settingsTab === 'connections' ? 'active' : ''}
            onClick={() => setSettingsTab('connections')}
          >
            <Link2 size={14} /> Connections
          </button>
          <button
            type="button"
            id="settings-tab-skills"
            role="tab"
            aria-selected={settingsTab === 'skills'}
            aria-controls="settings-panel-skills"
            className={settingsTab === 'skills' ? 'active' : ''}
            onClick={() => setSettingsTab('skills')}
          >
            <FileText size={14} /> Skills
          </button>
        </div>

        {settingsTab === 'account' ? (
          <AccountPanel
            user={user}
            settings={settings}
            theme={theme}
            onThemeChange={onThemeChange}
            onOpenConnections={() => setSettingsTab('connections')}
          />
        ) : settingsTab === 'general' || settingsTab === 'models' || settingsTab === 'connections' ? (
        <div className={`modal-body settings-grid settings-rebuild${settingsTab === 'general' ? ' general-body' : ''}${settingsTab === 'models' ? ' models-body' : ''}${settingsTab === 'connections' ? ' connections-body' : ''}`} role="tabpanel" id={`settings-panel-${settingsTab}`} aria-labelledby={`settings-tab-${settingsTab}`}>
          {settingsTab === 'models' && (
          <section className="settings-section span-2">
            <div className="section-label"><SlidersHorizontal size={14} /> AI provider</div>
            <p className="section-note">Choose the model endpoint used for this workspace. Active and configured providers appear first.</p>
            <div className="provider-grid">
              {orderedProviders.map((preset) => (
                <div key={preset.id} className={`provider-slot ${active === preset.id ? 'selected' : ''}`}>
                  <button
                    type="button"
                    className="provider-card"
                    style={{ '--provider-accent': preset.accent } as CSSProperties}
                    onClick={() => { setActive(preset.id); setTestResult(null); }}
                  >
                    <span className="provider-card-top">
                      <span className="provider-mark">{preset.short}</span>
                      {active === preset.id && <span className="provider-active-tag">Active</span>}
                    </span>
                    <span className="provider-name">{preset.name}</span>
                    <span className="provider-desc">{preset.description}</span>
                    <span className="provider-card-foot">
                      <span className={preset.hasKey ? 'provider-state ready' : 'provider-state'}>{preset.hasKey ? 'Key ready' : 'No key'}</span>
                      {customs.some((item) => item.id === preset.id) && <span className="provider-state custom">Custom</span>}
                    </span>
                    {preset.hasKey && <span className="provider-check"><Check size={12} /></span>}
                  </button>
                  {adminView && customs.some((c) => c.id === preset.id) && (
                    <button type="button" className="provider-remove" onClick={() => removeCustom(preset.id)} aria-label="Remove provider"><Trash2 size={12} /></button>
                  )}
                </div>
              ))}
              {adminView && (
                <button type="button" className="provider-add" onClick={addCustom}>
                  <Plus size={17} />
                  <span>Add custom API</span>
                  <small>/v1 endpoint</small>
                </button>
              )}
            </div>
          </section>
          )}

          {settingsTab === 'models' && !adminView && current && (
          <section className="settings-section span-2">
            <div className="section-label"><Sparkles size={14} /> {current.name} model</div>
            <p className="section-note">Pick which available model answers your requests.</p>
            <label className="field">
              <span>Selected model</span>
              <select value={models[active] || ''} onChange={(event) => setModels((prev) => ({ ...prev, [active]: event.target.value }))}>
                {(modelLists[active] || current.models || []).map((model) => (
                  <option key={model} value={model}>
                    {modelSourceLabel(model) ? `${modelSourceLabel(model)} · ${model}` : model}
                  </option>
                ))}
              </select>
            </label>
            {current.sources && current.sources.length > 0 && (
              <small>{current.sources.length} upstream provider{current.sources.length === 1 ? '' : 's'} available.</small>
            )}
          </section>
          )}

          {settingsTab === 'models' && adminView && current && (
          <section className="settings-section span-2">
            <div className="section-label"><Sparkles size={14} /> {current.name}</div>
            <p className="section-note">Manage keys, endpoint, and model routing for {current.name}.</p>
            {isCustom && (
              <div className="field-row">
                <label className="field">
                  <span>Display name</span>
                  <input value={customs.find((c) => c.id === active)?.name || ''} onChange={(event) => patchCustom({ name: event.target.value })} />
                </label>
                <label className="field">
                  <span>Protocol</span>
                  <select value={customs.find((c) => c.id === active)?.protocol || 'openai'} onChange={(event) => patchCustom({ protocol: event.target.value as CustomDraft['protocol'] })}>
                    <option value="openai">OpenAI-compatible /v1</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="gemini">Gemini</option>
                  </select>
                </label>
              </div>
            )}
            <div className="field key-failover">
              <div className="key-failover-head">
                <span><KeyRound size={13} /> API keys · automatic failover</span>
                <div className="key-failover-actions">
                  <span className="key-count">{currentKeys.length} key{currentKeys.length === 1 ? '' : 's'}</span>
                  <button type="button" className="input-action" onClick={() => setShowKey((v) => !v)} aria-label="Toggle key visibility">
                    {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                  <button type="button" className="btn btn-subtle btn-tiny" onClick={addKey}><Plus size={13} /> Add key</button>
                  <button type="button" className="btn btn-ghost btn-tiny" onClick={() => void testAllKeys()} disabled={testingKeys || currentKeys.length === 0}>
                    {testingKeys ? <Loader2 size={13} className="spin" /> : <PlugZap size={13} />} Test all
                  </button>
                </div>
              </div>
              <small>Keys are tried in order. On HTTP 429/quota the key is skipped for this run and the next key is used automatically.</small>
              <div className="key-list">
                {currentKeys.map((item, index) => {
                  const status = current.keys.find((key) => key.id === item.id);
                  return (
                    <div className={`key-row ${status?.exhausted ? 'exhausted' : ''} ${status?.active ? 'active' : ''}`} key={item.id}>
                      <span className="key-order">{index + 1}</span>
                      <input
                        className="key-label"
                        value={item.label}
                        onChange={(event) => patchKey(index, { label: event.target.value })}
                        placeholder="Key 1"
                        aria-label={`Key ${index + 1} label`}
                      />
                      <input
                        className="key-secret"
                        type={showKey ? 'text' : 'password'}
                        value={item.key}
                        onChange={(event) => patchKey(index, { key: event.target.value })}
                        onBlur={() => { if (current?.protocol === 'openai' && index === 0) void fetchModels(); }}
                        placeholder="sk-…"
                        autoComplete="off"
                        aria-label={`Key ${index + 1} secret`}
                      />
                      <div className="key-row-actions">
                        {status?.active && <span className="key-badge active">Active</span>}
                        {status?.exhausted && <span className="key-badge exhausted">Limited</span>}
                        <button type="button" className="input-action" onClick={() => moveKey(index, -1)} disabled={index === 0} aria-label="Move key up"><ArrowUp size={13} /></button>
                        <button type="button" className="input-action" onClick={() => moveKey(index, 1)} disabled={index === currentKeys.length - 1} aria-label="Move key down"><ArrowDown size={13} /></button>
                        <button type="button" className="input-action danger" onClick={() => removeKey(index)} aria-label="Remove key"><Trash2 size={13} /></button>
                      </div>
                    </div>
                  );
                })}
              </div>
              <small>Leave a masked value unchanged to keep the saved key. Reorder with the arrows.</small>
            </div>
            <div className="field-row">
              <label className="field">
                <span>Base URL</span>
                <input value={baseUrls[active] || ''} onChange={(event) => setBaseUrls((prev) => ({ ...prev, [active]: event.target.value }))} onBlur={() => { if (current?.protocol === 'openai') void fetchModels(); }} placeholder="https://api.example.com/v1" />
              </label>
              <label className="field">
                <span>Selected model</span>
                <input value={models[active] || ''} onChange={(event) => setModels((prev) => ({ ...prev, [active]: event.target.value }))} placeholder="Type or pick below" />
              </label>
            </div>

            <div className="model-picker">
              <div className="model-picker-head">
                <span><Search size={13} /> Find a model <em>{options.length} available</em></span>
                <button type="button" className="btn btn-subtle btn-tiny" onClick={fetchModels} disabled={fetchingModels || current.protocol !== 'openai'}>
                  {fetchingModels ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Fetch models
                </button>
              </div>
              <input
                className="model-search"
                value={modelQuery}
                onChange={(event) => setModelQuery(event.target.value)}
                placeholder="Search by name, provider or size…"
              />
              <div className="model-options">
                {filteredModels.length === 0 && <div className="model-empty">No models yet. Add a key and press Fetch models.</div>}
                {filteredModels.map((model) => (
                  <button
                    type="button"
                    key={model}
                    className={`model-option ${models[active] === model ? 'selected' : ''}`}
                    onClick={() => setModels((prev) => ({ ...prev, [active]: model }))}
                  >
                    <span className="model-option-copy">
                      {modelSourceLabel(model) && <span className="model-option-source">{modelSourceLabel(model)}</span>}
                      <span>{model}</span>
                    </span>
                    {models[active] === model && <Check size={13} />}
                  </button>
                ))}
              </div>
            </div>

            {current.supportsThinking && (
              <label className="toggle-row">
                <span><Brain size={15} /> Show reasoning / thinking</span>
                <input type="checkbox" checked={thinking[active]} onChange={(event) => setThinking((prev) => ({ ...prev, [active]: event.target.checked }))} />
                <span className="switch" />
              </label>
            )}
            <button type="button" className="btn btn-subtle test-btn" onClick={test} disabled={testing}>
              {testing ? <Loader2 size={15} className="spin" /> : <PlugZap size={15} />} Test connection
            </button>
            {testResult && (
              <div className={`test-result ${testResult.ok ? 'ok' : 'bad'}`}>
                {testResult.ok ? <Check size={14} /> : <AlertCircle size={14} />}{testResult.text}
              </div>
            )}
          </section>
          )}

          {settingsTab === 'general' && (
          <>
          <section className="settings-section">
            <div className="section-label"><ShieldCheck size={14} /> Behavior</div>
            <p className="section-note">Control how the agent asks before acting.</p>
            <div className="field">
              <span>Approval mode</span>
              <div className="segmented">
                {(['always', 'auto', 'readonly'] as const).map((mode) => (
                  <button type="button" key={mode} className={approvalMode === mode ? 'active' : ''} onClick={() => setApprovalMode(mode)}>
                    {mode === 'always' ? 'Ask every time' : mode === 'auto' ? 'Auto-approve' : 'Read only'}
                  </button>
                ))}
              </div>
            </div>
            <div className="field-row three">
              <label className="field"><span>Max steps</span><input type="number" min={1} max={100} value={maxSteps} onChange={(e) => setMaxSteps(Number(e.target.value))} /></label>
              <label className="field"><span>Temperature</span><input type="number" min={0} max={2} step={0.1} value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} /></label>
              <label className="field"><span>Reasoning budget</span><input type="number" min={0} max={32000} step={512} value={reasoningBudget} onChange={(e) => setReasoningBudget(Number(e.target.value))} /></label>
            </div>
            <label className="field"><span>Extra instructions</span><textarea rows={3} value={extraInstructions} onChange={(e) => setExtraInstructions(e.target.value)} placeholder="Any extra rules for the agent…" /></label>
          </section>

          <section className="settings-section">
            <div className="section-label"><FolderOpen size={14} /> Workspace</div>
            <p className="section-note">All file tools stay inside this folder.</p>
            <div className="workspace-box"><FolderOpen size={16} /><code>{settings.workspaceRoot}</code></div>
          </section>
          </>
          )}

          {settingsTab === 'connections' && (
          <section className="settings-section span-2">
            <div className="section-label"><Link2 size={14} /> Connections</div>
            <p className="section-note">Open web apps in the agent browser. Gmail uses Google OAuth.</p>
            {connectError && <div className="test-result bad" role="alert"><AlertCircle size={14} /> {connectError}</div>}
            <div className="connection-grid">
              {CONNECTIONS.map((option) => {
                const isGmail = option.id === 'gmail';
                const busy = isGmail ? gmailBusy : connecting === option.id;
                return (
                  <div className="connection-card" key={option.id} style={{ '--connection-accent': option.accent } as CSSProperties}>
                    <div className="connection-top">
                      <span className="connection-mark">{option.mark}</span>
                      <div className="connection-copy">
                        <strong>{option.name}</strong>
                        <small>{isGmail ? (gmailStatus.connected ? gmailStatus.email || 'Connected' : 'Not connected') : option.kind === 'quick' ? 'Quick open' : 'Web app'}</small>
                      </div>
                      {isGmail && <span className={`connection-state${gmailStatus.connected ? ' online' : ''}`}><span className="status-dot" />{gmailStatus.connected ? 'Live' : 'Off'}</span>}
                    </div>
                    <div className="connection-actions">
                      {isGmail ? (
                        <>
                          <button type="button" className="btn btn-primary btn-tiny" onClick={() => void startGmailOAuth()} disabled={busy}>
                            {busy ? <Loader2 size={13} className="spin" /> : <PlugZap size={13} />}
                            {gmailStatus.connected ? 'Reconnect' : 'Connect'}
                          </button>
                          {gmailStatus.connected && (
                            <button type="button" className="btn btn-ghost btn-tiny" onClick={() => void disconnectGmail()}>Disconnect</button>
                          )}
                        </>
                      ) : (
                        <button type="button" className="btn btn-subtle btn-tiny" onClick={() => void openConnection(option)} disabled={busy}>
                          {busy ? <Loader2 size={13} className="spin" /> : <ExternalLink size={13} />} Open
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
          )}
        </div>
        ) : settingsTab === 'skills' ? (
        <div className="modal-body settings-grid skills-body" role="tabpanel" id="settings-panel-skills" aria-labelledby="settings-tab-skills">
          <section className="settings-section span-2">
            <div className="section-label">
              <FileText size={14} /> Agent skills
              <button type="button" className="btn btn-ghost btn-tiny skill-refresh" onClick={() => void loadSkills()} disabled={skillLoading || skillBusy}>
                {skillLoading ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Refresh
              </button>
            </div>
            <p className="muted">Mandatory skills are always active. Seeded skills can be removed. Admin-only skills appear only for admins. Mention any skill in chat with <code>@skills/name</code>.</p>
            <div className="skill-install-grid">
              <div className="skill-install-card">
                <strong>Install files</strong>
                <small>Select a SKILL.md file or several companion files.</small>
                <input
                  ref={skillFilesRef}
                  type="file"
                  multiple
                  accept=".md,.markdown,.txt,.css"
                  disabled={skillBusy}
                  onChange={(event) => setSkillFiles(Array.from(event.target.files || []))}
                />
                {skillFiles.length > 0 && (
                  <div className="skill-file-list">
                    {skillFiles.map((file) => <span key={`${file.name}-${file.lastModified}`}>{skillFilePath(file)}</span>)}
                  </div>
                )}
                <input value={skillName} onChange={(event) => setSkillName(event.target.value)} placeholder="Skill name (optional)" disabled={skillBusy} />
                <button type="button" className="btn btn-primary btn-tiny" onClick={() => void installSkillFiles()} disabled={skillBusy || !skillFiles.length}>
                  {skillBusy ? <Loader2 size={13} className="spin" /> : <Plus size={13} />} Install files
                </button>
              </div>
              <div className="skill-install-card">
                <strong>Install archive</strong>
                <small>Upload a .zip containing SKILL.md at its root or one level down.</small>
                <input
                  ref={skillArchiveRef}
                  type="file"
                  accept=".zip"
                  disabled={skillBusy}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) void installSkillArchive(file);
                    event.target.value = '';
                  }}
                />
                <small className="muted">Maximum archive size: 10 MB.</small>
              </div>
              <div className="skill-install-card">
                <strong>Import from link</strong>
                <small>Accepts a GitHub repository, tree/blob URL, or raw markdown link.</small>
                <input value={skillUrl} onChange={(event) => setSkillUrl(event.target.value)} placeholder="https://github.com/owner/repo" disabled={skillBusy} />
                <button type="button" className="btn btn-subtle btn-tiny" onClick={() => void importSkillFromUrl()} disabled={skillBusy || !skillUrl.trim()}>
                  {skillBusy ? <Loader2 size={13} className="spin" /> : <Link2 size={13} />} Import skill
                </button>
              </div>
            </div>
            {skillError && <div className="test-result bad" role="alert"><AlertCircle size={14} /> {skillError}</div>}
            {skillNotice && <div className="test-result ok" role="status"><Check size={14} /> {skillNotice}</div>}
          </section>

          <section className="settings-section span-2">
            <div className="section-label"><Sparkles size={14} /> Installed skills</div>
            {skillLoading ? (
              <div className="skill-empty"><Loader2 size={15} className="spin" /> Loading skills…</div>
            ) : skills.length === 0 ? (
              <div className="skill-empty">No skills installed yet.</div>
            ) : (
              <div className="skill-list">
                {skills.map((skill) => (
                  <div className={`skill-card ${selectedSkill?.name === skill.name ? 'selected' : ''}`} key={`${skill.source}:${skill.name}`}>
                    <div className="skill-card-head">
                      <FileText size={15} />
                      <strong>{skill.name}</strong>
                      <span className={`skill-tier ${skill.tier}`}>{skill.tier}</span>
                      <span className={`skill-source ${skill.source}`}>{skill.source}</span>
                    </div>
                    <p>{skill.description || 'No description.'}</p>
                    <div className="skill-meta">{formatSkillSize(skill.size)} · {skill.files.length} file{skill.files.length === 1 ? '' : 's'}</div>
                    <div className="skill-actions">
                      <button type="button" className="btn btn-subtle btn-tiny" onClick={() => void previewSkill(skill.name)} disabled={skillBusy}>
                        <Eye size={13} /> Preview
                      </button>
                      {skill.source === 'user' && (
                        <a className="btn btn-ghost btn-tiny" href={api.skillDownloadUrl(skill.name)} download={`${skill.name}.zip`}>
                          <Download size={13} /> Download
                        </a>
                      )}
                      {skill.removable && skill.source === 'user' && (
                        <button type="button" className="btn btn-ghost btn-tiny danger" onClick={() => void deleteUserSkill(skill)} disabled={skillBusy}>
                          <Trash2 size={13} /> Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {selectedSkill && (
          <section className="settings-section span-2">
            <div className="section-label"><FileText size={14} /> {selectedSkill.name} <span className={`skill-tier ${selectedSkill.tier}`}>{selectedSkill.tier}</span> <span className={`skill-source ${selectedSkill.source}`}>{selectedSkill.source}</span></div>
            <textarea className="skill-preview" value={skillPreview} readOnly rows={18} />
            <small className="muted">Use <code>@skills/{selectedSkill.name}</code> in chat to request this skill explicitly.</small>
          </section>
          )}
        </div>
        ) : null}

        <div className="modal-foot">
          {canSave && error && <span className="modal-error" role="alert"><AlertCircle size={14} /> {error}</span>}
          <button type="button" className="btn btn-ghost" onClick={onClose}>{canSave ? 'Cancel' : 'Close'}</button>
          {canSave && (
            <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
              {saving ? <Loader2 size={15} className="spin" /> : <Save size={15} />} Save settings
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
