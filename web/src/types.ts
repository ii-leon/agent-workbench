export type ToastTone = 'info' | 'success' | 'error';

export type PlanStatus = 'pending' | 'in_progress' | 'completed';

export interface PlanStep {
  id: string;
  text: string;
  status: PlanStatus;
}

export interface DiffLine {
  type: 'context' | 'add' | 'remove';
  text: string;
  oldLine?: number;
  newLine?: number;
}

export type ApprovalPreview =
  | { kind: 'diff'; path: string; lines: DiffLine[]; isNew: boolean }
  | { kind: 'command'; command: string; cwd: string }
  | { kind: 'text'; text: string };

export type ApprovalDecision = 'approve' | 'reject' | 'approve_all';

export interface QuestionOption {
  label: string;
  description?: string;
  recommended?: boolean;
  value?: string;
}

export interface AskQuestion {
  id: string;
  type: 'choice' | 'text';
  prompt: string;
  help?: string;
  placeholder?: string;
  required?: boolean;
  multi?: boolean;
  options?: QuestionOption[];
}

export interface QuestionPayload {
  sessionId: string;
  toolCallId: string;
  title?: string;
  description?: string;
  language?: 'ar' | 'en';
  questions: AskQuestion[];
}

export type QuestionAnswers = Record<string, string | string[]>;

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface MessageAttachment {
  name: string;
  path: string;
  size: number;
  mime: string;
}

export interface GeneratedMedia {
  id: string;
  kind: 'image' | 'video' | 'audio';
  source: string;
  prompt: string;
  ok?: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
  reasoningTokens?: number;
  provider?: string;
  model?: string;
  costUsd?: number;
  contextLength?: number;
  contextRemaining?: number;
}

export interface UsageSummary {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd?: number;
  contextLength?: number;
  contextRemaining?: number;
  byModel: TokenUsage[];
}

export function formatTokenCount(value?: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}

export function formatCost(value?: number): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  if (value === 0) return '$0';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  return `$${value.toFixed(2)}`;
}

export function usageLabel(usage?: TokenUsage): string {
  if (!usage) return '';
  const parts = [usage.model || usage.provider || 'model'];
  parts.push(`${formatTokenCount(usage.inputTokens)} in`);
  parts.push(`${formatTokenCount(usage.outputTokens)} out`);
  if (usage.totalTokens) parts.push(`${formatTokenCount(usage.totalTokens)} total`);
  if (usage.costUsd !== undefined) parts.push(formatCost(usage.costUsd));
  return parts.join(' · ');
}

export function usageSummaryLabel(summary?: UsageSummary): string {
  if (!summary || !summary.totalTokens) return '';
  const parts = [`${formatTokenCount(summary.totalTokens)} tokens`, `${formatTokenCount(summary.inputTokens)} in`, `${formatTokenCount(summary.outputTokens)} out`];
  if (summary.costUsd !== undefined) parts.push(formatCost(summary.costUsd));
  if (summary.contextLength !== undefined && summary.contextRemaining !== undefined) {
    parts.push(`${formatTokenCount(summary.contextRemaining)}/${formatTokenCount(summary.contextLength)} left`);
  }
  return parts.join(' · ');
}

export function usageSummaryDetail(summary?: UsageSummary): string {
  const base = usageSummaryLabel(summary);
  if (!base) return '';
  const models = summary?.byModel.map((usage) => usageLabel(usage)).filter(Boolean) || [];
  return models.length ? `${base} · ${models.join(' | ')}` : base;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'summary';
  content: string;
  createdAt: number;
  editedAt?: number;
  reasoning?: string;
  toolCalls?: ToolCall[];
  toolName?: string;
  toolCallId?: string;
  toolArgs?: Record<string, unknown>;
  toolOk?: boolean;
  durationMs?: number;
  diff?: DiffLine[];
  image?: string;
  imagePath?: string;
  audio?: string;
  video?: string;
  videoPath?: string;
  attachments?: MessageAttachment[];
  approval?: {
    id: string;
    status: 'pending' | 'approved' | 'rejected';
    risk: 'low' | 'medium' | 'high';
    description: string;
    preview: ApprovalPreview;
  };
  question?: {
    id: string;
    status: 'pending' | 'answered';
    payload: QuestionPayload;
    answers?: QuestionAnswers;
  };
  usage?: TokenUsage;
}

export interface Suggestion {
  label: string;
  text: string;
}

export interface Session {
  id: string;
  code: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  messageCount?: number;
  plan: PlanStep[];
  summary?: string;
  usageSummary?: UsageSummary;
}

export interface AgentEvent {
  type: string;
  sessionId: string;
  [key: string]: unknown;
}

export interface ProviderKeyPublic {
  id: string;
  label: string;
  maskedKey: string;
  hasKey: boolean;
  active: boolean;
  exhausted: boolean;
}

export interface ProviderPublic {
  id: string;
  name: string;
  short: string;
  protocol: 'openai' | 'anthropic' | 'gemini';
  accent: string;
  description: string;
  models: string[];
  supportsThinking: boolean;
  supportsTools?: boolean;
  baseUrl: string;
  model: string;
  maskedKey: string;
  hasKey: boolean;
  keys: ProviderKeyPublic[];
  activeKeyId: string;
  exhaustedKeyIds: string[];
  managed?: boolean;
  sources?: ManagedProviderSourcePublic[];
  expiresAt?: number | null;
}

export interface ManagedProviderSourcePublic {
  id: string;
  label: string;
  models: string[];
}

export interface ManagedProviderKeyPublic {
  id: string;
  label: string;
  maskedKey: string;
  hasKey: boolean;
  blocked: boolean;
}

export interface ManagedProviderSourceAdmin {
  id: string;
  label: string;
  baseUrl: string;
  models: string[];
  apiKeys: ManagedProviderKeyPublic[];
  enabled?: boolean;
}

export interface ManagedProviderAdmin {
  id: string;
  enabled: boolean;
  visible: boolean;
  label: string;
  baseUrl: string;
  models: string[];
  apiKeys: ManagedProviderKeyPublic[];
  sources?: ManagedProviderSourceAdmin[];
  durationDays: number;
  expiresAt: number | null;
  updatedAt?: number;
}

export interface ManagedProviderTestResult {
  id: string;
  label: string;
  ok: boolean;
  blocked: boolean;
  error?: string;
}

export interface UserQuota {
  maxProjects?: number | null;
  maxSessions?: number | null;
  maxTokensHour?: number | null;
  maxTokens5h?: number | null;
  maxTokensDay?: number | null;
  maxTokensMonth?: number | null;
  maxTokensCustom?: number | null;
  customTokensHours?: number | null;
  disabled?: boolean;
}

export interface ModelPolicy {
  pinnedModels: string[];
  hiddenModels: string[];
  disabledProviders: string[];
  quotas: Record<string, UserQuota>;
  updatedAt?: number;
}

export interface PublicSettings {
  activeProvider: string;
  workspaceRoot: string;
  approvalMode: 'always' | 'auto' | 'readonly';
  maxSteps: number;
  temperature: number;
  reasoningBudget: number;
  extraInstructions: string;
  modelPolicy: ModelPolicy;
  presets: ProviderPublic[];
  customProviders: ProviderPublic[];
  freeAgent?: ProviderPublic;
}

export interface SkillInfo {
  name: string;
  description: string;
  source: 'built-in' | 'user';
  tier: 'mandatory' | 'default' | 'admin' | 'user';
  removable: boolean;
  files: string[];
  size: number;
  updatedAt?: number;
}

export interface SkillDetail extends SkillInfo {
  content: string;
}

export interface SkillUploadFile {
  path: string;
  content: string;
  encoding?: 'base64' | 'utf8';
}

export interface SkillInstallResult {
  skill: SkillDetail;
  skills: SkillInfo[];
}

export interface TreeEntry {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
  children?: TreeEntry[];
}

export interface AuthUser {
  id: string;
  username: string;
  role: 'admin' | 'user';
  createdAt: number;
  activeProjectId?: string;
}

export type ProjectPreviewMode = 'auto' | 'always' | 'never';

export type ThemePreference = 'system' | 'light' | 'dark' | 'midnight';

export interface Project {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  previewMode?: ProjectPreviewMode;
}

export interface BrowserFrame {
  type: 'frame' | 'meta';
  data?: string;
  url: string;
  title: string;
  width: number;
  height: number;
  control: 'agent' | 'idle' | 'user';
  tabId: string;
  active: boolean;
  locked?: boolean;
  closed?: boolean;
}

export interface ProjectGateway {
  port: number;
  devPort: number;
  url: string;
  upstreamPort: number | null;
  mode: 'static' | 'proxy';
  visibility: 'private' | 'public';
}

export interface MemoryNote {
  id: string;
  kind: 'preference' | 'lesson' | 'project';
  text: string;
  createdAt: number;
}

export interface AdminUser extends AuthUser {
  usage: { projects: number; sessions: number; memory: number; tokens: number };
  storageBytes?: number;
  quota?: UserQuota;
}

export interface AdminAudit {
  id: string;
  at: number;
  actor: string;
  action: string;
  details?: string;
}

export interface AdminSettingsSummary {
  activeProvider: string;
  workspaceRoot: string;
  approvalMode: 'always' | 'auto' | 'readonly';
  maxSteps: number;
  temperature: number;
  reasoningBudget: number;
  extraInstructions: string;
  providerCount: number;
  customProviderCount: number;
}

export interface AdminOverview {
  users: AdminUser[];
  policy: ModelPolicy;
  settings: AdminSettingsSummary;
  runs: { count: number; active: string[] };
  totals: {
    users: number;
    admins: number;
    projects: number;
    sessions: number;
    tokens: number;
    storageBytes: number;
  };
  uptime: number;
  auditCount: number;
}
