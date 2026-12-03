import fs from 'node:fs';
import path from 'node:path';
import { getPreset, getSettings, providerApiKeys, settingsForProvider } from '../config.js';
import { activeKeyId } from '../providers/key-state.js';
import { safeFetch } from './net.js';
import { previewUrl, relativeDisplay, resolveSafe } from './workspace.js';
import type { ToolOutcome } from '../types.js';

const DEFAULT_BASE_URL = 'https://gen.pollinations.ai';
const OUTPUT_EXTENSIONS = new Set(['mp4', 'webm']);
const MAX_BYTES = 256 * 1024 * 1024;
const GENERATION_TIMEOUT_MS = 600_000;
const POLL_INTERVAL_MS = 5000;
const SUCCESS_STATUSES = new Set(['completed', 'succeeded', 'success', 'done', 'finished', 'ready']);
const FAILURE_STATUSES = new Set(['failed', 'error', 'cancelled', 'canceled', 'rejected']);

interface VideoProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

interface GeneratedVideo {
  bytes: Buffer;
  source: string;
  contentType?: string;
}

function cleanUrl(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

function videoApiRoot(provider: VideoProvider): string {
  const raw = cleanUrl(provider.baseUrl);
  return cleanUrl(raw.replace(/\/videos\/?$/i, '')) || DEFAULT_BASE_URL;
}

function videosEndpoint(provider: VideoProvider): string {
  const raw = cleanUrl(provider.baseUrl);
  if (/\/videos\/?$/i.test(raw)) return cleanUrl(raw);
  const root = videoApiRoot(provider);
  if (/\/v\d+(?:\.\d+)?$/i.test(root)) return `${root}/videos`;
  return `${root}/v1/videos`;
}

function isPollinations(provider: VideoProvider): boolean {
  return /pollination/i.test(`${provider.id} ${provider.name} ${provider.baseUrl}`);
}

function resolveVideoProvider(): VideoProvider | null {
  const settings = getSettings();
  const id = settings.activeProvider;
  const model = settingsForProvider(id).model || getPreset(id).defaultModel;
  if (!model) return null;
  const configured = settingsForProvider(id, model);
  if (!configured.baseUrl) return null;
  const keys = providerApiKeys(id, model);
  const active = keys.find((key) => key.id === activeKeyId(id, keys.map((entry) => entry.id)));
  return {
    id,
    name: getPreset(id).name || id,
    baseUrl: cleanUrl(configured.baseUrl),
    apiKey: active?.key || configured.apiKey || '',
    model,
  };
}

function redact(text: string, key: string): string {
  let out = text.slice(0, 3000);
  if (key) out = out.split(key).join('[redacted]');
  return out.replace(/(Bearer\s+)\S+/gi, '$1[redacted]');
}

function errorDetail(text: string, key: string): string {
  return redact(text, key).replace(/\s+/g, ' ').trim().slice(0, 500);
}

function absoluteUrl(value: string, base: string): string {
  try {
    const parsed = new URL(value, base);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : '';
  } catch {
    return '';
  }
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

function findDownloadUrl(value: unknown, depth = 0): string | null {
  if (value == null || depth > 5) return null;
  if (typeof value === 'string' && /^https?:\/\//i.test(value.trim())) return value.trim();
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findDownloadUrl(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const preferred = ['video_url', 'videoUrl', 'download_url', 'downloadUrl', 'file_url', 'fileUrl', 'url', 'result', 'output', 'href', 'video'];
    for (const key of preferred) {
      const found = findDownloadUrl(record[key], depth + 1);
      if (found) return found;
    }
    for (const [key, item] of Object.entries(record)) {
      if (preferred.includes(key)) continue;
      const found = findDownloadUrl(item, depth + 1);
      if (found) return found;
    }
  }
  return null;
}

function findBase64(value: unknown, depth = 0): string | null {
  if (value == null || depth > 5) return null;
  if (typeof value === 'string') {
    const text = value.trim();
    if (/^data:video\/[^;]*;base64,/i.test(text)) return text.slice(text.indexOf(',') + 1).replace(/\s/g, '');
    if (text.length > 256 && text.length < MAX_BYTES * 2 && /^[A-Za-z0-9+/=\r\n]+$/.test(text)) return text.replace(/\s/g, '');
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
    const preferred = ['b64_json', 'base64', 'video_base64', 'videoBase64', 'b64', 'data', 'video', 'output', 'result'];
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

async function readBytes(response: Response): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > MAX_BYTES) throw new Error(`Video response is too large (${declared} bytes).`);
  const reader = response.body?.getReader();
  if (!reader) {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (!buffer.length) throw new Error('The video provider returned an empty file.');
    if (buffer.length > MAX_BYTES) throw new Error(`Video response is too large (${buffer.length} bytes).`);
    return buffer;
  }
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > MAX_BYTES) throw new Error(`Video response is too large (${received} bytes).`);
      chunks.push(Buffer.from(value));
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = Buffer.concat(chunks, received);
  if (!buffer.length) throw new Error('The video provider returned an empty file.');
  return buffer;
}

async function videoFromResponse(
  response: Response,
  endpoint: string,
  key: string,
  signal: AbortSignal,
): Promise<GeneratedVideo> {
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('json') || contentType.includes('text/plain')) {
    const text = await response.text();
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error(`Unexpected non-video response: ${errorDetail(text, key).slice(0, 300)}`);
    }
    const foundUrl = findDownloadUrl(payload);
    if (foundUrl) {
      const url = absoluteUrl(foundUrl, response.url || endpoint);
      if (!url) throw new Error('The video provider returned an invalid download URL.');
      return downloadVideo(url, endpoint, key, signal);
    }
    const encoded = findBase64(payload);
    if (encoded) return { bytes: Buffer.from(encoded, 'base64'), source: 'base64 payload in the response' };
    throw new Error('The video provider returned JSON without video bytes, a base64 payload or a download URL.');
  }
  return {
    bytes: await readBytes(response),
    source: 'video response body',
    contentType: response.headers.get('content-type') || '',
  };
}

async function downloadVideo(url: string, endpoint: string, key: string, signal: AbortSignal): Promise<GeneratedVideo> {
  const headers: Record<string, string> = { Accept: 'video/*, */*' };
  if (key && sameOrigin(url, endpoint)) headers.Authorization = `Bearer ${key}`;
  const response = await safeFetch(url, { headers, signal, maxBytes: MAX_BYTES });
  if (!response.ok) throw new Error(`Video download failed with HTTP ${response.status}.`);
  const video = await videoFromResponse(response, url, key, signal);
  return { ...video, source: 'download URL returned by the provider' };
}

function taskStatus(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  return String(record.status ?? record.state ?? '').toLowerCase();
}

function taskId(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const record = payload as Record<string, unknown>;
  for (const key of ['id', 'task_id', 'taskId', 'video_id', 'videoId', 'request_id', 'requestId']) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 200);
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Run cancelled.'));
      return;
    }
    let timer: ReturnType<typeof setTimeout>;
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Run cancelled.'));
    };
    timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function authHeaders(provider: VideoProvider, accept = 'application/json'): Record<string, string> {
  const headers: Record<string, string> = { Accept: accept };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
  return headers;
}

async function parseJsonResponse(response: Response, provider: VideoProvider): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${provider.name} video API returned a non-JSON response: ${errorDetail(text, provider.apiKey).slice(0, 300)}`);
  }
}

async function downloadFromCompleted(
  payload: unknown,
  id: string,
  provider: VideoProvider,
  videos: string,
  signal: AbortSignal,
): Promise<GeneratedVideo> {
  const found = findDownloadUrl(payload);
  if (found) {
    const url = absoluteUrl(found, videos);
    if (!url) throw new Error('The video provider returned an invalid download URL.');
    return downloadVideo(url, videos, provider.apiKey, signal);
  }
  const encoded = findBase64(payload);
  if (encoded) return { bytes: Buffer.from(encoded, 'base64'), source: 'base64 payload in the response' };
  if (id) {
    const contentEndpoint = `${videos}/${encodeURIComponent(id)}/content`;
    const response = await fetch(contentEndpoint, { headers: authHeaders(provider, 'video/*, */*'), signal });
    if (response.ok) {
      const video = await videoFromResponse(response, contentEndpoint, provider.apiKey, signal);
      return { ...video, source: 'video content endpoint returned by the provider' };
    }
  }
  throw new Error('The video provider finished but returned no video URL, base64 payload or content endpoint.');
}

async function generatePollinationsVideo(
  provider: VideoProvider,
  prompt: string,
  model: string,
  duration: number,
  signal: AbortSignal,
): Promise<GeneratedVideo> {
  const root = videoApiRoot(provider).replace(/\/v1$/i, '') || DEFAULT_BASE_URL;
  const endpoint = `${root}/video/${encodeURIComponent(prompt)}`;
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new Error('The configured video provider has an invalid base URL.');
  }
  url.searchParams.set('model', model);
  url.searchParams.set('duration', String(duration));
  const response = await fetch(url.toString(), {
    headers: authHeaders(provider, 'video/*, application/json, */*'),
    signal,
  });
  if (!response.ok) {
    throw new Error(`${provider.name} video API returned ${response.status}: ${errorDetail(await response.text(), provider.apiKey)}`);
  }
  return videoFromResponse(response, endpoint, provider.apiKey, signal);
}

async function generateAsyncVideo(
  provider: VideoProvider,
  prompt: string,
  model: string,
  duration: number,
  size: string,
  resolution: string,
  signal: AbortSignal,
): Promise<GeneratedVideo> {
  const videos = videosEndpoint(provider);
  const form = new FormData();
  form.set('model', model);
  form.set('prompt', prompt);
  form.set('seconds', String(duration));
  if (size) form.set('size', size);
  if (resolution) form.set('resolution', resolution);

  const created = await fetch(videos, { method: 'POST', headers: authHeaders(provider), body: form, signal });
  if (!created.ok) {
    throw new Error(`${provider.name} video API returned ${created.status}: ${errorDetail(await created.text(), provider.apiKey)}`);
  }
  const createdPayload = await parseJsonResponse(created, provider);
  const status = taskStatus(createdPayload);
  if (SUCCESS_STATUSES.has(status) || (!status && findDownloadUrl(createdPayload))) {
    return downloadFromCompleted(createdPayload, taskId(createdPayload), provider, videos, signal);
  }
  if (FAILURE_STATUSES.has(status)) {
    throw new Error(`${provider.name} rejected the video task: ${errorDetail(JSON.stringify(createdPayload), provider.apiKey)}`);
  }
  const id = taskId(createdPayload);
  if (!id) throw new Error(`${provider.name} did not return a video task id.`);

  const deadline = Date.now() + GENERATION_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await delay(Math.min(POLL_INTERVAL_MS, Math.max(250, deadline - Date.now())), signal);
    const statusEndpoint = `${videos}/${encodeURIComponent(id)}`;
    const response = await fetch(statusEndpoint, { headers: authHeaders(provider), signal });
    if (!response.ok) {
      throw new Error(`${provider.name} video status returned ${response.status}: ${errorDetail(await response.text(), provider.apiKey)}`);
    }
    const payload = await parseJsonResponse(response, provider);
    const current = taskStatus(payload);
    if (SUCCESS_STATUSES.has(current) || (!current && findDownloadUrl(payload))) {
      return downloadFromCompleted(payload, id, provider, videos, signal);
    }
    if (FAILURE_STATUSES.has(current)) {
      throw new Error(`${provider.name} video task failed: ${errorDetail(JSON.stringify(payload), provider.apiKey)}`);
    }
  }
  throw new Error(`${provider.name} video task timed out after ${GENERATION_TIMEOUT_MS / 1000} seconds.`);
}

function sniffExtension(buffer: Buffer, contentType: string): string {
  if (buffer.length >= 12 && buffer.toString('ascii', 4, 8) === 'ftyp') return 'mp4';
  if (buffer.length >= 4 && buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return 'webm';
  if (/webm/i.test(contentType)) return 'webm';
  return 'mp4';
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || 'video';
}

export async function generateVideoTool(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  if (!prompt) return { ok: false, output: 'Provide a prompt describing the video to generate.' };
  if (prompt.length > 4000) return { ok: false, output: 'The video prompt is too long (maximum 4000 characters).' };

  const provider = resolveVideoProvider();
  if (!provider) {
    return {
      ok: false,
      output: 'No active provider is configured for video generation. Select a provider and model in Settings → Providers; video generation always uses the active chat provider/model.',
    };
  }

  const pollinations = isPollinations(provider);
  const model = provider.model;
  if (!model) {
    return { ok: false, output: `No selected model for ${provider.name}. Select a model in Settings → Providers.` };
  }

  const rawDuration = typeof args.duration === 'number' ? args.duration : Number(args.duration);
  const duration = Number.isFinite(rawDuration) && rawDuration > 0
    ? Math.min(Math.max(Math.round(rawDuration), 1), 30)
    : 4;
  const size = typeof args.size === 'string' ? args.size.trim().slice(0, 32) : '';
  if (size && !/^(?:\d{2,4}x\d{2,4}|\d{1,2}:\d{1,2})$/i.test(size)) {
    return { ok: false, output: 'Video size must use WxH or W:H form, for example 1280x720 or 16:9.' };
  }
  const resolution = typeof args.resolution === 'string' ? args.resolution.trim().slice(0, 32) : '';
  if (resolution && !/^\d{3,4}p$/i.test(resolution)) {
    return { ok: false, output: 'Video resolution must use a token such as 720p or 1080p.' };
  }

  const requestedOutput = typeof args.output === 'string' ? args.output.trim() : '';
  const requestedExtension = requestedOutput ? path.extname(requestedOutput).slice(1).toLowerCase() : '';
  if (requestedOutput && !OUTPUT_EXTENSIONS.has(requestedExtension)) {
    return { ok: false, output: 'Video output must end with mp4 or webm.' };
  }

  const controller = new AbortController();
  const abortExternal = () => controller.abort(new Error('Run cancelled.'));
  if (signal.aborted) abortExternal();
  else signal.addEventListener('abort', abortExternal, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(`Video generation timed out after ${GENERATION_TIMEOUT_MS / 1000} seconds.`)), GENERATION_TIMEOUT_MS);

  try {
    const video = pollinations
      ? await generatePollinationsVideo(provider, prompt, model, duration, controller.signal)
      : await generateAsyncVideo(provider, prompt, model, duration, size, resolution, controller.signal);
    const extension = sniffExtension(video.bytes, video.contentType || '');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = requestedOutput ? requestedOutput.replace(/\.[^./\\]+$/, '') : `agent-videos/${stamp}-${slugify(prompt)}`;
    const relative = `${base}.${extension}`;
    const target = resolveSafe(relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, video.bytes);
    const displayPath = relativeDisplay(target);
    return {
      ok: true,
      output: [
        `Generated video saved to ${displayPath} (${video.bytes.length} bytes).`,
        `Provider: ${provider.name} (${provider.id}) · ${model} · ${duration}s${size ? ` · ${size}` : ''}${resolution ? ` · ${resolution}` : ''}`,
        `Source: ${video.source}`,
        `Play: [${displayPath}](${previewUrl(displayPath)})`,
      ].join('\n'),
      video: previewUrl(displayPath),
      videoPath: displayPath,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, output: `Video generation failed: ${errorDetail(message, provider.apiKey)}` };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abortExternal);
  }
}
