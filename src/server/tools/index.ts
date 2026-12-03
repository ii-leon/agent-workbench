import fs from 'node:fs';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import { hub } from '../events.js';
import { currentProjectId, currentUserId } from '../context.js';
import { ensureProjectGateway, projectGatewayInfo, registerProjectUpstream, clearProjectUpstream, setProjectGatewayVisibility } from '../gateways.js';
import { getSettings } from '../config.js';
import { addMemory } from '../memory.js';
import type { ApprovalPayload, DiffLine, PlanStep, ToolCall, ToolDefinition, ToolOutcome } from '../types.js';
import { diffLines } from './diff.js';
import { buildTree, lexicalRoot, readTextFile, relativeDisplay, resolveSafe, searchFiles } from './workspace.js';
import { listSkills, readSkill } from './skills.js';
import { inspectSite } from './site.js';
import { browserScriptTool, browserTool, openOrFocusBrowserUrl } from './browser.js';
import { generateImageTool, imageTool } from './image.js';
import { generateVideoTool } from './video.js';
import { musicTool } from './music.js';
import { gmailTool } from './gmail.js';
import { webFetch, webSearch } from './web.js';
import { commandDiagnostics, makeRunLogPath, waitUntilReady } from './commandAssist.js';
import {
  buildSandboxInvocation,
  registerContainer,
  stopContainer,
  stopProjectContainers,
  unregisterContainer,
} from './sandbox.js';

const object = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object' as const,
  properties,
  required,
});

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'list_files',
    description: 'List files and folders in the workspace. Use this first to understand the project structure. Paths are relative to the workspace root unless absolute.',
    parameters: object({
      path: { type: 'string', description: 'Directory to list, e.g. "." or "src"' },
      maxDepth: { type: 'number', description: 'How many levels of subdirectories to include (default 3)' },
    }),
  },
  {
    name: 'read_file',
    description: 'Read the full text of a file inside the workspace. Use before editing so edits match the real content.',
    parameters: object({
      path: { type: 'string', description: 'File path relative to the workspace root' },
      offset: { type: 'number', description: 'Optional 1-based line number to start from' },
      limit: { type: 'number', description: 'Optional maximum number of lines to return' },
    }, ['path']),
  },
  {
    name: 'write_file',
    description: 'Create a new file or completely replace an existing file. Requires user approval. Prefer edit_file for small changes.',
    parameters: object({
      path: { type: 'string', description: 'Destination file path' },
      content: { type: 'string', description: 'Complete new file content' },
      reason: { type: 'string', description: 'Short explanation of why this change is needed' },
    }, ['path', 'content']),
  },
  {
    name: 'edit_file',
    description: 'Replace an exact text snippet in a file with new text. The oldText must match the file content exactly. Requires user approval.',
    parameters: object({
      path: { type: 'string', description: 'File path to edit' },
      oldText: { type: 'string', description: 'Exact existing text to find' },
      newText: { type: 'string', description: 'Replacement text' },
      replaceAll: { type: 'boolean', description: 'Replace every occurrence instead of only the first' },
      reason: { type: 'string', description: 'Short explanation of the change' },
    }, ['path', 'oldText', 'newText']),
  },
  {
    name: 'edit_lines',
    description: 'Replace a numbered line range in a file. Use after read_file when you know the exact lines. Requires user approval.',
    parameters: object({
      path: { type: 'string', description: 'File path to edit' },
      startLine: { type: 'number', description: '1-based first line to replace' },
      endLine: { type: 'number', description: '1-based last line to replace, inclusive (default: startLine)' },
      newText: { type: 'string', description: 'Replacement text; may contain multiple lines or be empty to delete' },
      reason: { type: 'string', description: 'Short explanation of the change' },
    }, ['path', 'startLine', 'newText']),
  },
  {
    name: 'delete_file',
    description: 'Delete a file inside the workspace. Requires user approval.',
    parameters: object({
      path: { type: 'string', description: 'File path to delete' },
      reason: { type: 'string', description: 'Short explanation' },
    }, ['path']),
  },
  {
    name: 'create_directory',
    description: 'Create a directory (including parents) inside the workspace. Requires user approval.',
    parameters: object({
      path: { type: 'string', description: 'Directory path to create' },
    }, ['path']),
  },
  {
    name: 'run_command',
    description: 'Docker-first execution: run a shell command inside an isolated Docker container with this project workspace mounted read-write at /workspace and skills read-only at /skills. Network access is allowed. The image includes Node.js/npm/pnpm/yarn/TypeScript, Python 3/pip/pytest, PHP CLI/Composer, Java JDK, Go, Rust/Cargo, Ruby, Perl, Lua, C/C++ build tools, SQLite, jq, ImageMagick and FFmpeg; use the correct runtime for the task and install missing packages inside the sandbox. Never run docker from inside the container; the tool layer owns Docker. Use for builds, tests, installs, git, scripts, database work, media processing and long-lived servers. Foreground commands do not publish ports and can run in parallel. Set background=true with readyUrl for dev servers: it returns the container name, log path and a verified URL instead of blocking; only one background dev server per project is exposed on devPort. Requires user approval.',
    parameters: object({
      command: { type: 'string', description: 'Shell command to execute' },
      reason: { type: 'string', description: 'Short explanation of what the command does' },
      timeout: { type: 'number', description: 'Timeout in milliseconds (default 120000, max 600000)' },
      background: { type: 'boolean', description: 'Start the command detached and return immediately. Use for servers.' },
      readyUrl: { type: 'string', description: 'Optional http(s) URL to poll until the background server responds before returning.' },
    }, ['command']),
  },
  {
    name: 'search_files',
    description: 'Search file contents for a text fragment. Returns matching paths and line numbers.',
    parameters: object({
      query: { type: 'string', description: 'Text to search for' },
      path: { type: 'string', description: 'Directory to search in (default ".")' },
      filePattern: { type: 'string', description: 'Optional filename glob such as "*.ts"' },
      maxResults: { type: 'number', description: 'Maximum number of matches (default 80)' },
    }, ['query']),
  },
  {
    name: 'grep',
    description: 'Search file contents with a regular expression (grep-style). Returns matching paths, line numbers and lines.',
    parameters: object({
      pattern: { type: 'string', description: 'JavaScript regular expression pattern, e.g. "onAnswer|TODO"' },
      path: { type: 'string', description: 'Directory to search in (default ".")' },
      filePattern: { type: 'string', description: 'Optional filename glob such as "*.ts"' },
      maxResults: { type: 'number', description: 'Maximum number of matches (default 80)' },
      caseSensitive: { type: 'boolean', description: 'Case-sensitive matching (default false)' },
    }, ['pattern']),
  },
  {
    name: 'web_search',
    description: 'Search the public internet for current facts, documentation, design references or anything you are not certain about. Use it whenever recency or external knowledge matters. Returns titles, URLs and snippets; follow up with web_fetch for full pages.',
    parameters: object({
      query: { type: 'string', description: 'What to look for. Use focused keywords or a full question.' },
      maxResults: { type: 'number', description: 'Number of results, 1-10 (default 6)' },
    }, ['query']),
  },
  {
    name: 'web_fetch',
    description: 'Fetch a public URL and return its readable text. Use after web_search when a result needs deeper reading. Private/local addresses are blocked.',
    parameters: object({
      url: { type: 'string', description: 'Absolute http(s) URL to read' },
      maxChars: { type: 'number', description: 'Maximum characters to return (default 12000, max 40000)' },
    }, ['url']),
  },
  {
    name: 'list_skills',
    description: 'List the specialist skills available to you. Call this at the start of website, design or research tasks so you can pick the right playbooks.',
    parameters: object({}),
  },
  {
    name: 'read_skill',
    description: 'Read the full instructions of one skill by name. Use the exact name returned by list_skills before applying its guidance.',
    parameters: object({
      name: { type: 'string', description: 'Skill name, e.g. ui-design-fundamentals' },
    }, ['name']),
  },
  {
    name: 'inspect_site',
    description: 'Inspect the website in the workspace: pages, asset types, npm scripts and broken local references. Use before and after building a site so you know what the site actually needs.',
    parameters: object({}),
  },
  {
    name: 'browser',
    description: 'Persistent real headless Chromium for this project. The browser stays alive for the lifetime of the workbench: state, cookies and up to 8 tabs survive across chats and server restarts. Use action=open with urls[] to open several sites in parallel; tab_list/tab_switch/tab_close manage tabs; audit verifies UI; interact or mouse/keyboard actions drive the page like a human; screenshot/inspect return DOM, console/network errors and images. OCR is off by default because it is expensive; set ocr=true only when pixel text is essential, or use the image tool. Opens any http(s) URL: public sites, localhost, arbitrary local ports and private LAN addresses. Relative paths are served from this project preview.',
    parameters: object({
      action: { type: 'string', enum: ['audit', 'screenshot', 'inspect', 'interact', 'open', 'tab_open', 'tab_list', 'tabs', 'tab_switch', 'tab_close', 'viewport', 'click', 'fill', 'type', 'press', 'select', 'check', 'uncheck', 'hover', 'scroll', 'wait', 'navigate', 'goto', 'back', 'forward', 'reload', 'read', 'mouse', 'mouse_move', 'mouse_click', 'mousedown', 'mouseup', 'dblclick', 'rightclick', 'wheel', 'keyboard', 'keypress', 'drag', 'delete_screenshot', 'cleanup_screenshots'], description: 'What to do. Default is audit.' },
      url: { type: 'string', description: 'Optional local path, any http(s) URL (public, localhost, private LAN), or project gateway URL. Defaults to the current tab.' },
      urls: { type: 'array', items: { type: 'string' }, description: 'Several URLs to open as new tabs in parallel for action=open.' },
      tab: { type: 'string', description: 'Tab id, 1-based index or URL fragment for tab_switch/tab_close.' },
      id: { type: 'string', description: 'Alternative to tab.' },
      viewport: { type: 'string', enum: ['desktop', 'mobile', 'wide'], description: 'Viewport for all tabs and screenshots. Default is desktop.' },
      fullPage: { type: 'boolean', description: 'Capture the whole page instead of only the viewport. Default false; set true only for an explicit full-page screenshot.' },
      visual: { type: 'boolean', description: 'Skip screenshot, OCR and page facts for action-only calls when false. Default true; use false for fast navigation and interactions.' },
      ocr: { type: 'boolean', description: 'Run OCR on captured screenshots. Default false; set true only when text inside pixels is needed.' },
      name: { type: 'string', description: 'Short name for the screenshot files.' },
      path: { type: 'string', description: 'For delete_screenshot: workspace-relative path from the Screenshot line, e.g. agent-shots/audit-desktop.jpg. Only files inside agent-shots are allowed.' },
      all: { type: 'boolean', description: 'For cleanup_screenshots: delete every screenshot in this project agent-shots folder.' },
      waitMs: { type: 'number', description: 'Milliseconds to wait before capturing, 0-5000 (default 250).' },
      selector: { type: 'string', description: 'CSS selector, text=..., or xpath=... for interactions; with action=screenshot it captures only that element.' },
      value: { type: 'string', description: 'Value for fill/select/navigate, key for press, or ms for wait.' },
      text: { type: 'string', description: 'Text for type, or alternative to value for fill.' },
      key: { type: 'string', description: 'Keyboard key or shortcut for press, e.g. Enter, Tab, Control+A.' },
      x: { type: 'number', description: 'Mouse X coordinate or horizontal wheel delta.' },
      y: { type: 'number', description: 'Mouse Y coordinate or vertical scroll position.' },
      deltaX: { type: 'number', description: 'Horizontal wheel delta.' },
      deltaY: { type: 'number', description: 'Vertical wheel delta.' },
      button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button.' },
      from: { type: 'string', description: 'Source selector for action=drag.' },
      to: { type: 'string', description: 'Target selector for action=drag.' },
      ms: { type: 'number', description: 'Milliseconds for action=wait.' },
      steps: { type: 'array', items: { type: 'object' }, description: 'Ordered interactions for action=interact. Each step has action plus its own selector/value/text/key/x/y/url.' },
    }),
  },
  {
    name: 'browser_script',
    description: 'Run a bounded browser workflow in one call for multi-step tasks. Steps use op=snapshot to list interactive refs, op=act with selector="rN" or CSS/text/xpath selectors, op=assert/verify/expect, op=if, op=loop, op=shot and op=wait. Returns PASS/FAIL with observations, failures and next hints; keep the existing browser tool for single actions and pixel audits.',
    parameters: object({
      goal: { type: 'string', description: 'Short description of what this script must accomplish.' },
      steps: { type: 'array', items: { type: 'object' }, description: 'Ordered steps. Each step has op plus its own fields; default op is act for backwards familiarity.' },
      verify: { type: 'array', items: { type: 'object' }, description: 'Final checks, each with type (url/text/value/exists/absent/visible/enabled/noconsoleerrors/nopageerrors/nofailedrequests), optional selector or ref, and value.' },
      assertions: { type: 'array', items: { type: 'object' }, description: 'Alternative name for final verify checks.' },
      timeoutMs: { type: 'number', description: 'Overall timeout, 1000-120000 (default 45000).' },
    }, ['goal', 'steps']),
  },
  {
    name: 'project_server',
    description: 'Get the two fixed ports assigned to this project: gatewayPort for preview and devPort for its dev server only. Never choose or scan for another port. After starting a dev server on devPort, call action=register with no port (or pass exactly devPort) to expose it through the project gateway; the gateway also detects a responding devPort automatically. Use action=publish to make the gateway public or private, action=stop to stop this project background sandbox containers, and action=detach to return the gateway to static file mode. A port assigned to another project is always rejected.',
    parameters: object({
      action: { type: 'string', enum: ['info', 'register', 'detach', 'stop', 'publish'], description: 'info returns gatewayPort and devPort; register binds the dev server already listening on this project devPort; detach returns the gateway to static file mode; stop removes this project background sandbox containers; publish sets visibility to public or private.' },
      port: { type: 'number', description: 'Optional for action=register. If provided, it must be exactly this project devPort from action=info; otherwise the call is rejected.' },
      visibility: { type: 'string', enum: ['private', 'public'], description: 'Required for action=publish. public lets anyone open the site without signing in; private requires the project owner to sign in.' },
    }),
  },
  {
    name: 'telegram',
    description: 'Open or focus Telegram Web in the persistent project browser so the user can finish login in the preview panel. Reuses an existing Telegram tab instead of creating duplicates. Never ask the user for a phone number, login code or password in chat.',
    parameters: object({
      action: { type: 'string', enum: ['connect'], description: 'connect opens https://web.telegram.org/k/ or focuses the existing Telegram tab.' },
    }),
  },
  {
    name: 'image',
    description: 'Read a local image file in the workspace. Attaches it to the conversation, reports dimensions, and extracts visible text with OCR (Arabic and English). Use this for jpg, png, webp, gif, svg, avif and bmp files instead of opening them in the browser.',
    parameters: object({
      path: { type: 'string', description: 'Workspace-relative image path, e.g. agent-shots/audit-desktop.jpg' },
      ocr: { type: 'boolean', description: 'Run OCR on this image. Default true; set false for a fast visual-only preview.' },
    }, ['path']),
  },
  {
    name: 'generate_image',
    description: 'Generate a new image from a text prompt and save it in the workspace. Always uses the active chat provider and its selected model, with that provider\'s API key; no separate image provider or fallback provider is used. Returns a preview and the saved file path. Use this whenever the user asks to create, draw or generate an image.',
    parameters: object({
      prompt: { type: 'string', description: 'Detailed description of the image to create.' },
      output: { type: 'string', description: 'Workspace-relative output filename. Default agent-images/<timestamp>-<prompt>.png. Use png, jpg, jpeg, webp or gif.' },
      size: { type: 'string', description: 'Image size such as 1024x1024 or 1024x768. Default 1024x1024.' },
      quality: { type: 'string', description: 'Optional provider-specific quality setting.' },
      style: { type: 'string', description: 'Optional provider-specific style setting.' },
    }, ['prompt']),
  },
  {
    name: 'generate_video',
    description: 'Generate a short video from a text prompt and save it in the workspace. Always uses the active chat provider and its selected model, with that provider\'s API key; no separate video provider, model override or fallback provider is used. Pollinations-compatible active providers use the direct video API; other active providers use POST /videos with task polling. Returns a playable preview and the saved file path. Use this whenever the user asks to generate, create or make a video.',
    parameters: object({
      prompt: { type: 'string', description: 'Detailed description of the video to create.' },
      output: { type: 'string', description: 'Workspace-relative output filename. Default agent-videos/<timestamp>-<prompt>.mp4. Use mp4 or webm.' },
      duration: { type: 'number', description: 'Video duration in seconds, 1-30. Default 4.' },
      size: { type: 'string', description: 'Optional output size in WxH or W:H form, for example 1280x720 or 16:9. Used by /videos providers.' },
      resolution: { type: 'string', description: 'Optional resolution token for /videos providers, for example 720p or 1080p.' },
    }, ['prompt']),
  },
  {
    name: 'music',
    description: 'Generate a music track from a text prompt and save it in the workspace. Uses the configured AIRFORCE_API_KEY music API. Returns a playable preview and the saved file path. Use this whenever the user asks for music, a song, a beat or an audio track.',
    parameters: object({
      prompt: { type: 'string', description: 'What to create, e.g. "lofi hip hop, rainy night, mellow piano". Include mood, genre and instruments.' },
      output: { type: 'string', description: 'Workspace-relative output filename. Default track.mp3. Use mp3, wav, ogg, m4a, aac, flac, webm or opus.' },
      model: { type: 'string', description: 'Music model. Default suno-v5.5.' },
      duration_seconds: { type: 'number', description: 'Track length in seconds, 1-600. Default 60.' },
      instrumental: { type: 'boolean', description: 'Generate an instrumental track with no vocals. Default true.' },
    }, ['prompt']),
  },
  {
    name: 'gmail',
    description: 'Use the Gmail account connected through Settings → Connections with Google OAuth. Read-only: check the account, search/list messages and read a message by id. If Gmail is not connected, tell the user to connect it in Settings rather than asking for a password.',
    parameters: object({
      action: { type: 'string', enum: ['profile', 'list', 'read'], description: 'profile checks the connected account; list searches messages; read returns one message body.' },
      query: { type: 'string', description: 'Gmail search query for action=list, e.g. is:unread newer_than:7d' },
      maxResults: { type: 'number', description: 'Maximum messages for action=list, 1-20 (default 8)' },
      messageId: { type: 'string', description: 'Required for action=read; use an id from action=list' },
    }, ['action']),
  },
  {
    name: 'ask_user',
    description: 'Ask the user structured questions before starting or when a decision is needed. Renders as interactive choice cards in chat and Orb Studio. Write every prompt, option, description, title and placeholder in the current user language. Include 2-5 focused questions; make the last one type=text so the user can add anything else. Mark the best default option with recommended=true.',
    parameters: object({
      title: { type: 'string', description: 'Short heading for the question card, in the conversation language' },
      description: { type: 'string', description: 'One sentence in the same language explaining why these answers are needed' },
      language: { type: 'string', enum: ['ar', 'en'], description: 'ar for Arabic users, en otherwise. Must match the question text.' },
      questions: {
        type: 'array',
        description: 'Ordered questions. The last one should be type=text for free-form input.',
        items: object({
          id: { type: 'string', description: 'Stable short key such as goal, scope, stack or notes' },
          type: { type: 'string', enum: ['choice', 'text'], description: 'choice for selectable options, text for free answer' },
          prompt: { type: 'string', description: 'The question text' },
          help: { type: 'string', description: 'Optional clarification below the question' },
          placeholder: { type: 'string', description: 'Placeholder for type=text' },
          required: { type: 'boolean', description: 'Whether an answer is required. Default true.' },
          multi: { type: 'boolean', description: 'Allow multiple choices for type=choice' },
          options: {
            type: 'array',
            description: 'Choices for type=choice',
            items: object({
              label: { type: 'string', description: 'Visible choice label' },
              description: { type: 'string', description: 'Short explanation of the choice' },
              recommended: { type: 'boolean', description: 'Mark the suggested default choice' },
              value: { type: 'string', description: 'Optional stored value; defaults to label' },
            }, ['label']),
          },
        }, ['id', 'type', 'prompt']),
      },
    }, ['questions']),
  },
  {
    name: 'studio_window',
    description: 'Control the local Orb Studio UI windows. Use this when the user asks to open, close, minimize, maximize, restore or move Studio windows, or to show the Orb only. Multiple windows stay visible at once.',
    parameters: object({
      action: { type: 'string', enum: ['open', 'minimize', 'maximize', 'restore', 'move', 'close', 'show-orb'], description: 'Window action. show-orb only reveals the Orb stage.' },
      target: { type: 'string',         enum: ['orb', 'browser', 'files', 'search', 'weather'], description: 'Target window. Not needed for show-orb.' },
      x: { type: 'number', description: 'Optional screen x for action=move' },
      y: { type: 'number', description: 'Optional screen y for action=move' },
    }, ['action']),
  },
  {
    name: 'remember',
    description: 'Store a durable fact about this user: a preference, a correction/lesson, or a project convention. Use it when the fact will help in future conversations. Never store API keys, passwords or secrets.',
    parameters: object({
      kind: { type: 'string', enum: ['preference', 'lesson', 'project'], description: 'What kind of fact this is' },
      text: { type: 'string', description: 'One short, self-contained sentence' },
    }, ['kind', 'text']),
  },
  {
    name: 'update_plan',
    description: 'Set or update the task plan. Call this near the start of a non-trivial task with 3-6 concrete steps, then call it again as steps change. Each step needs a stable id, a text and a status of pending, in_progress or completed.',
    parameters: object({
      steps: {
        type: 'array',
        description: 'Ordered list of plan steps',
        items: object({
          id: { type: 'string', description: 'Stable short id such as "1" or "inspect"' },
          text: { type: 'string', description: 'What this step does' },
          status: { type: 'string', enum: ['pending', 'in_progress', 'completed'], description: 'Current status' },
        }, ['id', 'text', 'status']),
      },
    }, ['steps']),
  },
  {
    name: 'finish_task',
    description: 'Call this ONLY when the whole task is complete and verified. Provide a concise final summary describing what changed and how it was verified. This ends the run.',
    parameters: object({
      summary: { type: 'string', description: 'Final human-readable summary of the completed work' },
    }, ['summary']),
  },
];

export const APPROVAL_TOOLS = new Set(['write_file', 'edit_file', 'edit_lines', 'delete_file', 'create_directory', 'run_command', 'music', 'project_server']);

export interface ToolContext {
  sessionId: string;
  signal: AbortSignal;
  onPlan: (steps: PlanStep[]) => void;
}

function stringArg(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function numberArg(value: unknown, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function truncate(text: string, max = 24_000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n... [truncated ${text.length - max} characters]`;
}

function hasShellCommand(command: string, pattern: string): boolean {
  return new RegExp(`(?:^|[;&|]\\s*)(?:${pattern})\\b`).test(command.toLowerCase());
}

function detectRisk(command: string): 'low' | 'medium' | 'high' {
  if (hasShellCommand(command, 'rm\\s+-[^\\s]*r|rm\\s+-[^\\s]*f|sudo|mkfs|shutdown|reboot|poweroff|halt|chmod\\s+-r|dd\\s+if=|docker\\s+(run|exec)|nsenter|mount|umount|chroot|unshare')
    || /\|+\s*(sh|bash)\b|:()\{/.test(command.toLowerCase())) return 'high';
  if (hasShellCommand(command, 'rm|mv|git\\s+push|npm\\s+(install|i)|pnpm\\s+(install|i)|yarn\\s+add|kill|pkill|docker\\s+rm')) return 'medium';
  return 'low';
}

function terminateProcessGroup(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform !== 'win32') {
    try {
      process.kill(-child.pid, 'SIGKILL');
      return;
    } catch {
      // Fall back to killing the shell only.
    }
  }
  child.kill('SIGKILL');
}

async function runBackgroundCommand(
  command: string,
  readyUrl: string,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<ToolOutcome> {
  let invocation;
  try {
    invocation = buildSandboxInvocation(command, true);
  } catch (error) {
    return { ok: false, output: `Could not start sandbox: ${error instanceof Error ? error.message : String(error)}` };
  }
  const logPath = makeRunLogPath();
  const logFd = fs.openSync(logPath, 'a');
  let child: ChildProcess;
  try {
    child = spawn(invocation.command, invocation.args, {
      shell: false,
      detached: process.platform !== 'win32',
      cwd: lexicalRoot(),
      env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', logFd, logFd],
    });
  } catch (error) {
    fs.closeSync(logFd);
    return { ok: false, output: `Failed to start background command: ${error instanceof Error ? error.message : String(error)}` };
  }
  fs.closeSync(logFd);
  const header = `Sandbox container: ${invocation.name}\nLog: ${logPath}\nCommand: ${command}`;
  const started = await new Promise<{ ok: boolean; detail: string }>((resolve) => {
    let settled = false;
    const finish = (ok: boolean, detail: string) => {
      if (settled) return;
      settled = true;
      resolve({ ok, detail });
    };
    child.once('error', (error) => finish(false, error.message));
    child.once('close', (code) => finish(code === 0, `docker exited with code ${code ?? -1}`));
  });
  let logTail = '';
  try {
    logTail = fs.readFileSync(logPath, 'utf8').slice(-4000);
  } catch {
    logTail = '(log unavailable)';
  }
  if (!started.ok) {
    stopContainer(invocation.name);
    return { ok: false, output: `${header}\n${started.detail}\n${logTail}${commandDiagnostics(command, logTail, false)}` };
  }
  registerContainer(invocation.key, invocation.name);
  child.unref();

  if (!readyUrl) {
    return { ok: true, output: `${header}\nNo readyUrl supplied; command started detached.` };
  }

  const ready = await waitUntilReady(readyUrl, timeoutMs, signal);
  if (ready.ok) {
    return { ok: true, output: `${header}\nReady URL: ${readyUrl} (${ready.detail})` };
  }
  stopContainer(invocation.name);
  unregisterContainer(invocation.key, invocation.name);
  let readyLogTail = logTail;
  try {
    readyLogTail = fs.readFileSync(logPath, 'utf8').slice(-4000);
  } catch {
    readyLogTail = '(log unavailable)';
  }
  return {
    ok: false,
    output: `${header}\n${ready.detail}\n${readyLogTail}${commandDiagnostics(command, readyLogTail, false)}`,
  };
}

async function runCommand(
  command: string,
  timeoutMs: number,
  signal: AbortSignal,
  background = false,
  readyUrl = '',
): Promise<ToolOutcome> {
  if (background) return runBackgroundCommand(command, readyUrl, timeoutMs, signal);
  let invocation;
  try {
    invocation = buildSandboxInvocation(command, false);
  } catch (error) {
    return { ok: false, output: `Could not start sandbox: ${error instanceof Error ? error.message : String(error)}` };
  }
  return new Promise<ToolOutcome>((resolve) => {
    const child = spawn(invocation.command, invocation.args, {
      shell: false,
      detached: process.platform !== 'win32',
      cwd: lexicalRoot(),
      env: { ...process.env, CI: '1', FORCE_COLOR: '0' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;
    let truncated = false;
    let timer: NodeJS.Timeout | undefined;

    const terminate = () => {
      terminateProcessGroup(child);
      stopContainer(invocation.name);
    };

    const append = (chunk: Buffer) => {
      if (truncated) return;
      if (output.length + chunk.length > 200_000) {
        output += chunk.toString('utf8').slice(0, Math.max(0, 200_000 - output.length));
        truncated = true;
        terminate();
        return;
      }
      output += chunk.toString('utf8');
    };

    const finish = (code: number | null, signalName: NodeJS.Signals | null, error?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      stopContainer(invocation.name);
      const suffix = truncated ? '\n[output truncated]' : '';
      const meta = signalName ? ` [terminated by ${signalName}]` : '';
      const raw = `${output}${suffix}${meta}${error ? `\n${error.message}` : ''}`;
      const ok = code === 0;
      const text = raw + commandDiagnostics(command, raw, ok);
      resolve({ ok, output: truncate(text || `(no output, exit code ${code ?? -1})`) });
    };

    const onAbort = () => terminate();
    timer = setTimeout(terminate, Math.min(Math.max(timeoutMs, 1000), 600_000));
    signal.addEventListener('abort', onAbort);
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.on('error', (error) => finish(-1, null, error));
    child.on('close', (code, signalName) => finish(code, signalName));
  });
}

function applyEdit(content: string, oldText: string, newText: string, replaceAll: boolean): string | null {
  if (oldText.length === 0) return null;
  if (replaceAll) return content.split(oldText).join(newText);
  const index = content.indexOf(oldText);
  if (index === -1) return null;
  return content.slice(0, index) + newText + content.slice(index + oldText.length);
}

function formatLines(lines: DiffLine[]): string {
  return lines
    .map((line) => {
      const sign = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' ';
      return `${sign} ${line.text}`;
    })
    .join('\n');
}

export async function buildApprovalPayload(call: ToolCall, sessionId: string): Promise<ApprovalPayload | null> {
  const args = call.args || {};
  if (!APPROVAL_TOOLS.has(call.name)) return null;

  if (call.name === 'run_command') {
    const command = stringArg(args.command);
    const background = args.background === true;
    const readyUrl = stringArg(args.readyUrl);
    return {
      sessionId,
      toolCallId: call.id,
      tool: call.name,
      description: stringArg(args.reason) || (background ? 'Start a background server' : 'Run a shell command'),
      risk: detectRisk(command),
      preview: {
        kind: 'command',
        command: background ? `${command}${readyUrl ? `  # ready: ${readyUrl}` : '  # background'}` : command,
        cwd: relativeDisplay(lexicalRoot()),
      },
    };
  }

  if (call.name === 'music') {
    const output = stringArg(args.output, 'track.mp3') || 'track.mp3';
    const detail = [
      `Generate ${stringArg(args.duration_seconds, '60') || '60'}s of music with ${stringArg(args.model, 'suno-v5.5') || 'suno-v5.5'}`,
      args.instrumental === false ? 'with vocals' : 'instrumental',
      `Save to ${output}`,
      `Prompt: ${stringArg(args.prompt)}`,
    ].join('\n');
    return {
      sessionId,
      toolCallId: call.id,
      tool: call.name,
      description: stringArg(args.reason) || 'Generate a music track',
      risk: 'low',
      preview: { kind: 'text', text: detail },
    };
  }

  if (call.name === 'project_server') {
    if (stringArg(args.action, 'info') !== 'publish' || stringArg(args.visibility, 'private') !== 'public') return null;
    return {
      sessionId,
      toolCallId: call.id,
      tool: call.name,
      description: 'Make the project preview gateway public (anyone can open it without signing in)',
      risk: 'medium',
      preview: { kind: 'text', text: 'Visibility: public' },
    };
  }

  if (call.name === 'create_directory') {
    const target = resolveSafe(stringArg(args.path));
    return {
      sessionId,
      toolCallId: call.id,
      tool: call.name,
      description: `Create directory ${relativeDisplay(target)}`,
      risk: 'low',
      preview: { kind: 'text', text: relativeDisplay(target) },
    };
  }

  if (call.name === 'delete_file') {
    const target = resolveSafe(stringArg(args.path));
    let info = relativeDisplay(target);
    try {
      const stat = fs.statSync(target);
      info = `${relativeDisplay(target)} (${stat.size} bytes)`;
    } catch {
      // File may not exist; the executor will report that.
    }
    return {
      sessionId,
      toolCallId: call.id,
      tool: call.name,
      description: stringArg(args.reason) || `Delete ${relativeDisplay(target)}`,
      risk: 'medium',
      preview: { kind: 'text', text: info },
    };
  }

  const target = resolveSafe(stringArg(args.path));
  let before = '';
  try {
    before = readTextFile(target);
  } catch {
    before = '';
  }

  let after: string;
  let description: string;
  if (call.name === 'write_file') {
    after = stringArg(args.content);
    description = stringArg(args.reason) || (before ? `Rewrite ${relativeDisplay(target)}` : `Create ${relativeDisplay(target)}`);
  } else if (call.name === 'edit_lines') {
    const lines = before.split('\n');
    const startLine = Math.floor(numberArg(args.startLine, 0));
    const endLine = Math.floor(numberArg(args.endLine, startLine));
    if (startLine < 1 || endLine < startLine || endLine > lines.length) {
      throw new Error(`Invalid line range ${startLine}-${endLine} for ${relativeDisplay(target)}.`);
    }
    after = [
      ...lines.slice(0, startLine - 1),
      ...stringArg(args.newText).split('\n'),
      ...lines.slice(endLine),
    ].join('\n');
    description = stringArg(args.reason) || `Edit ${relativeDisplay(target)} lines ${startLine}-${endLine}`;
  } else {
    const oldText = stringArg(args.oldText);
    const newText = stringArg(args.newText);
    const result = applyEdit(before, oldText, newText, args.replaceAll === true);
    if (result === null) throw new Error(`oldText was not found in ${relativeDisplay(target)}. Read the file first.`);
    after = result;
    description = stringArg(args.reason) || `Edit ${relativeDisplay(target)}`;
  }

  return {
    sessionId,
    toolCallId: call.id,
    tool: call.name,
    description,
    risk: 'low',
    preview: {
      kind: 'diff',
      path: relativeDisplay(target),
      lines: diffLines(before, after).slice(0, 300),
      isNew: before === '',
    },
  };
}

export async function executeTool(call: ToolCall, context: ToolContext): Promise<ToolOutcome> {
  const args = call.args || {};
  try {
    switch (call.name) {
      case 'list_files': {
        const target = resolveSafe(stringArg(args.path, '.') || '.');
        const stat = fs.statSync(target);
        if (!stat.isDirectory()) {
          return { ok: true, output: `${relativeDisplay(target)}\n(file, ${stat.size} bytes)` };
        }
        const entries = buildTree(relativeDisplay(target), Math.min(Math.max(numberArg(args.maxDepth, 3), 1), 6));
        const lines: string[] = [];
        const walk = (items: typeof entries, indent: string) => {
          for (const item of items) {
            lines.push(`${indent}${item.type === 'dir' ? '[dir] ' : '[file]'} ${item.name}${item.size !== undefined ? ` (${item.size} B)` : ''}`);
            if (item.children) walk(item.children, `${indent}  `);
          }
        };
        walk(entries, '');
        return { ok: true, output: lines.length ? truncate(lines.join('\n')) : '(empty directory)' };
      }
      case 'read_file': {
        const target = resolveSafe(stringArg(args.path));
        const MAX_READ_BYTES = 512 * 1024;
        const raw = fs.readFileSync(target);
        const truncated = raw.length > MAX_READ_BYTES;
        const content = raw.subarray(0, MAX_READ_BYTES).toString('utf8');
        const allLines = content.split('\n');
        const offset = Math.max(1, numberArg(args.offset, 1));
        const limit = Math.max(1, numberArg(args.limit, allLines.length || 1));
        const slice = allLines.slice(offset - 1, offset - 1 + limit);
        const numbered = slice.map((line, i) => `${String(offset + i).padStart(4, ' ')} | ${line}`).join('\n');
        const notice = truncated ? `\n[truncated after ${MAX_READ_BYTES} bytes; use offset/limit or grep to inspect more]` : '';
        return { ok: true, output: `File: ${relativeDisplay(target)} (${allLines.length} lines${truncated ? ' shown' : ''})\n${numbered}${notice}` };
      }
      case 'write_file': {
        const target = resolveSafe(stringArg(args.path));
        const after = stringArg(args.content);
        let before = '';
        try {
          before = fs.readFileSync(target, 'utf8');
        } catch {
          before = '';
        }
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, after, 'utf8');
        return { ok: true, output: `Wrote ${relativeDisplay(target)} (${after.length} characters)`, diff: diffLines(before, after).slice(0, 300) };
      }
      case 'edit_file': {
        const target = resolveSafe(stringArg(args.path));
        const content = readTextFile(target);
        const result = applyEdit(content, stringArg(args.oldText), stringArg(args.newText), args.replaceAll === true);
        if (result === null) return { ok: false, output: `oldText was not found in ${relativeDisplay(target)}. Read the file first.` };
        if (result === content) return { ok: true, output: 'No change: newText matches oldText.' };
        fs.writeFileSync(target, result, 'utf8');
        return { ok: true, output: `Edited ${relativeDisplay(target)}`, diff: diffLines(content, result).slice(0, 300) };
      }
      case 'edit_lines': {
        const target = resolveSafe(stringArg(args.path));
        const content = readTextFile(target);
        const lines = content.split('\n');
        const startLine = Math.floor(numberArg(args.startLine, 0));
        const endLine = Math.floor(numberArg(args.endLine, startLine));
        if (startLine < 1 || endLine < startLine || endLine > lines.length) {
          return {
            ok: false,
            output: `Invalid line range ${startLine}-${endLine} for ${relativeDisplay(target)} (${lines.length} lines).`,
          };
        }
        const replacement = stringArg(args.newText).split('\n');
        const result = [
          ...lines.slice(0, startLine - 1),
          ...replacement,
          ...lines.slice(endLine),
        ].join('\n');
        if (result === content) return { ok: true, output: 'No change: newText matches the selected lines.' };
        fs.writeFileSync(target, result, 'utf8');
        return {
          ok: true,
          output: `Edited ${relativeDisplay(target)} lines ${startLine}-${endLine}`,
          diff: diffLines(content, result).slice(0, 300),
        };
      }
      case 'delete_file': {
        const target = resolveSafe(stringArg(args.path));
        fs.unlinkSync(target);
        return { ok: true, output: `Deleted ${relativeDisplay(target)}` };
      }
      case 'create_directory': {
        const target = resolveSafe(stringArg(args.path));
        fs.mkdirSync(target, { recursive: true });
        return { ok: true, output: `Created directory ${relativeDisplay(target)}` };
      }
      case 'run_command': {
        return runCommand(
          stringArg(args.command),
          numberArg(args.timeout, args.readyUrl ? 30_000 : 120_000),
          context.signal,
          args.background === true,
          stringArg(args.readyUrl),
        );
      }
      case 'search_files': {
        const matches = searchFiles(
          stringArg(args.query),
          stringArg(args.path, '.') || '.',
          stringArg(args.filePattern),
          Math.min(Math.max(numberArg(args.maxResults, 80), 1), 300),
        );
        if (!matches.length) return { ok: true, output: 'No matches found.' };
        return { ok: true, output: truncate(matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n')) };
      }
      case 'grep': {
        let matches;
        try {
          matches = searchFiles(
            stringArg(args.pattern),
            stringArg(args.path, '.') || '.',
            stringArg(args.filePattern),
            Math.min(Math.max(numberArg(args.maxResults, 80), 1), 300),
            true,
            args.caseSensitive === true,
          );
        } catch (error) {
          return { ok: false, output: `Invalid grep pattern: ${error instanceof Error ? error.message : String(error)}` };
        }
        if (!matches.length) return { ok: true, output: 'No matches found.' };
        return { ok: true, output: truncate(matches.map((m) => `${m.path}:${m.line}: ${m.text}`).join('\n')) };
      }
      case 'web_search':
        return webSearch(stringArg(args.query), numberArg(args.maxResults, 6), context.signal);
      case 'web_fetch':
        return webFetch(stringArg(args.url), numberArg(args.maxChars, 12_000), context.signal);
      case 'list_skills':
        return listSkills();
      case 'read_skill':
        return readSkill(stringArg(args.name));
      case 'inspect_site':
        return inspectSite();
      case 'project_server': {
        const userId = currentUserId();
        const projectId = currentProjectId();
        if (!userId || !projectId) return { ok: false, output: 'Open a project before using project_server.' };
        try {
          const action = stringArg(args.action, 'info');
          if (action === 'register') {
            const port = args.port === undefined ? undefined : numberArg(args.port, 0);
            const info = await registerProjectUpstream(userId, projectId, port);
            return { ok: true, output: `Gateway port ${info.port} now serves ${info.url} from this project's assigned dev port ${info.upstreamPort}. No other port is reachable for this project.` };
          }
          if (action === 'detach') {
            const info = clearProjectUpstream(userId, projectId);
            return { ok: true, output: info ? `Gateway port ${info.port} is back to static preview mode. Dev port ${info.devPort} remains assigned to this project only.` : 'No gateway found.' };
          }
          if (action === 'publish') {
            const visibility = stringArg(args.visibility, 'private');
            if (visibility !== 'private' && visibility !== 'public') return { ok: false, output: 'Use visibility=public or visibility=private.' };
            const info = setProjectGatewayVisibility(userId, projectId, visibility) || await ensureProjectGateway(userId, projectId);
            return { ok: true, output: visibility === 'public'
              ? `Gateway ${info.url} is public. Anyone can open it without signing in; it stays bound while Agent Workbench runs.`
              : `Gateway ${info.url} is private. Only you can open it after signing in.` };
          }
          if (action === 'stop') {
            const stopped = stopProjectContainers(userId, projectId);
            clearProjectUpstream(userId, projectId);
            return { ok: true, output: `Stopped ${stopped} background sandbox container${stopped === 1 ? '' : 's'} for this project.` };
          }
          const info = projectGatewayInfo(userId, projectId) || await ensureProjectGateway(userId, projectId);
          return { ok: true, output: `Gateway port: ${info.port} (${info.url}). Assigned dev port: ${info.devPort} (this project only). ${info.upstreamPort
            ? `Currently proxying dev port ${info.upstreamPort}.`
            : 'Currently serving static project files. Start the dev server on the assigned dev port, then call project_server register.'}` };
        } catch (error) {
          return { ok: false, output: error instanceof Error ? error.message : String(error) };
        }
      }
      case 'telegram': {
        try {
          const action = stringArg(args.action, 'connect');
          if (action !== 'connect') return { ok: false, output: 'Use telegram action=connect.' };
          const result = await openOrFocusBrowserUrl('https://web.telegram.org/k/', 'web.telegram.org');
          return { ok: true, output: result.reused
            ? `Telegram Web is already open in tab ${result.tabId} and is now focused. Ask the user to finish any login step in the preview panel; never request codes or passwords in chat.`
            : `Telegram Web is open in tab ${result.tabId}. Ask the user to finish login in the preview panel; never request codes or passwords in chat.` };
        } catch (error) {
          return { ok: false, output: error instanceof Error ? error.message : String(error) };
        }
      }
      case 'browser':
        return browserTool(args, context.signal);
      case 'browser_script':
        return browserScriptTool(args, context.signal);
      case 'image':
        return imageTool(args);
      case 'generate_image':
        return generateImageTool(args, context.signal);
      case 'generate_video':
        return generateVideoTool(args, context.signal);
      case 'music':
        return musicTool(args, context.signal);
      case 'gmail':
        return gmailTool(call);
      case 'remember': {
        const kind = args.kind === 'lesson' || args.kind === 'project' ? args.kind : 'preference';
        const note = addMemory(kind, stringArg(args.text));
        return note
          ? { ok: true, output: `Remembered (${note.kind}): ${note.text}` }
          : { ok: false, output: 'Nothing was stored. Use one short fact without secrets.' };
      }
      case 'update_plan': {
        const raw = Array.isArray(args.steps) ? args.steps : [];
        const steps: PlanStep[] = raw.slice(0, 12).map((item, index) => {
          const step = item as Record<string, unknown>;
          const status = step.status === 'completed' || step.status === 'in_progress' ? step.status : 'pending';
          return { id: stringArg(step.id, String(index + 1)), text: stringArg(step.text), status };
        });
        context.onPlan(steps);
        const summary = steps.map((s) => `- [${s.status === 'completed' ? 'x' : ' '}] ${s.text}`).join('\n');
        return { ok: true, output: `Plan updated:\n${summary}` };
      }
      case 'finish_task':
        return { ok: true, output: 'Task marked complete.' };
      default:
        return { ok: false, output: `Unknown tool: ${call.name}` };
    }
  } catch (error) {
    return { ok: false, output: `Tool error: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function approvalPreviewText(preview: ApprovalPayload['preview']): string {
  if (preview.kind === 'diff') return formatLines(preview.lines);
  if (preview.kind === 'command') return `$ ${preview.command}\ncwd: ${preview.cwd}`;
  return preview.text;
}

export function approvalMode(): 'always' | 'auto' | 'readonly' {
  return getSettings().approvalMode;
}
