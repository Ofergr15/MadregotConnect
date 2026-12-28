import { nightFeed, type FeedRow } from '@/lib/academy/data-feed';
import { formBand, type FormBandKey } from '@/lib/academy/form-bands';
import { daysBetween, shiftDate, type LoadSource } from '@/lib/academy/load';
import { FATIGUE_DAYS, FITNESS_DAYS, LEARNING_DAYS, dailyLoads, loadStatus, pmcSeries, pmcToday } from '@/lib/academy/pmc';
import { LEFT_OUT_SHARE } from './model';

/**
 * 156c, the third number of "load and sleep": form, with fitness and fatigue behind it. The academy's own calculation
 * (lib/academy/load.ts and pmc.ts), not a second one:
 *
 *   load of a run = 100 × hours × (threshold pace ÷ pace)², summed over its laps. With no test on that day, the heart rate in place of the
 *                   pace: (HR − resting) ÷ (0.89 × max HR − resting). With neither there is NO load, and it is never taken for a zero.
 *   fitness F     = F + (load of the day − F) ÷ 42        fatigue A = A + (load of the day − A) ÷ 7        (0 before the first run)
 *   form          = F − A, as of yesterday, so today's run changes it tomorrow.
 *
 * Source: A. Coggan, "The Science of the Performance Manager" (TrainingPeaks): CTL over 42 days, ATL over 7, TSB = CTL − ATL.
 * An hour at threshold pace is 100. The numbers describe the runs; they say nothing about the body and are no advice.
 *
 * Unlike the academy's load screen, nothing that came from Strava is counted (form-loads.ts), so the two can differ for whoever has
 * such runs. When what is left out would move the number, there is no number.
 */

/** `strava`: too many of the runs came only from Strava. `runs`: too many have neither a test nor a heart rate to go by. */
export type FormWhy = 'strava' | 'runs';
/** What the loads of the last 42 days stand on: pace against a test, heart rate (an estimate), or both. */
export type FormBasis = 'pace' | 'heart_rate' | 'mixed';

export type OwnForm =
  | { status: 'ready'; asOf: string; form: number; fitness: number; fatigue: number; band: FormBandKey; basis: FormBasis }
  | { status: 'learning'; daysKnown: number; daysLeft: number }
  | { status: 'not_enough'; why: FormWhy }
  /** Garmin stopped sending: the history just ends, and every number would drift to "rested". */
  | { status: 'stopped' }
  /** Some runs are still being calculated. */
  | { status: 'computing' }
  /** Something it needs was not read. Never a number made of the rest. */
  | { status: 'unread' };

export interface FormRow { activityId: string; date: string; load: number | null; source: LoadSource; /** How long it was, only to weigh what is left out. Not known = an hour. */ sec?: number }

const isRun = (r: FormRow) => r.source !== 'not_run';

export function buildOwnForm(input: {
  rows: FormRow[];
  /** Runs left out because of Strava (form-loads.ts `leftOut`). */
  stravaOnly: ReadonlySet<string>;
  today: string;
  feed: FeedRow | null;
  /** Runs with no load worked out yet. */
  pending: number;
  now?: number;
}): OwnForm {
  const { stravaOnly, today } = input;
  // Left out, but still a run of theirs: it counts as one with no load.
  const rows = input.rows.map((r) => (isRun(r) && stravaOnly.has(r.activityId) ? { ...r, load: null, source: 'none' as const } : r));
  const tooManyStrava = (days: number) => {
    const of = rows.filter((r) => isRun(r) && r.date < today && r.date >= shiftDate(today, -days));
    return of.filter((r) => stravaOnly.has(r.activityId)).length > of.length * LEFT_OUT_SHARE;
  };
  // By time and by what each day still weighs in the number, over the whole history: the one long run of the week, or the months before
  // Garmin was connected, move it more than their count says.
  const weighsTooMuch = (days: number) => {
    let all = 0, left = 0;
    for (const r of rows) {
      if (!isRun(r) || r.date >= today) continue;
      const weight = (r.sec || 3600) * (1 - 1 / days) ** daysBetween(r.date, today);
      all += weight;
      if (stravaOnly.has(r.activityId)) left += weight;
    }
    return left > all * LEFT_OUT_SHARE;
  };
  if (tooManyStrava(LEARNING_DAYS) || tooManyStrava(7) || weighsTooMuch(FITNESS_DAYS) || weighsTooMuch(FATIGUE_DAYS)) return { status: 'not_enough', why: 'strava' };
  // Garmin alone, and not "any source": Strava's runs are not counted, so they do not fill in for it.
  const garmin = nightFeed(input.feed, input.now);
  if (garmin.kind === 'failed' || garmin.kind === 'stale') return { status: 'stopped' };
  if (input.pending > 0) return { status: 'computing' };

  const status = loadStatus(rows, today);
  if (status.kind === 'learning') return { status: 'learning', daysKnown: status.daysSeen, daysLeft: status.daysLeft };
  if (status.kind !== 'ok') return { status: 'not_enough', why: 'runs' };

  const yesterday = shiftDate(today, -1);
  const priced = rows.filter((r) => r.load != null && r.date <= yesterday);
  const first = priced.map((r) => r.date).sort()[0];
  const recent = priced.filter((r) => daysBetween(r.date, today) <= LEARNING_DAYS);
  // Nothing in six weeks: an old history that fades is not a state of anybody's.
  if (!first || !recent.length) return { status: 'not_enough', why: 'runs' };
  const t = pmcToday(pmcSeries(dailyLoads(rows, first, yesterday)), today);
  const byHeart = recent.filter((r) => r.source === 'hr').length;
  return {
    status: 'ready', asOf: yesterday,
    form: Math.round(t.form), fitness: Math.round(t.fitness), fatigue: Math.round(t.fatigue),
    band: formBand(t.form).key,
    basis: byHeart === 0 ? 'pace' : byHeart === recent.length ? 'heart_rate' : 'mixed',
  };
}
