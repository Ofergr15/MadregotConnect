// The weekly series behind the academy home's chart: how many trainees there were
// at the end of each plan week (and how many of them joined that week), how much
// of the plan they did, and how far they ran. Pure: the route reads, this counts.
//
// "Trainees in week W" counts today's academy members whose academy_joined_on is
// on or before the end of W. Someone who left the academy is not in today's list,
// so the series shows joining, not leaving; a member with no join date (before
// migration 077 stamped one) counts from the start.

export interface TrendWeek {
  /** The plan week's Sunday, YYYY-MM-DD. */
  weekStart: string;
  trainees: number;
  joined: number;
  km: number;
  runs: number;
  /** Done ÷ planned for that week, null when nothing was planned. */
  completionRate: number | null;
  /** The two numbers `completionRate` is made of; only when asked for (`counts`), absent when the week could not be read. */
  planned?: number;
  completed?: number;
  /** That week's plans or runs could not be read, so `completionRate` is not known. */
  completionMissing?: true;
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** The `count` plan weeks ending with `lastWeekStart`, oldest first. */
export function trendWeeks(lastWeekStart: string, count: number): string[] {
  return Array.from({ length: count }, (_, i) => addDays(lastWeekStart, -7 * (count - 1 - i)));
}

export function buildTrend({
  weeks,
  members,
  runs,
  adherence,
  counts = false,
}: {
  weeks: string[];
  members: Array<{ joinedOn: string | null }>;
  /** One per run: the plan week it falls in, and its distance in metres. */
  runs: Array<{ weekStart: string; meters: number }>;
  /** Per plan week: summed planned and completed workouts; null = could not be read. */
  adherence: Map<string, { planned: number; completed: number } | null>;
  /** Also give `planned` and `completed` themselves. */
  counts?: boolean;
}): TrendWeek[] {
  return weeks.map((weekStart) => {
    const end = addDays(weekStart, 6);
    const inWeek = runs.filter((r) => r.weekStart === weekStart);
    const a = adherence.get(weekStart);
    return {
      weekStart,
      trainees: members.filter((m) => !m.joinedOn || m.joinedOn <= end).length,
      joined: members.filter((m) => !!m.joinedOn && m.joinedOn >= weekStart && m.joinedOn <= end).length,
      km: Math.round(inWeek.reduce((s, r) => s + r.meters, 0) / 1000),
      runs: inWeek.length,
      completionRate: a && a.planned > 0 ? Math.min(1, a.completed / a.planned) : null,
      ...(a === null ? { completionMissing: true as const } : {}),
      ...(a && counts ? { planned: a.planned, completed: Math.min(a.completed, a.planned) } : {}),
    };
  });
}

/** Today's members by the end of each of the last `count` months, the month of `today` last, counted as `trainees` above. */
export function traineesByMonth(today: string, members: Array<{ joinedOn: string | null }>, count = 6): Array<{ month: string; trainees: number }> {
  const [y, m] = today.split('-').map(Number);
  return Array.from({ length: count }, (_, i) => {
    const at = y * 12 + (m - 1) - (count - 1 - i);
    const month = `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`;
    return { month, trainees: members.filter((x) => !x.joinedOn || x.joinedOn.slice(0, 7) <= month).length };
  });
}
