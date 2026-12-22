import { beforeEach, expect, it, vi } from 'vitest';
import { MAX_TOOL_ROUNDS } from '@/lib/ai-coach/limits';

/** lib/ai-coach/model: permission is asked before every model round. The SDK is faked; nothing leaves. */

const sent: string[] = [];
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = {
      create: async ({ tool_choice }: { tool_choice: { type: string } }) => {
        sent.push(tool_choice.type);
        const usage = { input_tokens: 10, output_tokens: 1 };
        return tool_choice.type === 'none'
          ? { stop_reason: 'end_turn', usage, content: [{ type: 'text', text: 'Done.' }] }
          : { stop_reason: 'tool_use', usage, content: [{ type: 'tool_use', id: 't', name: 'get_recent_runs', input: {} }] };
      },
    };
  },
}));
const { defaultCoachModel } = await import('@/lib/ai-coach/model');
const respond = (mayCall: () => Promise<boolean>) => defaultCoachModel({ ANTHROPIC_API_KEY: 'test' })!.respond({
  system: 's', messages: [{ role: 'user', content: 'q' }], tools: [], callTool: async () => '{}', mayCall,
});
beforeEach(() => { sent.length = 0; });

it('allowed all along: every round, then the answer', async () => {
  const mayCall = vi.fn(async () => true);
  expect(await respond(mayCall)).toMatchObject({ text: 'Done.', usage: { input: 10 * MAX_TOOL_ROUNDS } });
  expect(mayCall).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
});

it.each([0, 1, 2, 3])('withdrawn after %i rounds: no further call, what was spent is reported', async (rounds) => {
  const r = await respond(async () => sent.length < rounds);
  expect(sent).toHaveLength(rounds);
  expect(r).toMatchObject({ text: '', stopped: true, usage: { input: 10 * rounds, output: rounds } });
});

it('a consent that cannot be read stops it too', async () => {
  await expect(respond(async () => { throw new Error('db down'); })).rejects.toThrow('db down');
  expect(sent).toEqual([]);
});
