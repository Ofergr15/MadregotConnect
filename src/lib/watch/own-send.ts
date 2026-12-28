import { errorCode } from '@/lib/errors/swallowed';
import { pushWeekToAthlete, type PushResult } from '@/lib/garmin/push-week';
import { hasSteps, planDayKey } from '@/lib/plans/workout-parsing';
import { remapForAthlete } from '@/lib/plans/push-selection';
import { deliverWeek, type WatchProvider } from './index';
import { movedSessions } from './moved-sessions';
import { withSendLock } from './send-lock';
import type { DeliverWeekInput } from './types';

/**
 * `sent`: how many sessions were given to the send, `workouts`: without the rest and note rows. `moved`: planned dates
 * nothing was sent to, because all their sessions stand on, or went to, the day a coach moved them to. `result` null: only such days were asked for.
 */
export type OwnSend =
  | { status: 'busy' }
  | { status: 'not-read' }
  | { status: 'done'; result: PushResult | null; sent: number; workouts: number; moved: string[] };

/**
 * The runner's own send, by every door of theirs (own-week.ts, resend-day.ts): what a coach moved to another day for
 * them stays there, and the rest goes.
 * The whole week is held, not only the days sent: a coach's move locks the day it moves TO. So where the sessions
 * stand is read once no other send is running, and stays true until this one ends. Not read = nothing goes.
 * One that was there on a Garmin account they have left goes to that same day on this one, unless the day is in `without`.
 */
export async function sendOwn(provider: WatchProvider, { without, ...input }: DeliverWeekInput & { planId: string; without?: ReadonlySet<string> }): Promise<OwnSend> {
  const { supabase, athlete, plannedWorkouts, weekStartDate: week, planId } = input;
  const dateOf = (dayOfWeek: number) => planDayKey(week, dayOfWeek);
  const out = await withSendLock(supabase, athlete.id, [0, 1, 2, 3, 4, 5, 6].map(dateOf), async (): Promise<OwnSend> => {
    const found = await movedSessions(supabase, { athleteId: athlete.id, planId, week, provider, planned: plannedWorkouts }).catch((err: unknown) => {
      console.error('[watch/own-send] moved sessions not read, nothing sent:', errorCode(err));
      return null;
    });
    if (!found) return { status: 'not-read' };
    const going = remapForAthlete(plannedWorkouts.filter((w) => !w.workoutKey || !found.keys.has(w.workoutKey)), found.to)
      .filter((w) => !without?.has(dateOf(w.dayOfWeek)) || !(w.workoutKey && w.workoutKey in found.to));
    const days = new Set(going.map((w) => dateOf(w.dayOfWeek)));
    const moved = [...new Set(plannedWorkouts.map((w) => dateOf(w.dayOfWeek)))].filter((d) => !days.has(d));
    if (!going.length) return { status: 'done', result: null, sent: 0, workouts: 0, moved };
    const send = { ...input, plannedWorkouts: going, leave: found.rows, lockHeld: true };
    const result = provider === 'apple' ? await deliverWeek('apple', send) : await pushWeekToAthlete({ ...send, cleanDayOnce: true });
    return { status: 'done', result, sent: going.length, workouts: going.filter(hasSteps).length, moved };
  });
  return out.busy ? { status: 'busy' } : out.value;
}
