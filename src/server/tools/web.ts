import type { ToolOutcome } from '../types.js';
import { readPublicPageText } from './browser.js';
import { safeFetch } from './net.js';

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  source: string;
}

const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const ACCEPT_LANGUAGE = 'en-US,en;q=0.9,ar;q=0.8';

interface CachedSearch {
  at: number;
  results: SearchResult[];
  source: string;
}

const SEARCH_CACHE = new Map<string, CachedSearch>();
const SEARCH_TTL = 5 * 60_000;

function decodeEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));
}

function plain(text: string): string {
  return decodeEntities(text.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

async function getJson(url: string, init: RequestInit, signal: AbortSignal): Promise<any> {
  const response = await safeFetch(url, {
    ...init,
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': ACCEPT_LANGUAGE, Accept: 'application/json', ...(init.headers || {}) },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).hostname}`);
  return response.json();
}

async function braveSearch(query: string, count: number, signal: AbortSignal): Promise<SearchResult[]> {
  const data = await getJson(
    `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${count}`,
    { headers: { 'X-Subscription-Token': process.env.BRAVE_API_KEY || '' } },
    signal,
  );
  return (data.web?.results || []).map((item: any) => ({
    title: plain(item.title || ''),
    url: String(item.url || ''),
    snippet: plain(item.description || ''),
    source: 'brave',
  }));
}

async function serperSearch(query: string, count: number, signal: AbortSignal): Promise<SearchResult[]> {
  const data = await getJson(
    'https://google.serper.dev/search',
    {
      method: 'POST',
      headers: { 'X-API-KEY': process.env.SERPER_API_KEY || '', 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: query, num: count }),
    },
    signal,
  );
  return (data.organic || []).map((item: any) => ({
    title: plain(item.title || ''),
    url: String(item.link || ''),
    snippet: plain(item.snippet || ''),
    source: 'serper',
  }));
}

async function tavilySearch(query: string, count: number, signal: AbortSignal): Promise<SearchResult[]> {
  const data = await getJson(
    'https://api.tavily.com/search',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: process.env.TAVILY_API_KEY || '', query, max_results: count }),
    },
    signal,
  );
  return (data.results || []).map((item: any) => ({
    title: plain(item.title || ''),
    url: String(item.url || ''),
    snippet: plain(item.content || ''),
    source: 'tavily',
  }));
}

async function duckduckgoHtmlSearch(query: string, count: number, signal: AbortSignal): Promise<SearchResult[]> {
  const response = await fetch(`https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
    headers: { 'User-Agent': USER_AGENT, 'Accept-Language': ACCEPT_LANGUAGE, Accept: 'text/html' },
  });
  if (!response.ok) throw new Error(`HTTP ${response.status} from duckduckgo.com`);
  const html = await response.text();
  const pattern = /<div class="result results_links[\s\S]*?<a rel="nofollow" class="result__a" href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a class="result__snippet"[^>]*>([\s\S]*?)<\/a>/g;
  const results: SearchResult[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html)) && results.length < count) {
    const href = match[1].replace(/&amp;/g, '&');
    let url = href;
    try {
      const parsed = new URL(href, 'https://duckduckgo.com');
      url = parsed.searchParams.get('uddg') || href;
    } catch {
      // Keep the original href if it cannot be parsed.
    }
    results.push({
      title: plain(match[2]),
      url,
      snippet: plain(match[3]),
      source: 'duckduckgo',
    });
  }
  return results;
}

function xmlText(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, 'i'));
  if (!match) return '';
  return plain(match[1].replace(/^\s*<!\[CDATA\[/, '').replace(/\]\]>\s*$/, ''));
}

async function googleNewsRssSearch(query: string, count: number, signal: AbortSignal): Promise<SearchResult[]> {
  const editions = [
    { hl: 'ar', gl: 'SA', ceid: 'SA:ar' },
    { hl: 'en-US', gl: 'US', ceid: 'US:en' },
  ];
  let lastError = 'No Google News RSS results';
  for (const edition of editions) {
    try {
      const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${edition.hl}&gl=${edition.gl}&ceid=${edition.ceid}`;
      const response = await fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(8_000)]),
        headers: { 'User-Agent': USER_AGENT, 'Accept-Language': ACCEPT_LANGUAGE, Accept: 'application/rss+xml,application/xml,text/xml' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status} from news.google.com`);
      const xml = await response.text();
      const results: SearchResult[] = [];
      for (const match of xml.matchAll(/<item>([\s\S]*?)<\/item>/gi)) {
        const block = match[1];
        const title = xmlText(block, 'title');
        const link = xmlText(block, 'link');
        if (!title || !link) continue;
        const source = xmlText(block, 'source') || 'Google News';
        const published = xmlText(block, 'pubDate');
        results.push({
          title,
          url: link,
          snippet: `${source}${published ? ` · ${published}` : ''}`,
          source: 'google-news-rss',
        });
        if (results.length >= count) break;
      }
      if (results.length) return results;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Error(lastError);
}

async function freeSearch(query: string, count: number, signal: AbortSignal): Promise<{ results: SearchResult[]; source: string }> {
  const results: SearchResult[] = [];
  const notes: string[] = [];
  const sources: string[] = [];

  const ddgApiSearch = async (): Promise<SearchResult[]> => {
    const data = await getJson(
      `https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`,
      {},
      signal,
    );
    const found: SearchResult[] = [];
    if (data.Abstract) {
      found.push({
        title: plain(data.Heading || query),
        url: String(data.AbstractURL || `https://duckduckgo.com/?q=${encodeURIComponent(query)}`),
        snippet: plain(data.Abstract),
        source: 'duckduckgo',
      });
    }
    for (const topic of (data.RelatedTopics || []).slice(0, count)) {
      if (!topic.FirstURL || !topic.Text) continue;
      found.push({ title: plain(topic.Text).slice(0, 100), url: String(topic.FirstURL), snippet: plain(topic.Text), source: 'duckduckgo' });
    }
    return found;
  };

  const wikipediaSearch = async (): Promise<SearchResult[]> => {
    const data = await getJson(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=${count}`,
      {},
      signal,
    );
    return (data.query?.search || []).map((item: any) => ({
      title: plain(item.title || ''),
      url: `https://en.wikipedia.org/wiki/${encodeURIComponent(String(item.title || '').replace(/ /g, '_'))}`,
      snippet: plain(item.snippet || ''),
      source: 'wikipedia',
    }));
  };

  const tasks: Array<{ name: string; run: () => Promise<SearchResult[]> }> = [
    { name: 'duckduckgo-html', run: () => duckduckgoHtmlSearch(query, count, signal) },
    { name: 'duckduckgo-api', run: ddgApiSearch },
    { name: 'google-news-rss', run: () => googleNewsRssSearch(query, count, signal) },
    { name: 'wikipedia', run: wikipediaSearch },
  ];
  const settled = await Promise.allSettled(tasks.map((task) => task.run()));
  settled.forEach((outcome, index) => {
    const name = tasks[index].name;
    if (outcome.status === 'fulfilled') {
      if (outcome.value.length) {
        results.push(...outcome.value);
        sources.push(name);
      }
      return;
    }
    notes.push(`${name}: ${outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason)}`);
  });

  const seen = new Set<string>();
  const unique = results.filter((item) => {
    if (!item.url || seen.has(item.url)) return false;
    seen.add(item.url);
    return true;
  });
  if (!unique.length) throw new Error(notes.join('; ') || 'No search results');
  return { results: unique.slice(0, count), source: sources.join('+') || 'none' };
}

function searchOutcome(query: string, results: SearchResult[], source: string, cached = false): ToolOutcome {
  if (!results.length) {
    return {
      ok: true,
      output: `No results for "${query}". Try different keywords, or use web_fetch if you already have a URL. For full web results, configure BRAVE_API_KEY, SERPER_API_KEY or TAVILY_API_KEY.`,
    };
  }
  const body = results.map((item, index) => `${index + 1}. ${item.title}\n   ${item.url}\n   ${item.snippet.slice(0, 320)}${item.snippet.length > 320 ? '…' : ''}`).join('\n');
  return {
    ok: true,
    output: `Web search "${query}" (source: ${source}${cached ? ', cached' : ''})\n\n${body}\n\nUse web_fetch on a result URL when you need the full page content.`,
  };
}

export async function webSearch(query: string, maxResults: number, signal: AbortSignal): Promise<ToolOutcome> {
  const cleanQuery = query.trim();
  if (!cleanQuery) return { ok: false, output: 'A search query is required.' };
  const count = Math.min(Math.max(maxResults || 6, 1), 10);
  const key = `${cleanQuery.toLowerCase()}|${count}`;
  const cached = SEARCH_CACHE.get(key);
  if (cached && Date.now() - cached.at < SEARCH_TTL) {
    return searchOutcome(cleanQuery, cached.results, cached.source, true);
  }

  try {
    let results: SearchResult[] = [];
    let source = '';
    if (process.env.BRAVE_API_KEY) {
      results = await braveSearch(cleanQuery, count, signal);
      source = 'brave';
    } else if (process.env.SERPER_API_KEY) {
      results = await serperSearch(cleanQuery, count, signal);
      source = 'serper';
    } else if (process.env.TAVILY_API_KEY) {
      results = await tavilySearch(cleanQuery, count, signal);
      source = 'tavily';
    } else {
      const free = await freeSearch(cleanQuery, count, signal);
      results = free.results;
      source = free.source;
    }
    if (results.length) {
      if (SEARCH_CACHE.size >= 256) {
        const oldest = SEARCH_CACHE.keys().next().value;
        if (oldest) SEARCH_CACHE.delete(oldest);
      }
      SEARCH_CACHE.set(key, { at: Date.now(), results, source });
    }
    return searchOutcome(cleanQuery, results, source);
  } catch (error) {
    return { ok: false, output: `Web search failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function isPublicHttpUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1') return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const parts = host.split('.').map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0 || parts[0] >= 224) return null;
    if (parts[0] === 192 && parts[1] === 168) return null;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return null;
    if (parts[0] === 169 && parts[1] === 254) return null;
  }
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80')) return null;
  return url;
}

export async function webFetch(rawUrl: string, maxChars: number, signal: AbortSignal): Promise<ToolOutcome> {
  const url = isPublicHttpUrl(rawUrl.trim());
  if (!url) return { ok: false, output: 'Only public http(s) URLs are allowed. Local/private addresses are blocked.' };
  const limit = Math.min(Math.max(maxChars || 12_000, 500), 40_000);

  try {
    const response = await fetch(url, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      headers: { 'User-Agent': USER_AGENT, 'Accept-Language': ACCEPT_LANGUAGE, Accept: 'text/html,application/json,text/plain,*/*' },
      redirect: 'follow',
    });
    if (!response.ok) {
      try {
        const page = await readPublicPageText(url.href, signal);
        if (page.status && page.status >= 400) {
          return { ok: false, output: `Fetch failed with HTTP ${response.status} for ${url.href}; browser fallback also returned HTTP ${page.status}. Try browser action=inspect instead.` };
        }
        const clipped = page.text.slice(0, limit);
        return {
          ok: true,
          output: `Fetched with browser: ${page.url}${page.title ? `\nTitle: ${page.title}` : ''}${page.status ? `\nHTTP ${page.status}` : ''}\n\n${clipped}${page.text.length > limit ? '\n... [truncated]' : ''}`,
        };
      } catch (error) {
        return { ok: false, output: `Fetch failed with HTTP ${response.status} for ${url.href}; browser fallback also failed: ${error instanceof Error ? error.message : String(error)}` };
      }
    }
    const raw = await response.text();
    const type = response.headers.get('content-type') || '';

    let text: string;
    let title = '';
    if (type.includes('json')) {
      text = raw;
    } else {
      title = plain(raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
      text = raw
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<(?:nav|header|footer|aside|form)\b[^>]*>[\s\S]*?<\/(?:nav|header|footer|aside|form)>/gi, ' ')
        .replace(/<\/(p|div|section|article|li|h[1-6]|br)>/gi, '\n')
        .replace(/<[^>]*>/g, ' ');
      text = decodeEntities(text).replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
    }

    if (!text) return { ok: true, output: `Fetched ${url.href} but found no readable text.` };
    const clipped = text.length > limit ? `${text.slice(0, limit)}\n... [truncated]` : text;
    return { ok: true, output: `Fetched: ${url.href}${title ? `\nTitle: ${title}` : ''}\n\n${clipped}` };
  } catch (error) {
    return { ok: false, output: `Fetch failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
