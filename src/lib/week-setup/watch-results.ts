import { nothingNew } from '@/lib/watch/old-stays';
import { addDays } from './model';

/**
 * WHO HAS THE WEEK ON THEIR WATCH (Ofer, 10-24; the week-setup v2 mockup's "לא קיבלו").
 *
 * A send's per-runner results used to live only in the reply to whoever pressed the button,
 * and one staff push — the weeks of 11.10 and 18.10 ended "partial" and nothing said who.
 * The send route (api/garmin/push-workouts) now keeps them per week: a whole send replaces
 * the record, a resend to some runners updates only theirs. The plan's status is read from
 * the whole record, so a resend to the two who failed can't call the week "draft" when the
 * other nineteen have it (it used to count only the resend). In app_settings.week_watch_results.
 *
 * `runners` is about the WHOLE week, always. A send of some of its days ("update the watches", "send
 * the day again") is kept beside it, in `days`: getting Tuesday does not give a runner the week, so
 * whoever did not have it stays among those who don't. Whoever had it and did not get the changed day
 * does not have it as it is now, until that day arrives.
 */

export interface RunnerResult {
  name: string; ok: boolean; error?: string; at: string;
  /** The send has not come to them, or was cut before it did (watch-send.ts). Never with `ok`. */
  waiting?: true;
  /** Which send wrote the line, and what it sends them. */
  run?: string; of?: string;
  /** They got the week, and a day sent again since did not reach them: `ok` comes back with that day. */
  had?: true;
  /** With `ok`: the send went through and put no workout on the watch (lib/watch/old-stays). Not there on a line written before it was kept. */
  nothingNew?: true;
}
/** One day of the week, as last sent to one runner without the rest of it. */
export interface DayResult { ok: boolean; error?: string; at: string; run: string; of?: string; nothingNew?: true }
export interface WeekWatchResults {
  at: string; by: string; runners: Record<string, RunnerResult>;
  /** athlete → day → its last send, since the last send of the whole week to them. */
  days?: Record<string, Record<string, DayResult>>;
  /** athlete → the sessions the coach left out of the week they were sent (workout keys): not missing on their watch.
   *  Beside `runners`, so that a send to a few people keeps what is known of the others. */
  off?: Record<string, string[]>;
  /** The plan was 'pushed' when a send of some days began: it is again once nobody misses a day. */
  wasPushed?: true;
}
export type WatchResultsStore = Record<string, WeekWatchResults>;
export const WATCH_RESULTS_KEY = 'week_watch_results';

export interface PushOutcome { athleteId: string; athleteName?: string; status: 'success' | 'failed' | string; error?: string; off?: string[]; workoutIds?: string[] }

/** The week's record after a send: `partial` = a resend to some runners (theirs updated), else replaced. */
export function withResults(store: WatchResultsStore | null | undefined, weekStart: string, outcomes: PushOutcome[],
  opts: { partial: boolean; by: string; now: string; today: string }): WatchResultsStore {
  const cutoff = addDays(opts.today, -35);
  const next: WatchResultsStore = {};
  for (const [w, r] of Object.entries(store || {})) if (w >= cutoff) next[w] = r;
  const runners: Record<string, RunnerResult> = opts.partial ? { ...(next[weekStart]?.runners || {}) } : {};
  // Two sends to one runner in one request: a workout in either is a workout.
  const got = new Set(outcomes.filter((o) => o.status === 'success' && !nothingNew(o)).map((o) => o.athleteId));
  for (const o of outcomes) {
    runners[o.athleteId] = { name: o.athleteName || runners[o.athleteId]?.name || '', ok: o.status === 'success', ...(o.status === 'success' || !o.error ? {} : { error: String(o.error).slice(0, 140) }), at: opts.now, ...(nothingNew(o) && !got.has(o.athleteId) ? { nothingNew: true as const } : {}) };
  }
  const was = next[weekStart];
  // Replaced: whoever only ever got some days stays known as that. Of the others' days, only what was left out (`offAfter`).
  const known = opts.partial ? was?.days : Object.fromEntries(Object.entries(was?.days || {}).filter(([id]) => onlyDays(was, id)));
  const days = withoutDays(known, outcomes.map((o) => o.athleteId));
  const off = offAfter(was, outcomes.map((o) => ({ id: o.athleteId, off: o.off })));
  // To some of them: a week that was pushed before a changed day failed is still that week.
  const wasPushed = opts.partial && was?.wasPushed;
  next[weekStart] = { at: opts.now, by: opts.by, runners, ...(days ? { days } : {}), ...(off ? { off } : {}), ...(wasPushed ? { wasPushed } : {}) };
  return next;
}

/** The whole week goes to these runners: what was sent of single days before it no longer says anything. */
export function withoutDays(days: WeekWatchResults['days'], ids: string[]): WeekWatchResults['days'] {
  const left = Object.entries(days || {}).filter(([id]) => !ids.includes(id));
  return left.length ? Object.fromEntries(left) : undefined;
}

/** Who has the week, after what is known of their days. A runner who did not have it stays so, with their own reason. */
export function lineWithDays(line: RunnerResult, days: Record<string, DayResult> | undefined, notYet: string): RunnerResult {
  if (!line.ok && !line.had) return line;
  const { had: _had, error: _error, nothingNew: none, ...known } = line;
  const all = Object.values(days || {});
  const missing = all.find((d) => !d.ok);
  // A day sent since that had a workout in it: something of the week was sent to them.
  const rest = { ...known, ...(none && !all.some((d) => d.ok && !d.nothingNew) ? { nothingNew: none } : {}) };
  return missing ? { ...rest, ok: false, had: true, error: missing.error ?? notYet } : { ...rest, ok: true };
}

/** Is this the key of a session of that day (`day-2-part-1-main`)? */
const ofDay = (key: string, dayOfWeek: number | string) => key.startsWith(`day-${dayOfWeek}-`);

/** Every session left out for this runner: of the week they were sent, and of single days since. */
function offKeys(r: WeekWatchResults | undefined, athleteId: string): string[] {
  return [...new Set([...(r?.off?.[athleteId] || []), ...Object.keys(r?.days?.[athleteId] || {}).filter((k) => k.startsWith('day-'))])];
}

/** They were sent some days and never the week. `run`: a send of the whole week tried; a line without it says only that they were not sent it. */
function onlyDays(r: WeekWatchResults | undefined, athleteId: string): boolean {
  const line = r?.runners[athleteId];
  return !!r?.days?.[athleteId] && !(line && (line.ok || line.had || line.run));
}

/** What was left out, after the whole week goes to `sent`: theirs is as sent now, everybody else's stays. */
export function offAfter(was: WeekWatchResults | undefined, sent: Array<{ id: string; off?: string[] }>): WeekWatchResults['off'] {
  const off: Record<string, string[]> = {};
  for (const id of new Set([...Object.keys(was?.off || {}), ...Object.keys(was?.days || {})])) off[id] = offKeys(was, id);
  for (const s of sent) off[s.id] = s.off || [];
  const left = Object.entries(off).filter(([, keys]) => keys.length);
  return left.length ? Object.fromEntries(left) : undefined;
}

/** A day is sent to this runner as it is given now: what was left out of it before no longer says anything. */
export function offWithoutDays(off: WeekWatchResults['off'], athleteId: string, days: string[]): WeekWatchResults['off'] {
  const { [athleteId]: mine, ...others } = off || {};
  const keys = (mine || []).filter((k) => !days.some((d) => ofDay(k, d)));
  const left = { ...others, ...(keys.length ? { [athleteId]: keys } : {}) };
  return Object.keys(left).length ? left : undefined;
}

/**
 * Is this session one the runner is meant to be without: of a day something was left out of for them, or of a day they
 * were never sent, by somebody who sent them some days and not the week. By the day and not the exact key: a second
 * workout on the day gives the first one another key, and one too few is better than one the coach took off.
 * Nothing recorded (their own send, the plan builder's): it is not.
 */
export function choseNot(r: WeekWatchResults | undefined, athleteId: string, dayOfWeek: number): boolean {
  return offKeys(r, athleteId).some((k) => ofDay(k, dayOfWeek)) || (onlyDays(r, athleteId) && !r?.days?.[athleteId]?.[String(dayOfWeek)]);
}

/**
 * Something of that day was left out for this runner. What a send of the day would leave them with is not known then: a
 * key is the session's place on the day (lib/plans/normalize-plan), so after an edit it may be another session's.
 */
export const leftOutOfDay = (r: WeekWatchResults | undefined, athleteId: string, dayOfWeek: number | string) => offKeys(r, athleteId).some((k) => ofDay(k, dayOfWeek));

/**
 * A send counted in people, not in answers: one request may hold two sends to one runner. They got it when both went, and
 * `nothingNew` is whoever got it with no workout in either.
 */
export function countPeople(outcomes: PushOutcome[]): { ok: number; total: number; nothingNew: number } {
  const of = new Map<string, PushOutcome[]>();
  for (const o of outcomes) of.set(o.athleteId, [...(of.get(o.athleteId) ?? []), o]);
  const got = [...of.values()].filter((all) => all.every((o) => o.status === 'success'));
  return { ok: got.length, total: of.size, nothingNew: got.filter((all) => all.every(nothingNew)).length };
}

/** The plan's status after a send of some days that reached somebody. Such a send never makes a week 'pushed' that was not,
 *  and with nobody's line it is not known that everybody has it. */
export function statusAfterDays(r: WeekWatchResults): 'pushed' | 'partial' {
  const lines = Object.values(r.runners);
  const all = lines.length > 0 && lines.every((x) => x.ok) && Object.values(r.days || {}).every((d) => Object.values(d).every((x) => x.ok));
  return r.wasPushed && all ? 'pushed' : 'partial';
}

/** How many have it, of how many, and who doesn't. `nothingNew`: of those who have it, whose send put no workout on the watch; not there when there is nobody. */
export function summarize(r: WeekWatchResults | null | undefined): { ok: number; total: number; failed: Array<{ id: string; name: string; error?: string; waiting?: true }>; nothingNew?: number } {
  const list = Object.entries(r?.runners || {});
  const failed = list.filter(([, x]) => !x.ok).map(([id, x]) => ({ id, name: x.name, ...(x.error ? { error: x.error } : {}), ...(x.waiting ? { waiting: true as const } : {}) }));
  const none = list.filter(([, x]) => x.ok && x.nothingNew).length;
  return { ok: list.length - failed.length, total: list.length, failed, ...(none ? { nothingNew: none } : {}) };
}

/**
 * Who "send again" goes to. null = the send is to everybody: nobody is missing, or the week a send would take is a draft.
 * A draft was never sent whole, or was changed or taken back since: only the ordinary send publishes one. After a send
 * that was cut, that one skips whoever has this very week (watch-send.ts), so nobody gets it twice.
 */
export function resendTo(newestStatus: string, failed: Array<{ id: string }> | undefined): string[] | null {
  return newestStatus !== 'draft' && failed?.length ? failed.map((f) => f.id) : null;
}

/** The plan's status from the whole record: everyone has it → pushed; some → partial; none → draft.
 *  Whoever has no line was sent only days: of a week that was never whole, or one that was, and a day of it failed. */
export function statusOf(r: WeekWatchResults, wholeWeek: boolean): 'pushed' | 'partial' | 'draft' {
  const { ok, total } = summarize(r);
  const daysAlone = Object.entries(r.days || {}).some(([id, d]) => !r.runners[id] && !(r.wasPushed && Object.values(d).every((x) => x.ok)));
  return ok === total && total > 0 && wholeWeek && !daysAlone ? 'pushed' : ok > 0 ? 'partial' : 'draft';
}
