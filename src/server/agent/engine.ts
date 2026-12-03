import fs from 'node:fs';
import { getPreset, getSettings, settingsForProvider } from '../config.js';
import { newId, saveSession } from '../store/sessions.js';
import { resolveSafe } from '../tools/workspace.js';
import { preloadSkillsForTask } from '../tools/skills.js';
import type {
  AgentEvent,
  ApprovalDecision,
  ChatTurn,
  LLMResult,
  PlanStep,
  QuestionAnswers,
  RunState,
  QuestionPayload,
  Session,
  StoredMessage,
  StudioWindowAction,
  StudioWindowTarget,
  ToolCall,
  ToolOutcome,
} from '../types.js';
import { findFallbackProvider, getProvider, getProviderWithModel } from '../providers/index.js';
import {
  RateLimitError,
  isProviderUnavailableError,
  isRateLimitError,
  parseRetryDelayText,
  rateLimitMessage,
} from '../providers/rate-limit.js';
import { APPROVAL_TOOLS, TOOL_DEFINITIONS, buildApprovalPayload, executeTool } from '../tools/index.js';
import { approvals } from './approval.js';
import { questions } from './questions.js';
import { memoryPrompt } from '../memory.js';
import { buildSystemPrompt } from './prompt.js';
import { ensureModels } from '../model-metadata.js';
import { buildStoredUsage } from '../usage.js';

export interface RunOptions {
  session: Session;
  signal: AbortSignal;
  emit: (event: AgentEvent) => void;
}

function imageDataFor(message: StoredMessage): ChatTurn['imageData'] {
  if (!message.imagePath) return undefined;
  try {
    const file = resolveSafe(message.imagePath);
    if (fs.statSync(file).size > 1_500_000) return undefined;
    return { mimeType: 'image/jpeg', base64: fs.readFileSync(file).toString('base64') };
  } catch {
    return undefined;
  }
}

const STUDIO_WINDOW_ACTIONS: StudioWindowAction[] = ['open', 'minimize', 'maximize', 'restore', 'move', 'close', 'show-orb'];
const STUDIO_WINDOW_TARGETS: StudioWindowTarget[] = ['orb', 'browser', 'files', 'search', 'weather'];

type StudioWindowArgs = {
  action: StudioWindowAction;
  target?: StudioWindowTarget;
  x?: number;
  y?: number;
};

function parseStudioWindowArgs(args: Record<string, unknown>): StudioWindowArgs {
  const action = STUDIO_WINDOW_ACTIONS.includes(args.action as StudioWindowAction) ? args.action as StudioWindowAction : 'open';
  const target = STUDIO_WINDOW_TARGETS.includes(args.target as StudioWindowTarget) ? args.target as StudioWindowTarget : undefined;
  const coordinate = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : undefined);
  return { action, target, x: coordinate(args.x), y: coordinate(args.y) };
}

function studioWindowSummary(params: StudioWindowArgs): string {
  const target = params.target ? ` ${params.target}` : '';
  const position = params.action === 'move' && params.x !== undefined && params.y !== undefined ? ` to (${params.x}, ${params.y})` : '';
  return `Orb Studio: ${params.action}${target}${position}`;
}

function buildQuestionPayload(args: Record<string, unknown>, sessionId: string, toolCallId: string, language: 'ar' | 'en'): QuestionPayload {
  const raw = Array.isArray(args.questions) ? args.questions : [];
  const list = raw.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object').map((item, index) => ({
    id: String(item.id || `q${index + 1}`),
    type: item.type === 'text' ? 'text' as const : 'choice' as const,
    prompt: String(item.prompt || 'Question'),
    help: typeof item.help === 'string' ? item.help : undefined,
    placeholder: typeof item.placeholder === 'string' ? item.placeholder : undefined,
    required: item.required !== false,
    multi: Boolean(item.multi),
    options: Array.isArray(item.options)
      ? item.options.filter((option): option is Record<string, unknown> => Boolean(option) && typeof option === 'object').map((option) => ({
          label: String(option.label || ''),
          description: typeof option.description === 'string' ? option.description : undefined,
          recommended: Boolean(option.recommended),
          value: typeof option.value === 'string' ? option.value : undefined,
        }))
      : undefined,
  })).filter((item) => item.prompt);
  if (!list.some((item) => item.type === 'text')) {
    list.push({
      id: 'other',
      type: 'text',
      prompt: language === 'ar' ? 'هل تريد إضافة أي شيء آخر؟' : 'Anything else you want to add?',
      help: language === 'ar' ? 'اكتب أي تفاصيل أو توضيحات إضافية.' : 'Write any extra details or clarifications.',
      placeholder: language === 'ar' ? 'اكتب إجابتك هنا…' : 'Type your answer here…',
      required: false,
      multi: false,
      options: undefined,
    });
  }
  return {
    sessionId,
    toolCallId,
    title: typeof args.title === 'string' ? args.title : (language === 'ar' ? 'أسئلة قبل البدء' : 'Questions before we start'),
    description: typeof args.description === 'string' ? args.description : undefined,
    language,
    questions: list.slice(0, 6),
  };
}

function formatQuestionAnswers(payload: QuestionPayload, answers: QuestionAnswers): string {
  const lines = payload.questions.map((question) => {
    const value = answers[question.id];
    const text = Array.isArray(value) ? value.join(', ') : String(value ?? '').trim();
    return `${question.prompt} → ${text || (payload.language === 'ar' ? '(بدون إجابة)' : '(no answer)')}`;
  });
  return `${payload.language === 'ar' ? 'إجابات المستخدم' : 'User answers'}:\n${lines.join('\n')}`;
}

function resolveInterruptedRequests(session: Session): void {
  let changed = false;
  for (const message of session.messages) {
    if (message.approval?.status === 'pending') {
      message.approval = { ...message.approval, status: 'rejected' };
      changed = true;
      if (message.role === 'tool') {
        message.content = message.content || 'The previous run was interrupted before this action was approved. Choose a safer alternative and continue.';
        message.toolOk = false;
        message.durationMs = message.durationMs || 0;
      }
    }
    if (message.question?.status === 'pending') {
      message.question = { ...message.question, status: 'answered', answers: message.question.answers || {} };
      changed = true;
      if (message.role === 'tool') {
        message.content = message.content || 'The previous run was interrupted before the answer arrived. Continue with the safest interpretation.';
        message.toolOk = false;
        message.durationMs = message.durationMs || 0;
      }
    }
  }
  if (changed) {
    session.updatedAt = Date.now();
    saveSession(session);
  }
}

function toChatTurn(message: StoredMessage): ChatTurn | null {
  if (message.role === 'user') {
    const text = message.content.trim() ? message.content : '(empty message)';
    const attachments = message.attachments || [];
    if (!attachments.length) return { role: 'user', content: text };
    const list = attachments.map((item) => `- ${item.path} (${item.name}, ${item.size} bytes)`).join('\n');
    return { role: 'user', content: `${text}\n\nAttached workspace files:\n${list}` };
  }
  if (message.role === 'tool') {
    const raw = message.content.trim() ? message.content : 'Tool completed without output.';
    const content = raw.length > 6000
      ? `${raw.slice(0, 6000)}\n… [truncated ${raw.length - 6000} characters]`
      : raw;
    return {
      role: 'tool',
      content,
      toolCallId: message.toolCallId,
      toolName: message.toolName,
      toolOk: message.toolOk,
      imageData: imageDataFor(message),
    };
  }
  if (message.role === 'summary') return { role: 'assistant', content: `Task summary: ${message.content}` };
  return {
    role: 'assistant',
    content: message.content.trim() ? message.content : message.toolCalls?.length ? 'Calling tools.' : '(no response)',
    toolCalls: message.toolCalls,
    reasoning: message.reasoning,
    reasoningSignature: message.reasoningSignature,
  };
}

function toolLabel(call: ToolCall): string {
  const args = call.args || {};
  const target = typeof args.path === 'string' ? args.path : typeof args.command === 'string' ? args.command : '';
  return target ? `${call.name} · ${target}` : call.name;
}

export function toolStatusMessage(name: string): string {
  switch (name) {
    case 'write_file': return 'Preparing write…';
    case 'edit_file':
    case 'edit_lines': return 'Preparing edit…';
    case 'delete_file': return 'Preparing delete…';
    case 'create_directory': return 'Preparing folder…';
    case 'run_command': return 'Preparing command…';
    case 'read_file': return 'Preparing read…';
    case 'list_files': return 'Reading workspace…';
    case 'search_files':
    case 'grep': return 'Preparing search…';
    case 'web_search': return 'Searching the web…';
    case 'web_fetch': return 'Fetching page…';
    case 'list_skills':
    case 'read_skill': return 'Loading skills…';
    case 'inspect_site': return 'Inspecting site…';
    case 'browser': return 'Controlling browser…';
    case 'browser_script': return 'Running browser script…';
    case 'image': return 'Reading image…';
    case 'generate_image': return 'Generating image…';
    case 'generate_video': return 'Generating video…';
    case 'update_plan': return 'Updating plan…';
    case 'finish_task': return 'Finishing task…';
    case 'ask_user': return 'Waiting for your answers…';
    case 'remember': return 'Saving what I learned…';
    default: return `Running ${name}…`;
  }
}

const CACHEABLE_TOOLS = new Set([
  'read_file',
  'list_files',
  'search_files',
  'grep',
  'inspect_site',
  'web_fetch',
  'web_search',
  'list_skills',
  'read_skill',
  'image',
]);

function isCacheableCall(call: ToolCall): boolean {
  return CACHEABLE_TOOLS.has(call.name);
}

function cacheKey(call: ToolCall): string {
  return `${call.name}:${JSON.stringify(call.args ?? {})}`;
}

function invalidatesCache(call: ToolCall): boolean {
  return ['write_file', 'edit_file', 'edit_lines', 'delete_file', 'create_directory', 'run_command', 'browser', 'browser_script'].includes(call.name);
}

function formatWait(ms: number): string {
  const total = Math.max(1, Math.ceil(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '', seconds ? `${seconds}s` : ''].filter(Boolean).join(' ');
}

export async function runAgent(options: RunOptions): Promise<void> {
  const { session, signal, emit } = options;
  resolveInterruptedRequests(session);
  let settings = getSettings();
  let provider = getProvider();
  let activeModel = settingsForProvider(provider.id).model || getPreset(provider.id).defaultModel;
  const startedAt = Date.now();
  const toolCache = new Map<string, ToolOutcome>();
  const latestUserText = [...session.messages].reverse().find((message) => message.role === 'user');
  const userLanguage: 'ar' | 'en' = /[\u0600-\u06FF]/.test(String(latestUserText?.content || '')) ? 'ar' : 'en';
  const previousRunState = session.runState;
  const resumedRun = Boolean(previousRunState);
  const baseSystemPrompt = buildSystemPrompt(settings, memoryPrompt(), preloadSkillsForTask(String(latestUserText?.content || '')));
  const systemPrompt = resumedRun
    ? `${baseSystemPrompt}\n\nThe previous run was interrupted (for example by a server restart or a transient provider error). Continue the original task from the latest completed state. Do not repeat work that is already visible in the conversation, and do not stop just because the run resumed.`
    : baseSystemPrompt;
  let maxSteps = Math.max(1, Math.min(settings.maxSteps, 100));
  let autoApprove = false;
  let completed = false;
  let steps = 0;
  let lengthContinuations = 0;
  let providerRetries = 0;
  const unavailableProviders = new Set<string>();
  let finalSummary = '';
  let pendingAssistant: StoredMessage | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  const persist = () => saveSession(session);
  const flushPersist = () => {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    persist();
  };
  const waitWithSignal = (ms: number) => new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Run cancelled.'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error('Run cancelled.'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const setRunState = (state: RunState) => {
    session.runState = state;
    session.updatedAt = Date.now();
    persist();
  };
  const clearRunState = () => {
    delete session.runState;
  };
  const discardStreamedAssistant = () => {
    session.messages = session.messages.filter((message) => message.id !== pendingAssistant?.id);
  };
  const retryBackoff = (attempt: number) => Math.min(60_000 * (2 ** Math.min(Math.max(0, attempt - 1), 4)), 15 * 60_000);
  const retryRun = async (reason: string, delay: number) => {
    const attempt = (session.runState?.attempt || 0) + 1;
    const retryAt = Date.now() + delay;
    setRunState({
      status: 'retrying',
      startedAt: session.runState?.startedAt || startedAt,
      retryAt,
      reason: reason.slice(0, 500),
      attempt,
    });
    emit({
      type: 'status',
      sessionId: session.id,
      phase: 'working',
      message: `Retrying automatically in ${formatWait(delay)} — ${reason.slice(0, 160)}`,
    });
    await waitWithSignal(delay);
    setRunState({
      status: 'active',
      startedAt: session.runState?.startedAt || startedAt,
      attempt,
    });
  };
  const onPlan = (stepsList: PlanStep[]) => {
    session.plan = stepsList;
    session.updatedAt = Date.now();
    emit({ type: 'plan', sessionId: session.id, steps: stepsList });
    persist();
  };

  try {
    emit({ type: 'status', sessionId: session.id, phase: 'thinking', message: 'Reading the workspace and planning…' });

    const resumedRetryAt = session.runState?.status === 'retrying' && Number.isFinite(session.runState.retryAt)
      ? Number(session.runState.retryAt)
      : 0;
    if (resumedRetryAt > Date.now()) {
      const remaining = resumedRetryAt - Date.now();
      emit({
        type: 'status',
        sessionId: session.id,
        phase: 'working',
        message: `Rate limit is still active — waiting ${formatWait(remaining)}, then resuming automatically…`,
      });
      await waitWithSignal(remaining);
    }
    if (resumedRun) {
      emit({
        type: 'status',
        sessionId: session.id,
        phase: 'working',
        message: 'Previous run was interrupted — resuming automatically and continuing the task…',
      });
    }
    setRunState({
      status: 'active',
      startedAt: previousRunState?.startedAt || Date.now(),
      ...(previousRunState?.attempt !== undefined ? { attempt: previousRunState.attempt } : {}),
    });

    while (true) {
      if (signal.aborted) throw new Error('Run cancelled.');
      if (steps >= maxSteps) {
        clearRunState();
        flushPersist();
        emit({
          type: 'done',
          sessionId: session.id,
          ok: false,
          steps,
          durationMs: Date.now() - startedAt,
          summary: `Stopped after ${steps} steps (configured limit). Send another message to continue.`,
        });
        return;
      }
      steps++;
      emit({
        type: 'status',
        sessionId: session.id,
        phase: 'working',
        message: `Step ${steps}`,
      });

      const sourceMessages = session.messages.length > 120
        ? session.messages.filter((message) => message.role === 'summary').concat(session.messages.slice(-120))
        : session.messages;
      const history = sourceMessages.map(toChatTurn).filter((turn): turn is ChatTurn => turn !== null);
      const supportsVision = getPreset(provider.id).supportsVision;
      let lastImage = -1;
      for (let index = history.length - 1; index >= 0; index--) {
        if (history[index].imageData) {
          lastImage = index;
          break;
        }
      }
      history.forEach((turn, index) => {
        if (!supportsVision || index !== lastImage) delete turn.imageData;
      });
      const assistantId = newId();
      const streamedAssistant: StoredMessage = {
        id: assistantId,
        role: 'assistant',
        content: '',
        createdAt: Date.now(),
        reasoning: '',
      };
      pendingAssistant = streamedAssistant;
      session.messages.push(streamedAssistant);
      flushPersist();
      let streamStarted = false;
      const markWriting = () => {
        if (streamStarted) return;
        streamStarted = true;
        emit({ type: 'status', sessionId: session.id, phase: 'writing', message: 'Writing…' });
      };
      emit({ type: 'turn_start', sessionId: session.id, messageId: assistantId });

      let response: LLMResult;
      const toolsEnabled = getPreset(provider.id).supportsTools !== false;
      const availableTools = toolsEnabled ? TOOL_DEFINITIONS : [];
      const capabilityPrompt = toolsEnabled
        ? ''
        : '\n\nPROVIDER CAPABILITY\nThis provider does not support tool calling. Do not request tools or claim tool results. Answer directly from the conversation; if live data or file changes are required, state that clearly and provide the safest text-only next step.';
      try {
        await ensureModels(provider.id);
        response = await provider.chat(
          [{ role: 'system', content: `${systemPrompt}${capabilityPrompt}` }, ...history],
          availableTools,
          {
            signal,
            temperature: settings.temperature,
            thinking: Boolean(settingsForProvider(provider.id, activeModel).enableThinking),
            reasoningBudget: settings.reasoningBudget,
          },
          (event) => {
            if (signal.aborted) return;
            if (event.type === 'text_delta') {
              markWriting();
              streamedAssistant.content += event.text;
              emit({ type: 'token', sessionId: session.id, messageId: assistantId, text: event.text });
            } else if (event.type === 'thinking_delta') {
              markWriting();
              streamedAssistant.reasoning = (streamedAssistant.reasoning || '') + event.text;
              emit({ type: 'thinking', sessionId: session.id, messageId: assistantId, text: event.text });
            } else if (event.type === 'reset') {
              streamedAssistant.content = '';
              streamedAssistant.reasoning = '';
              emit({ type: 'stream_reset', sessionId: session.id, messageId: assistantId });
              flushPersist();
            } else if (event.type === 'notice') {
              emit({ type: 'status', sessionId: session.id, phase: 'working', message: event.text });
            }
          },
        );
      } catch (error) {
        if (signal.aborted) throw error;
        const message = rateLimitMessage(error);
        const closePartialTurn = () => {
          if (streamedAssistant.content || streamedAssistant.reasoning) {
            emit({
              type: 'turn_end',
              sessionId: session.id,
              messageId: assistantId,
              text: streamedAssistant.content,
              reasoning: streamedAssistant.reasoning || '',
            });
          }
          flushPersist();
        };
        if (isProviderUnavailableError(error)) {
          closePartialTurn();
          discardStreamedAssistant();
          steps -= 1;
          let recovered = false;
          if (error.reason === 'model' && error.suggestedModel) {
            const key = `${provider.id}:${error.suggestedModel}`;
            if (!unavailableProviders.has(key)) {
              unavailableProviders.add(key);
              provider = getProviderWithModel(provider.id, error.suggestedModel);
              activeModel = error.suggestedModel;
              emit({
                type: 'status',
                sessionId: session.id,
                phase: 'working',
                message: `Model unavailable — switched to ${error.suggestedModel} and retrying…`,
              });
              persist();
              recovered = true;
            }
          }
          if (!recovered) {
            unavailableProviders.add(provider.id);
            const fallbackId = findFallbackProvider(provider.id, unavailableProviders);
            if (fallbackId) {
              provider = getProviderWithModel(fallbackId);
              activeModel = settingsForProvider(fallbackId).model || getPreset(fallbackId).defaultModel;
              emit({
                type: 'status',
                sessionId: session.id,
                phase: 'working',
                message: `Provider unavailable — switched to ${getPreset(fallbackId).name} and retrying…`,
              });
              persist();
              recovered = true;
            }
          }
          if (recovered) continue;
          const attempt = (session.runState?.attempt || 0) + 1;
          await retryRun(message, retryBackoff(attempt));
          continue;
        }
        if (isRateLimitError(error)) {
          const delay = error instanceof RateLimitError ? error.retryAfterMs : (parseRetryDelayText(message) ?? 60_000);
          closePartialTurn();
          steps -= 1;
          await retryRun(message, delay);
          continue;
        }
        const stalled = /has been running for|timed out|no data received|took longer than/i.test(message);
        if (stalled) {
          closePartialTurn();
          providerRetries += 1;
          emit({
            type: 'status',
            sessionId: session.id,
            phase: 'working',
            message: `Model stalled — resuming automatically (attempt ${providerRetries})…`,
          });
          if (!streamedAssistant.content && !streamedAssistant.reasoning) {
            session.messages = session.messages.filter((item) => item.id !== assistantId);
          }
          steps -= 1;
          if (providerRetries > 8) {
            const attempt = (session.runState?.attempt || 0) + 1;
            await retryRun(message, retryBackoff(attempt));
          } else {
            await waitWithSignal(Math.min(1000 * providerRetries, 8000));
          }
          persist();
          continue;
        }
        closePartialTurn();
        steps -= 1;
        const attempt = (session.runState?.attempt || 0) + 1;
        await retryRun(message, retryBackoff(attempt));
        continue;
      }

      providerRetries = 0;
      if (signal.aborted) throw new Error('Run cancelled.');

      const toolCalls = toolsEnabled ? response.toolCalls : [];
      streamedAssistant.content = response.text;
      streamedAssistant.reasoning = response.reasoning;
      streamedAssistant.reasoningSignature = response.reasoningSignature;
      streamedAssistant.toolCalls = toolCalls;
      const responseModel = settingsForProvider(provider.id, activeModel).model || getPreset(provider.id).defaultModel;
      streamedAssistant.usage = buildStoredUsage(response.usage, provider.id, responseModel);
      flushPersist();
      emit({
        type: 'turn_end',
        sessionId: session.id,
        messageId: assistantId,
        text: response.text,
        reasoning: response.reasoning || '',
        ...(streamedAssistant.usage ? { usage: streamedAssistant.usage } : {}),
      });

      if (!toolCalls.length) {
        if (response.finishReason === 'length' && lengthContinuations < 3) {
          lengthContinuations += 1;
          emit({ type: 'status', sessionId: session.id, phase: 'working', message: 'Response hit the token limit — continuing…' });
          continue;
        }
        finalSummary = response.text || 'The task is complete.';
        completed = true;
        break;
      }

      for (const call of toolCalls) {
        if (signal.aborted) throw new Error('Run cancelled.');

        if (call.name === 'finish_task') {
          emit({ type: 'status', sessionId: session.id, phase: 'finalizing', message: toolStatusMessage('finish_task') });
          finalSummary = typeof call.args?.summary === 'string' ? call.args.summary : response.text || 'Task complete.';
          const summaryMessage: StoredMessage = {
            id: newId(),
            role: 'summary',
            content: finalSummary,
            createdAt: Date.now(),
          };
          session.messages.push(summaryMessage);
          session.summary = finalSummary;
          session.updatedAt = Date.now();
          emit({ type: 'summary', sessionId: session.id, message: summaryMessage });
          persist();
          completed = true;
          break;
        }

        const toolMessageId = call.id || newId();
        const toolMessage: StoredMessage = {
          id: toolMessageId,
          role: 'tool',
          content: '',
          createdAt: Date.now(),
          toolName: call.name,
          toolCallId: call.id,
          toolArgs: call.args,
          toolOk: true,
        };

        let questionAnswers: QuestionAnswers | null = null;
        let questionId = '';
        if (call.name === 'ask_user') {
          const requestedLanguage = call.args.language === 'ar' || call.args.language === 'en' ? call.args.language : userLanguage;
          const payload = buildQuestionPayload(call.args, session.id, call.id, requestedLanguage);
          questionId = `qst_${newId()}`;
          toolMessage.question = { id: questionId, status: 'pending', payload };
          emit({ type: 'tool_call', sessionId: session.id, message: { ...toolMessage } });
          emit({ type: 'status', sessionId: session.id, phase: 'working', message: payload.language === 'ar' ? 'في انتظار إجاباتك…' : 'Waiting for your answers…' });
          session.messages.push(toolMessage);
          persist();
          questionAnswers = await questions.request(questionId, payload, toolMessageId);
          toolMessage.question.status = 'answered';
          toolMessage.question.answers = questionAnswers;
        }

        let decision: ApprovalDecision = 'approve';
        let preflightError = '';
        if (call.name !== 'ask_user' && APPROVAL_TOOLS.has(call.name) && !autoApprove) {
          if (settings.approvalMode === 'readonly') {
            decision = 'reject';
          } else if (settings.approvalMode === 'always') {
            const approvalId = `apr_${newId()}`;
            try {
              const payload = await buildApprovalPayload(call, session.id);
              if (payload) {
                toolMessage.approval = {
                  id: approvalId,
                  status: 'pending',
                  risk: payload.risk,
                  description: payload.description,
                  preview: payload.preview,
                };
                emit({ type: 'tool_call', sessionId: session.id, message: { ...toolMessage } });
                decision = await approvals.request(approvalId, payload, toolMessageId);
                if (decision === 'approve_all') autoApprove = true;
                toolMessage.approval.status = decision === 'reject' ? 'rejected' : 'approved';
              }
            } catch (error) {
              preflightError = `Could not prepare approval: ${error instanceof Error ? error.message : String(error)}`;
              toolMessage.content = preflightError;
              toolMessage.toolOk = false;
              decision = 'reject';
            }
          }
        }

        if (!toolMessage.approval && !questionAnswers && decision !== 'reject') {
          emit({ type: 'tool_call', sessionId: session.id, message: { ...toolMessage } });
        }

        let studioWindowParams: StudioWindowArgs | null = null;
        if (call.name === 'studio_window' && decision !== 'reject') {
          studioWindowParams = parseStudioWindowArgs(call.args);
          emit({
            type: 'studio_window',
            sessionId: session.id,
            messageId: toolMessageId,
            toolCallId: call.id,
            ...studioWindowParams,
          });
        }

        if (!questionAnswers) {
          session.messages.push(toolMessage);
          persist();
        }

        if (signal.aborted) throw new Error('Run cancelled.');
        const started = Date.now();
        let outcome: ToolOutcome;
        if (decision !== 'reject' && call.name !== 'ask_user') {
          emit({ type: 'status', sessionId: session.id, phase: 'tool', message: toolStatusMessage(call.name) });
        }
        if (decision === 'reject') {
          outcome = {
            ok: false,
            output: preflightError || (settings.approvalMode === 'readonly'
              ? 'Action blocked: the workspace is in read-only mode.'
              : 'The user rejected this action. Choose a safer alternative and continue.'),
          };
        } else if (questionAnswers) {
          outcome = { ok: true, output: formatQuestionAnswers(toolMessage.question!.payload, questionAnswers) };
        } else if (studioWindowParams) {
          outcome = { ok: true, output: studioWindowSummary(studioWindowParams) };
        } else {
          const key = cacheKey(call);
          const cached = isCacheableCall(call) ? toolCache.get(key) : undefined;
          if (cached) {
            outcome = {
              ...cached,
              output: `[Cache hit: identical call already returned this result in this run. Reuse it; do not repeat.]\n${cached.output}`,
            };
          } else {
            outcome = await executeTool(call, { sessionId: session.id, signal, onPlan });
            if (isCacheableCall(call) && outcome.ok) toolCache.set(key, outcome);
          }
          if (invalidatesCache(call)) toolCache.clear();
        }
        const durationMs = Date.now() - started;

        toolMessage.content = outcome.output;
        toolMessage.toolOk = outcome.ok;
        toolMessage.durationMs = durationMs;
        if (outcome.diff) toolMessage.diff = outcome.diff;
        if (outcome.image) toolMessage.image = outcome.image;
        if (outcome.imagePath) toolMessage.imagePath = outcome.imagePath;
        if (outcome.audio) toolMessage.audio = outcome.audio;
        if (outcome.video) toolMessage.video = outcome.video;
        if (outcome.videoPath) toolMessage.videoPath = outcome.videoPath;
        session.updatedAt = Date.now();
        emit({
          type: 'tool_result',
          sessionId: session.id,
          messageId: toolMessageId,
          content: outcome.output,
          ok: outcome.ok,
          durationMs,
          diff: outcome.diff,
          image: outcome.image,
          imagePath: outcome.imagePath,
          audio: outcome.audio,
          video: outcome.video,
          videoPath: outcome.videoPath,
        });
        persist();

        if (signal.aborted) throw new Error('Run cancelled.');
      }

      if (completed) break;
      emit({ type: 'status', sessionId: session.id, phase: 'finalizing', message: `Finished step ${steps}, continuing…` });
    }

    clearRunState();
    flushPersist();
    emit({
      type: 'done',
      sessionId: session.id,
      ok: true,
      steps,
      durationMs: Date.now() - startedAt,
      summary: finalSummary,
    });
  } catch (error) {
    if (signal.aborted) {
      clearRunState();
      flushPersist();
      emit({
        type: 'done',
        sessionId: session.id,
        ok: false,
        steps,
        durationMs: Date.now() - startedAt,
        summary: finalSummary,
      });
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[agent] session ${session.id} failed at step ${steps}: ${message}`);
    if (pendingAssistant && !pendingAssistant.content && !pendingAssistant.reasoning) {
      const emptyId = pendingAssistant.id;
      session.messages = session.messages.filter((item) => item.id !== emptyId);
    }
    const attempt = (session.runState?.attempt || 0) + 1;
    const delay = retryBackoff(attempt);
    setRunState({
      status: 'retrying',
      startedAt: session.runState?.startedAt || startedAt,
      retryAt: Date.now() + delay,
      reason: message.slice(0, 500),
      attempt,
    });
    emit({
      type: 'status',
      sessionId: session.id,
      phase: 'working',
      message: `Run hit an error — will resume automatically in ${formatWait(delay)}.`,
    });
    flushPersist();
  } finally {
    if (persistTimer) flushPersist();
    approvals.cancelSession(session.id);
    questions.cancelSession(session.id);
  }
}

export function toolDisplayName(call: ToolCall): string {
  return toolLabel(call);
}
