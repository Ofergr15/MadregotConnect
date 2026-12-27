import { israelDateAnchor, MONDAY_WEEK, SUNDAY_WEEK, weekStartOn, type WeekStartDay } from '@/lib/utils';

/**
 * Which week a km route counts, chosen by the request: `week=plan` is the club's week, Sunday to
 * Saturday (owner's decision, 23.12.2026). Without it the answer is the Monday activity week,
 * exactly as before, for the app builds already installed and for the website.
 *
 * An answer to `week=plan` says so with `weekStartsOn: "sunday"` at the top level. The app relabels
 * a week only when it sees that echo, so a route must never send it with Monday numbers.
 */
export interface WeekChoice {
  /** The request asked for the Sunday to Saturday week. */
  plan: boolean;
  startDay: WeekStartDay;
  /** Spread into the answer. Empty without `week=plan`: the default answer gains no key. */
  echo: { weekStartsOn?: 'sunday' };
}

export const DEFAULT_WEEK: WeekChoice = { plan: false, startDay: MONDAY_WEEK, echo: {} };
export const PLAN_WEEK: WeekChoice = { plan: true, startDay: SUNDAY_WEEK, echo: { weekStartsOn: 'sunday' } };

export function weekChoiceOf(request: Request): WeekChoice {
  return new URL(request.url).searchParams.get('week') === 'plan' ? PLAN_WEEK : DEFAULT_WEEK;
}

/** The same choice as `weekKind=plan`, for a route whose `week` is a date (coach/roster). */
export function weekKindOf(request: Request): WeekChoice {
  return new URL(request.url).searchParams.get('weekKind') === 'plan' ? PLAN_WEEK : DEFAULT_WEEK;
}

/** The first day of the current week for that choice, on Israel's calendar date (never the server's). */
export function currentWeekStartFor(startDay: WeekStartDay, now: Date = new Date()): string {
  return weekStartOn(israelDateAnchor(now), startDay);
}
