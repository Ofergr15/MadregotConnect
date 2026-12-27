import type { createServerClient } from '@/lib/supabase/server';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { featureOnForAnyone } from '@/lib/features/server';
import { notifyMainWorkoutFeedback } from '@/lib/post-workout';
import { PUSH_AT } from '@/lib/quality-session/model';
import { israelWallToUtc } from '@/lib/stories/instances';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { addDaysToDateStr, israelNow, israelToday } from '@/lib/utils';
import { withTimeout } from '@/lib/with-timeout';
import { QUIET_FROM_HOUR } from './prompt-rules';
import { WAITS } from './quality-hour';

/**
 * How many runners are worked on at once, and for how long from the start of the job a runner is begun and a run is taken.
 * The rest are next, five minutes later. The time after it is for the pushes of runs already taken, and then the tick goes
 * on, whatever still hangs: what is left behind takes nothing any more, so nobody is asked twice.
 */
const AT_ONCE = 5;
const TAKE_FOR_MS = 15_000;
const JOB_MS = 20_000;
const EVERY_MS = 5 * 60_000;
/** The last time the job asks is just before QUIET_FROM_HOUR; a run that began to wait after it is the next morning's too. */
const LAST_ROUND = `${QUIET_FROM_HOUR - 1}:50`;

/**
 * From 07:30: the runners whose run waits for its question (./quality-hour.ts). Returns how many were gone over. Throws when
 * its time is over and something still hangs.
 */
export function askWaitingRuns(db: ReturnType<typeof createServerClient>, now: Date): Promise<number> {
  return withTimeout(goOver(db, now, Date.now() + TAKE_FOR_MS), JOB_MS, 'the questions that wait');
}

async function goOver(db: ReturnType<typeof createServerClient>, now: Date, until: number): Promise<number> {
  const { hour, minute } = israelNow(now);
  if (hour * 60 + minute < PUSH_AT || hour >= QUIET_FROM_HOUR) return 0;
  const on = await featureOnForAnyone('feedback_quality_hour', db);
  if (on === null) noteSwallowed('feedback.quality-hour.switch', new Error('feedback_quality_hour was not read')); // five minutes later again
  if (!on) return 0;
  const yesterday = addDaysToDateStr(israelToday(now), -1);
  // Since this morning, or left after the last round of yesterday evening.
  const rows = await fetchAllRows<{ athlete_id: string }>((from, to) => db.from('feedback_prompts').select('athlete_id')
    .eq('held', WAITS).gte('created_at', israelWallToUtc(yesterday, LAST_ROUND).toISOString()).order('id').range(from, to) as never);
  const waiting = [...new Set(rows.map((r) => r.athlete_id))];
  // By runner and day, not by the run's number: a Strava run that waits can be the watch's by now, under another one.
  // This morning's sync can bring yesterday evening's run too. Today's first: one question a day.
  const days = new Map<string, Set<string>>();
  for (let i = 0; i < waiting.length; i += 100) {
    const { data: runs, error: runsError } = await db.from('athlete_activities').select('athlete_id, start_time')
      .in('athlete_id', waiting.slice(i, i + 100)).gte('start_time', `${yesterday}T00:00:00`);
    if (runsError) throw runsError;
    for (const r of (runs || []) as Array<{ athlete_id: string; start_time: string }>) days.set(r.athlete_id, (days.get(r.athlete_id) ?? new Set()).add(r.start_time.slice(0, 10)));
  }
  // Each time from another place in the line: a few that hang every time do not keep the rest from their turn.
  const line = waiting.filter((id) => days.has(id));
  const first = line.length ? (Math.floor(now.getTime() / EVERY_MS) * AT_ONCE) % line.length : 0;
  const ids = [...line.slice(first), ...line.slice(0, first)];
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, ids.length) }, async () => {
    while (next < ids.length && Date.now() < until) {
      const athleteId = ids[next++];
      for (const dateStr of [...days.get(athleteId)!].sort().reverse()) if (Date.now() < until) await notifyMainWorkoutFeedback({ athleteId, dateStr, now, until });
    }
  }));
  return next;
}
