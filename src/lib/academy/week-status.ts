/**
 * "This plan week, for the whole academy: whose plan reached the watch, whose did not,
 * and who has no plan yet" — the three tiles at the top of תוכניות → השבוע, and the
 * short list under them of only the people who need something.
 *
 * Pure, so the arithmetic is tested and the component draws. The verdict per slot is
 * NOT re-decided here: `buildDispatchReport` (lib/academy/dispatch.ts) already says
 * which slots are actionable, and this folds those slots into one answer per trainee.
 *
 * Three rules worth stating, because each is a way the tiles could lie:
 *
 *  - **"Delivered" is the dispatch report's word, not ours.** A trainee is delivered when
 *    their week has pushed slots and none of them is a failure the coach can fix
 *    (`send_failed`, `not_sent`, `unconfirmed`). A `blind` slot is delivered — the workout
 *    is on their account; we just cannot see the run come back.
 *  - **A plan that was saved but never pushed is not delivered.** The report has no row
 *    for it at all, which is exactly why the roster carries `planWorkouts`.
 *  - **Unknown is not "no plan".** When the plans read failed, `planWorkouts` is null and
 *    the trainee is never counted under "עוד אין תוכנית".
 */

import { DAYS_NOT_READ_ERROR, MONITOR_ONLY, MONITOR_ONLY_MESSAGE, RACE_KEEPS_DAY, RACE_KEEPS_DAY_MESSAGE, SEND_RUNNING, SEND_RUNNING_MESSAGE, WEEK_AS_PUBLISHED_UNKNOWN, WEEK_AS_PUBLISHED_UNKNOWN_MESSAGE, WEEK_NOT_GIVEN, WEEK_NOT_GIVEN_MESSAGE, WEEK_NOT_READ, WEEK_NOT_READ_MESSAGE } from '@/lib/watch/send-words';
import type { ConnectionState } from '../providers/health';
import type { DispatchReport, DispatchRow } from './dispatch';

/** One in-scope trainee, as `GET /api/academy/dispatch` reports them beside the verdicts. */
export interface DispatchRosterEntry {
  athleteId: string;
  name: string;
  /** A Garmin credential is stored. Never the credential. */
  hasGarmin: boolean;
  connection: ConnectionState;
  /** Workouts in their OWN plan for this week; 0 = none built; null = could not read. */
  planWorkouts: number | null;
  /**
   * Of those, the ones a send writes to the watch: a rest row has no steps and never goes. So 0 beside a
   * `planWorkouts` above 0 is a week of rest, which cannot be "not sent". null (or absent) = could not read.
   */
  sendableWorkouts?: number | null;
  /** Marked "monitoring only" (lib/watch/monitor-only.ts): their week stays off the watch on purpose, so it is not undelivered. */
  monitorOnly?: true;
  /** Only when the answer has `publishedOnly`: a week is saved and was not given to them, so `planWorkouts` is 0. */
  weekNotGiven?: true;
}

/** `{ workouts: [...] }` (an academy plan) or the club's grouped shape — the count either way. */
export function countPlanWorkouts(parsed: unknown): number {
  if (!parsed || typeof parsed !== 'object') return 0;
  const p = parsed as Record<string, unknown>;
  if (Array.isArray(p.workouts)) return p.workouts.length;
  for (const v of Object.values(p)) {
    if (v && typeof v === 'object' && Array.isArray((v as { workouts?: unknown }).workouts)) {
      return ((v as { workouts: unknown[] }).workouts).length;
    }
  }
  return 0;
}

export type WeekStatusKind = 'delivered' | 'undelivered' | 'no_plan';

export interface WeekStatusRow {
  athleteId: string;
  /** The week this row was read for: the only one its button may send. */
  weekStart: string;
  name: string;
  kind: Exclude<WeekStatusKind, 'delivered'>;
  /** The one line under the name, in Hebrew. */
  reason: string;
  /**
   * Whether "לשלוח שוב" can do anything. False for a trainee with no Garmin linked: a
   * resend has nowhere to go, and a button that can only fail is a dead control.
   */
  canResend: boolean;
}

export interface PlanWeekStatus {
  total: number;
  delivered: number;
  undelivered: number;
  noPlan: number;
  /** Not delivered first, then no plan; by name inside each. */
  needs: WeekStatusRow[];
  /** Names of those whose plan is written outside the system: off the watch on purpose, in none of the tiles for it. Absent: nobody. */
  monitorOnly?: string[];
}

/** What a trainee needs to know about themselves beyond the roster, all optional. */
export interface WeekStatusExtras {
  /** 'YYYY-MM-DD' they joined the academy — "new" reads differently from "forgotten". */
  academyJoinedOn?: string | null;
  hasBand?: boolean;
}

const FIX: ReadonlySet<DispatchRow['state']> = new Set(['send_failed', 'not_sent', 'unconfirmed']);

/** Two weeks — the same span the members screen calls somebody new. */
const NEW_DAYS = 14;

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T12:00:00Z`);
  const b = Date.parse(`${to}T12:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return Infinity;
  return Math.round((b - a) / 86_400_000);
}

/** The reason line for a trainee whose week did not reach the watch. */
export function undeliveredReason(entry: DispatchRosterEntry, failing: DispatchRow[]): string {
  if (!entry.hasGarmin) return 'אין Garmin מחובר, אי אפשר לשלוח לשעון';
  const worst = failing[0];
  if (!worst) return 'התוכנית נשמרה ולא נשלחה לשעון';
  const many = failing.length > 1 ? ` · ${failing.length} אימונים` : '';
  switch (worst.state) {
    case 'send_failed':
      // No count: a dead connection fails the whole week, and the line has to fit.
      if (worst.blame === 'reconnect') return 'Garmin לא מחובר, צריך לחבר מחדש';
      // The sentence itself: nothing went, and a new send can help.
      if (worst.detail === DAYS_NOT_READ_ERROR) return worst.detail;
      if (worst.blame === 'ours') return `תקלה אצל Garmin או אצלנו${many}`;
      return `השליחה נכשלה${many}`;
    case 'unconfirmed':
      return `עוד לא ידוע אם נשלח${many}`;
    case 'not_sent':
      return `לא נשלח לשעון${many}`;
    default:
      return 'לא נשלח לשעון';
  }
}

export function buildPlanWeekStatus(
  roster: DispatchRosterEntry[],
  report: Pick<DispatchReport, 'rows'> | null,
  opts: { weekStart: string; extras?: Map<string, WeekStatusExtras> },
): PlanWeekStatus {
  const rowsBy = new Map<string, DispatchRow[]>();
  for (const r of report?.rows ?? []) {
    const list = rowsBy.get(r.athleteId) ?? [];
    list.push(r);
    rowsBy.set(r.athleteId, list);
  }

  let delivered = 0;
  const undelivered: WeekStatusRow[] = [];
  const noPlan: WeekStatusRow[] = [];

  for (const entry of roster) {
    const rows = rowsBy.get(entry.athleteId) ?? [];
    const failing = rows.filter(r => FIX.has(r.state));
    const extra = opts.extras?.get(entry.athleteId);

    // Unknown plan count: judge only on what was pushed. Pushed and clean is delivered;
    // anything else is left out of every tile rather than guessed.
    if (entry.planWorkouts === null) {
      if (failing.length) {
        undelivered.push({ athleteId: entry.athleteId, weekStart: opts.weekStart, name: entry.name, kind: 'undelivered', reason: undeliveredReason(entry, failing), canResend: entry.hasGarmin });
      } else if (rows.length) delivered += 1;
      continue;
    }

    if (entry.planWorkouts === 0 && rows.length === 0) {
      // Their plan is written outside the system: named below, and not a week somebody has to write.
      if (entry.monitorOnly) continue;
      const isNew = !!extra?.academyJoinedOn && daysBetween(extra.academyJoinedOn, opts.weekStart) <= NEW_DAYS;
      noPlan.push({
        athleteId: entry.athleteId,
        weekStart: opts.weekStart,
        name: entry.name,
        kind: 'no_plan',
        reason: entry.weekNotGiven ? 'יש שבוע שמור שעוד לא פורסם' : extra?.hasBand === false
          ? 'עוד אין רמה ועוד אין תוכנית'
          : isNew ? 'חדש באקדמיה, עוד אין תוכנית' : 'עוד אין תוכנית לשבוע הזה',
        canResend: false,
      });
      continue;
    }

    // A week of rest rows only: they have a plan, and a send has nothing to write. Not undelivered (a resend could
    // never clear it) and not delivered either, so it is left out of the tiles. Only when the count says 0: a
    // count that did not arrive is a saved week that never went, as before.
    if (rows.length === 0 && entry.planWorkouts > 0 && entry.sendableWorkouts === 0) continue;

    if (failing.length || rows.length === 0) {
      undelivered.push({
        athleteId: entry.athleteId,
        weekStart: opts.weekStart,
        name: entry.name,
        kind: 'undelivered',
        reason: undeliveredReason(entry, failing),
        canResend: entry.hasGarmin,
      });
      continue;
    }
    delivered += 1;
  }

  const byName = (a: WeekStatusRow, b: WeekStatusRow) => a.name.localeCompare(b.name);
  const monitorOnly = roster.filter(r => r.monitorOnly).map(r => r.name).sort((a, b) => a.localeCompare(b));
  return {
    total: roster.length,
    delivered,
    undelivered: undelivered.length,
    noPlan: noPlan.length,
    needs: [...undelivered.sort(byName), ...noPlan.sort(byName)],
    ...(monitorOnly.length ? { monitorOnly } : {}),
  };
}

/** What the resend answered, in the coach's words. `said`: the answer's own sentence, for a send that had nothing to send. */
export function resendErrorText(code: string | null | undefined, said?: string | null): string {
  switch (code) {
    case 'garmin-not-connected': return 'אין Garmin מחובר';
    case 'no-plan': return 'אין תוכנית לשבוע הזה';
    case 'not-academy': return 'לא באקדמיה';
    case 'Not your trainee': return 'לא המתאמן שלך';
    case RACE_KEEPS_DAY: return said || RACE_KEEPS_DAY_MESSAGE;
    case SEND_RUNNING: return SEND_RUNNING_MESSAGE;
    case MONITOR_ONLY: return MONITOR_ONLY_MESSAGE;
    case WEEK_NOT_GIVEN: return WEEK_NOT_GIVEN_MESSAGE;
    case WEEK_NOT_READ: return WEEK_NOT_READ_MESSAGE;
    case WEEK_AS_PUBLISHED_UNKNOWN: return WEEK_AS_PUBLISHED_UNKNOWN_MESSAGE;
    default: return 'השליחה נכשלה';
  }
}
