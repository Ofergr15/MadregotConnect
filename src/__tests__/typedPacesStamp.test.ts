// A pace that a coach types or imports today holds today's pace update already, and the server says so on the workout: the next change
// moves it by the difference. The real readers and writers on a memory database. Synthetic people only.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb, type QueryLog } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import type { ParsedWorkout } from '@/lib/ai/types';

let db: ReturnType<typeof createMemoryDb>;
let fails: (q: QueryLog) => boolean = () => false;
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => db.client }));
vi.mock('@/lib/garmin/push-week', () => ({ pushWeekToAthlete: vi.fn() }));
vi.mock('@/lib/push', () => ({ notifyAthlete: vi.fn(), notifyAthletes: vi.fn() }));
vi.mock('@/lib/plans/cache', () => ({ revalidateWeeklyPlans: () => undefined }));
const S = await import('@/lib/plan-builder/server');
const { saveWeekPlanRow } = await import('@/lib/plans/save-week');
const { applyPaceAdjust } = await import('@/lib/academy/coach-tools');
const { pacedForSec } = await import('@/lib/academy/paced-for');

const W = '2026-12-27', NEXT = '2027-01-03', T = 't1';
/** 4:20, which with a threshold of 4:30 is a tempo pace with -10 in it. */
const typed = (dayOfWeek = 2, sec = 260): ParsedWorkout => ({ dayOfWeek, name: `w${dayOfWeek}`, steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'pace', targetZone: 'threshold', targetPaceMinPerKm: sec, targetPaceMaxPerKm: sec }] });
const save = async (...workouts: ParsedWorkout[]) => (await S.saveDraft(db.client as never, W, { workouts }, 'coach', T)).body.workouts;
const decide = (tempo: number, week_start: string, created_at: string) => db.tables.academy_coach_decisions.push({ athlete_id: T, coach_id: 'coach', kind: 'pace', action: 'apply', basis_test_date: '2026-12-01', week_start, changes: { tempo }, evidence: null, reason: null, created_at });
const at = (w: ParsedWorkout) => w.steps[0].targetPaceMinPerKm;

beforeEach(() => {
  for (const m of ['error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  fails = () => false;
  db = createMemoryDb({
    schema: {
      weekly_plan_versions: ['id', 'week_start', 'athlete_id', 'plan_id', 'version', 'body', 'source', 'state', 'publish_at', 'publish_opts', 'published_at', 'published_by', 'created_by', 'created_at'],
      weekly_plans: ['id', 'coach_id', 'athlete_id', 'week_start_date', 'parsed_workouts', 'status', 'created_at', 'original_input'],
      athletes: ['id', 'name', 'coach_id', 'status', 'garmin_auth', 'has_garmin', 'is_academy', 'is_youth', 'group_id', 'academy_band_id', 'is_test_account'],
      groups: ['id', 'coach_id', 'name', 'pace_profile', 'created_at'],
      academy_bands: ['id', 'band_number', 'pace_profile', 'active'],
      academy_tests: ['id', 'athlete_id', 'test_date', 'protocol', 'duration_sec', 'distance_m', 'excluded_reason', 'status'],
      academy_coach_decisions: ['athlete_id', 'coach_id', 'kind', 'action', 'basis_test_date', 'week_start', 'changes', 'evidence', 'reason', 'created_at'],
    },
    fail: (q) => (fails(q) ? { code: '57014', message: 'canceling statement due to statement timeout' } : null),
  });
  db.tables.athletes.push({ id: T, name: 'T', coach_id: COACH_ID, status: 'active', garmin_auth: {}, is_academy: true, is_youth: false, group_id: null, academy_band_id: null, is_test_account: false });
  // Half an hour at 4:30.
  db.tables.academy_tests.push({ id: 'x', athlete_id: T, test_date: '2026-12-01', protocol: '30min', duration_sec: 1800, distance_m: 6666.67, excluded_reason: null, status: 'approved' });
  decide(-10, W, '2026-12-20T08:00:00Z');
});

describe('a pace that is typed or imported, saved today', () => {
  it('stays as it was written, and says that -10 is in it: a change to -4 makes 4:20 into 4:26', async () => {
    const [w] = await save(typed());
    expect([at(w), w.paceAdjust, pacedForSec(w)], 'and not a threshold: it was typed').toEqual([260, { tempo: -10 }, null]);
    expect(w.pacedFor!.moved).toEqual([[260, 260, -10]]);
    expect(at(applyPaceAdjust(w, 270, { tempo: -4 }))).toBe(266);
    expect(at(applyPaceAdjust(w, 270, { tempo: -10 }))).toBe(260);
  });

  it('copied into the week where the update changed: moved once', async () => {
    decide(6, NEXT, '2026-12-28T08:00:00Z');
    const workouts = await save(typed());
    Object.assign(db.tables.weekly_plan_versions[0]!, { state: 'published', body: { workouts } });
    const [copy] = (await S.copyLastWeek(db.client as never, NEXT, 'coach', T))!.body.workouts;
    expect([at(copy), copy.paceAdjust, copy.pacedFor!.moved]).toEqual([266, { tempo: -4 }, [[266, 266, -4]]]);
  });

  it('with no update: says that nothing moved it, and the first update reaches a copy of it', async () => {
    db.tables.academy_coach_decisions.length = 0;
    const [w] = await save(typed(2, 270));
    expect([w.paceAdjust, w.pacedFor]).toEqual([undefined, { moved: [[270, 270, 0]] }]);
    decide(6, NEXT, '2026-12-28T08:00:00Z');
    Object.assign(db.tables.weekly_plan_versions[0]!, { state: 'published' });
    expect(at((await S.copyLastWeek(db.client as never, NEXT, 'coach', T))!.body.workouts[0])).toBe(276);
  });

  it('saved again by a page that does not send the field: the same; what was there and said nothing stays so', async () => {
    const [first] = await save(typed());
    decide(6, W, '2026-12-28T08:00:00Z');
    expect((await save(typed(), typed(4, 300)))[0]).toEqual(first);
    db.tables.weekly_plan_versions.length = 0;
    db.tables.weekly_plan_versions.push({ id: 'v', week_start: W, athlete_id: T, plan_id: null, version: 1, body: { workouts: [typed()] }, state: 'draft', source: null, created_at: '2026-12-20' });
    expect((await save(typed(), typed(4, 300))).map((w) => w.paceAdjust)).toEqual([undefined, { tempo: -4 }]);
  });

  it('what already says it is not touched, and one with no pace gets nothing', async () => {
    const mine = { ...typed(), paceAdjust: { reps: 3 } };
    const easy: ParsedWorkout = { dayOfWeek: 5, name: 'e', steps: [{ order: 1, type: 'active', durationType: 'distance', durationValue: 5000, targetType: 'no_target' }] };
    expect(await save(mine, easy)).toEqual([mine, easy]);
  });

  it('the update cannot be read: saved as it came', async () => {
    fails = (q) => q.table === 'academy_coach_decisions';
    expect(await save(typed())).toEqual([typed()]);
  });

  it('the website\'s save of a trainee\'s week too, and the club\'s week never', async () => {
    const put = async (athleteId: string | null) => {
      const { data } = await saveWeekPlanRow(db.client as never, { weekStart: W, parsed: { workouts: [typed()] }, status: 'draft', athleteId, by: 'coach', kind: 'pwa', weekHeld: true });
      return (data!.parsed_workouts as { workouts: ParsedWorkout[] }).workouts[0];
    };
    expect((await put(T)).paceAdjust).toEqual({ tempo: -10 });
    const club = await put(null);
    expect(club).not.toHaveProperty('paceAdjust');
    expect(club).not.toHaveProperty('pacedFor');
  });
});
