/**
 * Personal AI coach chat — the model calls, with token counts. Same provider rule as the run chat
 * (lib/run-chat/ai-complete.ts): OpenAI when OPENAI_API_KEY is set, otherwise Claude. Kept separate from that file
 * because the run chat returns text only, and every answer here must report its tokens and respect the caps in
 * ./limits.ts (output tokens per round, rounds per question).
 *
 * Tests never reach a provider: service.ts takes a `CoachModel`, and the route's default is swapped for a fake.
 */
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { OUTBOUND_TIMEOUT_MS } from '@/lib/http/timeout';
import { sdkMaxRetries } from '@/lib/http/retry';
import { MAX_OUTPUT_TOKENS, MAX_TOOL_ROUNDS } from './limits';
import { TOPIC_SYSTEM_PROMPT } from './prompt';
import { toolJsonSchema, type CoachTool } from './tools';

export type ChatTurn = { role: 'user' | 'assistant'; content: string };
export interface Usage { input: number; output: number }

export interface CoachModel {
  provider: string;
  model: string;
  /** One label for one question. Sees nothing but the question. */
  classify(question: string): Promise<{ label: string; usage: Usage }>;
  /** The answer, calling `callTool` for each tool use, at most MAX_TOOL_ROUNDS rounds. */
  respond(opts: {
    system: string;
    messages: ChatTurn[];
    tools: CoachTool[];
    callTool: (name: string, args: unknown) => Promise<string>;
  }): Promise<{ text: string; usage: Usage; toolCalls: string[] }>;
}

const ANTHROPIC_MODEL = 'claude-haiku-4-5-20251001';
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-5.6-sol';

function anthropicModel(): CoachModel {
  const client = () => new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    timeout: OUTBOUND_TIMEOUT_MS.anthropic,
    maxRetries: sdkMaxRetries('anthropic'),
  });
  const textOf = (content: Anthropic.ContentBlock[]) =>
    content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('').trim();
  return {
    provider: 'anthropic',
    model: ANTHROPIC_MODEL,
    async classify(question) {
      const res = await client().messages.create({
        model: ANTHROPIC_MODEL, max_tokens: 8, system: TOPIC_SYSTEM_PROMPT,
        messages: [{ role: 'user', content: question }],
      });
      return { label: textOf(res.content), usage: { input: res.usage.input_tokens, output: res.usage.output_tokens } };
    },
    async respond({ system, messages, tools, callTool }) {
      const api = client();
      const usage: Usage = { input: 0, output: 0 };
      const toolCalls: string[] = [];
      const convo: Anthropic.MessageParam[] = messages.map((m) => ({ role: m.role, content: m.content }));
      const defs: Anthropic.Tool[] = tools.map((t) => ({
        name: t.name, description: t.description, input_schema: toolJsonSchema(t.schema) as Anthropic.Tool.InputSchema,
      }));
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const last = round === MAX_TOOL_ROUNDS - 1;
        const res = await api.messages.create({
          model: ANTHROPIC_MODEL, max_tokens: MAX_OUTPUT_TOKENS, system, messages: convo,
          // The last round answers from what it has: tools stay defined (earlier rounds used them) but can't be called.
          tools: defs, tool_choice: last ? { type: 'none' as const } : { type: 'auto' as const },
        });
        usage.input += res.usage.input_tokens;
        usage.output += res.usage.output_tokens;
        const uses = res.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
        if (res.stop_reason !== 'tool_use' || !uses.length) return { text: textOf(res.content), usage, toolCalls };
        convo.push({ role: 'assistant', content: res.content });
        const results: Anthropic.ToolResultBlockParam[] = [];
        for (const u of uses) {
          toolCalls.push(u.name);
          results.push({ type: 'tool_result', tool_use_id: u.id, content: await callTool(u.name, u.input) });
        }
        convo.push({ role: 'user', content: results });
      }
      return { text: '', usage, toolCalls };
    },
  };
}

function openaiModel(): CoachModel {
  const client = () => new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const noReasoning = OPENAI_MODEL.startsWith('gpt-5.') ? { reasoning_effort: 'none' as const } : {};
  return {
    provider: 'openai',
    model: OPENAI_MODEL,
    async classify(question) {
      const res = await client().chat.completions.create({
        model: OPENAI_MODEL, max_completion_tokens: 8, ...noReasoning,
        messages: [{ role: 'system', content: TOPIC_SYSTEM_PROMPT }, { role: 'user', content: question }],
      });
      return {
        label: (res.choices[0]?.message?.content || '').trim(),
        usage: { input: res.usage?.prompt_tokens ?? 0, output: res.usage?.completion_tokens ?? 0 },
      };
    },
    async respond({ system, messages, tools, callTool }) {
      const api = client();
      const usage: Usage = { input: 0, output: 0 };
      const toolCalls: string[] = [];
      const convo: OpenAI.Chat.ChatCompletionMessageParam[] = [{ role: 'system', content: system }, ...messages];
      const defs: OpenAI.Chat.ChatCompletionTool[] = tools.map((t) => ({
        type: 'function', function: { name: t.name, description: t.description, parameters: toolJsonSchema(t.schema) },
      }));
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const last = round === MAX_TOOL_ROUNDS - 1;
        const res = await api.chat.completions.create({
          model: OPENAI_MODEL, messages: convo, max_completion_tokens: MAX_OUTPUT_TOKENS, ...noReasoning,
          tools: defs, tool_choice: last ? ('none' as const) : ('auto' as const),
        });
        usage.input += res.usage?.prompt_tokens ?? 0;
        usage.output += res.usage?.completion_tokens ?? 0;
        const msg = res.choices[0]?.message;
        if (!msg) return { text: '', usage, toolCalls };
        if (!msg.tool_calls?.length) return { text: (msg.content || '').trim(), usage, toolCalls };
        convo.push(msg);
        for (const call of msg.tool_calls) {
          if (call.type !== 'function') continue;
          toolCalls.push(call.function.name);
          let args: unknown = {};
          try { args = JSON.parse(call.function.arguments || '{}'); } catch { args = null; }
          convo.push({ role: 'tool', tool_call_id: call.id, content: await callTool(call.function.name, args) });
        }
      }
      return { text: '', usage, toolCalls };
    },
  };
}

/** The production model, or null when no provider key is configured (the route answers 503). */
export function defaultCoachModel(): CoachModel | null {
  if (process.env.OPENAI_API_KEY) return openaiModel();
  if (process.env.ANTHROPIC_API_KEY) return anthropicModel();
  return null;
}
