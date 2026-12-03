const QUOTA_PATTERN = /\b429\b|quota|rate.?limit|too many requests|resource_exhausted|exceeded your current quota/i;
const CREDENTIAL_PATTERN = /\b401\b|invalid[_\s-]?api[_\s-]?key|incorrect[_\s-]?api[_\s-]?key|api[_\s-]?key[^\n]{0,60}invalid|authentication[_\s-]?failed|unauthorized|invalid[_\s-]?token|token[^\n]{0,40}(?:expired|invalid)/i;
const MAX_RETRY_MS = 30 * 24 * 60 * 60 * 1000;

export class RateLimitError extends Error {
  readonly retryAfterMs: number;

  constructor(message: string, retryAfterMs?: number) {
    super(message);
    this.name = 'RateLimitError';
    this.retryAfterMs = normalizeDelay(retryAfterMs) ?? 60_000;
  }
}

export type ProviderUnavailableReason = 'model' | 'access';

export class ProviderUnavailableError extends Error {
  readonly status: number;
  readonly reason: ProviderUnavailableReason;
  readonly suggestedModel?: string;

  constructor(message: string, status: number, reason: ProviderUnavailableReason, suggestedModel?: string) {
    super(message);
    this.name = 'ProviderUnavailableError';
    this.status = status;
    this.reason = reason;
    this.suggestedModel = suggestedModel;
  }
}

export function isProviderUnavailableError(error: unknown): error is ProviderUnavailableError {
  return error instanceof ProviderUnavailableError;
}

export function isModelUnavailableMessage(message: string): boolean {
  return /\b404\b|model[^\n]{0,80}(?:no longer available|not found|does not exist|unavailable)|(?:no longer available|not found|does not exist)[^\n]{0,80}model/i.test(message);
}

export function isAccessDeniedMessage(message: string): boolean {
  return /\b403\b|free tier is not available|set up billing|permission[_\s-]?denied|access[_\s-]?denied|api key[^\n]{0,60}(?:invalid|not authorized)/i.test(message);
}

function normalizeDelay(value: unknown): number | undefined {
  const ms = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(ms) || ms <= 0) return undefined;
  return Math.min(MAX_RETRY_MS, Math.max(1_000, ms));
}

export function isRateLimitMessage(message: string): boolean {
  return QUOTA_PATTERN.test(message);
}

export function isRateLimitError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return error instanceof RateLimitError || isRateLimitMessage(message);
}

export function isCredentialError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return CREDENTIAL_PATTERN.test(message);
}

function parseDuration(text: string): number | undefined {
  const clean = text.replace(/,/g, '').trim();
  const match = clean.match(/^(?:(\d+(?:\.\d+)?)\s*d(?:ays?)?)?\s*(?:(\d+(?:\.\d+)?)\s*h(?:ours?)?)?\s*(?:(\d+(?:\.\d+)?)\s*m(?:in(?:ute)?s?)?)?\s*(?:(\d+(?:\.\d+)?)\s*s(?:ec(?:ond)?s?)?)?$/i);
  if (!match || !match.slice(1).some(Boolean)) return undefined;
  const [days = 0, hours = 0, minutes = 0, seconds = 0] = match.slice(1).map((part) => (part ? Number(part) : 0));
  const total = ((days * 24 + hours) * 60 + minutes) * 60 + seconds;
  return normalizeDelay(total * 1000);
}

function parseClock(text: string): number | undefined {
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return undefined;
  return normalizeDelay(parsed - Date.now());
}

export function parseRetryDelayValue(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value).trim();
  if (!text) return undefined;
  return parseDuration(text) ?? parseClock(text) ?? normalizeDelay(Number(text) * 1000);
}

export function parseRetryDelayText(text: string): number | undefined {
  if (!text) return undefined;
  const retryIn = text.match(/retry(?:\s+in|:)?\s*([0-9][0-9a-z.,\s:]*)/i);
  if (retryIn) {
    const candidate = retryIn[1].replace(/[.,;:)]+$/, '').trim();
    const delay = parseDuration(candidate) ?? parseClock(candidate) ?? normalizeDelay(Number(candidate) * 1000);
    if (delay) return delay;
  }
  const duration = text.match(/\b(\d+(?:\.\d+)?)\s*(ms|s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hour|hours)\b/i);
  if (duration) {
    const amount = Number(duration[1]);
    const unit = duration[2].toLowerCase();
    const factor = unit === 'ms' ? 1 : unit.startsWith('s') ? 1000 : unit.startsWith('m') ? 60_000 : 3_600_000;
    return normalizeDelay(amount * factor);
  }
  return undefined;
}

function findRetryValue(value: unknown, depth = 0): string | undefined {
  if (depth > 8 || value === null || value === undefined) return undefined;
  if (typeof value === 'string' || typeof value === 'number') return undefined;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findRetryValue(item, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ['retryDelay', 'retry_delay', 'retryAfter', 'retry-after', 'retryIn']) {
    const candidate = record[key];
    if (typeof candidate === 'string' || typeof candidate === 'number') return String(candidate);
  }
  for (const nested of Object.values(record)) {
    const found = findRetryValue(nested, depth + 1);
    if (found) return found;
  }
  return undefined;
}

export function parseRetryDelayPayload(payload: Record<string, unknown>): number | undefined {
  const direct = findRetryValue(payload);
  if (direct) {
    const parsed = parseRetryDelayValue(direct) ?? parseRetryDelayText(direct);
    if (parsed) return parsed;
  }
  return parseRetryDelayText(JSON.stringify(payload));
}

export function rateLimitMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
