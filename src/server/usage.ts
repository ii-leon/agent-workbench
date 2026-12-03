import { getModelMetadata } from './model-metadata.js';
import type { StoredMessage, TokenUsage, UsageSummary } from './types.js';

type UsageRecord = Record<string, number>;

function numeric(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : undefined;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
}

function sources(record: Record<string, unknown>): Record<string, unknown>[] {
  const result: Record<string, unknown>[] = [record];
  for (const key of [
    'prompt_tokens_details', 'promptTokensDetails', 'input_tokens_details', 'inputTokensDetails',
    'completion_tokens_details', 'completionTokensDetails', 'output_tokens_details', 'outputTokensDetails',
    'usage', 'top_provider', 'cache_creation', 'cacheCreation',
  ]) {
    const nested = object(record[key]);
    if (nested) result.push(nested);
  }
  return result;
}

function pick(list: Record<string, unknown>[], keys: string[]): number | undefined {
  for (const source of list) {
    for (const key of keys) {
      const value = numeric(source[key]);
      if (value !== undefined) return value;
    }
  }
  return undefined;
}

export function normalizeUsage(value: unknown): UsageRecord | undefined {
  const raw = object(value);
  if (!raw) return undefined;
  const list = sources(raw);
  const inputTokens = pick(list, ['input_tokens', 'inputTokens', 'prompt_tokens', 'promptTokens', 'prompt', 'input']);
  const outputTokens = pick(list, [
    'output_tokens', 'outputTokens', 'completion_tokens', 'completionTokens', 'completion', 'output',
    'candidatesTokenCount', 'candidates_token_count',
  ]);
  const totalTokens = pick(list, ['total_tokens', 'totalTokens', 'total', 'totalTokenCount', 'total_token_count']);
  const cachedTokens = pick(list, [
    'cached_tokens', 'cachedTokens', 'cache_read_input_tokens', 'cacheReadInputTokens',
    'cache_read_tokens', 'cacheReadTokens', 'cachedContentTokenCount', 'cached_content_token_count',
    'cached_input_tokens',
  ]);
  const cacheWriteTokens = pick(list, [
    'cache_creation_input_tokens', 'cacheCreationInputTokens', 'cache_write_tokens', 'cacheWriteTokens',
    'cache_creation_tokens', 'cacheCreationTokens',
  ]);
  const reasoningTokens = pick(list, [
    'reasoning_tokens', 'reasoningTokens', 'thoughtsTokenCount', 'thoughts_token_count',
    'reasoningTokenCount', 'reasoning_token_count',
  ]);
  if (inputTokens === undefined && outputTokens === undefined && totalTokens === undefined && cachedTokens === undefined && cacheWriteTokens === undefined) {
    return undefined;
  }
  const result: UsageRecord = {
    inputTokens: inputTokens ?? Math.max(0, (totalTokens ?? 0) - (outputTokens ?? 0)),
    outputTokens: outputTokens ?? Math.max(0, (totalTokens ?? 0) - (inputTokens ?? 0)),
    totalTokens: totalTokens ?? (inputTokens ?? 0) + (outputTokens ?? 0),
  };
  if (cachedTokens !== undefined) result.cachedTokens = cachedTokens;
  if (cacheWriteTokens !== undefined) result.cacheWriteTokens = cacheWriteTokens;
  if (reasoningTokens !== undefined) result.reasoningTokens = reasoningTokens;
  return result;
}

function round(value: number): number {
  return Math.round(value * 1_000_000) / 1_000_000;
}

export function buildStoredUsage(value: unknown, providerId: string, model: string): TokenUsage | undefined {
  const normalized = normalizeUsage(value);
  if (!normalized) return undefined;
  const metadata = getModelMetadata(providerId, model);
  const pricing = metadata?.pricing;
  const inputTokens = normalized.inputTokens;
  const outputTokens = normalized.outputTokens;
  const totalTokens = normalized.totalTokens;
  const cachedTokens = normalized.cachedTokens;
  const cacheWriteTokens = normalized.cacheWriteTokens;
  let costUsd: number | undefined;
  if (pricing) {
    const cached = cachedTokens ?? 0;
    const written = cacheWriteTokens ?? 0;
    const billableInput = Math.max(0, inputTokens - cached - written);
    let total = 0;
    if (pricing.inputPerM !== undefined) total += billableInput * pricing.inputPerM / 1_000_000;
    if (pricing.outputPerM !== undefined) total += outputTokens * pricing.outputPerM / 1_000_000;
    if (pricing.cacheReadPerM !== undefined && cached) total += cached * pricing.cacheReadPerM / 1_000_000;
    else if (pricing.inputPerM !== undefined && cached) total += cached * pricing.inputPerM / 1_000_000;
    if (pricing.cacheWritePerM !== undefined && written) total += written * pricing.cacheWritePerM / 1_000_000;
    else if (pricing.inputPerM !== undefined && written) total += written * pricing.inputPerM / 1_000_000;
    costUsd = round(total);
  }
  const contextLength = metadata?.contextLength;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(normalized.reasoningTokens !== undefined ? { reasoningTokens: normalized.reasoningTokens } : {}),
    provider: providerId,
    model,
    ...(costUsd !== undefined ? { costUsd } : {}),
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(contextLength !== undefined ? { contextRemaining: Math.max(0, contextLength - totalTokens) } : {}),
  };
}

function add(a: number | undefined, b: number | undefined): number | undefined {
  if (a === undefined && b === undefined) return undefined;
  return (a ?? 0) + (b ?? 0);
}

export function summarizeUsage(messages: StoredMessage[]): UsageSummary {
  const summary: UsageSummary = { inputTokens: 0, outputTokens: 0, totalTokens: 0, byModel: [] };
  const byKey = new Map<string, TokenUsage>();
  let latestContext: TokenUsage | undefined;

  for (const message of messages) {
    const usage = message.role === 'assistant' ? message.usage : undefined;
    if (!usage) continue;
    summary.inputTokens += usage.inputTokens;
    summary.outputTokens += usage.outputTokens;
    summary.totalTokens += usage.totalTokens;
    summary.costUsd = add(summary.costUsd, usage.costUsd);
    if (usage.contextLength !== undefined) latestContext = usage;
    const key = `${usage.provider || 'unknown'}:${usage.model || 'unknown'}`;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, { ...usage });
      continue;
    }
    existing.inputTokens += usage.inputTokens;
    existing.outputTokens += usage.outputTokens;
    existing.totalTokens += usage.totalTokens;
    existing.costUsd = add(existing.costUsd, usage.costUsd);
    if (usage.cachedTokens !== undefined) existing.cachedTokens = add(existing.cachedTokens, usage.cachedTokens);
    if (usage.cacheWriteTokens !== undefined) existing.cacheWriteTokens = add(existing.cacheWriteTokens, usage.cacheWriteTokens);
    if (usage.reasoningTokens !== undefined) existing.reasoningTokens = add(existing.reasoningTokens, usage.reasoningTokens);
  }

  if (latestContext?.contextLength !== undefined) {
    summary.contextLength = latestContext.contextLength;
    summary.contextRemaining = latestContext.contextRemaining;
  }
  summary.byModel = [...byKey.values()].sort((a, b) => b.totalTokens - a.totalTokens);
  return summary;
}
