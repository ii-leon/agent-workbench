import fs from 'node:fs';
import path from 'node:path';
import { getSettings } from '../config.js';
import { currentProjectId, currentUserId } from '../context.js';

export const IGNORED_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', '.next', '.cache', '.venv', 'venv', '__pycache__', '.idea', '.vscode',
]);

export function lexicalRoot(): string {
  return path.resolve(getSettings().workspaceRoot);
}

export function realRoot(): string {
  const root = lexicalRoot();
  try {
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
    return fs.realpathSync(root);
  } catch {
    return root;
  }
}

function nearestExisting(target: string): string {
  let current = target;
  for (;;) {
    try {
      if (fs.existsSync(current)) return current;
    } catch {
      // fall through
    }
    const parent = path.dirname(current);
    if (parent === current) return current;
    current = parent;
  }
}

export function resolveSafe(input: string): string {
  if (typeof input !== 'string' || !input.trim()) throw new Error('A non-empty path is required.');
  const raw = input.trim();
  if (raw.includes('\0')) throw new Error('Invalid path.');
  if (raw.startsWith('~')) throw new Error('Home directory paths are not supported.');
  if (!currentUserId() || !currentProjectId()) throw new Error('No project workspace is active.');
  const root = lexicalRoot();
  const absolute = path.resolve(root, raw);
  if (absolute !== root && !absolute.startsWith(root + path.sep)) {
    throw new Error(`Path "${raw}" escapes the workspace.`);
  }
  const real = realRoot();
  const existing = fs.realpathSync(nearestExisting(absolute));
  if (existing !== real && !existing.startsWith(real + path.sep)) {
    throw new Error(`Path "${raw}" resolves outside the workspace.`);
  }
  return absolute;
}

export function relativeDisplay(target: string): string {
  return path.relative(lexicalRoot(), target).split(path.sep).join('/') || '.';
}

export function previewUrl(relative: string): string {
  const projectId = currentProjectId();
  const prefix = projectId ? `/${encodeURIComponent(projectId)}` : '';
  return `/preview${prefix}/${relative.split('/').filter(Boolean).map((part) => encodeURIComponent(part)).join('/')}`;
}

export function tunnelUrl(port: string | number): string {
  const projectId = currentProjectId();
  const prefix = projectId ? `/${encodeURIComponent(projectId)}` : '';
  return `/tunnel${prefix}/${port}/`;
}

export function readTextFile(target: string): string {
  const buffer = fs.readFileSync(target);
  if (buffer.includes(0)) throw new Error('Cannot read a binary file as text.');
  return buffer.toString('utf8');
}

export interface TreeEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
  children?: TreeEntry[];
}

export function buildTree(relative = '', maxDepth = 4, depth = 0): TreeEntry[] {
  const base = resolveSafe(relative || '.');
  const entries: TreeEntry[] = [];
  let listed: fs.Dirent[];
  try {
    listed = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return entries;
  }
  listed.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  for (const entry of listed) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(base, entry.name);
    const rel = relativeDisplay(full);
    if (entry.isDirectory()) {
      const children = depth < maxDepth ? buildTree(rel, maxDepth, depth + 1) : [];
      entries.push({ name: entry.name, path: rel, type: 'dir', children });
    } else if (entry.isFile()) {
      let size: number | undefined;
      try {
        size = fs.statSync(full).size;
      } catch {
        size = undefined;
      }
      entries.push({ name: entry.name, path: rel, type: 'file', size });
    }
  }
  return entries;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export function searchFiles(
  query: string,
  relative = '.',
  filePattern = '',
  maxResults = 80,
  regex = false,
  caseSensitive = false,
): SearchMatch[] {
  const base = resolveSafe(relative || '.');
  const pattern = filePattern
    ? new RegExp(filePattern.split('**').map((part) => part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*')).join('.*'), 'i')
    : null;
  const matcher = regex
    ? new RegExp(query, caseSensitive ? '' : 'i')
    : null;
  const needle = caseSensitive ? query : query.toLowerCase();
  const results: SearchMatch[] = [];

  const walk = (dir: string) => {
    if (results.length >= maxResults) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (results.length >= maxResults) return;
      if (entry.name.startsWith('.') || IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile() && (!pattern || pattern.test(entry.name))) {
        let content: string;
        try {
          content = readTextFile(full);
        } catch {
          continue;
        }
        const lines = content.split('\n');
        for (let i = 0; i < lines.length && results.length < maxResults; i++) {
          const matched = matcher
            ? matcher.test(lines[i])
            : (caseSensitive ? lines[i] : lines[i].toLowerCase()).includes(needle);
          if (matched) {
            results.push({ path: relativeDisplay(full), line: i + 1, text: lines[i].trim().slice(0, 240) });
          }
        }
      }
    }
  };

  walk(base);
  return results;
}
