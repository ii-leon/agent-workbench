import type { AdminAudit, AdminOverview, AdminSettingsSummary, AdminUser, AuthUser, BrowserFrame, ManagedProviderAdmin, ManagedProviderTestResult, MemoryNote, MessageAttachment, ModelPolicy, Project, ProjectGateway, ProjectPreviewMode, PublicSettings, QuestionAnswers, Session, SkillDetail, SkillInfo, SkillInstallResult, SkillUploadFile, StoredMessage, Suggestion, TreeEntry, UserQuota } from './types';

let activeProjectId = '';

export function setActiveProjectHeader(id: string): void {
  activeProjectId = id;
}

async function request<T>(url: string, init?: RequestInit, timeoutMs = 30000): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(url, {
      ...init,
      credentials: 'include',
      signal: init?.signal ?? controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(activeProjectId ? { 'X-Project-Id': activeProjectId } : {}),
        ...(init?.headers || {}),
      },
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const message = (data as { error?: string }).error || `Request failed (${response.status})`;
      const method = init?.method || 'GET';
      throw new Error(`${message} [${method} ${url}]`);
    }
    return data as T;
  } catch (error) {
    if (timedOut) throw new Error(`Request timed out [${init?.method || 'GET'} ${url}]`);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export const api = {
  health: () => request<{ ok: boolean; workspace: string }>('/api/health'),
  me: () => request<{ user: AuthUser }>('/api/auth/me'),
  login: (username: string, password: string) =>
    request<{ user: AuthUser }>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  register: (username: string, password: string) =>
    request<{ user: AuthUser }>('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  listProjects: () => request<{ projects: Project[]; activeProjectId?: string }>('/api/projects'),
  createProject: (name: string) => request<{ project: Project }>('/api/projects', { method: 'POST', body: JSON.stringify({ name }) }),
  activateProject: (id: string) => request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}/activate`, { method: 'POST' }),
  deleteProject: (id: string) => request<{ ok: boolean }>(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getAccount: () => request<{ user: AuthUser; usage: AdminUser['usage']; memory: MemoryNote[] }>('/api/account'),
  listMemory: () => request<{ notes: MemoryNote[] }>('/api/memory'),
  addMemory: (kind: MemoryNote['kind'], text: string) =>
    request<{ note: MemoryNote }>('/api/memory', { method: 'POST', body: JSON.stringify({ kind, text }) }),
  deleteMemory: (id: string) => request<{ ok: boolean }>(`/api/memory/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminOverview: () => request<AdminOverview>('/api/admin/overview'),
  adminAudit: () => request<{ entries: AdminAudit[] }>('/api/admin/audit'),
  clearAdminAudit: () => request<{ ok: boolean }>('/api/admin/audit', { method: 'DELETE' }),
  adminUsers: () => request<{ users: AdminUser[] }>('/api/admin/users'),
  adminCreateUser: (username: string, password: string, role: 'admin' | 'user' = 'user') =>
    request<{ ok: boolean; user: AuthUser }>('/api/admin/users', {
      method: 'POST',
      body: JSON.stringify({ username, password, role }),
    }),
  adminUpdateUser: (id: string, role: 'admin' | 'user', quota?: UserQuota) =>
    request<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ role, quota }),
    }),
  adminUpdateUserPassword: (id: string, password: string) =>
    request<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}/password`, {
      method: 'PUT',
      body: JSON.stringify({ password }),
    }),
  adminDeleteUser: (id: string) => request<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminModelPolicy: (policy: Partial<ModelPolicy>) =>
    request<{ policy: ModelPolicy }>('/api/admin/models/policy', { method: 'PUT', body: JSON.stringify(policy) }),
  adminSettings: (settings: Record<string, unknown>) =>
    request<{ ok: boolean; settings: AdminSettingsSummary }>('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    }),
  adminFreeAgent: () => request<{ provider: ManagedProviderAdmin | null }>('/api/admin/free-agent'),
  adminSaveFreeAgent: (patch: Record<string, unknown>) =>
    request<{ ok: boolean; provider: ManagedProviderAdmin | null }>('/api/admin/free-agent', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  adminTestFreeAgent: () =>
    request<{ ok: boolean; results: ManagedProviderTestResult[]; provider: ManagedProviderAdmin | null }>('/api/admin/free-agent/test', {
      method: 'POST',
    }),
  adminResetFreeAgentKeys: () =>
    request<{ ok: boolean; provider: ManagedProviderAdmin | null }>('/api/admin/free-agent/reset-keys', { method: 'POST' }),
  getSettings: () => request<PublicSettings>('/api/settings'),
  saveSettings: (settings: Record<string, unknown>) =>
    request<PublicSettings>('/api/settings', { method: 'PUT', body: JSON.stringify(settings) }),
  listSkills: () => request<{ skills: SkillInfo[] }>('/api/skills'),
  getSkill: (name: string) => request<{ skill: SkillDetail }>(`/api/skills/${encodeURIComponent(name)}`),
  installSkillFiles: (files: SkillUploadFile[], name?: string) =>
    request<SkillInstallResult>('/api/skills', { method: 'POST', body: JSON.stringify({ name, files }) }, 120000),
  installSkillArchive: (base64: string, name?: string) =>
    request<SkillInstallResult>('/api/skills/archive', { method: 'POST', body: JSON.stringify({ archive: base64, name }) }, 120000),
  importSkillFromUrl: (url: string, name?: string) =>
    request<SkillInstallResult>('/api/skills/import-url', { method: 'POST', body: JSON.stringify({ url, name }) }, 120000),
  deleteSkill: (name: string) =>
    request<{ ok: boolean; skills: SkillInfo[] }>(`/api/skills/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  skillDownloadUrl: (name: string) => `/api/skills/${encodeURIComponent(name)}/download`,
  setActiveProvider: (activeProvider: string, model?: string) =>
    request<PublicSettings>('/api/settings/active', { method: 'PUT', body: JSON.stringify({ activeProvider, model }) }),
  testProvider: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; reply?: string; error?: string }>('/api/settings/test', { method: 'POST', body: JSON.stringify(payload) }),
  suggestions: (payload: { mode: 'start' | 'next'; messages?: Array<{ role: 'user' | 'assistant'; content: string }>; summary?: string }) =>
    request<{ suggestions: Suggestion[] }>('/api/suggestions', { method: 'POST', body: JSON.stringify(payload) }),
  testKeys: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; results: Array<{ id: string; label: string; ok: boolean; exhausted: boolean; error?: string }>; publicSettings: PublicSettings }>('/api/settings/test-keys', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listModels: (payload: Record<string, unknown>) =>
    request<{ ok: boolean; models?: string[]; error?: string }>('/api/settings/models', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listSessions: () => request<{ sessions: Session[] }>('/api/sessions'),
  getSession: (id: string) => request<{ session: Session }>(`/api/sessions/${encodeURIComponent(id)}`),
  getMessages: (id: string, before?: string, limit = 1) =>
    request<{ messages: StoredMessage[]; total: number; hasOlder: boolean; plan: Session['plan']; summary?: string }>(
      `/api/sessions/${encodeURIComponent(id)}/messages?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`,
    ),
  activeRuns: () => request<{ active: string[] }>('/api/runs'),
  createSession: () => request<{ session: Session }>('/api/sessions', { method: 'POST' }),
  deleteSession: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),
  sendMessage: (id: string, text: string, attachments?: MessageAttachment[]) =>
    request<{ messageId: string }>(`/api/sessions/${id}/messages`, { method: 'POST', body: JSON.stringify({ text, attachments }) }),
  updateMessage: (id: string, messageId: string, content: string, rerun = false) =>
    request<{ message: StoredMessage; rerun?: boolean }>(`/api/sessions/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ content, rerun }),
    }),
  deleteMessage: (id: string, messageId: string) =>
    request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}/messages/${encodeURIComponent(messageId)}`, { method: 'DELETE' }),
  cancel: (id: string) => request<{ ok: boolean }>(`/api/sessions/${id}/cancel`, { method: 'POST' }),
  resolveApproval: (id: string, decision: 'approve' | 'reject' | 'approve_all') =>
    request<{ ok: boolean }>(`/api/approvals/${id}`, { method: 'POST', body: JSON.stringify({ decision }) }),
  resolveQuestion: (id: string, answers: QuestionAnswers) =>
    request<{ ok: boolean }>(`/api/questions/${id}`, { method: 'POST', body: JSON.stringify({ answers }) }),
  workspaceTree: (path = '.', depth = 8) =>
    request<{ root: string; entries: TreeEntry[] }>(`/api/workspace/tree?path=${encodeURIComponent(path)}&depth=${depth}`),
  workspaceFile: (path: string) =>
    request<{ path: string; content: string }>(`/api/workspace/file?path=${encodeURIComponent(path)}`),
  workspaceInfo: () => request<{ root: string; exists: boolean; writable: boolean }>('/api/workspace/info'),
  workspaceUpload: (files: Array<{ path: string; base64: string }>, destination = '.') =>
    request<{ ok: boolean; files: Array<{ path: string; size: number }> }>('/api/workspace/upload', {
      method: 'POST',
      body: JSON.stringify({ files, destination }),
    }),
  workspaceMkdir: (target: string) =>
    request<{ ok: boolean; path: string }>('/api/workspace/mkdir', { method: 'POST', body: JSON.stringify({ path: target }) }),
  workspaceRename: (from: string, to: string) =>
    request<{ ok: boolean; from: string; to: string }>('/api/workspace/rename', { method: 'POST', body: JSON.stringify({ from, to }) }),
  workspaceDelete: (target: string, recursive = false) =>
    request<{ ok: boolean; path: string }>(`/api/workspace/file?path=${encodeURIComponent(target)}&recursive=${recursive ? '1' : '0'}`, { method: 'DELETE' }),
  workspaceArchive: (source: string, output?: string) =>
    request<{ ok: boolean; path: string; files: number; size: number }>('/api/workspace/archive', {
      method: 'POST',
      body: JSON.stringify({ source, output }),
    }, 120000),
  workspaceExtract: (archive: string, destination = '.') =>
    request<{ ok: boolean; path: string; files: number; size: number }>('/api/workspace/extract', {
      method: 'POST',
      body: JSON.stringify({ archive, destination }),
    }, 120000),
  workspaceDownloadUrl: (target: string) => `/api/workspace/download?path=${encodeURIComponent(target)}`,
  workspaceImageUrl: (target: string) => `/api/workspace/image?path=${encodeURIComponent(target)}`,
  workspacePreviewUrl: (target: string) => {
    const parts = target.split('/').filter(Boolean).map((part) => encodeURIComponent(part)).join('/');
    const prefix = activeProjectId ? `/${encodeURIComponent(activeProjectId)}` : '';
    return `/preview${prefix}/${parts}`;
  },
  previewInfo: () => request<{ workspace: string; files: string[]; hasIndex: boolean; scripts: string[] }>('/api/preview'),
  projectGateway: () => request<ProjectGateway>('/api/project/port'),
  setProjectGatewayVisibility: (visibility: 'private' | 'public') =>
    request<ProjectGateway>('/api/project/port/visibility', { method: 'PUT', body: JSON.stringify({ visibility }) }),
  projectPreviewMode: () => request<{ mode: ProjectPreviewMode }>('/api/project/preview'),
  setProjectPreviewMode: (mode: ProjectPreviewMode) =>
    request<{ mode: ProjectPreviewMode }>('/api/project/preview', { method: 'PUT', body: JSON.stringify({ mode }) }),
  browserInput: (input: Record<string, unknown>) => request<{ ok: boolean }>('/api/browser/input', { method: 'POST', body: JSON.stringify(input) }),
  browserFocus: (tabId: string) => request<{ ok: boolean }>('/api/browser/focus', { method: 'POST', body: JSON.stringify({ tabId }) }),
  browserLockTab: (tabId: string, locked: boolean) => request<{ ok: boolean }>('/api/browser/lock', { method: 'POST', body: JSON.stringify({ tabId, locked }) }),
  browserCloseTab: (tabId: string) => request<{ ok: boolean }>('/api/browser/close', { method: 'POST', body: JSON.stringify({ tabId }) }),
  liveConfig: () => request<{ available: boolean; model: string }>('/api/live/config'),
  liveVoiceUrl: () => `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/api/live/voice`,
  browserOpenUrl: (url: string) => request<{ ok: boolean }>('/api/browser/open-url', { method: 'POST', body: JSON.stringify({ url }) }),
  browserOpenOrFocusUrl: (url: string, matchHost = '') => request<{ ok: boolean; tabId: string; reused: boolean; url: string }>('/api/browser/open-or-focus', { method: 'POST', body: JSON.stringify({ url, matchHost }) }),
  connectTelegram: () => request<{ ok: boolean; tabId: string; reused: boolean; url: string }>('/api/browser/connect-telegram', { method: 'POST' }),
  browserAction: (action: string, value?: string) => request<{ ok: boolean; action: string; log: string[] }>('/api/browser/action', {
    method: 'POST',
    body: JSON.stringify({ action, value }),
  }),
  gmailConnection: () => request<{ connected: boolean; email?: string; scopes?: string; connectedAt?: string }>('/api/connections/gmail'),
  testGmailConnection: () => request<{ ok: boolean; email?: string }>('/api/connections/gmail/test', { method: 'POST' }),
  connectGmail: (accessToken: string, scopes: string) =>
    request<{ connected: boolean; email?: string; scopes?: string; connectedAt?: string }>('/api/connections/gmail', {
      method: 'POST',
      body: JSON.stringify({ accessToken, scopes }),
    }),
  disconnectGmail: () => request<{ ok: boolean }>('/api/connections/gmail', { method: 'DELETE' }),
  gmailOAuthConfig: () => request<{ configured: boolean; clientId: string; clientSecret: string; redirectUri: string; updatedAt?: string }>('/api/connections/gmail/oauth-config'),
  saveGmailOAuthConfig: (clientId: string, clientSecret: string) =>
    request<{ configured: boolean; clientId: string; clientSecret: string; redirectUri: string; updatedAt?: string }>('/api/connections/gmail/oauth-config', {
      method: 'PUT',
      body: JSON.stringify({ clientId, clientSecret }),
    }),
  clearGmailOAuthConfig: () => request<{ ok: boolean }>('/api/connections/gmail/oauth-config', { method: 'DELETE' }),
  gmailOAuthUrl: (state: string, codeChallenge: string) =>
    request<{ url: string; redirectUri: string }>('/api/connections/gmail/oauth-url', {
      method: 'POST',
      body: JSON.stringify({ state, codeChallenge }),
    }),
  exchangeGmailCode: (code: string, codeVerifier: string) =>
    request<{ connected: boolean; email?: string; scopes?: string; connectedAt?: string }>('/api/connections/gmail/oauth-token', {
      method: 'POST',
      body: JSON.stringify({ code, codeVerifier }),
    }),
  registerProjectPort: (port: number) => request<ProjectGateway>('/api/project/port', { method: 'POST', body: JSON.stringify({ port }) }),
  detachProjectPort: () => request<{ ok: boolean; info?: ProjectGateway }>('/api/project/port', { method: 'DELETE' }),
};
