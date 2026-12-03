import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { safeFetch } from './net.js';

const RULES: Array<{ pattern: RegExp; hint: string }> = [
  {
    pattern: /curl:\s*Permission denied|curl:\s*command not found|\/curl:\s*Permission denied/i,
    hint: 'curl is not usable in this environment. Do not retry curl. Use python3 urllib.request.urlretrieve or node fetch, and validate HTTP status before saving the file.',
  },
  {
    pattern: /HTTP Error 404|404 Not Found|status code 404/i,
    hint: 'The remote URL is invalid. Stop guessing photo IDs. Use web_search/web_fetch to find a working URL, check it with a HEAD/GET request, and only then save it. If an asset stays missing, say so instead of copying an unrelated image under a false name.',
  },
  {
    pattern: /EADDRINUSE|Address already in use|listen EADDRINUSE/i,
    hint: 'The port is already owned. Inspect with ss -tlnp, choose a different port, or stop only the PID you started. Never kill port 3001 or a process you did not start.',
  },
  {
    pattern: /ECONNREFUSED|Failed to connect|connection refused/i,
    hint: 'Nothing is listening on that address yet. Start the server in background with background=true and readyUrl, or verify the PID and port before navigating the browser.',
  },
  {
    pattern: /Cannot find module|Module not found|ERR_MODULE_NOT_FOUND/i,
    hint: 'A dependency is missing. Run npm install or npm ci in the workspace root, then retry the build. Do not hand-edit node_modules.',
  },
  {
    pattern: /Permission denied|EACCES/i,
    hint: 'The command touched a path it may not write. Keep every path inside the workspace root and use relative paths; do not target system directories.',
  },
  {
    pattern: /ENOENT|No such file or directory/i,
    hint: 'A path does not exist. List the parent directory first and create it with mkdir -p if needed before writing or downloading.',
  },
  {
    pattern: /Timeout|timed out|SIGKILL|terminated by/i,
    hint: 'The command exceeded its time budget. Split it into smaller steps, raise timeout only when justified, or start long-lived servers with background=true.',
  },
  {
    pattern: /npm ERR!|ERESOLVE|peer dep/i,
    hint: 'Read the exact npm error before retrying. Prefer npm ci when a lockfile exists, otherwise npm install; do not repeat the same install unchanged.',
  },
  {
    pattern: /SyntaxError|Unexpected token|is not defined/i,
    hint: 'This is a source error, not an environment error. Open the reported file and line, fix the code, then re-run the command.',
  },
];

export function commandDiagnostics(command: string, output: string, ok: boolean): string {
  if (ok) return '';
  const hints = RULES.filter((rule) => rule.pattern.test(output)).map((rule) => rule.hint);
  const unique = [...new Set(hints)].slice(0, 3);
  if (!unique.length) {
    return '\n[run-command] Command failed. Read the exact error above, change the command or path, and retry with a different approach. Do not repeat the identical command.';
  }
  return `\n[run-command diagnosis]\n- ${unique.join('\n- ')}\n[run-command command] ${command.slice(0, 300)}`;
}

export function makeRunLogPath(): string {
  const dir = path.join(os.tmpdir(), 'agent-run-logs');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`);
}

export async function waitUntilReady(url: string, timeoutMs: number, signal: AbortSignal): Promise<{ ok: boolean; detail: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, detail: `Invalid readyUrl: ${url}` };
  }
  if (!/^https?:$/.test(parsed.protocol)) return { ok: false, detail: 'readyUrl must use http or https' };
  if (parsed.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(parsed.hostname.toLowerCase().replace(/^\[|\]$/g, ''))) {
    return { ok: false, detail: 'readyUrl must point to localhost for http, or use https' };
  }

  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 1000), 60_000);
  let last = 'no response';
  while (Date.now() < deadline) {
    if (signal.aborted) return { ok: false, detail: 'aborted while waiting for readyUrl' };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const response = await safeFetch(parsed.toString(), { signal: controller.signal, allowLocal: true });
      await response.arrayBuffer().catch(() => undefined);
      if (response.ok) return { ok: true, detail: `HTTP ${response.status}` };
      last = `HTTP ${response.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    } finally {
      clearTimeout(timer);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { ok: false, detail: `readyUrl never became healthy: ${last}` };
}
