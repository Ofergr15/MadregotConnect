// A run marked "Only You" in Strava arrives as "רק אני": never public for a moment, never pushed
// to members, and a member's own choice in the app is never made more visible by a sync.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { createMemoryDb } from './helpers/memory-db';

type Row = Record<string, any>;

const h = vi.hoisted(() => ({
  db: null as any,
  list: [] as any[],
  detail: vi.fn(),
  notify: vi.fn(async (_run: unknown) => 0),
  badges: vi.fn(async (..._args: unknown[]) => undefined),
  challenges: vi.fn(async (..._args: unknown[]) => undefined),
  after: [] as Array<() => Promise<unknown>>,
  onList: null as null | (() => void),
}));

vi.mock('next/server', async (orig) => ({ ...(await orig<object>()), after: (fn: () => Promise<unknown>) => { h.after.push(fn); } }));
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db.client }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 't', refresh_token: 'r', expires_at: 9e9 }) }));
vi.mock('@/lib/strava/client', () => ({
  StravaClient: class {
    async getAllActivities() { const l = h.list.map((a) => ({ ...a })); h.onList?.(); return l; }
    getActivity(id: number) { return h.detail(id); }
  },
}));
vi.mock('@/lib/strava/enrich', async (orig) => ({
  ...(await orig<object>()),
  enrichStravaActivity: async () => undefined, getValidStravaToken: async () => 'token', needsStravaEnrich: () => false,
}));
vi.mock('@/lib/features/server', () => ({ isFeatureEnabled: async (f: string) => f === 'strength_training' }));
vi.mock('@/lib/youth/no-gps-store', () => ({ youthGpsStoreGuard: async () => () => false, omitStoredGps: (r: unknown) => r }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ matchAthleteActivities: async () => ({ matched: 0 }) }));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: h.badges }));
vi.mock('@/lib/prs/new-record-alert', () => ({ notifyNewRecords: async () => undefined }));
vi.mock('@/lib/challenges/engine', () => ({ checkAndAwardChallenges: h.challenges }));
vi.mock('@/lib/push', () => ({ notifyTeammatesOfActivity: h.notify }));
vi.mock('@/lib/shoes', () => ({ checkShoeAlert: async () => undefined }));
vi.mock('@/lib/post-workout', () => ({ notifyMainWorkoutFeedback: async () => undefined }));
vi.mock('@/lib/providers/health', () => ({
  looksLikeAuthFailure: () => false, markProviderAuthFailed: async () => undefined, markProviderSynced: async () => undefined,
}));
vi.mock('@/lib/providers/profile', () => ({ fillMissingProfileFields: async () => [], stravaProfileFields: async () => ({}) }));

const { runStravaSyncRequest } = await import('@/app/api/strava/sync-activities/route');
const webhook = await import('@/app/api/strava/webhook/route');

const ATH = 'ath-1';
const ACT_COLS = [
  'id', 'created_at', 'athlete_id', 'strava_activity_id', 'garmin_activity_id', 'source', 'activity_name', 'activity_type', 'start_time',
  'distance', 'duration', 'average_pace', 'average_hr', 'max_hr', 'calories', 'elevation_gain', 'start_lat', 'start_lng', 'end_lat', 'end_lng',
  'moving_duration', 'elapsed_duration', 'gps_points', 'has_polyline', 'shoe_id', 'laps', 'strava_gpx_url', 'exercise_sets', 'strength_hr',
  'suffer_score', 'training_effect',
];

/** `migrated: false` = the code is live and 463 is not pasted yet. */
function makeDb({ migrated = true } = {}) {
  const db = createMemoryDb({
    schema: {
      athletes: ['id', 'name', 'strava_auth', 'strava_athlete_id', 'data_source', 'active_shoe_id', 'gender', 'birth_date', 'coach_id'],
      athlete_activities: [...ACT_COLS, ...(migrated ? ['strava_private'] : [])],
      feed_items: ['id', 'created_at', 'activity_id', 'visibility', ...(migrated ? ['visibility_source'] : [])],
      strava_webhook_events: ['id', 'created_at', 'event_key', 'received_at'],
    },
    unique: { strava_webhook_events: [['event_key']] },
    defaults: migrated ? { athlete_activities: () => ({ strava_private: false }) } : {},
  });
  db.tables.athletes.push({ id: ATH, name: 'רץ', strava_auth: 'x', strava_athlete_id: 42, data_source: 'strava' });
  // trg_feed_item_for_activity: the card is written with the row (its SQL is checked below).
  const rows = db.tables.athlete_activities;
  rows.push = (...added: Row[]) => {
    for (const r of added) {
      Array.prototype.push.call(rows, r);
      const only = r.strava_private === true;
      db.tables.feed_items.push({ id: `card-${r.id}`, activity_id: r.id, visibility: only ? 'private' : 'club', visibility_source: only ? 'strava' : null });
    }
    return rows.length;
  };
  return db;
}

const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000).toISOString().slice(0, 19) + 'Z';
const run = (id: number, extra: Row = {}): Row => ({
  id, name: 'Run', type: 'Run', start_date_local: at(id * 10), distance: 10_000, moving_time: 3000, elapsed_time: 3000, total_elevation_gain: 0, ...extra,
});
const stored = (a: Row, extra: Row = {}): Row => ({
  id: `row-${a.id}`, athlete_id: ATH, strava_activity_id: a.id, garmin_activity_id: -a.id, source: 'strava',
  start_time: a.start_date_local, distance: a.distance, duration: a.moving_time, strava_private: false, ...extra,
});
const sync = async () => (await runStravaSyncRequest(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: ATH }) }))).json();
const rowOf = (id: number) => h.db.tables.athlete_activities.find((r: Row) => r.strava_activity_id === id);
const card = (rowId: string) => h.db.tables.feed_items.find((f: Row) => f.activity_id === rowId);

beforeEach(() => {
  vi.clearAllMocks();
  h.detail.mockReset();
  h.db = makeDb();
  h.list = [];
  h.after = [];
  h.onList = null;
  webhook.resetWebhookCooldown();
  vi.stubEnv('STRAVA_WEBHOOK_SUBSCRIPTION_ID', '');
});

describe('a new run', () => {
  it.each([['private: true', { private: true }], ['visibility only_me', { visibility: 'only_me' }]])('%s: the card is born private and no member is told', async (_n, mark) => {
    h.list = [run(1, mark)];
    await sync();
    expect(card(rowOf(1).id).visibility).toBe('private');
    // Born so: no card was opened and then closed.
    expect(h.db.log.some((q: Row) => q.table === 'feed_items' && q.op === 'update')).toBe(false);
    expect(h.notify).not.toHaveBeenCalled();
    expect(h.badges).toHaveBeenCalledWith(ATH, { privateCard: true });
    expect(h.challenges).toHaveBeenCalledWith(ATH, { privateCard: true });
  });

  it.each([['everyone', { private: false, visibility: 'everyone' }], ['followers_only', { private: false, visibility: 'followers_only' }], ['no mark', {}]])('%s: as today', async (_n, mark) => {
    h.list = [run(1, mark)];
    await sync();
    expect(card(rowOf(1).id).visibility).toBe('club');
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it('before migration 463 a private run is not stored; the others are; it comes in after', async () => {
    h.db = makeDb({ migrated: false });
    h.list = [run(1, { private: true }), run(2)];
    const body = await sync();
    expect(rowOf(1)).toBeUndefined();
    expect(card(rowOf(2).id).visibility).toBe('club');
    expect(h.notify).toHaveBeenCalledTimes(1);
    expect(body.results[0]).toMatchObject({ synced: 1, skippedPrivate: 1 });
    h.db = makeDb();
    await sync();
    expect(card(rowOf(1).id).visibility).toBe('private');
  });

  it('another sync stored it while it was still open: hidden', async () => {
    const a = run(1, { private: true });
    h.list = [a];
    // Far from any twin window, so only the unique key catches it.
    const upsertRace = h.db.client.from;
    let raced = false;
    h.db.client.from = (t: string) => {
      const b = upsertRace(t);
      if (t !== 'athlete_activities') return b;
      const up = b.upsert.bind(b);
      b.upsert = (...args: unknown[]) => { if (!raced) { raced = true; h.db.tables.athlete_activities.push(stored(a)); } return up(...args); };
      return b;
    };
    await sync();
    expect(card('row-1').visibility).toBe('private');
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('strength session: born private too, and not stored before 463', async () => {
    h.list = [run(1, { type: 'WeightTraining', sport_type: 'WeightTraining', distance: 0, private: true })];
    await sync();
    expect(card(rowOf(1).id).visibility).toBe('private');
    h.db = makeDb({ migrated: false });
    await sync();
    expect(rowOf(1)).toBeUndefined();
  });
});

describe('the mark changes in Strava', () => {
  const start = (extraRow: Row = {}, cardPatch: Row = {}, mark: Row = {}) => {
    const a = run(1, mark);
    h.db.tables.athlete_activities.push(stored(a, extraRow));
    Object.assign(card('row-1'), cardPatch);
    h.list = [a];
  };

  it('visible → only me: private, also over the member\'s own "everyone"', async () => {
    start({}, {}, { private: true });
    await sync();
    expect(card('row-1')).toMatchObject({ visibility: 'private', visibility_source: 'strava' });
    h.db = makeDb();
    start({}, { visibility_source: 'member' }, { private: true });
    await sync();
    expect(card('row-1')).toMatchObject({ visibility: 'private', visibility_source: 'member' });
  });

  it('only me → visible: opens again only when Strava alone made it private', async () => {
    start({ strava_private: true });
    expect(card('row-1').visibility).toBe('private');
    await sync();
    expect(card('row-1')).toMatchObject({ visibility: 'club', visibility_source: null });
    expect(rowOf(1).strava_private).toBe(false);
    expect(h.notify).not.toHaveBeenCalled();
  });

  it('only me → visible: a member who chose private here stays private', async () => {
    start({ strava_private: true }, { visibility: 'private', visibility_source: 'member' });
    await sync();
    expect(card('row-1').visibility).toBe('private');
  });

  it('pack-only post hidden by Strava does not come back as club-wide', async () => {
    start({}, { visibility: 'group', visibility_source: null }, { private: true });
    await sync();
    expect(card('row-1').visibility).toBe('private');
    h.list = [run(1)];
    await sync();
    expect(card('row-1').visibility).toBe('private');
  });

  it('still only me in Strava: a run the member opened here stays open', async () => {
    start({ strava_private: true }, { visibility: 'club', visibility_source: 'member' }, { private: true });
    await sync();
    expect(card('row-1').visibility).toBe('club');
  });

  it('a run from before 463: remembered, not touched', async () => {
    start({ strava_private: null }, { visibility: 'club', visibility_source: null }, { private: true });
    await sync();
    expect(card('row-1').visibility).toBe('club');
    expect(rowOf(1).strava_private).toBe(true);
  });

  it('the hide fails: not remembered as done, so the next sync repeats it', async () => {
    start({}, {}, { private: true });
    const from = h.db.client.from;
    h.db.client.from = (t: string) => {
      const b = from(t);
      if (t === 'feed_items') b.update = () => { const e: any = { eq: () => e, is: () => e, neq: () => e, then: (ok: (v: unknown) => unknown) => ok({ error: { code: '57014', message: 'timeout' } }) }; return e; };
      return b;
    };
    await sync();
    expect(rowOf(1).strava_private).toBe(false);
    h.db.client.from = from;
    await sync();
    expect(card('row-1').visibility).toBe('private');
  });

  it("Garmin's copy of the run follows; an open second Strava copy keeps it open", async () => {
    const a = run(1, { private: true });
    h.db.tables.athlete_activities.push(stored(a, { id: 'g', source: 'garmin', strava_activity_id: null, garmin_activity_id: 900 }));
    h.list = [a, { ...a, id: 77, private: false }];
    await sync();
    expect(card('g').visibility).toBe('club');
    h.list = [a];
    await sync();
    expect(card('g').visibility).toBe('private');
  });
});

describe('the webhook says who sees the run changed', () => {
  // One fixed start: read per post, a clock tick between two posts gives both the same
  // event_time, and the webhook drops the second as Strava's retry of the first.
  const startSec = Math.floor(Date.now() / 1000);
  let t = 0;
  const post = async (event: Row) => {
    const res = await webhook.POST(new Request('http://x', { method: 'POST', body: JSON.stringify({
      object_type: 'activity', aspect_type: 'update', object_id: 1, owner_id: 42, event_time: startSec - (t += 1), updates: {}, ...event,
    }) }));
    expect(await res.json()).toEqual({});
  };
  const settle = async () => { while (h.after.length) await h.after.shift()!(); };

  it('hides the run although a sync ran seconds ago (cooldown), also one from before 463', async () => {
    h.db.tables.athlete_activities.push(stored(run(1), { strava_private: null }));
    await post({ object_id: 5, aspect_type: 'create' });
    await settle();
    h.detail.mockResolvedValue(run(1, { private: true }));
    await post({ updates: { private: 'true' } });
    await settle();
    expect(card('row-1').visibility).toBe('private');
  });

  it("can't ask Strava: hides on 'private', opens nothing on 'visible'", async () => {
    h.detail.mockRejectedValue(new Error('429'));
    h.db.tables.athlete_activities.push(stored(run(1)));
    await post({ updates: { private: 'true' } });
    await settle();
    expect(card('row-1').visibility).toBe('private');
    await post({ updates: { private: 'false' } });
    await settle();
    expect(card('row-1').visibility).toBe('private');
    h.detail.mockResolvedValue(run(1));
    await post({ updates: { private: 'false' } });
    await settle();
    expect(card('row-1').visibility).toBe('club');
  });

  it('a flood asks Strava 30 times per 15 minutes for the whole club, then hides without asking', async () => {
    h.detail.mockImplementation(async (id: number) => run(id));
    for (let i = 1; i <= 40; i++) {
      h.db.tables.athletes.push({ id: `a${i}`, strava_auth: 'x', strava_athlete_id: 1000 + i });
      h.db.tables.athlete_activities.push(stored(run(i), { athlete_id: `a${i}` }));
      await post({ object_id: i, owner_id: 1000 + i, updates: { private: 'true' } });
    }
    await settle();
    expect(h.detail).toHaveBeenCalledTimes(30);
    expect(card('row-1').visibility).toBe('club');
    expect(card('row-40').visibility).toBe('private');
  });

  it('a new title and "Only you" in one second: both are handled, and a retry of each is not', async () => {
    h.db.tables.athlete_activities.push(stored(run(1)));
    h.detail.mockResolvedValue(run(1, { private: true }));
    const event_time = startSec - 5000;
    const claimed = () => h.db.tables.strava_webhook_events.filter((r: Row) => r.event_key.startsWith('event:1:update:')).length;
    await post({ event_time, updates: { title: 'x' } });
    await post({ event_time, updates: { private: 'true' } });
    await settle();
    expect(card('row-1').visibility).toBe('private');
    expect(claimed()).toBe(2);
    await post({ event_time, updates: { title: 'x' } });
    await post({ event_time, updates: { private: 'true' } });
    expect(h.after).toHaveLength(0);
    expect(claimed()).toBe(2);
    expect(h.detail).toHaveBeenCalledTimes(1);
  });

  it('a delete in the same second does not make the change before it, or after it, a retry', async () => {
    h.db.tables.athlete_activities.push(stored(run(1)));
    h.detail.mockResolvedValue(run(1, { private: true }));
    const event_time = startSec - 5001;
    await post({ event_time, aspect_type: 'delete' });
    await post({ event_time, updates: { private: 'true' } });
    await post({ event_time, aspect_type: 'delete' });
    await settle();
    expect(card('row-1').visibility).toBe('private');
  });

  it('a forged event does not hide an open run', async () => {
    h.db.tables.athlete_activities.push(stored(run(1)));
    h.detail.mockResolvedValue(run(1));
    await post({ updates: { private: 'true' } });
    await settle();
    expect(card('row-1').visibility).toBe('club');
  });

  it('the run is being imported from an older list right now: hidden by the pass after it', async () => {
    h.list = [run(1)];
    h.detail.mockResolvedValue(run(1, { private: true }));
    await post({ aspect_type: 'create' });
    // While the sync holds its list, the member hides the run and the event finds no row yet.
    let event: Promise<void> | null = null;
    h.onList = () => {
      h.onList = null;
      h.list = [run(1, { private: true })];
      event = post({ updates: { private: 'true' } }).then(settle);
    };
    await h.after.shift()!();
    await event;
    expect(card(rowOf(1).id).visibility).toBe('private');
  });
});

describe('migration 463', () => {
  const sql = readFileSync('supabase/migrations/463_strava_private_runs.sql', 'utf8');
  it('the card is private in the insert itself, and stored runs are not judged', () => {
    const fn = sql.slice(sql.indexOf('CREATE OR REPLACE FUNCTION feed_item_for_activity'));
    expect(fn).toMatch(/CASE WHEN NEW\.strava_private IS TRUE THEN 'private' ELSE 'club' END/);
    expect(fn).toMatch(/CASE WHEN NEW\.strava_private IS TRUE THEN 'strava' ELSE NULL END/);
    expect(fn).toMatch(/hiddenFields/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS strava_private boolean;/);
    expect(sql).not.toMatch(/^\s*UPDATE /m);
    expect(sql).toMatch(/^BEGIN;\nSET LOCAL lock_timeout = '5s';/m);
    expect(sql.search(/^BEGIN;/m)).toBeLessThan(sql.indexOf('ALTER TABLE'));
    expect(sql.split('\n')[0]).toContain("pg_get_functiondef('feed_item_for_activity'::regproc)");
  });
});
