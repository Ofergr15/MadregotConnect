import { deviceAuthError, requireDevice } from '@/lib/watch/require-device';
import { ackDeliveries } from '@/lib/watch/pending';
import { json, readJson } from '@/lib/watch/http';
import { notifyAthlete } from '@/lib/push';
import { watchOnWatchCopy } from '@/lib/notifications/watch-push-copy';
import { programWeekUrl } from '@/lib/academy/member-links';
import { mayTellOf } from '@/lib/plan-builder/week-told';
import { getPlanWeekStart, israelToday } from '@/lib/utils';

/**
 * POST /api/device/deliveries/ack — `{ scheduled?: id[], removed?: id[],
 * failed?: [{ deliveryId, error }] }`. Only the caller's own Apple rows move.
 * Scheduling is the moment an Apple delivery becomes 'success'.
 */
export const dynamic = 'force-dynamic';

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
        const { data } = await auth.supabase
          .from('workout_deliveries')
          .select('workout_date, plan_id')
          .in('id', (body.scheduled as unknown[]).filter((x): x is string => typeof x === 'string').slice(0, 50))
          .eq('athlete_id', auth.device.athleteId)
          .eq('status', 'success');
        const dows = [...new Set((data || []).map((r: { workout_date: string }) => new Date(`${r.workout_date}T12:00:00Z`).getUTCDay()))];
        if (dows.length) {
          // The phone may confirm days of two weeks at once: the week of the first.
          const first = (data || []).map((r: { workout_date: string }) => r.workout_date).sort()[0];
          const week = getPlanWeekStart(new Date(`${first}T12:00:00`));
          // Always sent: it is the second step of a send the runner was told of. Recorded, so no other door says it after it.
          // Only of a plan's workouts: a pack's library workout and a one-day session are not the week (week-told.ts).
          const planned = ((data || []) as Array<{ workout_date: string; plan_id: string | null }>).filter((r) => r.plan_id).sort((a, b) => a.workout_date.localeCompare(b.workout_date))[0];
          if (planned) await mayTellOf(auth.supabase, getPlanWeekStart(new Date(`${planned.workout_date}T12:00:00`)), auth.device.athleteId, 'watch', { today: israelToday(), news: true, plan: { planId: planned.plan_id } });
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
    console.error('device ack error:', error);
    return json({ error: 'Failed to record acknowledgement' }, 500);
  }
}
