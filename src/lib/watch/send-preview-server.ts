import type { ParsedWorkout } from '@/lib/ai/types';
import { hasOwnPaces } from '@/lib/academy/own-paces';
import { paceAlertsFor } from '@/lib/academy/pace-alerts';
import type { AcademyPair } from '@/lib/academy/pairing-server';
import { COACH_ID } from '@/lib/constants';
import { isFeatureEnabled } from '@/lib/features/server';
import { deliveredRaceDays } from '@/lib/garmin/push-week';
import type { StoredPaceProfile } from '@/lib/garmin/types';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { givenWeekOf } from '@/lib/plans/given-plan';
import { PacksNotRead, packReaders } from '@/lib/plans/pack-key';
import { isManualPlan } from '@/lib/plans/scope-server';
import { planDayKey } from '@/lib/plans/workout-parsing';
import type { createServerClient } from '@/lib/supabase/server';
import { lastStartedDay } from '@/lib/watch/local-day';
import { ranDeliveries, wasRun } from '@/lib/watch/ran';
import { isHeld, ranSessions } from '@/lib/watch/ran-sessions';
import { NO_GIVEN_WEEK } from '@/lib/watch/send-words';
import { PREVIEW_KEY, sessionsAsSent, type PackProfiles, type PreviewCopy } from '@/lib/watch/send-preview';

type Db = ReturnType<typeof createServerClient>;

/** Asked for whoever sends. Not read = off: the app asks as it did before. */
export async function previewOn(athleteId: string | null | undefined, db: Db): Promise<boolean> {
  if (!athleteId) return false;
  try { return (await isFeatureEnabled(PREVIEW_KEY, athleteId, db)) === true; } catch { return false; }
}

/** What each pack's group has as its paces: an effort in words is printed with them. Throws PacksNotRead. */
export async function packProfiles(db: Db): Promise<PackProfiles> {
  const [{ clubPackOf }, { data, error }] = await Promise.all([
    packReaders(db),
    db.from('groups').select('id, pace_profile').eq('coach_id', COACH_ID),
  ]);
  if (error) throw new PacksNotRead(error);
  const out: PackProfiles = {};
  for (const g of (data || []) as Array<{ id: string; pace_profile: StoredPaceProfile | null }>) {
    const key = clubPackOf(g.id);
    if (key && !out[key]) out[key] = g.pace_profile ?? {};
  }
  return out;
}

interface Runner { id: string; name: string | null; garmin_auth: unknown; is_academy: boolean | null; groups: { pace_profile?: StoredPaceProfile } | null }
const RUNNER = 'id, name, garmin_auth, is_academy, groups!group_id(pace_profile)';

/** Why somebody's week has no preview: the words of dispatch/resend, which would refuse the send with them. */
export type NoWeek = 'not-active' | 'garmin-not-connected' | 'no-plan' | 'nothing-left' | (typeof NO_GIVEN_WEEK)[keyof typeof NO_GIVEN_WEEK]['code'];

/**
 * A trainee's own saved week, as "לשלוח שוב" sends it (academy/dispatch/resend): the newest row that is not a race written for
 * them, only days that are ahead and were not run, and never the day of a race. Throws when any of it was not read.
 * `draft`: the week as it is in the plan builder now, which its publish sends (plan-builder/server.ts pushToAthletes).
 * `sender`: with `resend_published_only` on for them only a week that was given goes, as it was published, and so it is here. Not read = off, as there.
 */
export async function ownWeekPreview(db: Db, pair: AcademyPair, weekStart: string, draft?: ParsedWorkout[], sender?: string | null): Promise<PreviewCopy | NoWeek> {
  const { data, error } = await db.from('athletes').select(RUNNER).eq('id', pair.athleteId).eq('coach_id', COACH_ID).eq('status', 'active').maybeSingle();
  if (error) throw error;
  const runner = data as unknown as Runner | null;
  if (!runner) return 'not-active';
  if (!runner.garmin_auth) return 'garmin-not-connected';
  const { data: rows, error: planError } = await db.from('weekly_plans').select('id, parsed_workouts, created_at, status').eq('coach_id', COACH_ID)
    .eq('athlete_id', runner.id).eq('week_start_date', weekStart).order('created_at', { ascending: false });
  if (planError) throw planError;
  const theirs = ((rows || []) as Array<{ id: string; parsed_workouts: unknown; status?: string | null }>).filter((r) => !isManualPlan(r)).map((r) => ({ ...r, athlete_id: runner.id, week_start_date: weekStart }));
  let plan: (typeof theirs)[number] | undefined = theirs[0];
  if (plan && !draft && sender && await isFeatureEnabled('resend_published_only', sender, db).catch(() => false)) {
    const given = (await givenWeekOf(db, theirs).catch(() => null))?.get(runner.id) ?? 'unread';
    if (typeof given === 'string') return NO_GIVEN_WEEK[given].code;
    plan = given;
  }
  const saved = draft ?? (plan?.parsed_workouts as { workouts?: ParsedWorkout[] } | null)?.workouts;
  if ((!plan && !draft) || !Array.isArray(saved) || !saved.length) return 'no-plan';
  const [paceTarget, ran, raceDays] = await Promise.all([
    paceAlertsFor(runner, db).then((on) => on && (!!draft || hasOwnPaces(db, pair))),
    ranDeliveries(db, runner.id, weekStart, lastStartedDay()),
    deliveredRaceDays(db, runner.id, weekStart, plan?.id ?? null),
  ]);
  const planned = normalizeWorkoutParts({ workouts: saved }).workouts;
  const byContent = await ranSessions({ db, athleteId: runner.id, planId: plan?.id ?? null, workouts: planned, dateOf: (d) => planDayKey(weekStart, d), ran, paceProfile: runner.groups?.pace_profile ?? {} });
  const left = planned.filter((w) => {
    const date = planDayKey(weekStart, w.dayOfWeek);
    if (byContent) return !raceDays.has(date) && !isHeld(byContent, w, date);
    return !raceDays.has(date) && !wasRun(ran, plan?.id ?? null, date, w.workoutKey);
  });
  const sessions = sessionsAsSent(left, weekStart, { profile: runner.groups?.pace_profile ?? {}, paceTarget, note: true });
  return sessions.length ? { athleteId: runner.id, name: runner.name ?? '', sessions } : 'nothing-left';
}

/**
 * One day's workout for several trainees, each in their own paces (academy/day-plan, before anything is saved). `of`: that
 * trainee's day as it would be sent. Whoever has no Garmin gets it in the app
 * alone, and a race keeps its day, so there is no watch to show.
 */
export async function ownDayPreview(db: Db, ids: string[], weekStart: string, of: (id: string) => { planId: string | null; day: ParsedWorkout[] } | null): Promise<PreviewCopy[]> {
  if (!ids.length) return [];
  const { data, error } = await db.from('athletes').select(RUNNER).in('id', ids);
  if (error) throw error;
  const byId = new Map(((data || []) as unknown as Runner[]).map((r) => [r.id, r]));
  const copies = await Promise.all(ids.map(async (id): Promise<PreviewCopy | null> => {
    const runner = byId.get(id);
    const own = of(id);
    if (!runner?.garmin_auth || !own) return null;
    const raceDays = await deliveredRaceDays(db, id, weekStart, own.planId);
    const day = own.day.filter((w) => !raceDays.has(planDayKey(weekStart, w.dayOfWeek)));
    const sessions = sessionsAsSent(day, weekStart, { profile: runner.groups?.pace_profile ?? {}, paceTarget: await paceAlertsFor(runner, db), note: true });
    return sessions.length ? { athleteId: id, name: runner.name ?? '', sessions } : null;
  }));
  return copies.flatMap((c) => c ?? []);
}
