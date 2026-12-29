// With `native_watch_older_version` off both answers are, letter for letter, what they were before lib/watch/older-version.ts.
// The digests were taken on 9aa809c88, where this file passes too.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FakeGarminClient, NOW, WEEK, watchWorld } from './helpers/watch-world';

let w: ReturnType<typeof watchWorld>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => w.client }));
vi.mock('@/lib/garmin/client', () => ({ GarminClient: FakeGarminClient }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/watch/schema', async (orig) => ({ ...(await orig<object>()), hasWatchSchema: async () => false }));
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()),
  requireAthlete: async () => ({ ok: true, user: { athleteId: 'a' } }), requireSession: async () => ({ ok: true, user: { athleteId: 'a', isStaff: true } }) }));
const { GET: myWatch } = await import('@/app/api/my-watch/route');
const { GET: watchStatus } = await import('@/app/api/plans/watch-status/route');

const PLAN = '00000000-0000-4000-8000-000000000001';
const digest = async (r: Response) => { const text = await r.text(); return [r.status, text.length, createHash('sha256').update(text).digest('hex').slice(0, 16)]; };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW }); w = watchWorld(); w.runner('a'); w.runner('b', { group_id: 'g3' });
  w.plan(null, [2, 4, 5], 'מועדון', { id: PLAN });
  const old = { workout_data: { workoutName: 'x', workoutSegments: [{ workoutSteps: [] }] } };
  for (const d of [2, 4, 5]) w.delivery('a', PLAN, d, old);
  w.delivery('b', PLAN, 4, old);
  w.delivery('a', null, 6, { ...old, workout_key: 'day:2026-12-26' });
});
afterEach(() => vi.useRealTimers());

it('my-watch', async () => { expect(await digest(await myWatch(new Request('http://x/api/my-watch')))).toEqual(MY_WATCH); });
it('watch-status', async () => { expect(await digest(await watchStatus(new Request(`http://x/api/plans/watch-status?planId=${PLAN}&weekStart=${WEEK}`)))).toEqual(STATUS); });

const MY_WATCH = [200, 575, 'e535402273148732'];
const STATUS = [200, 430, 'b65af3f708f7c178'];
