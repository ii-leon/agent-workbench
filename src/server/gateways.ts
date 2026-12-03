import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { GATEWAY_BIND, PORT, PUBLIC_HOST, PUBLIC_ORIGIN } from './config.js';
import { runWithContext } from './context.js';
import { resolvePreviewFile } from './preview.js';
import { DATA_DIR, listProjects, listUsers, readCookie, verifyToken } from './users.js';

const REGISTRY_FILE = path.join(DATA_DIR, 'project-gateways.json');
const PORT_MIN = 42000;
const PORT_MAX = 42999;
const PORT_RANGE = PORT_MAX - PORT_MIN + 1;
const DEV_PORT_MIN = 43000;
const DEV_PORT_MAX = 43999;
const DEV_PORT_RANGE = DEV_PORT_MAX - DEV_PORT_MIN + 1;

export type GatewayVisibility = 'private' | 'public';

interface GatewayEntry {
  userId: string;
  projectId: string;
  port: number;
  devPort: number;
  upstreamPort?: number;
  upstreamDisabled?: boolean;
  visibility?: GatewayVisibility;
}

interface GatewayRegistry {
  entries: GatewayEntry[];
}

export interface GatewayInfo {
  port: number;
  devPort: number;
  url: string;
  upstreamPort: number | null;
  mode: 'static' | 'proxy';
  visibility: GatewayVisibility;
}

const servers = new Map<string, http.Server>();
let watchdog: ReturnType<typeof setInterval> | null = null;
const WATCHDOG_INTERVAL_MS = 5_000;

function loadRegistry(): GatewayRegistry {
  try {
    const parsed = JSON.parse(fs.readFileSync(REGISTRY_FILE, 'utf8')) as GatewayRegistry;
    const entries = (Array.isArray(parsed.entries) ? parsed.entries : [])
      .filter((entry) => entry && entry.userId && entry.projectId && Number.isInteger(entry.port))
      .map((entry): GatewayEntry => ({
        ...entry,
        devPort: Number.isInteger(entry.devPort) ? entry.devPort : preferredDevPort(entry.userId, entry.projectId),
        visibility: entry.visibility === 'public' ? 'public' : 'private',
      }));
    return { entries };
  } catch {
    return { entries: [] };
  }
}

let registry = loadRegistry();

function saveRegistry(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const temp = `${REGISTRY_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(registry, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, REGISTRY_FILE);
}

function key(userId: string, projectId: string): string {
  return `${userId}:${projectId}`;
}

function preferredPort(userId: string, projectId: string): number {
  const offset = crypto.createHash('sha256').update(`gateway:${userId}:${projectId}`).digest().readUInt16BE(0) % PORT_RANGE;
  return PORT_MIN + offset;
}

function preferredDevPort(userId: string, projectId: string): number {
  const offset = crypto.createHash('sha256').update(`dev:${userId}:${projectId}`).digest().readUInt16BE(0) % DEV_PORT_RANGE;
  return DEV_PORT_MIN + offset;
}

function isReserved(port: number, except?: GatewayEntry): boolean {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return true;
  if (port === PORT) return true;
  return registry.entries.some((entry) => {
    if (entry === except) return false;
    if (except && entry.userId === except.userId && entry.projectId === except.projectId) return false;
    return entry.port === port || entry.devPort === port;
  });
}

function allocatePort(preferred: number, min: number, range: number, except: GatewayEntry): number {
  for (let offset = 0; offset < range; offset += 1) {
    const candidate = min + ((preferred - min + offset + range) % range);
    if (!isReserved(candidate, except)) return candidate;
  }
  throw new Error('No port is available in the project port range.');
}

function gatewayHost(): string {
  return PUBLIC_HOST || 'localhost';
}

function info(entry: GatewayEntry): GatewayInfo {
  return {
    port: entry.port,
    devPort: entry.devPort,
    url: PUBLIC_ORIGIN ? `${PUBLIC_ORIGIN}/__gateway/${entry.port}/` : `http://${gatewayHost()}:${entry.port}/`,
    upstreamPort: entry.upstreamPort || null,
    mode: entry.upstreamPort ? 'proxy' : 'static',
    visibility: entry.visibility === 'public' ? 'public' : 'private',
  };
}

function publicHeaders(res: Response, entry?: GatewayEntry): void {
  const origins = [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`];
  if (PUBLIC_HOST) origins.push(`http://${PUBLIC_HOST}:${PORT}`);
  if (PUBLIC_ORIGIN) origins.push(PUBLIC_ORIGIN);
  const frameAncestors = origins.join(' ');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', `frame-ancestors ${frameAncestors};`);
  res.setHeader('Cache-Control', 'no-store');
}

function hostAllowed(req: Request, port: number, visibility: GatewayVisibility): boolean {
  if (visibility === 'public') return true;
  const host = String(req.get('host') || '').toLowerCase();
  if (host === `localhost:${port}` || host === `127.0.0.1:${port}` || host === `[::1]:${port}`) return true;
  if (!PUBLIC_HOST) return false;
  const publicHost = PUBLIC_HOST.toLowerCase();
  return host === `${publicHost}:${port}` || (publicHost.includes(':') && host === `[${publicHost}]:${port}`);
}

function cleanPath(originalUrl: string): { pathname: string; search: string } | null {
  try {
    const url = new URL(originalUrl, 'http://gateway.local');
    let decoded: string;
    try {
      decoded = decodeURIComponent(url.pathname);
    } catch {
      return null;
    }
    if (decoded.includes('\0') || decoded.split('/').includes('..')) return null;
    const pathname = `/${decoded.replace(/^\/+/, '').replace(/\/{2,}/g, '/')}`;
    return { pathname, search: url.search };
  } catch {
    return null;
  }
}

function serveStatic(req: Request, res: Response, entry: GatewayEntry, pathname: string): void {
  let relative = pathname.replace(/^\/+/, '') || 'index.html';
  const requested = typeof req.query.file === 'string' ? req.query.file : '';
  if (requested) relative = requested.replace(/^\/+/, '');
  if (relative.includes('\0')) {
    res.status(400).json({ error: 'Invalid preview path.' });
    return;
  }
  try {
    const target = runWithContext({ userId: entry.userId, projectId: entry.projectId }, () => resolvePreviewFile(relative));
    publicHeaders(res, entry);
    res.sendFile(target, { dotfiles: 'deny' }, (error) => {
      if (error && !res.headersSent) res.status(404).json({ error: 'Preview file not found.' });
    });
  } catch {
    res.status(400).json({ error: 'Preview file not found.' });
  }
}

function safeLocation(value: string, upstreamPort: number): string {
  try {
    if (value.startsWith('//')) return '/';
    const target = new URL(value, `http://127.0.0.1:${upstreamPort}`);
    const host = target.hostname.toLowerCase();
    const local = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
    if (!local || Number(target.port || 80) !== upstreamPort) return '/';
    return `${target.pathname}${target.search}${target.hash}` || '/';
  } catch {
    return '/';
  }
}

function proxyUpstream(req: Request, res: Response, entry: GatewayEntry, pathname: string, search: string): void {
  const upstreamPort = Number(entry.upstreamPort);
  if (!entry.upstreamPort || isReserved(upstreamPort, entry)) {
    res.status(409).json({ error: 'This project has no registered local server.' });
    return;
  }
  if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(req.method)) {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }
  const headers: http.OutgoingHttpHeaders = {
    host: `127.0.0.1:${upstreamPort}`,
    accept: String(req.get('accept') || '*/*'),
    'accept-language': String(req.get('accept-language') || 'en'),
    'user-agent': 'AgentWorkbench/1.0',
    'cache-control': 'no-cache',
  };
  const contentType = req.get('content-type');
  const contentLength = req.get('content-length');
  if (contentType) headers['content-type'] = contentType;
  if (contentLength && /^\d+$/.test(contentLength)) headers['content-length'] = contentLength;

  const upstream = http.request(
    { hostname: '127.0.0.1', port: upstreamPort, path: `${pathname}${search}`, method: req.method, headers },
    (upstreamRes) => {
      publicHeaders(res, entry);
      res.status(upstreamRes.statusCode || 502);
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (!value) continue;
        const lower = name.toLowerCase();
        if (['transfer-encoding', 'connection', 'content-length'].includes(lower)) continue;
        if (lower === 'location' && typeof value === 'string') {
          res.setHeader(name, safeLocation(value, upstreamPort));
        } else {
          res.setHeader(name, value);
        }
      }
      upstreamRes.pipe(res);
    },
  );
  upstream.setTimeout(10_000, () => upstream.destroy());
  upstream.on('error', () => {
    if (!res.headersSent) res.status(502).json({ error: 'The registered local server is not responding.' });
    else res.end();
  });
  req.pipe(upstream);
}

async function syncUpstream(entry: GatewayEntry): Promise<void> {
  if (entry.upstreamDisabled || entry.upstreamPort === entry.devPort) return;
  if (!Number.isInteger(entry.devPort) || isReserved(entry.devPort, entry)) return;
  if (await probeHttpPort(entry.devPort)) {
    entry.upstreamPort = entry.devPort;
    saveRegistry();
  }
}

function gatewayApp(bound: GatewayEntry): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(async (req, res, next) => {
    try {
      const entry = loadRegistry().entries.find((item) => item.userId === bound.userId && item.projectId === bound.projectId) || bound;
      const visibility = entry.visibility === 'public' ? 'public' : 'private';
      if (!hostAllowed(req, entry.port, visibility)) {
        res.status(403).json({ error: 'Invalid host.' });
        return;
      }
      await syncUpstream(entry);
      const user = verifyToken(readCookie(req.headers.cookie, 'aw_token'));
      if (visibility === 'private' && (!user || user.id !== entry.userId)) {
        res.status(401).json({ error: 'Please sign in through Agent Workbench.' });
        return;
      }
      res.locals.gatewayEntry = entry;
      next();
    } catch (error) {
      next(error);
    }
  });
  app.use((req, res) => {
    const entry = (res.locals.gatewayEntry as GatewayEntry | undefined) || bound;
    const clean = cleanPath(req.originalUrl);
    if (!clean) {
      res.status(400).json({ error: 'Invalid path.' });
      return;
    }
    if (entry.upstreamPort) proxyUpstream(req, res, entry, clean.pathname, clean.search);
    else serveStatic(req, res, entry, clean.pathname);
  });
  return app;
}

async function bind(entry: GatewayEntry, port: number): Promise<void> {
  const id = key(entry.userId, entry.projectId);
  await new Promise<void>((resolve, reject) => {
    const server = http.createServer(gatewayApp(entry));
    const onBindError = (error: Error) => reject(error);
    server.once('error', onBindError);
    server.once('close', () => servers.delete(id));
    server.listen(port, GATEWAY_BIND, () => {
      server.off('error', onBindError);
      server.on('error', (error) => console.error(`[gateway] ${id}:`, error.message));
      servers.set(id, server);
      resolve();
    });
  });
}

export async function ensureProjectGateway(userId: string, projectId: string): Promise<GatewayInfo> {
  const id = key(userId, projectId);
  let entry = registry.entries.find((item) => item.userId === userId && item.projectId === projectId);
  if (!entry) {
    entry = { userId, projectId, port: 0, devPort: 0, visibility: 'private' };
    registry.entries.push(entry);
    entry.port = allocatePort(preferredPort(userId, projectId), PORT_MIN, PORT_RANGE, entry);
    entry.devPort = allocatePort(preferredDevPort(userId, projectId), DEV_PORT_MIN, DEV_PORT_RANGE, entry);
    saveRegistry();
  } else {
    const needsPortFix = !entry.devPort || isReserved(entry.port, entry) || isReserved(entry.devPort, entry);
    if (needsPortFix) {
      entry.port = isReserved(entry.port, entry) ? allocatePort(preferredPort(userId, projectId), PORT_MIN, PORT_RANGE, entry) : entry.port;
      entry.devPort = !entry.devPort || isReserved(entry.devPort, entry)
        ? allocatePort(preferredDevPort(userId, projectId), DEV_PORT_MIN, DEV_PORT_RANGE, entry)
        : entry.devPort;
    }
    if (entry.upstreamPort && entry.upstreamPort !== entry.devPort) delete entry.upstreamPort;
    saveRegistry();
  }
  if (servers.has(id)) return info(entry);

  let lastError: unknown;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      await bind(entry, entry.port);
      return info(entry);
    } catch (error) {
      lastError = error;
      const occupied = entry.port;
      entry.port = allocatePort(occupied + 1, PORT_MIN, PORT_RANGE, entry);
      saveRegistry();
    }
  }
  throw new Error(`Project gateway port could not be bound: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

export function projectGatewayInfo(userId: string, projectId: string): GatewayInfo | undefined {
  const entry = registry.entries.find((item) => item.userId === userId && item.projectId === projectId);
  return entry ? info(entry) : undefined;
}

export function gatewayProxyMiddleware(req: Request, res: Response, next: NextFunction): void {
  const port = Number(req.params.port);
  const entry = registry.entries.find((item) => item.port === port);
  if (!entry || !Number.isInteger(port) || !isReserved(port, entry)) {
    res.status(404).json({ error: 'No gateway is assigned to that port.' });
    return;
  }
  const user = verifyToken(readCookie(req.headers.cookie, 'aw_token'));
  if (entry.visibility === 'private' && (!user || user.id !== entry.userId)) {
    res.status(401).json({ error: 'Please sign in through Agent Workbench.' });
    return;
  }
  const path = req.originalUrl.replace(/^\/__gateway\/\d+/, '') || '/';
  const headers: http.OutgoingHttpHeaders = {
    host: `127.0.0.1:${port}`,
    accept: String(req.get('accept') || '*/*'),
    'accept-language': String(req.get('accept-language') || 'en'),
    'user-agent': 'AgentWorkbench/1.0',
    'cache-control': 'no-cache',
  };
  const contentType = req.get('content-type');
  const contentLength = req.get('content-length');
  if (contentType) headers['content-type'] = contentType;
  if (contentLength && /^\d+$/.test(contentLength)) headers['content-length'] = contentLength;

  const upstream = http.request({ hostname: '127.0.0.1', port, path, method: req.method, headers }, (upstreamRes) => {
    publicHeaders(res, entry);
    res.status(upstreamRes.statusCode || 502);
    for (const [name, value] of Object.entries(upstreamRes.headers)) {
      if (!value) continue;
      const lower = name.toLowerCase();
      if (['transfer-encoding', 'connection', 'content-length'].includes(lower)) continue;
      if (lower === 'location' && typeof value === 'string') res.setHeader(name, safeLocation(value, port));
      else res.setHeader(name, value);
    }
    upstreamRes.pipe(res);
  });
  upstream.setTimeout(10_000, () => upstream.destroy());
  upstream.on('error', () => {
    if (!res.headersSent) res.status(502).json({ error: 'The project gateway is not responding.' });
    else res.end();
  });
  req.pipe(upstream);
}

export function projectDevPort(userId: string, projectId: string): number {
  const info = projectGatewayInfo(userId, projectId);
  if (!info?.devPort) throw new Error('Open the project before running commands.');
  return info.devPort;
}

function probeHttpPort(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const request = http.request({ hostname: '127.0.0.1', port, path: '/', method: 'GET', timeout: 1500 }, (response) => {
      response.resume();
      resolve(true);
    });
    request.once('timeout', () => request.destroy());
    request.once('error', () => resolve(false));
    request.end();
  });
}

export async function registerProjectUpstream(userId: string, projectId: string, port?: number): Promise<GatewayInfo> {
  const entry = registry.entries.find((item) => item.userId === userId && item.projectId === projectId);
  if (!entry) throw new Error('Open the project before registering a port.');
  if (!entry.devPort || isReserved(entry.devPort, entry)) {
    entry.devPort = allocatePort(preferredDevPort(userId, projectId), DEV_PORT_MIN, DEV_PORT_RANGE, entry);
    saveRegistry();
  }
  if (port !== undefined && (!Number.isInteger(port) || port < 1024 || port > 65535)) {
    throw new Error('Use a port between 1024 and 65535.');
  }
  if (port !== undefined && port !== entry.devPort) {
    throw new Error(`This project is assigned only to dev port ${entry.devPort}. Start its server there; never use another project's port.`);
  }
  if (!(await probeHttpPort(entry.devPort))) {
    throw new Error(`No HTTP server is responding on assigned dev port ${entry.devPort}. Start this project's server on that port only.`);
  }
  entry.upstreamPort = entry.devPort;
  delete entry.upstreamDisabled;
  saveRegistry();
  return info(entry);
}

export function clearProjectUpstream(userId: string, projectId: string): GatewayInfo | undefined {
  const entry = registry.entries.find((item) => item.userId === userId && item.projectId === projectId);
  if (!entry) return undefined;
  delete entry.upstreamPort;
  entry.upstreamDisabled = true;
  saveRegistry();
  return info(entry);
}

export function setProjectGatewayVisibility(userId: string, projectId: string, visibility: GatewayVisibility): GatewayInfo | undefined {
  const entry = registry.entries.find((item) => item.userId === userId && item.projectId === projectId);
  if (!entry) return undefined;
  entry.visibility = visibility === 'public' ? 'public' : 'private';
  saveRegistry();
  return info(entry);
}

export function stopProjectGateway(projectId: string): void {
  for (const [id, server] of servers) {
    if (!id.endsWith(`:${projectId}`)) continue;
    server.close();
    servers.delete(id);
  }
  registry.entries = registry.entries.filter((entry) => entry.projectId !== projectId);
  saveRegistry();
}

export function stopUserGateways(userId: string): void {
  for (const [id, server] of servers) {
    if (!id.startsWith(`${userId}:`)) continue;
    server.close();
    servers.delete(id);
  }
  registry.entries = registry.entries.filter((entry) => entry.userId !== userId);
  saveRegistry();
}

async function reconcileGateways(): Promise<void> {
  const valid = new Set<string>();
  for (const user of listUsers()) {
    for (const project of listProjects(user.id)) valid.add(key(user.id, project.id));
  }
  for (const [id, server] of servers) {
    if (!valid.has(id)) {
      server.close();
      servers.delete(id);
    }
  }
  registry.entries = registry.entries.filter((entry) => valid.has(key(entry.userId, entry.projectId)));
  saveRegistry();
  for (const entry of registry.entries) {
    const id = key(entry.userId, entry.projectId);
    try {
      if (!servers.has(id)) await bind(entry, entry.port);
      await syncUpstream(entry);
    } catch (error) {
      console.error(`[gateway] ${id}:`, error instanceof Error ? error.message : String(error));
    }
  }
}

export async function startProjectGateways(): Promise<void> {
  const valid = new Set<string>();
  for (const user of listUsers()) {
    for (const project of listProjects(user.id)) valid.add(key(user.id, project.id));
  }
  for (const id of valid) {
    const [userId, projectId] = id.split(':');
    try {
      await ensureProjectGateway(userId, projectId);
    } catch (error) {
      console.error(`[gateway] ${id}:`, error instanceof Error ? error.message : String(error));
    }
  }
  await reconcileGateways();
  if (!watchdog) {
    watchdog = setInterval(() => void reconcileGateways(), WATCHDOG_INTERVAL_MS);
    watchdog.unref();
  }
}
