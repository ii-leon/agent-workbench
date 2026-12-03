import type { ProviderPreset } from '../config.js';
import type { ChatTurn, LLMResult, ProviderAdapter, ProviderEvent, ProviderSettings, ToolCall, ToolDefinition } from '../types.js';
import { normalizeUsage } from '../usage.js';
import { errorMessage, parseSSE } from './sse.js';

const STALL_NOTICE_MS = 30_000;
const MAX_REQUEST_MS = 60 * 60_000;

function joinUrl(base: string, suffix: string): string {
  return `${base.replace(/\/+$/, '')}${suffix}`;
}

function safeJson(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export function createOpenAIAdapter(preset: ProviderPreset, settings: ProviderSettings): ProviderAdapter {
  return {
    id: preset.id,
    async chat(turns, tools, options, onEvent): Promise<LLMResult> {
      const model = settings.model || preset.defaultModel;
      const toolsEnabled = preset.supportsTools !== false;
      const text = (value: string, fallback: string) => value.trim() ? value : fallback;
      const messages = turns.flatMap((turn): Array<Record<string, unknown>> => {
        if (turn.role === 'system') return [{ role: 'system', content: text(turn.content, 'System instructions.') }];
        if (turn.role === 'user') return [{ role: 'user', content: text(turn.content, '(empty message)') }];
        if (turn.role === 'tool') {
          const output = text(turn.content, 'Tool completed without output.');
          if (!toolsEnabled) {
            return [{ role: 'user', content: `Previous tool result (${turn.toolName || 'tool'}, ${turn.toolOk === false ? 'failed' : 'ok'}): ${output}` }];
          }
          const result: Array<Record<string, unknown>> = [
            { role: 'tool', tool_call_id: turn.toolCallId || '', content: output },
          ];
          if (turn.imageData) {
            result.push({
              role: 'user',
              content: [
                { type: 'text', text: 'Screenshot returned by the previous tool:' },
                { type: 'image_url', image_url: { url: `data:${turn.imageData.mimeType};base64,${turn.imageData.base64}` } },
              ],
            });
          }
          return result;
        }
        const toolNames = (turn.toolCalls || []).map((call) => call.name).filter(Boolean);
        const message: Record<string, unknown> = {
          role: 'assistant',
          content: text(turn.content, toolNames.length ? `Requested tools: ${toolNames.join(', ')}.` : '(no response)'),
        };
        if (toolsEnabled && turn.toolCalls?.length) {
          message.tool_calls = turn.toolCalls.map((call) => ({
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: JSON.stringify(call.args) },
          }));
        }
        return [message];
      });
      const body: Record<string, unknown> = {
        model,
        messages,
        stream: true,
        temperature: options.thinking ? 1 : options.temperature,
        stream_options: { include_usage: true },
      };
      if (toolsEnabled && tools.length) {
        body.tools = tools.map((tool) => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        }));
        body.tool_choice = 'auto';
      }
      if (preset.id === 'openai' && options.thinking && /^o[0-9]/.test(model)) {
        body.reasoning_effort = 'medium';
        delete body.temperature;
      }

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${settings.apiKey}`,
      };
      if (preset.id === 'openrouter') {
        headers['HTTP-Referer'] = 'http://localhost';
        headers['X-Title'] = 'Agent Workbench';
      }

      const controller = new AbortController();
      let timeoutMessage = '';
      const abortWith = (message: string) => {
        timeoutMessage = message;
        controller.abort(new Error(message));
      };
      const onExternalAbort = () => abortWith('Run cancelled.');
      if (options.signal.aborted) onExternalAbort();
      else options.signal.addEventListener('abort', onExternalAbort, { once: true });

      const totalMessage = `${model} has been running for ${MAX_REQUEST_MS / 60_000} minutes without finishing.`;
      const startedAt = Date.now();
      let lastActivityAt = startedAt;
      let firstByteAt = 0;
      let chunkCount = 0;
      let noticeTimer: ReturnType<typeof setTimeout> | null = null;
      const clearActivityTimers = () => {
        if (noticeTimer) clearTimeout(noticeTimer);
        noticeTimer = null;
      };
      const armActivityTimers = () => {
        clearActivityTimers();
        if (controller.signal.aborted) return;
        noticeTimer = setTimeout(() => {
          if (controller.signal.aborted) return;
          onEvent({ type: 'notice', text: `Still waiting on ${model} — no data received yet.` });
          armActivityTimers();
        }, STALL_NOTICE_MS);
      };
      armActivityTimers();
      const totalTimer = setTimeout(() => abortWith(totalMessage), MAX_REQUEST_MS);

      const onActivity = () => {
        const now = Date.now();
        const gap = now - lastActivityAt;
        lastActivityAt = now;
        armActivityTimers();
        if (!firstByteAt) {
          firstByteAt = now;
          console.log(`[provider] ${model} first byte after ${now - startedAt}ms`);
        } else if (gap > 15_000) {
          console.log(`[provider] ${model} resumed after a ${gap}ms gap at ${now - startedAt}ms`);
        }
      };

      try {
        let response: Response | null = null;
        for (let attempt = 0; attempt <= 4; attempt += 1) {
          response = await fetch(joinUrl(settings.baseUrl || preset.baseUrl, '/chat/completions'), {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (response.ok) break;
          const detail = await response.text().catch(() => '');
          if (response.status === 429 && settings.retryRateLimits !== false && attempt < 4 && !controller.signal.aborted) {
            const retryAfter = Number(response.headers.get('retry-after'));
            const wait = Number.isFinite(retryAfter) && retryAfter > 0
              ? Math.min(retryAfter * 1000, 60_000)
              : Math.min(2_000 * 2 ** attempt, 30_000);
            onEvent({ type: 'notice', text: `${model} is rate limited — waiting ${Math.round(wait / 1000)}s before retry ${attempt + 1}/4…` });
            console.log(`[provider] ${model} HTTP 429, waiting ${wait}ms (retry ${attempt + 1}/4)`);
            await new Promise((resolve) => setTimeout(resolve, wait));
            continue;
          }
          throw new Error(`${preset.name} API error ${response.status}: ${errorMessage(detail).slice(0, 600)}`);
        }
        if (!response || !response.ok) throw new Error(`${preset.name} API error: no successful response`);

        let text = '';
        let reasoning = '';
        let finishReason = 'stop';
        let usage: Record<string, number> | undefined;
        const toolAccumulator = new Map<number, { id: string; name: string; args: string }>();

        for await (const chunkEvent of parseSSE(response, onActivity)) {
          chunkCount += 1;
          if (chunkEvent.data === '[DONE]') break;
          const chunk = safeJson(chunkEvent.data);
          if (chunk.error) throw new Error(`${preset.name} error: ${errorMessage(JSON.stringify(chunk.error)).slice(0, 400)}`);
          const choices = chunk.choices as Array<Record<string, unknown>> | undefined;
          const choice = choices?.[0];
          const delta = (choice?.delta || {}) as Record<string, unknown>;

          if (typeof delta.content === 'string' && delta.content) {
            text += delta.content;
            onEvent({ type: 'text_delta', text: delta.content });
          }
          const thought = delta.reasoning ?? delta.reasoning_content ?? delta.reasoningContent;
          if (typeof thought === 'string' && thought) {
            reasoning += thought;
            onEvent({ type: 'thinking_delta', text: thought });
          }
          const rawToolCalls = delta.tool_calls as Array<Record<string, unknown>> | undefined;
          if (Array.isArray(rawToolCalls)) {
            for (const raw of rawToolCalls) {
              const index = typeof raw.index === 'number' ? raw.index : 0;
              const current = toolAccumulator.get(index) || { id: '', name: '', args: '' };
              if (typeof raw.id === 'string' && raw.id) current.id = raw.id;
              const fn = (raw.function || {}) as Record<string, unknown>;
              if (typeof fn.name === 'string') current.name += fn.name;
              if (typeof fn.arguments === 'string') current.args += fn.arguments;
              toolAccumulator.set(index, current);
            }
          }
          if (typeof choice?.finish_reason === 'string') finishReason = choice.finish_reason;
          if (chunk.usage) usage = normalizeUsage(chunk.usage) || usage;
        }

        const toolCalls: ToolCall[] = [...toolAccumulator.values()]
          .filter((call) => call.name)
          .map((call, index) => ({
            id: call.id || `${preset.id}_call_${index}_${Date.now()}`,
            name: call.name,
            args: safeJson(call.args),
          }));
        const responseText = text;

        console.log(`[provider] ${model} finished in ${Date.now() - startedAt}ms, chunks ${chunkCount}, text ${responseText.length}, reasoning ${reasoning.length}, finish ${finishReason}, tools ${toolCalls.length}`);
        return { text: responseText, reasoning: reasoning || undefined, toolCalls, finishReason, ...(usage ? { usage } : {}) };
      } catch (error) {
        const elapsed = Date.now() - startedAt;
        console.log(`[provider] ${model} failed after ${elapsed}ms, chunks ${chunkCount}: ${error instanceof Error ? error.message : String(error)}`);
        if (controller.signal.aborted && !options.signal.aborted && timeoutMessage) {
          throw new Error(timeoutMessage);
        }
        throw error;
      } finally {
        clearActivityTimers();
        clearTimeout(totalTimer);
        options.signal.removeEventListener('abort', onExternalAbort);
      }
    },
  };
}

export type { ChatTurn, LLMResult, ProviderAdapter, ProviderEvent, ProviderSettings, ToolCall, ToolDefinition };
