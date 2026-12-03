import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type CDPSession, type Page } from 'playwright';
import { currentProjectId, currentUserId } from '../context.js';
import { PORT, PUBLIC_ORIGIN } from '../config.js';
import { projectGatewayInfo } from '../gateways.js';
import { getUser, signToken, userDir } from '../users.js';
import { imageTool, isImageName } from './image.js';
import { lexicalRoot, previewUrl, realRoot, relativeDisplay, resolveSafe } from './workspace.js';
import type { ToolOutcome } from '../types.js';

const SHOT_DIR = 'agent-shots';
const CHROME = process.env.CHROME_PATH || '/usr/bin/google-chrome';
const MAX_TABS = 8;
const TAB_IDLE_MS = Math.max(60_000, Number(process.env.BROWSER_TAB_IDLE_MS || 30 * 60 * 1000));
const SESSION_IDLE_MS = Math.max(120_000, Number(process.env.BROWSER_SESSION_IDLE_MS || 10 * 60 * 1000));
const CHROME_ARGS = [
  '--no-sandbox',
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-software-rasterizer',
  '--disable-accelerated-2d-canvas',
  '--disable-accelerated-video-decode',
  '--renderer-process-limit=2',
  '--disable-features=Translate',
];

interface PageLogs {
  console: string[];
  page: string[];
  failed: string[];
}

interface TabEntry {
  id: string;
  page: Page;
  lastUsed: number;
  locked: boolean;
}

interface BrowserSession {
  key: string;
  userId: string;
  projectId: string;
  context: BrowserContext;
  entries: TabEntry[];
  activeId: string;
  logs: WeakMap<Page, PageLogs>;
  viewportName: string;
  lastUsed: number;
  closing: boolean;
}

interface PreviewState {
  cdp: CDPSession;
  page: Page;
  tabId: string;
  sessionKey: string;
}

export interface BrowserFrame {
  type: 'frame' | 'meta';
  data?: string;
  url: string;
  title: string;
  width: number;
  height: number;
  control: BrowserControl;
  tabId: string;
  active: boolean;
  locked?: boolean;
  closed?: boolean;
}

export type BrowserControl = 'agent' | 'idle' | 'user';

const sessions = new Map<string, BrowserSession>();
const previewStates = new Map<string, PreviewState>();
const previewListeners = new Map<string, Set<(frame: BrowserFrame) => void>>();
const previewSelection = new Map<string, string>();
const previewStarting = new Set<string>();
const controlStates = new Map<string, BrowserControl>();
const refSelectors = new WeakMap<Page, Map<string, string>>();

function stringArg(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function numberArg(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function browserPaths(userId: string, projectId: string): { profile: string; tabs: string } {
  const base = path.join(userDir(userId), 'browser', projectId);
  return { profile: path.join(base, 'profile'), tabs: path.join(base, 'tabs.json') };
}

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function processCommand(pid: number): string {
  try {
    return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ');
  } catch {
    return '';
  }
}

async function releaseStaleProfile(profile: string): Promise<void> {
  const lock = path.join(profile, 'SingletonLock');
  let target = '';
  try {
    target = fs.readlinkSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
  }
  const pid = Number(target.match(/-(\d+)$/)?.[1] || 0);
  if (pid && pid !== process.pid && processAlive(pid)) {
    const command = processCommand(pid);
    if (command.includes(`--user-data-dir=${profile}`)) {
      try { process.kill(pid, 'SIGTERM'); } catch {}
      for (let index = 0; index < 20 && processAlive(pid); index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      if (processAlive(pid)) {
        try { process.kill(pid, 'SIGKILL'); } catch {}
      }
    }
  }
  for (const name of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) {
    try { fs.rmSync(path.join(profile, name), { force: true }); } catch {}
  }
}

function sessionKeyForContext(): string {
  const userId = currentUserId();
  const projectId = currentProjectId();
  return userId && projectId ? `${userId}:${projectId}` : '';
}

function previewKey(sessionKey: string, tabId: string): string {
  return `${sessionKey}:${tabId}`;
}

function emitPreviewFrame(key: string, frame: BrowserFrame): void {
  const listeners = previewListeners.get(key);
  if (!listeners?.size) return;
  for (const listener of listeners) listener(frame);
}

async function sendPreviewMeta(key: string): Promise<void> {
  if (!previewListeners.get(key)?.size) return;
  const session = sessions.get(key);
  const control = controlStates.get(key) || 'idle';
  if (!session || !session.entries.length) {
    emitPreviewFrame(key, {
      type: 'meta', url: '', title: '', width: 1440, height: 900,
      control, tabId: '', active: false, closed: true,
    });
    return;
  }
  for (const entry of session.entries) {
    const page = entry.page;
    let url = page.url();
    let title = '';
    let width = 1440;
    let height = 900;
    try {
      const info = await page.evaluate(() => ({
        url: window.location.href,
        title: document.title,
        width: window.innerWidth,
        height: window.innerHeight,
      }));
      url = info.url;
      title = info.title;
      width = info.width;
      height = info.height;
    } catch {}
    emitPreviewFrame(key, {
      type: 'meta', url, title, width, height, control,
      tabId: entry.id, active: session.activeId === entry.id, locked: entry.locked,
    });
  }
}

async function stopPreviewTab(sessionKey: string, tabId: string): Promise<void> {
  const key = previewKey(sessionKey, tabId);
  const state = previewStates.get(key);
  if (!state) return;
  previewStates.delete(key);
  if (previewSelection.get(sessionKey) === tabId) previewSelection.delete(sessionKey);
  try { await state.cdp.send('Page.stopScreencast'); } catch {}
  try { await state.cdp.detach(); } catch {}
  emitPreviewFrame(sessionKey, {
    type: 'meta', url: '', title: '', width: 1440, height: 900,
    control: controlStates.get(sessionKey) || 'idle', tabId, active: false, closed: true,
  });
}

async function stopPreview(sessionKey: string): Promise<void> {
  for (const tabId of [...previewStates.keys()].map((key) => key.startsWith(`${sessionKey}:`) ? key.slice(sessionKey.length + 1) : '').filter(Boolean)) {
    await stopPreviewTab(sessionKey, tabId);
  }
  previewSelection.delete(sessionKey);
}

async function syncPreview(session: BrowserSession): Promise<void> {
  if (!previewListeners.get(session.key)?.size || previewStarting.has(session.key)) return;
  previewStarting.add(session.key);
  try {
    prune(session);
    const validIds = new Set(session.entries.map((entry) => entry.id));
    for (const state of [...previewStates.values()]) {
      if (state.sessionKey === session.key && !validIds.has(state.tabId)) {
        await stopPreviewTab(session.key, state.tabId);
      }
    }
    const selected = previewSelection.get(session.key);
    if (!selected || !validIds.has(selected)) previewSelection.set(session.key, session.activeId);
    for (const entry of session.entries) {
      const key = previewKey(session.key, entry.id);
      const existing = previewStates.get(key);
      if (existing?.page === entry.page) continue;
      if (existing) await stopPreviewTab(session.key, entry.id);
      try {
        const cdp = await session.context.newCDPSession(entry.page);
        await cdp.send('Page.enable');
        const state: PreviewState = { cdp, page: entry.page, tabId: entry.id, sessionKey: session.key };
        previewStates.set(key, state);
        cdp.on('Page.screencastFrame', (event: { data?: string; sessionId?: number }) => {
          const viewport = entry.page.viewportSize();
          emitPreviewFrame(session.key, {
            type: 'frame',
            data: event.data,
            url: entry.page.url(),
            title: '',
            width: viewport?.width || 1440,
            height: viewport?.height || 900,
            control: controlStates.get(session.key) || 'idle',
            tabId: entry.id,
            active: session.activeId === entry.id,
            locked: entry.locked,
          });
          if (event.sessionId !== undefined) {
            void cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId }).catch(() => undefined);
          }
        });
        await cdp.send('Page.startScreencast', {
          format: 'jpeg',
          quality: 66,
          maxWidth: 1100,
          maxHeight: 760,
          everyNthFrame: 4,
        });
      } catch {
        await stopPreviewTab(session.key, entry.id);
      }
    }
    await sendPreviewMeta(session.key);
  } finally {
    previewStarting.delete(session.key);
  }
}

export function subscribeBrowserPreview(listener: (frame: BrowserFrame) => void): () => void {
  const key = sessionKeyForContext();
  if (!key) return () => undefined;
  const listeners = previewListeners.get(key) || new Set();
  previewListeners.set(key, listeners);
  listeners.add(listener);
  const session = sessions.get(key);
  if (session) void syncPreview(session);
  else void sendPreviewMeta(key);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      previewListeners.delete(key);
      void stopPreview(key);
    }
  };
}

export async function browserInput(input: Record<string, unknown>): Promise<void> {
  const key = sessionKeyForContext();
  if (!key) throw new Error('Open a project first.');
  if (controlStates.get(key) === 'agent') throw new Error('The agent is controlling the browser.');
  const tabId = stringArg(input.tabId) || previewSelection.get(key) || '';
  const state = (tabId && previewStates.get(previewKey(key, tabId)))
    || [...previewStates.values()].find((item) => item.sessionKey === key && item.tabId === previewSelection.get(key))
    || [...previewStates.values()].find((item) => item.sessionKey === key);
  if (!state) throw new Error('Open the browser preview first.');
  previewSelection.set(key, state.tabId);
  const session = sessions.get(key);
  const entry = session?.entries.find((item) => item.id === state.tabId);
  if (entry) entry.lastUsed = Date.now();
  const type = stringArg(input.type);
  const modifiers = numberArg(input.modifiers, 0);
  if (type === 'mouse' || type === 'mousePressed' || type === 'mouseReleased' || type === 'mouseMoved') {
    const eventType = (type === 'mouse' ? stringArg(input.event, 'mouseMoved') : type) as 'mousePressed' | 'mouseReleased' | 'mouseMoved';
    const button = stringArg(input.button, eventType === 'mouseMoved' ? 'none' : 'left') as 'left' | 'right' | 'middle' | 'none';
    await state.cdp.send('Input.dispatchMouseEvent', {
      type: eventType,
      x: numberArg(input.x, 0),
      y: numberArg(input.y, 0),
      button,
      buttons: numberArg(input.buttons, 0),
      clickCount: numberArg(input.clickCount, 1),
      modifiers,
    });
  } else if (type === 'wheel') {
    await state.cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x: numberArg(input.x, 0),
      y: numberArg(input.y, 0),
      deltaX: numberArg(input.deltaX, 0),
      deltaY: numberArg(input.deltaY, 0),
      button: 'none',
      modifiers,
    });
  } else if (type === 'keyDown' || type === 'keyUp') {
    const text = stringArg(input.text);
    await state.cdp.send('Input.dispatchKeyEvent', {
      type,
      key: stringArg(input.key),
      code: stringArg(input.code),
      windowsVirtualKeyCode: numberArg(input.keyCode, 0),
      nativeVirtualKeyCode: numberArg(input.keyCode, 0),
      text: type === 'keyDown' ? text : undefined,
      unmodifiedText: type === 'keyDown' ? text : undefined,
      modifiers,
    });
  } else {
    throw new Error('Unsupported browser input.');
  }
  controlStates.set(key, 'user');
  await sendPreviewMeta(key);
}

export async function focusBrowserTab(tabId: string): Promise<void> {
  const key = sessionKeyForContext();
  if (!key) throw new Error('Open a project first.');
  const session = sessions.get(key);
  if (!session) throw new Error('Open the browser preview first.');
  const entry = session.entries.find((item) => item.id === tabId);
  if (!entry) throw new Error('Tab not found.');
  session.activeId = entry.id;
  entry.lastUsed = Date.now();
  previewSelection.set(key, entry.id);
  saveTabs(session);
  await syncPreview(session);
  await sendPreviewMeta(key);
}

export async function setBrowserTabLocked(tabId: string, locked: boolean): Promise<void> {
  const key = sessionKeyForContext();
  if (!key) throw new Error('Open a project first.');
  const session = sessions.get(key);
  if (!session) throw new Error('Open the browser preview first.');
  const entry = session.entries.find((item) => item.id === tabId);
  if (!entry) throw new Error('Tab not found.');
  entry.locked = locked;
  entry.lastUsed = Date.now();
  saveTabs(session);
  await sendPreviewMeta(key);
}

export async function closeBrowserTab(tabId: string): Promise<void> {
  const key = sessionKeyForContext();
  if (!key) throw new Error('Open a project first.');
  const session = sessions.get(key);
  if (!session) throw new Error('Open the browser preview first.');
  const entry = session.entries.find((item) => item.id === tabId);
  if (!entry) throw new Error('Tab not found.');
  if (session.entries.length <= 1) throw new Error('Keep at least one tab open.');
  await entry.page.close();
  prune(session);
  if (!session.entries.some((item) => item.id === session.activeId)) session.activeId = session.entries[0]?.id || '';
  previewSelection.delete(key);
  saveTabs(session);
  await syncPreview(session);
  await sendPreviewMeta(key);
}

export async function openBrowserUrl(url: string): Promise<void> {
  const key = sessionKeyForContext();
  if (!key) throw new Error('Open a project first.');
  const target = targetUrl(url);
  const session = await getSession();
  prune(session);
  if (session.entries.length >= MAX_TABS) throw new Error(`Maximum ${MAX_TABS} tabs. Close one first.`);
  const page = await session.context.newPage();
  const entry = attachLogs(session, page);
  try {
    await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 20_000 });
  } catch (error) {
    await page.close().catch(() => undefined);
    throw error;
  }
  session.activeId = entry.id;
  entry.lastUsed = Date.now();
  previewSelection.set(key, entry.id);
  saveTabs(session);
  await syncPreview(session);
  await sendPreviewMeta(key);
}

export async function openOrFocusBrowserUrl(url: string, matchHost = ''): Promise<{ tabId: string; reused: boolean; url: string }> {
  const key = sessionKeyForContext();
  if (!key) throw new Error('Open a project first.');
  const target = targetUrl(url);
  let needle = matchHost.trim().toLowerCase();
  if (!needle) {
    try {
      needle = new URL(target).hostname.toLowerCase();
    } catch {
      needle = '';
    }
  }
  const session = await getSession();
  if (needle) {
    const existing = session.entries.find((entry) => entry.page.url().toLowerCase().includes(needle));
    if (existing) {
      await focusBrowserTab(existing.id);
      return { tabId: existing.id, reused: true, url: existing.page.url() };
    }
  }
  await openBrowserUrl(target);
  const current = sessions.get(key) || await getSession();
  return { tabId: current.activeId, reused: false, url: target };
}

export async function browserQuickAction(action: string, value = ''): Promise<{ log: string[] }> {
  const key = sessionKeyForContext();
  if (!key) throw new Error('Open a project first.');
  const normalized = action.toLowerCase();
  const steps: Array<Record<string, unknown>> = [];
  if (normalized === 'navigate' || normalized === 'goto') {
    if (!value.trim()) throw new Error('Enter a URL first.');
    steps.push({ action: 'navigate', url: value.trim() });
  } else if (normalized === 'back' || normalized === 'forward' || normalized === 'reload') {
    steps.push({ action: normalized });
  } else if (normalized === 'viewport') {
    steps.push({ action: 'viewport', value: value || 'desktop' });
  } else if (normalized === 'wait') {
    steps.push({ action: 'wait', ms: Math.min(Math.max(Number(value) || 500, 0), 10_000) });
  } else {
    throw new Error(`Unsupported browser action: ${action}`);
  }
  const session = await getSession();
  const result = await runSteps(session, steps);
  controlStates.set(key, 'user');
  await sendPreviewMeta(key);
  return result;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function saveTabs(session: BrowserSession): void {
  const { tabs } = browserPaths(session.userId, session.projectId);
  fs.mkdirSync(path.dirname(tabs), { recursive: true });
  const entries = session.entries.filter((entry) => {
    const url = entry.page.url();
    return url && url !== 'about:blank';
  });
  const activeIndex = Math.max(0, entries.findIndex((entry) => entry.id === session.activeId));
  fs.writeFileSync(tabs, JSON.stringify({
    activeIndex,
    urls: entries.map((entry) => entry.page.url()),
    locked: entries.map((entry) => entry.locked),
    updatedAt: Date.now(),
  }, null, 2), 'utf8');
}

function attachLogs(session: BrowserSession, page: Page): TabEntry {
  const logs: PageLogs = { console: [], page: [], failed: [] };
  session.logs.set(page, logs);
  page.on('console', (message) => {
    if (message.type() === 'error' && logs.console.length < 20) logs.console.push(message.text().slice(0, 300));
  });
  page.on('pageerror', (error) => {
    if (logs.page.length < 20) logs.page.push(error.message.slice(0, 300));
  });
  page.on('requestfailed', (request) => {
    if (logs.failed.length < 20) logs.failed.push(`${request.url()} ${request.failure()?.errorText || ''}`.trim());
  });
  page.on('response', (response) => {
    if (response.status() >= 400 && logs.failed.length < 20) logs.failed.push(`${response.status()} ${response.url()}`);
  });
  const entry: TabEntry = { id: crypto.randomUUID(), page, lastUsed: Date.now(), locked: false };
  session.entries.push(entry);
  page.on('close', () => {
    session.entries = session.entries.filter((item) => item.id !== entry.id);
    if (session.activeId === entry.id) session.activeId = session.entries[0]?.id || '';
    void stopPreviewTab(session.key, entry.id);
    if (!session.closing) saveTabs(session);
  });
  return entry;
}

function prune(session: BrowserSession): void {
  session.entries = session.entries.filter((entry) => !entry.page.isClosed());
  if (!session.entries.some((entry) => entry.id === session.activeId)) {
    session.activeId = session.entries[0]?.id || '';
  }
}

function syncContextPages(session: BrowserSession): TabEntry[] {
  const known = new Set(session.entries.map((entry) => entry.page));
  const fresh: TabEntry[] = [];
  for (const page of session.context.pages()) {
    if (page.isClosed() || known.has(page) || session.entries.length >= MAX_TABS) continue;
    fresh.push(attachLogs(session, page));
  }
  return fresh;
}

function closeIdleTabs(session: BrowserSession): void {
  const now = Date.now();
  for (const entry of [...session.entries]) {
    if (session.entries.length <= 1) break;
    if (entry.locked || entry.id === session.activeId || now - entry.lastUsed < TAB_IDLE_MS) continue;
    void entry.page.close().catch(() => undefined);
  }
  if (session.entries.length === 1) {
    const entry = session.entries[0];
    if (entry.locked || now - entry.lastUsed < TAB_IDLE_MS || entry.page.url() === 'about:blank') return;
    void entry.page.goto('about:blank').then(() => {
      entry.lastUsed = now;
      saveTabs(session);
    }).catch(() => undefined);
  }
}

async function ensureAuthCookie(context: BrowserContext, userId: string): Promise<void> {
  const user = getUser(userId);
  if (!user) return;
  const value = signToken(user);
  const cookies = [
    { name: 'aw_token', value, url: `http://localhost:${PORT}` },
    { name: 'aw_token', value, url: `http://127.0.0.1:${PORT}` },
  ];
  const projectId = currentProjectId();
  const gateway = projectId ? projectGatewayInfo(userId, projectId) : undefined;
  if (gateway) cookies.push({ name: 'aw_token', value, url: `http://localhost:${gateway.port}` });
  if (PUBLIC_ORIGIN) cookies.push({ name: 'aw_token', value, url: PUBLIC_ORIGIN });
  if (gateway) cookies.push({ name: 'aw_token', value, url: gateway.url });
  await context.addCookies(cookies);
}

async function getSession(): Promise<BrowserSession> {
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) throw new Error('Open a project before using the browser.');
  const key = `${userId}:${projectId}`;
  const cached = sessions.get(key);
  if (cached) {
    cached.lastUsed = Date.now();
    try {
      cached.context.pages();
      await ensureAuthCookie(cached.context, cached.userId);
      prune(cached);
      syncContextPages(cached);
      closeIdleTabs(cached);
      return cached;
    } catch {
      sessions.delete(key);
    }
  }
  const { profile } = browserPaths(userId, projectId);
  fs.mkdirSync(profile, { recursive: true });
  await releaseStaleProfile(profile);
  const launchOptions = {
    headless: true,
    executablePath: fs.existsSync(CHROME) ? CHROME : undefined,
    args: CHROME_ARGS,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 1,
    ignoreHTTPSErrors: true,
    acceptDownloads: true,
  };
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, launchOptions);
  } catch (error) {
    if (!/ProcessSingleton|SingletonLock|profile.*in use/i.test(String(error))) throw error;
    await releaseStaleProfile(profile);
    context = await chromium.launchPersistentContext(profile, launchOptions);
  }
  const session: BrowserSession = {
    key,
    userId,
    projectId,
    context,
    entries: [],
    activeId: '',
    logs: new WeakMap(),
    viewportName: 'desktop',
    lastUsed: Date.now(),
    closing: false,
  };
  sessions.set(key, session);
  context.on('close', () => { void stopPreview(key); sessions.delete(key); });
  await ensureAuthCookie(context, userId);

  const existing = context.pages()[0];
  const saved = readJson<{ urls?: string[]; activeIndex?: number; locked?: boolean[] }>(browserPaths(userId, projectId).tabs);
  const urls = Array.isArray(saved?.urls) ? saved.urls.slice(0, MAX_TABS) : [];
  for (let index = 0; index < urls.length; index += 1) {
    let page: Page;
    try {
      page = index === 0 && existing ? existing : await context.newPage();
    } catch {
      break;
    }
    const entry = attachLogs(session, page);
    entry.locked = Boolean(saved?.locked?.[index]);
    try {
      await page.goto(urls[index], { waitUntil: 'domcontentloaded', timeout: 15_000 });
    } catch {
      // A stale tab is restored as about:blank instead of blocking the session.
    }
  }
  const activeIndex = typeof saved?.activeIndex === 'number' ? saved.activeIndex : 0;
  session.activeId = session.entries[activeIndex]?.id || session.entries[0]?.id || '';
  if (!session.entries.length) {
    const page = existing || await context.newPage();
    session.activeId = attachLogs(session, page).id;
  }
  prune(session);
  syncContextPages(session);
  if (!session.activeId) session.activeId = session.entries[0].id;
  saveTabs(session);
  void syncPreview(session);
  return session;
}

function activeEntry(session: BrowserSession): TabEntry {
  prune(session);
  return session.entries.find((entry) => entry.id === session.activeId) || session.entries[0];
}

function logsFor(session: BrowserSession, page: Page): PageLogs {
  return session.logs.get(page) || { console: [], page: [], failed: [] };
}

function previewPath(value: string): string {
  let raw = value.trim();
  if (/^file:\/\//i.test(raw)) {
    try {
      raw = decodeURIComponent(new URL(raw).pathname);
    } catch {
      raw = raw.replace(/^file:\/\//i, '');
    }
  } else {
    try {
      raw = decodeURIComponent(raw);
    } catch {
      // Keep the original path if it is not URL-encoded.
    }
  }
  const normalized = path.posix.normalize(raw.replace(/\\/g, '/'));
  const roots = [realRoot(), lexicalRoot()]
    .map((root) => path.resolve(root).split(path.sep).join('/').replace(/\/+$/, ''));
  for (const root of roots) {
    if (normalized === root) return 'index.html';
    if (normalized.startsWith(`${root}/`)) return normalized.slice(root.length + 1);
  }
  return normalized.replace(/^\/+/, '').replace(/^preview\//, '').replace(/^[0-9a-f-]{36}\//i, '') || 'index.html';
}

function localImageRelative(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  let relative: string;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      const host = parsed.hostname.toLowerCase();
      if (!['127.0.0.1', 'localhost', '[::1]', '::1'].includes(host)) return null;
      const match = parsed.pathname.match(/^\/preview\/(?:[0-9a-f-]{36}\/)?(.+)$/i);
      if (!match) return null;
      relative = decodeURIComponent(match[1]);
    } catch {
      return null;
    }
  } else {
    relative = previewPath(raw);
  }
  if (!isImageName(relative)) return null;
  const candidates = [relative, `${SHOT_DIR}/${path.posix.basename(relative)}`];
  for (const candidate of candidates) {
    try {
      const file = resolveSafe(candidate);
      if (fs.statSync(file).isFile()) return relativeDisplay(file);
    } catch {
      continue;
    }
  }
  return null;
}

function targetUrl(value: string): string {
  const input = value.trim();
  const projectId = currentProjectId() || '';
  const userId = currentUserId() || '';
  const gateway = projectId && userId ? projectGatewayInfo(userId, projectId) : undefined;
  const gatewayBase = gateway ? `http://localhost:${gateway.port}` : '';
  if (!input) return gateway ? `${gatewayBase}/` : `http://127.0.0.1:${PORT}/preview/${projectId}/index.html`;
  if (/^\/tunnel\//i.test(input)) {
    if (/^\/tunnel\/[0-9a-f-]{36}\//i.test(input)) return `http://127.0.0.1:${PORT}${input}`;
    return `http://127.0.0.1:${PORT}/tunnel/${projectId}${input.replace(/^\/tunnel/i, '')}`;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(input) && !/^https?:\/\//i.test(input)) {
    throw new Error('Only http and https URLs are supported.');
  }
  if (!/^https?:\/\//i.test(input)) {
    const clean = previewPath(input);
    if (gateway) return `${gatewayBase}/?file=${encodeURIComponent(clean)}`;
    return `http://127.0.0.1:${PORT}/preview/${projectId}/${clean.split('/').map(encodeURIComponent).join('/')}`;
  }
  try {
    return new URL(input).toString();
  } catch {
    throw new Error('Invalid URL.');
  }
}

function viewportFor(value: string): { name: string; width: number; height: number } {
  if (value === 'mobile') return { name: 'mobile', width: 390, height: 844 };
  if (value === 'wide') return { name: 'wide', width: 1920, height: 1080 };
  return { name: 'desktop', width: 1440, height: 900 };
}

async function setViewport(session: BrowserSession, name: string): Promise<{ width: number; height: number }> {
  const viewport = viewportFor(name);
  for (const entry of session.entries) {
    if (!entry.page.isClosed()) await entry.page.setViewportSize({ width: viewport.width, height: viewport.height });
  }
  session.viewportName = viewport.name;
  return viewport;
}

function safeName(value: string): string {
  return (value.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'preview').slice(0, 60);
}

function selectorFor(value: string) {
  return value.startsWith('text=') || value.startsWith('xpath=') || value.startsWith('css=')
    ? value.replace(/^css=/, '')
    : value;
}

async function runSteps(session: BrowserSession, steps: Array<Record<string, unknown>>): Promise<{ log: string[]; error?: string }> {
  const log: string[] = [];
  for (const [index, step] of steps.entries()) {
    const name = stringArg(step.action, '').toLowerCase();
    const entry = activeEntry(session);
    const page = entry.page;
    let selector = resolveScriptSelector(page, stringArg(step.selector || step.target));
    try {
      if (name === 'tab_switch' || name === 'switch_tab') {
        const target = findTab(session, stringArg(step.id || step.value || selector));
        if (!target) throw new Error(`Tab not found: ${step.id || step.value || selector}`);
        session.activeId = target.id;
        saveTabs(session);
        log.push(`${index + 1}. switched to tab ${target.id}`);
        continue;
      }
      if (name === 'tab_close' || name === 'close_tab') {
        const target = findTab(session, stringArg(step.id || step.value || selector)) || entry;
        if (session.entries.length <= 1) throw new Error('Keep at least one tab open.');
        await target.page.close();
        log.push(`${index + 1}. closed tab ${target.id}`);
        continue;
      }
      if (name === 'viewport') {
        const viewport = await setViewport(session, stringArg(step.value || step.viewport, 'desktop'));
        log.push(`${index + 1}. viewport ${viewport.width}x${viewport.height}`);
        continue;
      }
      if (name === 'wait') {
        const ms = Math.min(Math.max(numberArg(step.ms ?? step.value, 300), 0), 10_000);
        await page.waitForTimeout(ms);
        log.push(`${index + 1}. waited ${ms}ms`);
        continue;
      }
      if (name === 'scroll') {
        const y = step.y === undefined ? null : numberArg(step.y, 0);
        if (y !== null) {
          await page.evaluate((value) => window.scrollTo(0, value), y);
          log.push(`${index + 1}. scrolled to y=${y}`);
        } else if (selector) {
          await page.locator(selectorFor(selector)).first().scrollIntoViewIfNeeded({ timeout: 5_000 });
          log.push(`${index + 1}. scrolled to ${selector}`);
        }
        continue;
      }
      if (name === 'navigate' || name === 'goto') {
        const next = targetUrl(stringArg(step.url || step.value));
        const response = await page.goto(next, { waitUntil: 'domcontentloaded', timeout: 20_000 });
        saveTabs(session);
        log.push(`${index + 1}. navigated to ${next} (HTTP ${response?.status() ?? 'unknown'})`);
        continue;
      }
      if (name === 'back' || name === 'forward' || name === 'reload') {
        const response = name === 'back'
          ? await page.goBack({ waitUntil: 'domcontentloaded', timeout: 15_000 })
          : name === 'forward'
            ? await page.goForward({ waitUntil: 'domcontentloaded', timeout: 15_000 })
            : await page.reload({ waitUntil: 'domcontentloaded', timeout: 15_000 });
        log.push(`${index + 1}. ${name} (HTTP ${response?.status() ?? 'unknown'})`);
        continue;
      }
      if (name === 'mouse') {
        const x = numberArg(step.x, 0);
        const y = numberArg(step.y, 0);
        if (step.click || step.clickCount) await page.mouse.click(x, y, { clickCount: numberArg(step.clickCount, 1) });
        else await page.mouse.move(x, y);
        log.push(`${index + 1}. mouse ${step.click ? 'clicked' : 'moved'} at ${x},${y}`);
        continue;
      }
      if (name === 'mouse_move' || name === 'mousemove') {
        await page.mouse.move(numberArg(step.x, 0), numberArg(step.y, 0));
        log.push(`${index + 1}. mouse moved to ${step.x},${step.y}`);
        continue;
      }
      if (name === 'mouse_click' || name === 'mouseclick' || name === 'mousedown' || name === 'mouseup' || name === 'dblclick' || name === 'rightclick') {
        const x = numberArg(step.x, 0);
        const y = numberArg(step.y, 0);
        const button = name === 'rightclick' ? 'right' : stringArg(step.button, 'left') as 'left' | 'right' | 'middle';
        if (name === 'dblclick') await page.mouse.dblclick(x, y, { button });
        else if (name === 'mousedown') await page.mouse.down({ button });
        else if (name === 'mouseup') await page.mouse.up({ button });
        else await page.mouse.click(x, y, { button, clickCount: numberArg(step.clickCount, 1) });
        log.push(`${index + 1}. ${name} at ${x},${y} (${button})`);
        continue;
      }
      if (name === 'wheel' || name === 'mouse_wheel') {
        await page.mouse.wheel(numberArg(step.deltaX ?? step.x, 0), numberArg(step.deltaY ?? step.y, 500));
        log.push(`${index + 1}. wheel ${step.deltaX ?? 0},${step.deltaY ?? step.y ?? 500}`);
        continue;
      }
      if (name === 'keyboard' || name === 'keypress') {
        const key = stringArg(step.key);
        const text = stringArg(step.text ?? step.value);
        if (key) await page.keyboard.press(key);
        else if (text) await page.keyboard.insertText(text);
        else throw new Error('keyboard needs key or text');
        log.push(`${index + 1}. keyboard ${key || text.slice(0, 30)}`);
        continue;
      }
      if (name === 'drag') {
        const from = stringArg(step.from);
        const to = stringArg(step.to);
        if (!from || !to) throw new Error('drag needs from and to selectors');
        await page.locator(selectorFor(from)).first().dragTo(page.locator(selectorFor(to)).first(), { timeout: 5_000 });
        log.push(`${index + 1}. dragged ${from} to ${to}`);
        continue;
      }
      if (!selector && name === 'read') selector = 'body';
      if (!selector && name !== 'press') throw new Error('selector is required');

      const locator = page.locator(selectorFor(selector)).first();
      if (['click', 'check', 'uncheck'].includes(name) && !(await locator.isVisible())) {
        const id = await locator.getAttribute('id');
        if (id) {
          const label = page.locator(`label[for=${JSON.stringify(id)}]`).first();
          if (await label.count() && await label.isVisible()) {
            await label.click({ timeout: 5_000 });
            if (name === 'check' && !(await locator.isChecked())) throw new Error(`Label click did not check ${selector}`);
            if (name === 'uncheck' && await locator.isChecked()) throw new Error(`Label click did not uncheck ${selector}`);
            log.push(`${index + 1}. ${name} hidden ${selector} via label[for=${id}]`);
            continue;
          }
        }
      }
      if (name === 'click') await locator.click({ timeout: 5_000 });
      else if (name === 'fill') await locator.fill(stringArg(step.value ?? step.text));
      else if (name === 'type') await locator.pressSequentially(stringArg(step.text ?? step.value), { timeout: 5_000 });
      else if (name === 'press') {
        const key = stringArg(step.key ?? step.value);
        if (selector) await locator.press(key, { timeout: 5_000 });
        else await page.keyboard.press(key);
      } else if (name === 'select') await locator.selectOption(stringArg(step.value));
      else if (name === 'check') await locator.check({ timeout: 5_000 });
      else if (name === 'uncheck') await locator.uncheck({ timeout: 5_000 });
      else if (name === 'hover') await locator.hover({ timeout: 5_000 });
      else if (name === 'read') {
        const text = (await locator.innerText({ timeout: 5_000 })).replace(/\s+/g, ' ').trim().slice(0, 800);
        log.push(`${index + 1}. read ${selector}: ${text || '(empty)'}`);
        continue;
      } else throw new Error(`unknown interaction: ${name}`);
      log.push(`${index + 1}. ${name} ${selector}`);
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error);
      const hint = raw.includes('element is not visible')
        ? ' Hint: the element is hidden; click its visible label or wrapper instead of forcing the input.'
        : name === 'read' && !selector
          ? ' Hint: pass a CSS selector such as body or .pricing.'
          : '';
      const message = `${raw}${hint}`;
      log.push(`${index + 1}. ${name} failed: ${message}`);
      return { log, error: message };
    }
  }
  return { log };
}

function interactionSteps(action: string, args: Record<string, unknown>): Array<Record<string, unknown>> {
  if (action !== 'interact') return [{ action, ...args }];
  const raw = args.steps;
  const parsed = typeof raw === 'string'
    ? (() => { try { return JSON.parse(raw); } catch { return []; } })()
    : raw;
  return Array.isArray(parsed) ? parsed.filter((step): step is Record<string, unknown> => Boolean(step) && typeof step === 'object') : [];
}

function findTab(session: BrowserSession, value: string): TabEntry | undefined {
  if (!value) return activeEntry(session);
  const byId = session.entries.find((entry) => entry.id === value);
  if (byId) return byId;
  if (/^\d+$/.test(value)) return session.entries[Number(value) - 1];
  return session.entries.find((entry) => entry.page.url().includes(value));
}

async function capture(session: BrowserSession, entry: TabEntry, baseName: string, selector?: string, wantOcr = false, fullPage = false) {
  const directory = resolveSafe(SHOT_DIR);
  fs.mkdirSync(directory, { recursive: true });
  const fileName = `${safeName(baseName)}-${entry.id.slice(0, 6)}-${session.viewportName}.jpg`;
  const file = path.join(directory, fileName);
  let warning: string | undefined;
  if (selector) {
    try {
      await entry.page.locator(selectorFor(selector)).first().screenshot({ path: file, type: 'jpeg', quality: 78, timeout: 5_000 });
    } catch {
      warning = `Selector "${selector}" was not found or not visible; captured the viewport instead.`;
      await entry.page.screenshot({ path: file, type: 'jpeg', quality: 78, fullPage });
    }
  } else {
    await entry.page.screenshot({ path: file, type: 'jpeg', quality: 78, fullPage });
  }
  const display = relativeDisplay(file);
  const url = previewUrl(display);
  let ocr = '';
  try {
    const result = await imageTool({ path: display, ocr: wantOcr });
    const block = result.output.split('Text found in image (OCR):\n')[1]?.split('\nThe image is attached')[0] || '';
    ocr = block.trim().slice(0, 2500);
  } catch {
    // OCR is optional; the screenshot itself is still attached.
  }
  return { file, url, display, warning, ocr };
}

interface VisualFacts {
  title: string;
  url: string;
  viewport: string;
  scroll: string;
  bodyText: string;
  headings: string[];
  layout: string[];
  images: Array<{ src: string; alt: string; broken: boolean; size: string }>;
  buttons: number;
  inputs: number;
  links: number;
  controls: string[];
  dataHooks: string[];
  fonts: string;
  bodySize: string;
  bodyBg: string;
  headingFont: string;
  headingSize: string;
  colors: string[];
  brokenImages: number;
  missingAlt: number;
}

async function collectFacts(page: Page): Promise<VisualFacts> {
  return page.evaluate(() => {
    const clean = (value: string) => value.replace(/\s+/g, ' ').trim();
    const label = (element: Element) => {
      if (element.tagName === 'IMG') return (element as HTMLImageElement).alt;
      if (element.tagName === 'INPUT') {
        const input = element as HTMLInputElement;
        return input.placeholder || input.type;
      }
      return clean(element.textContent || '');
    };
    const elements = Array.from(document.querySelectorAll('header,nav,main,section,article,aside,footer,h1,h2,h3,button,a,img,input,textarea,select,form'));
    const layout = elements
      .filter((element) => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .slice(0, 70)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const text = label(element).slice(0, 42);
        return `${element.tagName.toLowerCase()}${text ? ` "${text}"` : ''} @${Math.round(rect.x)},${Math.round(rect.y)} ${Math.round(rect.width)}x${Math.round(rect.height)}`;
      });
    const images = Array.from(document.querySelectorAll('img')).map((element) => {
      const image = element as HTMLImageElement;
      return {
        src: image.currentSrc || image.src,
        alt: image.alt,
        broken: image.complete && image.naturalWidth === 0,
        size: `${image.naturalWidth}x${image.naturalHeight}`,
      };
    });
    const controls = Array.from(document.querySelectorAll('button,input,textarea,select,a[role="button"]'))
      .slice(0, 24)
      .map((element) => {
        const id = element.id ? `#${element.id}` : '';
        const input = element as HTMLInputElement;
        const type = input.type || element.tagName.toLowerCase();
        const labelText = input.labels?.[0] ? clean(input.labels[0].textContent || '') : '';
        const text = labelText || label(element) || input.placeholder || '';
        return `${element.tagName.toLowerCase()}${id}[${type}] "${text.slice(0, 40)}"`;
      });
    const dataHooks = Array.from(document.querySelectorAll('[id],[data-monthly],[data-annual],[data-price],[data-testid],[aria-label]'))
      .slice(0, 30)
      .map((element) => {
        const hooks: string[] = [];
        if (element.id) hooks.push(`#${element.id}`);
        for (const key of ['data-monthly', 'data-annual', 'data-price', 'data-testid', 'aria-label']) {
          const value = element.getAttribute(key);
          if (value) hooks.push(`[${key}="${value}"]`);
        }
        return `${hooks.join('')} "${label(element).slice(0, 40)}"`;
      });
    const colors = new Set<string>();
    for (const element of Array.from(document.querySelectorAll('body *')).slice(0, 60)) {
      const style = getComputedStyle(element);
      if (style.color) colors.add(style.color);
      if (style.backgroundColor && style.backgroundColor !== 'rgba(0, 0, 0, 0)') colors.add(style.backgroundColor);
    }
    const heading = document.querySelector('h1');
    const headingStyle = heading ? getComputedStyle(heading) : null;
    const bodyStyle = getComputedStyle(document.body);
    return {
      title: document.title || '(no title)',
      url: location.href,
      viewport: `${window.innerWidth}x${window.innerHeight}`,
      scroll: `${document.documentElement.scrollWidth}x${document.documentElement.scrollHeight}`,
      bodyText: clean(document.body.innerText || '').slice(0, 1000),
      headings: Array.from(document.querySelectorAll('h1,h2,h3')).slice(0, 16).map((element) => `${element.tagName.toLowerCase()}: ${clean(element.textContent || '').slice(0, 90)}`),
      layout,
      images,
      buttons: document.querySelectorAll('button,a[role="button"],input[type="submit"],.btn,.button').length,
      inputs: document.querySelectorAll('input,textarea,select').length,
      links: document.querySelectorAll('a').length,
      controls,
      dataHooks,
      fonts: bodyStyle.fontFamily,
      bodySize: bodyStyle.fontSize,
      bodyBg: bodyStyle.backgroundColor,
      headingFont: headingStyle?.fontFamily || '',
      headingSize: headingStyle?.fontSize || '',
      colors: Array.from(colors).slice(0, 14),
      brokenImages: images.filter((image) => image.broken).length,
      missingAlt: images.filter((image) => !image.alt).length,
    };
  });
}

function overflowLine(facts: VisualFacts): string {
  const [scrollWidth, scrollHeight] = facts.scroll.split('x').map(Number);
  const [viewWidth, viewHeight] = facts.viewport.split('x').map(Number);
  if (scrollWidth > viewWidth + 1) return `Horizontal overflow: yes (+${scrollWidth - viewWidth}px)`;
  if (scrollHeight > viewHeight + 400) return `Page height: ${scrollHeight}px (scrolls vertically as expected)`;
  return 'Overflow: none';
}

function formatFacts(facts: VisualFacts, logs: PageLogs): string {
  return [
    `URL: ${facts.url}`,
    `Viewport: ${facts.viewport} | ${overflowLine(facts)}`,
    `Title: ${facts.title}`,
    `Body: ${facts.bodyText || '(empty page)'}`,
    `Headings: ${facts.headings.length ? facts.headings.join(' | ') : 'none'}`,
    `Typography: body ${facts.bodySize} ${facts.fonts} | h1 ${facts.headingSize || 'none'} ${facts.headingFont}`.trim(),
    `Colors: ${facts.colors.join(', ') || 'none detected'} | body background ${facts.bodyBg}`,
    `Interactive: ${facts.buttons} buttons, ${facts.links} links, ${facts.inputs} form fields`,
    `Controls: ${facts.controls.length ? facts.controls.join(' | ') : 'none detected'}`,
    `Data hooks: ${facts.dataHooks.length ? facts.dataHooks.join(' | ') : 'none detected'}`,
    `Images: ${facts.images.length} total, ${facts.brokenImages} broken, ${facts.missingAlt} missing alt`,
    `Visible layout boxes:\n${facts.layout.length ? facts.layout.map((line) => `- ${line}`).join('\n') : '- none'}`,
    `Console errors: ${logs.console.length ? logs.console.join(' | ') : 'none'}`,
    `Page errors: ${logs.page.length ? logs.page.join(' | ') : 'none'}`,
    `Failed requests: ${logs.failed.length ? logs.failed.join(' | ') : 'none'}`,
  ].join('\n');
}

interface SemanticNode {
  tag: string;
  role: string;
  name: string;
  value: string;
  selector: string;
  visible: boolean;
  enabled: boolean;
  box: string;
  hooks: string[];
}

interface ScriptState {
  log: string[];
  observations: string[];
  failures: string[];
  shot?: Awaited<ReturnType<typeof capture>>;
  deadline: number;
  signal?: AbortSignal;
  count: number;
}

function scriptLimit(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = numberArg(value, fallback);
  return Math.min(Math.max(Math.floor(parsed), min), max);
}

function normalizeScriptText(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function describeExpectation(expectation: Record<string, unknown>): string {
  return stringArg(expectation.label) || JSON.stringify(expectation).slice(0, 200);
}

function resolveScriptSelector(page: Page, value: string): string {
  const ref = /^ref:/i.test(value) ? value.slice(4) : /^r\d+$/i.test(value) ? value : '';
  if (!ref) return value;
  return refSelectors.get(page)?.get(ref.toLowerCase()) || '';
}

async function semanticSnapshot(page: Page, maxNodes: number, includeAx: boolean, cdp?: CDPSession): Promise<{ text: string; count: number }> {
  const pageFunction = `(limit) => {
    const escapeCss = (value) => {
      const css = window.CSS;
      return css && css.escape ? css.escape(value) : value.replace(/[^a-zA-Z0-9_-]/g, "\\\\$&");
    };
    const cssPath = (element) => {
      const parts = [];
      let current = element;
      while (current && current.nodeType === 1) {
        const node = current;
        const tag = node.tagName.toLowerCase();
        const id = node.getAttribute("id");
        if (id) {
          parts.unshift("#" + escapeCss(id));
          return parts.join(" > ");
        }
        const parent = node.parentElement;
        if (!parent) {
          parts.unshift(tag);
          break;
        }
        const siblings = Array.from(parent.children).filter((child) => child.tagName === node.tagName);
        parts.unshift(siblings.length > 1 ? tag + ":nth-of-type(" + (siblings.indexOf(node) + 1) + ")" : tag);
        current = parent;
      }
      return parts.join(" > ");
    };
    const clean = (value) => (value || "").replace(/\\s+/g, " ").trim();
    const collected = [];
    const seen = new Set();
    const visit = (root) => {
      const candidates = Array.from(root.querySelectorAll("a,button,input,textarea,select,[role],[tabindex],[data-testid],[aria-label],[id]"));
      for (const element of candidates) {
        if (seen.has(element) || collected.length >= limit) continue;
        seen.add(element);
        const rect = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const tag = element.tagName.toLowerCase();
        const input = element;
        const type = input.type || "";
        const role = element.getAttribute("role") || (
          tag === "a" ? "link"
            : tag === "button" || (tag === "input" && ["button", "submit", "reset"].includes(type)) ? "button"
              : tag === "input" ? "textbox"
                : tag === "textarea" ? "textbox"
                  : tag === "select" ? "combobox"
                    : "generic"
        );
        const aria = element.getAttribute("aria-label") || "";
        const label = input.labels && input.labels[0] ? clean(input.labels[0].textContent || "") : "";
        const placeholder = element.getAttribute("placeholder") || "";
        const title = element.getAttribute("title") || "";
        const text = clean(element.textContent || "");
        const value = typeof input.value === "string" ? input.value : "";
        const name = aria || label || placeholder || title || text || value || "";
        const hooks = [];
        const id = element.getAttribute("id");
        if (id) hooks.push("#" + id);
        for (const key of ["data-testid", "data-monthly", "data-annual", "data-price", "aria-label"]) {
          const attr = element.getAttribute(key);
          if (attr) hooks.push("[" + key + "=\\\"" + attr + "\\\"]");
        }
        collected.push({
          tag: tag,
          role: role,
          name: name.slice(0, 120),
          value: value.slice(0, 120),
          selector: cssPath(element),
          visible: rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0,
          enabled: !element.hasAttribute("disabled") && element.getAttribute("aria-disabled") !== "true",
          box: Math.round(rect.x) + "," + Math.round(rect.y) + " " + Math.round(rect.width) + "x" + Math.round(rect.height),
          hooks: hooks
        });
      }
      const hosts = Array.from(root.querySelectorAll("*")).filter((element) => element.shadowRoot);
      for (const host of hosts.slice(0, 200)) {
        if (host.shadowRoot) visit(host.shadowRoot);
      }
    };
    visit(document);
    return {
      url: location.href,
      title: document.title || "(no title)",
      nodes: collected.sort((a, b) => Number(b.visible) - Number(a.visible)).slice(0, limit)
    };
  }`;
  const result = await page.evaluate(`(${pageFunction})(${JSON.stringify(maxNodes)})`) as { url: string; title: string; nodes: SemanticNode[] };

  const map = new Map<string, string>();
  const lines = [
    `URL: ${result.url}`,
    `Title: ${result.title}`,
    `Semantic nodes (${result.nodes.length}):`,
  ];
  result.nodes.forEach((node: SemanticNode, index: number) => {
    const ref = `r${index + 1}`;
    map.set(ref, node.selector);
    lines.push([
      `- ${ref}`,
      node.role,
      `"${node.name}"`,
      `<${node.tag}>`,
      node.selector,
      `${node.visible ? 'visible' : 'hidden'}`,
      `${node.enabled ? 'enabled' : 'disabled'}`,
      `@${node.box}`,
      node.value ? `value="${node.value}"` : '',
      node.hooks.length ? `hooks=${node.hooks.join(',')}` : '',
    ].filter(Boolean).join(' '));
  });
  refSelectors.set(page, map);

  if (includeAx && cdp) {
    try {
      await cdp.send('Accessibility.enable');
      const tree = await cdp.send('Accessibility.getFullAXTree') as unknown as {
        nodes?: Array<{ role?: { value?: string }; name?: { value?: string }; ignored?: boolean }>;
      };
      const axLines = (tree.nodes || [])
        .filter((node) => !node.ignored && node.name?.value)
        .slice(0, 60)
        .map((node) => `- ${node.role?.value || 'node'}: ${node.name!.value!.slice(0, 100)}`);
      if (axLines.length) lines.push('', 'Accessibility tree:', ...axLines);
    } catch {}
  }
  return { text: lines.join('\n'), count: result.nodes.length };
}

async function checkExpectation(page: Page, logs: PageLogs, expectation: Record<string, unknown>): Promise<boolean> {
  const type = stringArg(expectation.type || expectation.kind).toLowerCase().replace(/[-_]/g, '');
  const expected = stringArg(expectation.value ?? expectation.text);
  const rawSelector = stringArg(expectation.selector || expectation.target);
  const selector = resolveScriptSelector(page, rawSelector);
  try {
    if (type === 'url') return normalizeScriptText(page.url()).includes(normalizeScriptText(expected));
    if (type === 'noconsoleerrors') return logs.console.length === 0;
    if (type === 'nopageerrors') return logs.page.length === 0;
    if (type === 'nofailedrequests') return logs.failed.length === 0;
    if (type === 'text') {
      const text = selector
        ? await page.locator(selectorFor(selector)).first().innerText({ timeout: 2_000 })
        : await page.locator('body').innerText({ timeout: 2_000 });
      return normalizeScriptText(text).includes(normalizeScriptText(expected));
    }
    if (type === 'value') {
      if (!selector) return false;
      const value = await page.locator(selectorFor(selector)).first().inputValue({ timeout: 2_000 });
      return normalizeScriptText(value).includes(normalizeScriptText(expected));
    }
    if (type === 'exists') {
      if (!selector) return false;
      return await page.locator(selectorFor(selector)).first().count() > 0;
    }
    if (type === 'absent') {
      if (!selector) return false;
      return await page.locator(selectorFor(selector)).first().count() === 0;
    }
    if (type === 'visible') {
      if (!selector) return false;
      return await page.locator(selectorFor(selector)).first().isVisible({ timeout: 2_000 });
    }
    if (type === 'enabled') {
      if (!selector) return false;
      return await page.locator(selectorFor(selector)).first().isEnabled({ timeout: 2_000 });
    }
  } catch {
    return false;
  }
  return false;
}

async function runScriptSteps(session: BrowserSession, steps: unknown[], state: ScriptState, depth: number): Promise<void> {
  if (depth > 4) {
    state.failures.push('Script nesting is too deep.');
    return;
  }
  for (const raw of steps) {
    if (state.signal?.aborted || Date.now() > state.deadline) {
      state.failures.push('Browser script timed out or was cancelled.');
      return;
    }
    state.count += 1;
    if (state.count > 200) {
      state.failures.push('Browser script exceeded 200 operations.');
      return;
    }
    const step = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const explicitOp = stringArg(step.op || step.kind);
    const op = (explicitOp || 'act').toLowerCase();
    if (op === 'act') {
      const actions = (Array.isArray(step.steps) ? step.steps : [step])
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
      const result = await runSteps(session, actions);
      state.log.push(...result.log);
      if (result.error) {
        state.failures.push(result.error);
        return;
      }
      continue;
    }
    if (op === 'snapshot') {
      const entry = activeEntry(session);
      entry.lastUsed = Date.now();
      let cdp: CDPSession | undefined;
      try {
        cdp = await session.context.newCDPSession(entry.page);
      } catch {
        cdp = undefined;
      }
      try {
        const snapshot = await semanticSnapshot(entry.page, scriptLimit(step.maxNodes, 120, 10, 200), step.ax !== false, cdp);
        state.observations.push(`Semantic snapshot (${snapshot.count} nodes):\n${snapshot.text}`);
      } finally {
        try { await cdp?.detach(); } catch {}
      }
      state.log.push('captured semantic snapshot');
      continue;
    }
    if (op === 'assert' || op === 'verify' || op === 'expect') {
      const checks = Array.isArray(step.checks)
        ? step.checks
        : Array.isArray(step.expectations) ? step.expectations : [step];
      for (const rawCheck of checks) {
        const expectation = rawCheck && typeof rawCheck === 'object' ? rawCheck as Record<string, unknown> : {};
        const page = activeEntry(session).page;
        const passed = await checkExpectation(page, logsFor(session, page), expectation);
        if (!passed) state.failures.push(`Assertion failed: ${describeExpectation(expectation)}`);
      }
      state.log.push(`checked ${checks.length} assertion(s)`);
      continue;
    }
    if (op === 'if') {
      const condition = step.condition && typeof step.condition === 'object' ? step.condition as Record<string, unknown> : step;
      const page = activeEntry(session).page;
      const passed = await checkExpectation(page, logsFor(session, page), condition);
      const branch = Array.isArray(step.then) ? step.then : [];
      const otherwise = Array.isArray(step.else) ? step.else : [];
      state.log.push(`if ${describeExpectation(condition)} -> ${passed ? 'then' : 'else'}`);
      await runScriptSteps(session, passed ? branch : otherwise, state, depth + 1);
      continue;
    }
    if (op === 'loop' || op === 'repeat') {
      const inner = Array.isArray(step.steps) ? step.steps : [];
      const times = scriptLimit(step.count ?? step.times, 1, 1, 20);
      for (let index = 0; index < times; index += 1) {
        state.log.push(`loop ${index + 1}/${times}`);
        await runScriptSteps(session, inner, state, depth + 1);
        if (state.failures.length && step.stopOnFailure !== false) return;
      }
      continue;
    }
    if (op === 'shot' || op === 'screenshot') {
      const entry = activeEntry(session);
      entry.lastUsed = Date.now();
      const shot = await capture(session, entry, stringArg(step.name, 'script'), resolveScriptSelector(entry.page, stringArg(step.selector)), step.ocr === true, false);
      state.shot = shot;
      state.observations.push(`Screenshot: ${shot.display}`);
      state.log.push('captured screenshot');
      continue;
    }
    if (op === 'wait') {
      const entry = activeEntry(session);
      await entry.page.waitForTimeout(scriptLimit(step.ms, 300, 0, 5_000));
      state.log.push('waited');
      continue;
    }
    const result = await runSteps(session, [step]);
    state.log.push(...result.log);
    if (result.error) {
      state.failures.push(result.error);
      return;
    }
  }
}

async function runBrowserScript(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutcome> {
  const steps = Array.isArray(args.steps) ? args.steps : [];
  if (!steps.length) return { ok: false, output: 'browser_script needs a non-empty steps array.' };
  const goal = stringArg(args.goal, 'Browser script');
  const timeoutMs = scriptLimit(args.timeoutMs, 45_000, 1_000, 120_000);
  const session = await getSession();
  const entry = activeEntry(session);
  entry.lastUsed = Date.now();
  const state: ScriptState = {
    log: [],
    observations: [],
    failures: [],
    deadline: Date.now() + timeoutMs,
    signal,
    count: 0,
  };
  await runScriptSteps(session, steps, state, 0);
  const finalChecks = Array.isArray(args.verify) ? args.verify : Array.isArray(args.assertions) ? args.assertions : [];
  for (const raw of finalChecks) {
    const expectation = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
    const page = activeEntry(session).page;
    const passed = await checkExpectation(page, logsFor(session, page), expectation);
    if (!passed) state.failures.push(`Final check failed: ${describeExpectation(expectation)}`);
  }
  const ok = state.failures.length === 0;
  const lines = [
    `Browser script: ${goal}`,
    `Result: ${ok ? 'PASS' : 'FAIL'}`,
    '',
    'Steps:',
    ...state.log.map((line, index) => `${index + 1}. ${line}`),
    '',
    'Observations:',
    ...(state.observations.length ? state.observations : ['- none']),
    '',
    'Failures:',
    ...(state.failures.length ? state.failures.map((line) => `- ${line}`) : ['- none']),
  ];
  if (!ok) lines.push('', 'Next hint: take a fresh snapshot, then change the selector or approach before retrying.');
  lines.push('', `Tabs (${session.entries.length}/${MAX_TABS}):`, tabSummary(session));
  return {
    ok,
    output: lines.join('\n'),
    image: state.shot?.url,
    imagePath: state.shot?.display,
  };
}

async function withScriptControl<T>(fn: () => Promise<T>): Promise<T> {
  const key = sessionKeyForContext();
  if (key) {
    const active = sessions.get(key);
    if (active) active.lastUsed = Date.now();
    controlStates.set(key, 'agent');
    await sendPreviewMeta(key);
  }
  try {
    try {
      return await fn();
    } catch (error) {
      if (!key || !isClosedBrowserError(error)) throw error;
      await resetBrowserSession(key);
      controlStates.set(key, 'agent');
      return await fn();
    }
  } finally {
    if (key) {
      controlStates.set(key, 'idle');
      await sendPreviewMeta(key);
    }
  }
}

export async function browserScriptTool(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutcome> {
  try {
    return await withScriptControl(() => runBrowserScript(args, signal));
  } catch (error) {
    return { ok: false, output: `Browser script failed: ${browserErrorText(error)}` };
  }
}

function tabSummary(session: BrowserSession): string {
  prune(session);
  return session.entries.map((entry, index) => `${entry.id === session.activeId ? '*' : ' '}${index + 1}. ${entry.locked ? '[locked] ' : ''}${entry.id.slice(0, 8)} ${entry.page.url()}`).join('\n') || 'no tabs';
}

export async function readPublicPageText(rawUrl: string, signal?: AbortSignal): Promise<{ title: string; url: string; text: string; status?: number }> {
  const url = targetUrl(rawUrl);
  let ownedBrowser: Browser | null = null;
  let page: Page;
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (userId && projectId) {
    const session = await getSession();
    page = await session.context.newPage();
  } else {
    ownedBrowser = await chromium.launch({
      headless: true,
      executablePath: fs.existsSync(CHROME) ? CHROME : undefined,
      args: CHROME_ARGS,
    });
    page = await ownedBrowser.newPage();
  }
  const onAbort = () => void page.close().catch(() => undefined);
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20_000 });
    await page.waitForTimeout(600);
    const data = await page.evaluate(() => ({
      title: document.title || '',
      url: location.href,
      text: document.body?.innerText || '',
    }));
    return { ...data, status: response?.status() };
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await page.close().catch(() => undefined);
    if (ownedBrowser) await ownedBrowser.close().catch(() => undefined);
  }
}

function deleteScreenshots(args: Record<string, unknown>): ToolOutcome {
  const shotDir = resolveSafe(SHOT_DIR);
  fs.mkdirSync(shotDir, { recursive: true });
  const shotRoot = fs.realpathSync(shotDir);
  const targets: string[] = [];

  if (args.all === true) {
    for (const entry of fs.readdirSync(shotRoot, { withFileTypes: true })) {
      if (entry.isFile() && isImageName(entry.name)) targets.push(path.join(shotRoot, entry.name));
    }
  } else {
    const relative = localImageRelative(stringArg(args.path || args.url || args.name));
    if (!relative) return { ok: false, output: 'Provide a screenshot path from the Screenshot line, or use all=true.' };
    try {
      const target = fs.realpathSync(resolveSafe(relative));
      if (!target.startsWith(`${shotRoot}${path.sep}`)) return { ok: false, output: 'Only files inside agent-shots can be deleted.' };
      targets.push(target);
    } catch {
      return { ok: false, output: 'That screenshot no longer exists.' };
    }
  }

  if (!targets.length) return { ok: true, output: 'No screenshots to delete.' };
  const deleted: string[] = [];
  for (const target of targets) {
    fs.unlinkSync(target);
    deleted.push(path.relative(realRoot(), target).split(path.sep).join('/'));
  }
  return { ok: true, output: `Deleted ${deleted.length} screenshot${deleted.length === 1 ? '' : 's'} permanently:\n${deleted.join('\n')}` };
}

async function runBrowserTool(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutcome> {
  const action = stringArg(args.action, 'audit').toLowerCase();
  if (action === 'delete_screenshot' || action === 'cleanup_screenshots') return deleteScreenshots(args);
  const wantOcr = args.ocr === true;
  const requested = stringArg(args.url);
  const imagePath = localImageRelative(requested);
  if (imagePath) {
    const result = await imageTool({ path: imagePath, ocr: wantOcr });
    return { ...result, output: `Browser image read — no page navigation needed.\n${result.output}` };
  }

  const session = await getSession();
  const waitMs = Math.min(Math.max(numberArg(args.waitMs, 250), 0), 5000);
  const withVisual = args.visual !== false;
  const name = stringArg(args.name, 'preview');
  const selector = stringArg(args.selector);
  const logPrefix = `Tabs (${session.entries.length}/${MAX_TABS}):\n${tabSummary(session)}`;

  if (action === 'tabs' || action === 'tab_list' || action === 'list_tabs') {
    return { ok: true, output: logPrefix };
  }
  if (action === 'tab_switch' || action === 'switch_tab') {
    const target = findTab(session, stringArg(args.id || args.tab || args.target));
    if (!target) return { ok: false, output: `Tab not found.\n${logPrefix}` };
    session.activeId = target.id;
    target.lastUsed = Date.now();
    saveTabs(session);
    void syncPreview(session);
    return { ok: true, output: `Switched to tab ${target.id}: ${target.page.url()}\n${tabSummary(session)}` };
  }
  if (action === 'tab_close' || action === 'close_tab') {
    const target = findTab(session, stringArg(args.id || args.tab || args.target)) || activeEntry(session);
    if (session.entries.length <= 1) return { ok: false, output: 'Keep at least one tab open.' };
    if (target.locked) return { ok: false, output: `Tab ${target.id} is locked by the user. Ask the user to unlock or close it.` };
    await target.page.close();
    saveTabs(session);
    void syncPreview(session);
    return { ok: true, output: `Closed tab ${target.id}.\n${tabSummary(session)}` };
  }
  if (action === 'viewport') {
    const viewport = await setViewport(session, stringArg(args.viewport || args.value, 'desktop'));
    return { ok: true, output: `Viewport set to ${viewport.width}x${viewport.height} for all tabs.` };
  }

  if (action === 'open' || action === 'tab_open' || action === 'open_tabs') {
    const rawUrls = Array.isArray(args.urls) ? args.urls : [requested || args.url];
    const urls = rawUrls.map((item) => stringArg(item)).filter(Boolean);
    if (!urls.length) return { ok: false, output: 'Provide url or urls.' };
    prune(session);
    if (session.entries.length + urls.length > MAX_TABS) {
      return { ok: false, output: `Maximum ${MAX_TABS} tabs. Close one first.\n${logPrefix}` };
    }
    const opened = await Promise.all(urls.map(async (value) => {
      const page = await session.context.newPage();
      const entry = attachLogs(session, page);
      try {
        const response = await page.goto(targetUrl(value), { waitUntil: 'domcontentloaded', timeout: 20_000 });
        return { entry, status: response?.status(), url: value, error: '' };
      } catch (error) {
        return { entry, status: null, url: value, error: String(error).split('\n')[0] };
      }
    }));
    session.activeId = opened[0].entry.id;
    saveTabs(session);
    void syncPreview(session);
    const lines = opened.map((item) => item.error
      ? `${item.url} -> NAVIGATION ERROR: ${item.error} [${item.entry.id.slice(0, 8)}]`
      : `${item.url} -> HTTP ${item.status ?? 'unknown'} [${item.entry.id.slice(0, 8)}]`);
    const entry = activeEntry(session);
    entry.lastUsed = Date.now();
    await entry.page.waitForTimeout(waitMs);
    if (!withVisual) {
      return {
        ok: opened.some((item) => !item.error),
        output: [
          `Opened ${opened.length} tab${opened.length === 1 ? '' : 's'} in parallel.`,
          ...lines,
          'Fast mode: no screenshot, OCR or page facts captured.',
          logPrefix,
        ].join('\n'),
      };
    }
    const shot = await capture(session, entry, name, selector, wantOcr);
    const logs = logsFor(session, entry.page);
    const facts = await collectFacts(entry.page);
    return {
      ok: opened.some((item) => !item.error),
      output: [
        `Opened ${opened.length} tab${opened.length === 1 ? '' : 's'} in parallel.`,
        ...lines,
        '',
        formatFacts(facts, logs),
        shot.warning || '',
        shot.ocr ? `Visible text (OCR):\n${shot.ocr}` : '',
        `Screenshot: ${shot.display}`,
      ].filter(Boolean).join('\n'),
      image: shot.url,
      imagePath: shot.display,
    };
  }

  const entry = activeEntry(session);
  entry.lastUsed = Date.now();
  const page = entry.page;
  const logs = logsFor(session, page);
  let response: { status(): number } | null = null;
  let navigationError = '';
  if (requested && !['interact', 'click', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'hover', 'scroll', 'wait', 'read'].includes(action)) {
    try {
      response = await page.goto(targetUrl(requested), { waitUntil: 'domcontentloaded', timeout: 20_000 });
      saveTabs(session);
    } catch (error) {
      navigationError = String(error).split('\n')[0];
    }
  }
  if (navigationError) {
    const report = formatFacts(await collectFacts(page), logsFor(session, page));
    return { ok: false, output: [`Browser navigation failed: ${navigationError}`, report, logPrefix].filter(Boolean).join('\n') };
  }
  await page.waitForTimeout(waitMs);
  if (signal?.aborted) return { ok: false, output: 'Browser action cancelled.' };

  const interactiveActions = new Set([
    'interact', 'click', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'hover',
    'scroll', 'wait', 'read', 'navigate', 'goto', 'back', 'forward', 'reload',
    'mouse', 'mouse_move', 'mousemove', 'mouse_click', 'mouseclick', 'mousedown', 'mouseup',
    'dblclick', 'rightclick', 'wheel', 'mouse_wheel', 'keyboard', 'keypress', 'drag',
    'tab_switch', 'switch_tab', 'tab_close', 'close_tab', 'viewport',
  ]);
  const interaction = interactiveActions.has(action)
    ? await runSteps(session, interactionSteps(action, args))
    : { log: [] as string[], error: undefined as string | undefined };
  syncContextPages(session);

  const http = response ? `HTTP ${response.status()}` : 'current tab';
  const report = interaction.error || action === 'inspect' || withVisual || action === 'audit'
    ? formatFacts(await collectFacts(page), logs)
    : '';

  if (interaction.error) {
    return { ok: false, output: [`Browser ${action} failed: ${interaction.error}`, ...interaction.log, '', report].join('\n') };
  }

  if (action === 'inspect') {
    return { ok: true, output: `Browser inspect (${http}, tab ${entry.id.slice(0, 8)})\n${report}\n\n${logPrefix}` };
  }

  if (!withVisual && action !== 'audit') {
    return {
      ok: true,
      output: [
        `Browser ${action} completed (${http}) — no screenshot`,
        `Tab: ${entry.id.slice(0, 8)} ${entry.page.url()}`,
        ...interaction.log,
        '',
        logPrefix,
      ].filter(Boolean).join('\n'),
    };
  }

  const shot = await capture(session, entry, name, selector, wantOcr, args.fullPage === true && action !== 'audit');
  const visual = [
    ...(shot.warning ? [shot.warning] : []),
    shot.ocr ? `Visible text (OCR):\n${shot.ocr}` : '',
    `Screenshot: ${shot.display}`,
    `Open: ${shot.url}`,
  ].filter(Boolean);

  if (action === 'audit') {
    const previousViewport = session.viewportName;
    await setViewport(session, 'mobile');
    await page.waitForTimeout(300);
    const mobileFacts = await collectFacts(page);
    const mobile = await capture(session, entry, `${name}-mobile`, undefined, wantOcr, false);
    await setViewport(session, previousViewport);
    return {
      ok: true,
      output: [
        `Browser audit (${http}) — desktop + mobile`,
        `Tab: ${entry.id.slice(0, 8)} ${entry.page.url()}`,
        report,
        `Mobile check: ${overflowLine(mobileFacts)} | scroll ${mobileFacts.scroll}`,
        ...visual,
        `Mobile screenshot: ${mobile.display}`,
        logPrefix,
      ].join('\n'),
      image: shot.url,
      imagePath: shot.display,
    };
  }

  return {
    ok: true,
    output: [
      `Browser ${action} completed (${http})`,
      `Tab: ${entry.id.slice(0, 8)} ${entry.page.url()}`,
      ...interaction.log,
      '',
      report,
      '',
      ...visual,
      logPrefix,
    ].join('\n'),
    image: shot.url,
    imagePath: shot.display,
  };
}

function browserErrorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n')[0].slice(0, 500);
}

function isClosedBrowserError(error: unknown): boolean {
  return /Target page, context or browser has been closed|browser has been closed|Target closed|page\.evaluate: Target page/i.test(String(error));
}

async function resetBrowserSession(key: string): Promise<void> {
  controlStates.delete(key);
  await stopPreview(key);
  const session = sessions.get(key);
  if (!session) return;
  session.closing = true;
  try { await session.context.close(); } catch {}
  sessions.delete(key);
}

export async function browserTool(args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolOutcome> {
  const key = sessionKeyForContext();
  const action = stringArg(args.action, 'action');
  if (key) {
    const active = sessions.get(key);
    if (active) active.lastUsed = Date.now();
    controlStates.set(key, 'agent');
    await sendPreviewMeta(key);
  }
  try {
    try {
      return await runBrowserTool(args, signal);
    } catch (error) {
      if (!key || !isClosedBrowserError(error)) {
        return { ok: false, output: `Browser ${action} failed: ${browserErrorText(error)}` };
      }
      await resetBrowserSession(key);
      controlStates.set(key, 'agent');
      try {
        return await runBrowserTool(args, signal);
      } catch (retryError) {
        return { ok: false, output: `Browser session was interrupted and could not be restored: ${browserErrorText(retryError)}` };
      }
    }
  } finally {
    if (key) {
      controlStates.set(key, 'idle');
      await sendPreviewMeta(key);
    }
  }
}

async function closeIdleSession(session: BrowserSession): Promise<void> {
  if (session.closing) return;
  session.closing = true;
  try {
    saveTabs(session);
  } catch {}
  controlStates.delete(session.key);
  try {
    await stopPreview(session.key);
  } catch {}
  try {
    await session.context.close();
  } catch {}
  sessions.delete(session.key);
}

export function closeBrowserSessions(): void {
  for (const session of sessions.values()) {
    session.closing = true;
    saveTabs(session);
    void session.context.close().catch(() => undefined);
  }
  for (const key of new Set([...previewStates.values()].map((state) => state.sessionKey))) void stopPreview(key);
  sessions.clear();
}

setInterval(() => {
  const now = Date.now();
  for (const session of sessions.values()) {
    if (session.closing) continue;
    prune(session);
    closeIdleTabs(session);
    if (controlStates.get(session.key) === 'user') continue;
    if (now - session.lastUsed > SESSION_IDLE_MS) void closeIdleSession(session);
  }
}, Math.min(60_000, Math.max(10_000, Math.floor(TAB_IDLE_MS / 3)))).unref();
