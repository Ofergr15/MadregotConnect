// Q29-5: the Strava webhook's answer must not tell a caller who is a member, its subscription id
// is checked, and a create that arrives while a sync runs is queued, not dropped.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromOurSubscription } from '@/lib/strava/webhook-dedupe';

const h = vi.hoisted(() => ({
  kept: [] as Array<() => Promise<unknown>>,
  synced: 0,
  dbReads: 0,
  members: new Set<number>([42]),
  stored: new Set<number>(),
  onSync: null as null | (() => Promise<void>),
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => Promise<unknown>) => { h.kept.push(fn); } }));
vi.mock('@/app/api/strava/sync-activities/route', () => ({
  runStravaSyncRequest: async () => { h.synced++; if (h.onSync) await h.onSync(); return new Response('{}'); },
}));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      h.dbReads++;
      const f: Record<string, unknown> = {};
      const q: any = {
        select: () => q, limit: () => q, eq: (k: string, v: unknown) => { f[k] = v; return q; },
        maybeSingle: async () => (table === 'athletes'
          ? { data: h.members.has(f.strava_athlete_id as number) ? { id: 'a1' } : null, error: null }
          : { data: h.stored.has(f.strava_activity_id as number) ? { id: 'x' } : null, error: null }),
      };
      return q;
    },
  }),
}));
// Real-shape events (round 12: strict shape + replay window) and no per-athlete cooldown here —
// these tests are about dedupe and the no-oracle answer; the cooldown has its own file.
const T0 = Math.floor(Date.now() / 1000);
const { POST } = await import('@/app/api/strava/webhook/route');
const post = (b: object) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify({ object_type: 'activity', subscription_id: 7, ...b }) }));
const drain = async () => { while (h.kept.length) await h.kept.shift()!(); };

beforeEach(async () => {
  vi.stubEnv('STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC', '0');
  await drain();
  Object.assign(h, { synced: 0, dbReads: 0, onSync: null });
  h.stored.clear();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('no membership oracle', () => {
  it('member, non-member, stored and retry all get the identical 200 {} with no DB read before it', async () => {
    h.stored.add(900);
    const answers = [
      await post({ aspect_type: 'create', owner_id: 42, object_id: 901, event_time: T0 + 1 }),   // member, new run
      await post({ aspect_type: 'create', owner_id: 99, object_id: 902, event_time: T0 + 1 }),   // stranger
      await post({ aspect_type: 'create', owner_id: 43, object_id: 900, event_time: T0 + 1 }),   // guessed stored id
      await post({ aspect_type: 'create', owner_id: 42, object_id: 901, event_time: T0 + 1 }),   // retry
    ];
    expect(h.dbReads).toBe(0);
    for (const r of answers) {
      expect(r.status).toBe(200);
      expect(await r.text()).toBe('{}');
    }
    await drain();
    expect(h.synced).toBe(1);  // only the member's new run
  });
});

describe('subscription id', () => {
  it('pure: unset = not checked; set = must match', () => {
    expect(fromOurSubscription({ subscription_id: 1 }, '')).toBe(true);
    expect(fromOurSubscription({ subscription_id: 7 }, '7')).toBe(true);
    expect(fromOurSubscription({ subscription_id: 8 }, '7')).toBe(false);
    expect(fromOurSubscription({}, '7')).toBe(false);
  });
  it('a foreign subscription_id is acked {} and never touches the DB', async () => {
    vi.stubEnv('STRAVA_WEBHOOK_SUBSCRIPTION_ID', '7');
    const res = await post({ aspect_type: 'create', owner_id: 42, object_id: 1, event_time: T0 + 9, subscription_id: 8 });
    expect(await res.text()).toBe('{}');
    expect(h.kept).toHaveLength(0);
    expect(h.dbReads).toBe(0);
    const ok = await post({ aspect_type: 'create', owner_id: 42, object_id: 2, event_time: T0 + 9 });
    expect(await ok.text()).toBe('{}');
    expect(h.kept).toHaveLength(1);
  });
});

describe('a create during a running sync is queued', () => {
  it('runs one more pass after the running sync instead of being dropped', async () => {
    await post({ aspect_type: 'create', owner_id: 42, object_id: 501, event_time: T0 + 1 });
    // While that sync runs, the athlete's second run (the cool-down jog) arrives.
    h.onSync = async () => {
      h.onSync = null;
      const r = await post({ aspect_type: 'create', owner_id: 42, object_id: 502, event_time: T0 + 2 });
      expect(await r.text()).toBe('{}');
    };
    await drain();
    expect(h.synced).toBe(2);
  });
  it('an update during a running sync still adds no pass', async () => {
    await post({ aspect_type: 'create', owner_id: 42, object_id: 601, event_time: T0 + 1 });
    h.onSync = async () => { h.onSync = null; await post({ aspect_type: 'update', owner_id: 42, object_id: 601, event_time: T0 + 2 }); };
    await drain();
    expect(h.synced).toBe(1);
  });
});
