import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { nearPrs } from '@/lib/profile/near-prs';
import type { RunActivityRow } from '@/lib/prs/pr-buckets';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

/** Profile v5, שיאים "מאמצים טובים": last 30 days, within 60 s of the PR, top 3 (HANDOFF §10.3). */

// The real self-or-staff gate runs; only the session and the DB are faked.
let user: Record<string, unknown> | null = null;
vi.mock('@/lib/auth-session', () => ({
  requireSession: async () => (user ? { ok: true, user } : { ok: false, status: 401, error: 'Missing bearer token' }),
  authError: (r: { status: number; error: string }) => Response.json({ error: r.error }, { status: r.status }),
}));
vi.mock('@/lib/maintenance', () => ({ readMaintenance: async () => null, maintenanceBlocks: () => false }));
const member = (athleteId: string) => ({ email: `${athleteId}@x`, isSuperUser: false, canApprove: false, isStaff: false, athleteId, role: 'runner', isCoreRunner: false });
const SELF = member('a1');
const OTHER = member('a2');
const STAFF = { ...member('c1'), role: 'coach', isStaff: true };


let db: ReturnType<typeof createMemoryDb>;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/prs/overrides-store', () => ({ readPrOverrides: async () => [] }));

const { GET } = await import('@/app/api/athletes/[id]/near-prs/route');
const call = (id = 'a1') =>
  GET(new Request(`http://x/api/athletes/${id}/near-prs`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const run = (id: string, day: string, meters: number, sec: number, type = 'running'): RunActivityRow =>
  ({ id, start_time: `${day}T06:00:00+00:00`, distance: meters, duration: sec, activity_type: type, activity_name: id });
const today = '2026-12-16';
const records = [{ key: '5k', seconds: 1182, activityId: 'pr' }, { key: '10k', seconds: 2500, activityId: 'pr10' }];

beforeEach(() => {
  user = null;
  db = createMemoryDb({
    schema: {
      athlete_activities: ['id', 'athlete_id', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration', 'laps'],
      athlete_pr_exclusions: ['athlete_id', 'activity_id', 'bucket_key'],
    },
  });
});

describe('nearPrs', () => {
  it('within 60 s, last 30 days, top 3 closest first, the record run itself is not a row', () => {
    const runs = [
      run('pr', '2026-12-01', 5000, 1182),
      run('a', '2026-12-09', 5000, 1205), // 23
      run('b', '2026-12-10', 5000, 1186), // 4
      run('c', '2026-12-11', 5000, 1240), // 58
      run('d', '2026-12-12', 5000, 1230), // 48
      run('far', '2026-12-13', 5000, 1243), // 61: out
      run('old', '2026-11-10', 5000, 1183), // 36 days ago: out
    ];
    const r = nearPrs(runs, { today, records });
    expect(r.map((e) => [e.activityId, e.gapSec])).toEqual([['b', 4], ['a', 23], ['d', 48]]);
    expect(r[0]).toMatchObject({ bucket: '5k', prSeconds: 1182, date: '2026-12-10' });
  });
  it('equal gaps: newer first; exactly 60 s is in', () => {
    const r = nearPrs([run('x', '2026-12-01', 5000, 1242), run('y', '2026-12-05', 5000, 1242)], { today, records });
    expect(r.map((e) => e.activityId)).toEqual(['y', 'x']);
  });
  it('treadmill and excluded runs are not efforts; a bucket without a record is skipped', () => {
    const runs = [run('t', '2026-12-10', 5000, 1190, 'treadmill_running'), run('x', '2026-12-10', 5000, 1190), run('hm', '2026-12-10', 21097, 6000)];
    expect(nearPrs(runs, { today, records, excluded: new Map([['x', new Set(['5k'])]]) })).toEqual([]);
  });
  it('one row per run: its closest bucket', () => {
    const r = nearPrs([run('ten', '2026-12-10', 10000, 2510)], { today, records });
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ bucket: '10k', gapSec: 10 });
  });
});

describe('GET /api/athletes/[id]/near-prs', () => {
  const seed = () => {
    const t = israelToday();
    db.tables.athlete_activities.push(
      { ...run('pr', addDaysToDateStr(t, -60), 5000, 1182), athlete_id: 'a1', laps: null },
      { ...run('near', addDaysToDateStr(t, -2), 5000, 1200), athlete_id: 'a1', laps: null },
    );
  };
  it('self: 200 with the near-PR', async () => {
    user = SELF; seed();
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ windowDays: 30, withinSec: 60, limit: 3 });
    expect(body.efforts.map((e: { activityId: string; gapSec: number }) => [e.activityId, e.gapSec])).toEqual([['near', 18]]);
  });
  it('staff: 200', async () => {
    user = STAFF; seed();
    expect((await call()).status).toBe(200);
  });
  it('another member: 403, nothing read', async () => {
    user = OTHER; seed();
    expect((await call()).status).toBe(403);
    expect(db.log).toEqual([]);
  });
  it('signed out: 401', async () => {
    expect((await call()).status).toBe(401);
  });
});
