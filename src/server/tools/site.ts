import fs from 'node:fs';
import path from 'node:path';
import { lexicalRoot, relativeDisplay, resolveSafe } from './workspace.js';
import type { ToolOutcome } from '../types.js';

const IGNORED = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.cache', '.opencode']);

function walk(dir: string, depth: number, files: string[]): void {
  if (depth > 5 || files.length > 600) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.') || IGNORED.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, depth + 1, files);
    else if (entry.isFile()) files.push(full);
  }
}

export function inspectSite(): ToolOutcome {
  try {
    const root = lexicalRoot();
    const files: string[] = [];
    walk(root, 0, files);
    const htmlFiles = files.filter((file) => /\.(html?|htm)$/i.test(file)).slice(0, 30);
    const missing: string[] = [];
    const pages: string[] = [];

    for (const file of htmlFiles) {
      const html = fs.readFileSync(file, 'utf8');
      const refs = [...html.matchAll(/(?:href|src)\s*=\s*["']([^"']+)["']/gi)].map((match) => match[1]);
      const localRefs = refs.filter((ref) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|data:)/i.test(ref));
      for (const ref of localRefs) {
        const target = path.resolve(path.dirname(file), ref.split(/[?#]/)[0]);
        if (!fs.existsSync(target)) missing.push(`${relativeDisplay(file)} -> ${ref}`);
      }
      pages.push(`${relativeDisplay(file)} (${localRefs.length} local references)`);
    }

    const byExtension = new Map<string, number>();
    for (const file of files) {
      const extension = path.extname(file).toLowerCase() || '(none)';
      byExtension.set(extension, (byExtension.get(extension) || 0) + 1);
    }

    let scripts: string[] = [];
    try {
      const pkg = JSON.parse(fs.readFileSync(resolveSafe('package.json'), 'utf8'));
      scripts = Object.keys(pkg.scripts || {});
    } catch {
      // No package.json in this workspace.
    }

    const assets = [...byExtension.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([extension, count]) => `${extension}: ${count}`)
      .join(', ');

    const lines = [
      `Workspace: ${relativeDisplay(root)}`,
      `Pages: ${pages.length ? pages.join(', ') : 'none'}`,
      `File types: ${assets || 'none'}`,
      `Has index.html: ${fs.existsSync(path.join(root, 'index.html')) ? 'yes' : 'no'}`,
      `package.json scripts: ${scripts.length ? scripts.join(', ') : 'none'}`,
      `Broken local references: ${missing.length ? `\n- ${missing.join('\n- ')}` : 'none'}`,
    ];

    return { ok: true, output: lines.join('\n') };
  } catch (error) {
    return { ok: false, output: `Site inspection failed: ${error instanceof Error ? error.message : String(error)}` };
  }
}
