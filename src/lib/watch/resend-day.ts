import { splitGivenPlans } from '@/lib/plans/given-plan';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { youthPlanReader } from '@/lib/plans/scope-server';
import { personalDates } from '@/lib/plans/personal-week';
import { planDayKey } from '@/lib/plans/workout-parsing';
import { normalizeWorkoutParts } from '@/lib/plans/normalize-plan';
import { clubDaysByPack, packCopies, packWeekForWatch } from '@/lib/plans/pack-copies';
import { packKeyReader } from '@/lib/plans/pack-key';
import { chooseOwnPlan, weeksByHandOf } from '@/lib/watch/own-plan';
import { academyAlarms, providerFor } from '@/lib/watch/own-week';
import { sendOwn } from '@/lib/watch/own-send';
import { needsPack } from '@/lib/watch/needs-pack';
import { CHOOSE_PACK } from '@/lib/watch/send-words';
import { leftBehind, type LeftBehind } from '@/lib/watch/old-stays';
import { SEND_RUNNING } from '@/lib/watch/send-lock';
import { firstOpenDay } from '@/lib/watch/local-day';
import { planWeekStartOf } from '@/lib/utils';
import type { ParsedWorkout } from '@/lib/ai/types';

// "שלח שוב לשעון": ONE day of the caller's own plan back onto their own watch,
// Garmin or Apple.
// Same plan resolution as lib/watch/own-week.ts (lib/watch/own-plan.ts). The trainee's
// individual academy week alone carries pace-zone alarms (paceTarget per is_academy, exactly the
// rule in POST /api/garmin/push-workouts: never on the club's week).
//
// `today`: the runner's own date when their phone said its zone (./local-day).
//
// ⚠️ No authorization here: the caller passes an athlete id taken from the session.

type Db = ReturnType<typeof createServerClient>;
type PlanRow = { id: string; parsed_workouts: unknown; status?: string; athlete_id?: string | null };

export type ResendDayResult =
  /** `movedByCoach`: nothing was sent, and a session of the day stands on another day, where a coach moved it. */
  | { status: 'ok'; sent: number; movedByCoach?: true; left?: LeftBehind }
  | { status: 'garmin-not-connected' | 'no-workout' | 'day-passed' | typeof SEND_RUNNING }
  | { status: 'failed'; error: string };

export async function resendOwnDay(athleteId: string, date: string, supabase: Db = createServerClient(), today?: string): Promise<ResendDayResult> {
  const weekStartDate = planWeekStartOf(date);
  const [{ data: athlete, error: athleteError }, { data: clubRow, error: clubError }, { data: ownRows, error: ownError }, youth] = await Promise.all([
    supabase.from('athletes')
      .select('id, name, garmin_auth, is_academy, group_id, groups!group_id(pace_profile)')
      .eq('id', athleteId).maybeSingle(),
    supabase.from('weekly_plans').select('id, parsed_workouts, status, athlete_id')
      .eq('coach_id', COACH_ID).eq('week_start_date', weekStartDate).is('athlete_id', null)
      .order('status', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('weekly_plans').select('id, parsed_workouts, status, athlete_id')
      .eq('week_start_date', weekStartDate).eq('athlete_id', athleteId)
      .order('created_at', { ascending: false }),
    // A youth's day is only from a week written for them (Y2, scope-server.ts). null = not read.
    youthPlanReader(athleteId),
  ]);
  if (athleteError) return { status: 'failed', error: 'plan-not-read' };
  // The provider the whole week goes to (own-week.ts): with no Garmin, an Apple Watch.
  // Which one is theirs, not read: as there, nothing goes, and it is not "no Garmin".
  const provider = await providerFor(supabase, athlete).catch(() => null);
  if (!provider) return { status: 'failed', error: 'plan-not-read' };
  if (!athlete || (!athlete.garmin_auth && provider !== 'apple')) return { status: 'garmin-not-connected' };

  // Only a plan given to them goes to their watch: a draft is not one (lib/plans/given-plan.ts).
  const split = await splitGivenPlans(supabase, [...((ownRows || []) as PlanRow[]), ...(clubRow ? [clubRow as PlanRow] : [])]);
  // Trainee's individual academy week > a hand-written week > the club's (lib/watch/own-plan.ts).
  const own = chooseOwnPlan({ ...(athlete as { is_academy?: boolean | null; group_id?: string | null }), id: athleteId }, youth, split, { own: !!ownError, club: !!clubError });
  // Their own week, or the club's when it is the one they would get, could not be read: nothing else goes in its place.
  if (own.notRead) return { status: 'failed', error: 'plan-not-read' };
  // The day of a race written for them is the race's, also inside an academy week.
  const race = own.kind === 'academy' ? weeksByHandOf(split, athleteId).find((p) => personalDates(p, weekStartDate).includes(date)) : null;
  const { plan, kind } = race ? { plan: race, kind: 'manual' as const } : own;
  if (!plan?.parsed_workouts) return { status: 'no-workout' };
  if (await needsPack(supabase, athlete as { group_id?: string | null }, kind)) return { status: 'failed', error: CHOOSE_PACK };

  // The club's week: this runner's pack's copy, from either stored shape (lib/plans/pack-copies).
  // A week written for them (academy, by hand) goes as written; a day of the club's in one made by hand is their pack's.
  const written = plan.parsed_workouts as { workouts?: ParsedWorkout[] };
  const copies = kind !== 'club' && Array.isArray(written.workouts) ? (personalDates(plan, weekStartDate).includes(date) ? null : clubDaysByPack(written)) : packCopies(plan.parsed_workouts);
  // Which of the plan's three copies is this runner's (lib/plans/pack-key). Not read = nothing goes: another pack's paces otherwise.
  const packKey = copies ? await packKeyReader(supabase).catch(() => null) : null;
  if (copies && !packKey) return { status: 'failed', error: 'plan-not-read' };
  const week = copies && packKey ? packWeekForWatch(copies, packKey((athlete as { group_id?: string | null }).group_id)) : normalizeWorkoutParts({ workouts: written.workouts ?? [] }).workouts;
  // A plan day is a dayOfWeek: turn it into a date and compare dates (CLAUDE.md, week anchors).
  const day = week.filter((w) => typeof w.dayOfWeek === 'number' && planDayKey(weekStartDate, w.dayOfWeek) === date);
  if (!day.length) return { status: 'no-workout' };

  const out = await sendOwn(provider, {
    supabase, athlete: athlete as never, plannedWorkouts: day, weekStartDate, planId: plan.id,
    paceTarget: kind === 'academy' && await academyAlarms(athleteId),
    today,
    from: 'own-day' as const,
    notify: false, // they are holding the phone that just did it
  });
  if (out.status === 'busy') return { status: SEND_RUNNING };
  if (out.status === 'not-read') return { status: 'failed', error: 'plan-not-read' };
  const { result } = out;
  const anyMoved = out.sent < day.length;
  if (result?.busy) return { status: SEND_RUNNING };
  if (result?.status === 'failed') return { status: 'failed', error: result.error || 'push-failed' };
  if (!result || result.nothingSent) {
    // What a coach moved to another day is on the watch there: nothing to send, and nothing wrong.
    // Otherwise the day has passed, which is said, or it was already run.
    return anyMoved ? { status: 'ok', sent: 0, movedByCoach: true } : { status: date < firstOpenDay(today) ? 'day-passed' : 'no-workout' };
  }
  const sent = result.workoutIds?.length ?? out.workouts;
  return { status: 'ok', sent, ...(anyMoved && !sent ? { movedByCoach: true as const } : {}), left: leftBehind(result) };
}
