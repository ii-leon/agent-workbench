import fs from 'node:fs';
import path from 'node:path';
import { lexicalRoot, resolveSafe } from './tools/workspace.js';

const IGNORED = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', '.venv', 'venv', '__pycache__']);

export interface PreviewInfo {
  workspace: string;
  files: string[];
  hasIndex: boolean;
  scripts: string[];
}

function scan(dir: string, root: string, depth: number, files: string[]): void {
  if (depth > 4 || files.length > 80) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scan(full, root, depth + 1, files);
    } else if (entry.isFile() && /\.html?$/i.test(entry.name)) {
      files.push(path.relative(root, full).split(path.sep).join('/'));
    }
  }
}

export function previewInfo(): PreviewInfo {
  const root = lexicalRoot();
  const files: string[] = [];
  scan(root, root, 0, files);
  files.sort((a, b) => {
    const aRoot = a.toLowerCase() === 'index.html' ? 0 : 1;
    const bRoot = b.toLowerCase() === 'index.html' ? 0 : 1;
    return aRoot - bRoot || a.localeCompare(b);
  });

  const scripts: string[] = [];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
    if (pkg.scripts) {
      for (const name of ['dev', 'start', 'preview', 'serve']) {
        if (pkg.scripts[name]) scripts.push(`${name}: ${pkg.scripts[name]}`);
      }
    }
  } catch {
    // No package.json in the workspace.
  }

  return {
    workspace: root,
    files: files.slice(0, 80),
    hasIndex: files.some((file) => file.toLowerCase() === 'index.html'),
    scripts,
  };
}

export function resolvePreviewFile(relative: string): string {
  let target = resolveSafe(relative || 'index.html');
  let stat: fs.Stats;
  try {
    stat = fs.statSync(target);
  } catch {
    throw new Error('File not found.');
  }
  if (stat.isDirectory()) {
    target = path.join(target, 'index.html');
    try {
      stat = fs.statSync(target);
    } catch {
      throw new Error('This folder has no index.html.');
    }
  }
  if (!stat.isFile()) throw new Error('Not a previewable file.');
  return target;
}
