// Round 12 (#338), on top of #386's no-oracle webhook: what #284 had extra (constant-time verify
// token, strict shape + replay window, cross-instance dedupe via a claim row), plus production
// refuses events while STRAVA_WEBHOOK_SUBSCRIPTION_ID is unset, and a per-athlete sync cooldown.
// Every refusal keeps #386's answer: 200 {} with no DB read before it.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  claimStravaEvent, cooldownKey, createCooldown, MAX_EVENT_AGE_S, MAX_EVENT_SKEW_S, purgeOldStravaEvents,
  subscriptionMissingInProduction, syncCooldownMs, verifyStravaEvent, verifyTokenMatches, type EventStore,
} from '@/lib/strava/webhook-verify';

const NOW = 1_800_000_000;
const ev = (p: Record<string, unknown> = {}) => ({
  object_type: 'activity', aspect_type: 'create', object_id: 111, owner_id: 42, event_time: NOW - 5, subscription_id: 9001, updates: {}, ...p,
});

describe('verifyStravaEvent (strict shape + replay window)', () => {
  it('accepts a real-shape event and returns only the known fields', () => {
    expect(verifyStravaEvent(ev({ extra: 'x' }), { nowS: NOW })).toEqual({
      ok: true, event: { object_type: 'activity', aspect_type: 'create', object_id: 111, owner_id: 42, event_time: NOW - 5, subscription_id: 9001 },
    });
  });
  it.each([
    ['not an object', 'x'],
    ['array', [ev()]],
    ['unknown object_type', ev({ object_type: 'route' })],
    ['unknown aspect', ev({ aspect_type: 'merge' })],
    ['string ids', ev({ object_id: '111' })],
    ['negative owner', ev({ owner_id: -1 })],
    ['float time', ev({ event_time: NOW - 0.5 })],
    ['missing time', ev({ event_time: undefined })],
    ['bad subscription type', ev({ subscription_id: 'abc' })],
  ])('refuses %s as shape', (_n, payload) => {
    expect(verifyStravaEvent(payload, { nowS: NOW })).toEqual({ ok: false, reason: 'shape' });
  });
  it('replay window: older than a day or more than 10 min ahead is refused', () => {
    expect(verifyStravaEvent(ev({ event_time: NOW - MAX_EVENT_AGE_S }), { nowS: NOW }).ok).toBe(true);
    expect(verifyStravaEvent(ev({ event_time: NOW - MAX_EVENT_AGE_S - 1 }), { nowS: NOW })).toEqual({ ok: false, reason: 'stale' });
    expect(verifyStravaEvent(ev({ event_time: NOW + MAX_EVENT_SKEW_S }), { nowS: NOW }).ok).toBe(true);
    expect(verifyStravaEvent(ev({ event_time: NOW + MAX_EVENT_SKEW_S + 1 }), { nowS: NOW })).toEqual({ ok: false, reason: 'future' });
  });
});

describe('verifyTokenMatches (constant time)', () => {
  it('matches only the exact token; empty never matches', () => {
    expect(verifyTokenMatches('abc', 'abc')).toBe(true);
    expect(verifyTokenMatches('abd', 'abc')).toBe(false);
    expect(verifyTokenMatches('abcd', 'abc')).toBe(false);
    expect(verifyTokenMatches('', '')).toBe(false);
    expect(verifyTokenMatches(null, undefined)).toBe(false);
    expect(verifyTokenMatches('x', undefined)).toBe(false);
  });
});

describe('production needs the subscription id; the cooldown', () => {
  it('only VERCEL_ENV=production with the id unset refuses', () => {
    expect(subscriptionMissingInProduction({ VERCEL_ENV: 'production' })).toBe(true);
    expect(subscriptionMissingInProduction({ VERCEL_ENV: 'production', STRAVA_WEBHOOK_SUBSCRIPTION_ID: '  ' })).toBe(true);
    expect(subscriptionMissingInProduction({ VERCEL_ENV: 'production', STRAVA_WEBHOOK_SUBSCRIPTION_ID: '9001' })).toBe(false);
    expect(subscriptionMissingInProduction({ VERCEL_ENV: 'preview' })).toBe(false);
    expect(subscriptionMissingInProduction({})).toBe(false);
  });
  it('cooldown seconds: default 60, 0 = off, junk = default', () => {
    expect(syncCooldownMs({})).toBe(60_000);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: '0' })).toBe(0);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: '120' })).toBe(120_000);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: '-3' })).toBe(60_000);
    expect(syncCooldownMs({ STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC: 'x' })).toBe(60_000);
  });
  it('per owner: one slot per window, other owners unaffected, free again after it', () => {
    const c = createCooldown();
    expect(c.take('42', 60_000, 0)).toBe(true);
    expect(c.take('42', 60_000, 59_999)).toBe(false);
    expect(c.take('43', 60_000, 10)).toBe(true);
    expect(c.take('42', 60_000, 60_000)).toBe(true);
    expect(c.take('42', 0, 60_001)).toBe(true); // off
    expect(cooldownKey('42', 60_000, 125_000)).toBe('cooldown:42:2');
  });
});

function memStore(opts: { missing?: boolean; fail?: boolean } = {}) {
  const keys = new Set<string>();
  const deletes: string[] = [];
  const db: EventStore = {
    from: () => ({
      insert: async ({ event_key }) => {
        if (opts.missing) return { error: { code: 'PGRST205', message: 'Could not find the table' } };
        if (opts.fail) return { error: { code: '57014', message: 'timeout' } };
        if (keys.has(event_key)) return { error: { code: '23505', message: 'duplicate key' } };
        keys.add(event_key);
        return { error: null };
      },
      delete: () => ({ lt: async (_c, v) => { deletes.push(v); return { error: null }; } }),
    }),
  };
  return { db, deletes };
}

describe('claimStravaEvent (cross-instance)', () => {
  it('first, then duplicate', async () => {
    const { db } = memStore();
    expect(await claimStravaEvent(db, 'k')).toBe('first');
    expect(await claimStravaEvent(db, 'k')).toBe('duplicate');
    expect(await claimStravaEvent(db, 'k2')).toBe('first');
  });
  it('unknown when 386 is not applied (quietly) or the insert fails (logged)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await claimStravaEvent(memStore({ missing: true }).db, 'k')).toBe('unknown');
    expect(err).not.toHaveBeenCalled();
    expect(await claimStravaEvent(memStore({ fail: true }).db, 'k')).toBe('unknown');
    expect(err).toHaveBeenCalledTimes(1);
    expect(await claimStravaEvent({ from: () => { throw new Error('x'); } } as unknown as EventStore, 'k')).toBe('unknown');
    err.mockRestore();
  });
  it('purge deletes claims older than 7 days', async () => {
    const { db, deletes } = memStore();
    await purgeOldStravaEvents(db, Date.parse('2026-11-28T00:00:00Z'));
    expect(deletes).toEqual(['2026-11-21T00:00:00.000Z']);
  });
});

// ── the route ────────────────────────────────────────────────────────────────
const h = vi.hoisted(() => ({
  kept: [] as Array<() => Promise<unknown>>,
  synced: 0,
  claimed: new Set<string>(),
  dbCalls: 0,
}));
vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => Promise<unknown>) => { h.kept.push(fn); } }));
vi.mock('@/app/api/strava/sync-activities/route', () => ({ runStravaSyncRequest: async () => { h.synced++; return new Response('{}'); } }));
vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    from(table: string) {
      h.dbCalls++;
      if (table === 'strava_webhook_events') {
        return {
          insert: async ({ event_key }: { event_key: string }) => {
            if (h.claimed.has(event_key)) return { error: { code: '23505', message: 'dup' } };
            h.claimed.add(event_key);
            return { error: null };
          },
          delete: () => ({ lt: async () => ({ error: null }) }),
        };
      }
      const q: Record<string, unknown> = {};
      q.select = () => q; q.eq = () => q; q.limit = () => q;
      q.maybeSingle = async () => (table === 'athletes' ? { data: { id: 'a1' }, error: null } : { data: null, error: null });
      return q;
    },
  }),
}));

const { GET, POST, resetWebhookCooldown } = await import('@/app/api/strava/webhook/route');
const nowS = () => Math.floor(Date.now() / 1000);
const post = (b: object) => POST(new Request('http://x', { method: 'POST', body: JSON.stringify(b) }));
const drain = async () => { while (h.kept.length) await h.kept.shift()!(); };

beforeEach(async () => {
  await drain();
  Object.assign(h, { synced: 0, dbCalls: 0 });
  h.claimed.clear();
  resetWebhookCooldown();
  vi.stubEnv('STRAVA_WEBHOOK_SUBSCRIPTION_ID', '9001');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('POST /api/strava/webhook — refusals keep the 200 {} and read nothing', () => {
  it.each([
    ['production with no subscription id', () => { vi.stubEnv('VERCEL_ENV', 'production'); vi.stubEnv('STRAVA_WEBHOOK_SUBSCRIPTION_ID', ''); }, {}],
    ['bad shape (string owner_id)', () => {}, { owner_id: '42' }],
    ['replayed (3 days old)', () => {}, { event_time: Math.floor(Date.now() / 1000) - 3 * 86_400 }],
    ['far in the future', () => {}, { event_time: Math.floor(Date.now() / 1000) + 86_400 }],
  ])('%s', async (_n, setup, patch) => {
    setup();
    const res = await post(ev({ event_time: nowS(), ...patch }));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('{}');
    expect(h.kept).toHaveLength(0);
    await drain();
    expect(h.synced).toBe(0);
    expect(h.dbCalls).toBe(0);
  });
  it('production WITH the id set still syncs', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    await post(ev({ event_time: nowS() }));
    await drain();
    expect(h.synced).toBe(1);
  });
});

describe('cross-instance dedupe', () => {
  it('the same event on a second, cold instance syncs once — via the DB claim, still answered {}', async () => {
    vi.stubEnv('STRAVA_WEBHOOK_SYNC_COOLDOWN_SEC', '0');
    const t = nowS();
    await post(ev({ object_id: 5005, event_time: t }));
    await drain();
    expect(h.synced).toBe(1);
    vi.resetModules(); // a cold instance: empty in-memory sets
    const fresh = await import('@/app/api/strava/webhook/route');
    const res = await fresh.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(ev({ object_id: 5005, event_time: t })) }));
    expect(await res.text()).toBe('{}');
    await drain();
    expect(h.synced).toBe(1);
  });
});

describe('per-athlete cooldown', () => {
  it('a burst of distinct forged creates for one athlete costs one sync; another athlete is not held', async () => {
    const t = nowS();
    for (let i = 0; i < 20; i++) {
      const r = await post(ev({ object_id: 8000 + i, event_time: t }));
      expect(await r.text()).toBe('{}');
      await drain();
    }
    expect(h.synced).toBe(1);
    await post(ev({ owner_id: 77, object_id: 9100, event_time: t }));
    await drain();
    expect(h.synced).toBe(2);
  });
  it('the cooldown holds across instances through the claim row', async () => {
    const t = nowS();
    await post(ev({ object_id: 8100, event_time: t }));
    await drain();
    vi.resetModules();
    const fresh = await import('@/app/api/strava/webhook/route');
    await fresh.POST(new Request('http://x', { method: 'POST', body: JSON.stringify(ev({ object_id: 8101, event_time: t })) }));
    await drain();
    expect(h.synced).toBe(1);
  });
  it('a create while the sync runs is still queued (#386), not eaten by the cooldown', async () => {
    const t = nowS();
    await post(ev({ object_id: 8200, event_time: t }));
    await post(ev({ object_id: 8201, event_time: t })); // in flight → queue_rerun
    await drain();
    expect(h.synced).toBe(2);
  });
});

describe('GET /api/strava/webhook handshake', () => {
  it('echoes the challenge only for the exact verify token', async () => {
    vi.stubEnv('STRAVA_WEBHOOK_VERIFY_TOKEN', 'secret-token');
    const get = (tok: string) => GET(new Request(`http://x/api/strava/webhook?hub.mode=subscribe&hub.verify_token=${tok}&hub.challenge=c1`));
    const ok = await get('secret-token');
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ 'hub.challenge': 'c1' });
    expect((await get('secret-tokeN')).status).toBe(403);
    expect((await get('')).status).toBe(403);
    vi.stubEnv('STRAVA_WEBHOOK_VERIFY_TOKEN', '');
    expect((await get('')).status).toBe(403);
  });
});
