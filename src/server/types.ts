export interface ApiKeyEntry {
  id: string;
  label: string;
  key: string;
}

export interface ProviderSettings {
  apiKey: string;
  apiKeys?: ApiKeyEntry[];
  baseUrl: string;
  model: string;
  enableThinking: boolean;
  retryRateLimits?: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
  thoughtSignature?: string;
}

export interface ToolOutcome {
  ok: boolean;
  output: string;
  diff?: DiffLine[];
  image?: string;
  imagePath?: string;
  audio?: string;
  video?: string;
  videoPath?: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ChatTurn {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  toolOk?: boolean;
  imageData?: { mimeType: string; base64: string };
  reasoning?: string;
  reasoningSignature?: string;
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

export interface ModelPricing {
  inputPerM?: number;
  outputPerM?: number;
  cacheReadPerM?: number;
  cacheWritePerM?: number;
}

export interface ModelMetadata {
  id: string;
  label?: string;
  contextLength?: number;
  maxOutputTokens?: number;
  pricing?: ModelPricing;
  tier?: string;
  family?: string;
}

export interface LLMResult {
  text: string;
  reasoning?: string;
  reasoningSignature?: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage?: Record<string, number>;
}

export type ProviderEvent =
  | { type: 'text_delta'; text: string }
  | { type: 'thinking_delta'; text: string }
  | { type: 'notice'; text: string }
  | { type: 'reset' };

export interface ProviderAdapter {
  id: string;
  chat(
    turns: ChatTurn[],
    tools: ToolDefinition[],
    options: {
      signal: AbortSignal;
      temperature: number;
      thinking: boolean;
      reasoningBudget: number;
    },
    onEvent: (event: ProviderEvent) => void,
  ): Promise<LLMResult>;
}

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

export type ApprovalDecision = 'approve' | 'reject' | 'approve_all';

export type ApprovalPreview =
  | { kind: 'diff'; path: string; lines: DiffLine[]; isNew: boolean }
  | { kind: 'command'; command: string; cwd: string }
  | { kind: 'text'; text: string };

export interface ApprovalPayload {
  sessionId: string;
  toolCallId: string;
  tool: string;
  description: string;
  risk: 'low' | 'medium' | 'high';
  preview: ApprovalPreview;
}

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
  options?: QuestionOption[];
  placeholder?: string;
  required?: boolean;
  multi?: boolean;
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

export interface MessageAttachment {
  name: string;
  path: string;
  size: number;
  mime: string;
}

export interface StoredMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool' | 'summary';
  content: string;
  createdAt: number;
  editedAt?: number;
  reasoning?: string;
  reasoningSignature?: string;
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

export interface RunState {
  status: 'active' | 'retrying';
  startedAt: number;
  retryAt?: number;
  reason?: string;
  attempt?: number;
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
  runState?: RunState;
  usageSummary?: UsageSummary;
}

export type StudioWindowAction = 'open' | 'minimize' | 'maximize' | 'restore' | 'move' | 'close' | 'show-orb';
export type StudioWindowTarget = 'orb' | 'browser' | 'files' | 'search' | 'weather';

export type AgentEvent =
  | { type: 'studio_window'; sessionId: string; action: StudioWindowAction; target?: StudioWindowTarget; x?: number; y?: number; messageId?: string; toolCallId?: string }
  | { type: 'status'; sessionId: string; phase: 'thinking' | 'writing' | 'tool' | 'working' | 'finalizing'; message: string }
  | { type: 'turn_start'; sessionId: string; messageId: string }
  | { type: 'token'; sessionId: string; messageId: string; text: string }
  | { type: 'thinking'; sessionId: string; messageId: string; text: string }
  | { type: 'turn_end'; sessionId: string; messageId: string; text: string; reasoning: string; usage?: TokenUsage }
  | { type: 'stream_reset'; sessionId: string; messageId: string }
  | { type: 'tool_call'; sessionId: string; message: StoredMessage }
  | { type: 'tool_result'; sessionId: string; messageId: string; content: string; ok: boolean; durationMs: number; diff?: DiffLine[]; image?: string; imagePath?: string; audio?: string; video?: string; videoPath?: string }
  | { type: 'approval_request'; sessionId: string; approvalId: string; messageId: string; payload: ApprovalPayload }
  | { type: 'approval_resolved'; sessionId: string; approvalId: string; messageId: string; decision: ApprovalDecision }
  | { type: 'question_request'; sessionId: string; questionId: string; messageId: string; payload: QuestionPayload }
  | { type: 'question_resolved'; sessionId: string; questionId: string; messageId: string; answers: QuestionAnswers }
  | { type: 'plan'; sessionId: string; steps: PlanStep[] }
  | { type: 'notice'; sessionId: string; text: string }
  | { type: 'summary'; sessionId: string; message: StoredMessage }
  | { type: 'done'; sessionId: string; ok: boolean; steps: number; durationMs: number; summary: string }
  | { type: 'error'; sessionId: string; message: string };
