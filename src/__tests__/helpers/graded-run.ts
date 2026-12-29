import expected from '@/lib/supabase/expected-schema.json';
import { DEFAULT_TOLERANCES } from '@/lib/academy/adherence';
import { COACH_ID } from '@/lib/constants';
import { normalizeParsedWorkouts } from '@/lib/plans/normalize-plan';
import { createMemoryDb, uid } from './memory-db';

/**
 * Plan against actual, through the real matcher and every reader that grades a run. Synthetic people; the laps are shaped as watches
 * write them: a kilometre is never exactly 1000 m, no two are at one pace, and an automatic lap does not stop where a step does.
 *
 * A test file mocks two modules with what is here: `@/lib/supabase/server` (dbMock) and `@/lib/auth/self-or-staff` (authMock).
 */
const SCHEMA = Object.fromEntries(Object.entries((expected as { tables: Record<string, { columns: Record<string, string> }> }).tables).map(([t, d]) => [t, Object.keys(d.columns)]));
export const ME = uid();
export const PACKS = [uid(), uid(), uid()] as const;
/** Sunday to Saturday, over the new year. */
export const WEEK = '2026-12-27';
const state = { db: createMemoryDb({ schema: SCHEMA }) };
export const tables = () => state.db.tables;
export const dbMock = { createServerClient: () => state.db.client };
export const authMock = async (orig: () => Promise<object>) => ({
  ...(await orig()),
  resolveVerifiedCaller: async () => ({ denied: null, caller: { athleteId: ME, role: 'runner', roles: ['runner'], isStaff: false, isSuperUser: false } }),
  mayActFor: () => true,
});

export type Row = Record<string, unknown>;
export function reset(me: Row = {}) {
  state.db = createMemoryDb({ schema: SCHEMA });
  PACKS.forEach((id, i) => tables().groups.push({ id, name: `Group ${i + 1}`, coach_id: COACH_ID, pace_profile: { marathonGoal: ['SUB 2:30', 'SUB 2:35', 'SUB 2:45'][i] }, created_at: `2025-01-0${i + 1}T00:00:00Z` }));
  tables().athletes.push({ id: ME, coach_id: COACH_ID, name: 'R', group_id: PACKS[0], status: 'active', approved: true, is_academy: true, availability: 'active', created_at: '2025-01-01T00:00:00Z', ...me });
}

// ── The plan ────────────────────────────────────────────────────────────────
export type Step = Row;
type Pace = number | [number, number] | undefined;
const target = (p: Pace) => (p === undefined ? { targetType: 'no_target' } : { targetType: 'pace', targetPaceMinPerKm: Array.isArray(p) ? p[0] : p, targetPaceMaxPerKm: Array.isArray(p) ? p[1] : p });
/** Kilometres at a pace (seconds per km), or free. */
export const km = (type: string, n: number, p?: Pace): Step => ({ type, durationType: 'distance', durationValue: Math.round(n * 1000), ...target(p) });
export const min = (type: string, n: number, p?: Pace): Step => ({ type, durationType: 'time', durationValue: n * 60, ...target(p) });
export const times = (n: number, ...inner: Step[]): Step => ({ type: 'interval', durationType: 'open', targetType: 'no_target', repeatCount: n, repeatSteps: inner.map((s, i) => ({ order: i + 1, ...s })) });
export const workout = (dayOfWeek: number, name: string, steps: Step[], more: Row = {}): Row => ({
  dayOfWeek, name, description: '', steps: steps.map((s, i) => ({ order: i + 1, ...s })), ...more,
});
/** The club's week, or with `athlete_id` somebody's own. Returns its id. */
export function plan(workouts: Row[] | Record<string, { workouts: Row[] }>, more: Row = {}): string {
  const id = uid(), week = String(more.week_start_date ?? WEEK);
  tables().weekly_plans.push({ id, coach_id: COACH_ID, athlete_id: null, week_start_date: week, status: 'pushed', created_at: `${week}T01:00:00Z`, parsed_workouts: normalizeParsedWorkouts(Array.isArray(workouts) ? { workouts } : workouts), ...more });
  return id;
}

// ── The run ─────────────────────────────────────────────────────────────────
/** A stretch that was run: km, pace, and which step of the watch's workout it was. */
export interface Ran { km: number; sec: number; step?: number; intensity?: string }
export const ran = (n: number, sec: number, step?: number, intensity?: string): Ran => ({ km: n, sec, step, intensity });
export const set = (n: number, ...inner: Ran[]): Ran[] => Array.from({ length: n }, () => inner).flat();
const WOBBLE = [2, -1, 1, -3, 0, 2, -2, 1, -1, 1], GPS = [3, -2, 4, 1, -3, 2, 0, -1];
export interface Lap { distance: number; duration: number; averagePace: number; wktStepIndex?: number; intensityType?: string }
const lap = (m: number, s: number, more: object = {}): Lap => ({ distance: Math.round(m * 10) / 10, duration: Math.round(s * 10) / 10, averagePace: Math.round((s / m) * 1000), ...more });
/** One lap a stretch, by the lap button or by the watch's steps. */
export const byStep = (list: Ran[]): Lap[] => list.map((r, i) => {
  const m = r.km * 1000 + GPS[i % GPS.length] * Math.min(1, r.km);
  return lap(m, (m / 1000) * (r.sec + WOBBLE[i % WOBBLE.length]), r.step === undefined ? {} : { wktStepIndex: r.step, intensityType: r.intensity ?? 'ACTIVE' });
});
/** Automatic laps: one a kilometre, wherever the steps end, and the last one is what was left. */
export function byKm(list: Ran[]): Lap[] {
  const out: Lap[] = [];
  let m = 0, s = 0;
  for (const r of list) {
    let left = r.km * 1000;
    while (left > 0.5) {
      const take = Math.min(left, 1000 - m);
      m += take; s += (take / 1000) * (r.sec + WOBBLE[out.length % WOBBLE.length]); left -= take;
      if (m > 999.5) { out.push(lap(m + GPS[out.length % GPS.length], s)); m = 0; s = 0; }
    }
  }
  if (m > 20) out.push(lap(m, s));
  return out;
}
let garmin = 0;
/** Stores a run. `at`: the runner's own wall clock, "2026-12-29T06:10". Returns its id. */
export function run(at: string, laps: Lap[], more: Row = {}): string {
  const id = uid(), distance = laps.reduce((t, l) => t + l.distance, 0), duration = laps.reduce((t, l) => t + l.duration, 0);
  garmin += 1;
  tables().athlete_activities.push({ id, athlete_id: ME, start_time: `${at}:00Z`, distance, duration: Math.round(duration) + 20, moving_duration: Math.round(duration), average_pace: distance ? Math.round(duration / (distance / 1000)) : null, activity_type: 'running', source: 'garmin', garmin_activity_id: garmin, laps, ...more });
  return id;
}
type WatchStep = [intensity: string, meters: number, pace?: number] | [repeatFrom: number, iterations: number];
/** The workout that was on the watch. */
export const watch = (...steps: WatchStep[]) => ({ name: 'x', createdAt: null, steps: steps.map((s, stepIndex) => (typeof s[0] === 'number'
  ? { stepIndex, intensity: null, durationType: 'REPEAT_UNTIL_STEPS_CMPLT', repeatFrom: s[0], iterations: s[1] }
  : { stepIndex, intensity: s[0], durationType: 'DISTANCE', distanceM: s[1], ...(s[2] ? { paceMin: s[2], paceMax: s[2] } : {}) })) });

// ── What each screen says ───────────────────────────────────────────────────
export const sync = async () => (await import('@/lib/plans/match-athlete-activities')).matchAthleteActivities(state.db.client as never, ME);
/** The day of the workout each run is matched to ("day-2-…" → 2), or null. */
export const dayMatched = (id: string): number | null => { const m = tables().activity_plan_matches.find((r) => r.activity_id === id); const d = /^day-(\d)/.exec(String(m?.workout_key ?? '')); return d ? Number(d[1]) : null; };
export interface Said { score: number | null; direction: string | null }
const NONE: Said = { score: null, direction: null };
const said = (v: { score?: number | null; direction?: string } | null | undefined): Said => (v && v.score != null ? { score: v.score, direction: v.direction ?? null } : NONE);
const rowOf = (id: string) => tables().athlete_activities.find((r) => r.id === id)!;
const dayOf = (id: string) => String(rowOf(id).start_time).slice(0, 10);
export const weekOf = (date: string) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - d.getUTCDay()); return d.toISOString().slice(0, 10); };

export const feedOf = async (id: string) => (await (await import('@/lib/feed/plan-verdicts')).loadFeedPlanVerdicts(state.db.client as never, [rowOf(id)] as never, { athleteId: ME, isStaff: false })).get(id);
export const pageOf = async (id: string) => (await (await import('@/app/api/academy/segments/route')).GET(new Request(`http://x/api/academy/segments?bands=1&verdict=1&activityId=${id}`, { headers: { authorization: 'Bearer t' } }) as never)).json();
export const openedOf = async (id: string) => (await import('@/lib/plan-execution/resolve')).resolveExecutionVerdict(state.db.client as never, id, DEFAULT_TOLERANCES, { readOnly: true });
export const manyOf = async (id: string) => (await (await import('@/lib/plan-execution/resolve')).resolveExecutionSummaries(state.db.client as never, [id], DEFAULT_TOLERANCES))[0];
export const academyWeek = async (week = WEEK) => (await (await import('@/lib/academy/report')).computeAcademyWeekAdherence({ weekStart: week, onlyAthleteId: ME, withExecution: true })).athletes[0].week;
export const grid = async (week = WEEK) => { const { addDaysToDateStr } = await import('@/lib/utils'); return (await (await import('@/lib/coach/graded-weeks-server')).loadGradedWeeks(state.db.client as never, { weeks: [week], runsTo: addDaysToDateStr(week, 7), scope: new Set([ME]) }))[0]; };

/** The score and the direction of one run on every screen that has them; the academy's week only for a runner who is in it. */
export async function everywhere(id: string): Promise<Record<string, Said>> {
  const week = tables().athletes[0].is_academy ? await academyWeek(weekOf(dayOf(id))) : null;
  return {
    feed: said(await feedOf(id)),
    'run page': said((await pageOf(id)).verdict),
    'opened run': said(await openedOf(id)),
    'many runs': said(await manyOf(id)),
    ...(week ? { 'academy week': said(week.workouts.find((w) => w.actual?.id === id)?.execution as never) } : {}),
  };
}
/** One answer when all agree, else each screen's own. */
export async function verdict(id: string): Promise<string> {
  const all = await everywhere(id), text = (s: Said) => (s.score == null ? 'no score' : `${s.score} ${s.direction}`);
  const by = new Map<string, string[]>();
  for (const [k, v] of Object.entries(all)) by.set(text(v), [...(by.get(text(v)) ?? []), k]);
  return by.size === 1 ? [...by.keys()][0] : [...by].map(([t, k]) => `${k.join(' + ')}: ${t}`).join(' | ');
}
/** Is the planned day done on the coach's grid and in the academy's week, and by which run? */
export async function doneOn(date: string): Promise<{ coach: string | null; academy: string | null }> {
  const week = weekOf(date), of = (w: Array<{ date: string; completed: boolean; actual: { id: string } | null }>) => { const d = w.find((x) => x.date === date); return d?.completed ? d.actual!.id : null; };
  return { coach: of((await grid(week)).weeks[0].adh.workouts), academy: of((await academyWeek(week)).workouts) };
}
