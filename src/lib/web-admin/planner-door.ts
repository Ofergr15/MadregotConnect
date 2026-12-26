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

/** Where the old address leads while the switch is on; null = the old page was asked for. `search` as in location.search. */
export function tableFor(search: string, now: Date = new Date()): string | null {
  const q = new URLSearchParams(search);
  if (q.get(STAY) === '1') return null;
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
