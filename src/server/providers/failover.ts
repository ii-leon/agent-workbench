import { getPreset, type ProviderPreset } from '../config.js';
import type { ApiKeyEntry, LLMResult, ProviderAdapter, ProviderSettings } from '../types.js';
import { createAnthropicAdapter } from './anthropic.js';
import { createGeminiAdapter } from './gemini.js';
import { createOpenAIAdapter } from './openai-compatible.js';
import { activeKeyId, allKeysExhausted, isKeyExhausted, markKeyExhausted, resetProviderExhaustion, setActiveKey } from './key-state.js';
import { RateLimitError, isCredentialError, isRateLimitError } from './rate-limit.js';

export type KeyBlockedHandler = (key: ApiKeyEntry, error: unknown) => void;

function statusOf(error: unknown): unknown {
  return error && typeof error === 'object' ? (error as { status?: unknown }).status : undefined;
}

function isBlockingError(error: unknown): boolean {
  const status = statusOf(error);
  return isRateLimitError(error) || status === 401 || status === 'invalid_api_key' || isCredentialError(error);
}

function adapterFor(preset: ProviderPreset, settings: ProviderSettings): ProviderAdapter {
  if (preset.protocol === 'anthropic') return createAnthropicAdapter(preset, settings);
  if (preset.protocol === 'gemini') return createGeminiAdapter(preset, settings);
  return createOpenAIAdapter(preset, settings);
}

export function createFailoverAdapter(
  id: string,
  settings: ProviderSettings,
  keys: ApiKeyEntry[],
  onBlocked?: KeyBlockedHandler,
): ProviderAdapter {
  const preset = getPreset(id);
  return {
    id,
    async chat(turns, tools, options, onEvent): Promise<LLMResult> {
      const usable = keys.filter((entry) => entry.key && !isKeyExhausted(id, entry.id));
      if (!usable.length) {
        throw new Error(`All API keys for ${preset.name} are rate limited or exhausted. Add another key in Settings.`);
      }

      let lastError: unknown = new Error('No API key was usable.');
      for (const entry of usable) {
        let streamed = false;
        const keySettings: ProviderSettings = {
          ...settings,
          apiKey: entry.key,
          retryRateLimits: false,
        };
        try {
          const result = await adapterFor(preset, keySettings).chat(turns, tools, options, (event) => {
            if (event.type === 'text_delta' || event.type === 'thinking_delta') streamed = true;
            onEvent(event);
          });
          setActiveKey(id, entry.id);
          return result;
        } catch (error) {
          if (isBlockingError(error)) {
            markKeyExhausted(id, entry.id);
            try {
              onBlocked?.(entry, error);
            } catch {
              lastError = error;
            }
            lastError = error;
            if (streamed) onEvent({ type: 'reset' });
            const credential = statusOf(error) === 401 || isCredentialError(error);
            onEvent({
              type: 'notice',
              text: credential
                ? `${entry.label} was rejected — switching to the next API key…`
                : `${entry.label} hit its limit — switching to the next API key…`,
            });
            if (allKeysExhausted(id, keys.map((key) => key.id))) break;
            continue;
          }
          throw error;
        }
      }

      const message = lastError instanceof Error ? lastError.message : String(lastError);
      const delay = lastError instanceof RateLimitError ? lastError.retryAfterMs : undefined;
      if (!onBlocked) resetProviderExhaustion(id);
      throw new RateLimitError(`All API keys for ${preset.name} are blocked or exhausted. ${message}`, delay);
    },
  };
}

export function failoverActiveKey(id: string, keys: ApiKeyEntry[]): string {
  return activeKeyId(id, keys.map((key) => key.id));
}
