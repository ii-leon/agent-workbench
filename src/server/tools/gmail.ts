import { currentUserId } from '../context.js';
import { getGmailAccessToken } from '../connections.js';
import type { ToolCall, ToolOutcome } from '../types.js';

interface GmailHeaders {
  [name: string]: string;
}

function headerValue(headers: GmailHeaders[] | undefined, name: string): string {
  if (!Array.isArray(headers)) return '';
  const found = headers.find((header) => String(header.name || '').toLowerCase() === name.toLowerCase());
  return String(found?.value || '');
}

function decodeBody(data: string | undefined): string {
  if (!data) return '';
  try {
    return Buffer.from(data, 'base64url').toString('utf8');
  } catch {
    return '';
  }
}

function extractText(payload: Record<string, unknown>): string {
  const body = payload.body as Record<string, unknown> | undefined;
  const direct = decodeBody(String(body?.data || ''));
  if (direct) return direct;
  const parts = Array.isArray(payload.parts) ? payload.parts : [];
  const plain = parts
    .map((part) => extractText(part as Record<string, unknown>))
    .filter(Boolean)
    .join('\n');
  if (plain) return plain;
  return decodeBody(String(body?.data || ''));
}

async function gmailFetch(accessToken: string, endpoint: string): Promise<Record<string, unknown>> {
  const response = await fetch(`https://gmail.googleapis.com/gmail/v1/users/me/${endpoint}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Gmail API ${response.status}: ${text.slice(0, 240)}`);
  }
  return await response.json() as Record<string, unknown>;
}

export async function gmailTool(call: ToolCall): Promise<ToolOutcome> {
  const userId = currentUserId();
  if (!userId) return { ok: false, output: 'No signed-in user for Gmail.' };
  const accessToken = getGmailAccessToken(userId);
  if (!accessToken) {
    return { ok: false, output: 'Gmail is not connected. Open Settings → Connections and press Connect with Gmail.' };
  }
  const args = call.args || {};
  const action = String(args.action || 'profile');
  try {
    if (action === 'profile') {
      const profile = await gmailFetch(accessToken, 'profile');
      return { ok: true, output: `Connected Gmail account: ${String(profile.emailAddress || 'unknown')}\nMessages: ${String(profile.messagesTotal || 0)}\nThreads: ${String(profile.threadsTotal || 0)}` };
    }
    if (action === 'list') {
      const maxResults = Math.max(1, Math.min(20, Number(args.maxResults) || 8));
      const query = String(args.query || '').trim();
      const params = new URLSearchParams({ maxResults: String(maxResults) });
      if (query) params.set('q', query);
      const list = await gmailFetch(accessToken, `messages?${params.toString()}`);
      const messages = Array.isArray(list.messages) ? list.messages : [];
      if (!messages.length) return { ok: true, output: query ? `No Gmail messages match: ${query}` : 'Gmail inbox is empty.' };
      const rows: string[] = [];
      for (const item of messages.slice(0, maxResults)) {
        const id = String((item as Record<string, unknown>).id || '');
        if (!id) continue;
        const message = await gmailFetch(accessToken, `messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date`);
        const headers = (message.payload as Record<string, unknown> | undefined)?.headers as GmailHeaders[] | undefined;
        rows.push(`${id} | ${headerValue(headers, 'Date')} | ${headerValue(headers, 'From')} | ${headerValue(headers, 'Subject') || String(message.snippet || '')}`);
      }
      return { ok: true, output: `Gmail messages${query ? ` for ${query}` : ''}:\n${rows.join('\n')}` };
    }
    if (action === 'read') {
      const messageId = String(args.messageId || '').trim();
      if (!messageId) return { ok: false, output: 'action=read requires messageId.' };
      const message = await gmailFetch(accessToken, `messages/${encodeURIComponent(messageId)}?format=full`);
      const payload = (message.payload || {}) as Record<string, unknown>;
      const headers = payload.headers as GmailHeaders[] | undefined;
      const body = extractText(payload).slice(0, 20_000);
      return {
        ok: true,
        output: `From: ${headerValue(headers, 'From')}\nTo: ${headerValue(headers, 'To')}\nDate: ${headerValue(headers, 'Date')}\nSubject: ${headerValue(headers, 'Subject')}\n\n${body || String(message.snippet || '(no body)')}`,
      };
    }
    return { ok: false, output: `Unknown Gmail action: ${action}. Use profile, list or read.` };
  } catch (error) {
    return { ok: false, output: error instanceof Error ? error.message : String(error) };
  }
}
