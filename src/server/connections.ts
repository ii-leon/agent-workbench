import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, PORT, PUBLIC_ORIGIN } from './config.js';
import { userDir } from './users.js';

export interface GmailConnectionStatus {
  connected: boolean;
  email?: string;
  scopes?: string;
  connectedAt?: string;
}

interface StoredGmailConnection extends GmailConnectionStatus {
  accessToken: string;
}

interface StoredOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  updatedAt: string;
}

interface StoredConnections {
  gmail?: StoredGmailConnection;
}

export interface GmailOAuthConfigStatus {
  configured: boolean;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  updatedAt?: string;
}

function connectionFile(userId: string): string {
  return path.join(userDir(userId), 'connections.json');
}

function readConnections(userId: string): StoredConnections {
  try {
    const data = JSON.parse(fs.readFileSync(connectionFile(userId), 'utf8')) as StoredConnections;
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function writeConnections(userId: string, connections: StoredConnections): void {
  const file = connectionFile(userId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(connections, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

export function getGmailConnection(userId: string): GmailConnectionStatus {
  const stored = readConnections(userId).gmail;
  if (!stored?.accessToken) return { connected: false };
  return {
    connected: true,
    email: stored.email,
    scopes: stored.scopes,
    connectedAt: stored.connectedAt,
  };
}

export function getGmailAccessToken(userId: string): string | undefined {
  return readConnections(userId).gmail?.accessToken;
}

export async function verifyGmailToken(accessToken: string): Promise<{ email?: string } | null> {
  try {
    const response = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(8000),
    });
    if (!response.ok) return null;
    const data = await response.json() as { emailAddress?: string };
    return { email: data.emailAddress };
  } catch {
    return null;
  }
}

export async function saveGmailConnection(userId: string, input: { accessToken: string; scopes?: string }): Promise<GmailConnectionStatus | null> {
  const accessToken = String(input.accessToken || '').trim();
  if (accessToken.length < 20 || accessToken.length > 4096) return null;
  const profile = await verifyGmailToken(accessToken);
  if (!profile) return null;
  const connections = readConnections(userId);
  connections.gmail = {
    connected: true,
    accessToken,
    email: profile.email,
    scopes: String(input.scopes || '').slice(0, 500),
    connectedAt: new Date().toISOString(),
  };
  writeConnections(userId, connections);
  return getGmailConnection(userId);
}

export function defaultGmailRedirectUri(): string {
  return PUBLIC_ORIGIN
    ? `${PUBLIC_ORIGIN}/oauth2callback.html`
    : `http://localhost:${PORT}/oauth2callback.html`;
}

function maskValue(value: string): string {
  if (!value) return '';
  const tail = value.slice(-4);
  return `${'•'.repeat(Math.max(4, Math.min(24, value.length - 4)))}${tail}`;
}

function oauthConfigFile(): string {
  return path.join(DATA_DIR, 'gmail-oauth.json');
}

function readOAuthConfig(): StoredOAuthConfig | undefined {
  try {
    const data = JSON.parse(fs.readFileSync(oauthConfigFile(), 'utf8')) as StoredOAuthConfig;
    return data && typeof data === 'object' ? data : undefined;
  } catch {
    return undefined;
  }
}

function writeOAuthConfig(config: StoredOAuthConfig | null): void {
  const file = oauthConfigFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  if (config) fs.writeFileSync(temp, JSON.stringify(config, null, 2), { encoding: 'utf8', mode: 0o600 });
  else fs.writeFileSync(temp, '', { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

export function getGmailOAuthConfig(_userId: string, includeSecrets: boolean): GmailOAuthConfigStatus {
  const stored = readOAuthConfig();
  const redirectUri = stored?.redirectUri || defaultGmailRedirectUri();
  if (!stored?.clientId) {
    return { configured: false, clientId: '', clientSecret: '', redirectUri };
  }
  return {
    configured: true,
    clientId: includeSecrets ? stored.clientId : maskValue(stored.clientId),
    clientSecret: includeSecrets ? stored.clientSecret : maskValue(stored.clientSecret),
    redirectUri,
    updatedAt: stored.updatedAt,
  };
}

export function saveGmailOAuthConfig(_userId: string, input: { clientId: string; clientSecret: string }): GmailOAuthConfigStatus | null {
  const clientId = String(input.clientId || '').trim().slice(0, 300);
  if (!clientId.endsWith('.apps.googleusercontent.com')) return null;
  const rawSecret = String(input.clientSecret || '').trim().slice(0, 300);
  const previous = readOAuthConfig();
  const clientSecret = rawSecret && !rawSecret.includes('•') ? rawSecret : previous?.clientSecret || '';
  writeOAuthConfig({
    clientId,
    clientSecret,
    redirectUri: previous?.redirectUri || defaultGmailRedirectUri(),
    updatedAt: new Date().toISOString(),
  });
  return getGmailOAuthConfig('', true);
}

export function buildGmailOAuthUrl(_userId: string, input: { state: string; codeChallenge: string }): { url: string; redirectUri: string } | null {
  const config = readOAuthConfig();
  if (!config?.clientId) return null;
  const state = String(input.state || '').trim();
  const codeChallenge = String(input.codeChallenge || '').trim();
  if (!state || !codeChallenge) return null;
  const redirectUri = config.redirectUri || defaultGmailRedirectUri();
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', 'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.modify');
  url.searchParams.set('code_challenge', codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('access_type', 'offline');
  return { url: url.toString(), redirectUri };
}

export async function exchangeGmailCode(_userId: string, input: { code: string; codeVerifier: string }): Promise<{ accessToken: string; scope: string } | null> {
  const config = readOAuthConfig();
  if (!config?.clientId) return null;
  const body = new URLSearchParams({
    code: String(input.code || '').trim(),
    client_id: config.clientId,
    redirect_uri: config.redirectUri || defaultGmailRedirectUri(),
    code_verifier: String(input.codeVerifier || '').trim(),
    grant_type: 'authorization_code',
  });
  if (config.clientSecret) body.set('client_secret', config.clientSecret);
  try {
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(12000),
    });
    const data = await response.json() as { access_token?: string; scope?: string };
    if (!response.ok || !data.access_token) return null;
    return { accessToken: data.access_token, scope: String(data.scope || '') };
  } catch {
    return null;
  }
}

export function clearGmailOAuthConfig(_userId: string): void {
  writeOAuthConfig(null);
}

export function clearGmailConnection(userId: string): void {
  const connections = readConnections(userId);
  delete connections.gmail;
  writeConnections(userId, connections);
}
