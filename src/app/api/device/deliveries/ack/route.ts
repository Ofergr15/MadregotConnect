import { errorCode } from '@/lib/errors/swallowed';
import { deviceAuthError, requireDevice } from '@/lib/watch/require-device';
import { ackDeliveries } from '@/lib/watch/pending';
import { json, readJson } from '@/lib/watch/http';
import { notifyAthlete } from '@/lib/push';
import { watchOnWatchCopy } from '@/lib/notifications/watch-push-copy';
import { programWeekUrl } from '@/lib/academy/member-links';
import { mayTellOf } from '@/lib/plan-builder/week-told';
import { isManualPlan } from '@/lib/plans/scope-server';
import { personalDates } from '@/lib/plans/personal-week';
import { publishedClubWeek } from '@/lib/plans/published-week';
import { getPlanWeekStart, israelToday } from '@/lib/utils';

/**
 * POST /api/device/deliveries/ack — `{ scheduled?: id[], removed?: id[],
 * failed?: [{ deliveryId, error }] }`. Only the caller's own Apple rows move.
 * Scheduling is the moment an Apple delivery becomes 'success'.
 */
export const dynamic = 'force-dynamic';

type Confirmed = { workout_date: string; plan_id: string | null };

/**
 * The plan whose week these confirmed workouts tell the runner of, or null for none. A day written by hand for them is
 * news of its own, and the rest of that row is the club's week: told only once the club's week is published. Throws when
 * a plan could not be read; then nothing is recorded, and another door may still tell them.
 */
async function tellsOf(db: Parameters<typeof mayTellOf>[0], confirmed: Confirmed[]): Promise<{ planId: string; week: string } | null> {
  const rows = confirmed.filter((r): r is Confirmed & { plan_id: string } => !!r.plan_id).sort((a, b) => a.workout_date.localeCompare(b.workout_date));
  if (!rows.length) return null;
  const { data, error } = await db.from('weekly_plans').select('id, athlete_id, week_start_date, parsed_workouts').in('id', [...new Set(rows.map((r) => r.plan_id))]);
  if (error) throw error;
  const byHand = new Map(((data || []) as Array<{ id: string; week_start_date: string; parsed_workouts: unknown }>).filter(isManualPlan).map((p) => [p.id, personalDates(p, p.week_start_date)]));
  const first = rows.find((r) => !byHand.get(r.plan_id)?.includes(r.workout_date));
  if (!first) return null;
  const week = getPlanWeekStart(new Date(`${first.workout_date}T12:00:00`));
  return byHand.has(first.plan_id) && !(await publishedClubWeek(db, week)) ? null : { planId: first.plan_id, week };
}

export async function POST(request: Request) {
  const auth = await requireDevice(request);
  if (!auth.ok) return deviceAuthError(auth);
  const body = await readJson(request, 64 * 1024);
  if (!body) return json({ error: 'JSON body required' }, 400);
  try {
    const result = await ackDeliveries(auth.supabase, auth.device.athleteId, body);
    // Step 2 of 2 for Apple: the phone confirmed the workouts are scheduled on
    // the watch, so "on your watch" is now true. Best-effort, after the ack.
    if (result.scheduled > 0 && Array.isArray(body.scheduled)) {
      try {
        const { data: rows } = await auth.supabase
          .from('workout_deliveries')
          .select('workout_date, plan_id, workout_data')
          .in('id', (body.scheduled as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 50))
          .eq('athlete_id', auth.device.athleteId)
          .eq('status', 'success');
        // Of a group send whose message is left unsaid (item 142): nothing is said of it here, and nobody is recorded as told.
        const data = (rows || []).filter((r: { workout_data?: { unsaid?: boolean } | null }) => !r.workout_data?.unsaid);
        const dows = [...new Set((data || []).map((r: { workout_date: string }) => new Date(`${r.workout_date}T12:00:00Z`).getUTCDay()))];
        if (dows.length) {
          // The phone may confirm days of two weeks at once: the week of the first.
          const first = (data || []).map((r: { workout_date: string }) => r.workout_date).sort()[0];
          const week = getPlanWeekStart(new Date(`${first}T12:00:00`));
          // Always sent: it is the second step of a send the runner was told of. Recorded, so no other door says it after it.
          // Only of a plan's workouts: a pack's library workout and a one-day session are not the week (week-told.ts).
          const plan = await tellsOf(auth.supabase, (data || []) as Confirmed[]).catch(() => null);
          if (plan) await mayTellOf(auth.supabase, plan.week, auth.device.athleteId, 'watch', { today: israelToday(), news: true, plan: { planId: plan.planId } });
          await notifyAthlete({
            athleteId: auth.device.athleteId,
            kind: 'plan_pushed',
            copy: (locale) => watchOnWatchCopy(locale, dows),
            url: programWeekUrl(week),
            tag: `on-watch-${(data || []).map((r: { workout_date: string }) => r.workout_date).sort().join(',')}`,
            category: 'program',
          });
        }
      } catch { /* best-effort */ }
    }
    return json(result);
  } catch (error) {
    console.error('device ack error:', errorCode(error));
    return json({ error: 'Failed to record acknowledgement' }, 500);
  }
}
