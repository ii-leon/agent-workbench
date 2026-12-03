import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { currentProjectId, currentUserId } from '../context.js';
import { SESSIONS_FILE } from '../config.js';
import { projectSessionsFile } from '../users.js';
import type { Session, StoredMessage } from '../types.js';

interface SessionDatabase {
  sessions: Session[];
}

const databases = new Map<string, SessionDatabase>();

function storeFile(): string {
  const userId = currentUserId();
  const projectId = currentProjectId();
  return userId && projectId ? projectSessionsFile(userId, projectId) : SESSIONS_FILE;
}

function database(): SessionDatabase {
  const file = storeFile();
  const existing = databases.get(file);
  if (existing) return existing;
  let parsed: SessionDatabase | null = null;
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8')) as SessionDatabase;
    parsed = { sessions: Array.isArray(value.sessions) ? value.sessions : [] };
  } catch {
    parsed = { sessions: [] };
  }
  databases.set(file, parsed);
  ensureCodes(parsed, file);
  return parsed;
}

function persist(db: SessionDatabase, file = storeFile()): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

export function newId(): string {
  return crypto.randomUUID();
}

function makeCode(used: Set<string>): string {
  let code = '';
  do {
    code = `CH-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  } while (used.has(code));
  used.add(code);
  return code;
}

function ensureCodes(db: SessionDatabase, file: string): void {
  const used = new Set<string>();
  let changed = false;
  for (const session of db.sessions) {
    if (!session.code || used.has(session.code)) {
      session.code = makeCode(used);
      changed = true;
    } else {
      used.add(session.code);
    }
  }
  if (changed) persist(db, file);
}

export function listSessions(): Session[] {
  return database().sessions
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((s) => ({
      ...s,
      messages: s.messages.map((m) => ({ ...m })),
      plan: s.plan.map((p) => ({ ...p })),
    }));
}

export function listSessionSummaries(): Session[] {
  return database().sessions
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .map((s) => ({
      id: s.id,
      code: s.code,
      title: s.title,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      messageCount: s.messages.length,
      messages: [],
      plan: [],
      summary: s.summary,
    }));
}

export function getSession(id: string): Session | undefined {
  return database().sessions.find((s) => s.id === id);
}

export function getSessionCopy(id: string): Session | undefined {
  const s = getSession(id);
  if (!s) return undefined;
  return {
    ...s,
    messages: s.messages.map((m) => ({ ...m })),
    plan: s.plan.map((p) => ({ ...p })),
  };
}

export function createSession(): Session {
  const db = database();
  const now = Date.now();
  const used = new Set(db.sessions.map((session) => session.code));
  const session: Session = {
    id: newId(),
    code: makeCode(used),
    title: 'New conversation',
    createdAt: now,
    updatedAt: now,
    messages: [],
    plan: [],
  };
  db.sessions.unshift(session);
  persist(db);
  return session;
}

export function saveSession(session: Session): void {
  const db = database();
  const index = db.sessions.findIndex((s) => s.id === session.id);
  if (index === -1) {
    db.sessions.unshift(session);
  } else {
    db.sessions[index] = session;
  }
  persist(db);
}

export function deleteSession(id: string): boolean {
  const db = database();
  const before = db.sessions.length;
  db.sessions = db.sessions.filter((s) => s.id !== id);
  if (db.sessions.length === before) return false;
  persist(db);
  return true;
}

export function appendMessage(sessionId: string, message: StoredMessage): void {
  const db = database();
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session) return;
  session.messages.push(message);
  session.updatedAt = Date.now();
  if (message.role === 'user' && session.title === 'New conversation') {
    session.title = message.content.slice(0, 60).trim() || 'New conversation';
  }
  persist(db);
}

export function updateMessage(sessionId: string, messageId: string, content: string, rerun = false): StoredMessage | undefined {
  const db = database();
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session) return undefined;
  const index = session.messages.findIndex((item) => item.id === messageId);
  const message = index >= 0 ? session.messages[index] : undefined;
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return undefined;
  message.content = content;
  message.editedAt = Date.now();
  if (rerun) {
    session.messages = session.messages.slice(0, index + 1);
    session.plan = [];
    delete session.summary;
    delete session.runState;
  }
  session.updatedAt = Date.now();
  persist(db);
  return { ...message };
}

export function deleteMessage(sessionId: string, messageId: string): boolean {
  const db = database();
  const session = db.sessions.find((s) => s.id === sessionId);
  if (!session) return false;
  const message = session.messages.find((item) => item.id === messageId);
  if (!message || (message.role !== 'user' && message.role !== 'assistant')) return false;
  session.messages = session.messages.filter((item) => item.id !== messageId);
  session.updatedAt = Date.now();
  persist(db);
  return true;
}
