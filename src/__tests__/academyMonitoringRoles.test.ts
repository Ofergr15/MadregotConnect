import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryDb } from './helpers/memory-db';
import { COACH_ID } from '@/lib/constants';
import { addDays, sundayOf } from '@/lib/club-numbers/compute';
import { israelToday } from '@/lib/utils';

/**
 * Owner 22.12: who may read the effort and pain a trainee reported (`academy_monitoring_v1`, on by default, no row needed).
 * Per role, through the two real routes with the real session gate, pairing, pain scope and flag resolver; only the
 * plan grading and the chat are stubbed. An academy coach: their own trainees. The academy manager and an admin: every
 * academy trainee. A club-only coach, a pack leader, a runner and the trainee's own read: nothing.
 */
const SCHEMA = {
  athletes: ['id', 'coach_id', 'name', 'email', 'avatar_url', 'phone', 'gender', 'group_id', 'is_academy', 'created_at', 'status', 'approved', 'role', 'extra_roles', 'academy_coach_id', 'academy_band_id', 'academy_pace_offset_sec', 'academy_joined_on', 'garmin_auth', 'strava_auth'],
  academy_trainee_reports: ['athlete_id', 'workout_date', 'activity_id', 'rpe', 'pain', 'pain_area', 'pain_level', 'read_at'],
  pain_reports: ['id', 'athlete_id', 'created_at', 'area', 'side', 'severity', 'effect', 'status', 'seen_at'],
  workout_feedback: ['athlete_id', 'garmin_activity_id', 'created_at', 'feel', 'difficulty', 'pain', 'pain_detail', 'wants_feedback', 'comment', 'coach_reply'],
  pack_leaders: ['pack_id', 'athlete_id'],
  feature_enablements: ['feature', 'scope_type', 'scope_id', 'enabled', 'set_by', 'set_at'],
};
let mem = createMemoryDb({ schema: SCHEMA });
const TODAY = israelToday();
const WEEK = sundayOf(TODAY);
const steps = (metres: number, pace: number) => [{ order: 1, type: 'active', durationType: 'distance', durationValue: metres, targetType: 'pace', targetPaceMinPerKm: pace, targetPaceMaxPerKm: pace }];
const adherenceRow = (o: { date: string; name: string; plannedM: number; actualM: number | null; run?: string; optional?: boolean }) => ({
  date: o.date,
  name: o.name,
  completed: o.actualM != null,
  actual: o.run ? { id: o.run, date: o.date, distance: o.actualM, duration: 3000 } : null,
  distance: { plannedMin: o.plannedM, plannedMax: o.plannedM, actual: o.actualM, status: 'on_target', pct: null },
  duration: { planned: o.plannedM * 0.33, actual: o.actualM != null ? o.actualM * 0.33 : null, estimated: true, status: 'unknown', pct: null },
  pace: { plannedMin: 330, plannedMax: 330, comparedMin: 330, comparedMax: 330, actual: o.actualM != null ? 330 : null, status: 'on_target' },
  score: 1,
  planned: {},
  detail: { workout: { dayOfWeek: 0, name: o.name, steps: steps(o.plannedM, 330), description: null, ...(o.optional ? { optional: true } : {}) }, laps: [], verdict: null, efforts: null },
});
/** One session on another day, so today is a rest day of the week and carries what was reported. */
const PLANNED = adherenceRow({ date: addDays(WEEK, TODAY === WEEK ? 1 : 0), name: 'Easy', plannedM: 8000, actualM: null });
vi.mock('@/lib/supabase/server', () => ({ createServerClient: () => mem.client }));
vi.mock('@/lib/maintenance', async (orig) => ({ ...(await orig<object>()), readMaintenance: async () => null, maintenanceBlocks: () => false }));
vi.mock('@/lib/academy/report', async (orig) => ({
  ...(await orig<object>()),
  computeAcademyWeekAdherence: async (o: { onlyAthleteId?: string; onlyAthleteIds?: string[] }) => ({
    athletes: (o.onlyAthleteIds ?? [o.onlyAthleteId]).map((id) => ({ athleteId: id, name: id, week: { workouts: o.onlyAthleteId ? [PLANNED] : [], unmatched: [] } })),
  }),
}));
vi.mock('@/lib/stream/server', () => ({ CHANNEL_TYPE: 'messaging', getStreamServerClient: () => ({ queryChannels: async () => [] }) }));

const id = (n: number) => `bbbbbbbb-0000-4000-8000-00000000000${n}`;
const [T1, T2, RUNNER, LEADER, CLUB, AC1, AC2, MANAGER, ADMIN] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(id);
const as = (athleteId: string, role: string, over: Record<string, unknown> = {}) => ({
  email: `${athleteId}@x.test`, athleteEmail: null, isSuperUser: false, canApprove: false, isStaff: ['admin', 'coach', 'academy_coach'].includes(role),
  athleteId, role, roles: [role], isCoreRunner: false, groupId: null, ...over,
});
let user: ReturnType<typeof as>;
vi.mock('@/lib/auth-session', async (orig) => ({ ...(await orig<object>()), requireSession: async () => ({ ok: true, user }) }));

const { GET: weekBoard } = await import('@/app/api/academy/week-board/route');
const { GET: coachToday } = await import('@/app/api/academy/coach-today/route');

const person = (aid: string, role: string, over: Record<string, unknown> = {}) => ({
  id: aid, coach_id: COACH_ID, name: aid, email: null, avatar_url: null, phone: null, gender: null, group_id: 'g1', is_academy: false, created_at: '2026-01-01T00:00:00Z',
  status: 'active', approved: true, role, extra_roles: [], academy_coach_id: null, academy_band_id: null, academy_pace_offset_sec: null, academy_joined_on: null, garmin_auth: null, strava_auth: null, ...over,
});
beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {}); // the tables this test leaves out
  mem = createMemoryDb({ schema: SCHEMA });
  mem.tables.athletes.push(
    person(T1, 'runner', { is_academy: true, academy_coach_id: AC1 }), person(T2, 'runner', { is_academy: true, academy_coach_id: AC2 }),
    person(RUNNER, 'runner'), person(LEADER, 'runner'), person(CLUB, 'coach'), person(AC1, 'academy_coach'), person(AC2, 'academy_coach'),
    person(MANAGER, 'runner', { extra_roles: ['academy_manager'] }), person(ADMIN, 'admin'),
  );
  mem.tables.pack_leaders.push({ pack_id: 'g1', athlete_id: LEADER });
  for (const a of [T1, T2, RUNNER]) {
    for (const back of [0, 1]) mem.tables.academy_trainee_reports.push({ athlete_id: a, workout_date: addDays(TODAY, -back), rpe: 10, pain: true, pain_area: 'shin', pain_level: 4, read_at: null });
    mem.tables.pain_reports.push({ id: `p-${a}`, athlete_id: a, created_at: `${TODAY}T08:00:00Z`, area: 'knee', side: 'left', severity: 7, effect: 'altered', status: 'open', seen_at: null });
  }
});

/** Today's row of one runner's week board: 403, no effort or pain, or what is there. */
async function board(u: ReturnType<typeof as>, athleteId: string) {
  user = u;
  const r = await weekBoard(new Request(`https://x.test/api/academy/week-board?athleteId=${athleteId}&weekStart=${WEEK}`));
  if (r.status !== 200) return r.status;
  const body = (await r.json()) as { workouts: unknown[]; restDays: Array<{ date: string; rpe?: { value: number }; pain?: { level: number } }> };
  const day = body.restDays.find((d) => d.date === TODAY)!;
  expect(day).toBeTruthy();
  return 'rpe' in day || 'pain' in day ? { rpe: day.rpe?.value, pain: day.pain?.level } : 'nothing';
}
/** coach-today: 403, or per trainee listed, the monitoring reasons. */
async function today(u: ReturnType<typeof as>) {
  user = u;
  const r = await coachToday(new Request('https://x.test/api/academy/coach-today'));
  if (r.status !== 200) return r.status;
  const body = (await r.json()) as { trainees: Array<{ athleteId: string; reasons: Array<{ kind: string }> }> };
  return Object.fromEntries(body.trainees.map((t) => [t.athleteId, t.reasons.map((x) => x.kind).filter((k) => k === 'rpeHigh' || k === 'newPain').sort()]));
}
const SEES = { rpe: 10, pain: 4 };
const BOTH = ['newPain', 'rpeHigh'];

describe('reported effort and pain, per role, with no flag row', () => {
  it('an academy coach: their own trainee, never another coach\'s', async () => {
    expect(await board(as(AC1, 'academy_coach'), T1)).toEqual(SEES);
    expect(await board(as(AC1, 'academy_coach'), T2)).toBe(403);
    expect(await today(as(AC1, 'academy_coach'))).toEqual({ [T1]: BOTH });
    expect(await today(as(AC2, 'academy_coach'))).toEqual({ [T2]: BOTH });
  });

  it.each([
    ['the academy manager', () => as(MANAGER, 'runner', { isStaff: true, roles: ['runner', 'academy_manager'] })],
    ['an admin', () => as(ADMIN, 'admin')],
    ['the owner', () => as(ADMIN, 'admin', { isSuperUser: true })],
  ])('%s: every academy trainee, and nothing new on a club runner', async (_n, who) => {
    expect(await board(who(), T1)).toEqual(SEES);
    expect(await board(who(), T2)).toEqual(SEES);
    expect(await today(who())).toEqual({ [T1]: BOTH, [T2]: BOTH });
    expect(await board(who(), RUNNER)).toBe('nothing');
  });

  it('a club-only coach: refused on every trainee, and an empty list', async () => {
    for (const t of [T1, T2, RUNNER]) expect(await board(as(CLUB, 'coach'), t)).toBe(403);
    expect(await today(as(CLUB, 'coach'))).toEqual({});
  });

  it('a pack leader and a runner: refused', async () => {
    for (const who of [LEADER, RUNNER]) {
      expect(await board(as(who, 'runner'), T1)).toBe(403);
      expect(await today(as(who, 'runner'))).toBe(403);
    }
  });

  it('the trainee: their own week as before, without these fields', async () => {
    expect(await board(as(T1, 'runner'), T1)).toBe('nothing');
    expect(await board(as(T1, 'runner'), T2)).toBe(403);
  });

  it('reading stamps nothing as read or seen', async () => {
    await board(as(AC1, 'academy_coach'), T1);
    await today(as(AC1, 'academy_coach'));
    expect(mem.log.filter((q) => q.op !== 'select' && ['academy_trainee_reports', 'pain_reports'].includes(q.table))).toEqual([]);
  });

  it('a club OFF row closes it for everyone', async () => {
    mem.tables.feature_enablements.push({ feature: 'academy_monitoring_v1', scope_type: 'club', scope_id: '*', enabled: false, set_by: null, set_at: null });
    expect(await board(as(AC1, 'academy_coach'), T1)).toBe('nothing');
    expect(await today(as(ADMIN, 'admin'))).toEqual({ [T1]: [], [T2]: [] });
  });
});
