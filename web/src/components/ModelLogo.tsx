import { type CSSProperties } from 'react';

type Brand = 'openai' | 'anthropic' | 'gemini' | 'nvidia' | 'openrouter' | 'deepseek' | 'groq' | 'xai' | 'custom';

interface ModelLogoProps {
  provider: string;
  model?: string;
  accent?: string;
  size?: number;
  title?: string;
}

const BRAND_COLORS: Record<Brand, string> = {
  openai: '#8aa4c8',
  anthropic: '#d97757',
  gemini: '#8b7cf6',
  nvidia: '#b98a45',
  openrouter: '#5b6cff',
  deepseek: '#4d6bfe',
  groq: '#f55036',
  xai: '#e7e9ea',
  custom: '#9098a5',
};

function detectBrand(provider: string, model: string): Brand {
  const text = `${provider} ${model}`.toLowerCase();
  if (/openai|gpt|o[134]-|codex/.test(text)) return 'openai';
  if (/anthropic|claude/.test(text)) return 'anthropic';
  if (/gemini|google|gemma/.test(text)) return 'gemini';
  if (/nvidia/.test(text)) return 'nvidia';
  if (/openrouter/.test(text)) return 'openrouter';
  if (/deepseek/.test(text)) return 'deepseek';
  if (/groq|llama|mixtral/.test(text)) return 'groq';
  if (/xai|x-ai|grok/.test(text)) return 'xai';
  return 'custom';
}

function Mark({ brand }: { brand: Brand }) {
  if (brand === 'openai') {
    return (
      <g fill="none" stroke="currentColor" strokeWidth="1.6">
        <circle cx="12" cy="8" r="4" /><circle cx="8.5" cy="14" r="4" /><circle cx="15.5" cy="14" r="4" />
      </g>
    );
  }
  if (brand === 'anthropic') return <path fill="currentColor" d="M12 3.5 21 20H16l-2.1-4.2H10L7.9 20H3L12 3.5Zm0 6-1.5 3.3h3L12 9.5Z" />;
  if (brand === 'gemini') return <path fill="currentColor" d="M12 2.5c.55 4.8 2.7 7 7.5 7.5-4.8.55-7 2.7-7.5 7.5-.55-4.8-2.7-7-7.5-7.5 4.8-.55 7-2.7 7.5-7.5Z" />;
  if (brand === 'nvidia') {
    return <g fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M3 12c3.2-4.5 14.8-4.5 18 0-3.2 4.5-14.8 4.5-18 0Z" /><circle cx="12" cy="12" r="2.6" /></g>;
  }
  if (brand === 'openrouter') return <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M5 8h11l-3-3M19 16H8l3 3" /><path d="M16 8l3 3M8 16l-3-3" /></g>;
  if (brand === 'deepseek') return <g><circle cx="12" cy="11" r="6" fill="none" stroke="currentColor" strokeWidth="1.8" /><path d="M6 15c2.5 2 9.5 2 12 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /><circle cx="14.5" cy="10" r="1" fill="currentColor" /></g>;
  if (brand === 'groq') return <g fill="currentColor"><rect x="4" y="7" width="12" height="2.6" rx="1.3" transform="rotate(-22 4 7)" /><rect x="6" y="12" width="13" height="2.6" rx="1.3" transform="rotate(-22 6 12)" /><rect x="8" y="17" width="10" height="2.6" rx="1.3" transform="rotate(-22 8 17)" /></g>;
  return <g fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></g>;
}

export default function ModelLogo({ provider, model = '', accent, size = 22, title }: ModelLogoProps) {
  const brand = detectBrand(provider, model);
  const color = accent || BRAND_COLORS[brand];
  const initials = (provider || model || '?').replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || '?';
  return (
    <span
      className={`model-logo brand-${brand}`}
      style={{ width: size, height: size, '--logo-color': color } as CSSProperties}
      title={title || model || provider}
      aria-hidden="true"
    >
      {brand === 'custom' ? <span className="model-logo-initials" style={{ fontSize: Math.max(8, size * 0.36) }}>{initials}</span> : (
        <svg viewBox="0 0 24 24" width="100%" height="100%" focusable="false"><Mark brand={brand} /></svg>
      )}
    </span>
  );
}
