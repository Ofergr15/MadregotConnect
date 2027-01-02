/**
 * The club's km of one week or one month, for מועדון › מספרים (GET /api/club/numbers).
 *
 * The owner's rule for every breakdown (1.1.2027): first בוגרת (the packs) against the academy, and inside the
 * academy each track. An academy member counts in the academy only, also when they have a pack.
 *
 * All the arithmetic is here, so the app only draws. What is shown beside each other adds up: a group is the sum of its
 * rounded columns, the total is the sum of the groups and of the runners with no pack. Only the podium names anybody, the
 * three the club board puts first: `mine` carries the km of the viewer's own pack or track as bare numbers.
 */
import { addDaysToDateStr, weekStartOn, type WeekStartDay } from '@/lib/utils';
import { km1, kmWhole } from '@/lib/activities/period-totals';

export type Period = 'week' | 'month';
export type GroupKey = 'club' | 'academy';
export type ColumnKey = 'pack1' | 'pack2' | 'pack3' | 'pack4' | 'teams' | 'online';

/** The fourth pack is a column of the answer only when somebody is in it. */
export const COLUMNS: Record<GroupKey, readonly ColumnKey[]> = { club: ['pack1', 'pack2', 'pack3', 'pack4'], academy: ['teams', 'online'] };
/** How many months before this one can be opened. */
export const MONTHS_BACK = 12;

export interface PeriodRange {
  period: Period;
  /** First and last day, YYYY-MM-DD, both inside. */
  from: string;
  to: string;
  /** The same stretch of the period before it, up to the same day. Null for a month that is over. */
  before: { from: string; to: string } | null;
  older: string | null;
  newer: string | null;
}

export function shiftMonth(month: string, by: number): string {
  const n = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}`;
}
const monthEnd = (month: string) => addDaysToDateStr(`${shiftMonth(month, 1)}-01`, -1);

export function weekRange(today: string, startDay: WeekStartDay): PeriodRange {
  const from = weekStartOn(new Date(`${today}T12:00:00`), startDay);
  return {
    period: 'week', from, to: addDaysToDateStr(from, 6),
    before: { from: addDaysToDateStr(from, -7), to: addDaysToDateStr(today, -7) },
    older: null, newer: null,
  };
}

/** Null when the month can't be opened: not a month, in the future, or too far back. */
export function monthRange(today: string, asked?: string | null): PeriodRange | null {
  const now = today.slice(0, 7);
  const month = asked || now;
  const oldest = shiftMonth(now, -MONTHS_BACK);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || month > now || month < oldest) return null;
  const last = shiftMonth(month, -1);
  const sameDay = `${last}-${today.slice(8, 10)}`;
  return {
    period: 'month', from: `${month}-01`, to: monthEnd(month),
    // The 31st against a month of 30 days: that month's last day.
    before: month === now ? { from: `${last}-01`, to: sameDay < monthEnd(last) ? sameDay : monthEnd(last) } : null,
    older: month > oldest ? last : null,
    newer: month < now ? shiftMonth(month, 1) : null,
  };
}

/** Where a runner counts. `packIndex` is resolveGroup's: 0 to 3, or -1 for none. Null = no pack. */
export function columnOf(a: { academy: boolean; online: boolean; packIndex: number }): ColumnKey | null {
  if (a.academy) return a.online ? 'online' : 'teams';
  return a.packIndex >= 0 && a.packIndex < COLUMNS.club.length ? COLUMNS.club[a.packIndex] : null;
}

export interface BoardMember {
  id: string;
  column: ColumnKey | null;
  /** Left the boards: no bar for anybody but themself, and never on the podium. */
  optedOut: boolean;
  name?: string | null;
  avatarUrl?: string | null;
}
/** One run that counts, `day` being its own wall-clock date. */
export interface BoardRun { athleteId: string; day: string; meters: number }

export interface Board {
  from: string;
  to: string;
  totalKm: number;
  /** This period minus the one before it, both up to the same day. Null when there is nothing to compare with. */
  compareKm: number | null;
  /** Km of members with no pack: in the total, in no column. */
  unplacedKm: number;
  groups: Array<{ key: GroupKey; members: number; km: number; columns: Array<{ key: ColumnKey; km: number }> }>;
  days: Array<{ date: string; km: number; club: number; academy: number; columns: Record<Exclude<ColumnKey, 'pack4'>, number> & { pack4?: number } }>;
  busiestDay: string | null;
}

export interface BoardBase { board: Board; members: Array<BoardMember & { km: number }> }

const groupOfColumn = (c: ColumnKey | null): GroupKey | 'none' => (c === null ? 'none' : COLUMNS.club.includes(c) ? 'club' : 'academy');

export function buildBoard(range: PeriodRange, members: BoardMember[], runs: BoardRun[]): BoardBase {
  const byId = new Map(members.map((m) => [m.id, m]));
  const mine = new Map<string, number>();
  const columns = new Map<ColumnKey | null, number>();
  const days = new Map<string, Map<ColumnKey | null, number>>();
  for (let d = range.from; d <= range.to; d = addDaysToDateStr(d, 1)) days.set(d, new Map());
  let before = 0;
  const add = <K>(map: Map<K, number>, k: K, m: number) => map.set(k, (map.get(k) ?? 0) + m);

  for (const run of runs) {
    const member = byId.get(run.athleteId);
    if (!member) continue;
    const day = days.get(run.day);
    if (day) {
      add(mine, member.id, run.meters);
      add(columns, member.column, run.meters);
      add(day, member.column, run.meters);
    } else if (range.before && run.day >= range.before.from && run.day <= range.before.to) before += run.meters;
  }

  const fourth = members.some((m) => m.column === 'pack4');
  const columnsOf = (key: GroupKey) => COLUMNS[key].filter((c) => fourth || c !== 'pack4');
  const groups = (Object.keys(COLUMNS) as GroupKey[]).map((key) => {
    const cols = columnsOf(key).map((c) => ({ key: c, km: kmWhole(columns.get(c) ?? 0) }));
    return { key, members: members.filter((m) => groupOfColumn(m.column) === key).length, km: cols.reduce((s, c) => s + c.km, 0), columns: cols };
  });
  const unplacedKm = kmWhole(columns.get(null) ?? 0);
  const totalKm = groups.reduce((s, g) => s + g.km, 0) + unplacedKm;
  const shown = [...days].map(([date, d]) => {
    const cols = Object.fromEntries((Object.keys(COLUMNS) as GroupKey[]).flatMap(columnsOf).map((c) => [c, kmWhole(d.get(c) ?? 0)])) as Board['days'][number]['columns'];
    const sum = (g: GroupKey) => columnsOf(g).reduce((s, c) => s + (cols[c] ?? 0), 0);
    return { date, club: sum('club'), academy: sum('academy'), columns: cols, km: sum('club') + sum('academy') + kmWhole(d.get(null) ?? 0) };
  });
  const top = shown.reduce((best, d) => (d.km > best.km ? d : best), { date: '', km: 0 });

  return {
    board: {
      from: range.from, to: range.to, totalKm, unplacedKm, groups, days: shown,
      compareKm: range.before && before > 0 ? totalKm - kmWhole(before) : null,
      busiestDay: top.date || null,
    },
    members: members.map((m) => ({ ...m, km: km1(mine.get(m.id) ?? 0) })),
  };
}

export interface MyPlace {
  group: GroupKey;
  column: ColumnKey;
  km: number;
  /** Null until the viewer has run in this period. */
  rank: number | null;
  of: number;
  /** Km to the nearest place above, null in first place and before the first run. */
  gapKm: number | null;
  /** The whole pack or track, first place first, no names. */
  bars: Array<{ km: number; mine: boolean }>;
}

/** The viewer inside their own pack or track. Null for somebody who is in neither. */
export function placeOf(base: BoardBase, viewerId: string | null | undefined): MyPlace | null {
  const me = base.members.find((m) => m.id === viewerId);
  if (!me || me.column === null) return null;
  const cohort = base.members.filter((m) => m.column === me.column && (!m.optedOut || m.id === me.id));
  const above = cohort.filter((m) => m.km > me.km).map((m) => m.km);
  const ran = me.km > 0;
  return {
    group: groupOfColumn(me.column) as GroupKey, column: me.column, km: me.km,
    rank: ran ? above.length + 1 : null,
    of: cohort.length,
    gapKm: ran && above.length ? km1((Math.min(...above) - me.km) * 1000) : null,
    bars: cohort.map((m) => ({ km: m.km, mine: m.id === me.id })).sort((a, b) => b.km - a.km || Number(b.mine) - Number(a.mine)),
  };
}

export interface PodiumPlace { id: string; name: string; avatarUrl: string | null; column: ColumnKey | null; km: number; rank: number; mine: boolean }

/** The three with the most km. Equal km share a place. Whoever left the boards is not there, for themself either, as on the club board. */
export function podiumOf(base: BoardBase, viewerId: string | null | undefined): PodiumPlace[] {
  const ran = base.members.filter((m) => m.km > 0 && !m.optedOut && m.name?.trim());
  return [...ran].sort((a, b) => b.km - a.km || a.id.localeCompare(b.id)).slice(0, 3).map((m) => ({
    id: m.id, name: m.name!.trim(), avatarUrl: m.avatarUrl ?? null, column: m.column, km: m.km,
    rank: ran.filter((o) => o.km > m.km).length + 1, mine: m.id === viewerId,
  }));
}

/** The answer of a caller who may not see the club (App Review's account, a U21 youth). */
export function emptyBoard(range: PeriodRange): Board {
  return buildBoard(range, [], []).board;
}
