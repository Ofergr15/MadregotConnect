import type { createServerClient } from '@/lib/supabase/server';
import { noteSwallowed } from '@/lib/errors/swallowed';
import { featureOnForAnyone } from '@/lib/features/server';
import { notifyMainWorkoutFeedback } from '@/lib/post-workout';
import { PUSH_AT } from '@/lib/quality-session/model';
import { israelNow, israelToday } from '@/lib/utils';
import { QUIET_FROM_HOUR } from './prompt-rules';
import { WAITS } from './quality-hour';

/** How many runners are worked on at once, and for how long new ones are started. The rest are next, five minutes later. */
const AT_ONCE = 5;
const START_FOR_MS = 15_000;

/** From 07:30: the runners whose run waits for its question (./quality-hour.ts). Returns how many were gone over. */
export async function askWaitingRuns(db: ReturnType<typeof createServerClient>, now: Date): Promise<number> {
  const { hour, minute } = israelNow(now);
  if (hour * 60 + minute < PUSH_AT || hour >= QUIET_FROM_HOUR) return 0;
  const on = await featureOnForAnyone('feedback_quality_hour', db);
  if (on === null) noteSwallowed('feedback.quality-hour.switch', new Error('feedback_quality_hour was not read')); // five minutes later again
  if (!on) return 0;
  const today = israelToday(now);
  const { data, error } = await db.from('feedback_prompts').select('athlete_id, activity_id, created_at')
    .eq('held', WAITS).gte('created_at', new Date(now.getTime() - 86_400_000).toISOString());
  if (error) throw error;
  const rows = ((data || []) as Array<{ athlete_id: string; activity_id: string; created_at: string }>).filter((r) => israelToday(new Date(r.created_at)) === today);
  // A run is asked about with its own day: this morning's sync can bring yesterday evening's run too. Today's first: one question a day.
  const days = new Map<string, Set<string>>();
  for (let i = 0; i < rows.length; i += 100) {
    const some = rows.slice(i, i + 100);
    const { data: runs, error: runsError } = await db.from('athlete_activities').select('athlete_id, start_time')
      .in('garmin_activity_id', some.map((r) => Number(r.activity_id))).in('athlete_id', [...new Set(some.map((r) => r.athlete_id))]);
    if (runsError) throw runsError;
    for (const r of (runs || []) as Array<{ athlete_id: string; start_time: string }>) days.set(r.athlete_id, (days.get(r.athlete_id) ?? new Set()).add(r.start_time.slice(0, 10)));
  }
  const ids = [...days.keys()];
  const until = Date.now() + START_FOR_MS;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, ids.length) }, async () => {
    while (next < ids.length && Date.now() < until) {
      const athleteId = ids[next++];
      for (const dateStr of [...days.get(athleteId)!].sort().reverse()) await notifyMainWorkoutFeedback({ athleteId, dateStr, now });
    }
  }));
  return next;
}
