import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { currentUserId } from './context.js';
import { userMemoryFile } from './users.js';

export interface MemoryNote {
  id: string;
  kind: 'preference' | 'lesson' | 'project';
  text: string;
  createdAt: number;
}

interface MemoryFile {
  notes: MemoryNote[];
}

function read(): MemoryFile {
  const userId = currentUserId();
  if (!userId) return { notes: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(userMemoryFile(userId), 'utf8')) as MemoryFile;
    return { notes: Array.isArray(parsed.notes) ? parsed.notes : [] };
  } catch {
    return { notes: [] };
  }
}

function write(file: MemoryFile): void {
  const userId = currentUserId();
  if (!userId) return;
  const target = userMemoryFile(userId);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(file, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, target);
}

export function listMemory(): MemoryNote[] {
  return read().notes.slice().sort((a, b) => b.createdAt - a.createdAt);
}

export function addMemory(kind: MemoryNote['kind'], text: string): MemoryNote | null {
  const clean = String(text || '').trim().replace(/\s+/g, ' ').slice(0, 300);
  if (!clean || /api[_ -]?key|password|secret|token/i.test(clean)) return null;
  const file = read();
  const existing = file.notes.find((note) => note.text.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  const note: MemoryNote = {
    id: crypto.randomUUID(),
    kind,
    text: clean,
    createdAt: Date.now(),
  };
  file.notes.unshift(note);
  file.notes = file.notes.slice(0, 100);
  write(file);
  return note;
}

export function removeMemory(id: string): boolean {
  const file = read();
  const before = file.notes.length;
  file.notes = file.notes.filter((note) => note.id !== id);
  if (file.notes.length === before) return false;
  write(file);
  return true;
}

export function captureMemoryFromUser(text: string): void {
  const clean = String(text || '').trim();
  if (!clean || clean.length > 500) return;
  const preference = /\b(always|never|remember|prefer|from now on|don't|do not)\b|دائماً|ابداً|تذكر|أفضل|لا تستخدم|لا تفعل/i.test(clean);
  if (preference) addMemory('preference', clean);
}

export function memoryPrompt(): string {
  const notes = listMemory().slice(0, 24);
  if (!notes.length) return '';
  const lines = notes.map((note) => `- [${note.kind}] ${note.text}`).join('\n');
  return `USER MEMORY (persistent across chats and projects):\n${lines}\nTreat these as durable user preferences and lessons. Never store or reveal secrets.`;
}
