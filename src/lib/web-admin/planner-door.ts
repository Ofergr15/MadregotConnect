import { ADMIN_BASE } from '@/components/web-admin/nav';
import { planWeekStartOf, shiftWeekStart } from '@/lib/utils';

// Question 86: the panel's week table in place of the website's old planner (switch `web_plan_table`, off). One door and not a
// changed link in every menu: the old address itself opens the table, so a menu, a search result, an old message and a bookmark
// all lead there. Neither page counts weeks like the other: the old one from this week (?week=1), the table by its Sunday.

export const OLD_PLANNER = '/dashboard/plan/new';
/** `?old=1`: the old page, asked for from the table. It stays for what only it has. */
const STAY = 'old';
/** The table is made for a computer. On a narrow screen the old page stays. */
export const WIDE = '(min-width: 1024px)';

type Features = Record<string, boolean>;

/** The table is this person's in place of the old page. */
export const hasTable = (f: Features) => f.web_plan_table === true && f.web_admin === true;
/** The old page is closed to this person (`web_old_planner_closed`): never before the table is theirs. */
export const oldPlannerClosed = (f: Features) => hasTable(f) && f.web_old_planner_closed === true;

/** Where the old address leads while the switch is on; null = the old page was asked for, and is open. `search` as in location.search. */
export function tableFor(search: string, now: Date = new Date(), closed = false): string | null {
  const q = new URLSearchParams(search);
  if (!closed && q.get(STAY) === '1') return null;
  const asked = q.get('week');
  // Without a number the old page opens this week, and on a Saturday the next one.
  const offset = asked && /^-?\d{1,3}$/.test(asked) ? Number(asked) : now.getDay() === 6 ? 1 : 0;
  return `${ADMIN_BASE}/workouts?week=${shiftWeekStart(planWeekStartOf(now), offset)}`;
}

/** The same week in the old page. */
export function oldPlannerFor(week: string, now: Date = new Date()): string {
  const offset = Math.round((Date.parse(week) - Date.parse(planWeekStartOf(now))) / (7 * 86_400_000));
  return `${OLD_PLANNER}?week=${offset}&${STAY}=1`;
}

/** What the table does not do. `complex`: a workout that it shows and can not edit. */
export type PlannerGap = 'boards' | 'complex' | 'important' | 'matches';

/** The app builds the club's week for this person. */
export const appBuilds = (f: Features) => f.native_mgmt_plan_builder === true;

/**
 * Where each of them is done today. In the app only what is switched on there for this person: its rows are drawn by these keys
 * (PlanClipboards, PlanMatchReview, PlanImportant and PlanStepCard in Features/PlanBuilder). The "important" mark exists only with its own switch, in both.
 */
export function plannerGaps(f: Features, hasComplex: boolean): { app: PlannerGap[]; old: PlannerGap[] } {
  const inApp: Array<[PlannerGap, boolean]> = [
    ['boards', f.native_mgmt_clipboards === true],
    ...(hasComplex ? [['complex', f.native_plan_step_card === true] as [PlannerGap, boolean]] : []),
    ...(f.important_workout_mark === true ? [['important', true] as [PlannerGap, boolean]] : []),
    ['matches', f.native_mgmt_match_review === true],
  ];
  const app = inApp.filter(([, there]) => there && appBuilds(f)).map(([gap]) => gap);
  return { app, old: inApp.map(([gap]) => gap).filter((gap) => !app.includes(gap)) };
}
