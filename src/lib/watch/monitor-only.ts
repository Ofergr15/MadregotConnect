import { CLUB_SCOPE_ID, resolveClubScope, type EnablementRow } from '@/lib/features/flags';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { createServerClient } from '@/lib/supabase/server';
import { withTimeout } from '@/lib/with-timeout';
import { easyOutsideWith } from './easy-hold';
import { planWeekStartOf } from '@/lib/utils';
import { MONITOR_NOT_READ_MESSAGE, MONITOR_ONLY_MESSAGE } from './send-words';

/**
 * "THEIR PLAN IS WRITTEN OUTSIDE THE SYSTEM": a mark on one trainee, for monitoring only. Their coach puts the workouts on the
 * watch by another way, and ours beside them made two on one day: so nothing of ours is put on their watch.
 *
 * The whole thing is behind MONITOR_SWITCH (the club row alone counts; off). The mark is a personal row of
 * MONITOR_MARK, written by api/academy/monitor-only. With the switch off no mark is read and nothing is stopped.
 *
 * Every send ends in lib/garmin/push-week.ts, in the Apple queue (providers/apple.ts, and what the phone collects from it:
 * pending.ts) or in the staff's own trial (lib/day-session/try-own.ts): each asks here before it writes or deletes anything.
 * The lists and the reminders ask `monitorOnlyOf`, so that a workout that was not to go is not called missing or failed.
 *
 * It only stops sends: what is on a watch already stays there. Taking the mark off sends nothing.
 *
 * NOT READ IS NOT "OFF": then nothing is sent, and the answer says that it could not be checked. That holds for the
 * switch too: a marked trainee must not get a workout because one read failed.
 */
export const MONITOR_SWITCH = 'plan_kept_outside' as const;
export const MONITOR_MARK = 'plan_kept_outside_person' as const;

/**
 * THE CLUB'S WORKOUTS STOP TOO, not only the personal week: else a trainee in a pack has the club's on the watch beside
 * their coach's. One line on purpose: `false` = the club's week and one-day sessions go to them as before.
 */
export const CLUB_STOPS_TOO: boolean = true;

export type WorkoutOf = 'personal' | 'club';
export const markStops = (of: WorkoutOf, clubToo = CLUB_STOPS_TOO): boolean => of === 'personal' || clubToo;

/** The switch or the marks could not be read: whose watch is not to be written to is not known. */
export class MonitorNotRead extends Error {
  constructor(cause?: unknown) {
    super('monitor-only-not-read', { cause });
    this.name = 'MonitorNotRead';
  }
}

/** As in lib/features/server.ts: read here directly, for a failed read has to be told from "off". */
const ENABLEMENTS_TABLE = 'feature_enablements';
const ENABLEMENT_AUDIT_TABLE = 'feature_enablement_audit';
const READ_LIMIT_MS = 5000;
/** A screen waits this long in all, once: hanging reads must not hold it (`planOutsideFrom`). */
const SCREEN_LIMIT_MS = 2000;
const IDS_AT_ONCE = 200;

type Db = ReturnType<typeof createServerClient>;

async function twice<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); } catch { return read(); }
}

/**
 * When this server last read the switch as off (0: it did not, or it was on since). A failed read within OFF_HOLDS_MS of that is
 * still "off": else two bad reads of a feature nobody uses would stop everybody's sends. The price: for ten minutes after the
 * switch is turned on, a server that cannot read it may still send. So the first person is marked ten minutes after it.
 */
let offAt = 0;
const OFF_HOLDS_MS = 10 * 60_000;
export const forgetSwitch = (): void => { offAt = 0; };

/** What a read said, kept for `offAt`. */
const switchIs = (on: boolean): boolean => { offAt = on ? 0 : Date.now(); return on; };

/** Is the switch on for the club? Throws MonitorNotRead. `sure`: also within OFF_HOLDS_MS of an "off". */
export async function monitorSwitchOn(db: Db, tries: typeof twice = twice, o: { sure?: boolean } = {}): Promise<boolean> {
  try {
    const on = await tries(async () => {
      const { data, error } = await withTimeout(Promise.resolve(db.from(ENABLEMENTS_TABLE).select('feature, scope_type, scope_id, enabled')
        .in('feature', [MONITOR_SWITCH]).eq('scope_type', 'club').eq('scope_id', CLUB_SCOPE_ID)), READ_LIMIT_MS, MONITOR_SWITCH);
      if (error && !isMissingTable(error)) throw error;
      return resolveClubScope(MONITOR_SWITCH, (error ? [] : data ?? []) as EnablementRow[]);
    });
    return switchIs(on);
  } catch (err) {
    if (!o.sure && offAt && Date.now() - offAt < OFF_HOLDS_MS) return false;
    throw new MonitorNotRead(err);
  }
}

/** Of these people, the ones marked. Empty while the switch is off. Throws MonitorNotRead. */
export async function monitorOnlyOf(db: Db, athleteIds: string[]): Promise<Set<string>> {
  if (!athleteIds.length || !(await monitorSwitchOn(db))) return new Set();
  return marksOf(db, athleteIds);
}

/** The marks themselves, whatever the switch says. Throws MonitorNotRead. */
export async function marksOf(db: Db, athleteIds: string[]): Promise<Set<string>> {
  return new Set((await markedSince(db, athleteIds)).keys());
}

/** The same, with when each mark was set (null: not known). */
async function markedSince(db: Db, athleteIds: string[], tries: typeof twice = twice): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const ids = [...new Set(athleteIds)];
  try {
    for (let i = 0; i < ids.length; i += IDS_AT_ONCE) {
      const some = ids.slice(i, i + IDS_AT_ONCE);
      const rows = await tries(async () => {
        const { data, error } = await withTimeout(Promise.resolve(db.from(ENABLEMENTS_TABLE).select('scope_id, enabled, set_at')
          .eq('feature', MONITOR_MARK).eq('scope_type', 'athlete').in('scope_id', some)), READ_LIMIT_MS, MONITOR_MARK);
        if (error && isMissingTable(error)) return [];
        if (error || !Array.isArray(data)) throw error ?? new Error('not a list');
        return data as Array<Pick<EnablementRow, 'scope_id' | 'enabled'> & { set_at?: string | null }>;
      });
      for (const r of rows) if (r.enabled === true) out.set(r.scope_id, r.set_at ?? null);
    }
    return out;
  } catch (err) {
    throw new MonitorNotRead(err);
  }
}

/**
 * THE SECOND EFFECT: the club's week is not theirs to be judged by (lib/plans/club-week.ts). Of these people, the marked ones, with
 * the first plan week it holds for: the one the mark was set in. A week before it keeps the scores people have seen. Empty while the switch is off.
 * Not read is an empty answer here: a screen or a report never fails on it, and shows for that moment what it would without the mark.
 * One try of two seconds in all, for the same reason. `orThrow`: not read throws, for an answer about other people.
 */
export type PlanOutside = ReadonlyMap<string, string>;
export async function planOutsideFrom(db: Db, athleteIds: string[], opts: { orThrow?: boolean } = {}): Promise<PlanOutside> {
  try {
    if (!athleteIds.length) return new Map();
    const once: typeof twice = (read) => read();
    // A club runner on an easy week, from the week after it was given: the same, so a run is never held against the pack's workout. Our
    // switch comes in that same read; when it did not (`rows` null), it is asked for by itself. It never throws.
    const both = easyOutsideWith(db, athleteIds, MONITOR_SWITCH, SCREEN_LIMIT_MS, { sure: opts.orThrow });
    const marked = await withTimeout((async () => {
      const { rows } = await both;
      const on = rows ? switchIs(resolveClubScope(MONITOR_SWITCH, rows.filter((r) => r.scope_type === 'club' && r.scope_id === CLUB_SCOPE_ID))) : await monitorSwitchOn(db, once, { sure: opts.orThrow });
      return on ? markedSince(db, athleteIds, once) : new Map<string, string | null>();
    })(), SCREEN_LIMIT_MS, MONITOR_MARK);
    return new Map([...(await both).easy, ...[...marked].map(([id, at]) => [id, at ? planWeekStartOf(at) : ''] as const)]);
  } catch (err) {
    if (opts.orThrow) throw err;
    console.error('[watch/monitor-only] whose plan is outside was not read:', (err as Error)?.message);
    return new Map();
  }
}
export const isPlanOutside = (outside: PlanOutside, athleteId: string, weekStart: string): boolean =>
  outside.has(athleteId) && weekStart.slice(0, 10) >= outside.get(athleteId)!;

/**
 * They left the academy: the mark goes too, whatever the switch says, or it would go on stopping a club runner's watch with nobody
 * to see it. After the leaving is written, and it never throws nor waits long: a mark that stayed is only logged. A manager can still take it off.
 */
export async function clearMark(db: Db, athleteId: string): Promise<void> {
  try {
    await withTimeout((async () => {
      const at = new Date().toISOString();
      const { data, error } = await db.from(ENABLEMENTS_TABLE).update({ enabled: false, set_by: 'left-academy', set_at: at })
        .eq('feature', MONITOR_MARK).eq('scope_type', 'athlete').eq('scope_id', athleteId).eq('enabled', true).select('scope_id');
      if (error) { if (!isMissingTable(error)) throw error; return; }
      if (!data?.length) return;
      const logged = await db.from(ENABLEMENT_AUDIT_TABLE).insert({
        feature: MONITOR_MARK, scope_type: 'athlete', scope_id: athleteId, enabled: false, previous: true, set_by: 'left-academy', set_by_name: null, set_at: at,
      });
      if (logged.error) throw logged.error;
    })(), SCREEN_LIMIT_MS, MONITOR_MARK);
  } catch (err) {
    console.error('[watch/monitor-only] left the academy, the mark was not cleared or not logged:', (err as Error)?.message);
  }
}

/** Why a send does not go. `monitorOnly`: on purpose, no failure. `notReadOnly`: could not be checked, the same send can be tried again. */
export type MonitorStop = { error: string; monitorOnly: true } | { error: string; notReadOnly: true };

/**
 * THE CHECK of a send to one person. null = it goes. `planId`: whose week it is matters only when the club's workouts
 * do not stop (`clubToo`); one that cannot be told apart then is taken as the person's own.
 */
export async function monitorStop(db: Db, athleteId: string, planId: string | null, clubToo = CLUB_STOPS_TOO): Promise<MonitorStop | null> {
  try {
    if (!(await monitorOnlyOf(db, [athleteId])).has(athleteId)) return null;
    if (!markStops('club', clubToo) && !(await isPersonal(db, planId))) return null;
    return { error: MONITOR_ONLY_MESSAGE, monitorOnly: true };
  } catch (err) {
    console.error('[watch/monitor-only] not checked, nothing sent:', (err as Error)?.message);
    return { error: MONITOR_NOT_READ_MESSAGE, notReadOnly: true };
  }
}

async function isPersonal(db: Db, planId: string | null): Promise<boolean> {
  if (!planId) return false;
  const { data, error } = await db.from('weekly_plans').select('athlete_id').eq('id', planId).maybeSingle();
  if (error) throw new MonitorNotRead(error);
  return !data || !!(data as { athlete_id?: string | null }).athlete_id;
}
