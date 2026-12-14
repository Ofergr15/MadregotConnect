// d0112 item 7 — a runner's record on their profile (GET /api/athletes/prs) is the SAME record
// the club table lists for them (GET /api/club/records, built by computeClubRecords): same
// time, same run, same date, same source. Proven three ways:
//   1. the pure rule: recordBests answers the same for any row order (the tie used to follow
//      the caller's query order — newest-first on the profile, by id in the club snapshot);
//   2. the real handlers on one in-memory database: the profile route and the club snapshot
//      agree bucket by bucket, through a tie, a run taken out, a stated time, a typo'd stated
//      time and a non-run;
//   3. the wiring: every record reader goes through recordBests, and stating / clearing a
//      time dates the club snapshot back the way taking a run out already did.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { recordBests } from '@/lib/prs/record-bests';
import { computeDistanceBests, type RunActivityRow } from '@/lib/prs/pr-buckets';
import { COACH_ID } from '@/lib/constants';
import { CLUB_RECORDS_KEY, computeClubRecordsSnapshot } from '@/lib/prs/club-records-store';
import { filterRecordTable } from '@/lib/records/board';

const run = (id: string, start: string, km: number, sec: number, type = 'running'): RunActivityRow & { id: string } => ({
  id, activity_name: id, activity_type: type, start_time: start, distance: km * 1000, duration: sec,
});

describe('recordBests — one answer whatever the row order', () => {
  // Two equal 5K times. The id order ('a…' < 'z…') is the OPPOSITE of the date order, which
  // is what the club snapshot (order by id) and the profile (start_time desc) disagreed on.
  const older = run('z-older', '2026-03-01T07:00:00', 5, 1200);
  const newer = run('a-newer', '2026-09-01T07:00:00', 5, 1200);
  const slower = run('m-slow', '2026-10-01T07:00:00', 5, 1300);

  it('a tie goes to the earlier run, in every order', () => {
    const orders = [[older, newer, slower], [newer, older, slower], [slower, newer, older], [slower, older, newer]];
    for (const o of orders) {
      const b = recordBests(o).find((x) => x.key === '5k')!;
      expect(b).toMatchObject({ seconds: 1200, activityId: 'z-older', date: '2026-03-01T07:00:00' });
    }
  });

  it('equal time AND equal start: the smaller id, in every order', () => {
    const twinA = run('id-a', '2026-03-01T07:00:00', 5, 1200);
    const twinB = run('id-b', '2026-03-01 07:00:00', 5, 1200);   // same instant, other spelling
    expect(computeDistanceBests([twinB, twinA])[0].activityId).toBe('id-a');
    expect(computeDistanceBests([twinA, twinB])[0].activityId).toBe('id-a');
  });

  it('is exactly computeDistanceBests over qualifying runs + the stated times', () => {
    const ride = run('ride', '2026-05-01T07:00:00', 5, 600, 'cycling');
    const b = recordBests([ride, slower]).find((x) => x.key === '5k')!;
    expect(b.activityId).toBe('m-slow');                                // the ride never counts
    const stated = recordBests([slower], { overrides: [{ bucketKey: '5k', seconds: 1190, achievedOn: '2026-04-04', note: null, hidden: false }] });
    expect(stated.find((x) => x.key === '5k')).toMatchObject({ seconds: 1190, source: 'manual', activityId: null });
  });
});

// ── the real handlers on one database ───────────────────────────────────────

let db: ReturnType<typeof createMemoryDb>;
let caller = { athleteId: 'a1', isStaff: false, isSuperUser: false };
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/auth/self-or-staff', async (orig) => ({
  ...(await orig() as object),
  resolveVerifiedCaller: async () => ({ denied: null, caller }),
  requireCallerForAthlete: async () => ({ denied: null, caller }),
}));
const prsRoute = await import('@/app/api/athletes/prs/route');

const ATHLETE_COLS = ['id', 'name', 'group_id', 'gender', 'coach_id', 'status', 'is_test_account', 'leaderboard_opt_out', 'default_hidden_fields'];

function seed() {
  db = createMemoryDb({
    schema: {
      athletes: ATHLETE_COLS,
      athlete_activities: ['id', 'athlete_id', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration', 'laps'],
      athlete_pr_overrides: ['athlete_id', 'bucket_key', 'seconds', 'achieved_on', 'note', 'hidden', 'updated_at'],
      athlete_pr_override_events: ['athlete_id', 'bucket_key', 'action', 'seconds', 'previous_seconds', 'achieved_on', 'changed_by', 'changed_at'],
      athlete_pr_exclusions: ['athlete_id', 'activity_id', 'bucket_key'],
      app_settings: ['key', 'value', 'updated_at'],
    },
  });
  const t = db.tables;
  t.athletes.push(
    { id: 'a1', name: 'דנה', group_id: null, gender: 'female', coach_id: COACH_ID, status: 'active', is_test_account: false, leaderboard_opt_out: false, default_hidden_fields: [] },
    { id: 'a2', name: 'יואב', group_id: null, gender: 'male', coach_id: COACH_ID, status: 'active', is_test_account: false, leaderboard_opt_out: true, default_hidden_fields: [] },
  );
  // Inserted in an order that is neither by id nor by date.
  t.athlete_activities.push(
    { id: 'b-5k-new', athlete_id: 'a1', activity_name: 'tie, newer', activity_type: 'running', start_time: '2026-09-01T07:00:00', distance: 5000, duration: 1200, laps: null },
    { id: 'c-ride', athlete_id: 'a1', activity_name: 'ride', activity_type: 'cycling', start_time: '2026-08-01T07:00:00', distance: 10000, duration: 900, laps: null },
    { id: 'y-5k-old', athlete_id: 'a1', activity_name: 'tie, older', activity_type: 'running', start_time: '2026-03-01T07:00:00', distance: 5000, duration: 1200, laps: null },
    { id: 'd-10k-out', athlete_id: 'a1', activity_name: 'taken out', activity_type: 'running', start_time: '2026-06-01T07:00:00', distance: 10000, duration: 2300, laps: null },
    { id: 'e-10k', athlete_id: 'a1', activity_name: '10k', activity_type: 'running', start_time: '2026-07-01T07:00:00', distance: 10000, duration: 2500, laps: null },
    { id: 'f-hm', athlete_id: 'a1', activity_name: 'hm', activity_type: 'running', start_time: '2026-04-01T07:00:00', distance: 21100, duration: 6000, laps: null },
    { id: 'g-a2', athlete_id: 'a2', activity_name: 'a2 5k', activity_type: 'running', start_time: '2026-05-01T07:00:00', distance: 5000, duration: 1100, laps: null },
  );
  t.athlete_pr_exclusions.push({ athlete_id: 'a1', activity_id: 'd-10k-out', bucket_key: '10k' });
  // A stated half-marathon, and a typo'd marathon (4 minutes) from before the entry form checked it.
  t.athlete_pr_overrides.push(
    { athlete_id: 'a1', bucket_key: 'hm', seconds: 5900, achieved_on: '2026-02-02', note: null, hidden: false, updated_at: '2026-02-02' },
    { athlete_id: 'a1', bucket_key: 'fm', seconds: 240, achieved_on: null, note: null, hidden: false, updated_at: '2026-02-02' },
  );
}

const pick = (b: { seconds: number | null; activityId: string | null; date: string | null; source?: string }) =>
  ({ seconds: b.seconds, activityId: b.activityId, date: b.date, source: b.source });

describe('the profile route and the club table — same input, same record', () => {
  beforeEach(() => { seed(); caller = { athleteId: 'a1', isStaff: false, isSuperUser: false }; });

  it('agree bucket by bucket (tie, run taken out, stated time, typo, a ride)', async () => {
    const res = await prsRoute.GET(new Request('http://x/api/athletes/prs?athleteId=a1'));
    expect(res.status).toBe(200);
    const profile = (await res.json()).distanceBests as Array<{ key: string; seconds: number | null; activityId: string | null; date: string | null; source: string }>;
    const snapshot = await computeClubRecordsSnapshot(db.client as never);

    for (const p of profile) {
      const entry = snapshot.buckets.find((b) => b.key === p.key)!.entries.find((e) => e.athleteId === 'a1');
      if (p.seconds == null) expect(entry).toBeUndefined();
      else expect(pick(entry!)).toEqual(pick(p));
    }
    // And the answers are the ones intended, not just equal.
    const by = new Map(profile.map((p) => [p.key, p]));
    expect(by.get('5k')).toMatchObject({ seconds: 1200, activityId: 'y-5k-old' });   // earlier of the tie
    expect(by.get('10k')).toMatchObject({ seconds: 2500, activityId: 'e-10k' });     // taken-out run stays out, ride never in
    expect(by.get('hm')).toMatchObject({ seconds: 5900, source: 'manual' });
    // A typo'd stated time (faster than the world record) is ignored on BOTH — the one
    // plausibility rule (lib/prs/plausible-time.ts, d0112 item 4) — so with no marathon run
    // behind it the bucket is empty on the profile and a1 is absent from the club table.
    expect(by.get('fm')).toMatchObject({ seconds: null, source: 'auto' });
  });

  it('an opted-out runner keeps their record on their profile and is simply absent from the shown table', async () => {
    caller = { athleteId: 'a2', isStaff: false, isSuperUser: false };
    const profile = (await (await prsRoute.GET(new Request('http://x/api/athletes/prs?athleteId=a2'))).json()).distanceBests;
    const snapshot = await computeClubRecordsSnapshot(db.client as never);
    const five = snapshot.buckets.find((b) => b.key === '5k')!;
    const raw = five.entries.find((e) => e.athleteId === 'a2')!;
    expect(pick(raw)).toEqual(pick(profile.find((p: { key: string }) => p.key === '5k')));
    const facts = new Map([['a1', {}], ['a2', { optOut: true }]]);
    const shown = filterRecordTable(five.entries, facts as never, () => false, {});
    expect(shown.map((r) => r.entry.athleteId)).not.toContain('a2');
    // No rank either — the profile can't name a place on a table it isn't on.
    expect(profile.find((p: { key: string }) => p.key === '5k').clubRank).toBeNull();
  });
});

describe('stating or clearing a time dates the club snapshot back', () => {
  beforeEach(() => {
    seed();
    caller = { athleteId: 'a1', isStaff: false, isSuperUser: false };
    db.tables.app_settings.push({ key: CLUB_RECORDS_KEY, value: JSON.stringify({ computedAt: new Date().toISOString(), buckets: [], athleteCount: 0 }), updated_at: 'x' });
  });
  const computedAt = () => JSON.parse(db.tables.app_settings.find((r) => r.key === CLUB_RECORDS_KEY)!.value).computedAt;

  it('PUT', async () => {
    const res = await prsRoute.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ athleteId: 'a1', bucketKey: '10k', time: '41:58' }) }));
    expect(res.status).toBe(200);
    expect(computedAt()).toBe(new Date(0).toISOString());
  });

  it('DELETE', async () => {
    await prsRoute.PUT(new Request('http://x', { method: 'PUT', body: JSON.stringify({ athleteId: 'a1', bucketKey: '10k', time: '41:58' }) }));
    db.tables.app_settings[0].value = JSON.stringify({ computedAt: new Date().toISOString(), buckets: [], athleteCount: 0 });
    const res = await prsRoute.DELETE(new Request('http://x/api/athletes/prs?athleteId=a1&bucketKey=10k', { method: 'DELETE' }));
    expect(res.status).toBe(200);
    expect(computedAt()).toBe(new Date(0).toISOString());
  });
});

describe('wiring — every record reader goes through recordBests', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), p), 'utf8');
  it.each([
    'src/app/api/athletes/prs/route.ts',
    'src/app/api/athletes/[id]/stats/route.ts',
    'src/lib/prs/club-records.ts',
  ])('%s', (p) => {
    const s = src(p);
    expect(s).toMatch(/recordBests\(/);
    expect(s).not.toMatch(/applyPrOverrides\(\s*computeDistanceBests/);
  });
  // S5: the run page reads the stored club table, which club-records.ts computes through recordBests.
  it('src/app/api/activities/analysis/route.ts reads the club records snapshot, never its own walk', () => {
    const s = src('src/app/api/activities/analysis/route.ts');
    expect(s).toMatch(/readClubRecords\(/);
    expect(s).not.toMatch(/computeDistanceBests|recordBests\(/);
  });
});
