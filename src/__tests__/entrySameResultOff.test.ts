import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LOOSE, OLD_STYLE, TYPED, answer } from './helpers/one-week-read';

/**
 * `entry_same_result` off: what the model is asked and what comes back, to the byte. The numbers were written by the commit before
 * the switch (ce9c701bc), where this same file passes.
 */
const stream = vi.fn();
vi.mock('@anthropic-ai/sdk', () => ({ default: class { messages = { stream: (...a: unknown[]) => stream(...a) }; } }));
vi.mock('@/lib/auth-session', () => ({ requireSession: async () => ({ ok: true, user: { isStaff: true } }), authError: () => new Response(null, { status: 401 }) }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({}) }));
vi.mock('@/lib/features/club-switch', () => ({ clubSwitchOn: async () => false }));
import { POST } from '@/app/api/parse-workout/route';

const read = async (body: object) => {
  const res = await POST(new Request('http://localhost/api/parse-workout', { method: 'POST', body: JSON.stringify(body) }) as never);
  return { status: res.status, text: await res.text() };
};
const hash = (v: unknown) => createHash('sha256').update(typeof v === 'string' ? v : JSON.stringify(v)).digest('hex').slice(0, 16);

beforeEach(() => { stream.mockReset(); stream.mockImplementation(() => answer(OLD_STYLE)); });

describe('entry_same_result off: byte for byte', () => {
  const WAYS = {
    photo: { image: 'iVBORw0KGgoAAAANSUhEUg==', imageMediaType: 'image/png' },
    pdf: { image: 'JVBERi0xLjQK', imageMediaType: 'application/pdf' },
    typed: { text: TYPED },
    loose: { text: LOOSE },
  };
  it.each(Object.entries(WAYS))('%s', async (way, body) => {
    const plain = await read(body);
    const asked = stream.mock.calls.map(([params]) => hash(params));
    expect({ way, status: plain.status, answer: hash(plain.text), asked }).toMatchSnapshot();
    expect(plain.text).not.toContain('notWritten');
    // An app that says it is for a trainee, before the switch is on: the same.
    stream.mockClear();
    expect(await read({ ...body, for_trainee: true })).toEqual(plain);
    expect(stream.mock.calls.map(([params]) => hash(params))).toEqual(asked);
  });
});
