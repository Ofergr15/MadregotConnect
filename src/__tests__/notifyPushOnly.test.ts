import { beforeEach, expect, it, vi } from 'vitest';

/** `pushOnly` (lib/push.ts): the phone alone, for news the inbox has already. Without it the inbox row is written, as always. */
const written: string[] = [];
const chain = (table: string): unknown => new Proxy({}, {
  get: (_t, k: string) => (k === 'then'
    ? (ok: (v: unknown) => void) => ok({ data: [], error: null, count: 0 })
    : (...a: unknown[]) => { if (k === 'insert' || k === 'upsert') written.push(`${table} ${JSON.stringify(a[0])}`); return chain(table); }),
});
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => ({ from: (t: string) => chain(t), rpc: async () => ({ data: null, error: null }) }) }));
const { notifyAthlete } = await import('@/lib/push');
const inbox = () => written.filter((w) => w.startsWith('scheduled_notifications') && w.includes('plan_ready')).length;

beforeEach(() => { written.length = 0; vi.spyOn(console, 'error').mockImplementation(() => {}); });

it('writes no inbox row, and does not call it lost', async () => {
  const o = { athleteId: 'a', kind: 'plan_ready', category: 'plan_ready' as const, url: '/x', title: 't', body: 'b' };
  await notifyAthlete(o);
  expect(inbox()).toBe(1);
  expect(await notifyAthlete({ ...o, pushOnly: true })).not.toHaveProperty('lost');
  expect(inbox()).toBe(1);
});
