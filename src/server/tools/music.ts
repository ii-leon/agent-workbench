import fs from 'node:fs';
import path from 'node:path';
import { safeFetch } from './net.js';
import { previewUrl, relativeDisplay, resolveSafe } from './workspace.js';
import type { ToolOutcome } from '../types.js';

const DEFAULT_ENDPOINT = 'https://api.airforce/v1/audio/music';
const DEFAULT_MODEL = 'suno-v5.5';
const DEFAULT_OUTPUT = 'track.mp3';
const MAX_AUDIO_BYTES = 60 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 180_000;
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'oga', 'm4a', 'aac', 'flac', 'webm', 'opus']);

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(Math.round(n), min), max);
}

function redact(text: string, key: string): string {
  let out = text.slice(0, 3000);
  if (key) out = out.split(key).join('[redacted]');
  return out.replace(/(Bearer\s+)\S+/gi, '$1[redacted]');
}

function timeoutSignal(parent: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (parent.aborted) controller.abort();
  else parent.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent.removeEventListener('abort', onAbort);
    },
  };
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function findAudioUrl(value: unknown, depth = 0): string | null {
  if (value == null || depth > 5) return null;
  if (typeof value === 'string') return /^https?:\/\//i.test(value.trim()) ? value.trim() : null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findAudioUrl(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferred = ['audio_url', 'audioUrl', 'download_url', 'downloadUrl', 'file_url', 'fileUrl', 'url', 'href', 'audio'];
    for (const key of preferred) {
      const found = findAudioUrl(record[key], depth + 1);
      if (found) return found;
    }
    for (const [key, item] of Object.entries(record)) {
      if (preferred.includes(key)) continue;
      const found = findAudioUrl(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function findBase64(value: unknown, depth = 0): string | null {
  if (value == null || depth > 5) return null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^data:audio\/[^;]*;base64,/i.test(text)) return text.slice(text.indexOf(',') + 1).replace(/\s/g, '');
    if (text.length > 256 && text.length < MAX_AUDIO_BYTES * 2 && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) {
      return text.replace(/\s/g, '');
    }
    return null;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findBase64(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferred = ['audio_base64', 'audioBase64', 'b64_json', 'b64', 'base64', 'data', 'audio', 'content'];
    for (const key of preferred) {
      const found = findBase64(record[key], depth + 1);
      if (found) return found;
    }
    for (const [key, item] of Object.entries(record)) {
      if (preferred.includes(key)) continue;
      const found = findBase64(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

async function readBytes(response: Response): Promise<{ bytes?: Buffer; error?: string }> {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_AUDIO_BYTES) return { error: `Audio response is too large (${declared} bytes).` };
  const buffer = Buffer.from(await response.arrayBuffer());
  if (!buffer.length) return { error: 'The music API returned an empty audio body.' };
  if (buffer.length > MAX_AUDIO_BYTES) return { error: `Audio response is too large (${buffer.length} bytes).` };
  return { bytes: buffer };
}

async function audioFromResponse(
  response: Response,
  endpoint: string,
  key: string,
  signal: AbortSignal,
): Promise<{ bytes?: Buffer; source?: string; error?: string }> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('json') || contentType.includes('text/plain')) {
    const text = await response.text();
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { error: `Unexpected non-audio response: ${redact(text, key).slice(0, 300)}` };
    }
    const url = findAudioUrl(json);
    if (url) {
      const headers: Record<string, string> = { Accept: 'audio/*, */*' };
      if (sameOrigin(url, endpoint)) headers.Authorization = `Bearer ${key}`;
      const download = await safeFetch(url, { headers, signal, maxBytes: MAX_AUDIO_BYTES });
      if (!download.ok) return { error: `Audio download failed with HTTP ${download.status}.` };
      const result = await readBytes(download);
      return { ...result, source: 'download URL returned by the API' };
    }
    const encoded = findBase64(json);
    if (encoded) return { bytes: Buffer.from(encoded, 'base64'), source: 'base64 payload in the response' };
    return { error: 'The music API returned JSON without audio bytes, a base64 payload or a download URL.' };
  }
  const result = await readBytes(response);
  return { ...result, source: 'audio response body' };
}

function detectFormat(bytes: Buffer): string | null {
  if (bytes.length >= 3 && bytes.toString('ascii', 0, 3) === 'ID3') return 'mp3';
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return 'mp3';
  if (bytes.length >= 12 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return 'wav';
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'OggS') return 'ogg';
  if (bytes.length >= 4 && bytes.toString('ascii', 0, 4) === 'fLaC') return 'flac';
  if (bytes.length >= 8 && bytes.toString('ascii', 4, 8) === 'ftyp') return 'm4a';
  return null;
}

export async function musicTool(args: Record<string, unknown>, parentSignal: AbortSignal): Promise<ToolOutcome> {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  if (!prompt) return { ok: false, output: 'Provide a prompt describing the music to generate.' };
  if (prompt.length > 4000) return { ok: false, output: 'The music prompt is too long (maximum 4000 characters).' };

  const key = (process.env.AIRFORCE_API_KEY || '').trim();
  if (!key) {
    return { ok: false, output: 'Music generation is not configured. Set AIRFORCE_API_KEY in the environment (see .env.example).' };
  }
  const endpoint = (process.env.AIRFORCE_MUSIC_URL || '').trim() || DEFAULT_ENDPOINT;
  if (!/^https:\/\//i.test(endpoint) && !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\//i.test(endpoint)) {
    return { ok: false, output: 'AIRFORCE_MUSIC_URL must be an https URL (or a local http URL for testing).' };
  }

  const rawOutput = typeof args.output === 'string' && args.output.trim() ? args.output.trim() : DEFAULT_OUTPUT;
  let file: string;
  try {
    file = resolveSafe(rawOutput);
  } catch (error) {
    return { ok: false, output: `Invalid output path: ${error instanceof Error ? error.message : String(error)}` };
  }
  const extension = path.extname(file).slice(1).toLowerCase();
  if (!AUDIO_EXTENSIONS.has(extension)) {
    return { ok: false, output: `Output must be an audio file with one of these extensions: ${[...AUDIO_EXTENSIONS].join(', ')}.` };
  }

  const model = typeof args.model === 'string' && args.model.trim() ? args.model.trim().slice(0, 80) : DEFAULT_MODEL;
  const duration = clampInt(args.duration_seconds, 60, 1, 600);
  const instrumental = args.instrumental !== false;

  const payload = { model, prompt, duration_seconds: duration, instrumental };
  const { signal, cleanup } = timeoutSignal(parentSignal);
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, audio/*, */*',
      },
      body: JSON.stringify(payload),
      signal,
    });
    if (!response.ok) {
      const detail = redact(await response.text(), key);
      return { ok: false, output: `Music API returned HTTP ${response.status}: ${detail}` };
    }
    const audio = await audioFromResponse(response, endpoint, key, signal);
    if (audio.error || !audio.bytes) return { ok: false, output: audio.error || 'No audio was returned.' };

    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, audio.bytes);

    const relative = relativeDisplay(file);
    const detected = detectFormat(audio.bytes);
    const note = detected && detected !== extension ? `\nNote: the response looks like ${detected.toUpperCase()} data saved with a .${extension} extension.` : '';
    return {
      ok: true,
      output: [
        `Music generated and saved to ${relative}`,
        `Size: ${audio.bytes.length} bytes | Model: ${model} | Duration: ${duration}s | Instrumental: ${instrumental ? 'yes' : 'no'}`,
        `Source: ${audio.source}`,
        `Play: [${relative}](${previewUrl(relative)})${note}`,
      ].join('\n'),
      audio: previewUrl(relative),
    };
  } catch (error) {
    if (signal.aborted) {
      return {
        ok: false,
        output: parentSignal.aborted
          ? 'Music generation was cancelled.'
          : `Music generation timed out after ${REQUEST_TIMEOUT_MS / 1000} seconds.`,
      };
    }
    return { ok: false, output: `Music generation failed: ${redact(error instanceof Error ? error.message : String(error), key)}` };
  } finally {
    cleanup();
  }
}
