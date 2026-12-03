import { lookup } from 'node:dns/promises';

const MAX_REDIRECTS = 5;
const MAX_RESPONSE_BYTES = 20 * 1024 * 1024;

function blockedAddress(value: string): boolean {
  const host = value.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === '::1' || host === '0.0.0.0' || host === '::') return true;
  if (host.startsWith('127.') || host.startsWith('169.254.') || host.startsWith('10.')) return true;
  if (host.startsWith('192.168.')) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return true;
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)) return true;
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return true;
  return host.startsWith('::ffff:') && blockedAddress(host.slice(7));
}

function loopbackHost(host: string): boolean {
  const lower = host.toLowerCase().replace(/^\[|\]$/g, '');
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '::1' || lower.endsWith('.localhost');
}

export interface SafeFetchOptions extends RequestInit {
  allowLocal?: boolean;
  maxBytes?: number;
}

export async function validateExternalUrl(rawUrl: string, allowLocal = false): Promise<string> {
  const url = new URL(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http(s) links are supported.');
  const host = url.hostname.toLowerCase();
  if (loopbackHost(host)) {
    if (!allowLocal) throw new Error('Local or private links are not allowed.');
    return url.toString();
  }
  if (host.endsWith('.local') || host.endsWith('.internal')) throw new Error('Local or private links are not allowed.');
  const addresses = await lookup(host, { all: true, verbatim: true });
  if (!addresses.length || addresses.some((entry) => blockedAddress(entry.address))) {
    throw new Error('Local or private links are not allowed.');
  }
  return url.toString();
}

export async function safeFetch(rawUrl: string, options: SafeFetchOptions = {}): Promise<Response> {
  const { allowLocal = false, maxBytes = MAX_RESPONSE_BYTES, ...init } = options;
  let current = await validateExternalUrl(rawUrl, allowLocal);
  for (let redirect = 0; redirect <= MAX_REDIRECTS; redirect += 1) {
    const response = await fetch(current, { ...init, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.arrayBuffer().catch(() => undefined);
      if (!location) throw new Error('The link returned a redirect without a destination.');
      current = await validateExternalUrl(new URL(location, current).toString(), allowLocal);
      continue;
    }
    const length = Number(response.headers.get('content-length') || 0);
    if (Number.isFinite(length) && length > maxBytes) throw new Error('The linked content is too large.');
    return response;
  }
  throw new Error('Too many redirects.');
}

export async function safeFetchBuffer(rawUrl: string, options: SafeFetchOptions = {}): Promise<Buffer> {
  const maxBytes = options.maxBytes || MAX_RESPONSE_BYTES;
  const response = await safeFetch(rawUrl, { ...options, maxBytes });
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > maxBytes) throw new Error('The linked content is too large.');
  return buffer;
}
