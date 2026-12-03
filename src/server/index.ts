import fs from 'node:fs';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import {
  PORT,
  PROVIDER_PRESETS,
  PUBLIC_ORIGIN,
  ROOT,
  WEB_DIST,
  getGlobalSettings,
  getPreset,
  getSettings,
  updateGlobalSettings,
  providerApiKeys,
  publicSettings,
  settingsForProvider,
  updateSettings,
  type ApiKeyEntry,
  type ApprovalMode,
  type Settings,
} from './config.js';
import {
  FREE_AGENT_ID,
  blockManagedProviderKey,
  clearAdminAudit,
  getAdminAudit,
  getAdminPolicy,
  getManagedProvider,
  managedProviderAdminView,
  modelEnabled,
  providerEnabled,
  recordAdminAudit,
  resetManagedProviderKeys,
  updateAdminPolicy,
  updateManagedProvider,
  type ManagedProviderConfig,
  type ManagedProviderSource,
  type ModelPolicy,
  type UserQuota,
} from './adminStore.js';
import { hub } from './events.js';
import { currentProjectId, currentUserRole, currentUserId, runWithContext } from './context.js';
import {
  clearProjectUpstream,
  ensureProjectGateway,
  gatewayProxyMiddleware,
  projectGatewayInfo,
  registerProjectUpstream,
  setProjectGatewayVisibility,
  startProjectGateways,
  stopProjectGateway,
  stopUserGateways,
} from './gateways.js';
import {
  createProject,
  createUser,
  deleteProject,
  deleteUser,
  getProject,
  getUser,
  getUserByUsername,
  listProjects,
  listUsers,
  countAdmins,
  publicUser,
  readCookie,
  setActiveProject,
  setProjectPreviewMode,
  setUserPassword,
  setUserRole,
  signToken,
  userStorageBytes,
  userUsage,
  verifyPassword,
  verifyToken,
  type UserRecord,
} from './users.js';
import { addMemory, captureMemoryFromUser, listMemory, removeMemory } from './memory.js';
import {
  buildGmailOAuthUrl,
  clearGmailConnection,
  clearGmailOAuthConfig,
  exchangeGmailCode,
  getGmailAccessToken,
  getGmailConnection,
  getGmailOAuthConfig,
  saveGmailConnection,
  saveGmailOAuthConfig,
  verifyGmailToken,
} from './connections.js';
import { newId, appendMessage, createSession, deleteMessage, deleteSession, getSession, getSessionCopy, listSessionSummaries, listSessions, saveSession, updateMessage } from './store/sessions.js';
import type { ApprovalDecision, ChatTurn, MessageAttachment, Session, StoredMessage } from './types.js';
import { runAgent } from './agent/engine.js';
import { getModelMetadataList, recordModelList } from './model-metadata.js';
import { summarizeUsage } from './usage.js';
import { approvals } from './agent/approval.js';
import { questions } from './agent/questions.js';
import { createAdapter, getProvider } from './providers/index.js';
import { markKeyExhausted, resetKeyExhaustion } from './providers/key-state.js';
import { isCredentialError, isRateLimitError } from './providers/rate-limit.js';
import { buildTree, lexicalRoot, readTextFile, relativeDisplay, resolveSafe } from './tools/workspace.js';
import {
  createWorkspaceArchive,
  createWorkspaceDirectory,
  deleteWorkspacePath,
  extractWorkspaceArchive,
  renameWorkspacePath,
  uploadWorkspaceFiles,
} from './tools/workspaceOps.js';
import { previewInfo, resolvePreviewFile } from './preview.js';
import {
  createSkillArchive,
  deleteUserSkill,
  ensureDefaultSkills,
  importSkillFromUrl,
  installUserSkillArchive,
  installUserSkillFiles,
  listSkillInfos,
  readSkillDetail,
} from './tools/skills.js';
import { browserInput, browserQuickAction, closeBrowserSessions, closeBrowserTab, focusBrowserTab, openBrowserUrl, openOrFocusBrowserUrl, setBrowserTabLocked, subscribeBrowserPreview } from './tools/browser.js';
import { attachLiveVoiceServer, LIVE_API_KEY, LIVE_MODEL } from './live.js';

const app = express();
const allowedOrigins = new Set(
  [
    PUBLIC_ORIGIN,
    `http://localhost:${PORT}`,
    `http://127.0.0.1:${PORT}`,
    'http://localhost:5173',
    'http://127.0.0.1:5173',
    'http://localhost:5174',
    'http://127.0.0.1:5174',
  ].filter(Boolean),
);
app.use(cors({
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) callback(null, true);
    else callback(new Error('Origin not allowed'));
  },
  credentials: true,
}));
app.use((req, res, next) => {
  const origin = req.get('origin');
  if (origin && !allowedOrigins.has(origin)) {
    res.status(403).json({ error: 'Origin not allowed.' });
    return;
  }
  next();
});
app.use(express.json({ limit: '64mb' }));

const httpMethods = ['get', 'post', 'put', 'patch', 'delete'] as const;
for (const method of httpMethods) {
  const register = app[method].bind(app) as (path: string, ...handlers: unknown[]) => unknown;
  (app as unknown as Record<string, unknown>)[method] = (path: string, ...handlers: unknown[]) => register(
    path,
    ...handlers.map((handler) => {
      if (typeof handler !== 'function' || handler.constructor?.name !== 'AsyncFunction') return handler;
      const asyncHandler = handler as (req: Request, res: Response, next: NextFunction) => Promise<unknown>;
      return (req: Request, res: Response, next: NextFunction) => {
        Promise.resolve(asyncHandler(req, res, next)).catch(next);
      };
    }),
  );
}

function legacyTunnel(req: Request, res: Response): void {
  const userId = currentUserId();
  const projectId = currentProjectId();
  const info = userId && projectId ? projectGatewayInfo(userId, projectId) : undefined;
  const requested = Number(req.params.port);
  if (!info || !info.upstreamPort || requested !== info.upstreamPort) {
    res.status(410).json({ error: 'This tunnel is retired. Use the dedicated project port from /api/project/port.' });
    return;
  }
  const wildcard = String((req.params as Record<string, string>)[0] || '');
  const queryIndex = req.originalUrl.indexOf('?');
  const query = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
  res.redirect(308, `${info.url}${wildcard.replace(/^\/+/, '')}${query}`);
}

function tokenUser(req: Request): UserRecord | undefined {
  return verifyToken(readCookie(req.headers.cookie, 'aw_token'));
}

function setAuthCookie(res: Response, token: string): void {
  res.cookie('aw_token', token, {
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 30 * 24 * 3600_000,
    path: '/',
  });
}

type NumericQuotaKey = Exclude<keyof UserQuota, 'disabled'>;

function cleanQuotaNumber(value: unknown, max: number, min = 0): number | undefined {
  if (value === '' || value === null || value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isFinite(number)) return undefined;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function parseQuotaPatch(raw: unknown): UserQuota | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const candidate = raw as Record<string, unknown>;
  const patch: UserQuota = {};
  const numericFields: Array<[NumericQuotaKey, number, number]> = [
    ['maxProjects', 10_000, 0],
    ['maxSessions', 10_000, 0],
    ['maxTokensHour', 1_000_000_000, 0],
    ['maxTokens5h', 1_000_000_000, 0],
    ['maxTokensDay', 1_000_000_000, 0],
    ['maxTokensMonth', 1_000_000_000, 0],
    ['maxTokensCustom', 1_000_000_000, 0],
    ['customTokensHours', 8_760, 1],
  ];
  for (const [key, max, min] of numericFields) {
    if (!(key in candidate)) continue;
    const cleaned = cleanQuotaNumber(candidate[key], max, min);
    if (cleaned !== undefined) patch[key] = cleaned;
  }
  if (typeof candidate.disabled === 'boolean') patch.disabled = candidate.disabled;
  return Object.keys(patch).length ? patch : undefined;
}

const TOKEN_QUOTA_WINDOWS: Array<{ limitKey: NumericQuotaKey; hours: number; label: string }> = [
  { limitKey: 'maxTokensHour', hours: 1, label: 'hourly' },
  { limitKey: 'maxTokens5h', hours: 5, label: '5-hour' },
  { limitKey: 'maxTokensDay', hours: 24, label: 'daily' },
  { limitKey: 'maxTokensMonth', hours: 30 * 24, label: 'monthly' },
];

function userTokenUsageSince(userId: string, since: number): number {
  let total = 0;
  for (const project of listProjects(userId)) {
    const sessions = runWithContext({ userId, projectId: project.id, role: 'user' }, () => listSessions());
    total += summarizeUsage(sessions.flatMap((session) => session.messages.filter(
      (message) => message.role === 'assistant' && (message.createdAt || 0) >= since,
    ))).totalTokens;
  }
  return total;
}

function tokenQuotaViolation(userId: string): string | null {
  const quota = getAdminPolicy().quotas[userId];
  if (!quota) return null;
  const now = Date.now();
  const windows = [...TOKEN_QUOTA_WINDOWS];
  if (typeof quota.maxTokensCustom === 'number' && typeof quota.customTokensHours === 'number') {
    windows.push({
      limitKey: 'maxTokensCustom',
      hours: quota.customTokensHours,
      label: `${quota.customTokensHours}-hour custom`,
    });
  }
  for (const window of windows) {
    const limit = quota[window.limitKey];
    if (typeof limit !== 'number' || limit < 0) continue;
    const used = userTokenUsageSince(userId, now - window.hours * 3600_000);
    if (used >= limit) {
      return `Token quota reached (${window.label} limit: ${limit.toLocaleString()} tokens). Try again later or ask an administrator for a higher limit.`;
    }
  }
  return null;
}

app.post('/api/auth/register', (req, res) => {
  try {
    if (listUsers().length > 0) {
      res.status(403).json({ error: 'Registration is closed. Ask an administrator to create your account.' });
      return;
    }
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const { user } = createUser(username, password);
    setAuthCookie(res, signToken(user));
    res.status(201).json({ user: publicUser(user) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/auth/login', (req, res) => {
  const user = getUserByUsernameSafe(String(req.body?.username || ''));
  const password = String(req.body?.password || '');
  if (!user || !verifyPassword(user, password)) {
    res.status(401).json({ error: 'Invalid username or password.' });
    return;
  }
  setAuthCookie(res, signToken(user));
  res.json({ user: publicUser(user) });
});

function getUserByUsernameSafe(username: string): UserRecord | undefined {
  const normalized = username.trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 32);
  return getUserByUsername(normalized);
}

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie('aw_token', { path: '/' });
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const user = tokenUser(req);
  if (!user) {
    res.status(401).json({ error: 'Not signed in.' });
    return;
  }
  res.json({ user: publicUser(user) });
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, workspace: lexicalRoot(), uptime: process.uptime() });
});

function contextMiddleware(req: Request, res: Response, next: NextFunction): void {
  const user = tokenUser(req);
  if (!user) {
    res.status(401).json({ error: 'Please sign in.' });
    return;
  }
  if (getAdminPolicy().quotas[user.id]?.disabled) {
    res.status(403).json({ error: 'This account has been disabled by an administrator.' });
    return;
  }
  ensureDefaultSkills(user.id);
  const requestPath = String(req.originalUrl || req.path || '').split('?')[0];
  const pathProject = requestPath.match(/^\/(?:preview|tunnel)\/([0-9a-f-]{36})(?:\/|$)/i)?.[1];
  const headerProject = String(req.get('x-project-id') || '');
  if (pathProject && !getProject(user.id, pathProject)) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  const validHeaderProject = headerProject && getProject(user.id, headerProject) ? headerProject : '';
  const requested = pathProject || validHeaderProject || String(user.activeProjectId || '');
  const project = requested ? getProject(user.id, requested) : undefined;
  const projectId = project?.id || listProjects(user.id)[0]?.id;
  if (!projectId) {
    res.status(400).json({ error: 'No project is available for this account.' });
    return;
  }
  runWithContext({ userId: user.id, projectId, role: user.role }, () => next());
}

app.use(['/api', '/preview', '/tunnel', '/__gateway'], contextMiddleware);

app.get('/api/live/config', (_req, res) => {
  res.json({ available: Boolean(LIVE_API_KEY), model: LIVE_MODEL });
});

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = tokenUser(req);
  if (user?.role !== 'admin') {
    res.status(403).json({ error: 'Admin access required.' });
    return;
  }
  next();
}

const running = new Map<string, AbortController>();

function actorId(req: Request): string {
  return tokenUser(req)?.id || '';
}

function enforceQuota(userId: string, kind: 'project' | 'session'): void {
  const quota = getAdminPolicy().quotas[userId];
  if (!quota) return;
  if (quota.disabled) throw new Error('This account has been disabled by an administrator.');
  const usage = userUsage(userId);
  if (kind === 'project' && quota.maxProjects !== undefined && usage.projects >= quota.maxProjects) {
    throw new Error(`Project limit reached (${quota.maxProjects}). Ask an administrator for a higher quota.`);
  }
  if (kind === 'session' && quota.maxSessions !== undefined && usage.sessions >= quota.maxSessions) {
    throw new Error(`Conversation limit reached (${quota.maxSessions}). Ask an administrator for a higher quota.`);
  }
}

function configuredModel(settings: Settings, providerId: string): string {
  if (providerId === FREE_AGENT_ID) {
    const managed = getManagedProvider(FREE_AGENT_ID);
    const saved = settings.providers[FREE_AGENT_ID]?.model;
    return saved && managed?.models.includes(saved) ? saved : managed?.models[0] || '';
  }
  if (settings.providers[providerId]?.model) return settings.providers[providerId].model;
  return settings.customProviders.find((provider) => provider.id === providerId)?.model || '';
}

function knownProviderIds(settings: Settings): string[] {
  return [...PROVIDER_PRESETS.map((preset) => preset.id), FREE_AGENT_ID, ...settings.customProviders.map((provider) => provider.id)];
}

function ensureModelAllowed(settings: Settings): void {
  if (!providerEnabled(settings.activeProvider)) {
    throw new Error('This provider has been disabled by an administrator.');
  }
  const model = configuredModel(settings, settings.activeProvider);
  if (model && !modelEnabled(settings.activeProvider, model)) {
    throw new Error('This model has been hidden by an administrator.');
  }
}

function adminSettingsSummary(settings: Settings) {
  return {
    activeProvider: settings.activeProvider,
    workspaceRoot: settings.workspaceRoot,
    approvalMode: settings.approvalMode,
    maxSteps: settings.maxSteps,
    temperature: settings.temperature,
    reasoningBudget: settings.reasoningBudget,
    extraInstructions: settings.extraInstructions,
    providerCount: PROVIDER_PRESETS.length,
    customProviderCount: settings.customProviders.length,
  };
}

app.get('/api/projects', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  res.json({ projects: listProjects(user.id), activeProjectId: user.activeProjectId });
});

app.post('/api/projects', async (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  try {
    enforceQuota(user.id, 'project');
  } catch (error) {
    res.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const project = createProject(user.id, String(req.body?.name || ''));
  setActiveProject(user.id, project.id);
  const gateway = await ensureProjectGateway(user.id, project.id);
  res.status(201).json({ project, gateway });
});

app.post('/api/projects/:id/activate', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  if (!getProject(user.id, req.params.id)) {
    res.status(404).json({ error: 'Project not found.' });
    return;
  }
  setActiveProject(user.id, req.params.id);
  res.json({ ok: true, activeProjectId: req.params.id });
});

app.delete('/api/projects/:id', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  if (listProjects(user.id).length <= 1) {
    res.status(400).json({ error: 'Keep at least one project.' });
    return;
  }
  const ok = deleteProject(user.id, req.params.id);
  if (ok) stopProjectGateway(req.params.id);
  res.json({ ok });
});

app.get('/api/account', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  res.json({ user: publicUser(user), usage: userUsage(user.id), memory: listMemory() });
});

app.get('/api/connections/gmail', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  res.json(getGmailConnection(user.id));
});

app.post('/api/connections/gmail', async (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  const status = await saveGmailConnection(user.id, {
    accessToken: String(req.body?.accessToken || ''),
    scopes: String(req.body?.scopes || ''),
  });
  if (!status) return void res.status(400).json({ error: 'The Gmail access token was rejected or has expired.' });
  res.json(status);
});

app.delete('/api/connections/gmail', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  clearGmailConnection(user.id);
  res.json({ ok: true });
});

app.post('/api/connections/gmail/test', async (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  const accessToken = getGmailAccessToken(user.id);
  if (!accessToken) return void res.status(400).json({ error: 'Gmail is not connected for this account.' });
  const profile = await verifyGmailToken(accessToken);
  if (!profile) return void res.status(401).json({ error: 'The saved Gmail access token is no longer valid.' });
  res.json({ ok: true, email: profile.email });
});

app.get('/api/connections/gmail/oauth-config', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  res.json(getGmailOAuthConfig(user.id, user.role === 'admin'));
});

app.put('/api/connections/gmail/oauth-config', requireAdmin, (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  const config = saveGmailOAuthConfig(user.id, {
    clientId: String(req.body?.clientId || ''),
    clientSecret: String(req.body?.clientSecret || ''),
  });
  if (!config) return void res.status(400).json({ error: 'Enter a valid Google OAuth Client ID.' });
  recordAdminAudit(actorId(req), 'gmail.oauth-config.save');
  res.json(config);
});

app.delete('/api/connections/gmail/oauth-config', requireAdmin, (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  clearGmailOAuthConfig(user.id);
  recordAdminAudit(actorId(req), 'gmail.oauth-config.clear');
  res.json({ ok: true });
});

app.post('/api/connections/gmail/oauth-url', (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  const result = buildGmailOAuthUrl(user.id, {
    state: String(req.body?.state || ''),
    codeChallenge: String(req.body?.codeChallenge || ''),
  });
  if (!result) return void res.status(400).json({ error: 'Admin must configure Gmail OAuth first.' });
  res.json(result);
});

app.post('/api/connections/gmail/oauth-token', async (req, res) => {
  const user = tokenUser(req);
  if (!user) return;
  const exchanged = await exchangeGmailCode(user.id, {
    code: String(req.body?.code || ''),
    codeVerifier: String(req.body?.codeVerifier || ''),
  });
  if (!exchanged) return void res.status(400).json({ error: 'Google rejected the authorization code.' });
  const status = await saveGmailConnection(user.id, {
    accessToken: exchanged.accessToken,
    scopes: exchanged.scope,
  });
  if (!status) return void res.status(400).json({ error: 'The Gmail access token was rejected or has expired.' });
  res.json(status);
});

app.get('/api/memory', (_req, res) => {
  res.json({ notes: listMemory() });
});

app.post('/api/memory', (req, res) => {
  const kind = req.body?.kind;
  const note = addMemory(kind === 'lesson' || kind === 'project' ? kind : 'preference', String(req.body?.text || ''));
  if (!note) {
    res.status(400).json({ error: 'Enter a short fact without secrets.' });
    return;
  }
  res.status(201).json({ note });
});

app.delete('/api/memory/:id', (req, res) => {
  res.json({ ok: removeMemory(req.params.id) });
});

app.get('/api/admin/overview', requireAdmin, (_req, res) => {
  const users = listUsers().map((user) => ({
    ...user,
    usage: { ...userUsage(user.id), tokens: userTokenUsageSince(user.id, 0) },
    storageBytes: userStorageBytes(user.id),
  }));
  const settings = getGlobalSettings();
  res.json({
    users,
    policy: getAdminPolicy(),
    settings: adminSettingsSummary(settings),
    runs: { count: running.size, active: [...running.keys()] },
    totals: {
      users: users.length,
      admins: users.filter((user) => user.role === 'admin').length,
      projects: users.reduce((sum, user) => sum + user.usage.projects, 0),
      sessions: users.reduce((sum, user) => sum + user.usage.sessions, 0),
      tokens: users.reduce((sum, user) => sum + user.usage.tokens, 0),
      storageBytes: users.reduce((sum, user) => sum + user.storageBytes, 0),
    },
    uptime: process.uptime(),
    auditCount: getAdminAudit().length,
  });
});

app.get('/api/admin/audit', requireAdmin, (_req, res) => {
  res.json({ entries: getAdminAudit() });
});

app.delete('/api/admin/audit', requireAdmin, (_req, res) => {
  clearAdminAudit();
  res.json({ ok: true });
});

app.get('/api/admin/free-agent', requireAdmin, (_req, res) => {
  res.json({ provider: managedProviderAdminView(FREE_AGENT_ID) });
});

app.put('/api/admin/free-agent', requireAdmin, (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const patch: Partial<ManagedProviderConfig> = {};
  if (typeof body.enabled === 'boolean') patch.enabled = body.enabled;
  if (typeof body.visible === 'boolean') patch.visible = body.visible;
  if (typeof body.label === 'string') patch.label = body.label;
  if (typeof body.baseUrl === 'string') patch.baseUrl = body.baseUrl;
  if (Array.isArray(body.models)) patch.models = body.models as unknown as string[];
  if (Array.isArray(body.apiKeys)) patch.apiKeys = body.apiKeys as unknown as ManagedProviderConfig['apiKeys'];
  if (Array.isArray(body.sources)) patch.sources = body.sources as unknown as ManagedProviderSource[];
  if ('durationDays' in body) patch.durationDays = Number(body.durationDays);
  if ('expiresAt' in body) patch.expiresAt = body.expiresAt as ManagedProviderConfig['expiresAt'];
  const updated = updateManagedProvider(FREE_AGENT_ID, patch);
  if (!updated) {
    res.status(404).json({ error: 'Managed provider not found.' });
    return;
  }
  recordAdminAudit(currentUserId() || '', 'Updated Free Agent provider', {
    enabled: updated.enabled,
    visible: updated.visible,
    models: updated.models.length,
    sources: updated.sources.length,
    keys: updated.sources.reduce((total, source) => total + source.apiKeys.filter((entry) => entry.key).length, 0),
    expiresAt: updated.expiresAt,
  });
  res.json({ ok: true, provider: managedProviderAdminView(FREE_AGENT_ID) });
});

app.post('/api/admin/free-agent/test', requireAdmin, async (_req, res) => {
  const provider = getManagedProvider(FREE_AGENT_ID);
  if (!provider) {
    res.status(404).json({ error: 'Managed provider not found.' });
    return;
  }
  const results: Array<{ id: string; label: string; ok: boolean; blocked: boolean; error?: string }> = [];
  for (const source of provider.sources.filter((entry) => entry.enabled !== false && entry.baseUrl && entry.models.length)) {
    const model = source.models[0] || '';
    for (const key of source.apiKeys.filter((entry) => entry.key && !entry.blocked)) {
      const id = `${source.id}:${key.id}`;
      const label = source.apiKeys.length === 1 ? source.label : `${source.label} · ${key.label}`;
      try {
        const adapter = createAdapter(FREE_AGENT_ID, {
          apiKey: key.key,
          baseUrl: source.baseUrl,
          model,
          enableThinking: false,
          retryRateLimits: false,
        });
        const result = await adapter.chat(
          [{ role: 'user', content: 'Reply with exactly: OK' }],
          [],
          { signal: AbortSignal.timeout(25_000), temperature: 0, thinking: false, reasoningBudget: 0 },
          () => undefined,
        );
        results.push({ id, label, ok: true, blocked: false, error: result.text.slice(0, 80) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const blocked = isRateLimitError(error) || isCredentialError(error);
        if (blocked) {
          markKeyExhausted(FREE_AGENT_ID, id);
          blockManagedProviderKey(FREE_AGENT_ID, id);
        }
        results.push({ id, label, ok: false, blocked, error: message.slice(0, 300) });
      }
    }
  }
  recordAdminAudit(currentUserId() || '', 'Tested Free Agent keys', { tested: results.length, ok: results.filter((entry) => entry.ok).length });
  res.json({ ok: results.some((entry) => entry.ok), results, provider: managedProviderAdminView(FREE_AGENT_ID) });
});

app.post('/api/admin/free-agent/reset-keys', requireAdmin, (_req, res) => {
  resetManagedProviderKeys(FREE_AGENT_ID);
  recordAdminAudit(currentUserId() || '', 'Reset Free Agent blocked keys');
  res.json({ ok: true, provider: managedProviderAdminView(FREE_AGENT_ID) });
});

app.post('/api/admin/users', requireAdmin, (req, res) => {
  try {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const role = req.body?.role === 'admin' ? 'admin' : 'user';
    const { user } = createUser(username, password);
    if (role === 'admin' && !setUserRole(user.id, role)) {
      res.status(400).json({ error: 'Unable to set the requested role.' });
      return;
    }
    recordAdminAudit(actorId(req), 'user.create', { username: user.username, role });
    res.status(201).json({ ok: true, user: publicUser(user) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/admin/users', requireAdmin, (_req, res) => {
  res.json({
    users: listUsers().map((user) => ({
      ...user,
      usage: userUsage(user.id),
      storageBytes: userStorageBytes(user.id),
    })),
  });
});

app.patch('/api/admin/users/:id', requireAdmin, (req, res) => {
  const role = req.body?.role;
  if (role !== 'admin' && role !== 'user') {
    res.status(400).json({ error: 'Role must be admin or user.' });
    return;
  }
  const target = getUser(req.params.id);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  const actor = actorId(req);
  if (actor === target.id && role !== 'admin') {
    res.status(400).json({ error: 'You cannot demote your own admin account.' });
    return;
  }
  if (target.role === 'admin' && role === 'user' && countAdmins() <= 1) {
    res.status(400).json({ error: 'At least one administrator must remain.' });
    return;
  }
  const quotaPatch = parseQuotaPatch(req.body?.quota);
  if (actor === target.id && quotaPatch?.disabled === true) {
    res.status(400).json({ error: 'You cannot disable your own admin account.' });
    return;
  }
  if (target.role !== role && !setUserRole(target.id, role)) {
    res.status(400).json({ error: 'Unable to update this role.' });
    return;
  }
  if (quotaPatch) {
    const quotas = { ...getAdminPolicy().quotas };
    const nextQuota = { ...quotas[target.id], ...quotaPatch };
    for (const key of Object.keys(nextQuota) as Array<keyof UserQuota>) {
      if (nextQuota[key] === undefined) delete nextQuota[key];
    }
    if (Object.keys(nextQuota).length) quotas[target.id] = nextQuota;
    else delete quotas[target.id];
    updateAdminPolicy({ quotas });
  }
  recordAdminAudit(actor, 'user.role', { username: target.username, role, quota: quotaPatch });
  res.json({ ok: true });
});

app.put('/api/admin/users/:id/password', requireAdmin, (req, res) => {
  const password = String(req.body?.password || '');
  const target = getUser(req.params.id);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (password.length < 8) {
    res.status(400).json({ error: 'Password must be at least 8 characters.' });
    return;
  }
  if (!setUserPassword(target.id, password)) {
    res.status(400).json({ error: 'Unable to update this password.' });
    return;
  }
  recordAdminAudit(actorId(req), 'user.password', { username: target.username });
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const user = tokenUser(req);
  if (user?.id === req.params.id) {
    res.status(400).json({ error: 'You cannot delete your own admin account.' });
    return;
  }
  const target = getUser(req.params.id);
  if (!target) {
    res.status(404).json({ error: 'User not found.' });
    return;
  }
  if (target.role === 'admin' && countAdmins() <= 1) {
    res.status(400).json({ error: 'At least one administrator must remain.' });
    return;
  }
  const ok = deleteUser(req.params.id);
  if (ok) {
    stopUserGateways(req.params.id);
    recordAdminAudit(actorId(req), 'user.delete', { username: target.username });
  }
  res.json({ ok });
});

app.put('/api/admin/models/policy', requireAdmin, (req, res) => {
  const policy = updateAdminPolicy((req.body || {}) as Partial<ModelPolicy>);
  recordAdminAudit(actorId(req), 'models.policy', {
    pinnedModels: policy.pinnedModels.length,
    hiddenModels: policy.hiddenModels.length,
    disabledProviders: policy.disabledProviders.length,
    quotas: Object.keys(policy.quotas).length,
  });
  res.json({ policy });
});

app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const next = getGlobalSettings();
  const knownIds = knownProviderIds(next);
  if (typeof body.activeProvider === 'string' && knownIds.includes(body.activeProvider)) {
    if (!providerEnabled(body.activeProvider)) {
      res.status(400).json({ error: 'This provider has been disabled in the model policy.' });
      return;
    }
    next.activeProvider = body.activeProvider;
  }
  if (typeof body.workspaceRoot === 'string' && body.workspaceRoot.trim()) {
    next.workspaceRoot = path.resolve(body.workspaceRoot.trim());
  }
  if (body.approvalMode === 'always' || body.approvalMode === 'auto' || body.approvalMode === 'readonly') {
    next.approvalMode = body.approvalMode as ApprovalMode;
  }
  if (typeof body.maxSteps === 'number' && Number.isFinite(body.maxSteps)) {
    next.maxSteps = Math.max(1, Math.min(100, Math.round(body.maxSteps)));
  }
  if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
    next.temperature = Math.max(0, Math.min(2, body.temperature));
  }
  if (typeof body.reasoningBudget === 'number' && Number.isFinite(body.reasoningBudget)) {
    next.reasoningBudget = Math.max(0, Math.min(32_000, Math.round(body.reasoningBudget)));
  }
  if (typeof body.extraInstructions === 'string') next.extraInstructions = body.extraInstructions.slice(0, 8000);
  try {
    ensureModelAllowed(next);
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const saved = updateGlobalSettings(next);
  recordAdminAudit(actorId(req), 'settings.global', adminSettingsSummary(saved));
  res.json({ ok: true, settings: adminSettingsSummary(saved) });
});

function parseApiKeys(value: unknown, previous: ApiKeyEntry[], providerId: string): ApiKeyEntry[] {
  if (!Array.isArray(value)) return previous;
  const seen = new Set<string>();
  return value.slice(0, 12).flatMap((item, index): ApiKeyEntry[] => {
    if (!item || typeof item !== 'object') return [];
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === 'string' && /^[a-z0-9_-]+$/i.test(raw.id) && !seen.has(raw.id)
      ? raw.id
      : `key-${index + 1}`;
    seen.add(id);
    const incoming = typeof raw.key === 'string' ? raw.key.trim() : '';
    const old = previous.find((entry) => entry.id === id);
    if (incoming.includes('•')) return old ? [{ id, label: String(raw.label || old.label).slice(0, 40), key: old.key }] : [];
    if (!incoming) return [];
    if (old && old.key !== incoming) resetKeyExhaustion(providerId, id);
    return [{ id, label: String(raw.label || `Key ${index + 1}`).slice(0, 40), key: incoming.slice(0, 1000) }];
  });
}

app.get('/api/settings', (_req, res) => {
  res.json(publicSettings());
});

function skillRouteError(res: Response, error: unknown): void {
  res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
}

app.get('/api/skills', (_req, res) => {
  try {
    res.json({ skills: listSkillInfos(currentUserId(), currentUserRole()) });
  } catch (error) {
    skillRouteError(res, error);
  }
});

app.post('/api/skills', (req, res) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    res.json(installUserSkillFiles(currentUserId() || '', body.name, body.files));
  } catch (error) {
    skillRouteError(res, error);
  }
});

app.post('/api/skills/archive', async (req, res) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    res.json(await installUserSkillArchive(currentUserId() || '', String(body.archive || ''), body.name));
  } catch (error) {
    skillRouteError(res, error);
  }
});

app.post('/api/skills/import-url', async (req, res) => {
  try {
    const body = (req.body || {}) as Record<string, unknown>;
    res.json(await importSkillFromUrl(currentUserId() || '', String(body.url || '').trim(), body.name));
  } catch (error) {
    skillRouteError(res, error);
  }
});

app.get('/api/skills/:name/download', async (req, res) => {
  let archive = '';
  try {
    archive = await createSkillArchive(currentUserId() || '', req.params.name);
    res.download(archive, `${req.params.name}.zip`, (error) => {
      if (archive) fs.rmSync(archive, { force: true });
      if (error && !res.headersSent) skillRouteError(res, error);
    });
  } catch (error) {
    if (archive) fs.rmSync(archive, { force: true });
    skillRouteError(res, error);
  }
});

app.get('/api/skills/:name', (req, res) => {
  try {
    res.json({ skill: readSkillDetail(req.params.name, currentUserId(), currentUserRole()) });
  } catch (error) {
    skillRouteError(res, error);
  }
});

app.delete('/api/skills/:name', (req, res) => {
  try {
    res.json(deleteUserSkill(currentUserId() || '', req.params.name));
  } catch (error) {
    skillRouteError(res, error);
  }
});

app.put('/api/settings', (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const current = getSettings();
  const canManageProviders = currentUserRole() === 'admin';
  const next: Settings = {
    ...current,
    providers: Object.fromEntries(Object.entries(current.providers).map(([id, value]) => [id, { ...value }])),
  };

  const incomingCustom = canManageProviders && Array.isArray(body.customProviders)
    ? (body.customProviders as Array<Record<string, unknown>>).slice(0, 20)
    : [];
  next.customProviders = canManageProviders
    ? incomingCustom
      .filter((item) => typeof item.id === 'string' && /^[a-z0-9-]+$/.test(item.id))
      .map((item) => {
        const id = String(item.id);
        const previous = current.customProviders.find((p) => p.id === id);
        const apiKeys = parseApiKeys(item.apiKeys, previous?.apiKeys || [], id);
        return {
          id,
          name: String(item.name || 'Custom').slice(0, 60),
          protocol: item.protocol === 'anthropic' || item.protocol === 'gemini' ? item.protocol : 'openai',
          baseUrl: String(item.baseUrl || '').slice(0, 500),
          apiKey: apiKeys[0]?.key || (typeof item.apiKey === 'string' && item.apiKey && !item.apiKey.includes('•')
            ? item.apiKey.trim().slice(0, 500)
            : previous?.apiKey || ''),
          apiKeys,
          model: String(item.model || '').slice(0, 200),
        };
      })
    : current.customProviders.map((provider) => ({ ...provider }));
  const knownIds = knownProviderIds(next);
  if (canManageProviders && typeof body.activeProvider === 'string' && knownIds.includes(body.activeProvider)) {
    if (!providerEnabled(body.activeProvider)) {
      res.status(400).json({ error: 'This provider has been disabled by an administrator.' });
      return;
    }
    next.activeProvider = body.activeProvider;
  }
  if (typeof body.workspaceRoot === 'string' && body.workspaceRoot.trim()) {
    next.workspaceRoot = path.resolve(body.workspaceRoot.trim());
  }
  if (body.approvalMode === 'always' || body.approvalMode === 'auto' || body.approvalMode === 'readonly') {
    next.approvalMode = body.approvalMode as ApprovalMode;
  }
  if (typeof body.maxSteps === 'number' && Number.isFinite(body.maxSteps)) {
    next.maxSteps = Math.max(1, Math.min(100, Math.round(body.maxSteps)));
  }
  if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
    next.temperature = Math.max(0, Math.min(2, body.temperature));
  }
  if (typeof body.reasoningBudget === 'number' && Number.isFinite(body.reasoningBudget)) {
    next.reasoningBudget = Math.max(0, Math.min(32_000, Math.round(body.reasoningBudget)));
  }
  if (typeof body.extraInstructions === 'string') next.extraInstructions = body.extraInstructions.slice(0, 8000);

  const incoming = canManageProviders ? (body.providers || {}) as Record<string, Record<string, unknown>> : {};
  for (const preset of PROVIDER_PRESETS) {
    const patch = incoming[preset.id];
    if (!patch) continue;
    const previous = current.providers[preset.id];
    const apiKeys = parseApiKeys(patch.apiKeys, previous.apiKeys || [], preset.id);
    const apiKey = apiKeys[0]?.key || (typeof patch.apiKey === 'string' && patch.apiKey && !patch.apiKey.includes('•')
      ? patch.apiKey.trim()
      : previous.apiKey);
    next.providers[preset.id] = {
      apiKey,
      apiKeys,
      baseUrl: typeof patch.baseUrl === 'string' && patch.baseUrl.trim() ? patch.baseUrl.trim() : previous.baseUrl,
      model: typeof patch.model === 'string' && patch.model.trim() ? patch.model.trim() : previous.model,
      enableThinking: typeof patch.enableThinking === 'boolean' ? patch.enableThinking : previous.enableThinking,
    };
  }
  const freeAgentPatch = (body.providers as Record<string, Record<string, unknown>> | undefined)?.[FREE_AGENT_ID];
  if (freeAgentPatch && typeof freeAgentPatch.model === 'string' && freeAgentPatch.model.trim()) {
    const freeAgentModel = freeAgentPatch.model.trim().slice(0, 200);
    if (modelEnabled(FREE_AGENT_ID, freeAgentModel)) {
      next.providers[FREE_AGENT_ID] = {
        apiKey: '',
        apiKeys: [],
        baseUrl: '',
        model: freeAgentModel,
        enableThinking: false,
      };
    }
  }

  if (canManageProviders) {
    try {
      ensureModelAllowed(next);
    } catch (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
  updateSettings(next);
  res.json(publicSettings());
});

app.put('/api/settings/active', (req, res) => {
  try {
    const current = getSettings();
    const next: Settings = {
      ...current,
      providers: Object.fromEntries(Object.entries(current.providers).map(([id, value]) => [id, { ...value }])),
      customProviders: current.customProviders.map((provider) => ({ ...provider })),
    };
    const knownIds = knownProviderIds(next);
    const requested = typeof req.body?.activeProvider === 'string' ? req.body.activeProvider : next.activeProvider;
    if (!knownIds.includes(requested)) throw new Error('Unknown provider.');
    if (!providerEnabled(requested)) throw new Error('This provider has been disabled by an administrator.');
    next.activeProvider = requested;
    const model = typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 200) : '';
    if (model && requested === FREE_AGENT_ID) {
      if (modelEnabled(FREE_AGENT_ID, model)) {
        next.providers[FREE_AGENT_ID] = { apiKey: '', apiKeys: [], baseUrl: '', model, enableThinking: false };
      }
    } else if (model) {
      if (next.providers[requested]) next.providers[requested] = { ...next.providers[requested], model };
      else next.customProviders = next.customProviders.map((provider) => provider.id === requested ? { ...provider, model } : provider);
    }
    ensureModelAllowed(next);
    updateSettings(next);
    res.json(publicSettings());
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/settings/test', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const current = getSettings();
  const id = typeof body.provider === 'string' ? body.provider : current.activeProvider;
  if (!providerEnabled(id)) {
    res.status(400).json({ ok: false, error: 'This provider has been disabled by an administrator.' });
    return;
  }
  const preset = getPreset(id);
  const defaultSettings = settingsForProvider(preset.id);
  const requestedModel = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 200) : defaultSettings.model;
  const stored = settingsForProvider(preset.id, requestedModel);
  const canManageProviders = currentUserRole() === 'admin' && preset.id !== FREE_AGENT_ID;
  const apiKey = canManageProviders && typeof body.apiKey === 'string' && body.apiKey && !body.apiKey.includes('•') ? body.apiKey : stored.apiKey;
  const model = requestedModel;
  const baseUrl = canManageProviders && typeof body.baseUrl === 'string' && body.baseUrl ? body.baseUrl : stored.baseUrl;

  if (!apiKey && (preset.protocol !== 'openai' || preset.id === FREE_AGENT_ID)) {
    res.status(400).json({ ok: false, error: 'Add an API key for this provider first.' });
    return;
  }
  if (!modelEnabled(preset.id, model)) {
    res.status(400).json({ ok: false, error: 'This model has been hidden by an administrator.' });
    return;
  }

  try {
    const adapter = createAdapter(preset.id, { apiKey, model, baseUrl, enableThinking: false });
    const result = await adapter.chat(
      [{ role: 'user', content: 'Reply with exactly: OK' }],
      [],
      { signal: AbortSignal.timeout(25_000), temperature: 0, thinking: false, reasoningBudget: 0 },
      () => undefined,
    );
    res.json({ ok: true, reply: result.text.slice(0, 200) || '(empty reply)', model });
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

const GENERIC_SUGGESTION_LABELS = new Set([
  'suggestion', 'suggestions', 'next step', 'next steps', 'quick start', 'quick starts',
  'option', 'options', 'idea', 'ideas', 'task', 'tasks', 'action', 'actions', 'more',
]);

function normalizeSuggestionText(raw: string, maxLength: number): string {
  return raw
    .replace(/^[\s"'#*`\-\d.)\]]+/, '')
    .replace(/[.!?…]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength);
}

function parseSuggestions(text: string): Array<{ label: string; text: string }> {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let value: unknown;
  try {
    value = JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return [];
    try {
      value = JSON.parse(match[0]);
    } catch {
      return [];
    }
  }
  const rows = Array.isArray(value) ? value : (value as { suggestions?: unknown } | null)?.suggestions;
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const suggestions: Array<{ label: string; text: string }> = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const rawLabel = (row as { label?: unknown }).label;
    const rawText = (row as { text?: unknown }).text;
    if (typeof rawLabel !== 'string' || typeof rawText !== 'string') continue;
    const label = normalizeSuggestionText(rawLabel, 28);
    const suggestion = normalizeSuggestionText(rawText, 120);
    const key = suggestion.toLowerCase();
    const weakText = /^(tell me more|explain more|continue|go on|more|summarize|summary|what next|help me|can you|could you)/.test(key);
    if (!label || !suggestion || weakText || GENERIC_SUGGESTION_LABELS.has(label.toLowerCase()) || seen.has(key)) continue;
    seen.add(key);
    suggestions.push({ label, text: suggestion });
    if (suggestions.length === 4) break;
  }
  return suggestions;
}

app.post('/api/suggestions', async (req, res) => {
  const body = (req.body || {}) as { mode?: unknown; messages?: unknown; summary?: unknown };
  const mode = body.mode === 'start' ? 'start' : 'next';
  try {
    ensureModelAllowed(getSettings());
  } catch {
    res.json({ suggestions: [] });
    return;
  }
  const rawMessages = Array.isArray(body.messages) ? body.messages.slice(-4) : [];
  const conversation = rawMessages
    .filter((item): item is { role: 'user' | 'assistant'; content: string } => (
      Boolean(item)
      && typeof item === 'object'
      && ((item as { role?: unknown }).role === 'user' || (item as { role?: unknown }).role === 'assistant')
      && typeof (item as { content?: unknown }).content === 'string'
    ))
    .map((item) => `${item.role}: ${item.content.slice(0, 240)}`)
    .join('\n');
  const summary = typeof body.summary === 'string' ? body.summary.slice(0, 240) : '';
  const system = [
    'You design high-quality next actions for a coding agent workspace.',
    'Return JSON only: {"suggestions":[{"label":"...","text":"..."}]}. Max 4 items.',
    'Each label must be 1-3 concrete words in title case. Never use generic labels such as Suggestion, Next step, More, Task or Option.',
    'Each text must be one specific 4-12 word instruction that starts with a strong action verb and names the exact file, feature, check, or change from the conversation.',
    'Ground every suggestion in the provided context. Refer to concrete work, not vague advice.',
    'Avoid Tell me more, Explain more, Continue, Summarize, What next, Help me, and generic pleasantries.',
    'Do not repeat a completed action. If no concrete next action exists, return an empty array. No markdown.',
  ].join(' ');
  const context = summary ? `Context: ${summary}\n` : '';
  const turns: ChatTurn[] = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: mode === 'start'
        ? `Give 4 starter tasks for this coding workspace: ${getSettings().workspaceRoot}. ${context}`.trim()
        : `Next steps grounded in the latest work. ${context}${conversation || '(none)'}`.trim(),
    },
  ];
  try {
    const result = await getProvider().chat(
      turns,
      [],
      { signal: AbortSignal.timeout(20_000), temperature: 0, thinking: false, reasoningBudget: 0 },
      () => undefined,
    );
    res.json({ suggestions: parseSuggestions(result.text) });
  } catch {
    res.json({ suggestions: [] });
  }
});

app.post('/api/settings/test-keys', async (req, res) => {
  if (currentUserRole() !== 'admin') {
    res.status(403).json({ ok: false, error: 'Administrator access required.' });
    return;
  }
  const body = (req.body || {}) as Record<string, unknown>;
  const id = typeof body.provider === 'string' ? body.provider : getSettings().activeProvider;
  if (!providerEnabled(id)) {
    res.status(400).json({ ok: false, error: 'This provider has been disabled by an administrator.' });
    return;
  }
  const preset = getPreset(id);
  const managed = preset.id === FREE_AGENT_ID;
  const defaultSettings = settingsForProvider(preset.id);
  const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 200) : defaultSettings.model;
  const stored = settingsForProvider(preset.id, model);
  const baseUrl = !managed && typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : stored.baseUrl;
  const keys = managed ? providerApiKeys(preset.id, model) : parseApiKeys(body.keys, providerApiKeys(preset.id, model), preset.id);
  const results: Array<{ id: string; label: string; ok: boolean; exhausted: boolean; error?: string }> = [];

  for (const entry of keys) {
    try {
      const adapter = createAdapter(preset.id, {
        ...stored,
        apiKey: entry.key,
        model,
        baseUrl,
        enableThinking: false,
        retryRateLimits: false,
      });
      const result = await adapter.chat(
        [{ role: 'user', content: 'Reply with exactly: OK' }],
        [],
        { signal: AbortSignal.timeout(25_000), temperature: 0, thinking: false, reasoningBudget: 0 },
        () => undefined,
      );
      results.push({ id: entry.id, label: entry.label, ok: true, exhausted: false, error: result.text.slice(0, 80) });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const exhausted = isRateLimitError(error) || isCredentialError(error);
      if (exhausted) {
        markKeyExhausted(preset.id, entry.id);
        if (managed) blockManagedProviderKey(preset.id, entry.id);
      }
      results.push({ id: entry.id, label: entry.label, ok: false, exhausted, error: message.slice(0, 300) });
    }
  }

  res.json({ ok: results.some((result) => result.ok), results, publicSettings: publicSettings() });
});

app.post('/api/settings/models', async (req, res) => {
  const body = (req.body || {}) as Record<string, unknown>;
  const id = typeof body.provider === 'string' ? body.provider : getSettings().activeProvider;
  if (!providerEnabled(id)) {
    res.status(400).json({ ok: false, error: 'This provider has been disabled by an administrator.' });
    return;
  }
  const preset = getPreset(id);
  if (preset.id === FREE_AGENT_ID) {
    const models = getManagedProvider(FREE_AGENT_ID)?.models || [];
    res.json({
      ok: true,
      models,
      details: getModelMetadataList(FREE_AGENT_ID).filter((model) => models.includes(model.id)).slice(0, 1000),
    });
    return;
  }
  if (preset.protocol !== 'openai') {
    res.status(400).json({ ok: false, error: 'Model discovery supports OpenAI-compatible /v1 endpoints only.' });
    return;
  }
  const stored = settingsForProvider(preset.id);
  const canManageProviders = currentUserRole() === 'admin';
  const apiKey = canManageProviders && typeof body.apiKey === 'string' && body.apiKey && !body.apiKey.includes('•') ? body.apiKey : stored.apiKey;
  const baseUrl = canManageProviders && typeof body.baseUrl === 'string' && body.baseUrl.trim() ? body.baseUrl.trim() : stored.baseUrl;
  let url: URL;
  try {
    url = new URL(`${baseUrl.replace(/\/+$/, '')}/models`);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('unsupported protocol');
  } catch {
    res.status(400).json({ ok: false, error: 'Enter a valid http(s) base URL such as https://api.example.com/v1' });
    return;
  }
  try {
    const response = await fetch(url, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Models request failed (${response.status})`);
    const data = await response.json() as { data?: unknown[] };
    const details = recordModelList(preset.id, data.data || []);
    const models = details.map((model) => model.id).sort().slice(0, 1000);
    res.json({ ok: true, models, details: getModelMetadataList(preset.id).slice(0, 1000) });
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/sessions', (req, res) => {
  const sessions = listSessions();
  const summaries = new Map(listSessionSummaries().map((summary) => [summary.id, summary]));
  const result = req.query.full === '1'
    ? sessions.map((session) => ({ ...session, usageSummary: summarizeUsage(session.messages) }))
    : sessions.map((session) => ({
      ...(summaries.get(session.id) || session),
      usageSummary: summarizeUsage(session.messages),
    }));
  res.json({ sessions: result });
});

app.post('/api/sessions', (req, res) => {
  const user = tokenUser(req);
  if (user) {
    try {
      enforceQuota(user.id, 'session');
    } catch (error) {
      res.status(403).json({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
  res.status(201).json({ session: createSession() });
});

app.get('/api/sessions/:id/messages', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 1));
  const before = typeof req.query.before === 'string' ? req.query.before : null;
  const beforeIndex = before ? session.messages.findIndex((message) => message.id === before) : -1;
  const end = beforeIndex >= 0 ? beforeIndex : session.messages.length;
  const start = Math.max(0, end - limit);
  res.json({
    messages: session.messages.slice(start, end).map((message) => structuredClone(message)),
    total: session.messages.length,
    hasOlder: start > 0,
    plan: structuredClone(session.plan),
    summary: session.summary,
    usageSummary: summarizeUsage(session.messages),
  });
});

app.get('/api/sessions/:id', (req, res) => {
  const session = getSessionCopy(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  res.json({ session: { ...session, usageSummary: summarizeUsage(session.messages) } });
});

app.delete('/api/sessions/:id', (req, res) => {
  res.json({ ok: deleteSession(req.params.id) });
});

app.patch('/api/sessions/:id/messages/:messageId', (req, res) => {
  const session = getSessionCopy(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  if (running.has(session.id)) {
    res.status(409).json({ error: 'Stop the active run before editing a message.' });
    return;
  }
  const rerun = req.body?.rerun === true;
  const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
  if (!content || content.length > 200_000) {
    res.status(400).json({ error: 'Message must be between 1 and 200000 characters.' });
    return;
  }
  const target = session.messages.find((item) => item.id === req.params.messageId);
  if (rerun && target && target.role !== 'user') {
    res.status(400).json({ error: 'Only user messages can be rerun.' });
    return;
  }
  if (rerun) {
    try {
      ensureModelAllowed(getSettings());
    } catch (error) {
      res.status(403).json({ error: error instanceof Error ? error.message : String(error) });
      return;
    }
  }
  const message = updateMessage(session.id, req.params.messageId, content, rerun);
  if (!message) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  if (rerun) {
    captureMemoryFromUser(content);
    const controller = new AbortController();
    running.set(session.id, controller);
    const rerunSession = getSessionCopy(session.id);
    if (!rerunSession) {
      running.delete(session.id);
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    void runAgent({
      session: rerunSession,
      signal: controller.signal,
      emit: (event) => hub.emit(event),
    }).finally(() => running.delete(session.id));
    res.status(202).json({ message, rerun: true });
    return;
  }
  res.json({ message });
});

app.delete('/api/sessions/:id/messages/:messageId', (req, res) => {
  const session = getSessionCopy(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found.' });
    return;
  }
  if (running.has(session.id)) {
    res.status(409).json({ error: 'Stop the active run before deleting a message.' });
    return;
  }
  const ok = deleteMessage(session.id, req.params.messageId);
  if (!ok) {
    res.status(404).json({ error: 'Message not found.' });
    return;
  }
  res.json({ ok: true });
});

function normalizeAttachments(value: unknown): MessageAttachment[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.slice(0, 50).filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((item) => ({
      name: String(item.name || path.basename(String(item.path || 'file'))).slice(0, 180),
      path: String(item.path || '').slice(0, 500),
      size: Math.max(0, Number(item.size) || 0),
      mime: String(item.mime || 'application/octet-stream').slice(0, 120),
    }))
    .filter((item) => Boolean(item.path));
}

app.get('/api/runs', (_req, res) => {
  res.json({ active: [...running.keys()] });
});

function queueResumeRun(session: Session, message: string): void {
  if (running.has(session.id)) return;
  const lastMessage = session.messages[session.messages.length - 1];
  if (lastMessage?.role === 'summary') {
    delete session.runState;
    session.updatedAt = Date.now();
    saveSession(session);
    return;
  }
  const controller = new AbortController();
  running.set(session.id, controller);
  hub.emit({ type: 'status', sessionId: session.id, phase: 'working', message });
  void runAgent({
    session,
    signal: controller.signal,
    emit: (event) => hub.emit(event),
  }).finally(() => running.delete(session.id));
}

function resumePendingRuns(): void {
  for (const user of listUsers()) {
    for (const project of listProjects(user.id)) {
      runWithContext({ userId: user.id, projectId: project.id }, () => {
        for (const item of listSessions()) {
          const session = getSessionCopy(item.id);
          if (!session?.runState || running.has(session.id)) continue;
          if (session.runState.status === 'retrying') {
            const retryAt = Number(session.runState.retryAt || 0);
            if (Number.isFinite(retryAt) && retryAt > Date.now()) continue;
            queueResumeRun(session, 'Resuming after a provider rate limit…');
          } else if (session.runState.status === 'active') {
            queueResumeRun(session, 'Previous run was interrupted — resuming automatically…');
          }
        }
      });
    }
  }
}

app.post('/api/sessions/:id/messages', (req, res) => {
  const session = getSessionCopy(req.params.id);
  if (!session) {
    res.status(404).json({ error: 'Session not found' });
    return;
  }
  if (running.has(session.id)) {
    res.status(409).json({ error: 'A run is already active for this conversation.' });
    return;
  }
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) {
    res.status(400).json({ error: 'Message cannot be empty.' });
    return;
  }
  try {
    ensureModelAllowed(getSettings());
  } catch (error) {
    res.status(403).json({ error: error instanceof Error ? error.message : String(error) });
    return;
  }
  const userId = currentUserId();
  const tokenQuotaError = userId ? tokenQuotaViolation(userId) : null;
  if (tokenQuotaError) {
    res.status(403).json({ error: tokenQuotaError });
    return;
  }
  captureMemoryFromUser(text);

  const attachments = normalizeAttachments(req.body?.attachments);
  const message: StoredMessage = {
    id: newId(),
    role: 'user',
    content: text,
    createdAt: Date.now(),
    ...(attachments?.length ? { attachments } : {}),
  };
  appendMessage(session.id, message);
  session.messages.push(message);
  if (session.title === 'New conversation') session.title = text.slice(0, 60);
  session.updatedAt = Date.now();

  const controller = new AbortController();
  running.set(session.id, controller);
  void runAgent({
    session,
    signal: controller.signal,
    emit: (event) => hub.emit(event),
  }).finally(() => {
    running.delete(session.id);
  });

  res.status(202).json({ messageId: message.id });
});

app.post('/api/sessions/:id/cancel', async (req, res) => {
  const controller = running.get(req.params.id);
  if (controller) controller.abort();
  approvals.cancelSession(req.params.id, currentUserId());
  questions.cancelSession(req.params.id, currentUserId());
  if (controller) {
    for (let attempt = 0; attempt < 50 && running.has(req.params.id); attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  res.json({ ok: Boolean(controller), active: running.has(req.params.id) });
});

app.post('/api/approvals/:id', (req, res) => {
  const decision = req.body?.decision as ApprovalDecision;
  if (decision !== 'approve' && decision !== 'reject' && decision !== 'approve_all') {
    res.status(400).json({ error: 'Invalid decision' });
    return;
  }
  res.json({ ok: approvals.resolve(req.params.id, decision, currentUserId()) });
});

app.post('/api/questions/:id', (req, res) => {
  const answers = req.body?.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
    res.status(400).json({ error: 'Invalid answers' });
    return;
  }
  res.json({ ok: questions.resolve(req.params.id, answers, currentUserId()) });
});

app.get('/api/events', (req, res) => {
  hub.add(res, currentUserId() || '');
  req.on('close', () => hub.remove(res));
});

app.get('/api/workspace/tree', (req, res) => {
  try {
    const target = typeof req.query.path === 'string' ? req.query.path : '.';
    const requested = typeof req.query.depth === 'string' ? Number(req.query.depth) : 8;
    const depth = Number.isFinite(requested) ? Math.max(1, Math.min(12, Math.floor(requested))) : 8;
    res.json({ root: lexicalRoot(), entries: buildTree(target || '.', depth) });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/workspace/file', (req, res) => {
  try {
    const target = resolveSafe(typeof req.query.path === 'string' ? req.query.path : '');
    const content = readTextFile(target);
    res.json({ path: target, content });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

const VIEWABLE_IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
};

app.get('/api/workspace/image', (req, res) => {
  try {
    const target = resolveSafe(typeof req.query.path === 'string' ? req.query.path : '');
    if (!fs.statSync(target).isFile()) throw new Error('Not a file.');
    const mime = VIEWABLE_IMAGE_TYPES[path.extname(target).toLowerCase()];
    if (!mime) throw new Error('This file type cannot be viewed as an image.');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Disposition', 'inline');
    res.type(mime);
    res.sendFile(target, { dotfiles: 'deny' }, (error) => {
      if (error && !res.headersSent) res.status(400).json({ error: error.message });
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/workspace/info', (_req, res) => {
  let writable = false;
  let exists = false;
  try {
    exists = fs.existsSync(lexicalRoot());
    fs.accessSync(lexicalRoot(), fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  res.json({ root: lexicalRoot(), exists, writable });
});

app.post('/api/workspace/upload', (req, res) => {
  try {
    const files = uploadWorkspaceFiles(req.body?.files, req.body?.destination);
    res.json({ ok: true, files });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/workspace/mkdir', (req, res) => {
  try {
    const created = createWorkspaceDirectory(req.body?.path);
    res.json({ ok: true, path: created });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/workspace/rename', (req, res) => {
  try {
    const renamed = renameWorkspacePath(req.body?.from, req.body?.to);
    res.json({ ok: true, ...renamed });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.delete('/api/workspace/file', (req, res) => {
  try {
    const target = resolveSafe(typeof req.query.path === 'string' ? req.query.path : '');
    const recursive = req.query.recursive === '1' || req.query.recursive === 'true';
    const deleted = deleteWorkspacePath(relativeDisplay(target), recursive);
    res.json({ ok: true, path: deleted });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/workspace/archive', async (req, res) => {
  try {
    const result = await createWorkspaceArchive(req.body?.source, req.body?.output);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/workspace/extract', async (req, res) => {
  try {
    const result = await extractWorkspaceArchive(req.body?.archive, req.body?.destination);
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/workspace/download', async (req, res) => {
  let temporary: string | null = null;
  try {
    const target = resolveSafe(typeof req.query.path === 'string' ? req.query.path : '');
    const stat = fs.statSync(target);
    let downloadPath = target;
    let downloadName = path.basename(target);
    if (stat.isDirectory()) {
      const stamp = Date.now().toString(36);
      const result = await createWorkspaceArchive(target, `.downloads/${downloadName}-${stamp}.zip`);
      downloadPath = resolveSafe(result.path);
      downloadName = `${downloadName}.zip`;
      temporary = downloadPath;
    }
    res.download(downloadPath, downloadName, (error) => {
      if (temporary) setTimeout(() => fs.rmSync(temporary!, { force: true }), 30_000);
      if (error && !res.headersSent) res.status(400).json({ error: error.message });
    });
  } catch (error) {
    if (temporary) setTimeout(() => fs.rmSync(temporary!, { force: true }), 30_000);
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/project/port', async (_req, res) => {
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) {
    res.status(401).json({ error: 'Please sign in.' });
    return;
  }
  try {
    res.json(await ensureProjectGateway(userId, projectId));
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/project/port', async (req, res) => {
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) {
    res.status(401).json({ error: 'Please sign in.' });
    return;
  }
  try {
    res.json(await registerProjectUpstream(userId, projectId, Number(req.body?.port)));
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.delete('/api/project/port', (_req, res) => {
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) {
    res.status(401).json({ error: 'Please sign in.' });
    return;
  }
  res.json({ ok: true, info: clearProjectUpstream(userId, projectId) });
});

app.put('/api/project/port/visibility', async (req, res) => {
  const userId = currentUserId();
  const projectId = currentProjectId();
  if (!userId || !projectId) {
    res.status(401).json({ error: 'Please sign in.' });
    return;
  }
  const visibility = req.body?.visibility;
  if (visibility !== 'private' && visibility !== 'public') {
    res.status(400).json({ error: 'Invalid gateway visibility.' });
    return;
  }
  try {
    const info = setProjectGatewayVisibility(userId, projectId, visibility) || await ensureProjectGateway(userId, projectId);
    res.json(info);
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/project/preview', (_req, res) => {
  const userId = currentUserId();
  const projectId = currentProjectId();
  const project = userId && projectId ? getProject(userId, projectId) : undefined;
  if (!project) {
    res.status(401).json({ error: 'Please sign in.' });
    return;
  }
  res.json({ mode: project.previewMode || 'auto' });
});

app.put('/api/project/preview', (req, res) => {
  const userId = currentUserId();
  const projectId = currentProjectId();
  const mode = req.body?.mode;
  if (mode !== 'auto' && mode !== 'always' && mode !== 'never') {
    res.status(400).json({ error: 'Invalid preview mode.' });
    return;
  }
  const project = userId && projectId ? setProjectPreviewMode(userId, projectId, mode) : undefined;
  if (!project) {
    res.status(401).json({ error: 'Please sign in.' });
    return;
  }
  res.json({ mode: project.previewMode || 'auto' });
});

app.get('/api/browser/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write(': connected\n\n');
  const heartbeat = setInterval(() => res.write(': ping\n\n'), 15_000);
  const unsubscribe = subscribeBrowserPreview((frame) => {
    res.write(`data: ${JSON.stringify(frame)}\n\n`);
  });
  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

app.post('/api/browser/input', async (req, res) => {
  try {
    await browserInput(req.body || {});
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/browser/focus', async (req, res) => {
  try {
    await focusBrowserTab(String(req.body?.tabId || ''));
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/browser/lock', async (req, res) => {
  try {
    await setBrowserTabLocked(String(req.body?.tabId || ''), req.body?.locked !== false);
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/browser/close', async (req, res) => {
  try {
    await closeBrowserTab(String(req.body?.tabId || ''));
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/browser/open-url', async (req, res) => {
  try {
    await openBrowserUrl(String(req.body?.url || ''));
    res.json({ ok: true });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/browser/open-or-focus', async (req, res) => {
  try {
    const result = await openOrFocusBrowserUrl(String(req.body?.url || ''), String(req.body?.matchHost || ''));
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/browser/connect-telegram', async (_req, res) => {
  try {
    const result = await openOrFocusBrowserUrl('https://web.telegram.org/k/', 'web.telegram.org');
    res.json({ ok: true, ...result });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.post('/api/browser/action', async (req, res) => {
  try {
    const result = await browserQuickAction(String(req.body?.action || ''), String(req.body?.value || ''));
    res.json({ ok: true, action: String(req.body?.action || ''), log: result.log });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.get('/api/preview', (_req, res) => {
  res.json(previewInfo());
});

app.get('/preview/*', (req, res) => {
  try {
    const wildcard = String((req.params as Record<string, string>)[0] || '');
    let relative = decodeURIComponent(wildcard).replace(/^\/+/, '') || 'index.html';
    const scoped = relative.match(/^([0-9a-f-]{36})\/(.*)$/i);
    if (scoped) relative = scoped[2] || 'index.html';
    const target = resolvePreviewFile(relative);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(target, { dotfiles: 'deny' }, (error) => {
      if (error && !res.headersSent) res.status(404).json({ error: 'Preview file not found.' });
    });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : String(error) });
  }
});

app.all('/tunnel/:projectId/:port', (req, res) => legacyTunnel(req, res));
app.all('/tunnel/:projectId/:port/*', (req, res) => legacyTunnel(req, res));

app.use('/api', (req, res) => {
  const route = `${req.method} ${req.originalUrl.split('?')[0]}`;
  console.warn(`[api-404] ${route}`);
  res.status(404).json({ error: `Unknown API route: ${route}` });
});

app.use('/__gateway/:port', gatewayProxyMiddleware);

if (fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
  app.use(express.static(WEB_DIST, {
    setHeaders(res, filePath) {
      if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  app.get('*', (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(WEB_DIST, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.type('html').send('<h1>Agent Workbench API</h1><p>Run <code>npm run dev</code> for the web interface.</p>');
  });
}

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[server]', error);
  if (!res.headersSent) res.status(500).json({ error: error instanceof Error ? error.message : String(error) });
});

const server = app.listen(PORT, () => {
  const workspace = lexicalRoot();

  try {
    if (!fs.existsSync(workspace)) fs.mkdirSync(workspace, { recursive: true });
  } catch {
    // Reported through /api/workspace/info.
  }
  console.log(`Agent Workbench ready at http://localhost:${PORT}`);
  console.log(`Workspace: ${workspace}`);
  console.log(`Provider: ${getSettings().activeProvider}`);
  console.log(`Source root: ${ROOT}`);
  void startProjectGateways().catch((error) => console.error('[gateway] startup failed:', error));
  try {
    resumePendingRuns();
  } catch (error) {
    console.error('[runs] resume failed:', error instanceof Error ? error.message : String(error));
  }
});

const liveVoiceServer = attachLiveVoiceServer(server, {
  apiKey: LIVE_API_KEY,
  model: LIVE_MODEL,
  authorized: (req) => Boolean(tokenUser(req as Request)),
  allowedOrigin: (origin) => !origin || allowedOrigins.has(origin),
});

setInterval(() => hub.heartbeat(), 20_000).unref();
setInterval(() => {
  try {
    resumePendingRuns();
  } catch (error) {
    console.error('[runs] resume failed:', error instanceof Error ? error.message : String(error));
  }
}, 5_000).unref();

let shuttingDown = false;
function gracefulShutdown(): void {
  if (shuttingDown) return;
  shuttingDown = true;
  closeBrowserSessions();
  liveVoiceServer.close();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);
process.on('SIGHUP', gracefulShutdown);
