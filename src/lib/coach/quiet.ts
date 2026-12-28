import type { createServerClient } from '@/lib/supabase/server';
import { activityLocalDateStr, addDaysToDateStr, israelToday, resolveGroup } from '@/lib/utils';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { backOn, normalizeAvailability } from '@/lib/coach/attention';
import { isRosterMember, readAthletes } from '@/lib/coach/roster-server';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';

type Db = ReturnType<typeof createServerClient>;

/**
 * "שקטים N+ ימים" (management › packs, native round 16 screen 7) — computed HERE, once, so
 * every screen that asks gets the same list (owner, 01.12: one source; the device used to
 * derive it from the roster's `lastRun`).
 *
 * The rule, unchanged from the device's: an ACTIVE roster member (the roster's own
 * membership — status 'active', not refused) whose last activity is `days` or more days
 * before today in Israel, or who never logged one. Injured / paused runners are out on
 * purpose and are never quiet, and whoever came back from it is quiet only `days` days after they came back (`backOn`):
 * the days they were out are not silence. `lastRun` / `daysSince` stay the last run's own. "Last activity" is the last RUN (owner, 01.12): a strength
 * session — or any other non-run row — does not reset "quiet"; only a run does. The filter is
 * the shared `RUNS_ONLY_OR` (lib/activities/kinds), so legacy NULL-typed rows still count.
 *
 * Unlike the roster (a 4–6 week window), the last date here is the real one: a runner gone
 * since the summer reads "120 days", not "never".
 */
export const QUIET_DEFAULT_DAYS = 3;
export const QUIET_MAX_DAYS = 60;

export interface QuietRunner {
  id: string;
  name: string;
  /** Pack 1–3; null = no club pack (academy-only / not assigned). */
  squad: number | null;
  /** Local date (YYYY-MM-DD) of the last run (strength excluded) on or before today; null = never. */
  lastRun: string | null;
  /** Only with `runDay: true` (`week=plan`): the latest day with a run that has distance and time (the km rule,
   *  isKmRun). `lastRun` already leaves rides out, but takes a run row with no distance or time. There is no limit
   *  back in time: null = no such run in the runner's whole history. It never decides who is quiet. */
  lastRunDay?: string | null;
  /** Whole days from `lastRun` to today; null = never. */
  daysSince: number | null;
}

export interface QuietPayload {
  today: string;
  days: number;
  /** false = migration 186 not applied: nobody can be marked injured / paused. */
  availabilityAvailable: boolean;
  /** Never ran first, then the longest quiet, then by name (Hebrew collation). */
  quiet: QuietRunner[];
  /** Only with `away: true`: the same for whoever is injured or on a break. Not for a screen as it is: who may know of an injury is asked first. */
  away?: QuietRunner[];
}

export function daysBetween(from: string, to: string): number {
  const a = Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10));
  const b = Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/** Pure: the ordered quiet list from the members and their last dates. */
export function quietList(
  members: Array<{ id: string; name: string; squad: number | null; active: boolean; lastRun: string | null; back?: string | null }>,
  today: string,
  days: number,
): QuietRunner[] {
  return members
    .filter((m) => m.active && !(m.back && daysBetween(m.back, today) < days))
    .map((m) => ({ id: m.id, name: m.name, squad: m.squad, lastRun: m.lastRun, daysSince: m.lastRun ? daysBetween(m.lastRun, today) : null }))
    .filter((r) => r.daysSince == null || r.daysSince >= days)
    .sort((a, b) => {
      if (a.daysSince == null && b.daysSince != null) return -1;
      if (a.daysSince != null && b.daysSince == null) return 1;
      if (a.daysSince != null && b.daysSince != null && a.daysSince !== b.daysSince) return b.daysSince - a.daysSince;
      return a.name.localeCompare(b.name, 'he');
    });
}

/** Per-athlete latest-activity lookups run this many at a time. */
const LOOKUP_BATCH = 10;

/** The day of somebody's newest run on or before today; null = none on record. Throws when it was not read. */
export async function newestRunDay(db: Db, athleteId: string, today: string): Promise<string | null> {
  const { data, error } = await db
    .from('athlete_activities')
    .select('start_time')
    .or(RUNS_ONLY_OR)
    .eq('athlete_id', athleteId)
    .lte('start_time', `${today}T23:59:59Z`)
    .order('start_time', { ascending: false })
    .limit(1);
  if (error) throw error;
  const st = (data as Array<{ start_time: string }> | null)?.[0]?.start_time;
  return st ? activityLocalDateStr(st) : null;
}

export async function computeQuiet(db: Db, opts: { days?: number; now?: Date; runDay?: boolean; away?: boolean } = {}): Promise<QuietPayload> {
  const days = opts.days ?? QUIET_DEFAULT_DAYS;
  const today = israelToday(opts.now);
  const [{ rows, availability: availabilityAvailable }, groupsRes] = await Promise.all([
    readAthletes(db, today),
    db.from('groups').select('id, name'),
  ]);
  const groupNames = new Map<string, string>(((groupsRes.data || []) as Array<{ id: string; name: string }>).map((g) => [g.id, g.name]));
  const members = rows.filter(isRosterMember).map((a) => {
    const groupName = a.groups?.name ?? (a.group_id ? groupNames.get(a.group_id) : null) ?? null;
    const rg = groupName ? resolveGroup(groupName) : null;
    return {
      id: a.id,
      name: a.name || '',
      squad: rg && rg.index >= 0 ? rg.index + 1 : null,
      active: (availabilityAvailable ? normalizeAvailability(a.availability) : 'active') === 'active',
      lastRun: null as string | null,
      back: availabilityAvailable ? backOn(a) : null,
    };
  });
  const active = opts.away ? members : members.filter((m) => m.active);
  if (!active.length) return { today, days, availabilityAvailable, quiet: [], ...(opts.away ? { away: [] } : {}) };

  // 1) Who logged anything in the last `days - 1` days up to today: not quiet. One small,
  //    paginated read over the club (the window is days, not weeks).
  const since = addDaysToDateStr(today, -(days - 1));
  const recent = await fetchAllRows<{ athlete_id: string; start_time: string }>((a, b) => db
    .from('athlete_activities')
    .select('athlete_id, start_time')
    .or(RUNS_ONLY_OR)
    .in('athlete_id', active.map((m) => m.id))
    .gte('start_time', `${since}T00:00:00Z`)
    .lte('start_time', `${today}T23:59:59Z`)
    .order('start_time', { ascending: false })
    .range(a, b));
  const latest = new Map<string, string>();
  for (const r of recent) {
    const d = activityLocalDateStr(r.start_time);
    if (d > today || d < since) continue;
    if (!latest.has(r.athlete_id) || d > latest.get(r.athlete_id)!) latest.set(r.athlete_id, d);
  }

  // 2) The rest are quiet; each one's real last date, newest row on or before today.
  const candidates = active.filter((m) => !latest.has(m.id));
  for (let i = 0; i < candidates.length; i += LOOKUP_BATCH) {
    await Promise.all(candidates.slice(i, i + LOOKUP_BATCH).map(async (m) => {
      const day = await newestRunDay(db, m.id, today);
      if (day) latest.set(m.id, day);
    }));
  }
  for (const m of members) m.lastRun = latest.get(m.id) ?? null;
  const quiet = quietList(members, today, days);
  const away = opts.away ? { away: quietList(members.filter((m) => !m.active).map((m) => ({ ...m, active: true, back: null })), today, days) } : {};
  if (!opts.runDay) return { today, days, availabilityAvailable, quiet, ...away };

  // Asked for: each quiet runner's newest run with distance and time, over their whole history.
  const runDay = new Map<string, string>();
  for (let i = 0; i < quiet.length; i += LOOKUP_BATCH) {
    await Promise.all(quiet.slice(i, i + LOOKUP_BATCH).map(async (q) => {
      const { data, error } = await db
        .from('athlete_activities')
        .select('start_time')
        .or(RUNS_ONLY_OR)
        .eq('athlete_id', q.id)
        .gt('distance', 0)
        .gt('duration', 0)
        .lte('start_time', `${today}T23:59:59Z`)
        .order('start_time', { ascending: false })
        .limit(1);
      if (error) throw error;
      const st = (data as Array<{ start_time: string }> | null)?.[0]?.start_time;
      if (st) runDay.set(q.id, activityLocalDateStr(st));
    }));
  }
  return { today, days, availabilityAvailable, ...away, quiet: quiet.map((q) => ({ ...q, lastRunDay: runDay.get(q.id) ?? null })) };
}
