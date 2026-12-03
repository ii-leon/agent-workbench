import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SECRET_FILE = path.join(DATA_DIR, 'auth-secret');
const USERS_DIR = path.join(DATA_DIR, 'users');

export type UserRole = 'admin' | 'user';

export interface UserRecord {
  id: string;
  username: string;
  role: UserRole;
  salt: string;
  passwordHash: string;
  createdAt: number;
  activeProjectId?: string;
}

export type ProjectPreviewMode = 'auto' | 'always' | 'never';

export interface ProjectRecord {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  previewMode?: ProjectPreviewMode;
}

export interface PublicUser {
  id: string;
  username: string;
  role: UserRole;
  createdAt: number;
  activeProjectId?: string;
}

fs.mkdirSync(USERS_DIR, { recursive: true });

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}

function users(): UserRecord[] {
  const data = readJson<{ users?: UserRecord[] }>(USERS_FILE);
  return Array.isArray(data?.users) ? data.users : [];
}

function saveUsers(list: UserRecord[]): void {
  writeJson(USERS_FILE, { users: list });
}

function authSecret(): Buffer {
  try {
    return fs.readFileSync(SECRET_FILE);
  } catch {
    const secret = crypto.randomBytes(32);
    fs.writeFileSync(SECRET_FILE, secret, { mode: 0o600 });
    return secret;
  }
}

function hashPassword(password: string, salt: string): string {
  return crypto.scryptSync(password, salt, 64).toString('hex');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function normalizeUsername(value: unknown): string {
  return String(value || '').trim().toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 32);
}

export function listUsers(): PublicUser[] {
  return users().map((user) => ({
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
    activeProjectId: user.activeProjectId,
  }));
}

export function getUser(id: string): UserRecord | undefined {
  return users().find((user) => user.id === id);
}

export function getUserByUsername(username: string): UserRecord | undefined {
  const normalized = normalizeUsername(username);
  return users().find((user) => user.username === normalized);
}

export function publicUser(user: UserRecord): PublicUser {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
    activeProjectId: user.activeProjectId,
  };
}

export function createUser(username: string, password: string): { user: UserRecord; first: boolean } {
  const normalized = normalizeUsername(username);
  if (normalized.length < 3) throw new Error('Username must be at least 3 characters.');
  if (password.length < 8) throw new Error('Password must be at least 8 characters.');
  if (getUserByUsername(normalized)) throw new Error('That username is already taken.');
  const list = users();
  const first = list.length === 0;
  const salt = crypto.randomBytes(16).toString('hex');
  const user: UserRecord = {
    id: crypto.randomUUID(),
    username: normalized,
    role: first ? 'admin' : 'user',
    salt,
    passwordHash: hashPassword(password, salt),
    createdAt: Date.now(),
  };
  list.push(user);
  saveUsers(list);
  fs.mkdirSync(userDir(user.id), { recursive: true });
  fs.mkdirSync(projectsDir(user.id), { recursive: true });
  fs.mkdirSync(workspacesDir(user.id), { recursive: true });
  fs.mkdirSync(userSkillsDir(user.id), { recursive: true });
  const project = createProject(user.id, first ? 'Main workspace' : 'My first project');
  setActiveProject(user.id, project.id);
  initializeUserSettings(user.id, first);
  if (first) migrateGlobalData(user.id);
  return { user: getUser(user.id) || user, first };
}

export function verifyPassword(user: UserRecord, password: string): boolean {
  return safeEqual(hashPassword(password, user.salt), user.passwordHash);
}

function tokenVersion(user: UserRecord): string {
  return crypto.createHash('sha256').update(user.passwordHash).digest('hex').slice(0, 12);
}

export function signToken(user: UserRecord): string {
  const payload = Buffer.from(JSON.stringify({
    id: user.id,
    exp: Date.now() + 30 * 24 * 3600_000,
    v: tokenVersion(user),
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', authSecret()).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifyToken(token: string): UserRecord | undefined {
  const [payload, signature] = token.split('.');
  if (!payload || !signature) return undefined;
  const expected = crypto.createHmac('sha256', authSecret()).update(payload).digest('base64url');
  if (!safeEqual(signature, expected)) return undefined;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { id?: string; exp?: number; v?: string };
    if (!data.id || typeof data.exp !== 'number' || data.exp < Date.now() || !data.v) return undefined;
    const user = getUser(data.id);
    if (!user || data.v !== tokenVersion(user)) return undefined;
    return user;
  } catch {
    return undefined;
  }
}

export function readCookie(header: string | undefined, name: string): string {
  for (const part of String(header || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return '';
}

export function deleteUser(id: string): boolean {
  const list = users();
  const target = list.find((user) => user.id === id);
  if (!target) return false;
  saveUsers(list.filter((user) => user.id !== id));
  try {
    fs.rmSync(userDir(id), { recursive: true, force: true });
  } catch {
    // Account record is removed even if its files are locked.
  }
  return true;
}

export function setUserRole(id: string, role: UserRole): boolean {
  if (role !== 'admin' && role !== 'user') return false;
  const list = users();
  const index = list.findIndex((user) => user.id === id);
  if (index === -1 || list[index].role === role) return false;
  list[index] = { ...list[index], role };
  saveUsers(list);
  return true;
}

export function setUserPassword(id: string, password: string): boolean {
  const list = users();
  const index = list.findIndex((user) => user.id === id);
  if (index === -1 || password.length < 8) return false;
  const salt = crypto.randomBytes(16).toString('hex');
  list[index] = { ...list[index], salt, passwordHash: hashPassword(password, salt) };
  saveUsers(list);
  return true;
}

export function countAdmins(): number {
  return users().filter((user) => user.role === 'admin').length;
}

export function directorySize(target: string): number {
  try {
    const stat = fs.lstatSync(target);
    if (stat.isFile()) return stat.size;
    if (!stat.isDirectory()) return 0;
    let total = 0;
    for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
      if (entry.name === '.' || entry.name === '..') continue;
      total += directorySize(path.join(target, entry.name));
    }
    return total;
  } catch {
    return 0;
  }
}

export function userStorageBytes(userId: string): number {
  return directorySize(userDir(userId));
}

export function userDir(userId: string): string {
  return path.join(USERS_DIR, userId);
}

export function userSettingsFile(userId: string): string {
  return path.join(userDir(userId), 'settings.json');
}

export function userMemoryFile(userId: string): string {
  return path.join(userDir(userId), 'memory.json');
}

export function projectsDir(userId: string): string {
  return path.join(userDir(userId), 'projects');
}

export function workspacesDir(userId: string): string {
  return path.join(userDir(userId), 'workspaces');
}

export function userSkillsDir(userId: string): string {
  return path.join(userDir(userId), 'skills');
}

function projectsFile(userId: string): string {
  return path.join(userDir(userId), 'projects.json');
}

export function projectFile(userId: string, projectId: string): string {
  return path.join(projectsDir(userId), `${projectId}.json`);
}

export function projectSessionsFile(userId: string, projectId: string): string {
  return path.join(projectsDir(userId), projectId, 'sessions.json');
}

export function projectWorkspaceDir(userId: string, projectId: string): string {
  return path.join(workspacesDir(userId), projectId);
}

function readProjects(userId: string): ProjectRecord[] {
  const data = readJson<{ projects?: ProjectRecord[] }>(projectsFile(userId));
  return Array.isArray(data?.projects) ? data.projects : [];
}

function saveProjects(userId: string, list: ProjectRecord[]): void {
  writeJson(projectsFile(userId), { projects: list });
}

export function listProjects(userId: string): ProjectRecord[] {
  return readProjects(userId).slice().sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getProject(userId: string, projectId: string): ProjectRecord | undefined {
  return readProjects(userId).find((project) => project.id === projectId);
}

export function setProjectPreviewMode(userId: string, projectId: string, mode: ProjectPreviewMode): ProjectRecord | undefined {
  const list = readProjects(userId);
  const index = list.findIndex((project) => project.id === projectId);
  if (index === -1) return undefined;
  list[index] = { ...list[index], previewMode: mode, updatedAt: Date.now() };
  saveProjects(userId, list);
  const file = projectFile(userId, projectId);
  const record = readJson<ProjectRecord>(file);
  if (record) writeJson(file, list[index]);
  return list[index];
}

export function createProject(userId: string, name: string): ProjectRecord {
  const now = Date.now();
  const project: ProjectRecord = {
    id: crypto.randomUUID(),
    name: String(name || 'Untitled project').trim().slice(0, 80) || 'Untitled project',
    createdAt: now,
    updatedAt: now,
  };
  const list = readProjects(userId);
  list.unshift(project);
  saveProjects(userId, list);
  fs.mkdirSync(path.join(projectsDir(userId), project.id), { recursive: true, mode: 0o700 });
  fs.mkdirSync(projectWorkspaceDir(userId, project.id), { recursive: true, mode: 0o700 });
  writeJson(projectFile(userId, project.id), project);
  return project;
}

export function deleteProject(userId: string, projectId: string): boolean {
  const list = readProjects(userId);
  if (!list.some((project) => project.id === projectId)) return false;
  saveProjects(userId, list.filter((project) => project.id !== projectId));
  for (const dir of [path.join(projectsDir(userId), projectId), projectWorkspaceDir(userId, projectId)]) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* keep going */ }
  }
  try { fs.rmSync(projectFile(userId, projectId), { force: true }); } catch { /* keep going */ }
  const user = getUser(userId);
  if (user?.activeProjectId === projectId) {
    const fallback = list.find((project) => project.id !== projectId);
    setActiveProject(userId, fallback?.id || '');
  }
  return true;
}

export function setActiveProject(userId: string, projectId: string): void {
  const list = users();
  const index = list.findIndex((user) => user.id === userId);
  if (index === -1) return;
  list[index] = { ...list[index], activeProjectId: projectId || undefined };
  saveUsers(list);
}

export function userUsage(userId: string): { projects: number; sessions: number; memory: number } {
  const memory = readJson<{ notes?: unknown[] }>(userMemoryFile(userId));
  let sessions = 0;
  for (const project of listProjects(userId)) {
    const db = readJson<{ sessions?: unknown[] }>(projectSessionsFile(userId, project.id));
    sessions += Array.isArray(db?.sessions) ? db.sessions.length : 0;
  }
  return {
    projects: listProjects(userId).length,
    sessions,
    memory: Array.isArray(memory?.notes) ? memory.notes.length : 0,
  };
}

function initializeUserSettings(userId: string, first: boolean): void {
  const target = userSettingsFile(userId);
  if (fs.existsSync(target)) return;
  if (first) return;
  const saved = readJson<Record<string, unknown>>(path.join(DATA_DIR, 'settings.json')) || {};
  const providers = typeof saved.providers === 'object' && saved.providers
    ? Object.fromEntries(Object.entries(saved.providers as Record<string, Record<string, unknown>>).map(([id, value]) => [
      id,
      { ...value, apiKey: '', apiKeys: [] },
    ]))
    : {};
  writeJson(target, {
    ...saved,
    providers,
    customProviders: [],
  });
}

function migrateGlobalData(userId: string): void {
  const globalSettings = path.join(DATA_DIR, 'settings.json');
  const globalSessions = path.join(DATA_DIR, 'sessions.json');
  const userSettings = userSettingsFile(userId);
  const project = listProjects(userId)[0];
  if (!fs.existsSync(userSettings) && fs.existsSync(globalSettings)) {
    fs.mkdirSync(path.dirname(userSettings), { recursive: true });
    fs.copyFileSync(globalSettings, userSettings);
  }
  if (project && !fs.existsSync(projectSessionsFile(userId, project.id)) && fs.existsSync(globalSessions)) {
    const target = projectSessionsFile(userId, project.id);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(globalSessions, target);
  }
}
