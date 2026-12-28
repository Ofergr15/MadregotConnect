import type { createServerClient } from '@/lib/supabase/server';
import { readCursor, rotateAfter, saveCursor } from '@/lib/cron/budget';
import { errorCode } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { homeOf } from '@/lib/watch/session-day';
import { withTimeout } from '@/lib/with-timeout';
import { matchEach } from './match-at-publish';
import { DERIVED_METHODS, OWN_WEEK_TAKES_RUN_FROM } from './match-athlete-activities';
import { PLAN_STATUSES } from './plan-status';

/**
 * `own_week_takes_run`, once a day: a run tied to the club's week waits there until the day of its workout is over, and is moved
 * to the trainee's own week by the first match after it. Matches are made at a sync that brought a run, so with no run since it
 * stayed for good. Here those trainees are matched again, inside the daily badge sweep (api/cron/badges).
 *
 * The matcher is used as it is, with every rule of its own. This asks nobody anything, sends nothing and touches no watch.
 */
type Db = ReturnType<typeof createServerClient>;

/** No new match starts after this. */
export const OWN_WEEK_DAILY_MS = 45_000;
const READ_MS = 10_000;
const PEOPLE_PER_READ = 100;
export const OWN_WEEK_DAILY_CURSOR = 'own_week_daily_cursor';

/** Trainees with a published own week the matcher still moves runs to (until 7 days after it ends), and a run tied by itself
 *  to the club's week of the same dates whose day is over. */
async function waitingPeople(db: Db): Promise<string[]> {
  const today = israelToday();
  const oldest = addDaysToDateStr(today, -13);
  const from = oldest > OWN_WEEK_TAKES_RUN_FROM ? oldest : OWN_WEEK_TAKES_RUN_FROM;
  type Plan = { id: string; week_start_date: string; athlete_id: string | null };
  const plans = (own: boolean) => fetchAllRows<Plan>((a, b) => {
    const q = db.from('weekly_plans').select('id, week_start_date, athlete_id').in('status', PLAN_STATUSES)
      .gte('week_start_date', from).lte('week_start_date', today);
    return (own ? q.not('athlete_id', 'is', null) : q.is('athlete_id', null)).order('id').range(a, b);
  }, 1);
  const own = await plans(true);
  if (!own.length) return [];
  const club = new Map((await plans(false)).map((p) => [p.id, String(p.week_start_date).slice(0, 10)]));
  if (!club.size) return [];
  const has = new Set(own.map((p) => `${p.athlete_id}|${String(p.week_start_date).slice(0, 10)}`));
  const people = [...new Set(own.map((p) => p.athlete_id as string))];
  const found = new Set<string>();
  for (let i = 0; i < people.length; i += PEOPLE_PER_READ) {
    const ties = await fetchAllRows<{ athlete_id: string; weekly_plan_id: string; workout_key: string | null }>((a, b) => db
      .from('activity_plan_matches').select('id, athlete_id, weekly_plan_id, workout_key')
      .in('weekly_plan_id', [...club.keys()]).in('athlete_id', people.slice(i, i + PEOPLE_PER_READ)).in('match_method', DERIVED_METHODS)
      .order('id').range(a, b), 1);
    for (const t of ties) {
      const week = club.get(t.weekly_plan_id)!;
      if (has.has(`${t.athlete_id}|${week}`) && addDaysToDateStr(week, homeOf(t.workout_key) ?? 6) < today) found.add(t.athlete_id);
    }
  }
  return [...found];
}

/** Never throws. null = the switch is off, and nothing else was read. A pass cut short goes on from there the next day. */
export async function matchWaitingOwnWeeks(db: Db, budgetMs = OWN_WEEK_DAILY_MS): Promise<{ waiting: number; people: number; matched: number } | null> {
  const until = Date.now() + Math.min(budgetMs, OWN_WEEK_DAILY_MS);
  const done = { waiting: 0, people: 0, matched: 0 };
  try {
    if (budgetMs <= 0 || !(await withTimeout(clubSwitchOn('own_week_takes_run', db), READ_MS, 'own-week-daily'))) return null;
    const found = await withTimeout(waitingPeople(db), Math.max(0, Math.min(READ_MS, until - Date.now())), 'own-week-daily');
    done.waiting = found.length;
    if (!found.length) return done;
    const before = await readCursor(db, OWN_WEEK_DAILY_CURSOR);
    const people = rotateAfter(found.map((id) => ({ id })), before).map((p) => p.id);
    await matchEach(db, people, until, 'own-week-daily', done);
    const cursor = done.people < people.length ? people[done.people - 1] ?? before : null;
    if (cursor !== before) await saveCursor(db, OWN_WEEK_DAILY_CURSOR, cursor);
  } catch (e) {
    console.warn('[own-week-daily] stopped', errorCode(e));
  }
  return done;
}
