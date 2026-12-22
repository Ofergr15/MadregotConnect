// R22 G1 — feedback 197, 155 (Garmin connected, nothing synced for 10/14 days, nobody told) and
// 196, 195, 194, 191, 157, 154, 151 (push endpoints that take pushes and show none, one new
// ticket per change of the set). Through the real handlers: GET /api/athletes/me, the Garmin
// broadcast pass, GET /api/me/data-sources' payload, and GET /api/cron/detect. Synthetic data only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createMemoryDb, uid } from './helpers/memory-db';

const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY).toISOString();

const h = vi.hoisted(() => ({ db: null as null | { client: unknown }, listCalls: [] as string[] }));
vi.mock('@/lib/cron/auth', async () => (await import('./helpers/legacyCronAuth')).legacyCronAuth);
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db!.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/self-or-staff')>()),
  requireCallerForAthlete: async (_r: unknown, id: string) => ({ denied: null, caller: { athleteId: id, isStaff: false, isSuperUser: false } }),
}));
vi.mock('@/lib/cron-pause', () => ({ cronPaused: async () => false }));
vi.mock('@/lib/garmin/client', () => ({
  GarminClient: class {
    constructor(_auth: unknown, private id: string) {}
    // A Garmin that answers nothing useful and never says "refused": the silent case.
    async getActivities() { h.listCalls.push(this.id); throw Object.assign(new Error('Request failed with status code 503'), { response: { status: 503 } }); }
  },
}));

const ATHLETE_COLS = ['id', 'name', 'email', 'garmin_auth', 'strava_auth', 'strava_enabled', 'data_source', 'onboarding_status',
  'avatar_url', 'created_at', 'birth_date', 'gender', 'shoe_size', 'group_id', 'coach_id', 'status', 'active_shoe_id',
  'garmin_last_sync_at', 'garmin_auth_failed_at', 'strava_last_sync_at', 'strava_auth_failed_at',
  'shirt_size', 'phone', 'discoverable', 'pants_size', 'tights_size', 'socks_size', 'week_start_day'];

describe('Garmin that stopped without a refusal (197, 155)', () => {
  beforeEach(() => { h.listCalls = []; });

  it('GET /api/athletes/me: 4 days without a good sync asks for a reconnect (reason stopped); 1 day does not', async () => {
    const db = createMemoryDb({ schema: { athletes: ATHLETE_COLS } });
    h.db = db;
    const stopped = uid();
    const fine = uid();
    db.tables.athletes.push(
      { id: stopped, name: 'Runner A', garmin_auth: 'enc', garmin_last_sync_at: ago(4), garmin_auth_failed_at: null },
      { id: fine, name: 'Runner B', garmin_auth: 'enc', garmin_last_sync_at: ago(1), garmin_auth_failed_at: null },
    );
    const { GET } = await import('@/app/api/athletes/me/route');
    const read = async (id: string) => (await (await GET(new NextRequest(`http://x/api/athletes/me?id=${id}`))).json()).athlete;

    const a = await read(stopped);
    expect(a.garminReconnect).toMatchObject({ needed: true, reason: 'stopped', since: ago(4) });
    expect(a.garminState).toBe('stale');
    const b = await read(fine);
    expect(b.garminReconnect).toMatchObject({ needed: false, reason: null });
    expect(b.garminState).toBe('ok');
  });

  it('a refusal still says refused, as before', async () => {
    const db = createMemoryDb({ schema: { athletes: ATHLETE_COLS } });
    h.db = db;
    const id = uid();
    db.tables.athletes.push({ id, name: 'Runner C', garmin_auth: 'enc', garmin_last_sync_at: ago(5), garmin_auth_failed_at: ago(4) });
    const { GET } = await import('@/app/api/athletes/me/route');
    const a = (await (await GET(new NextRequest(`http://x/api/athletes/me?id=${id}`))).json()).athlete;
    expect(a.garminReconnect).toMatchObject({ needed: true, reason: 'refused' });
    expect(a.garminState).toBe('failed');
  });

  it('GET /api/me/data-sources payload: needsReauth + reauthReason stopped (the native banner reads it)', async () => {
    const { buildDataSourcesPayload } = await import('@/lib/data-sources/native');
    const p = buildDataSourcesPayload({ garmin_auth: 'G', garmin_last_sync_at: ago(4), garmin_auth_failed_at: null },
      [], { state: 'none', imported: 0, reachedMonth: null }, NOW);
    expect(p.garmin).toMatchObject({ needsReauth: true, reauthReason: 'stopped', reauthSince: ago(4) });
    expect(p.strava).toMatchObject({ needsReauth: false, reauthReason: null });
  });

  it('the broadcast pass reaches a member whose row has no coach_id (it never did), and not a removed one', async () => {
    const db = createMemoryDb({ schema: { athletes: ATHLETE_COLS } });
    h.db = db;
    const { COACH_ID } = await import('@/lib/constants');
    db.tables.athletes.push(
      { id: 'club', name: 'club', coach_id: COACH_ID, status: 'active', garmin_auth: { t: 1 }, garmin_last_sync_at: ago(1) },
      { id: 'nocoach', name: 'nocoach', coach_id: null, status: 'active', garmin_auth: { t: 1 }, garmin_last_sync_at: ago(5) },
      { id: 'gone', name: 'gone', coach_id: null, status: 'removed', garmin_auth: { t: 1 }, garmin_last_sync_at: ago(9) },
    );
    const { runSyncRequest } = await import('@/app/api/garmin/sync-activities/route');
    await runSyncRequest(new Request('http://x', { method: 'POST', body: '{}' }));
    expect(h.listCalls.sort()).toEqual(['club', 'nocoach']);
  });
});

describe('dead push endpoints (196, 195, 194, 191, 157, 154, 151)', () => {
  const pushDb = () => createMemoryDb({
    schema: {
      push_subscriptions: ['id', 'athlete_id', 'endpoint', 'created_at', 'last_success_at', 'user_agent'],
      push_deliveries: ['id', 'nid', 'subscription_id', 'athlete_id', 'sent_at', 'accepted', 'shown_at'],
    },
  });
  const sends = (db: ReturnType<typeof pushDb>, subId: string, n: number, shown: boolean) => {
    for (let i = 0; i < n; i++) db.tables.push_deliveries.push({ id: uid(), nid: uid(), subscription_id: subId, sent_at: ago(2 + i), accepted: true, shown_at: shown ? ago(2 + i) : null });
  };

  it('GET /api/cron/detect sweeps an endpoint that took pushes for a month and showed none; keeps live, new and never-sent ones', async () => {
    const db = pushDb();
    h.db = db;
    db.tables.push_subscriptions.push(
      { id: 'live', athlete_id: 'a1', endpoint: 'https://web.push.apple.com/live', created_at: ago(90), last_success_at: ago(1) },
      { id: 'dead', athlete_id: 'a2', endpoint: 'https://web.push.apple.com/dead', created_at: ago(60), last_success_at: ago(45) },
      { id: 'quiet', athlete_id: 'a3', endpoint: 'https://web.push.apple.com/quiet', created_at: ago(60), last_success_at: null },
      { id: 'young', athlete_id: 'a4', endpoint: 'https://web.push.apple.com/young', created_at: ago(10), last_success_at: null },
    );
    sends(db, 'live', 4, true);
    sends(db, 'dead', 4, false);
    sends(db, 'young', 4, false);
    // 'quiet' was sent nothing (every category muted): no evidence, kept.
    const { GET } = await import('@/app/api/cron/detect/route');
    const res = await GET(new Request('http://x/api/cron/detect') as never);
    const body = await res.json();
    expect(body.pushSweep).toEqual({ pruned: 1 });
    expect(db.tables.push_subscriptions.map((s) => s.id).sort()).toEqual(['live', 'quiet', 'young']);
  });

  it('no endpoint in the club confirmed anything for 3 days = a receipt outage: nothing is swept', async () => {
    const { sweepSilentEndpoints } = await import('@/lib/push-ghosts');
    const db = pushDb();
    db.tables.push_subscriptions.push({ id: 'dead', athlete_id: 'a2', endpoint: 'e', created_at: ago(60), last_success_at: ago(45) });
    sends(db, 'dead', 5, false);
    expect(await sweepSilentEndpoints(db.client as never, NOW)).toEqual({ pruned: 0, skipped: 'no_live_receipts' });
    expect(db.tables.push_subscriptions).toHaveLength(1);
  });

  it('the push_orphan finding keeps its key while the set changes, and gets a new one only for a NEW silent endpoint', async () => {
    const { detectPushOrphan } = await import('@/lib/bugs/detectors');
    const ok = { id: 'ok', athlete_id: 'x', created_at: ago(90), last_success_at: ago(1) };
    const o1 = { id: 'o1', athlete_id: 'a', created_at: ago(60), last_success_at: ago(20) };
    const o2 = { id: 'o2', athlete_id: 'b', created_at: ago(60), last_success_at: ago(25) };
    const o3 = { id: 'o3', athlete_id: 'c', created_at: ago(60), last_success_at: ago(15) };
    const k = (subs: typeof ok[]) => detectPushOrphan(subs, NOW)!.key;
    // One older orphan dropped (swept or healed): same ticket.
    expect(k([ok, o1, o2])).toBe(k([ok, o1]));
    // A new one went silent: a new ticket.
    expect(k([ok, o1, o2, o3])).not.toBe(k([ok, o1, o2]));
  });
});
