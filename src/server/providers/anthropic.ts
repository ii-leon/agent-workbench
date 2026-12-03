import type { ProviderPreset } from '../config.js';
import type { ChatTurn, LLMResult, ProviderAdapter, ToolCall } from '../types.js';
import { normalizeUsage } from '../usage.js';
import { errorMessage, parseSSE } from './sse.js';

function parseToolArgs(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text || '');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function anthropicUsage(value: unknown): Record<string, number> | undefined {
  const usage = normalizeUsage(value);
  if (!usage) return undefined;
  const cached = usage.cachedTokens || 0;
  const written = usage.cacheWriteTokens || 0;
  if (cached || written) usage.inputTokens += cached + written;
  return usage;
}

interface AnthropicBlock {
  type: string;
  text?: string;
  thinking?: string;
  signature?: string;
  id?: string;
  name?: string;
  input?: string;
}

function convert(
  turns: ChatTurn[],
  thinkingEnabled: boolean,
): { system: string; messages: Array<Record<string, unknown>> } {
  const systemParts: string[] = [];
  const messages: Array<Record<string, unknown>> = [];
  let toolResults: Array<Record<string, unknown>> = [];

  const flush = () => {
    if (!toolResults.length) return;
    messages.push({ role: 'user', content: toolResults });
    toolResults = [];
  };

  for (const turn of turns) {
    if (turn.role === 'system') {
      systemParts.push(turn.content);
      continue;
    }
    if (turn.role === 'tool') {
      toolResults.push({
        type: 'tool_result',
        tool_use_id: turn.toolCallId || '',
        content: turn.content,
        is_error: turn.toolOk === false,
      });
      if (turn.imageData) {
        toolResults.push({
          type: 'image',
          source: { type: 'base64', media_type: turn.imageData.mimeType, data: turn.imageData.base64 },
        });
      }
      continue;
    }
    flush();
    if (turn.role === 'user') {
      messages.push({ role: 'user', content: turn.content });
      continue;
    }
    const content: Array<Record<string, unknown>> = [];
    if (thinkingEnabled && turn.reasoning && turn.reasoningSignature) {
      content.push({ type: 'thinking', thinking: turn.reasoning, signature: turn.reasoningSignature });
    }
    if (turn.content) content.push({ type: 'text', text: turn.content });
    for (const call of turn.toolCalls || []) {
      content.push({ type: 'tool_use', id: call.id, name: call.name, input: call.args });
    }
    if (!content.length) content.push({ type: 'text', text: '' });
    messages.push({ role: 'assistant', content });
  }
  flush();
  return { system: systemParts.join('\n\n'), messages };
}

export function createAnthropicAdapter(preset: ProviderPreset, settings: { apiKey: string; baseUrl: string; model: string }): ProviderAdapter {
  return {
    id: preset.id,
    async chat(turns, tools, options, onEvent): Promise<LLMResult> {
      const model = settings.model || preset.defaultModel;
      const thinking = options.thinking && preset.supportsThinking;
      const converted = convert(turns, thinking);
      const maxTokens = Math.max(4096, Math.min(32_000, options.reasoningBudget + 4096));
      const budget = Math.min(Math.max(1024, options.reasoningBudget), maxTokens - 1024);

      const body: Record<string, unknown> = {
        model,
        max_tokens: maxTokens,
        messages: converted.messages,
        system: converted.system,
        stream: true,
      };
      if (tools.length) {
        body.tools = tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.parameters,
        }));
      }
      if (thinking) {
        body.thinking = { type: 'enabled', budget_tokens: budget };
        body.temperature = 1;
      } else {
        body.temperature = options.temperature;
      }

      const response = await fetch(`${(settings.baseUrl || preset.baseUrl).replace(/\/+$/, '')}/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': settings.apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(body),
        signal: options.signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Anthropic API error ${response.status}: ${errorMessage(detail).slice(0, 600)}`);
      }

      const blocks = new Map<number, AnthropicBlock>();
      let stopReason = 'end_turn';
      let usage: Record<string, number> | undefined;
      let outputTokens: number | undefined;

      for await (const event of parseSSE(response)) {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(event.data);
        } catch {
          continue;
        }
        if (data.type === 'error') {
          const error = data.error as { message?: string } | undefined;
          throw new Error(`Anthropic error: ${error?.message || JSON.stringify(data).slice(0, 300)}`);
        }
        if (data.type === 'content_block_start') {
          const index = Number(data.index);
          const block = (data.content_block || {}) as AnthropicBlock;
          blocks.set(index, { ...block, input: block.type === 'tool_use' ? '' : undefined });
          continue;
        }
        if (data.type === 'content_block_delta') {
          const index = Number(data.index);
          const delta = (data.delta || {}) as Record<string, unknown>;
          const block = blocks.get(index) || { type: 'text' };
          if (delta.type === 'text_delta' && typeof delta.text === 'string') {
            block.text = (block.text || '') + delta.text;
            onEvent({ type: 'text_delta', text: delta.text });
          } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            block.thinking = (block.thinking || '') + delta.thinking;
            onEvent({ type: 'thinking_delta', text: delta.thinking });
          } else if (delta.type === 'signature_delta' && typeof delta.signature === 'string') {
            block.signature = (block.signature || '') + delta.signature;
          } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
            block.input = (block.input || '') + delta.partial_json;
          }
          blocks.set(index, block);
          continue;
        }
        if (data.type === 'message_start') {
          const message = data.message as { usage?: unknown } | undefined;
          usage = anthropicUsage(message?.usage) || usage;
        }
        if (data.type === 'message_delta') {
          const delta = data.delta as { stop_reason?: string } | undefined;
          if (delta?.stop_reason) stopReason = delta.stop_reason;
          const deltaUsage = normalizeUsage(data.usage);
          if (deltaUsage?.outputTokens !== undefined) outputTokens = deltaUsage.outputTokens;
        }
      }
      if (usage && outputTokens !== undefined) {
        usage.outputTokens = outputTokens;
        usage.totalTokens = usage.inputTokens + outputTokens;
      }

      const ordered = [...blocks.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block);
      const text = ordered.filter((b) => b.type === 'text').map((b) => b.text || '').join('');
      const reasoning = ordered.filter((b) => b.type === 'thinking').map((b) => b.thinking || '').join('');
      const signature = ordered.filter((b) => b.type === 'thinking').map((b) => b.signature || '').join('');
      const toolCalls: ToolCall[] = [];
      ordered.filter((b) => b.type === 'tool_use').forEach((block, index) => {
        const args = parseToolArgs(block.input || '');
        if (!args) {
          onEvent({ type: 'notice', text: `Skipped malformed arguments for tool ${block.name || 'unknown_tool'}.` });
          return;
        }
        toolCalls.push({
          id: block.id || `anthropic_call_${index}_${Date.now()}`,
          name: block.name || 'unknown_tool',
          args,
        });
      });

      return {
        text,
        reasoning: reasoning || undefined,
        reasoningSignature: signature || undefined,
        toolCalls,
        finishReason: stopReason,
        ...(usage ? { usage } : {}),
      };
    },
  };
}
