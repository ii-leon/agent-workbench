import { FREE_AGENT_ID, blockManagedProviderKey } from '../adminStore.js';
import { PROVIDER_PRESETS, getPreset, getSettings, providerApiKeys, settingsForProvider, updateSettings } from '../config.js';
import { createFailoverAdapter } from './failover.js';
import type { ProviderAdapter, ProviderSettings } from '../types.js';
import { createAnthropicAdapter } from './anthropic.js';
import { createGeminiAdapter } from './gemini.js';
import { createOpenAIAdapter } from './openai-compatible.js';

export function createAdapter(id: string, providerSettings: ProviderSettings): ProviderAdapter {
  const preset = getPreset(id);
  if (preset.protocol === 'anthropic') return createAnthropicAdapter(preset, providerSettings);
  if (preset.protocol === 'gemini') return createGeminiAdapter(preset, providerSettings);
  return createOpenAIAdapter(preset, providerSettings);
}

export function getProvider(id?: string): ProviderAdapter {
  const settings = getSettings();
  const preset = getPreset(id || settings.activeProvider);
  const providerSettings = settingsForProvider(preset.id);
  const keys = providerApiKeys(preset.id);
  if (keys.length > 1 || preset.id === FREE_AGENT_ID) {
    const onBlocked = preset.id === FREE_AGENT_ID
      ? (key: { id: string }) => blockManagedProviderKey(preset.id, key.id)
      : undefined;
    return createFailoverAdapter(preset.id, providerSettings, keys, onBlocked);
  }
  return createAdapter(preset.id, providerSettings);
}

export function getProviderWithModel(id: string, model?: string): ProviderAdapter {
  const preset = getPreset(id);
  const providerSettings = settingsForProvider(preset.id, model);
  const keys = providerApiKeys(preset.id, model);
  if (keys.length > 1 || preset.id === FREE_AGENT_ID) {
    const onBlocked = preset.id === FREE_AGENT_ID
      ? (key: { id: string }) => blockManagedProviderKey(preset.id, key.id)
      : undefined;
    return createFailoverAdapter(preset.id, providerSettings, keys, onBlocked);
  }
  return createAdapter(preset.id, providerSettings);
}

export function currentProviderId(): string {
  return getSettings().activeProvider;
}

export function findFallbackProvider(currentId: string, unavailable = new Set<string>()): string | undefined {
  const settings = getSettings();
  const preferred = ['gemini', 'nvidia', 'openrouter', 'deepseek', 'groq', 'xai', 'openai', 'anthropic'];
  const ids = [...new Set([
    ...preferred,
    ...PROVIDER_PRESETS.map((preset) => preset.id),
    ...settings.customProviders.map((provider) => provider.id),
  ])];
  return ids.find((id) => id !== currentId && id !== FREE_AGENT_ID && !unavailable.has(id) && providerApiKeys(id).length > 0);
}

export function updateProviderModel(id: string, model: string): void {
  if (id === FREE_AGENT_ID) return;
  const settings = getSettings();
  const custom = settings.customProviders.find((provider) => provider.id === id);
  if (custom) {
    const next = structuredClone(settings);
    const target = next.customProviders.find((provider) => provider.id === id);
    if (!target) return;
    target.model = model;
    updateSettings(next);
    return;
  }
  const provider = settings.providers[id];
  if (!provider) return;
  updateSettings({
    ...settings,
    providers: { ...settings.providers, [id]: { ...provider, model } },
  });
}

export function activateProvider(id: string): void {
  const settings = getSettings();
  if (settings.activeProvider === id) return;
  updateSettings({ ...settings, activeProvider: id });
}
