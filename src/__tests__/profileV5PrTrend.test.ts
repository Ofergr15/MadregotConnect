import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { monthsOfYearTo, prTrend } from '@/lib/profile/pr-trend';
import type { RunActivityRow } from '@/lib/prs/pr-buckets';

/** Profile v5, שיאים "מגמה": best-to-date per month, January → this month (HANDOFF §3.2.3, §5). */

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

const { GET } = await import('@/app/api/athletes/[id]/pr-trend/route');
const call = (id = 'a1') =>
  GET(new Request(`http://x/api/athletes/${id}/pr-trend`, { headers: { authorization: 'Bearer t' } }), { params: Promise.resolve({ id }) });

const run = (id: string, day: string, meters: number, sec: number, type = 'running'): RunActivityRow =>
  ({ id, start_time: `${day}T06:00:00+00:00`, distance: meters, duration: sec, activity_type: type, activity_name: id });

beforeEach(() => {
  user = null;
  db = createMemoryDb({
    schema: {
      athlete_activities: ['id', 'athlete_id', 'activity_name', 'activity_type', 'start_time', 'distance', 'duration', 'laps'],
      athlete_pr_exclusions: ['athlete_id', 'activity_id', 'bucket_key'],
    },
  });
});

describe('prTrend', () => {
  const today = '2026-04-16';
  it('months run January → this month', () => {
    expect(monthsOfYearTo('2026-04')).toEqual(['2026-01', '2026-02', '2026-03', '2026-04']);
  });
  it('best-to-date only falls, carries last year in, and the year gain is from 31.12', () => {
    const runs = [run('old', '2025-06-01', 5000, 1300), run('feb', '2026-02-10', 5000, 1280), run('slow', '2026-03-05', 5000, 1350), run('apr', '2026-04-02', 5000, 1247)];
    const fiveK = prTrend(runs, { today }).buckets.find((b) => b.key === '5k')!;
    expect(fiveK.series.map((p) => p.bestSec)).toEqual([1300, 1280, 1280, 1247]);
    expect(fiveK.currentSec).toBe(1247);
    expect(fiveK.improvedThisYearSec).toBe(53);
  });
  it('no earlier record: the gain is from the first best of the year; null before the first effort', () => {
    const fiveK = prTrend([run('mar', '2026-03-01', 5000, 1300), run('apr', '2026-04-01', 5000, 1290)], { today }).buckets.find((b) => b.key === '5k')!;
    expect(fiveK.series.map((p) => p.bestSec)).toEqual([null, null, 1300, 1290]);
    expect(fiveK.improvedThisYearSec).toBe(10);
  });
  it('a bucket never run: all null', () => {
    const fm = prTrend([run('a', '2026-03-01', 5000, 1300)], { today }).buckets.find((b) => b.key === 'fm')!;
    expect(fm.series.every((p) => p.bestSec == null)).toBe(true);
    expect(fm.currentSec).toBeNull();
    expect(fm.improvedThisYearSec).toBeNull();
  });
  it('treadmill runs and excluded runs are not points', () => {
    const runs = [run('t', '2026-02-01', 5000, 1100, 'treadmill_running'), run('x', '2026-02-02', 5000, 1150), run('ok', '2026-03-01', 5000, 1300)];
    const fiveK = prTrend(runs, { today, excluded: new Map([['x', new Set(['5k'])]]) }).buckets.find((b) => b.key === '5k')!;
    expect(fiveK.currentSec).toBe(1300);
  });
});

describe('GET /api/athletes/[id]/pr-trend', () => {
  const seed = () => db.tables.athlete_activities.push({ ...run('r1', '2026-01-05', 5000, 1250), athlete_id: 'a1', laps: null });
  it('self: 200 with four buckets', async () => {
    user = SELF; seed();
    const res = await call();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.buckets.map((b: { key: string }) => b.key)).toEqual(['5k', '10k', 'hm', 'fm']);
    expect(body.buckets[0].currentSec).toBe(1250);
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
