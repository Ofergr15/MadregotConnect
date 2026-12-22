import { describe, expect, it, vi, beforeEach } from 'vitest';

/**
 * Sentry WEB-6, strava/sync-activities. The cross-source twin check ran one
 * athlete_activities query per new Strava run — and a run with a Garmin twin is
 * skipped, never stored under its strava_activity_id, so it was "new" again on
 * every sync. An athlete with both providers paid one read per Garmin-exported run
 * in the window, every poll and every app open. The check now runs in memory
 * against the athlete's rows the sync already reads (and the runs it inserts).
 */
type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  db: null as unknown as { from: (t: string) => unknown },
  activities: [] as Row[],
  notify: vi.fn(async () => 0),
  /** Rows another sync writes after this one read its snapshot (landed before the live re-check). */
  lateRows: [] as Row[],
}));

vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => h.db }));
vi.mock('@/lib/encryption', () => ({ decrypt: () => ({ access_token: 't', refresh_token: 'r', expires_at: 9e9 }) }));
vi.mock('@/lib/strava/client', () => ({
  StravaClient: class { async getAllActivities() { return h.activities; } },
}));
vi.mock('@/lib/strava/enrich', () => ({
  enrichStravaActivity: vi.fn(async () => undefined),
  getValidStravaToken: async () => 'token',
  isMissingColumnError: () => false,
  needsStravaEnrich: () => false,
}));
vi.mock('@/lib/activities/strength-sync', () => ({ syncStravaStrength: async () => 0 }));
vi.mock('@/lib/plans/match-athlete-activities', () => ({ matchAthleteActivities: async () => ({ matched: 0 }) }));
vi.mock('@/lib/badges/award-engine', () => ({ checkAndAwardBadges: async () => undefined }));
vi.mock('@/lib/prs/new-record-alert', () => ({ notifyNewRecords: async () => undefined }));
vi.mock('@/lib/challenges/engine', () => ({ checkAndAwardChallenges: async () => undefined }));
vi.mock('@/lib/push', () => ({ notifyTeammatesOfActivity: h.notify }));
vi.mock('@/lib/shoes', () => ({ checkShoeAlert: async () => undefined }));
vi.mock('@/lib/post-workout', () => ({ notifyMainWorkoutFeedback: async () => undefined }));
vi.mock('@/lib/providers/health', () => ({
  looksLikeAuthFailure: () => false, markProviderAuthFailed: async () => undefined, markProviderSynced: async () => undefined,
}));
vi.mock('@/lib/providers/profile', () => ({ fillMissingProfileFields: async () => [], stravaProfileFields: async () => ({}) }));
vi.mock('@/lib/auth/self-or-staff', () => ({ requireCallerForAthlete: async () => ({ denied: null }), resolveVerifiedCaller: async () => ({ denied: null }) }));

const { runStravaSyncRequest } = await import('@/app/api/strava/sync-activities/route');

/** A PostgREST stand-in that counts the start_time-window reads on athlete_activities. */
function fakeDb(tables: Record<string, Row[]>) {
  const windowReads: number[] = [];
  let nextId = 1;
  const db = {
    tables,
    windowReads,
    from(table: string) {
      const preds: Array<(r: Row) => boolean> = [];
      let range: [number, number] | null = null;
      let windowed = false;
      let patch: Row | null = null;
      let upsertRow: Row | null = null;
      const rows = () => (tables[table] ||= []);
      const run = () => {
        if (upsertRow) {
          const r = upsertRow;
          const clash = rows().some((x) => x.athlete_id === r.athlete_id && x.garmin_activity_id === r.garmin_activity_id);
          if (clash) return { data: [], error: null };
          const stored = { id: `new-${nextId++}`, ...r };
          rows().push(stored);
          return { data: [{ id: stored.id }], error: null };
        }
        if (table === 'athlete_activities' && windowed) {
          windowReads.push(1);
          rows().push(...h.lateRows.splice(0));
        }
        let hit = rows().filter((r) => preds.every((p) => p(r)));
        if (patch) for (const r of hit) Object.assign(r, patch);
        hit = [...hit].sort((a, b) => String(a.id).localeCompare(String(b.id)));
        if (range) hit = hit.slice(range[0], range[1] + 1);
        return { data: hit.map((r) => ({ ...r })), error: null };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        eq: (k: string, v: unknown) => { preds.push((r) => r[k] === v); return b; },
        not: (k: string, _o: string, v: unknown) => { preds.push((r) => (r[k] ?? null) !== v); return b; },
        or: () => b,
        in: (k: string, vs: unknown[]) => { preds.push((r) => vs.includes(r[k])); return b; },
        is: (k: string, v: unknown) => { preds.push((r) => (r[k] ?? null) === v); return b; },
        gte: (k: string, v: string) => { windowed = true; preds.push((r) => new Date(String(r[k])).getTime() >= new Date(v).getTime()); return b; },
        lte: (k: string, v: string) => { windowed = true; preds.push((r) => new Date(String(r[k])).getTime() <= new Date(v).getTime()); return b; },
        order: () => b, limit: () => b, returns: () => b,
        range: (a: number, z: number) => { range = [a, z]; return b; },
        update: (p: Row) => { patch = p; return b; },
        upsert: (r: Row) => { upsertRow = r; return b; },
        maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: null }; },
        then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
      };
      return b;
    },
  };
  return db;
}

const ATHLETE = 'ath-1';
const day = (i: number) => new Date(Date.UTC(2026, 10, 1 + i, 6, 0, 0)).toISOString().replace('.000Z', 'Z');

/** A Strava run; `twin` adds the Garmin row for the same run (Garmin auto-export). */
function scenario(n: number, twinEvery: number) {
  const activities: Row[] = [];
  const stored: Row[] = [];
  for (let i = 0; i < n; i++) {
    const start = day(i);
    activities.push({ id: 1000 + i, type: 'Run', name: `Run ${i}`, start_date_local: start, distance: 10000, moving_time: 3000, elapsed_time: 3050, map: {} });
    if (i % twinEvery === 0) {
      stored.push({ id: `g-${i}`, athlete_id: ATHLETE, source: 'garmin', garmin_activity_id: 50 + i, strava_activity_id: null, start_time: start, distance: 10020, duration: 3040, laps: [] });
    }
  }
  // Two recordings of one run, both on Strava, 30 s apart: the second must see the first,
  // which this same sync inserts — the per-run query saw it, the pool has to as well.
  const last = n;
  activities.push({ id: 1000 + last, type: 'Run', name: 'watch', start_date_local: day(last), distance: 8000, moving_time: 2400, elapsed_time: 2400, map: {} });
  activities.push({ id: 2000 + last, type: 'Run', name: 'band', start_date_local: day(last).replace(':00:00Z', ':00:30Z'), distance: 8100, moving_time: 2390, elapsed_time: 2390, map: {} });
  return { activities, stored };
}

async function sync(stored: Row[]) {
  const db = fakeDb({
    athletes: [{ id: ATHLETE, name: 'A', strava_auth: 'enc', data_source: 'strava', active_shoe_id: null, gender: 'm', birth_date: null, coach_id: null }],
    athlete_activities: stored.map((r) => ({ ...r })),
  });
  h.db = db;
  const res = await runStravaSyncRequest(new Request('http://x', { method: 'POST', body: JSON.stringify({ athleteId: ATHLETE }) }));
  const body = await res.json();
  return { db, body };
}

beforeEach(() => { h.notify.mockClear(); h.lateRows = []; });

describe('strava sync: cross-source twin check is not a query per run (WEB-6)', () => {
  it('40 runs, every other one with a Garmin twin: no per-run window read, same rows stored', async () => {
    const { activities, stored } = scenario(40, 2);
    h.activities = activities;
    const { db, body } = await sync(stored);

    // Twins skipped (20), the rest stored (20), and of the watch/band pair only the first.
    expect(body.results[0].synced).toBe(21);
    expect(h.notify).toHaveBeenCalledTimes(21);
    expect(db.tables.athlete_activities.filter((r) => r.source === 'strava').map((r) => r.strava_activity_id)).not.toContain(2040);

    // Before: one start_time-window read per new candidate run (42 here).
    expect(db.windowReads.length).toBe(0);
  });

  it('a second sync stores nothing and still reads no window per run', async () => {
    const { activities, stored } = scenario(40, 2);
    h.activities = activities;
    const first = await sync(stored);
    // Re-run against the rows the first sync left behind.
    const second = await sync(first.db.tables.athlete_activities);
    expect(second.body.results[0].synced).toBe(0);
    // Before: 21 — the 20 Garmin-twinned runs and the dropped band copy are never stored,
    // so they were re-checked with a query each on every sync, forever.
    expect(second.db.windowReads.length).toBe(0);
  });

  it('a run from today that Garmin stored after the snapshot is not inserted a second time', async () => {
    const start = new Date(Date.now() - 2 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    h.activities = [{ id: 7001, type: 'Run', name: 'today', start_date_local: start, distance: 10000, moving_time: 3000, elapsed_time: 3050, map: {} }];
    h.lateRows = [{ id: 'g-late', athlete_id: ATHLETE, source: 'garmin', garmin_activity_id: 99, strava_activity_id: null, start_time: start, distance: 10010, duration: 3040, laps: [] }];
    const { db, body } = await sync([]);
    expect(body.results[0].synced).toBe(0);
    expect(db.tables.athlete_activities.filter((r) => r.source === 'strava')).toHaveLength(0);
    expect(h.notify).not.toHaveBeenCalled();
    // One live read, for the one recent candidate.
    expect(db.windowReads.length).toBe(1);
  });

  it('a run from today with no twin is still stored', async () => {
    const start = new Date(Date.now() - 2 * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
    h.activities = [{ id: 7002, type: 'Run', name: 'today', start_date_local: start, distance: 10000, moving_time: 3000, elapsed_time: 3050, map: {} }];
    const { body } = await sync([]);
    expect(body.results[0].synced).toBe(1);
  });
});
