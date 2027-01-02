// Server half of the quality session: is the date a quality day (from the
// uploaded plan), and the morning's runs with their reps. Shared by
// GET /api/quality-session and the 7:30 stage of /api/cron/tick.

import { byPlace } from '@/lib/plans/day-order';
import { qualitySessionCopy } from '@/lib/notifications/catalog';
import type { PushCopy } from '@/lib/notifications/copy';
import type { NotificationLocale } from '@/lib/notifications/locale';
import { youthAthleteIds } from '@/lib/youth/world';
import type { ParsedWorkout, WorkoutStep } from '@/lib/ai/types';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { getPlanWeekStart } from '@/lib/utils';
import { normalizeStoredLaps } from '@/lib/garmin/laps';
import { segmentsFromSteps } from '@/lib/share/plan-segments';
import { classifyWorkout, type WorkoutType } from '@/lib/plans/session-summary';
import { easyPaceBand } from '@/lib/plans/step-estimate';
import { splitIntoGroups } from '@/lib/ai/splitGroups';
import { isOptionalWorkout } from '@/lib/plans/normalize-plan';
import { publishedClubWeek } from '@/lib/plans/published-week';
import { buildSession, type ActivityRow, type AthleteRow, type AttendanceRow, type GroupRow } from '@/lib/pack-stories/build';
import { sessionLabel } from '@/lib/pack-stories/model';
import type { Pack } from '@/lib/pack-stories/model';
import type { PlanRep, PlanTargets } from './parts';
import { PLAN_DAYS_KEY, parsePlanDays, type PlanDays } from './plan-days';
import { daysByMark } from './marked-days';
import { isMarkedWorkout } from '@/lib/plans/marked-workout';
import { QUALITY_TYPES, SHARE_TYPES, pushReady, detectReps, fromMinutes, repPace, toMinutes, type QsSession, type QualityWorkout } from './model';

import { RUNS_ONLY_OR } from '@/lib/activities/kinds';
import { pendingAthleteIds } from '@/lib/auth/pending-athletes';
type Db = ReturnType<typeof createServerClient>;

/**
 * The day's quality session, or null. The morning one: an evening part or an
 * optional extra is never the club's session, and a day with a warm-up / main /
 * cool-down split is a quality day when any of its parts is.
 */
export function qualityWorkout(workouts: ParsedWorkout[] | null | undefined, dow: number, types: WorkoutType[] = SHARE_TYPES): QualityWorkout | null {
  const day = (workouts || [])
    .filter(w => w.dayOfWeek === dow && w.partKind !== 'evening' && !isOptionalWorkout(w))
    .sort(byPlace);
  // Typed against the week's own easy band, as the plan screen and api/dashboard/weekly type it.
  const easyBand = easyPaceBand(workouts || []) ?? undefined;
  // A quality part wins over a long run on the same morning (a long run with a set in it is the set).
  for (const want of [QUALITY_TYPES, ['long_run'] as WorkoutType[]]) {
    for (const w of day) {
      const type = classifyWorkout(w, { easyBand });
      if (types.includes(type) && want.includes(type)) {
        return type === 'long_run' ? { name: (w.name || '').trim(), type, long: true } : { name: (w.name || '').trim(), type };
      }
    }
  }
  return null;
}

const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const dowOf = (date: string) => new Date(`${date}T12:00:00Z`).getUTCDay();
/** The plan week (its Sunday) the date belongs to, as the plan screen keys it. */
const weekOf = (date: string) => addDays(date, -dowOf(date));

/** The club's latest plan of the date's week, as stored: never a trainee's own week, which is one person's. */
async function loadPlan(supabase: Db, date: string): Promise<unknown> {
  const { data: plan, error } = await supabase
    .from('weekly_plans')
    .select('parsed_workouts')
    .eq('coach_id', COACH_ID)
    .eq('week_start_date', getPlanWeekStart(new Date(`${date}T12:00:00`)))
    .is('athlete_id', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return plan?.parsed_workouts ?? null;
}

/** The club's PUBLISHED plan of the date's week (lib/plans/published-week.ts), or null. A failed read throws: it is not "no week". */
async function loadPublishedPlan(supabase: Db, date: string): Promise<unknown> {
  return (await publishedClubWeek(supabase, getPlanWeekStart(new Date(`${date}T12:00:00`))))?.parsed ?? null;
}

const workoutOf = (stored: unknown, date: string, types: WorkoutType[] = SHARE_TYPES): QualityWorkout | null => {
  for (const workouts of planWorkoutLists(stored)) {
    const found = qualityWorkout(workouts, dowOf(date), types);
    if (found) return found;
  }
  return null;
};

/**
 * Days the super user marked special: a quality day whatever the plan says (a
 * long run with reps in it, a race). app_settings, a JSON list of dates.
 */
export const SPECIAL_DAYS_KEY = 'quality_special_days';

export async function loadSpecialDays(supabase: Db): Promise<string[]> {
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', SPECIAL_DAYS_KEY).maybeSingle();
  if (error) throw error; // the save writes the whole list back
  try {
    const v = JSON.parse(data?.value || '[]');
    return Array.isArray(v) ? v.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}

/** The weeks whose quality days the super user picked on the plan screen. */
export async function loadPlanDays(supabase: Db): Promise<PlanDays> {
  const { data, error } = await supabase.from('app_settings').select('value').eq('key', PLAN_DAYS_KEY).maybeSingle();
  if (error) throw error; // the save writes every week back
  return parsePlanDays(data?.value);
}

/**
 * A marked day's session: the morning's workout from the plan, whatever its type
 * and even when it was saved optional — the mark is the human saying it counts.
 */
const markedOf = (stored: unknown, date: string, special: boolean, byMark = false): QualityWorkout => {
  const day = planWorkoutLists(stored).flatMap(ws => ws.filter(x => x.dayOfWeek === dowOf(date) && x.partKind !== 'evening'));
  const w = (byMark ? day.find(isMarkedWorkout) : undefined) ?? day.find(x => QUALITY_TYPES.includes(classifyWorkout(x))) ?? day.find(x => !isOptionalWorkout(x)) ?? day[0];
  const out: QualityWorkout = w ? { name: (w.name || '').trim(), type: classifyWorkout(w) } : { name: '', type: 'easy' };
  return special ? { ...out, special: true } : out;
};

/** Is the date's morning marked by hand: a special day, or a day picked on the plan screen. */
const isMarked = (date: string, special: string[], planDays: PlanDays) =>
  special.includes(date) || !!planDays[weekOf(date)]?.includes(dowOf(date));

/**
 * The day's session. A week whose days were picked on the plan screen is decided
 * by the pick alone (an unpicked detected day is off); any other week by the
 * plan. A special day is one either way. `marks` (./marked-days.ts): the coach's marks decide the whole week, long run included.
 */
const dayWorkout = (stored: unknown, date: string, special: string[], planDays: PlanDays, marks?: number[]): QualityWorkout | null => {
  if (marks) return marks.includes(dowOf(date)) ? markedOf(stored, date, false, true) : special.includes(date) ? markedOf(stored, date, true) : null;
  const picked = planDays[weekOf(date)];
  if (picked?.includes(dowOf(date))) return markedOf(stored, date, false);
  // A picked week decides its QUALITY days by the pick alone; its long run is still the plan's.
  const planned = picked ? workoutOf(stored, date, ['long_run']) : workoutOf(stored, date);
  return planned ?? (special.includes(date) ? markedOf(stored, date, true) : null);
};

/** Only a published week decides. `weeks`: the plans already read, for a caller with many days. */
export interface PublishedOnly { published: true; weeks?: Map<string, Promise<unknown>> }

/**
 * The date's quality session from the latest uploaded plan of its week (or the mark), or null.
 *
 * As staff see it, drafts included, unless `published`: what goes out by itself (the 07:30 push, the name of a run) is
 * decided by the published week alone. The days picked on the plan screen are part of the week, so they don't count
 * before it is published; a day marked special by hand does.
 */
export async function loadQualityWorkout(supabase: Db, date: string, only?: PublishedOnly): Promise<QualityWorkout | null> {
  const [stored, special, planDays] = await Promise.all([planFor(supabase, date, only), loadSpecialDays(supabase), loadPlanDays(supabase)]);
  return dayWorkout(stored, date, special, only && stored == null ? {} : planDays, await daysByMark(supabase, planWorkoutLists(stored)));
}

/** The date's week as the caller may see it: the latest row, or with `only` the published one (read once per week). */
function planFor(supabase: Db, date: string, only?: PublishedOnly): Promise<unknown> {
  if (!only) return loadPlan(supabase, date);
  const read = only.weeks?.get(weekOf(date)) ?? loadPublishedPlan(supabase, date);
  only.weeks?.set(weekOf(date), read);
  return read;
}

/**
 * Each pack's work steps on the day's morning, repeats spelled out, with its own
 * paces (a per-pack plan holds each pack's pace in its own copy). A week stored as one
 * list (the plan builder, the PDF import) is split first, as the watch senders do: a step
 * with one pace is every pack's.
 */
export function planTargets(saved: unknown, dow: number, includeOptional = false): PlanTargets {
  const one = Array.isArray(saved) ? saved : (saved as { workouts?: unknown } | null | undefined)?.workouts;
  const stored: unknown = Array.isArray(one) ? splitIntoGroups({ workouts: one as ParsedWorkout[] }) : saved;
  const v = (stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) as Record<string, unknown>;
  const perPack = ([1, 2, 3] as Pack[]).some(n => v[`group${n}`]);
  const out: PlanTargets = {};
  for (const n of [1, 2, 3] as Pack[]) {
    const lists = planWorkoutLists(perPack ? { [`group${n}`]: v[`group${n}`] } : stored);
    const day = (lists[0] || []).filter(w => w.dayOfWeek === dow && w.partKind !== 'evening' && (includeOptional || !isOptionalWorkout(w)));
    const reps = day.flatMap(w => workReps(w.steps || []));
    if (reps.length) out[n] = reps;
  }
  if (out[3]) out[4] = out[3]; // the fourth pack runs pack 3's list (lib/plans/pace-group)
  return out;
}

function workReps(steps: WorkoutStep[]): PlanRep[] {
  const out: PlanRep[] = [];
  const one = (s: WorkoutStep, float: number | null) => {
    if (s.type !== 'interval' || (s.durationType !== 'time' && s.durationType !== 'distance') || !s.durationValue) return;
    out.push({ unit: s.durationType, value: s.durationValue, pace: s.targetPaceMinPerKm ?? null, float });
  };
  for (const s of steps) {
    if (s.repeatSteps?.length) {
      const rec = s.repeatSteps.find(x => (x.type === 'recovery' || x.type === 'active') && x.targetPaceMinPerKm);
      for (let k = 0; k < Math.max(1, s.repeatCount || 1); k++) for (const x of s.repeatSteps) one(x, rec?.targetPaceMinPerKm ?? null);
    } else one(s, null);
  }
  return out;
}

/**
 * The plan's workout lists. A stored plan is one per pack, { group1: { workouts }, … },
 * and an older one a single { workouts } or a bare list; a quality morning is one
 * when any pack's plan says so.
 */
export function planWorkoutLists(value: unknown): ParsedWorkout[][] {
  if (Array.isArray(value)) return [value as ParsedWorkout[]];
  if (!value || typeof value !== 'object') return [];
  const v = value as Record<string, { workouts?: unknown } | unknown>;
  if (Array.isArray((v as { workouts?: unknown }).workouts)) return [(v as { workouts: ParsedWorkout[] }).workouts];
  return Object.keys(v)
    .filter(k => /^group\d+$/.test(k))
    .sort((a, b) => Number(a.slice(5)) - Number(b.slice(5)))
    .map(k => (v[k] as { workouts?: unknown } | null)?.workouts)
    .filter((w): w is ParsedWorkout[] => Array.isArray(w));
}

/** How many people have a run of 1 km or more from that morning: a ride or a walk is not one, and two runs are one person. */
async function ranThatMorning(supabase: Db, day: string): Promise<number> {
  const { data } = await supabase.from('athlete_activities').select('athlete_id').or(RUNS_ONLY_OR)
    .gte('start_time', `${day}T00:00:00`).lt('start_time', `${day}T12:00:00`).gte('distance', 1000);
  return new Set(((data || []) as { athlete_id: string }[]).map((r) => r.athlete_id)).size;
}

/**
 * The 7:30 push for the date, or null when the published week does not call it a quality
 * day (a draft is nobody's session yet). One wording for the tick and for the screen's "send it to me".
 */
export async function qualityPush(supabase: Db, date: string): Promise<{ copy: (locale: NotificationLocale) => PushCopy } | null> {
  const workout = await loadQualityWorkout(supabase, date, { published: true });
  if (!workout) return null;
  const n = await ranThatMorning(supabase, date);
  // A builder, not strings: the tick sends one push to several staff, each in their own language.
  return { copy: (locale) => qualitySessionCopy(locale, { workout: workout.name, finished: n }) };
}

/**
 * Is it time for the morning's push: most of the morning's runners have synced
 * (model.ts pushReady). "Most" is measured against the same morning last week —
 * few mark themselves as coming (3 of 31 on 10-23), so the marks alone would fire
 * at 7:30 again; the larger of the two counts. Synced, not finished: a run reaches
 * the app minutes to an hour after it ends (10-23: 13 done by 7:30, 4 synced).
 */
export async function qualityPushReady(supabase: Db, date: string, minutes: number): Promise<boolean> {
  const dow = dowOf(date);
  const [att, lastWeek, synced] = await Promise.all([
    supabase.from('workout_attendance').select('athlete_id')
      .eq('week_start_date', addDays(date, -dow)).eq('day_of_week', dow).eq('attending', true),
    ranThatMorning(supabase, addDays(date, -7)),
    ranThatMorning(supabase, date),
  ]);
  const coming = new Set(((att.data || []) as { athlete_id: string }[]).map((r) => r.athlete_id)).size;
  return pushReady(minutes, Math.max(coming, lastWeek), synced);
}

/**
 * The day's runs, placed in packs the way the pack stories place them, with their reps. The workout and its paces are the
 * staff's view, drafts included, unless `only` (as in loadQualityWorkout).
 */
export async function loadQualitySession(supabase: Db, date: string, only?: PublishedOnly): Promise<QsSession> {
  // Attendance weeks start on Sunday; the day is an offset into the week.
  const dow = dowOf(date);
  // start_time is local wall-clock time stored as +00:00, so a naive day range is the local day.
  const [acts, att, aths, grps, stored, special, picked, pending] = await Promise.all([
    supabase.from('athlete_activities')
      .select('id, athlete_id, start_time, distance, duration, average_pace, average_hr, laps').or(RUNS_ONLY_OR)
      .gte('start_time', `${date}T00:00:00`)
      .lt('start_time', `${addDays(date, 1)}T00:00:00`),
    supabase.from('workout_attendance')
      .select('athlete_id, group_label')
      .eq('week_start_date', addDays(date, -dow))
      .eq('day_of_week', dow)
      .eq('attending', true),
    supabase.from('athletes').select('id, name, group_id'),
    supabase.from('groups').select('id, name'),
    planFor(supabase, date, only),
    loadSpecialDays(supabase),
    loadPlanDays(supabase),
    pendingAthleteIds(supabase as never),
  ]);
  const failed = [acts, att, aths, grps].find(r => r.error);
  if (failed?.error) throw failed.error;
  // Y6: no U21 youth in the session (its readers include non-staff story editors, and it is the source of
  // a public post). Fails closed: a failed youth read answers the route's error, never a list with a minor.
  const youth = await youthAthleteIds(supabase as never);
  if (youth.failed) throw new Error('youth read failed');

  const planDays = only && stored == null ? {} : picked;
  const marks = await daysByMark(supabase, planWorkoutLists(stored));
  const workout = dayWorkout(stored, date, special, planDays, marks);
  // Unapproved runners (#77) are in no session the story editor publishes from.
  const rows = ((acts.data || []) as Array<Omit<ActivityRow, 'gps_points'>>)
    .filter(r => !pending.has(r.athlete_id) && !youth.ids.has(r.athlete_id)).map(r => ({ ...r, gps_points: null }));
  const lapsById = new Map(rows.map(r => [r.id, normalizeStoredLaps(r.laps)]));
  const athleteOf = new Map(rows.map(r => [r.id, r.athlete_id]));
  const base = buildSession(date, rows, ((att.data || []) as AttendanceRow[]).filter(a => !youth.ids.has(a.athlete_id)), ((aths.data || []) as AthleteRow[]).filter(a => !youth.ids.has(a.id)), (grps.data || []) as GroupRow[]);

  return {
    date,
    label: sessionLabel(date),
    workout,
    plan: workout ? planTargets(stored, dow, marks ? marks.includes(dow) || special.includes(date) : isMarked(date, special, planDays)) : {},
    runs: base.runs.map(r => {
      const laps = detectReps(lapsById.get(r.id) || []);
      return {
        id: r.id, athleteId: athleteOf.get(r.id) || r.id, name: r.name, pack: r.pack, dup: r.dup,
        start: r.start, end: fromMinutes(toMinutes(r.start) + r.dur / 60),
        dist: r.dist, dur: r.dur, pace: r.pace,
        repPace: repPace(laps), laps,
        watchWorkout: (segmentsFromSteps(lapsById.get(r.id) || [], null)?.length ?? 0) >= 2,
      };
    }),
  };
}
