import type { ParsedWorkout } from '@/lib/ai/types';
import { onEarlierAccount } from '@/lib/garmin/earlier-account';
import { addDaysToDateStr } from '@/lib/utils';

/** The day of the plan a session is of, by its key (`day-3-part-1-single`). It keeps it when it is moved for one runner. */
export const homeOf = (key: string | null | undefined): number | null => { const d = /^day-([0-6])-/.exec(key ?? '')?.[1]; return d ? Number(d) : null; };

/** For a query (`or`): the rows that may be of the session of one of these dates: on the date, or by key of its day of the plan. */
export const mayBeOf = (dates: string[]): string => [
  `workout_date.in.(${dates.join(',')})`,
  ...new Set(dates.map((d) => `workout_key.like.day-${new Date(`${d}T12:00:00Z`).getUTCDay()}-*`)),
].join(',');

/** The date (same week) a sent session has in the plan, when it stands on another day for this runner. Null: it is on its own day. */
export function movedFrom(row: { plan_id?: string | null; workout_key?: string | null; workout_date: string }): string | null {
  const home = row.plan_id ? homeOf(row.workout_key) : null;
  const at = new Date(`${row.workout_date}T12:00:00Z`).getUTCDay();
  return home === null || home === at ? null : addDaysToDateStr(row.workout_date, home - at);
}

/**
 * The dates one runner's sessions left for another day of the week: nothing is due there. A date stays open when another
 * session of it was tried and is not there. `rows`: of one plan; a queued one for the iPhone stands as well.
 */
export function datesLeft(rows: Array<{ plan_id?: string | null; workout_key?: string | null; workout_date: string; status: string; provider?: string | null }>): Set<string> {
  const there = rows.filter((r) => r.status === 'success' || (r.provider === 'apple' && r.status === 'pending'));
  const arrived = new Set(there.map((r) => r.workout_key));
  const open = new Set(rows.filter((r) => r.workout_key && !arrived.has(r.workout_key)).map((r) => r.workout_date));
  return new Set(there.map(movedFrom).filter((d): d is string => d !== null && !open.has(d)));
}

/**
 * The sessions of one plan (`keys`) this runner had on an earlier Garmin account and does not have on this one: by key, the
 * newest such row. Its date is the day the session is due on, for a coach may have moved it. `there`: a row that stands.
 * Only for a caller that knows garmin_account_change is on.
 */
export function onEarlierOnly<R extends { workout_key?: string | null; status: string; error_message?: string | null; created_at: string }>(rows: R[], keys: ReadonlySet<string>, there: (row: R) => boolean): Map<string, R> {
  const arrived = new Set(rows.filter(there).map((r) => r.workout_key));
  const out = new Map<string, R>();
  for (const r of rows) {
    if (!r.workout_key || !keys.has(r.workout_key) || arrived.has(r.workout_key) || !onEarlierAccount(r)) continue;
    const had = out.get(r.workout_key);
    if (!had || r.created_at > had.created_at) out.set(r.workout_key, r);
  }
  return out;
}

/**
 * A send of a day clears what this plan put on that date before. A session a coach moved there for one runner is of
 * another day of the plan: it goes only when that day is in the send too, for else nothing comes in its place.
 * `sent`: the sessions that really go. A row whose key names no day is cleared, as always.
 * `leave`: rows never cleared, by id (moved-sessions.ts).
 */
export function clearedBy(sent: Array<Pick<ParsedWorkout, 'dayOfWeek' | 'workoutKey'>>, leave?: ReadonlySet<string>): (row: { id: string; workout_key?: string | null }) => boolean {
  const days = new Set(sent.map((w) => homeOf(w.workoutKey) ?? w.dayOfWeek));
  return (row) => { if (leave?.has(row.id)) return false; const home = homeOf(row.workout_key); return home === null || days.has(home); };
}

/**
 * The sessions of a send whose own day is over in Israel. Where the runner is isn't always known, so such a day may still
 * be sent (./local-day). One of them that this plan already has on a later date for this runner was moved there: `stays`
 * finds it among the rows, and then both are left as they are. A session the custom week puts on that day is not one of them.
 */
export function overAtHome<W extends Pick<ParsedWorkout, 'dayOfWeek' | 'workoutKey'>>(sent: W[], dateOf: (dayOfWeek: number) => string, today: string) {
  const over = sent.filter((w) => w.workoutKey && dateOf(w.dayOfWeek) < today && (homeOf(w.workoutKey) ?? w.dayOfWeek) === w.dayOfWeek);
  return {
    keys: [...new Set(over.map((w) => w.workoutKey as string))],
    stays(rows: Array<{ id: string; workout_key: string | null; workout_date: string }>): { rows: Set<string>; sessions: Set<W> } {
      const later = (w: W) => rows.filter((r) => r.workout_key === w.workoutKey && String(r.workout_date).slice(0, 10) > dateOf(w.dayOfWeek));
      return { rows: new Set(over.flatMap((w) => later(w).map((r) => r.id))), sessions: new Set(over.filter((w) => later(w).length > 0)) };
    },
  };
}

/** A club workout that was sent under another key than it has now (./older-version clubOlderSentOf tells it, day-cards.ts watchKeys reads it). */
export const nowKeyMark = (date: string, sentAs: string | null | undefined, now: string) => `${date}|${sentAs}=${now}`;
