import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { RUNS_ONLY_OR } from '@/lib/activities/sport';
import { errorCode } from '@/lib/errors/swallowed';
import { clubSwitchOn } from '@/lib/features/club-switch';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { addDaysToDateStr, israelToday } from '@/lib/utils';
import { withTimeout } from '@/lib/with-timeout';

/**
 * `match_at_publish`: runs are matched to the plan at a sync, so a week published after its runs came in stayed without a match
 * until the runner's next sync. Here the runs already stored in that week are matched once the publish has answered.
 *
 * The matcher (match-athlete-activities) is used as it is: a match a person set stays, and so does one that is still right. This
 * path asks nobody anything, sends nothing and does not touch a watch.
 */
type Db = ReturnType<typeof createServerClient>;

/** People matched at the same time. */
export const PUBLISH_MATCH_BATCH = 3;
/** At most this many people in one publish; the rest are matched at their next sync, as before. */
export const PUBLISH_MATCH_PEOPLE = 150;
/** One person's match is waited for this long. */
export const PUBLISH_MATCH_ONE_MS = 15_000;
/** No new match starts after this. The work shares the request's own time limit, and some routes that save a week have only 60 s. */
export const PUBLISH_MATCH_TOTAL_MS = 20_000;
/** For the builder's publish (300 s), where a whole club may have to be matched. */
export const PUBLISH_MATCH_LONG_MS = 45_000;
const READ_MS = 5_000;

/** A published week: of one trainee, or of the club (null). */
interface PublishedWeek { week: string; athleteId: string | null }

/** One job for a request, however many weeks it wrote (an import writes many). By client: each request has its own. */
const waiting = new WeakMap<object, { weeks: Map<string, PublishedWeek>; totalMs: number }>();

/**
 * Called after a week was stored as published. Never throws, never waits: the job starts after the answer. A week still ahead has
 * no runs, so nothing is read for it. Outside a request (a script) there is no "after", and nothing is matched.
 */
export function matchAtPublish(db: Db, published: { weekStart: string; athleteId?: string | null }, totalMs = PUBLISH_MATCH_TOTAL_MS): void {
  try {
    const week = String(published.weekStart).slice(0, 10), athleteId = published.athleteId || null;
    if (!(week <= israelToday())) return;
    const key = `${week}|${athleteId ?? ''}`;
    const open = waiting.get(db);
    if (open) { open.weeks.set(key, { week, athleteId }); return; }
    const job = { weeks: new Map([[key, { week, athleteId }]]), totalMs };
    after(async () => {
      waiting.delete(db); // a week written from now on is a job of its own
      await matchPublishedWeeks(db, [...job.weeks.values()], job.totalMs);
    });
    waiting.set(db, job);
  } catch { /* outside a request */ }
}

/** Who has a run in the week (of the trainee alone, for a trainee's week). Days as the matcher counts them: the runner's own. */
async function peopleWithRuns(db: Db, w: PublishedWeek): Promise<string[]> {
  const rows = await fetchAllRows<{ athlete_id: string | null }>((from, to) => {
    const q = db.from('athlete_activities').select('id, athlete_id').or(RUNS_ONLY_OR)
      .gte('start_time', `${w.week}T00:00:00Z`).lt('start_time', `${addDaysToDateStr(w.week, 7)}T00:00:00Z`);
    return (w.athleteId ? q.eq('athlete_id', w.athleteId) : q).order('id').range(from, to);
  });
  return rows.flatMap((r) => r.athlete_id ?? []);
}

/** These people's runs matched, a few at a time, in this order; nobody new starts after `until`. `done` is counted as it goes. */
export async function matchEach(db: Db, people: string[], until: number, tag: string, done: { people: number; matched: number }): Promise<void> {
  const { matchAthleteActivities } = await import('./match-athlete-activities');
  let next = 0;
  // A match that is over its time is not stopped by that, only not waited for: it keeps its place until it really ends, so
  // that there are never more than PUBLISH_MATCH_BATCH at once.
  const place = async () => {
    while (next < people.length && Date.now() < until) {
      const work = matchAthleteActivities(db, people[next++]);
      const ended = work.then(() => true, () => true);
      done.people++;
      try {
        await withTimeout(work, PUBLISH_MATCH_ONE_MS, tag);
        done.matched++;
      } catch (e) {
        console.warn(`[${tag}] not matched`, errorCode(e));
        if (!(await withTimeout(ended, Math.max(0, until - Date.now()), tag).catch(() => false))) return;
      }
    }
  };
  await Promise.all(Array.from({ length: PUBLISH_MATCH_BATCH }, place));
}

/** The job itself. A failure is logged by its code only, and stops nobody else's match. */
export async function matchPublishedWeeks(db: Db, weeks: PublishedWeek[], totalMs = PUBLISH_MATCH_TOTAL_MS): Promise<{ people: number; matched: number }> {
  const done = { people: 0, matched: 0 };
  const until = Date.now() + totalMs;
  try {
    if (!(await withTimeout(clubSwitchOn('match_at_publish', db), READ_MS, 'match_at_publish'))) return done;
    const found = new Set<string>();
    // One trainee's week first: the cap never leaves out the person somebody has just written to.
    for (const w of [...weeks].sort((a, b) => Number(!a.athleteId) - Number(!b.athleteId))) {
      if (Date.now() >= until) break;
      try {
        for (const id of await withTimeout(peopleWithRuns(db, w), READ_MS, 'match_at_publish')) found.add(id);
      } catch (e) { console.warn('[match-at-publish] runs not read', errorCode(e)); }
    }
    if (!found.size) return done;
    await matchEach(db, [...found].slice(0, PUBLISH_MATCH_PEOPLE), until, 'match-at-publish', done);
    if (done.people < found.size) console.warn('[match-at-publish] left for the next sync', found.size - done.people);
  } catch (e) {
    console.warn('[match-at-publish] stopped', errorCode(e));
  }
  return done;
}
