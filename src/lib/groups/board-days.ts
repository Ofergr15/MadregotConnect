import { activityLocalDateStr, addDaysToDateStr } from '@/lib/utils';
import { isRunActivity } from '@/lib/activities/kinds';

/**
 * The club board's per-day, per-pack km (GET /api/groups/leaderboard): stacked day bars for
 * the activity week (MONDAY first, seven entries) and last week's figures for the Monday
 * "new week" line. Pure; the route hands it rows it already read.
 *
 * Who counts is the route's roster (active, approved, no test accounts), opted-out members
 * included — the same members `groupLeaderboards` sums, so a pack's bars add up to its rows.
 * A member with no pack counts in `totalKm` only.
 */
export interface BoardRunRow {
  athlete_id: string;
  activity_type?: string | null;
  distance: number | null;
  start_time: string;
}

export interface BoardLastWeek {
  /** Monday of the previous activity week; `weekEnd` its Sunday. */
  weekStart: string;
  weekEnd: string;
  /** The whole club's km that week, one decimal. */
  totalKm: number;
  /** Pack id → that pack's km that week. Packs with 0 are left out. */
  groupKm: Record<string, number>;
  /** Pack id → seven day totals, Monday first. */
  groupDayKm: Record<string, number[]>;
}

const r1 = (meters: number) => Math.round(meters / 100) / 10;

/** Pack id → seven day totals (km, one decimal), Monday first, for the week from `weekStart`. */
export function groupDayKmFor(rows: BoardRunRow[], groupOf: Map<string, string | null>, weekStart: string): Record<string, number[]> {
  const meters: Record<string, number[]> = {};
  const end = addDaysToDateStr(weekStart, 6);
  for (const r of rows) {
    if (!isRunActivity(r) || !((r.distance ?? 0) > 0)) continue;
    const g = groupOf.get(r.athlete_id);
    if (!g) continue;
    const day = activityLocalDateStr(r.start_time);
    if (day < weekStart || day > end) continue;
    const i = Math.round((Date.parse(`${day}T12:00:00Z`) - Date.parse(`${weekStart}T12:00:00Z`)) / 86_400_000);
    if (i < 0 || i > 6) continue;
    (meters[g] ||= [0, 0, 0, 0, 0, 0, 0])[i] += r.distance ?? 0;
  }
  const out: Record<string, number[]> = {};
  for (const [g, days] of Object.entries(meters)) out[g] = days.map(r1);
  return out;
}

/** Last activity week, for the Monday line: club total, per pack, and per pack per day. */
export function lastWeekFor(rows: BoardRunRow[], groupOf: Map<string, string | null>, thisWeekStart: string): BoardLastWeek {
  const weekStart = addDaysToDateStr(thisWeekStart, -7);
  const weekEnd = addDaysToDateStr(thisWeekStart, -1);
  let total = 0;
  const perGroup: Record<string, number> = {};
  for (const r of rows) {
    if (!isRunActivity(r) || !((r.distance ?? 0) > 0) || !groupOf.has(r.athlete_id)) continue;
    const day = activityLocalDateStr(r.start_time);
    if (day < weekStart || day > weekEnd) continue;
    total += r.distance ?? 0;
    const g = groupOf.get(r.athlete_id);
    if (g) perGroup[g] = (perGroup[g] ?? 0) + (r.distance ?? 0);
  }
  const groupKm: Record<string, number> = {};
  for (const [g, m] of Object.entries(perGroup)) groupKm[g] = r1(m);
  return { weekStart, weekEnd, totalKm: r1(total), groupKm, groupDayKm: groupDayKmFor(rows, groupOf, weekStart) };
}

/** The empty last week (no members, or a test-account caller). */
export function emptyLastWeek(thisWeekStart: string): BoardLastWeek {
  return { weekStart: addDaysToDateStr(thisWeekStart, -7), weekEnd: addDaysToDateStr(thisWeekStart, -1), totalKm: 0, groupKm: {}, groupDayKm: {} };
}
