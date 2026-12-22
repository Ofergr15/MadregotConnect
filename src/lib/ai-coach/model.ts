/**
 * Personal AI coach chat — the model calls, with token counts. Claude only (owner decision 18.12): the consent notice
 * names Anthropic (Claude) as the provider, so this chat never falls back to another one, whatever the run chat
 * (lib/run-chat/ai-complete.ts) uses. Claude Haiku 4.5 is also the cheapest model the app already uses.
 *
 * Key: AI_COACH_ANTHROPIC_API_KEY when set (a separate Anthropic workspace with its own spend limit, so this chat can
 * never empty the key the plan parser and run chat share), otherwise ANTHROPIC_API_KEY. Every answer reports its
 * tokens and respects the caps in ./limits.ts (output tokens per round, rounds per question).
 *
 * Tests never reach a provider: service.ts takes a `CoachModel`, and the route's default is swapped for a fake.
 */
import Anthropic from '@anthropic-ai/sdk';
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
  /**
   * The answer, calling `callTool` for each tool use, at most MAX_TOOL_ROUNDS rounds. `mayCall` is asked before EVERY
   * round: once it says no (the member withdrew), nothing more is sent and `stopped` comes back true.
   */
  respond(opts: {
    system: string;
    messages: ChatTurn[];
    tools: CoachTool[];
    callTool: (name: string, args: unknown) => Promise<string>;
    mayCall: () => Promise<boolean>;
  }): Promise<{ text: string; usage: Usage; toolCalls: string[]; stopped?: boolean }>;
}

const ANTHROPIC_MODEL = 'claude-haiku-4-5-20251001';

/** The chat's own key, else the shared one. Blank counts as unset. */
export function coachApiKey(env: Record<string, string | undefined> = process.env): string | null {
  return (env.AI_COACH_ANTHROPIC_API_KEY || '').trim() || (env.ANTHROPIC_API_KEY || '').trim() || null;
}

function anthropicModel(apiKey: string): CoachModel {
  const client = () => new Anthropic({
    apiKey,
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
    async respond({ system, messages, tools, callTool, mayCall }) {
      const api = client();
      const usage: Usage = { input: 0, output: 0 };
      const toolCalls: string[] = [];
      const convo: Anthropic.MessageParam[] = messages.map((m) => ({ role: m.role, content: m.content }));
      const defs: Anthropic.Tool[] = tools.map((t) => ({
        name: t.name, description: t.description, input_schema: toolJsonSchema(t.schema) as Anthropic.Tool.InputSchema,
      }));
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (!(await mayCall())) return { text: '', usage, toolCalls, stopped: true };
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

/** The production model (Claude), or null when no Anthropic key is configured (the route answers 503). */
export function defaultCoachModel(env: Record<string, string | undefined> = process.env): CoachModel | null {
  const key = coachApiKey(env);
  return key ? anthropicModel(key) : null;
}
