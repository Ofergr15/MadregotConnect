// Item 20 — the one model call (lib/ai-summaries/ai.ts) with the Anthropic SDK mocked: model id, structured
// output, and what is (not) sent. No real API call.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const parse = vi.fn();
vi.mock('@anthropic-ai/sdk', () => ({
  default: class { messages = { parse }; constructor(public opts: unknown) {} },
}));

import { completeWithClaude, SYSTEM_PROMPT, userPrompt } from '@/lib/ai-summaries/ai';

beforeEach(() => {
  parse.mockReset();
  process.env.ANTHROPIC_API_KEY = 'test-key';
});

describe('completeWithClaude', () => {
  it('asks claude-haiku-4-5 for structured JSON and returns the parsed output', async () => {
    parse.mockResolvedValue({ parsed_output: { headline: 'h' }, stop_reason: 'end_turn' });
    const out = await completeWithClaude('pack_week', { km: 40, runners: 2 });
    expect(out).toEqual({ headline: 'h' });
    const arg = parse.mock.calls[0][0];
    expect(arg.model).toBe('claude-haiku-4-5');
    expect(arg.output_config.format).toBeTruthy();
    expect(arg.system).toBe(SYSTEM_PROMPT);
    expect(arg).not.toHaveProperty('temperature');
  });
  it('throws without parsed output or without a key (the caller falls back to the template)', async () => {
    parse.mockResolvedValue({ parsed_output: null, stop_reason: 'max_tokens' });
    await expect(completeWithClaude('personal_week', { km: 1 })).rejects.toThrow();
    delete process.env.ANTHROPIC_API_KEY;
    await expect(completeWithClaude('personal_week', { km: 1 })).rejects.toThrow(/ANTHROPIC_API_KEY/);
  });
  it('the prompt carries only labelled numbers: no null stats, no identity fields', () => {
    const p = JSON.parse(userPrompt('personal_week', { km: 32, runs: 2, kmDelta: null }));
    expect(Object.keys(p)).toEqual(['subject', 'period', 'facts']);
    expect(p.facts.map((f: { statKey: string }) => f.statKey)).toEqual(['km', 'runs']);
    expect(p.period).toBe('week');
  });
});
