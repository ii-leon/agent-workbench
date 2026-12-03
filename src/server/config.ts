import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { currentProjectId, currentUserRole, currentUserId } from './context.js';
import {
  FREE_AGENT_ID,
  getAdminPolicy,
  getManagedProvider,
  getManagedProviderSources,
  isChatCompletionModel,
  managedProviderPublicView,
  managedProviderSelection,
} from './adminStore.js';
import { activeKeyId, exhaustedKeyIds, isKeyExhausted, markKeyExhausted } from './providers/key-state.js';
import { projectWorkspaceDir, userSettingsFile } from './users.js';
import type { ApiKeyEntry, ProviderSettings } from './types.js';

export type { ApiKeyEntry, ProviderSettings } from './types.js';

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

export const ROOT = process.cwd();
export const DATA_DIR = path.join(ROOT, 'data');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
export const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');
export const WEB_DIST = path.join(ROOT, 'dist', 'web');
export const PORT = Number(process.env.PORT || 3001);
export const PUBLIC_HOST = String(process.env.PUBLIC_HOST || process.env.AW_PUBLIC_HOST || '')
  .trim()
  .replace(/^https?:\/\//, '')
  .replace(/[/?#].*$/, '');
export const PUBLIC_ORIGIN = (() => {
  const raw = String(process.env.PUBLIC_ORIGIN || process.env.AW_PUBLIC_ORIGIN || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
})();
export const GATEWAY_BIND = String(process.env.GATEWAY_BIND || '0.0.0.0');

fs.mkdirSync(DATA_DIR, { recursive: true });

export type ProviderProtocol = 'openai' | 'anthropic' | 'gemini';

export interface ProviderPreset {
  id: string;
  name: string;
  short: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  defaultModel: string;
  keyEnv: string;
  supportsThinking: boolean;
  supportsVision: boolean;
  supportsTools?: boolean;
  accent: string;
  description: string;
  models: string[];
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    short: 'OA',
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    keyEnv: 'OPENAI_API_KEY',
    supportsThinking: true,
    supportsVision: true,
    accent: '#10a37f',
    description: 'GPT models with tool calling and reasoning',
    models: ['gpt-4o', 'gpt-4.1', 'o4-mini', 'o3'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    short: 'AN',
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5',
    keyEnv: 'ANTHROPIC_API_KEY',
    supportsThinking: true,
    supportsVision: true,
    accent: '#d97757',
    description: 'Claude models with extended thinking',
    models: ['claude-sonnet-4-5', 'claude-opus-4-1', 'claude-3-7-sonnet-latest'],
  },
  {
    id: 'gemini',
    name: 'Google Gemini',
    short: 'GE',
    protocol: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-3.1-pro-preview',
    keyEnv: 'GEMINI_API_KEY',
    supportsThinking: true,
    supportsVision: true,
    accent: '#4285f4',
    description: 'Gemini models with built-in thought parts',
    models: ['gemini-3.1-pro-preview', 'gemini-3.8-live'],
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    short: 'NV',
    protocol: 'openai',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultModel: 'nvidia/nemotron-3.5-lightning-30b-a3b',
    keyEnv: 'NVIDIA_API_KEY',
    supportsThinking: true,
    supportsVision: false,
    accent: '#76b900',
    description: 'NVIDIA hosted models with OpenAI-compatible NIM endpoints',
    models: [
      'moonshotai/kimi-k3.1-pro',
      'nvidia/nemotron-3-ultra-550b-a55b',
      'nvidia/nemotron-3.5-bolt-e4b',
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'google/gemma-4-31b-it',
      'deepseek-ai/deepseek-r1',
    ],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    short: 'OR',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
    keyEnv: 'OPENROUTER_API_KEY',
    supportsThinking: true,
    supportsVision: true,
    accent: '#a855f7',
    description: 'One gateway for many models and providers',
    models: ['anthropic/claude-sonnet-4', 'openai/gpt-4o', 'google/gemini-3.1-pro-preview', 'deepseek/deepseek-chat'],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    short: 'DS',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    keyEnv: 'DEEPSEEK_API_KEY',
    supportsThinking: true,
    supportsVision: false,
    accent: '#4d6bfe',
    description: 'DeepSeek chat and reasoning models',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'groq',
    name: 'Groq',
    short: 'GQ',
    protocol: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    keyEnv: 'GROQ_API_KEY',
    supportsThinking: false,
    supportsVision: false,
    accent: '#f55036',
    description: 'Fast open models hosted on Groq',
    models: ['llama-3.3-70b-versatile', 'qwen/qwen3-32k', 'gemma2-9b-it'],
  },
  {
    id: 'xai',
    name: 'xAI',
    short: 'XA',
    protocol: 'openai',
    baseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3',
    keyEnv: 'XAI_API_KEY',
    supportsThinking: true,
    supportsVision: false,
    accent: '#e2e8f0',
    description: 'Grok models from xAI',
    models: ['grok-3', 'grok-3-mini', 'grok-4'],
  },
];

export type ApprovalMode = 'always' | 'auto' | 'readonly';

export interface CustomProvider {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  apiKey: string;
  apiKeys?: ApiKeyEntry[];
  model: string;
}

export interface Settings {
  activeProvider: string;
  providers: Record<string, ProviderSettings>;
  workspaceRoot: string;
  sandboxImage: string;
  approvalMode: ApprovalMode;
  maxSteps: number;
  temperature: number;
  reasoningBudget: number;
  extraInstructions: string;
  customProviders: CustomProvider[];
}

function defaultProviderSettings(preset: ProviderPreset): ProviderSettings {
  const apiKey = process.env[preset.keyEnv] || '';
  return {
    apiKey,
    apiKeys: apiKey ? [{ id: 'primary', label: 'Primary', key: apiKey }] : [],
    baseUrl: preset.baseUrl,
    model: preset.defaultModel,
    enableThinking: preset.supportsThinking,
  };
}

function defaultSettings(): Settings {
  const providers: Record<string, ProviderSettings> = {};
  for (const preset of PROVIDER_PRESETS) providers[preset.id] = defaultProviderSettings(preset);
  const envProvider = process.env.DEFAULT_PROVIDER || 'anthropic';
  return {
    activeProvider: PROVIDER_PRESETS.some((p) => p.id === envProvider) ? envProvider : 'anthropic',
    providers,
    workspaceRoot: process.env.WORKSPACE_ROOT || '/workspace',
    sandboxImage: process.env.AGENT_SANDBOX_IMAGE || 'agent-sandbox:multilang',
    approvalMode: (process.env.APPROVAL_MODE as ApprovalMode) || 'always',
    maxSteps: Number(process.env.MAX_STEPS || 40),
    temperature: Number(process.env.TEMPERATURE || 0.3),
    reasoningBudget: Number(process.env.REASONING_BUDGET || 4096),
    extraInstructions: '',
    customProviders: [],
  };
}

function normalizeApiKeys(value: unknown, fallbackKey: string): ApiKeyEntry[] {
  const entries = Array.isArray(value)
    ? value
        .filter((item): item is ApiKeyEntry => Boolean(item && typeof item === 'object' && typeof item.key === 'string' && item.key.trim()))
        .slice(0, 12)
        .map((item, index) => ({
          id: typeof item.id === 'string' && /^[a-z0-9_-]+$/i.test(item.id) ? item.id : `key-${index + 1}`,
          label: String(item.label || `Key ${index + 1}`).slice(0, 40),
          key: item.key.trim().slice(0, 1000),
        }))
    : [];
  if (entries.length) return entries;
  return fallbackKey ? [{ id: 'primary', label: 'Primary', key: fallbackKey }] : [];
}

function readJson<T>(file: string): Partial<T> | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<T>;
  } catch {
    return null;
  }
}

function normalizeSettings(saved: Partial<Settings> | null, base: Settings, allowEnvFallback = true): Settings {
  if (!saved) return base;
  const providers = { ...base.providers };
  for (const preset of PROVIDER_PRESETS) {
    const stored = saved.providers?.[preset.id];
    if (stored) {
      providers[preset.id] = {
        ...base.providers[preset.id],
        ...stored,
        apiKeys: normalizeApiKeys(stored.apiKeys, stored.apiKey || (allowEnvFallback ? base.providers[preset.id].apiKey : '')),
      };
    }
  }
  const freeAgentModel = saved.providers?.[FREE_AGENT_ID]?.model;
  if (typeof freeAgentModel === 'string' && freeAgentModel.trim()) {
    providers[FREE_AGENT_ID] = {
      apiKey: '',
      apiKeys: [],
      baseUrl: '',
      model: freeAgentModel.trim().slice(0, 200),
      enableThinking: false,
    };
  }
  const customProviders = Array.isArray(saved.customProviders)
    ? saved.customProviders
      .filter((item): item is CustomProvider => Boolean(item && typeof item.id === 'string' && /^[a-z0-9-]+$/.test(item.id)))
      .map((item) => ({
        id: item.id,
        name: String(item.name || item.id).slice(0, 60),
        protocol: item.protocol === 'anthropic' || item.protocol === 'gemini' ? item.protocol : 'openai' as const,
        baseUrl: String(item.baseUrl || '').slice(0, 500),
        apiKey: String(item.apiKey || '').slice(0, 500),
        apiKeys: normalizeApiKeys(item.apiKeys, String(item.apiKey || '')),
        model: String(item.model || '').slice(0, 200),
      }))
    : [];
  const sandboxImage = typeof saved.sandboxImage === 'string'
    && /^[a-z0-9][a-z0-9._:/-]{0,199}$/i.test(saved.sandboxImage)
    && !saved.sandboxImage.includes('..')
    ? saved.sandboxImage
    : base.sandboxImage;
  return { ...base, ...saved, providers, customProviders, sandboxImage };
}

const globalSettings = normalizeSettings(readJson<Settings>(SETTINGS_FILE), defaultSettings());
const userSettingsCache = new Map<string, Settings>();

function readUserSettings(userId: string): Settings {
  const cached = userSettingsCache.get(userId);
  if (cached) return cached;
  const base = structuredClone(globalSettings);
  const loaded = normalizeSettings(readJson<Settings>(userSettingsFile(userId)), base, false);
  userSettingsCache.set(userId, loaded);
  return loaded;
}

function rawSettings(): Settings {
  const userId = currentUserId();
  return userId ? readUserSettings(userId) : globalSettings;
}

export function getSettings(): Settings {
  const settings = rawSettings();
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) return settings;
  return { ...settings, workspaceRoot: projectWorkspaceDir(userId, projectId) };
}

function persistSettings(settings: Settings): void {
  const userId = currentUserId();
  const file = userId ? userSettingsFile(userId) : SETTINGS_FILE;
  const stored = userId
    ? { ...settings, workspaceRoot: rawSettings().workspaceRoot }
    : settings;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(stored, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
  if (userId) userSettingsCache.set(userId, structuredClone(stored));
  else Object.assign(globalSettings, settings);
  try {
    fs.mkdirSync(settings.workspaceRoot, { recursive: true });
  } catch {
    // Invalid workspace paths are surfaced when a tool is used.
  }
}

export function updateSettings(next: Settings): void {
  persistSettings(next);
}

export function getGlobalSettings(): Settings {
  return structuredClone(globalSettings);
}

export function updateGlobalSettings(next: Settings): Settings {
  const normalized = normalizeSettings(next, defaultSettings(), true);
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = `${SETTINGS_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(normalized, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, SETTINGS_FILE);
  Object.assign(globalSettings, normalized);
  return structuredClone(globalSettings);
}

export function getPreset(id: string): ProviderPreset {
  const builtIn = PROVIDER_PRESETS.find((p) => p.id === id);
  if (builtIn) return builtIn;
  if (id === FREE_AGENT_ID) {
    const managed = getManagedProvider(id);
    return {
      id,
      name: managed?.label || 'Free Agent',
      short: 'FA',
      protocol: 'openai',
      baseUrl: managed?.baseUrl || 'https://api.cent-ai.dev/v1',
      defaultModel: (managed?.models || []).filter(isChatCompletionModel)[0] || 'gpt-luna:free',
      keyEnv: '',
      supportsThinking: false,
      supportsVision: false,
      supportsTools: true,
      accent: '#22c55e',
      description: 'Free models for everyone',
      models: (managed?.models || []).filter(isChatCompletionModel),
    };
  }
  const custom = getSettings().customProviders.find((p) => p.id === id);
  if (custom) {
    return {
      id: custom.id,
      name: custom.name,
      short: custom.name.slice(0, 2).toUpperCase(),
      protocol: custom.protocol,
      baseUrl: custom.baseUrl,
      defaultModel: custom.model,
      keyEnv: '',
      supportsThinking: custom.protocol !== 'openai',
      supportsVision: false,
      accent: '#76b900',
      description: 'Custom provider',
      models: custom.model ? [custom.model] : [],
    };
  }
  return PROVIDER_PRESETS[0];
}

function selectedManagedModel(id: string, requested?: string): string {
  const available = Array.from(new Set(getManagedProviderSources(id)
    .filter((source) => source.enabled !== false)
    .flatMap((source) => source.models)
    .filter(isChatCompletionModel)));
  if (requested && available.includes(requested)) return requested;
  const saved = getSettings().providers[id]?.model;
  return saved && available.includes(saved) ? saved : available[0] || '';
}

export function settingsForProvider(id: string, model?: string): ProviderSettings {
  const settings = getSettings();
  if (id === FREE_AGENT_ID) {
    const selected = managedProviderSelection(id, selectedManagedModel(id, model));
    return {
      apiKey: selected?.apiKeys.find((key) => key.key && !key.blocked)?.key || '',
      baseUrl: selected?.baseUrl || 'https://api.cent-ai.dev/v1',
      model: selected?.model || 'gpt-luna:free',
      enableThinking: false,
    };
  }
  const custom = settings.customProviders.find((p) => p.id === id);
  if (custom) {
    return {
      apiKey: custom.apiKey,
      baseUrl: custom.baseUrl,
      model: custom.model,
      enableThinking: false,
    };
  }
  return settings.providers[id] || {
    apiKey: '',
    baseUrl: getPreset(id).baseUrl,
    model: getPreset(id).defaultModel,
    enableThinking: false,
  };
}

export function providerApiKeys(id: string, model?: string): ApiKeyEntry[] {
  const settings = getSettings();
  if (id === FREE_AGENT_ID) {
    const selected = managedProviderSelection(id, selectedManagedModel(id, model));
    const keys = (selected?.apiKeys || [])
      .filter((key) => key.key && !key.blocked)
      .map((key) => ({ id: key.id, label: key.label, key: key.key }));
    for (const key of selected?.apiKeys || []) {
      if (key.blocked) markKeyExhausted(id, key.id);
    }
    return keys;
  }
  const custom = settings.customProviders.find((p) => p.id === id);
  const provider = custom
    ? { apiKey: custom.apiKey, apiKeys: custom.apiKeys }
    : settings.providers[id] || { apiKey: '', apiKeys: [] };
  return normalizeApiKeys(provider.apiKeys, provider.apiKey);
}

export function maskKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}${'•'.repeat(8)}${key.slice(-4)}`;
}

function publicKeyList(providerId: string, entries: ApiKeyEntry[]) {
  const ids = entries.map((entry) => entry.id);
  const current = activeKeyId(providerId, ids);
  return entries.map((entry) => ({
    id: entry.id,
    label: entry.label,
    maskedKey: maskKey(entry.key),
    hasKey: Boolean(entry.key),
    active: entry.id === current,
    exhausted: isKeyExhausted(providerId, entry.id),
  }));
}

export function publicSettings() {
  const s = getSettings();
  const isAdmin = currentUserRole() === 'admin';
  const visibleKeys = (providerId: string, entries: ApiKeyEntry[]) => isAdmin ? publicKeyList(providerId, entries) : [];
  return {
    modelPolicy: getAdminPolicy(),
    activeProvider: s.activeProvider,
    workspaceRoot: s.workspaceRoot,
    sandboxImage: s.sandboxImage,
    approvalMode: s.approvalMode,
    maxSteps: s.maxSteps,
    temperature: s.temperature,
    reasoningBudget: s.reasoningBudget,
    extraInstructions: s.extraInstructions,
    presets: PROVIDER_PRESETS.map((p) => {
      const keys = providerApiKeys(p.id);
      const currentKeyId = activeKeyId(p.id, keys.map((key) => key.id));
      return {
        id: p.id,
        name: p.name,
        short: p.short,
        protocol: p.protocol,
        accent: p.accent,
        description: p.description,
        models: p.models,
        supportsThinking: p.supportsThinking,
        baseUrl: isAdmin ? s.providers[p.id]?.baseUrl || p.baseUrl : '',
        model: s.providers[p.id]?.model || p.defaultModel,
        maskedKey: isAdmin ? maskKey(keys[0]?.key || '') : '',
        hasKey: keys.length > 0,
        keys: visibleKeys(p.id, keys),
        activeKeyId: isAdmin ? currentKeyId : '',
        exhaustedKeyIds: isAdmin ? exhaustedKeyIds(p.id, keys.map((key) => key.id)) : [],
      };
    }),
    customProviders: s.customProviders.map((p) => {
      const keys = providerApiKeys(p.id);
      const currentKeyId = activeKeyId(p.id, keys.map((key) => key.id));
      return {
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        accent: '#76b900',
        short: p.name.slice(0, 2).toUpperCase(),
        description: 'Custom OpenAI-compatible provider',
        models: p.model ? [p.model] : [],
        supportsThinking: p.protocol !== 'openai',
        baseUrl: isAdmin ? p.baseUrl : '',
        model: p.model,
        maskedKey: isAdmin ? maskKey(keys[0]?.key || '') : '',
        hasKey: keys.length > 0,
        keys: visibleKeys(p.id, keys),
        activeKeyId: isAdmin ? currentKeyId : '',
        exhaustedKeyIds: isAdmin ? exhaustedKeyIds(p.id, keys.map((key) => key.id)) : [],
      };
    }),
    freeAgent: (() => {
      const view = managedProviderPublicView(FREE_AGENT_ID);
      if (view) view.model = selectedManagedModel(FREE_AGENT_ID);
      return view;
    })(),
  };
}
