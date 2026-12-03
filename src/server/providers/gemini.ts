import type { ProviderPreset } from '../config.js';
import type { ChatTurn, LLMResult, ProviderAdapter, ToolCall, ToolDefinition } from '../types.js';
import { normalizeUsage } from '../usage.js';
import { errorMessage, parseSSE } from './sse.js';
import { ProviderUnavailableError, RateLimitError, isAccessDeniedMessage, isModelUnavailableMessage, isRateLimitMessage, parseRetryDelayPayload, parseRetryDelayText, parseRetryDelayValue } from './rate-limit.js';

function safeJson(text: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text || '{}');
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function convertSchema(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object') return { type: 'OBJECT' };
  const input = schema as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  if (typeof input.type === 'string') output.type = input.type.toUpperCase();
  if (typeof input.description === 'string') output.description = input.description;
  if (Array.isArray(input.required)) output.required = input.required;
  if (Array.isArray(input.enum)) output.enum = input.enum;
  if (input.properties && typeof input.properties === 'object') {
    output.properties = Object.fromEntries(
      Object.entries(input.properties as Record<string, unknown>).map(([key, value]) => [key, convertSchema(value)]),
    );
  }
  if (input.items) output.items = convertSchema(input.items);
  return output;
}

interface Converted {
  system: string;
  contents: Array<Record<string, unknown>>;
}

function convert(turns: ChatTurn[]): Converted {
  const systemParts: string[] = [];
  const toolNames = new Map<string, string>();
  for (const turn of turns) {
    for (const call of turn.toolCalls || []) toolNames.set(call.id, call.name);
  }

  const contents: Array<Record<string, unknown>> = [];
  let pendingResponses: Array<Record<string, unknown>> = [];
  const flush = () => {
    if (!pendingResponses.length) return;
    contents.push({ role: 'user', parts: pendingResponses });
    pendingResponses = [];
  };

  for (const turn of turns) {
    if (turn.role === 'system') {
      systemParts.push(turn.content);
      continue;
    }
    if (turn.role === 'tool') {
      pendingResponses.push({
        functionResponse: {
          name: toolNames.get(turn.toolCallId || '') || 'unknown_tool',
          response: { result: turn.content },
        },
      });
      if (turn.imageData) {
        pendingResponses.push({
          inlineData: { mimeType: turn.imageData.mimeType, data: turn.imageData.base64 },
        });
      }
      continue;
    }
    flush();
    if (turn.role === 'user') {
      contents.push({ role: 'user', parts: [{ text: turn.content }] });
      continue;
    }
    const parts: Array<Record<string, unknown>> = [];
    if (turn.reasoning && turn.reasoningSignature) {
      parts.push({ thought: true, text: turn.reasoning, thoughtSignature: turn.reasoningSignature });
    }
    if (turn.content) {
      parts.push({
        text: turn.content,
        ...(turn.reasoningSignature && !turn.reasoning ? { thoughtSignature: turn.reasoningSignature } : {}),
      });
    }
    for (const call of turn.toolCalls || []) {
      parts.push({
        functionCall: { name: call.name, args: call.args },
        ...(call.thoughtSignature ? { thoughtSignature: call.thoughtSignature } : {}),
      });
    }
    if (!parts.length) parts.push({ text: '' });
    contents.push({ role: 'model', parts });
  }
  flush();
  return { system: systemParts.join('\n\n'), contents };
}

export function createGeminiAdapter(
  preset: ProviderPreset,
  settings: { apiKey: string; baseUrl: string; model: string },
): ProviderAdapter {
  return {
    id: preset.id,
    async chat(turns, tools: ToolDefinition[], options, onEvent): Promise<LLMResult> {
      const model = settings.model || preset.defaultModel;
      const converted = convert(turns);
      const generationConfig: Record<string, unknown> = {
        temperature: options.thinking ? 1 : options.temperature,
        maxOutputTokens: Math.max(4096, Math.min(32_000, options.reasoningBudget + 8192)),
      };
      if (options.thinking && preset.supportsThinking && !model.includes('2.0')) {
        generationConfig.thinkingConfig = { thinkingBudget: Math.max(1024, options.reasoningBudget) };
      }

      const body: Record<string, unknown> = {
        contents: converted.contents,
        generationConfig,
      };
      if (converted.system) body.systemInstruction = { parts: [{ text: converted.system }] };
      if (tools.length) {
        body.tools = [
          {
            functionDeclarations: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              parameters: convertSchema(tool.parameters),
            })),
          },
        ];
      }

      const base = (settings.baseUrl || preset.baseUrl).replace(/\/+$/, '');
      const response = await fetch(`${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': settings.apiKey,
        },
        body: JSON.stringify(body),
        signal: options.signal,
      });

      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        const payload = safeJson(detail);
        const detailText = errorMessage(detail).slice(0, 600);
        const message = `Gemini API error ${response.status}: ${detailText}`;
        if (isRateLimitMessage(message)) {
          const delay = parseRetryDelayValue(response.headers.get('retry-after') || '')
            ?? parseRetryDelayPayload(payload)
            ?? parseRetryDelayText(detailText);
          throw new RateLimitError(message, delay);
        }
        if (response.status === 404 || isModelUnavailableMessage(message)) {
          throw new ProviderUnavailableError(message, 404, 'model', 'gemini-3.1-pro-preview');
        }
        if (response.status === 403 || isAccessDeniedMessage(message)) {
          throw new ProviderUnavailableError(message, 403, 'access');
        }
        throw new Error(message);
      }

      let text = '';
      let reasoning = '';
      let reasoningSignature = '';
      let textSignature = '';
      const toolCalls: ToolCall[] = [];
      let finishReason = 'STOP';
      let usage: Record<string, number> | undefined;

      for await (const event of parseSSE(response)) {
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(event.data);
        } catch {
          continue;
        }
        if (payload.error) {
          const error = payload.error as { message?: string; code?: number; status?: string };
          const message = `Gemini error: ${error.message || JSON.stringify(payload).slice(0, 300)}`;
          if (isRateLimitMessage(message) || error.code === 429 || error.status === 'RESOURCE_EXHAUSTED') {
            throw new RateLimitError(message, parseRetryDelayPayload(payload) ?? parseRetryDelayText(message));
          }
          if (error.code === 404 || error.status === 'NOT_FOUND' || isModelUnavailableMessage(message)) {
            throw new ProviderUnavailableError(message, 404, 'model', 'gemini-3.1-pro-preview');
          }
          if (error.code === 403 || error.status === 'PERMISSION_DENIED' || isAccessDeniedMessage(message)) {
            throw new ProviderUnavailableError(message, 403, 'access');
          }
          throw new Error(message);
        }
        if (payload.usageMetadata) usage = normalizeUsage(payload.usageMetadata) || usage;
        const candidates = payload.candidates as Array<Record<string, unknown>> | undefined;
        const candidate = candidates?.[0];
        if (candidate?.finishReason) finishReason = String(candidate.finishReason);
        const parts = (candidate?.content as { parts?: Array<Record<string, unknown>> } | undefined)?.parts;
        if (!Array.isArray(parts)) continue;
        for (const part of parts) {
          const signature = typeof part.thoughtSignature === 'string'
            ? part.thoughtSignature
            : typeof part.thought_signature === 'string'
              ? part.thought_signature
              : '';
          const thought = part.thought === true;
          if (typeof part.text === 'string' && part.text) {
            if (thought) {
              reasoning += part.text;
              onEvent({ type: 'thinking_delta', text: part.text });
            } else {
              text += part.text;
              onEvent({ type: 'text_delta', text: part.text });
            }
          }
          const call = part.functionCall as { name?: string; args?: unknown } | undefined;
          if (call?.name) {
            const args = typeof call.args === 'string' ? safeJson(call.args) : (call.args as Record<string, unknown>) || {};
            toolCalls.push({
              id: `gemini_call_${toolCalls.length}_${Date.now()}`,
              name: call.name,
              args,
              ...(signature ? { thoughtSignature: signature } : {}),
            });
          } else if (signature) {
            if (thought) reasoningSignature = signature;
            else textSignature = signature;
          }
        }
      }

      return {
        text,
        reasoning: reasoning || undefined,
        reasoningSignature: reasoningSignature || textSignature || undefined,
        toolCalls,
        finishReason,
        ...(usage ? { usage } : {}),
      };
    },
  };
}
