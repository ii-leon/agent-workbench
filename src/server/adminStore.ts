import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './users.js';

export interface UserQuota {
  maxProjects?: number;
  maxSessions?: number;
  maxTokensHour?: number;
  maxTokens5h?: number;
  maxTokensDay?: number;
  maxTokensMonth?: number;
  maxTokensCustom?: number;
  customTokensHours?: number;
  disabled?: boolean;
}

export interface ModelPolicy {
  pinnedModels: string[];
  hiddenModels: string[];
  disabledProviders: string[];
  quotas: Record<string, UserQuota>;
  updatedAt?: number;
}

export interface AdminAudit {
  id: string;
  at: number;
  actor: string;
  action: string;
  details?: string;
}

const POLICY_FILE = path.join(DATA_DIR, 'admin-policy.json');
const AUDIT_FILE = path.join(DATA_DIR, 'admin-audit.json');
const MANAGED_FILE = path.join(DATA_DIR, 'managed-providers.json');

export const FREE_AGENT_ID = 'free-agent';
const DAY_MS = 24 * 60 * 60 * 1000;

export interface ManagedApiKeyEntry {
  id: string;
  label: string;
  key: string;
  blocked?: boolean;
}

export interface ManagedProviderSource {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
  apiKeys: ManagedApiKeyEntry[];
  enabled?: boolean;
}

export interface ManagedProviderConfig {
  id: string;
  enabled: boolean;
  visible: boolean;
  label: string;
  baseUrl: string;
  models: string[];
  apiKeys: ManagedApiKeyEntry[];
  sources: ManagedProviderSource[];
  durationDays: number;
  expiresAt: number | null;
  updatedAt?: number;
}

let cachedPolicy: ModelPolicy | null = null;
let cachedManaged: Record<string, ManagedProviderConfig> | null = null;

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

function cleanList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const output: string[] = [];
  for (const item of value.slice(0, 500)) {
    const text = String(item || '').trim().slice(0, 200);
    if (!text || seen.has(text)) continue;
    seen.add(text);
    output.push(text);
  }
  return output;
}

function cleanLimit(value: unknown): number | undefined {
  if (value === '' || value === null || value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  return Math.max(0, Math.min(10_000, Math.round(number)));
}

function cleanTokenLimit(value: unknown): number | undefined {
  if (value === '' || value === null || value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  return Math.max(0, Math.min(1_000_000_000, Math.round(number)));
}

function cleanCustomHours(value: unknown): number | undefined {
  if (value === '' || value === null || value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  return Math.max(1, Math.min(8_760, Math.round(number)));
}

function cleanQuotas(value: unknown): Record<string, UserQuota> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const output: Record<string, UserQuota> = {};
  for (const [rawId, raw] of Object.entries(value as Record<string, unknown>)) {
    const id = String(rawId || '').trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(id) || id.length > 64) continue;
    const entry = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const quota: UserQuota = {};
    const maxProjects = cleanLimit(entry.maxProjects);
    const maxSessions = cleanLimit(entry.maxSessions);
    const maxTokensHour = cleanTokenLimit(entry.maxTokensHour);
    const maxTokens5h = cleanTokenLimit(entry.maxTokens5h);
    const maxTokensDay = cleanTokenLimit(entry.maxTokensDay);
    const maxTokensMonth = cleanTokenLimit(entry.maxTokensMonth);
    const maxTokensCustom = cleanTokenLimit(entry.maxTokensCustom);
    const customTokensHours = cleanCustomHours(entry.customTokensHours);
    if (maxProjects !== undefined) quota.maxProjects = maxProjects;
    if (maxSessions !== undefined) quota.maxSessions = maxSessions;
    if (maxTokensHour !== undefined) quota.maxTokensHour = maxTokensHour;
    if (maxTokens5h !== undefined) quota.maxTokens5h = maxTokens5h;
    if (maxTokensDay !== undefined) quota.maxTokensDay = maxTokensDay;
    if (maxTokensMonth !== undefined) quota.maxTokensMonth = maxTokensMonth;
    if (maxTokensCustom !== undefined) quota.maxTokensCustom = maxTokensCustom;
    if (customTokensHours !== undefined) quota.customTokensHours = customTokensHours;
    if (typeof entry.disabled === 'boolean') quota.disabled = entry.disabled;
    if (Object.keys(quota).length) output[id] = quota;
  }
  return output;
}

function normalizePolicy(value: Partial<ModelPolicy> | null): ModelPolicy {
  return {
    pinnedModels: cleanList(value?.pinnedModels),
    hiddenModels: cleanList(value?.hiddenModels),
    disabledProviders: cleanList(value?.disabledProviders),
    quotas: cleanQuotas(value?.quotas),
    updatedAt: typeof value?.updatedAt === 'number' ? value.updatedAt : undefined,
  };
}

export function getAdminPolicy(): ModelPolicy {
  if (cachedPolicy) return cachedPolicy;
  cachedPolicy = normalizePolicy(readJson<ModelPolicy>(POLICY_FILE));
  return cachedPolicy;
}

export function updateAdminPolicy(patch: Partial<ModelPolicy>): ModelPolicy {
  const current = getAdminPolicy();
  const next = normalizePolicy({
    pinnedModels: 'pinnedModels' in patch ? patch.pinnedModels : current.pinnedModels,
    hiddenModels: 'hiddenModels' in patch ? patch.hiddenModels : current.hiddenModels,
    disabledProviders: 'disabledProviders' in patch ? patch.disabledProviders : current.disabledProviders,
    quotas: 'quotas' in patch ? patch.quotas : current.quotas,
    updatedAt: Date.now(),
  });
  writeJson(POLICY_FILE, next);
  cachedPolicy = next;
  return next;
}

export function getAdminAudit(): AdminAudit[] {
  const data = readJson<{ entries?: AdminAudit[] } | AdminAudit[]>(AUDIT_FILE);
  const entries = Array.isArray(data) ? data : Array.isArray((data as { entries?: AdminAudit[] } | null)?.entries)
    ? (data as { entries: AdminAudit[] }).entries
    : [];
  return entries.filter((entry) => entry && typeof entry.id === 'string' && typeof entry.at === 'number')
    .slice(0, 500)
    .map((entry) => ({
      id: entry.id,
      at: entry.at,
      actor: String(entry.actor || '').slice(0, 80),
      action: String(entry.action || '').slice(0, 120),
      ...(typeof entry.details === 'string' ? { details: entry.details.slice(0, 2000) } : {}),
    }));
}

export function recordAdminAudit(actor: string, action: string, details?: unknown): AdminAudit {
  const entry: AdminAudit = {
    id: crypto.randomUUID(),
    at: Date.now(),
    actor: String(actor || '').slice(0, 80),
    action: String(action || '').slice(0, 120),
    ...(details === undefined || details === null || details === ''
      ? {}
      : { details: (typeof details === 'string' ? details : JSON.stringify(details)).slice(0, 2000) }),
  };
  writeJson(AUDIT_FILE, [entry, ...getAdminAudit()].slice(0, 500));
  return entry;
}

export function clearAdminAudit(): void {
  writeJson(AUDIT_FILE, []);
}

function defaultManagedProviders(): Record<string, ManagedProviderConfig> {
  const envKey = String(process.env.FREE_AGENT_API_KEY || '').trim();
  const now = Date.now();
  return {
    [FREE_AGENT_ID]: {
      id: FREE_AGENT_ID,
      enabled: true,
      visible: true,
      label: 'Free Agent',
      baseUrl: 'https://api.cent-ai.dev/v1',
      models: ['gpt-luna:free', 'hy4-flash:free'],
      apiKeys: envKey ? [{ id: 'primary', label: 'Primary', key: envKey.slice(0, 1000) }] : [],
      sources: [{
        id: 'cent-ai',
        label: 'Cent AI',
        baseUrl: 'https://api.cent-ai.dev/v1',
        models: ['gpt-luna:free', 'hy4-flash:free'],
        apiKeys: envKey ? [{ id: 'primary', label: 'Primary', key: envKey.slice(0, 1000) }] : [],
      }],
      durationDays: 7,
      expiresAt: now + 7 * DAY_MS,
      updatedAt: now,
    },
  };
}

function cleanManagedKeys(value: unknown, previous: ManagedApiKeyEntry[] = []): ManagedApiKeyEntry[] {
  if (!Array.isArray(value)) return previous;
  return mergeManagedKeys(value, previous);
}

function mergeManagedKeys(value: unknown, previous: ManagedApiKeyEntry[] = []): ManagedApiKeyEntry[] {
  if (!Array.isArray(value)) return previous;
  const result: ManagedApiKeyEntry[] = [];
  for (const [index, raw] of value.slice(0, 12).entries()) {
    const item = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const fallbackId = previous[index]?.id || `key-${index + 1}`;
    const id = /^[a-zA-Z0-9_-]{1,64}$/.test(String(item.id || '')) ? String(item.id) : fallbackId;
    const old = previous.find((entry) => entry.id === id) || previous[index];
    const text = String(item.key ?? '').trim().slice(0, 1000);
    const masked = Boolean(old?.key) && text === maskManagedKey(old?.key || '');
    const key = masked ? old?.key || '' : text;
    if (!key) continue;
    const blocked = typeof item.blocked === 'boolean'
      ? item.blocked
      : masked ? Boolean(old?.blocked) : false;
    result.push({
      id,
      label: String(item.label || old?.label || `Key ${index + 1}`).trim().slice(0, 40) || `Key ${index + 1}`,
      key,
      blocked,
    });
  }
  return result;
}

function cleanManagedSources(value: unknown, previous: ManagedProviderSource[], fallback: ManagedProviderSource): ManagedProviderSource[] {
  const list = Array.isArray(value) ? value : [fallback];
  const seen = new Set<string>();
  const result: ManagedProviderSource[] = [];
  for (const [index, raw] of list.slice(0, 12).entries()) {
    const item = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
    const requestedId = String(item.id || '').trim();
    const previousById = previous.find((entry) => entry.id === requestedId);
    const previousSource = previousById || previous[index] || fallback;
    const id = /^[a-zA-Z0-9_-]{1,64}$/.test(requestedId) ? requestedId : previousSource.id || `upstream-${index + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const rawBaseUrl = 'baseUrl' in item ? String(item.baseUrl ?? '').trim().slice(0, 500) : previousSource.baseUrl;
    result.push({
      id,
      label: String(item.label || previousSource.label || `Upstream ${index + 1}`).trim().slice(0, 60) || `Upstream ${index + 1}`,
      baseUrl: /^https?:\/\//i.test(rawBaseUrl) ? rawBaseUrl : '',
      models: cleanList(item.models ?? previousSource.models ?? fallback.models).slice(0, 50),
      apiKeys: 'apiKeys' in item ? cleanManagedKeys(item.apiKeys, previousSource.apiKeys) : previousSource.apiKeys,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : previousById ? previousById.enabled !== false : true,
    });
  }
  return result.length ? result : [fallback];
}

function normalizeManagedProvider(value: Partial<ManagedProviderConfig> | null, base: ManagedProviderConfig, now = Date.now()): ManagedProviderConfig {
  const rawBaseUrl = String(value?.baseUrl ?? base.baseUrl).trim().slice(0, 500);
  const baseUrl = /^https?:\/\//i.test(rawBaseUrl) ? rawBaseUrl : base.baseUrl;
  const durationDays = Math.max(1, Math.min(3650, Math.round(Number(value?.durationDays ?? base.durationDays) || base.durationDays)));
  let expiresAt = base.expiresAt;
  if (value && 'expiresAt' in value) {
    const raw = value.expiresAt as unknown;
    if (raw === null || raw === '' || raw === undefined) expiresAt = null;
    else {
      const numeric = typeof raw === 'number' ? raw : /^\d+$/.test(String(raw)) ? Number(raw) : Date.parse(String(raw));
      expiresAt = Number.isFinite(numeric) && numeric > 0 ? Math.min(4_102_444_800_000, Math.round(numeric)) : null;
    }
  } else if (value && 'durationDays' in value && durationDays !== base.durationDays) {
    expiresAt = now + durationDays * DAY_MS;
  }
  const label = String(value?.label || base.label).trim().slice(0, 60) || base.label;
  const legacySource: ManagedProviderSource = {
    id: base.id,
    label,
    baseUrl,
    models: cleanList(value?.models || base.models).slice(0, 50),
    apiKeys: 'apiKeys' in (value || {}) ? cleanManagedKeys(value?.apiKeys, base.apiKeys) : base.apiKeys,
  };
  const hasLegacyProviderData = Boolean(value && ('baseUrl' in value || 'models' in value || 'apiKeys' in value));
  let sources = Array.isArray(value?.sources) && value.sources.length
    ? cleanManagedSources(value.sources, base.sources, legacySource)
    : hasLegacyProviderData
      ? [legacySource]
      : (base.sources.length ? base.sources : [legacySource]);
  if (sources.some((source) => source.id === 'primary')) {
    const remaining = sources.filter((source) => source.id !== 'primary');
    const used = new Set(remaining.map((source) => source.id));
    const replacementId = used.has(base.id) ? `${base.id}-legacy` : base.id;
    sources = remaining.length
      ? remaining
      : sources.map((source) => source.id === 'primary' ? { ...source, id: replacementId } : source);
  }
  const firstSource = sources[0] || legacySource;
  const models = cleanList(sources.flatMap((source) => source.models)).slice(0, 50);
  return {
    id: base.id,
    enabled: typeof value?.enabled === 'boolean' ? value.enabled : base.enabled,
    visible: typeof value?.visible === 'boolean' ? value.visible : base.visible,
    label,
    baseUrl: firstSource.baseUrl,
    models,
    apiKeys: firstSource.apiKeys,
    sources,
    durationDays,
    expiresAt,
    updatedAt: typeof value?.updatedAt === 'number' ? value.updatedAt : base.updatedAt,
  };
}

function getManagedProviders(): Record<string, ManagedProviderConfig> {
  if (cachedManaged) return cachedManaged;
  const saved = readJson<Record<string, ManagedProviderConfig>>(MANAGED_FILE);
  const defaults = defaultManagedProviders();
  const output: Record<string, ManagedProviderConfig> = {};
  for (const [id, base] of Object.entries(defaults)) {
    output[id] = normalizeManagedProvider(saved?.[id] || null, base);
  }
  cachedManaged = output;
  return output;
}

export function getManagedProvider(id: string): ManagedProviderConfig | null {
  return getManagedProviders()[id] || null;
}

export function updateManagedProvider(id: string, patch: Partial<ManagedProviderConfig>): ManagedProviderConfig | null {
  const current = getManagedProvider(id);
  if (!current) return null;
  const next = normalizeManagedProvider({ ...patch, updatedAt: Date.now() }, current);
  const providers = { ...getManagedProviders(), [id]: next };
  writeJson(MANAGED_FILE, providers);
  cachedManaged = providers;
  return next;
}

export function getManagedProviderSources(id: string): ManagedProviderSource[] {
  return getManagedProvider(id)?.sources || [];
}

export function findManagedSourceForModel(id: string, model?: string): ManagedProviderSource | null {
  const sources = getManagedProviderSources(id).filter((source) => source.enabled !== false && source.models.length);
  if (!sources.length) return null;
  if (model) {
    const match = sources.find((source) => source.models.includes(model));
    if (match) return match;
  }
  return sources[0];
}

export function managedProviderSelection(id: string, model?: string) {
  const source = findManagedSourceForModel(id, model);
  if (!source) return null;
  return {
    sourceId: source.id,
    label: source.label,
    baseUrl: source.baseUrl,
    model: model && source.models.includes(model) ? model : source.models[0] || '',
    apiKeys: source.apiKeys.map((entry) => ({
      ...entry,
      id: `${source.id}:${entry.id}`,
      label: source.apiKeys.length === 1 ? source.label : `${source.label} · ${entry.label}`,
    })),
  };
}

export function blockManagedProviderKey(id: string, keyId: string): void {
  const current = getManagedProvider(id);
  if (!current) return;
  const divider = keyId.indexOf(':');
  if (divider > 0) {
    const sourceId = keyId.slice(0, divider);
    const localId = keyId.slice(divider + 1);
    const source = current.sources.find((entry) => entry.id === sourceId);
    if (!source || !source.apiKeys.some((entry) => entry.id === localId && !entry.blocked)) return;
    updateManagedProvider(id, {
      sources: current.sources.map((entry) => entry.id === sourceId
        ? { ...entry, apiKeys: entry.apiKeys.map((key) => key.id === localId ? { ...key, blocked: true } : key) }
        : entry),
    });
    return;
  }
  if (!current.apiKeys.some((entry) => entry.id === keyId && !entry.blocked)) return;
  updateManagedProvider(id, {
    apiKeys: current.apiKeys.map((entry) => entry.id === keyId ? { ...entry, blocked: true } : entry),
  });
}

export function resetManagedProviderKeys(id: string): void {
  const current = getManagedProvider(id);
  if (!current) return;
  const hasBlocked = current.apiKeys.some((entry) => entry.blocked) || current.sources.some((source) => source.apiKeys.some((entry) => entry.blocked));
  if (!hasBlocked) return;
  updateManagedProvider(id, {
    apiKeys: current.apiKeys.map((entry) => ({ ...entry, blocked: false })),
    sources: current.sources.map((source) => ({ ...source, apiKeys: source.apiKeys.map((entry) => ({ ...entry, blocked: false })) })),
  });
}

function maskManagedKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return '••••••••';
  return `${key.slice(0, 4)}${'•'.repeat(8)}${key.slice(-4)}`;
}

function maskedManagedKeys(entries: ManagedApiKeyEntry[]) {
  return entries.map((entry) => ({
    id: entry.id,
    label: entry.label,
    maskedKey: maskManagedKey(entry.key),
    hasKey: Boolean(entry.key),
    blocked: Boolean(entry.blocked),
  }));
}

export function managedProviderExpired(id: string, now = Date.now()): boolean {
  const provider = getManagedProvider(id);
  return Boolean(provider?.expiresAt && provider.expiresAt <= now);
}

export function managedProviderUsable(id: string, now = Date.now()): boolean {
  const provider = getManagedProvider(id);
  return Boolean(provider?.enabled && provider.models.length && provider.sources.some((source) => source.enabled !== false
    && source.baseUrl && source.models.length && source.apiKeys.some((key) => key.key && !key.blocked))
    && (!provider.expiresAt || provider.expiresAt > now));
}

export function isChatCompletionModel(model: string): boolean {
  return !/\b(image|images|muse-image|dall-e|imagen|flux|video|tts|audio|speech)\b/i.test(String(model || ''));
}

export function managedModelEnabled(id: string, model: string): boolean {
  return Boolean(isChatCompletionModel(model)
    && getManagedProvider(id)?.sources.some((source) => source.enabled !== false && source.models.includes(model)));
}

export function managedProviderAdminView(id: string) {
  const provider = getManagedProvider(id);
  if (!provider) return null;
  return {
    ...provider,
    apiKeys: maskedManagedKeys(provider.apiKeys),
    sources: provider.sources.map((source) => ({
      ...source,
      apiKeys: maskedManagedKeys(source.apiKeys),
    })),
  };
}

export function managedProviderPublicView(id: string) {
  const provider = getManagedProvider(id);
  if (!provider || !managedProviderUsable(id)) return null;
  const availableModels = Array.from(new Set(provider.sources
    .filter((source) => source.enabled !== false)
    .flatMap((source) => source.models)
    .filter(isChatCompletionModel)));
  return {
    id: provider.id,
    name: provider.label,
    short: 'FA',
    protocol: 'openai' as const,
    accent: '#22c55e',
    description: 'Free models for everyone',
    models: availableModels,
    supportsThinking: false,
    supportsVision: false,
    supportsTools: true,
    baseUrl: '',
    model: availableModels[0] || '',
    maskedKey: '',
    hasKey: provider.sources.some((source) => source.apiKeys.some((key) => key.key)),
    keys: [],
    activeKeyId: '',
    exhaustedKeyIds: [],
    managed: true,
    sources: provider.sources
      .filter((source) => source.enabled !== false && source.models.length)
      .map((source) => ({ id: source.id, label: source.label, models: source.models.filter(isChatCompletionModel) }))
      .filter((source) => source.models.length),
    expiresAt: provider.expiresAt,
  };
}

export function providerEnabled(providerId: string): boolean {
  if (!getAdminPolicy().disabledProviders.includes(providerId)) {
    if (getManagedProvider(providerId)) return managedProviderUsable(providerId);
    return true;
  }
  return false;
}

export function modelEnabled(providerId: string, model: string): boolean {
  if (!providerEnabled(providerId)) return false;
  const cleaned = String(model || '').trim();
  const managed = getManagedProvider(providerId);
  if (managed && !managedModelEnabled(providerId, cleaned)) return false;
  const policy = getAdminPolicy();
  return !policy.hiddenModels.includes(cleaned) && !policy.hiddenModels.includes(`${providerId}/${cleaned}`);
}
