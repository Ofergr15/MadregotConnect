// 25.12: who fails without being refused goes to the back of the broadcast sync's line, and one account's 429 costs the
// others a minute, not the tick.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { heldLast, holdMs, isHeld, SYNC_HOLD_KEY } from '@/lib/garmin/sync-hold';
import { garminBrakeRemaining, resetGarminBrake } from '@/lib/garmin/auth-guard';

const h = vi.hoisted(() => ({
  athletes: [] as Array<{ id: string }>, tried: [] as string[], fails: {} as Record<string, string>,
  row: null as string | null, broken: false, marked: [] as string[],
}));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    constructor(private auth: { id: string }) {}
    async getActivities() {
      h.tried.push(this.auth.id);
      if (h.fails[this.auth.id]) throw new Error(h.fails[this.auth.id]);
      return [];
    }
  },
}));
vi.mock('@/lib/providers/health', async (o) => ({
  ...(await o<object>()),
  markProviderAuthFailed: async (_s: unknown, id: string) => { h.marked.push(id); },
  markProviderSynced: async () => {},
}));
vi.mock('@/lib/providers/profile', () => ({ fillMissingProfileFields: async () => [], garminProfileFields: async () => ({}) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }), resolveVerifiedCaller: async () => ({ user: null }) }));
vi.mock('@/lib/youth/no-gps-store', async (o) => ({ ...(await o<object>()), youthGpsStoreGuard: async () => () => false }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from: (table: string) => {
      if (table === 'app_settings' && h.broken) throw new Error('db down');
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'or', 'not', 'neq', 'order', 'in']) q[m] = () => q;
      q.returns = async () => ({ data: h.athletes, error: null });
      q.maybeSingle = async () => ({ data: h.row == null ? null : { value: h.row }, error: null });
      q.upsert = async (r: { key: string; value: string }) => { expect(r.key).toBe(SYNC_HOLD_KEY); h.row = r.value; return { error: null }; };
      return q;
    },
  }),
}));

const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
const MIN = 60_000;
const people = (...ids: string[]) => { h.athletes = ids.map((id) => ({ id, name: id, garmin_auth: { id }, gender: 'male', birth_date: '1990-01-01' })) as never; };
const LIMITED = 'ERROR: (429), Too Many Requests, {}';
const SLOW = 'Garmin activity list timed out after 45s';
async function sync(body: object = {}) {
  h.tried = [];
  const p = runSyncRequest(new Request('http://x', { method: 'POST', body: JSON.stringify(body) })).then((r) => r.json());
  await vi.advanceTimersByTimeAsync(4 * MIN);
  return p;
}

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-25T05:00:00Z') });
  Object.assign(h, { athletes: [], tried: [], fails: {}, row: null, broken: false, marked: [] });
  resetGarminBrake();
  for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the back of the line', () => {
  it('who timed out is last on the next tick, and first in the usual order again after a good answer', async () => {
    people('slow', 'b', 'c');
    h.fails = { slow: SLOW };
    await sync();
    expect(h.tried).toEqual(['slow', 'b', 'c']);
    await sync();
    expect(h.tried).toEqual(['b', 'c', 'slow']);
    h.fails = {};
    await sync();
    expect(h.tried).toEqual(['b', 'c', 'slow']);
    expect(h.row).toBe('{}');
    await sync();
    expect(h.tried).toEqual(['slow', 'b', 'c']);
  });

  it('a refusal is not a place in the line: it has its own backoff', async () => {
    people('no');
    h.fails = { no: 'ERROR: (401), Unauthorized, {}' };
    await sync();
    expect(h.marked).toEqual(['no']);
    expect(h.row).toBeNull();
  });

  it("a member's own sync always tries, and changes nothing in the line", async () => {
    h.row = JSON.stringify({ me: { at: Date.now(), n: 5 } });
    const was = h.row;
    people('me');
    h.fails = { me: SLOW };
    await sync({ athleteId: 'me' });
    expect(h.tried).toEqual(['me']);
    expect(h.row).toBe(was);
  });

  it('the row cannot be read or written, or holds nonsense: the old order, and everybody is tried', async () => {
    people('a', 'b');
    h.fails = { a: SLOW };
    h.broken = true;
    await sync();
    expect(h.tried).toEqual(['a', 'b']);
    h.broken = false;
    h.row = 'not json';
    await sync();
    expect(h.tried).toEqual(['a', 'b']);
  });

  it('30 minutes, doubling to 4 hours; the longest waiting is tried first among the held', () => {
    expect([1, 2, 3, 4, 9].map((n) => holdMs(n) / MIN)).toEqual([30, 60, 120, 240, 240]);
    const t = 1e12;
    const holds = { a: { at: t - 5 * MIN, n: 1 }, b: { at: t - 20 * MIN, n: 1 }, c: { at: t - 31 * MIN, n: 1 } };
    expect(isHeld(holds, 'c', t)).toBe(false);
    expect(heldLast([{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }], holds, t).map((x) => x.id)).toEqual(['c', 'd', 'b', 'a']);
  });
});

describe('a 429', () => {
  it('trips the brake; the others wait it out in the same tick', async () => {
    people('limited', 'b', 'c');
    h.fails = { limited: LIMITED };
    const body = await sync();
    expect(h.tried).toEqual(['limited', 'b', 'c']);
    expect(body.rateBraked).toBeUndefined();
    expect(h.marked).toEqual([]);
  });

  it('with no budget left for the wait nobody else is called', async () => {
    people('limited', 'b');
    h.fails = { limited: LIMITED };
    const body = await sync({ budgetMs: 30_000 });
    expect(h.tried).toEqual(['limited']);
    expect(body.rateBraked).toBe(1);
  });

  it('on the next tick: everybody healthy first, one held account asks, the rest of the held wait, the brake stays off', async () => {
    h.row = JSON.stringify({ x: { at: Date.now() - 2 * MIN, n: 1 }, y: { at: Date.now() - MIN, n: 1 } });
    people('x', 'y', 'b', 'c');
    h.fails = { x: LIMITED, y: LIMITED };
    const body = await sync();
    expect(h.tried).toEqual(['b', 'c', 'x']);
    expect(body.rateBraked).toBe(1);
    expect(garminBrakeRemaining()).toBe(0);
    await sync();
    expect(h.tried).toEqual(['b', 'c', 'y']);
  });

  it("one member's own sync does not hold the club", async () => {
    people('me');
    h.fails = { me: LIMITED };
    await sync({ athleteId: 'me' });
    expect(garminBrakeRemaining()).toBe(0);
  });
});
