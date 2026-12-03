import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getPreset, getSettings, providerApiKeys, settingsForProvider } from '../config.js';
import { activeKeyId } from '../providers/key-state.js';
import { safeFetch } from './net.js';
import { previewUrl, relativeDisplay, resolveSafe } from './workspace.js';
import type { ToolOutcome } from '../types.js';

const EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|avif|bmp)$/i;
const OUTPUT_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif']);
const MAX_BYTES = 12 * 1024 * 1024;
const GENERATION_TIMEOUT_MS = 180_000;

export function isImageName(value: string): boolean {
  return EXTENSIONS.test(value.trim().toLowerCase());
}

function jpegSize(buffer: Buffer): { width: number; height: number } | null {
  let offset = 2;
  while (offset + 8 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = buffer[offset + 1];
    while (marker === 0xff) {
      offset += 1;
      marker = buffer[offset + 1];
    }
    if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      offset += 2;
      continue;
    }
    const length = buffer.readUInt16BE(offset + 2);
    const sof = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (sof && offset + 9 < buffer.length) {
      return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
    }
    if (length < 2) break;
    offset += 2 + length;
  }
  return null;
}

function webpSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WEBP') return null;
  const format = buffer.toString('ascii', 12, 16);
  if (format === 'VP8X' && buffer.length >= 30) {
    return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
  }
  if (format === 'VP8 ' && buffer.length >= 30) {
    return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
  }
  if (format === 'VP8L' && buffer.length >= 25) {
    const b1 = buffer[21];
    const b2 = buffer[22];
    const b3 = buffer[23];
    const b4 = buffer[24];
    return {
      width: 1 + (((b2 & 0x3f) << 8) | b1),
      height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
    };
  }
  return null;
}

function imageSize(buffer: Buffer, extension: string): { width?: number; height?: number } {
  if (extension === 'png' && buffer.length >= 24) {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  }
  if ((extension === 'jpg' || extension === 'jpeg') && buffer.length >= 24) {
    return jpegSize(buffer) || {};
  }
  if (extension === 'gif' && buffer.length >= 10) {
    return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
  }
  if (extension === 'webp') return webpSize(buffer) || {};
  if (extension === 'bmp' && buffer.length >= 26) {
    return { width: Math.abs(buffer.readInt32LE(18)), height: Math.abs(buffer.readInt32LE(22)) };
  }
  if (extension === 'svg') {
    const text = buffer.toString('utf8', 0, Math.min(buffer.length, 8192));
    const viewBox = text.match(/viewBox\s*=\s*["']\s*[-\d.]+\s+[-\d.]+\s+([\d.]+)\s+([\d.]+)/i);
    if (viewBox) return { width: Number(viewBox[1]), height: Number(viewBox[2]) };
    const width = text.match(/\bwidth\s*=\s*["']([\d.]+)/i);
    const height = text.match(/\bheight\s*=\s*["']([\d.]+)/i);
    return { width: width ? Number(width[1]) : undefined, height: height ? Number(height[1]) : undefined };
  }
  return {};
}

async function ocrImage(file: string, extension: string, timeoutMs = 8000): Promise<string> {
  if (extension === 'svg') return '';
  return new Promise((resolve) => {
    let stdout = '';
    let settled = false;
    const child = spawn('tesseract', [file, 'stdout', '-l', 'ara+eng', '--psm', '6'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const done = (value: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value.replace(/\u0000/g, '').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim());
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      done(stdout);
    }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 3_000_000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', () => undefined);
    child.on('error', () => done(''));
    child.on('close', (code) => done(code === 0 ? stdout : ''));
  });
}

interface ImageProvider {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;
}

function resolveImageProvider(): ImageProvider | null {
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
    baseUrl: configured.baseUrl,
    apiKey: active?.key || configured.apiKey || '',
    model,
  };
}

function extensionForMediaType(mediaType: string): string {
  if (/jpeg/i.test(mediaType)) return 'jpg';
  if (/webp/i.test(mediaType)) return 'webp';
  if (/gif/i.test(mediaType)) return 'gif';
  return 'png';
}

function sniffExtension(buffer: Buffer): string | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.toString('ascii', 0, 6))) return 'gif';
  if (buffer.length >= 12 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  return null;
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 42) || 'image';
}

function errorDetail(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 500);
}

export async function generateImageTool(args: Record<string, unknown>, signal: AbortSignal): Promise<ToolOutcome> {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : '';
  if (!prompt) return { ok: false, output: 'Provide a prompt describing the image to generate.' };

  const provider = resolveImageProvider();
  if (!provider?.baseUrl) {
    return {
      ok: false,
      output: 'No active provider is configured for image generation. Select a provider and model in Settings → Providers; image generation always uses the active chat provider/model.',
    };
  }

  const model = provider.model;
  const size = typeof args.size === 'string' && /^\d{2,4}x\d{2,4}$/i.test(args.size.trim())
    ? args.size.trim().toLowerCase()
    : '1024x1024';
  const requestedOutput = typeof args.output === 'string' ? args.output.trim() : '';
  const requestedExtension = requestedOutput ? path.extname(requestedOutput).slice(1).toLowerCase() : '';
  if (requestedOutput && !OUTPUT_EXTENSIONS.has(requestedExtension)) {
    return { ok: false, output: 'Image output must end with png, jpg, jpeg, webp or gif.' };
  }

  const controller = new AbortController();
  const abortExternal = () => controller.abort(new Error('Run cancelled.'));
  if (signal.aborted) abortExternal();
  else signal.addEventListener('abort', abortExternal, { once: true });
  const timer = setTimeout(() => controller.abort(new Error(`Image generation timed out after ${GENERATION_TIMEOUT_MS / 1000} seconds.`)), GENERATION_TIMEOUT_MS);

  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;
    const body: Record<string, unknown> = { model, prompt, n: 1, size, response_format: 'b64_json' };
    if (typeof args.quality === 'string' && args.quality.trim()) body.quality = args.quality.trim();
    if (typeof args.style === 'string' && args.style.trim()) body.style = args.style.trim();

    const response = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/images/generations`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`${provider.name} image API returned ${response.status}: ${errorDetail(raw)}`);
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(raw);
      payload = parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : {};
    } catch {
      throw new Error(`${provider.name} image API returned invalid JSON: ${errorDetail(raw)}`);
    }
    const first = Array.isArray(payload.data) ? payload.data[0] as Record<string, unknown> | undefined : undefined;
    if (!first) throw new Error(`${provider.name} image API returned no image data.`);

    let buffer: Buffer;
    let mediaType = typeof first.media_type === 'string' ? first.media_type : '';
    if (typeof first.b64_json === 'string' && first.b64_json.trim()) {
      buffer = Buffer.from(first.b64_json.replace(/^data:[^;]+;base64,/, ''), 'base64');
    } else if (typeof first.url === 'string' && first.url.trim()) {
      const asset = await safeFetch(first.url.trim(), { signal: controller.signal, maxBytes: MAX_BYTES });
      if (!asset.ok) throw new Error(`Could not download the generated image (${asset.status}).`);
      mediaType = asset.headers.get('content-type') || mediaType;
      buffer = Buffer.from(await asset.arrayBuffer());
    } else {
      throw new Error(`${provider.name} image API returned neither b64_json nor url.`);
    }
    if (!buffer.length) throw new Error('The image provider returned an empty file.');
    if (buffer.length > MAX_BYTES) throw new Error(`The generated image is too large (${buffer.length} bytes).`);

    const extension = sniffExtension(buffer) || (requestedExtension && OUTPUT_EXTENSIONS.has(requestedExtension) ? requestedExtension : extensionForMediaType(mediaType));
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const base = requestedOutput ? requestedOutput.replace(/\.[^./\\]+$/, '') : `agent-images/${stamp}-${slugify(prompt)}`;
    const relative = `${base}.${extension}`;
    const target = resolveSafe(relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buffer);
    const displayPath = relativeDisplay(target);
    return {
      ok: true,
      output: `Generated image saved to ${displayPath} (${buffer.length} bytes) with ${provider.name} · ${model}.`,
      image: previewUrl(displayPath),
      imagePath: displayPath,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, output: `Image generation failed: ${errorDetail(message)}` };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abortExternal);
  }
}

export async function imageTool(args: Record<string, unknown>): Promise<ToolOutcome> {
  const rawPath = typeof args.path === 'string' ? args.path.trim() : '';
  if (!rawPath) return { ok: false, output: 'Provide an image path inside the workspace.' };
  if (!isImageName(rawPath)) {
    return { ok: false, output: `Not a supported image file: ${rawPath}. Use png, jpg, jpeg, webp, gif, svg, avif or bmp.` };
  }

  const file = resolveSafe(rawPath);
  const stat = fs.statSync(file);
  if (!stat.isFile()) return { ok: false, output: `Not a file: ${rawPath}` };
  if (stat.size > MAX_BYTES) {
    return { ok: false, output: `Image is too large (${stat.size} bytes). Maximum is ${MAX_BYTES} bytes.` };
  }

  const buffer = fs.readFileSync(file);
  const extension = path.extname(file).slice(1).toLowerCase();
  const size = imageSize(buffer, extension);
  const relative = relativeDisplay(file);
  const url = previewUrl(relative);
  const wantOcr = args.ocr !== false;
  const text = wantOcr ? await ocrImage(file, extension) : '';
  const dimensions = size.width && size.height ? `${size.width}x${size.height}` : 'unknown dimensions';
  const lines = [
    `Image: ${relative}`,
    `Format: ${extension.toUpperCase()} | ${dimensions} | ${stat.size} bytes`,
    `Preview: ${url}`,
    text ? `Text found in image (OCR):\n${text.slice(0, 12_000)}` : wantOcr ? 'Text found in image (OCR): none detected' : 'Text found in image (OCR): skipped',
    'The image is attached to this tool result. If the provider supports vision, the model can inspect the pixels directly.',
  ];

  return { ok: true, output: lines.join('\n'), image: url, imagePath: relative };
}
