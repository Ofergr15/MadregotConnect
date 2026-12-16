/**
 * The one model call of the AI summaries (item 20). Same client setup as the other Claude calls in the
 * server (src/lib/run-chat/ai-complete.ts, src/lib/ai/parser.ts): the SDK with the shared outbound timeout
 * and retry budget. Model `claude-haiku-4-5` (owner's choice), structured JSON output.
 *
 * WHAT IS SENT: the kind (personal / pack, week / month) and the computed numbers with their Hebrew labels.
 * No name, no email, no pack name, no health data (sleep, resting HR, pain) and nothing about a youth athlete
 * (the caller never calls this for one). The model writes words only; numbers are referenced by key.
 *
 * Cost: about 1K input + 1K output tokens per call (≈ $0.006 at Haiku 4.5 prices); one call per subject per
 * period (the cost guard in server.ts), so a full club week is ~150 personal + 3 pack calls ≈ $1.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { OUTBOUND_TIMEOUT_MS } from '@/lib/http/timeout';
import { sdkMaxRetries } from '@/lib/http/retry';
import { AiOutputSchema, MODEL_ID, STAT_META, displayStat, isMonthKind, isPackKind, presentKeys, type Stats, type SummaryKind } from './model';

export const SYSTEM_PROMPT = [
  'You write short running summaries for a running club in Israel. Write in Hebrew: warm, plain and to the point.',
  'Hebrew must be gender-neutral: never slash or bracket forms for gender, never address the reader as male or female;',
  'use first person plural, verbal nouns or general phrasing instead.',
  'Iron rule: do not write a single digit in any text field. A number is shown only through statKey, which must be',
  'one of the statKey values you were given (or null).',
  'Do not invent data, names, events or places. Write only from the facts you were given.',
  'headline: a short title. tone: one sentence of tone - encouragement or reassurance, from the change vs. the previous period.',
  'highlights: up to four short points. slides: two to six story slides (short title + one sentence).',
  'blocks: one to six blocks for the regular view. No emoji, no hashtags, no medical advice.',
].join('\n');

export function userPrompt(kind: SummaryKind, stats: Stats): string {
  const facts = presentKeys(stats).map((k) => ({ statKey: k, label: STAT_META[k].label, unit: STAT_META[k].unit, value: displayStat(k, stats[k] as number) }));
  return JSON.stringify({
    subject: isPackKind(kind) ? 'pack (a training group, aggregate numbers only)' : 'one runner (write to them, gender-neutral)',
    period: isMonthKind(kind) ? 'month' : 'week',
    facts,
  });
}

export type AiComplete = (kind: SummaryKind, stats: Stats) => Promise<unknown>;

/** Calls the model and returns its parsed JSON (unvalidated beyond the output schema). Throws on any failure. */
export const completeWithClaude: AiComplete = async (kind, stats) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY is not configured');
  const client = new Anthropic({ apiKey, timeout: OUTBOUND_TIMEOUT_MS.anthropic, maxRetries: sdkMaxRetries('anthropic') });
  const msg = await client.messages.parse({
    model: MODEL_ID,
    max_tokens: 1500,
    system: SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userPrompt(kind, stats) }],
    output_config: { format: zodOutputFormat(AiOutputSchema) },
  });
  if (msg.parsed_output == null) throw new Error(`no parsed output (stop_reason ${msg.stop_reason})`);
  return msg.parsed_output;
};
