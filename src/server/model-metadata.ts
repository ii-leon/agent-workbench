import { getPreset, providerApiKeys, settingsForProvider } from './config.js';
import { currentUserId } from './context.js';
import { isKeyExhausted, markKeyExhausted, resetKeyExhaustion } from './providers/key-state.js';
import type { ModelMetadata, ModelPricing } from './types.js';

const CACHE_TTL_MS = 6 * 60 * 60_000;
const cache = new Map<string, { at: number; entries: ModelMetadata[]; byId: Map<string, ModelMetadata> }>();
const inflight = new Map<string, Promise<ModelMetadata[]>>();

function cacheKey(providerId: string): string {
  return `${currentUserId() || 'global'}:${providerId}`;
}

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

function firstNumber(record: Record<string, unknown>, keys: string[]): number | undefined {
  for (const key of keys) {
    const value = numeric(record[key]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function parsePricing(raw: Record<string, unknown>): ModelPricing | undefined {
  const pricing = object(raw.pricing) || raw;
  const perM = (keys: string[]) => firstNumber(pricing, keys);
  const perToken = (keys: string[]) => {
    const value = firstNumber(pricing, keys);
    return value === undefined ? undefined : value * 1_000_000;
  };
  const inputPerM = perM(['input_usd_per_1m', 'input_usd_per_1M', 'prompt_usd_per_1m', 'input_per_1m', 'inputPerM'])
    ?? perToken(['prompt', 'input', 'input_cost_per_token', 'inputCostPerToken']);
  const outputPerM = perM(['output_usd_per_1m', 'output_usd_per_1M', 'completion_usd_per_1m', 'output_per_1m', 'outputPerM'])
    ?? perToken(['completion', 'output', 'output_cost_per_token', 'outputCostPerToken']);
  const cacheReadPerM = perM(['cache_read_usd_per_1m', 'cache_read_per_1m', 'cached_input_usd_per_1m', 'cacheReadPerM'])
    ?? perToken(['cached_input', 'cache_read_input_token', 'cache_read_input_tokens', 'cacheReadInputTokens']);
  const cacheWritePerM = perM(['cache_write_usd_per_1m', 'cache_write_per_1m', 'cached_write_usd_per_1m', 'cacheWritePerM'])
    ?? perToken(['cache_creation_input_token', 'cache_creation_input_tokens', 'cacheCreationInputTokens']);
  if (inputPerM === undefined && outputPerM === undefined && cacheReadPerM === undefined && cacheWritePerM === undefined) {
    return undefined;
  }
  return {
    ...(inputPerM !== undefined ? { inputPerM } : {}),
    ...(outputPerM !== undefined ? { outputPerM } : {}),
    ...(cacheReadPerM !== undefined ? { cacheReadPerM } : {}),
    ...(cacheWritePerM !== undefined ? { cacheWritePerM } : {}),
  };
}

function normalizeModel(value: unknown): ModelMetadata | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const id = String(raw.id ?? raw.name ?? '').trim();
  if (!id) return undefined;
  const topProvider = object(raw.top_provider);
  const contextLength = firstNumber(raw, ['context_length', 'contextLength', 'context_window', 'contextWindow', 'max_model_len'])
    ?? (topProvider ? firstNumber(topProvider, ['context_length', 'contextLength']) : undefined);
  const maxOutputTokens = firstNumber(raw, ['max_output_tokens', 'maxOutputTokens', 'max_tokens', 'maxTokens'])
    ?? (topProvider ? firstNumber(topProvider, ['max_completion_tokens', 'maxCompletionTokens']) : undefined);
  const label = typeof raw.label === 'string' ? raw.label : typeof raw.name === 'string' ? raw.name : undefined;
  const tier = typeof raw.tier === 'string' ? raw.tier : undefined;
  const family = typeof raw.family === 'string' ? raw.family : undefined;
  const pricing = parsePricing(raw);
  return {
    id,
    ...(label ? { label } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(tier ? { tier } : {}),
    ...(family ? { family } : {}),
    ...(pricing ? { pricing } : {}),
  };
}

function store(providerId: string, entries: ModelMetadata[]): ModelMetadata[] {
  const byId = new Map(entries.map((entry) => [entry.id, entry]));
  cache.set(cacheKey(providerId), { at: Date.now(), entries, byId });
  return entries;
}

export function recordModelList(providerId: string, values: unknown[]): ModelMetadata[] {
  const entries = values.map(normalizeModel).filter((entry): entry is ModelMetadata => Boolean(entry));
  return store(providerId, entries);
}

export function getModelMetadata(providerId: string, model: string): ModelMetadata | undefined {
  const entry = cache.get(cacheKey(providerId));
  if (!entry || Date.now() - entry.at > CACHE_TTL_MS) return undefined;
  return entry.byId.get(model);
}

export function getModelMetadataList(providerId: string): ModelMetadata[] {
  const entry = cache.get(cacheKey(providerId));
  if (!entry || Date.now() - entry.at > CACHE_TTL_MS) return [];
  return entry.entries;
}

async function fetchModels(providerId: string): Promise<ModelMetadata[]> {
  const preset = getPreset(providerId);
  const settings = settingsForProvider(providerId);
  const keys = providerApiKeys(providerId).filter((key) => key.key && !isKeyExhausted(providerId, key.id));
  const baseUrl = (settings.baseUrl || preset.baseUrl || '').replace(/\/+$/, '');
  let probe: URL;
  try {
    probe = new URL(baseUrl);
  } catch {
    return [];
  }
  if (!['http:', 'https:'].includes(probe.protocol)) return [];

  for (const key of keys.length ? keys : [{ id: '', key: '' }]) {
    const url = new URL(`${baseUrl}/models`);
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (preset.protocol === 'anthropic') {
      headers['x-api-key'] = key.key;
      headers['anthropic-version'] = '2023-06-01';
    } else if (preset.protocol === 'gemini') {
      if (key.key) url.searchParams.set('key', key.key);
    } else if (key.key) {
      headers.Authorization = `Bearer ${key.key}`;
    }
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        if (key.id && response.status === 429) markKeyExhausted(providerId, key.id);
        continue;
      }
      const payload = await response.json() as { data?: unknown[]; models?: unknown[] } | unknown[];
      const values = Array.isArray(payload)
        ? payload
        : Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : [];
      if (key.id) resetKeyExhaustion(providerId, key.id);
      return recordModelList(providerId, values);
    } catch {
      continue;
    }
  }
  return [];
}

export async function ensureModels(providerId: string): Promise<ModelMetadata[]> {
  const cached = cache.get(cacheKey(providerId));
  if (cached && Date.now() - cached.at <= CACHE_TTL_MS) return cached.entries;
  const pending = inflight.get(cacheKey(providerId));
  if (pending) return pending;
  const task = fetchModels(providerId).finally(() => inflight.delete(cacheKey(providerId)));
  inflight.set(cacheKey(providerId), task);
  return task;
}
