import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  BarChart3,
  BookOpen,
  Boxes,
  Check,
  Clock,
  Database,
  Download,
  Eye,
  EyeOff,
  FileText,
  Filter,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  PlugZap,
  RefreshCw,
  Save,
  ScrollText,
  Search,
  Server,
  Shield,
  ShieldCheck,
  Trash2,
  Upload,
  UserPlus,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../api';
import { formatTokenCount } from '../types';
import type {
  AdminAudit,
  AdminOverview,
  AdminUser,
  AdminSettingsSummary,
  ManagedProviderAdmin,
  ManagedProviderTestResult,
  ModelPolicy,
  PublicSettings,
  SkillDetail,
  SkillInfo,
  SkillInstallResult,
  SkillUploadFile,
  UserQuota,
} from '../types';
import ModelLogo from './ModelLogo';

type Tab = 'overview' | 'users' | 'models' | 'free-agent' | 'skills' | 'runtime' | 'gmail' | 'audit';

interface Props {
  currentUserId: string;
  onClose: () => void;
  onToast: (message: string) => void;
  onSettingsChanged?: () => void;
}

interface GmailConfig {
  configured: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  updatedAt?: string;
}

interface GmailStatus {
  connected: boolean;
  email?: string;
  scopes?: string;
  connectedAt?: string;
}

interface UserDraft {
  role: 'admin' | 'user';
  disabled: boolean;
  maxProjects: string;
  maxSessions: string;
  maxTokensHour: string;
  maxTokens5h: string;
  maxTokensDay: string;
  maxTokensMonth: string;
  maxTokensCustom: string;
  customTokensHours: string;
  password: string;
}

const EMPTY_USER_DRAFT: UserDraft = {
  role: 'user',
  disabled: false,
  maxProjects: '',
  maxSessions: '',
  maxTokensHour: '',
  maxTokens5h: '',
  maxTokensDay: '',
  maxTokensMonth: '',
  maxTokensCustom: '',
  customTokensHours: '',
  password: '',
};

interface FreeAgentKeyDraft {
  id: string;
  label: string;
  key: string;
}

interface FreeAgentSourceDraft {
  id: string;
  label: string;
  baseUrl: string;
  models: string;
  apiKeys: FreeAgentKeyDraft[];
}

interface FreeAgentDraft {
  enabled: boolean;
  visible: boolean;
  label: string;
  durationDays: number;
  expiresAt: string;
  sources: FreeAgentSourceDraft[];
}

const EMPTY_GMAIL: GmailConfig = { configured: false, clientId: '', clientSecret: '', redirectUri: '' };
const EMPTY_POLICY: ModelPolicy = { pinnedModels: [], hiddenModels: [], disabledProviders: [], quotas: {} };

function randomOpaque(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function base64url(buffer: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function formatBytes(value: number): string {
  if (!value) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(value) / Math.log(1024)));
  return `${(value / 1024 ** index).toFixed(index ? 1 : 0)} ${units[index]}`;
}

function formatUptime(seconds: number): string {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
}

function formatAt(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

function quotaPercent(value: number, max?: number | null): number | null {
  if (max == null || !Number.isFinite(max) || max <= 0) return null;
  return Math.min(100, Math.round((value / max) * 100));
}

function draftNumber(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : null;
}

function draftFromUser(user: AdminUser, quota: UserQuota): UserDraft {
  return {
    role: user.role,
    disabled: Boolean(quota.disabled),
    maxProjects: quota.maxProjects == null ? '' : String(quota.maxProjects),
    maxSessions: quota.maxSessions == null ? '' : String(quota.maxSessions),
    maxTokensHour: quota.maxTokensHour == null ? '' : String(quota.maxTokensHour),
    maxTokens5h: quota.maxTokens5h == null ? '' : String(quota.maxTokens5h),
    maxTokensDay: quota.maxTokensDay == null ? '' : String(quota.maxTokensDay),
    maxTokensMonth: quota.maxTokensMonth == null ? '' : String(quota.maxTokensMonth),
    maxTokensCustom: quota.maxTokensCustom == null ? '' : String(quota.maxTokensCustom),
    customTokensHours: quota.customTokensHours == null ? '' : String(quota.customTokensHours),
    password: '',
  };
}

function quotaFromDraft(draft: UserDraft): UserQuota {
  return {
    disabled: draft.disabled,
    maxProjects: draftNumber(draft.maxProjects),
    maxSessions: draftNumber(draft.maxSessions),
    maxTokensHour: draftNumber(draft.maxTokensHour),
    maxTokens5h: draftNumber(draft.maxTokens5h),
    maxTokensDay: draftNumber(draft.maxTokensDay),
    maxTokensMonth: draftNumber(draft.maxTokensMonth),
    maxTokensCustom: draftNumber(draft.maxTokensCustom),
    customTokensHours: draftNumber(draft.customTokensHours),
  };
}

function draftDirty(draft: UserDraft, user: AdminUser, quota: UserQuota): boolean {
  const expected = draftFromUser(user, quota);
  return (Object.keys(expected) as (keyof UserDraft)[]).some((key) => expected[key] !== draft[key]);
}

function firstTokenLimit(quota: UserQuota): number | null {
  return quota.maxTokensHour ?? quota.maxTokens5h ?? quota.maxTokensDay ?? quota.maxTokensMonth ?? quota.maxTokensCustom ?? null;
}

function toDateInput(timestamp: number | null): string {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 16);
}

function fromDateInput(value: string): number | null {
  if (!value) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? `${value}:00Z` : value;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : null;
}

function freeAgentToDraft(provider: ManagedProviderAdmin | null): FreeAgentDraft | null {
  if (!provider) return null;
  const rawSources = provider.sources?.length
    ? provider.sources
    : [{
        id: provider.id || 'legacy',
        label: provider.label,
        baseUrl: provider.baseUrl,
        models: provider.models,
        apiKeys: provider.apiKeys,
        enabled: true,
      }];
  const filtered = rawSources.length > 1 ? rawSources.filter((source) => source.id !== 'primary') : rawSources;
  const sources = filtered.length ? filtered : rawSources;
  return {
    enabled: provider.enabled,
    visible: provider.visible,
    label: provider.label,
    durationDays: provider.durationDays,
    expiresAt: toDateInput(provider.expiresAt),
    sources: sources.map((source) => ({
      id: source.id,
      label: source.label,
      baseUrl: source.baseUrl,
      models: source.models.join('\n'),
      apiKeys: source.apiKeys.length
        ? source.apiKeys.map((key) => ({ id: key.id, label: key.label, key: key.maskedKey }))
        : [{ id: randomOpaque(), label: 'Key 1', key: '' }],
    })),
  };
}

const TEXT_SKILL_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'css']);

type SkillFileReadMode = 'text' | 'base64';

function readSkillFileOnce(file: File, mode: SkillFileReadMode): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(mode === 'base64' ? (result.split(',')[1] || '') : result);
    };
    reader.onerror = () => reject(reader.error || new Error(`Could not read ${file.name}.`));
    if (mode === 'base64') reader.readAsDataURL(file);
    else reader.readAsText(file);
  });
}

function skillReadErrorMessage(file: File, error: unknown): Error {
  const label = file.webkitRelativePath || file.name;
  const detail = error instanceof Error ? error.message : String(error);
  const notReadable = (error instanceof DOMException && error.name === 'NotReadableError')
    || /requested file could not be read/i.test(detail);
  const reason = notReadable
    ? 'The file is locked, still syncing from cloud storage, or was moved after selection. Close it in other apps, copy it to a local folder, then choose it again.'
    : detail;
  return new Error(`Could not read "${label}". ${reason}`);
}

async function readSkillFile(file: File, mode: SkillFileReadMode): Promise<string> {
  try {
    return await readSkillFileOnce(file, mode);
  } catch {
    await new Promise((resolve) => setTimeout(resolve, 180));
    try {
      return await readSkillFileOnce(file, mode);
    } catch (second) {
      throw skillReadErrorMessage(file, second);
    }
  }
}

function skillFileToBase64(file: File): Promise<string> {
  return readSkillFile(file, 'base64');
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

export default function AdminDashboard({ currentUserId, onClose, onToast, onSettingsChanged }: Props) {
  const [tab, setTab] = useState<Tab>('overview');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [publicSettings, setPublicSettings] = useState<PublicSettings | null>(null);
  const [freeAgent, setFreeAgent] = useState<ManagedProviderAdmin | null>(null);
  const [freeAgentDraft, setFreeAgentDraft] = useState<FreeAgentDraft | null>(null);
  const [freeAgentBusy, setFreeAgentBusy] = useState(false);
  const [freeAgentResult, setFreeAgentResult] = useState('');
  const [policy, setPolicy] = useState<ModelPolicy>(EMPTY_POLICY);
  const [runtime, setRuntime] = useState<AdminSettingsSummary | null>(null);
  const [audit, setAudit] = useState<AdminAudit[]>([]);
  const [userDrafts, setUserDrafts] = useState<Record<string, UserDraft>>({});
  const [userQuery, setUserQuery] = useState('');
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>([]);
  const [bulkOpen, setBulkOpen] = useState(false);
  const [bulkDraft, setBulkDraft] = useState<UserDraft>({ ...EMPTY_USER_DRAFT });
  const [createUserOpen, setCreateUserOpen] = useState(false);
  const [createUsername, setCreateUsername] = useState('');
  const [createPassword, setCreatePassword] = useState('');
  const [createRole, setCreateRole] = useState<'admin' | 'user'>('user');
  const [createError, setCreateError] = useState('');
  const [pinDraft, setPinDraft] = useState('');
  const [hideDraft, setHideDraft] = useState('');
  const [gmailConfig, setGmailConfig] = useState<GmailConfig>(EMPTY_GMAIL);
  const [gmailStatus, setGmailStatus] = useState<GmailStatus>({ connected: false });
  const [oauthSecret, setOauthSecret] = useState('');
  const [revealSecret, setRevealSecret] = useState(false);
  const [gmailBusy, setGmailBusy] = useState(false);
  const [gmailMessage, setGmailMessage] = useState('');
  const [gmailMessageTone, setGmailMessageTone] = useState<'ok' | 'error'>('ok');
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [skillFilter, setSkillFilter] = useState<'all' | SkillInfo['tier']>('all');
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillError, setSkillError] = useState('');
  const [skillNotice, setSkillNotice] = useState('');
  const [selectedSkill, setSelectedSkill] = useState<SkillDetail | null>(null);
  const [skillPreview, setSkillPreview] = useState('');
  const [skillName, setSkillName] = useState('');
  const [skillUrl, setSkillUrl] = useState('');
  const [skillFiles, setSkillFiles] = useState<File[]>([]);
  const oauthTimer = useRef<number | null>(null);
  const skillFilesRef = useRef<HTMLInputElement | null>(null);
  const skillArchiveRef = useRef<HTMLInputElement | null>(null);

  const providers = useMemo(
    () => [
      ...(publicSettings?.freeAgent ? [publicSettings.freeAgent] : []),
      ...(publicSettings?.presets || []),
      ...(publicSettings?.customProviders || []),
    ],
    [publicSettings],
  );
  const allModels = useMemo(
    () => [...new Set(providers.flatMap((provider) => [provider.model, ...provider.models]).filter(Boolean))].sort(),
    [providers],
  );
  const filteredSkills = useMemo(
    () => skillFilter === 'all' ? skills : skills.filter((skill) => skill.tier === skillFilter),
    [skills, skillFilter],
  );
  const skillCounts = useMemo(() => ({
    all: skills.length,
    mandatory: skills.filter((skill) => skill.tier === 'mandatory').length,
    default: skills.filter((skill) => skill.tier === 'default').length,
    admin: skills.filter((skill) => skill.tier === 'admin').length,
    user: skills.filter((skill) => skill.tier === 'user').length,
  }), [skills]);
  const filteredUsers = useMemo(() => {
    const query = userQuery.trim().toLowerCase();
    if (!overview) return [];
    if (!query) return overview.users;
    return overview.users.filter((user) => (
      user.username.toLowerCase().includes(query)
      || user.id.toLowerCase().includes(query)
      || user.role.includes(query)
    ));
  }, [overview, userQuery]);
  const userStats = useMemo(() => {
    const users = overview?.users || [];
    return {
      active: users.filter((user) => !user.quota?.disabled).length,
      admins: users.filter((user) => user.role === 'admin').length,
      limited: users.filter((user) => {
        const quota = overview?.policy.quotas[user.id] || user.quota || {};
        return quota.maxProjects != null || quota.maxSessions != null || firstTokenLimit(quota) != null;
      }).length,
      sessions: users.reduce((total, user) => total + user.usage.sessions, 0),
      tokens: users.reduce((total, user) => total + (user.usage.tokens || 0), 0),
    };
  }, [overview]);
  const quotaForUser = useCallback((user: AdminUser): UserQuota => (
    overview?.policy.quotas[user.id] || user.quota || {}
  ), [overview]);
  const selectedUser = overview?.users.find((user) => user.id === selectedUserId) || null;
  const selectedDraft = selectedUser ? userDrafts[selectedUser.id] : undefined;

  const reload = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [nextOverview, nextSettings, nextFreeAgent, nextAudit, nextGmail, nextGmailStatus, nextSkills] = await Promise.all([
        api.adminOverview(),
        api.getSettings(),
        api.adminFreeAgent(),
        api.adminAudit(),
        api.gmailOAuthConfig(),
        api.gmailConnection(),
        api.listSkills(),
      ]);
      setOverview(nextOverview);
      setPolicy(nextOverview.policy);
      setRuntime(nextOverview.settings);
      setPublicSettings(nextSettings);
      setFreeAgent(nextFreeAgent.provider);
      setFreeAgentDraft(freeAgentToDraft(nextFreeAgent.provider));
      setAudit(nextAudit.entries);
      setGmailConfig(nextGmail);
      setGmailStatus(nextGmailStatus);
      setSkills(nextSkills.skills);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    return () => {
      if (oauthTimer.current !== null) window.clearInterval(oauthTimer.current);
    };
  }, [reload]);

  useEffect(() => {
    if (!overview) return;
    setUserDrafts(Object.fromEntries(overview.users.map((user) => {
      const quota = overview.policy.quotas[user.id] || user.quota || {};
      return [user.id, draftFromUser(user, quota)];
    })));
    setSelectedUserIds((current) => current.filter((id) => overview.users.some((user) => user.id === id)));
  }, [overview]);

  const runSave = async (action: () => Promise<void>, success: string) => {
    setSaving(true);
    setError('');
    try {
      await action();
      onToast(success);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const patchUserDraft = (id: string, patch: Partial<UserDraft>) => {
    setUserDrafts((current) => current[id] ? { ...current, [id]: { ...current[id], ...patch } } : current);
  };

  const patchBulkDraft = (patch: Partial<UserDraft>) => {
    setBulkDraft((current) => ({ ...current, ...patch }));
  };

  const toggleUserSelection = (id: string) => {
    setSelectedUserIds((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  };

  const savePolicy = () => runSave(async () => {
    const result = await api.adminModelPolicy(policy);
    setPolicy(result.policy);
    await reload();
    onSettingsChanged?.();
  }, 'Model policy saved.');

  const patchFreeAgent = (patch: Partial<FreeAgentDraft>) => {
    setFreeAgentDraft((current) => {
      if (!current) return current;
      const next = { ...current, ...patch };
      if (patch.durationDays !== undefined && patch.expiresAt === undefined) {
        const days = Math.max(1, Math.round(Number(patch.durationDays) || 7));
        next.expiresAt = toDateInput(Date.now() + days * 24 * 60 * 60 * 1000);
      }
      return next;
    });
  };

  const patchFreeAgentSource = (index: number, patch: Partial<FreeAgentSourceDraft>) => {
    setFreeAgentDraft((current) => {
      if (!current) return current;
      const sources = current.sources.map((source, sourceIndex) => sourceIndex === index ? { ...source, ...patch } : source);
      return { ...current, sources };
    });
  };

  const patchFreeAgentKey = (sourceIndex: number, keyIndex: number, patch: Partial<FreeAgentKeyDraft>) => {
    setFreeAgentDraft((current) => {
      if (!current) return current;
      const sources = current.sources.map((source, index) => index === sourceIndex
        ? { ...source, apiKeys: source.apiKeys.map((key, index) => index === keyIndex ? { ...key, ...patch } : key) }
        : source);
      return { ...current, sources };
    });
  };

  const setFreeAgentExpiryToMonthEnd = () => {
    const now = new Date();
    const lastDay = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const day = Math.min(30, lastDay);
    const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), day, 23, 59, 0, 0));
    patchFreeAgent({ expiresAt: target.toISOString().slice(0, 16) });
  };

  const saveFreeAgent = () => {
    if (!freeAgentDraft) return;
    void runSave(async () => {
      const result = await api.adminSaveFreeAgent({
        enabled: freeAgentDraft.enabled,
        visible: freeAgentDraft.visible,
        label: freeAgentDraft.label.trim() || 'Free Agent',
        sources: freeAgentDraft.sources.map((source) => ({
          id: source.id,
          label: source.label.trim() || 'Upstream',
          baseUrl: source.baseUrl.trim(),
          models: source.models.split('\n').map((model) => model.trim()).filter(Boolean),
          apiKeys: source.apiKeys.map((key) => ({
            id: key.id,
            label: key.label.trim() || 'API key',
            key: key.key,
          })),
        })),
        durationDays: Math.max(1, Math.round(Number(freeAgentDraft.durationDays) || 7)),
        expiresAt: fromDateInput(freeAgentDraft.expiresAt),
      });
      setFreeAgent(result.provider);
      setFreeAgentDraft(freeAgentToDraft(result.provider));
      await reload();
      onSettingsChanged?.();
    }, 'Free Agent settings saved.');
  };

  const formatFreeAgentResults = (results: ManagedProviderTestResult[]) => {
    if (!results.length) return 'No active API keys to test.';
    return results.map((result) => `${result.label}: ${result.ok ? 'OK' : result.error || 'Failed'}`).join('\n');
  };

  const testFreeAgent = async () => {
    setFreeAgentBusy(true);
    setError('');
    setFreeAgentResult('');
    try {
      const result = await api.adminTestFreeAgent();
      setFreeAgentResult(formatFreeAgentResults(result.results));
      setFreeAgent(result.provider);
      setFreeAgentDraft(freeAgentToDraft(result.provider));
      await reload();
      onSettingsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFreeAgentBusy(false);
    }
  };

  const resetFreeAgentKeys = async () => {
    setFreeAgentBusy(true);
    setError('');
    setFreeAgentResult('');
    try {
      const result = await api.adminResetFreeAgentKeys();
      setFreeAgent(result.provider);
      setFreeAgentDraft(freeAgentToDraft(result.provider));
      setFreeAgentResult('Blocked keys reset.');
      await reload();
      onSettingsChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setFreeAgentBusy(false);
    }
  };

  const toggleProvider = (id: string) => {
    setPolicy((current) => ({
      ...current,
      disabledProviders: current.disabledProviders.includes(id)
        ? current.disabledProviders.filter((item) => item !== id)
        : [...current.disabledProviders, id],
    }));
  };

  const toggleModel = (field: 'pinnedModels' | 'hiddenModels', model: string) => {
    setPolicy((current) => ({
      ...current,
      [field]: current[field].includes(model)
        ? current[field].filter((item) => item !== model)
        : [...current[field], model],
    }));
  };

  const addModel = (field: 'pinnedModels' | 'hiddenModels', value: string) => {
    const model = value.trim();
    if (!model) return;
    setPolicy((current) => ({
      ...current,
      [field]: current[field].includes(model) ? current[field] : [...current[field], model],
    }));
    if (field === 'pinnedModels') setPinDraft('');
    else setHideDraft('');
  };

  const saveRuntime = () => {
    if (!runtime) return;
    void runSave(async () => {
      await api.adminSettings({
        activeProvider: runtime.activeProvider,
        workspaceRoot: runtime.workspaceRoot,
        approvalMode: runtime.approvalMode,
        maxSteps: runtime.maxSteps,
        temperature: runtime.temperature,
        reasoningBudget: runtime.reasoningBudget,
        extraInstructions: runtime.extraInstructions,
      });
      await reload();
      onSettingsChanged?.();
    }, 'Runtime settings saved.');
  };

  const updateUser = (id: string) => {
    const draft = userDrafts[id];
    if (!draft) return;
    void runSave(async () => {
      await api.adminUpdateUser(id, draft.role, quotaFromDraft(draft));
      if (draft.password) await api.adminUpdateUserPassword(id, draft.password);
      await reload();
    }, 'User updated.');
  };

  const createAccount = () => {
    if (createUsername.trim().length < 3 || createPassword.length < 8) {
      setCreateError('Username needs at least 3 characters and password at least 8.');
      return;
    }
    void runSave(async () => {
      await api.adminCreateUser(createUsername, createPassword, createRole);
      setCreateUserOpen(false);
      setCreateUsername('');
      setCreatePassword('');
      setCreateRole('user');
      setCreateError('');
      await reload();
    }, 'User created.');
  };

  const removeUser = (id: string, username: string) => {
    if (!window.confirm(`Delete ${username} and all of their workspace data?`)) return;
    void runSave(async () => {
      await api.adminDeleteUser(id);
      await reload();
    }, 'User deleted.');
  };

  const applyBulkLimits = () => {
    if (!selectedUserIds.length) return;
    const quota = quotaFromDraft(bulkDraft);
    const count = selectedUserIds.length;
    void runSave(async () => {
      for (const id of selectedUserIds) {
        const user = overview?.users.find((item) => item.id === id);
        if (!user || id === currentUserId) continue;
        await api.adminUpdateUser(id, user.role, { ...quota, disabled: Boolean(user.quota?.disabled) });
      }
      setSelectedUserIds([]);
      setBulkOpen(false);
      await reload();
    }, `Limits applied to ${count} ${count === 1 ? 'user' : 'users'}.`);
  };

  const saveGmail = () => runSave(async () => {
    const config = await api.saveGmailOAuthConfig(gmailConfig.clientId, oauthSecret);
    setGmailConfig(config);
    setOauthSecret('');
  }, 'Gmail OAuth config saved.');

  const clearGmail = () => runSave(async () => {
    await api.clearGmailOAuthConfig();
    setGmailConfig(EMPTY_GMAIL);
    setOauthSecret('');
    setRevealSecret(false);
  }, 'Gmail OAuth config cleared.');

  const testGmail = () => runSave(async () => {
    const result = await api.testGmailConnection();
    setGmailStatus({ ...gmailStatus, connected: true, email: result.email });
  }, 'Gmail connection works.');

  const startGmailOAuth = async () => {
    setError('');
    setGmailMessage('');
    setGmailMessageTone('ok');
    if (!gmailConfig.configured) {
      setGmailMessage('Gmail OAuth is not configured; save a Client ID and Secret first.');
      setGmailMessageTone('error');
      return;
    }
    if (!globalThis.crypto?.subtle) {
      setGmailMessage('OAuth requires HTTPS or localhost for cryptographic PKCE.');
      setGmailMessageTone('error');
      return;
    }
    setGmailBusy(true);
    try {
      const verifier = randomOpaque();
      const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      const state = randomOpaque();
      const { url } = await api.gmailOAuthUrl(state, challenge);
      localStorage.setItem('aw.oauth.gmail.pending', JSON.stringify({ state, verifier }));
      localStorage.removeItem('aw.oauth.gmail.callback');
      const popup = window.open(url, 'gmail-oauth', 'width=520,height=680');
      if (!popup) throw new Error('Allow pop-ups to complete Google consent.');
      setGmailMessage('Complete sign-in and consent in the Google window.');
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
            setGmailMessage('Exchanging the authorization code…');
            const status = await api.exchangeGmailCode(payload.code, verifier);
            setGmailStatus(status);
            setGmailMessage(status.email ? `Connected ${status.email}` : 'Gmail connected.');
          } catch (err) {
            if (oauthTimer.current !== null) window.clearInterval(oauthTimer.current);
            oauthTimer.current = null;
            localStorage.removeItem('aw.oauth.gmail.callback');
            localStorage.removeItem('aw.oauth.gmail.pending');
            setGmailMessage(err instanceof Error ? err.message : String(err));
            setGmailMessageTone('error');
          } finally {
            if (oauthTimer.current === null) setGmailBusy(false);
          }
        })();
      }, 600);
    } catch (err) {
      setGmailMessage(err instanceof Error ? err.message : String(err));
      setGmailMessageTone('error');
      setGmailBusy(false);
    }
  };

  const clearAudit = () => runSave(async () => {
    await api.clearAdminAudit();
    setAudit([]);
    await reload();
  }, 'Audit history cleared.');

  const loadSkills = async () => {
    setSkillBusy(true);
    setSkillError('');
    try {
      const result = await api.listSkills();
      setSkills(result.skills);
      setSkillNotice(`Loaded ${result.skills.length} skills.`);
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  const applySkillResult = (result: SkillInstallResult, message: string) => {
    setSkills(result.skills);
    setSelectedSkill(result.skill);
    setSkillPreview(result.skill.content);
    setSkillNotice(message);
    setSkillError('');
    setSkillFiles([]);
    setSkillName('');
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
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : String(err));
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
          content: await readSkillFile(file, isText ? 'text' : 'base64'),
          encoding: isText ? 'utf8' : 'base64',
        };
      }));
      const result = await api.installSkillFiles(files, skillName.trim() || skillSuggestedName(skillFiles) || undefined);
      applySkillResult(result, `Installed skill ${result.skill.name}.`);
      onToast(`Installed skill ${result.skill.name}.`);
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  const installSkillArchive = async (file: File) => {
    setSkillBusy(true);
    setSkillError('');
    setSkillNotice('');
    try {
      const archive = await skillFileToBase64(file);
      const result = await api.installSkillArchive(archive, skillName.trim() || skillSuggestedName([], file) || undefined);
      applySkillResult(result, `Installed skill ${result.skill.name} from archive.`);
      onToast(`Installed skill ${result.skill.name}.`);
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : String(err));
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
      onToast(`Imported skill ${result.skill.name}.`);
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  const deleteUserSkill = async (skill: SkillInfo) => {
    if (skill.source !== 'user' || !skill.removable) return;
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
      onToast(`Deleted skill ${skill.name}.`);
    } catch (err) {
      setSkillError(err instanceof Error ? err.message : String(err));
    } finally {
      setSkillBusy(false);
    }
  };

  const tabs: Array<{ id: Tab; label: string; icon: typeof Activity }> = [
    { id: 'overview', label: 'Overview', icon: BarChart3 },
    { id: 'users', label: 'Users', icon: Users },
    { id: 'models', label: 'Models', icon: Boxes },
    { id: 'free-agent', label: 'Free Agent', icon: Globe },
    { id: 'skills', label: 'Skills', icon: BookOpen },
    { id: 'runtime', label: 'Runtime', icon: Server },
    { id: 'gmail', label: 'Gmail OAuth', icon: ShieldCheck },
    { id: 'audit', label: 'Audit', icon: ScrollText },
  ];

  const renderUserFields = (draft: UserDraft, patch: (patch: Partial<UserDraft>) => void, includeAccount: boolean, isSelf = false) => (
    <div className="admin-user-fields">
      {includeAccount && (
        <>
          <label>
            <span>Role</span>
            <select aria-label="Role" value={draft.role} disabled={isSelf} onChange={(event) => patch({ role: event.target.value as 'admin' | 'user' })}>
              <option value="user">User</option><option value="admin">Admin</option>
            </select>
          </label>
          <label className="admin-user-toggle">
            <span>Disabled</span>
            <span className="admin-check"><input type="checkbox" checked={draft.disabled} disabled={isSelf} aria-label="Disabled" onChange={(event) => patch({ disabled: event.target.checked })} /> Block sign-in and agent use</span>
          </label>
        </>
      )}
      <label><span>Max projects</span><input type="number" min={0} max={10000} aria-label="Max projects" value={draft.maxProjects} placeholder="Unlimited" onChange={(event) => patch({ maxProjects: event.target.value })} /></label>
      <label><span>Max chats</span><input type="number" min={0} max={10000} aria-label="Max chats" value={draft.maxSessions} placeholder="Unlimited" onChange={(event) => patch({ maxSessions: event.target.value })} /></label>
      <label><span>Tokens / hour</span><input type="number" min={0} aria-label="Tokens per hour" value={draft.maxTokensHour} placeholder="Unlimited" onChange={(event) => patch({ maxTokensHour: event.target.value })} /></label>
      <label><span>Tokens / 5 hours</span><input type="number" min={0} aria-label="Tokens per 5 hours" value={draft.maxTokens5h} placeholder="Unlimited" onChange={(event) => patch({ maxTokens5h: event.target.value })} /></label>
      <label><span>Tokens / day</span><input type="number" min={0} aria-label="Tokens per day" value={draft.maxTokensDay} placeholder="Unlimited" onChange={(event) => patch({ maxTokensDay: event.target.value })} /></label>
      <label><span>Tokens / month</span><input type="number" min={0} aria-label="Tokens per month" value={draft.maxTokensMonth} placeholder="Unlimited" onChange={(event) => patch({ maxTokensMonth: event.target.value })} /></label>
      <label><span>Custom token limit</span><input type="number" min={0} aria-label="Custom token limit" value={draft.maxTokensCustom} placeholder="Unlimited" onChange={(event) => patch({ maxTokensCustom: event.target.value })} /></label>
      <label><span>Custom window (hours)</span><input type="number" min={1} max={8760} aria-label="Custom window hours" value={draft.customTokensHours} placeholder="e.g. 12" onChange={(event) => patch({ customTokensHours: event.target.value })} /></label>
      {includeAccount && (
        <label className="admin-user-password">
          <span>New password</span>
          <input type="password" aria-label="New password" value={draft.password} placeholder="Leave blank to keep" onChange={(event) => patch({ password: event.target.value })} />
        </label>
      )}
    </div>
  );

  if (loading && !overview) {
    return (
      <div className="admin-page admin-loading" aria-live="polite">
        <div className="admin-loading-card">
          <div className="admin-loading-mark"><Shield size={20} /></div>
          <strong>Loading admin dashboard</strong>
          <span>Collecting workspace health, accounts, and runtime state.</span>
          <div className="admin-skeleton-stats">
            {[0, 1, 2, 3].map((item) => <div key={item} className="admin-skeleton-stat"><i /><b /><small /></div>)}
          </div>
          <div className="admin-skeleton-panel"><i /><i /><i /></div>
        </div>
      </div>
    );
  }

  return (
    <div className="admin-page">
      <header className="admin-header">
        <div className="admin-header-inner">
          <div className="admin-heading">
            <span className="admin-heading-icon"><Shield size={18} /></span>
            <div>
              <span className="admin-eyebrow">Workspace control</span>
              <h1>Admin dashboard</h1>
            </div>
          </div>
          <div className="admin-header-actions">
            <button type="button" className="btn btn-ghost btn-tiny" onClick={onClose}><ArrowLeft size={14} /> Back to chat</button>
            <button type="button" className="icon-btn" onClick={() => void reload()} title="Refresh" aria-label="Refresh"><RefreshCw size={16} /></button>
          </div>
        </div>
      </header>
      {error && (
        <div className="admin-error" role="alert">
          <AlertCircle size={14} /> <span>{error}</span>
          <button type="button" className="btn btn-subtle btn-tiny" onClick={() => void reload()}>Retry</button>
        </div>
      )}
      <div className="admin-shell">
        <nav className="admin-nav" aria-label="Admin sections">
          <span className="admin-nav-label">Sections</span>
          {tabs.map((item) => (
            <button
              type="button"
              key={item.id}
              className={tab === item.id ? 'active' : ''}
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => setTab(item.id)}
            >
              <item.icon size={16} /> <span>{item.label}</span>
            </button>
          ))}
          <div className="admin-nav-foot"><span className="live-dot online" /> Server online</div>
        </nav>
        <main className="admin-content">
          {tab === 'overview' && overview && (
            <section className="admin-section" aria-labelledby="admin-overview-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">Overview</span>
                  <h2 id="admin-overview-title">Workspace health</h2>
                  <p>Health, access, and usage across every account on this server.</p>
                </div>
                <span className="admin-healthy"><span className="live-dot online" /> Operational</span>
              </div>
              <div className="admin-stats">
                {[
                  { icon: Users, label: 'Users', value: overview.totals.users, detail: `${overview.totals.admins} admins` },
                  { icon: Boxes, label: 'Projects', value: overview.totals.projects, detail: 'Across all users' },
                  { icon: Activity, label: 'Chats', value: overview.totals.sessions, detail: `${overview.runs.count} running now` },
                  { icon: Zap, label: 'Tokens', value: formatTokenCount(overview.totals.tokens), detail: 'All-time usage' },
                  { icon: Database, label: 'Storage', value: formatBytes(overview.totals.storageBytes), detail: 'Workspace data' },
                  { icon: BookOpen, label: 'Skills', value: skillCounts.all, detail: `${skillCounts.admin} admin-only` },
                ].map((stat, index) => (
                  <div className={`admin-stat${index === 0 ? ' primary' : ''}`} key={stat.label}>
                    <span className="admin-stat-icon"><stat.icon size={16} /></span>
                    <span className="admin-stat-label">{stat.label}</span>
                    <strong>{stat.value}</strong>
                    <small title={stat.detail}>{stat.detail}</small>
                  </div>
                ))}
              </div>
              <div className="admin-columns">
                <div className="admin-card">
                  <div className="admin-card-head">
                    <div><h3>Runtime defaults</h3><p>Active configuration used by new sessions.</p></div>
                    <span className="admin-count">Server</span>
                  </div>
                  <dl className="admin-details">
                    <div><dt>Active provider</dt><dd title={overview.settings.activeProvider}>{providers.find((provider) => provider.id === overview.settings.activeProvider)?.name || overview.settings.activeProvider}</dd></div>
                    <div><dt>Approval</dt><dd>{overview.settings.approvalMode}</dd></div>
                    <div><dt>Max steps</dt><dd>{overview.settings.maxSteps}</dd></div>
                    <div><dt>Workspace</dt><dd className="truncate" title={overview.settings.workspaceRoot}>{overview.settings.workspaceRoot}</dd></div>
                  </dl>
                  <div className="admin-meta-row">
                    <span className="admin-meta-item">Uptime <b>{formatUptime(overview.uptime)}</b></span>
                    <span className="admin-meta-item">Audit events <b>{overview.auditCount}</b></span>
                  </div>
                </div>
                <div className="admin-card">
                  <div className="admin-card-head">
                    <div><h3>Active runs</h3><p>Agent processes running right now.</p></div>
                    <span className="admin-count">{overview.runs.active.length}</span>
                  </div>
                  {overview.runs.active.length ? (
                    <div className="admin-run-list">
                      {overview.runs.active.map((id) => (
                        <div className="admin-run" key={id}><span className="live-dot online" /> <span className="truncate" title={id}>{id}</span></div>
                      ))}
                    </div>
                  ) : (
                    <div className="admin-empty"><Zap size={18} /><span>No agent is running right now.</span></div>
                  )}
                </div>
                <div className="admin-card">
                  <div className="admin-card-head">
                    <div><h3>Token leaders</h3><p>Accounts with the highest all-time usage.</p></div>
                    <span className="admin-count">Top 5</span>
                  </div>
                  {overview.users.some((user) => (user.usage.tokens || 0) > 0) ? (
                    <div className="admin-user-ranking">
                      {[...overview.users].sort((a, b) => (b.usage.tokens || 0) - (a.usage.tokens || 0)).slice(0, 5).map((user, index) => (
                        <div className="admin-user-rank" key={user.id}>
                          <span>{index + 1}</span>
                          <strong title={user.username}>{user.username}</strong>
                          <b>{formatTokenCount(user.usage.tokens || 0)}</b>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="admin-empty compact"><Activity size={15} /><span>No token usage recorded yet.</span></div>
                  )}
                </div>
              </div>
            </section>
          )}

          {tab === 'users' && overview && (
            <section className="admin-section" aria-labelledby="admin-users-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">Accounts</span>
                  <h2 id="admin-users-title">Users</h2>
                  <p>Review usage at a glance, then open a user to change access and limits.</p>
                </div>
                <div className="admin-user-tools">
                  <label className="admin-user-search">
                    <Search size={14} />
                    <input
                      type="search"
                      value={userQuery}
                      placeholder="Search users"
                      aria-label="Search users"
                      onChange={(event) => setUserQuery(event.target.value)}
                    />
                  </label>
                  <button type="button" className="btn btn-primary btn-tiny" onClick={() => { setCreateUserOpen(true); setCreateError(''); }}><UserPlus size={13} /> Create user</button>
                  <button type="button" className="btn btn-subtle btn-tiny" disabled={!selectedUserIds.length} onClick={() => setBulkOpen(true)}><Zap size={13} /> Bulk limits {selectedUserIds.length ? `(${selectedUserIds.length})` : ''}</button>
                  <button type="button" className="btn btn-subtle btn-tiny" onClick={() => setTab('audit')}><ScrollText size={13} /> Audit</button>
                  <span className="admin-count">{filteredUsers.length} shown</span>
                </div>
              </div>
              <div className="admin-user-summary">
                <div className="admin-user-summary-card"><Users size={15} /><span>Accounts</span><strong>{overview.users.length}</strong></div>
                <div className="admin-user-summary-card"><Activity size={15} /><span>Active</span><strong>{userStats.active}</strong></div>
                <div className="admin-user-summary-card"><ShieldCheck size={15} /><span>Admins</span><strong>{userStats.admins}</strong></div>
                <div className="admin-user-summary-card"><Lock size={15} /><span>Limited</span><strong>{userStats.limited}</strong></div>
                <div className="admin-user-summary-card"><Zap size={15} /><span>Tokens</span><strong>{formatTokenCount(userStats.tokens)}</strong></div>
              </div>
              {filteredUsers.length ? (
                <div className="admin-user-list">
                  <div className="admin-user-list-head">
                    <label className="admin-user-row-check">
                      <input
                        type="checkbox"
                        aria-label="Select all users"
                        checked={filteredUsers.some((user) => user.id !== currentUserId) && filteredUsers.filter((user) => user.id !== currentUserId).every((user) => selectedUserIds.includes(user.id))}
                        onChange={(event) => setSelectedUserIds(event.target.checked ? filteredUsers.filter((user) => user.id !== currentUserId).map((user) => user.id) : [])}
                      />
                    </label>
                    <span>User</span>
                    <span>Status</span>
                    <span>Usage</span>
                    <span>Limits</span>
                    <span />
                  </div>
                  {filteredUsers.map((user) => {
                    const draft = userDrafts[user.id];
                    if (!draft) return null;
                    const isSelf = user.id === currentUserId;
                    const quota = quotaForUser(user);
                    const dirty = draftDirty(draft, user, quota);
                    const tokenLimit = firstTokenLimit(quota);
                    return (
                      <div className={`admin-user-row${quota.disabled ? ' is-disabled' : ''}${isSelf ? ' is-self' : ''}`} key={user.id}>
                        <label className="admin-user-row-check">
                          <input type="checkbox" aria-label={`Select ${user.username}`} checked={selectedUserIds.includes(user.id)} disabled={isSelf} onChange={() => toggleUserSelection(user.id)} />
                        </label>
                        <div className="admin-user-row-identity">
                          <span className="admin-user-avatar">{user.username.slice(0, 2).toUpperCase()}</span>
                          <span className="admin-user-copy">
                            <strong title={user.username}>{user.username}</strong>
                            <small title={user.id}>{isSelf ? 'You · ' : ''}{user.id.slice(0, 12)}…</small>
                          </span>
                        </div>
                        <div className="admin-user-badges">
                          {dirty && <span className="admin-user-badge dirty">Unsaved</span>}
                          <span className={`admin-user-badge role${user.role === 'admin' ? ' admin' : ''}`}>{user.role}</span>
                          <span className={`admin-state${quota.disabled ? ' paused' : ''}`}><span className="admin-state-dot" /> {quota.disabled ? 'Disabled' : 'Active'}</span>
                        </div>
                        <div className="admin-user-row-metrics">
                          <span><b>{user.usage.projects}</b> projects</span>
                          <span><b>{user.usage.sessions}</b> chats</span>
                          <span><b>{formatTokenCount(user.usage.tokens || 0)}</b> tokens</span>
                        </div>
                        <div className="admin-user-row-limits">
                          <span>Projects <b>{quota.maxProjects == null ? '∞' : quota.maxProjects}</b></span>
                          <span>Chats <b>{quota.maxSessions == null ? '∞' : quota.maxSessions}</b></span>
                          <span>Tokens <b>{tokenLimit == null ? '∞' : formatTokenCount(tokenLimit)}</b></span>
                        </div>
                        <button type="button" className="btn btn-subtle btn-tiny" onClick={() => setSelectedUserId(user.id)}>Manage</button>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="admin-empty"><Filter size={18} /><span>No users match “{userQuery}”.</span></div>
              )}
            </section>
          )}

          {tab === 'models' && (
            <section className="admin-section" aria-labelledby="admin-models-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">Catalog</span>
                  <h2 id="admin-models-title">Model policy</h2>
                  <p>Pin, hide, and disable models for every user on this server.</p>
                </div>
                <button type="button" className="btn btn-primary btn-tiny" disabled={saving} onClick={() => void savePolicy()}>{saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save policy</button>
              </div>
              <div className="admin-card">
                <div className="admin-card-head">
                  <div><h3><Boxes size={15} /> Providers</h3><p>Connection availability across the workspace.</p></div>
                  <span className="admin-count">{providers.length}</span>
                </div>
                <div className="admin-provider-grid">
                  {providers.map((provider) => {
                    const disabled = policy.disabledProviders.includes(provider.id);
                    return (
                      <div className={`admin-provider${disabled ? ' disabled' : ''}`} key={provider.id} style={{ '--connection-accent': provider.accent } as CSSProperties}>
                        <div className="admin-provider-head">
                          <ModelLogo provider={provider.id} model={provider.model} accent={provider.accent} size={26} />
                          <span className="admin-provider-copy"><strong title={provider.name}>{provider.name}</strong><small title={provider.model}>{provider.model}</small></span>
                          <button type="button" className={`admin-mini-toggle${disabled ? '' : ' active'}`} aria-pressed={!disabled} onClick={() => toggleProvider(provider.id)}>{disabled ? 'Disabled' : 'Enabled'}</button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
              <div className="admin-columns">
                <div className="admin-card">
                  <div className="admin-card-head">
                    <div><h3><Zap size={15} /> Pinned models</h3><p>Shown first in the workspace model picker.</p></div>
                    <span className="admin-count">{policy.pinnedModels.length}</span>
                  </div>
                  <div className="admin-chip-row">
                    {policy.pinnedModels.map((model) => <button type="button" key={model} className="admin-chip active" title={`Remove ${model}`} onClick={() => toggleModel('pinnedModels', model)}>{model}<X size={11} /></button>)}
                    {!policy.pinnedModels.length && <div className="admin-empty compact"><Zap size={15} /><span>No pinned models yet.</span></div>}
                  </div>
                  <div className="admin-inline-input"><input aria-label="Model to pin" value={pinDraft} placeholder="provider/model" onChange={(event) => setPinDraft(event.target.value)} /><button type="button" className="btn btn-subtle btn-tiny" onClick={() => addModel('pinnedModels', pinDraft)}>Add</button></div>
                  <div className="admin-model-list">
                    {allModels.filter((model) => !policy.pinnedModels.includes(model)).map((model) => <button type="button" key={model} title={`Pin ${model}`} onClick={() => toggleModel('pinnedModels', model)}>+ {model}</button>)}
                  </div>
                </div>
                <div className="admin-card">
                  <div className="admin-card-head">
                    <div><h3><EyeOff size={15} /> Hidden models</h3><p>Hidden from every user in the model picker.</p></div>
                    <span className="admin-count">{policy.hiddenModels.length}</span>
                  </div>
                  <div className="admin-chip-row">
                    {policy.hiddenModels.map((model) => <button type="button" key={model} className="admin-chip danger" title={`Unhide ${model}`} onClick={() => toggleModel('hiddenModels', model)}>{model}<X size={11} /></button>)}
                    {!policy.hiddenModels.length && <div className="admin-empty compact"><EyeOff size={15} /><span>No hidden models yet.</span></div>}
                  </div>
                  <div className="admin-inline-input"><input aria-label="Model to hide" value={hideDraft} placeholder="model or provider/model" onChange={(event) => setHideDraft(event.target.value)} /><button type="button" className="btn btn-subtle btn-tiny" onClick={() => addModel('hiddenModels', hideDraft)}>Add</button></div>
                  <div className="admin-model-list">
                    {allModels.filter((model) => !policy.hiddenModels.includes(model)).map((model) => <button type="button" key={model} title={`Hide ${model}`} onClick={() => toggleModel('hiddenModels', model)}>+ {model}</button>)}
                  </div>
                </div>
              </div>
            </section>
          )}

          {tab === 'free-agent' && (
            <section className="admin-section" aria-labelledby="admin-free-agent-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">Managed provider</span>
                  <h2 id="admin-free-agent-title">Free Agent</h2>
                  <p>Offer a curated set of free models with admin-owned keys and expiry.</p>
                </div>
                <div className="admin-row-actions">
                  <button type="button" className="btn btn-subtle btn-tiny" disabled={freeAgentBusy} onClick={() => void testFreeAgent()}>{freeAgentBusy ? <Loader2 size={13} className="spin" /> : <PlugZap size={13} />} Test keys</button>
                  <button type="button" className="btn btn-subtle btn-tiny" disabled={freeAgentBusy} onClick={() => void resetFreeAgentKeys()}>{freeAgentBusy ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Reset blocked</button>
                  <button type="button" className="btn btn-primary btn-tiny" disabled={saving || !freeAgentDraft} onClick={saveFreeAgent}>{saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save</button>
                </div>
              </div>
              {!freeAgentDraft ? (
                <div className="admin-empty compact"><AlertCircle size={15} /><span>Free Agent configuration is unavailable.</span></div>
              ) : (
                <>
                  <div className="admin-meta-row">
                    <span className="admin-state">{freeAgent?.enabled ? 'Enabled' : 'Stopped'}</span>
                    <span className="admin-state">{freeAgent?.visible ? 'Visible' : 'Hidden'}</span>
                    <span className="admin-state">{freeAgent?.expiresAt ? `Expires ${formatAt(freeAgent.expiresAt)}` : 'No expiry'}</span>
                    {freeAgent?.updatedAt ? <span className="admin-state">Updated {formatAt(freeAgent.updatedAt)}</span> : null}
                  </div>
                  <div className="admin-columns">
                    <div className="admin-card">
                      <div className="admin-card-head">
                        <div><h3><Globe size={15} /> Availability</h3><p>Control where and when Free Agent appears.</p></div>
                      </div>
                      <div className="admin-form">
                        <label className="admin-check"><input type="checkbox" checked={freeAgentDraft.enabled} onChange={(event) => patchFreeAgent({ enabled: event.target.checked })} /> Enabled</label>
                        <label className="admin-check"><input type="checkbox" checked={freeAgentDraft.visible} onChange={(event) => patchFreeAgent({ visible: event.target.checked })} /> Visible to users</label>
                        <label className="field"><span>Display name</span><input value={freeAgentDraft.label} onChange={(event) => patchFreeAgent({ label: event.target.value })} /></label>
                        <div className="admin-field-row">
                          <label className="field"><span>Duration in days</span><input type="number" min={1} value={freeAgentDraft.durationDays} onChange={(event) => patchFreeAgent({ durationDays: Number(event.target.value) })} /></label>
                          <label className="field"><span>Expires at (UTC)</span><input type="datetime-local" value={freeAgentDraft.expiresAt} onChange={(event) => patchFreeAgent({ expiresAt: event.target.value })} /></label>
                        </div>
                        <button type="button" className="btn btn-subtle btn-tiny" onClick={setFreeAgentExpiryToMonthEnd}>Set expiry to 30th</button>
                        <div className="admin-empty compact"><Server size={14} /><span>{freeAgentDraft.sources.length} upstream providers · {freeAgentDraft.sources.reduce((total, source) => total + source.models.split('\n').filter((model) => model.trim()).length, 0)} models</span></div>
                      </div>
                    </div>
                    <div className="admin-card">
                      <div className="admin-card-head">
                        <div><h3><Server size={15} /> Upstream providers</h3><p>Each upstream has its own base URL, models, and API keys.</p></div>
                        <span className="admin-count">{freeAgentDraft.sources.length}</span>
                      </div>
                      <div className="admin-form">
                        {freeAgentDraft.sources.map((source, sourceIndex) => (
                          <div className="admin-card" key={source.id}>
                            <div className="admin-card-head">
                              <div><h3><Boxes size={14} /> {source.label || `Upstream ${sourceIndex + 1}`}</h3><p>OpenAI-compatible endpoint and its free models.</p></div>
                              <button type="button" className="icon-btn danger" aria-label={`Remove upstream ${sourceIndex + 1}`} disabled={freeAgentDraft.sources.length <= 1} onClick={() => setFreeAgentDraft((current) => current ? { ...current, sources: current.sources.filter((_, index) => index !== sourceIndex) } : current)}><Trash2 size={13} /></button>
                            </div>
                            <div className="admin-form">
                              <div className="admin-field-row">
                                <label className="field"><span>Name</span><input value={source.label} onChange={(event) => patchFreeAgentSource(sourceIndex, { label: event.target.value })} /></label>
                                <label className="field"><span>ID</span><input value={source.id} readOnly /></label>
                              </div>
                              <label className="field"><span>Base URL</span><input value={source.baseUrl} placeholder="https://api.provider.test/v1" onChange={(event) => patchFreeAgentSource(sourceIndex, { baseUrl: event.target.value })} /></label>
                              <label className="field"><span>Models, one per line</span><textarea rows={4} value={source.models} onChange={(event) => patchFreeAgentSource(sourceIndex, { models: event.target.value })} /></label>
                              <div className="admin-table-wrap">
                                <table className="admin-table">
                                  <thead><tr><th>Label</th><th>Key</th><th>Status</th><th /></tr></thead>
                                  <tbody>
                                    {source.apiKeys.map((key, keyIndex) => {
                                      const blocked = Boolean(freeAgent?.sources?.[sourceIndex]?.apiKeys[keyIndex]?.blocked);
                                      return (
                                        <tr key={key.id} className={blocked ? 'is-disabled' : ''}>
                                          <td><input aria-label={`Upstream ${sourceIndex + 1} key ${keyIndex + 1} label`} value={key.label} onChange={(event) => patchFreeAgentKey(sourceIndex, keyIndex, { label: event.target.value })} /></td>
                                          <td><input aria-label={`Upstream ${sourceIndex + 1} key ${keyIndex + 1}`} value={key.key} placeholder="New API key" onChange={(event) => patchFreeAgentKey(sourceIndex, keyIndex, { key: event.target.value })} /></td>
                                          <td><span className={`admin-state${blocked ? ' paused' : ''}`}>{blocked ? 'Blocked' : key.key ? 'Ready' : 'Empty'}</span></td>
                                          <td className="admin-row-actions"><button type="button" className="icon-btn danger" aria-label="Remove key" onClick={() => patchFreeAgentSource(sourceIndex, { apiKeys: source.apiKeys.filter((_, index) => index !== keyIndex) })}><Trash2 size={13} /></button></td>
                                        </tr>
                                      );
                                    })}
                                  </tbody>
                                </table>
                              </div>
                              <div className="admin-row-actions">
                                <button type="button" className="btn btn-ghost btn-tiny" onClick={() => patchFreeAgentSource(sourceIndex, { apiKeys: [...source.apiKeys, { id: randomOpaque(), label: `Key ${source.apiKeys.length + 1}`, key: '' }] })}><KeyRound size={12} /> Add key</button>
                              </div>
                            </div>
                          </div>
                        ))}
                        <button type="button" className="btn btn-ghost btn-tiny" onClick={() => setFreeAgentDraft((current) => current ? { ...current, sources: [...current.sources, { id: randomOpaque(), label: `Upstream ${current.sources.length + 1}`, baseUrl: '', models: '', apiKeys: [{ id: randomOpaque(), label: 'Key 1', key: '' }] }] } : current)}><Boxes size={12} /> Add upstream</button>
                      </div>
                    </div>
                  </div>
                  {freeAgentResult ? (
                    <div className="admin-card">
                      <div className="admin-card-head"><div><h3><Activity size={15} /> Key check</h3><p>Latest test or reset result.</p></div></div>
                      <div className="admin-empty compact" style={{ whiteSpace: 'pre-wrap', justifyContent: 'flex-start' }}><span>{freeAgentResult}</span></div>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          )}

          {tab === 'skills' && (
            <section className="admin-section" aria-labelledby="admin-skills-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">Library</span>
                  <h2 id="admin-skills-title">Skills</h2>
                  <p>Built-in, seeded, admin-only, and user-installed skills available across the workspace.</p>
                </div>
                <button type="button" className="btn btn-subtle btn-tiny" disabled={skillBusy} onClick={() => void loadSkills()}>{skillBusy ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} Refresh</button>
              </div>
              <div className="admin-columns admin-skill-columns">
                <div className="admin-card">
                  <div className="admin-card-head">
                    <div><h3><BookOpen size={15} /> Installed skills</h3><p>Preview, download, or remove user-installed skills.</p></div>
                    <span className="admin-count">{filteredSkills.length}/{skillCounts.all}</span>
                  </div>
                  <div className="admin-skill-toolbar">
                    <label className="admin-skill-filter"><Filter size={13} />
                      <select aria-label="Filter skills by tier" value={skillFilter} onChange={(event) => setSkillFilter(event.target.value as 'all' | SkillInfo['tier'])}>
                        <option value="all">All ({skillCounts.all})</option>
                        <option value="mandatory">Mandatory ({skillCounts.mandatory})</option>
                        <option value="default">Default ({skillCounts.default})</option>
                        <option value="admin">Admin only ({skillCounts.admin})</option>
                        <option value="user">User ({skillCounts.user})</option>
                      </select>
                    </label>
                    <span className="admin-meta-item">Source <b>built-in + user</b></span>
                    <span className="admin-meta-item">Reserved <b>{skills.filter((skill) => !skill.removable).length}</b></span>
                  </div>
                  {filteredSkills.length ? (
                    <div className="admin-skill-list">
                      {filteredSkills.map((skill) => (
                        <div className={`admin-skill-card${selectedSkill?.name === skill.name ? ' selected' : ''}`} key={skill.name}>
                          <div className="admin-skill-card-head">
                            <BookOpen size={14} />
                            <strong title={skill.name}>{skill.name}</strong>
                            <span className={`admin-skill-tier ${skill.tier}`}>{skill.tier}</span>
                            <span className={`admin-skill-source ${skill.source}`}>{skill.source}</span>
                          </div>
                          <p>{skill.description || 'No description provided.'}</p>
                          <div className="admin-skill-meta">
                            <span>{formatSkillSize(skill.size)}</span>
                            <span>{skill.files.length} files</span>
                            <span>{skill.removable ? 'Removable' : 'Reserved'}</span>
                          </div>
                          <div className="admin-skill-actions">
                            <button type="button" className="btn btn-subtle btn-tiny" disabled={skillBusy} onClick={() => void previewSkill(skill.name)}>Preview</button>
                            {skill.source === 'user' && <a className="btn btn-subtle btn-tiny" href={api.skillDownloadUrl(skill.name)}><Download size={12} /> Download</a>}
                            {skill.source === 'user' && skill.removable && <button type="button" className="btn btn-ghost-danger btn-tiny" disabled={skillBusy} onClick={() => void deleteUserSkill(skill)}><Trash2 size={12} /> Delete</button>}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="admin-empty"><BookOpen size={18} /><span>No skills match this filter.</span></div>
                  )}
                </div>
                <div className="admin-card admin-skill-side">
                  <div className="admin-card-head">
                    <div><h3><Upload size={15} /> Add a skill</h3><p>Install into the admin account and make it available to the agent.</p></div>
                    <span className="admin-count">Admin</span>
                  </div>
                  <label className="field"><span>Skill name override</span><input value={skillName} placeholder="Optional; inferred from files" onChange={(event) => setSkillName(event.target.value)} /></label>
                  <div className="admin-skill-uploads">
                    <label className="field"><span>Files</span>
                      <input ref={skillFilesRef} type="file" multiple onChange={(event) => { setSkillFiles(Array.from(event.target.files || [])); setSkillError(''); event.target.value = ''; }} />
                    </label>
                    {skillFiles.length > 0 && <div className="admin-skill-file-list">{skillFiles.map((file, index) => <span key={`${file.name}-${index}`} title={skillFilePath(file)}>{skillFilePath(file)}</span>)}</div>}
                    <button type="button" className="btn btn-primary btn-tiny" disabled={skillBusy || !skillFiles.length} onClick={() => void installSkillFiles()}>{skillBusy ? <Loader2 size={13} className="spin" /> : <FileText size={13} />} Install files</button>
                    <label className="field"><span>Archive (.zip)</span><input ref={skillArchiveRef} type="file" accept=".zip" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; setSkillError(''); if (file) void installSkillArchive(file); }} /></label>
                    <label className="field"><span>Import from URL</span>
                      <div className="input-with-action"><input value={skillUrl} placeholder="GitHub repo or raw SKILL.md" onChange={(event) => setSkillUrl(event.target.value)} /><button type="button" className="input-action" title="Import skill" aria-label="Import skill" disabled={skillBusy} onClick={() => void importSkillFromUrl()}><Globe size={14} /></button></div>
                    </label>
                  </div>
                  {skillNotice && <div className="admin-skill-notice"><Check size={13} /> {skillNotice}</div>}
                  {skillError && <div className="admin-skill-error"><AlertCircle size={13} /> {skillError}</div>}
                  <div className="admin-card-head">
                    <div><h3><FileText size={15} /> Preview</h3><p>{selectedSkill ? `${selectedSkill.name} · ${selectedSkill.source} · ${selectedSkill.tier}` : 'Select a skill to read its SKILL.md.'}</p></div>
                    {selectedSkill && <span className="admin-count">{formatSkillSize(selectedSkill.size)}</span>}
                  </div>
                  <textarea className="admin-skill-preview" readOnly value={skillPreview} placeholder="Skill content appears here." aria-label="Skill preview" />
                </div>
              </div>
            </section>
          )}

          {tab === 'runtime' && runtime && (
            <section className="admin-section" aria-labelledby="admin-runtime-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">Configuration</span>
                  <h2 id="admin-runtime-title">Runtime defaults</h2>
                  <p>These values apply to new sessions and every user.</p>
                </div>
                <button type="button" className="btn btn-primary btn-tiny" disabled={saving} onClick={saveRuntime}>{saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save defaults</button>
              </div>
              <div className="admin-card admin-form">
                <div className="admin-card-head">
                  <div><h3><Server size={15} /> Server defaults</h3><p>Applied when a new chat session starts.</p></div>
                  <span className="admin-count">Global</span>
                </div>
                <label className="field"><span>Active provider</span>
                  <select value={runtime.activeProvider} onChange={(event) => setRuntime({ ...runtime, activeProvider: event.target.value })}>
                    {providers.filter((provider) => !policy.disabledProviders.includes(provider.id) || provider.id === runtime.activeProvider).map((provider) => <option key={provider.id} value={provider.id}>{provider.name}</option>)}
                  </select>
                </label>
                <label className="field"><span>Workspace root</span><input value={runtime.workspaceRoot} onChange={(event) => setRuntime({ ...runtime, workspaceRoot: event.target.value })} /></label>
                <label className="field"><span>Approval mode</span>
                  <select value={runtime.approvalMode} onChange={(event) => setRuntime({ ...runtime, approvalMode: event.target.value as AdminSettingsSummary['approvalMode'] })}>
                    <option value="always">Ask every time</option><option value="auto">Auto-approve</option><option value="readonly">Read only</option>
                  </select>
                </label>
                <div className="admin-field-row">
                  <label className="field"><span>Max steps</span><input type="number" min={1} max={100} value={runtime.maxSteps} onChange={(event) => setRuntime({ ...runtime, maxSteps: Number(event.target.value) })} /></label>
                  <label className="field"><span>Temperature</span><input type="number" min={0} max={2} step={0.1} value={runtime.temperature} onChange={(event) => setRuntime({ ...runtime, temperature: Number(event.target.value) })} /></label>
                  <label className="field"><span>Reasoning budget</span><input type="number" min={0} max={32000} step={512} value={runtime.reasoningBudget} onChange={(event) => setRuntime({ ...runtime, reasoningBudget: Number(event.target.value) })} /></label>
                </div>
                <label className="field"><span>Extra instructions</span><textarea rows={5} value={runtime.extraInstructions} onChange={(event) => setRuntime({ ...runtime, extraInstructions: event.target.value })} /></label>
              </div>
            </section>
          )}

          {tab === 'gmail' && (
            <section className="admin-section" aria-labelledby="admin-gmail-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">Integration</span>
                  <h2 id="admin-gmail-title">Gmail OAuth</h2>
                  <p>Google credentials are stored server-side and are admin-only.</p>
                </div>
                <span className={`admin-state${gmailStatus.connected ? '' : ' paused'}`}><span className="admin-state-dot" /> {gmailStatus.connected ? 'Connected' : 'Not connected'}</span>
              </div>
              <div className="admin-card admin-oauth">
                <div className="admin-card-head">
                  <div><h3><ShieldCheck size={15} /> Google connection</h3><p>Authorize the server to send mail with your Google account.</p></div>
                  <span className="admin-count">OAuth 2.0</span>
                </div>
                <div className="oauth-status" role="status"><span className={`status-dot${gmailStatus.connected ? ' online' : ''}`} /> {gmailStatus.connected ? <>Connected as <b>{gmailStatus.email || 'Google account'}</b></> : 'Not connected'}</div>
                <label className="field"><span>Redirect URI</span><input value={gmailConfig.redirectUri} readOnly autoComplete="off" /></label>
                <label className="field"><span>Google Client ID</span><input value={gmailConfig.clientId} placeholder="xxxx.apps.googleusercontent.com" onChange={(event) => setGmailConfig({ ...gmailConfig, clientId: event.target.value })} /></label>
                <label className="field"><span>Client Secret</span>
                  <div className="input-with-action">
                    <input type={revealSecret ? 'text' : 'password'} value={oauthSecret || (revealSecret ? gmailConfig.clientSecret : '')} placeholder={gmailConfig.configured ? 'Leave blank to keep saved secret' : 'Enter Client Secret'} onChange={(event) => setOauthSecret(event.target.value)} />
                    <button type="button" className="input-action" onClick={() => setRevealSecret((value) => !value)} aria-label={revealSecret ? 'Hide secret' : 'Reveal secret'}>{revealSecret ? <EyeOff size={14} /> : <Eye size={14} />}</button>
                  </div>
                </label>
                <small className="muted">Leave the secret blank to keep the saved value. OAuth requires HTTPS or localhost for PKCE.</small>
                {gmailMessage && <div className={`test-result ${gmailMessageTone === 'error' ? 'bad' : 'ok'}`} role="status">{gmailMessageTone === 'error' ? <AlertCircle size={13} /> : <Check size={13} />} {gmailMessage}</div>}
                <div className="admin-card-actions">
                  <button type="button" className="btn btn-primary btn-tiny" disabled={gmailBusy} onClick={() => void startGmailOAuth()}>{gmailBusy ? <Loader2 size={13} className="spin" /> : <KeyRound size={13} />} Connect Gmail</button>
                  <button type="button" className="btn btn-subtle btn-tiny" disabled={saving} onClick={() => void saveGmail()}><Save size={13} /> Save config</button>
                  <button type="button" className="btn btn-subtle btn-tiny" disabled={saving || !gmailStatus.connected} onClick={() => void testGmail()}><PlugZap size={13} /> Test connection</button>
                  <button type="button" className="btn btn-ghost-danger btn-tiny" disabled={saving || !gmailConfig.configured} onClick={() => void clearGmail()}><Trash2 size={13} /> Clear</button>
                </div>
              </div>
            </section>
          )}

          {tab === 'audit' && (
            <section className="admin-section" aria-labelledby="admin-audit-title">
              <div className="admin-section-head">
                <div>
                  <span className="admin-eyebrow">History</span>
                  <h2 id="admin-audit-title">Audit log</h2>
                  <p>Administrative changes recorded on this server.</p>
                </div>
                <button type="button" className="btn btn-ghost-danger btn-tiny" disabled={saving || !audit.length} onClick={clearAudit}><Trash2 size={13} /> Clear history</button>
              </div>
              <div className="admin-card admin-table-card">
                {audit.length ? (
                  <div className="admin-table-wrap">
                    <table className="admin-table admin-audit-table">
                      <thead>
                        <tr>
                          <th scope="col">Time</th>
                          <th scope="col">Action</th>
                          <th scope="col">Actor</th>
                          <th scope="col">Details</th>
                        </tr>
                      </thead>
                      <tbody>
                        {audit.map((entry) => (
                          <tr key={entry.id}>
                            <td className="admin-audit-time">{formatAt(entry.at)}</td>
                            <td className="admin-audit-action">{entry.action}</td>
                            <td className="admin-audit-actor"><Lock size={11} /> {entry.actor}</td>
                            <td><code title={entry.details || '—'}>{entry.details || '—'}</code></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="admin-empty"><ScrollText size={18} /><span>No audit events yet. Changes to users, policy, and runtime settings will appear here.</span></div>
                )}
              </div>
            </section>
          )}
        </main>
        {selectedUser && selectedDraft && (
          <div className="admin-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setSelectedUserId(null); }}>
            <div className="admin-modal admin-user-detail" role="dialog" aria-modal="true" aria-labelledby="admin-user-detail-title">
              <div className="admin-modal-head">
                <div>
                  <span className="admin-eyebrow">Account</span>
                  <h2 id="admin-user-detail-title">{selectedUser.username}</h2>
                  <p title={selectedUser.id}>{selectedUser.id}</p>
                </div>
                <button type="button" className="icon-btn" aria-label="Close user details" onClick={() => setSelectedUserId(null)}><X size={16} /></button>
              </div>
              <div className="admin-modal-body">
                <div className="admin-user-detail-metrics">
                  <div><span>Projects</span><strong>{selectedUser.usage.projects}</strong></div>
                  <div><span>Chats</span><strong>{selectedUser.usage.sessions}</strong></div>
                  <div><span>Tokens</span><strong>{formatTokenCount(selectedUser.usage.tokens || 0)}</strong></div>
                  <div><span>Memory</span><strong>{selectedUser.usage.memory}</strong></div>
                  <div><span>Storage</span><strong>{formatBytes(selectedUser.storageBytes || 0)}</strong></div>
                </div>
                {renderUserFields(selectedDraft, (patch) => patchUserDraft(selectedUser.id, patch), true, selectedUser.id === currentUserId)}
                {selectedUser.id === currentUserId && <p className="admin-user-self-note">You cannot change your own role or disable your account.</p>}
              </div>
              <div className="admin-modal-foot">
                <button type="button" className="btn btn-ghost-danger btn-tiny" disabled={saving || selectedUser.id === currentUserId} onClick={() => removeUser(selectedUser.id, selectedUser.username)}><Trash2 size={13} /> Delete</button>
                <div className="admin-modal-actions">
                  <button type="button" className="btn btn-subtle btn-tiny" onClick={() => setSelectedUserId(null)}>Cancel</button>
                  <button type="button" className="btn btn-primary btn-tiny" disabled={saving || !draftDirty(selectedDraft, selectedUser, quotaForUser(selectedUser))} onClick={() => updateUser(selectedUser.id)}>{saving ? <Loader2 size={13} className="spin" /> : <Save size={13} />} Save changes</button>
                </div>
              </div>
            </div>
          </div>
        )}
        {createUserOpen && (
          <div className="admin-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setCreateUserOpen(false); }}>
            <div className="admin-modal admin-user-create" role="dialog" aria-modal="true" aria-labelledby="admin-user-create-title">
              <div className="admin-modal-head">
                <div>
                  <span className="admin-eyebrow">Accounts</span>
                  <h2 id="admin-user-create-title">Create user</h2>
                  <p>New accounts get a separate workspace, keys, and projects.</p>
                </div>
                <button type="button" className="icon-btn" aria-label="Close create user" onClick={() => setCreateUserOpen(false)}><X size={16} /></button>
              </div>
              <div className="admin-modal-body">
                <div className="admin-user-fields">
                  <label><span>Username</span><input value={createUsername} placeholder="name" onChange={(event) => setCreateUsername(event.target.value)} /></label>
                  <label><span>Password</span><input type="password" value={createPassword} placeholder="At least 8 characters" onChange={(event) => setCreatePassword(event.target.value)} /></label>
                  <label className="admin-user-password"><span>Role</span><select value={createRole} onChange={(event) => setCreateRole(event.target.value as 'admin' | 'user')}><option value="user">User</option><option value="admin">Admin</option></select></label>
                </div>
                {createError && <p className="admin-user-self-note">{createError}</p>}
              </div>
              <div className="admin-modal-foot">
                <span className="admin-muted">Public registration stays closed once any account exists.</span>
                <div className="admin-modal-actions">
                  <button type="button" className="btn btn-subtle btn-tiny" onClick={() => setCreateUserOpen(false)}>Cancel</button>
                  <button type="button" className="btn btn-primary btn-tiny" disabled={saving || createUsername.trim().length < 3 || createPassword.length < 8} onClick={createAccount}>{saving ? <Loader2 size={13} className="spin" /> : <UserPlus size={13} />} Create user</button>
                </div>
              </div>
            </div>
          </div>
        )}
        {bulkOpen && (
          <div className="admin-modal-layer" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setBulkOpen(false); }}>
            <div className="admin-modal admin-user-bulk" role="dialog" aria-modal="true" aria-labelledby="admin-user-bulk-title">
              <div className="admin-modal-head">
                <div>
                  <span className="admin-eyebrow">Bulk edit</span>
                  <h2 id="admin-user-bulk-title">Apply limits to {selectedUserIds.length} {selectedUserIds.length === 1 ? 'user' : 'users'}</h2>
                  <p>Filled fields become limits; blank fields set no limit.</p>
                </div>
                <button type="button" className="icon-btn" aria-label="Close bulk limits" onClick={() => setBulkOpen(false)}><X size={16} /></button>
              </div>
              <div className="admin-modal-body">{renderUserFields(bulkDraft, patchBulkDraft, false)}</div>
              <div className="admin-modal-foot">
                <span className="admin-muted">Blank fields set the selected accounts to unlimited.</span>
                <div className="admin-modal-actions">
                  <button type="button" className="btn btn-subtle btn-tiny" onClick={() => setBulkOpen(false)}>Cancel</button>
                  <button type="button" className="btn btn-primary btn-tiny" disabled={saving || !selectedUserIds.length} onClick={applyBulkLimits}>{saving ? <Loader2 size={13} className="spin" /> : <Zap size={13} />} Apply limits</button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
