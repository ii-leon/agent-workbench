import { memo, useState } from 'react';
import {
  BookOpen,
  Brain,
  Camera,
  ChevronDown,
  CircleCheck,
  CircleHelp,
  Clock3,
  FilePlus2,
  FileText,
  Film,
  FolderPlus,
  FolderSearch,
  Globe2,
  Image as ImageIcon,
  LayoutDashboard,
  ListChecks,
  Loader2,
  Music2,
  PencilLine,
  Search,
  Terminal,
  Trash2,
  WandSparkles,
  Wrench,
  X,
} from 'lucide-react';
import type { ApprovalDecision, DiffLine, QuestionAnswers, StoredMessage } from '../types';
import { AgentMascot, type OrbMood } from './AgentMascot';
import ApprovalCard from './ApprovalCard';
import QuestionCard from './QuestionCard';

const ICONS: Record<string, typeof FileText> = {
  read_file: FileText,
  write_file: FilePlus2,
  edit_file: PencilLine,
  edit_lines: PencilLine,
  delete_file: Trash2,
  create_directory: FolderPlus,
  run_command: Terminal,
  search_files: Search,
  grep: Search,
  list_files: FolderSearch,
  update_plan: ListChecks,
  finish_task: CircleCheck,
  web_search: Search,
  web_fetch: Globe2,
  list_skills: BookOpen,
  read_skill: BookOpen,
  inspect_site: LayoutDashboard,
  browser: Camera,
  image: ImageIcon,
  generate_image: WandSparkles,
  generate_video: Film,
  music: Music2,
  ask_user: CircleHelp,
  remember: Brain,
};

function toolGroup(toolName: string | undefined): string {
  if (!toolName) return 'agent';
  if (['read_file', 'list_files', 'search_files', 'grep', 'inspect_site', 'web_fetch', 'web_search', 'list_skills', 'read_skill', 'image', 'browser'].includes(toolName)) return 'inspect';
  if (['write_file', 'edit_file', 'edit_lines', 'delete_file', 'create_directory'].includes(toolName)) return 'change';
  if (toolName === 'run_command') return 'execute';
  if (['generate_image', 'generate_video', 'music'].includes(toolName)) return 'create';
  return 'agent';
}

function pendingLabel(toolName: string | undefined): string {
  switch (toolName) {
    case 'write_file': return 'Preparing write';
    case 'edit_file':
    case 'edit_lines': return 'Preparing edit';
    case 'delete_file': return 'Preparing delete';
    case 'create_directory': return 'Preparing folder';
    case 'run_command': return 'Preparing command';
    case 'read_file': return 'Preparing read';
    case 'list_files': return 'Reading workspace';
    case 'search_files':
    case 'grep': return 'Preparing search';
    case 'web_search': return 'Searching web';
    case 'web_fetch': return 'Fetching page';
    case 'list_skills':
    case 'read_skill': return 'Loading skills';
    case 'inspect_site': return 'Inspecting site';
    case 'browser': return 'Controlling browser';
    case 'image': return 'Reading image';
    case 'generate_image': return 'Generating image';
    case 'generate_video': return 'Generating video';
    case 'music': return 'Generating audio';
    case 'update_plan': return 'Updating plan';
    case 'finish_task': return 'Finishing';
    case 'ask_user': return 'Asking questions';
    case 'remember': return 'Saving memory';
    default: return 'Running';
  }
}

function doneLabel(toolName: string | undefined): string {
  switch (toolName) {
    case 'read_file': return 'Read complete';
    case 'write_file': return 'Write complete';
    case 'edit_file':
    case 'edit_lines': return 'Edit complete';
    case 'delete_file': return 'Delete complete';
    case 'create_directory': return 'Folder created';
    case 'run_command': return 'Command complete';
    case 'list_files': return 'Workspace read';
    case 'search_files':
    case 'grep': return 'Search complete';
    case 'web_search': return 'Web search complete';
    case 'web_fetch': return 'Page fetched';
    case 'list_skills':
    case 'read_skill': return 'Skills loaded';
    case 'inspect_site': return 'Site inspected';
    case 'browser': return 'Browser action complete';
    case 'image': return 'Image read';
    case 'generate_image': return 'Image generated';
    case 'generate_video': return 'Video generated';
    case 'music': return 'Audio generated';
    case 'update_plan': return 'Plan updated';
    case 'finish_task': return 'Task finished';
    case 'ask_user': return 'Answers received';
    case 'remember': return 'Memory saved';
    default: return 'Completed';
  }
}

function formatDuration(ms: number): string {
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.max(1, Math.round(ms))} ms`;
}

function argSummary(args: Record<string, unknown> | undefined): string {
  if (!args) return '';
  for (const key of ['prompt', 'path', 'command', 'query', 'url', 'name', 'action', 'viewport', 'summary']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 110);
  }
  if (Array.isArray(args.steps)) return `${args.steps.length} steps`;
  return '';
}

function DiffView({ lines }: { lines: DiffLine[] }) {
  const additions = lines.filter((line) => line.type === 'add').length;
  const removals = lines.filter((line) => line.type === 'remove').length;
  return (
    <div className="trace-diff">
      <div className="trace-diff-head">
        <span>Change set</span>
        <span className="trace-diff-count">+{additions} / -{removals}</span>
      </div>
      <div className="trace-diff-body">
        {lines.length === 0 && <div className="diff-empty">No textual changes.</div>}
        {lines.map((line, index) => (
          <div key={index} className={`trace-diff-row diff-${line.type}`}>
            <span className="trace-diff-sign">{line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '}</span>
            <span className="trace-diff-num">{line.newLine ?? line.oldLine ?? ''}</span>
            <span className="trace-diff-text">{line.text || ' '}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

interface ToolCardProps {
  message: StoredMessage;
  onDecide: (approvalId: string, decision: ApprovalDecision) => void;
  onAnswer: (questionId: string, answers: QuestionAnswers) => void;
}

function ToolCard({ message, onDecide, onAnswer }: ToolCardProps) {
  const diff = message.diff || [];
  const approvalIsDiff = message.approval?.preview.kind === 'diff';
  const startsOpen = message.toolName === 'edit_file' || message.toolName === 'write_file' || message.toolName === 'browser' || message.toolName === 'image' || message.toolOk === false || (approvalIsDiff && message.approval?.status === 'pending');
  const [open, setOpen] = useState(startsOpen);
  const Icon = ICONS[message.toolName || ''] || Wrench;
  const summary = argSummary(message.toolArgs);
  const pendingApproval = message.approval?.status === 'pending';
  const pendingQuestion = message.question?.status === 'pending';
  const hasOutput = Boolean(message.content);
  const hasMedia = Boolean(message.image || message.audio || message.video);
  const hasDetail = diff.length > 0 || hasOutput || hasMedia;
  const toolName = (message.toolName || 'tool').replace(/_/g, ' ');

  const state = pendingQuestion
    ? { label: 'Awaiting answers', className: 'waiting', icon: <Clock3 size={12} /> }
    : pendingApproval
    ? { label: 'Awaiting approval', className: 'waiting', icon: <Clock3 size={12} /> }
    : message.toolOk === false
      ? { label: 'Failed', className: 'failed', icon: <X size={12} /> }
      : !hasOutput && !hasMedia
        ? { label: pendingLabel(message.toolName), className: 'running', icon: <Loader2 size={12} className="spin" /> }
        : { label: doneLabel(message.toolName), className: 'done', icon: <CircleCheck size={12} /> };

  const orbMood: OrbMood = pendingQuestion || pendingApproval ? 'think' : state.className === 'failed' ? 'alert' : state.className === 'running' ? 'play' : 'happy';
  const panelLabel = diff.length > 0 ? 'Change set' : message.toolOk === false ? 'Error output' : 'Tool output';
  const panelMeta = diff.length > 0
    ? `${diff.filter((line) => line.type !== 'context').length} changed`
    : hasOutput
      ? `${message.content!.split('\n').length} lines`
      : 'Media';

  return (
    <div className={`tool-trace ${state.className}`}>
      <button
        type="button"
        className="trace-head"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        disabled={!hasDetail}
      >
        <span className="trace-icon"><AgentMascot size={18} mood={orbMood} track={false} /></span>
        <span className="trace-body">
          <span className="trace-eyebrow"><Icon size={12} />{toolName}<i />{toolGroup(message.toolName)}</span>
          <span className="trace-title" dir="auto">{summary || state.label}</span>
        </span>
        <span className="trace-meta">
          <span className={`trace-status ${state.className}`}>{state.icon}<span>{state.label}</span></span>
          {message.durationMs !== undefined && <span className="trace-time">{formatDuration(message.durationMs)}</span>}
        </span>
        {hasDetail && <ChevronDown size={14} className={`trace-chevron ${open ? 'rotated' : ''}`} />}
      </button>

      {open && hasDetail && (
        <div className="trace-panel">
          <div className="trace-panel-head">
            <span className="trace-panel-dot" />
            <span>{panelLabel}</span>
            <span className="trace-panel-meta">{panelMeta}</span>
          </div>
          {diff.length > 0 && <DiffView lines={diff} />}
          {diff.length === 0 && hasOutput && (
            <pre className={`trace-output ${message.toolOk === false ? 'error' : ''}`} dir="auto">{message.content}</pre>
          )}
          {message.image && message.toolName !== 'generate_image' && (
            <a className="trace-shot" href={message.image} target="_blank" rel="noreferrer">
              <img src={message.image} alt="Browser screenshot" loading="lazy" />
              <span>Browser capture</span>
            </a>
          )}
          {message.audio && (
            <div className="trace-media">
              <audio controls preload="metadata" src={message.audio} />
              <a href={message.audio} download>Audio</a>
            </div>
          )}
          {message.video && (
            <div className="trace-media">
              <video controls playsInline preload="metadata" src={message.video} />
            </div>
          )}
        </div>
      )}

      {(message.approval || message.question) && (
        <div className="trace-interaction">
          {message.approval && (
            <ApprovalCard
              approval={message.approval}
              onDecide={(decision) => onDecide(message.approval!.id, decision)}
            />
          )}
          {message.question && <QuestionCard question={message.question} onAnswer={onAnswer} />}
        </div>
      )}
    </div>
  );
}

export default memo(ToolCard);
