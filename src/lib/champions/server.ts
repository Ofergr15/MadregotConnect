import type { SupabaseClient } from '@supabase/supabase-js';
import { COACH_ID } from '@/lib/constants';
import { distanceOf, externalRunnerId, packNumber, relevantSuggestions, type ChampDistance, type ResultRow } from './table';
import { activityLocalDateStr, addDaysToDateStr, israelToday } from '@/lib/utils';
import { fetchAllRows, PAGE_SIZE } from '@/lib/supabase/paginate';
import { RUNS_ONLY_OR } from '@/lib/activities/kinds';

// The DB half of אלופי המדרגות: approved official results (race_results, 163), and the
// watch's race-day runs that could become one (race_matches) for staff to confirm.

type Db = SupabaseClient;
export const isMissing163 = (e: { code?: string; message?: string } | null | undefined) =>
  !!e && (e.code === '42P01' || e.code === 'PGRST205' || /race_results/.test(e.message || ''));

interface Person { id: string; name: string | null; avatar_url: string | null; gender: string | null; group_id: string | null }

/** `onFailed`: the athletes were not read. The answer is then empty, which is not the same as nobody. */
async function people(db: Db, ids: string[], onFailed?: () => void): Promise<Map<string, Person & { pack: number | null }>> {
  const out = new Map<string, Person & { pack: number | null }>();
  if (!ids.length) return out;
  const [{ data: a, error }, { data: g }] = await Promise.all([
    db.from('athletes').select('id, name, avatar_url, gender, group_id').in('id', ids),
    db.from('groups').select('id, name'),
  ]);
  if (error) onFailed?.();
  const packs = new Map(((g || []) as { id: string; name: string }[]).map((x) => [x.id, packNumber(x.name)]));
  for (const p of (a || []) as Person[]) out.set(p.id, { ...p, pack: p.group_id ? packs.get(p.group_id) ?? null : null });
  return out;
}

export { externalRunnerId, isExternalRunnerId } from './table';

/** `meta`: what the approval rule asks about a result and no answer carries. */
export interface ChampionsRead { ready: boolean; rows: ResultRow[]; meta?: Map<string, { activityId: string | null; createdAt: string | null; createdBy: string | null }>; /** False: people are missing from `rows` because they were not read. */ whole?: boolean; /** True: the database gave a full page, so there may be more. */ cut?: boolean }

/** Every approved result, with the person. `ready:false` before 163 is pasted. `all`: page by page, past the 1,000 rows one read gives. */
export async function readResults(db: Db, o: { all?: boolean } = {}): Promise<ChampionsRead> {
  const { data, error } = o.all
    ? await fetchAllRows<unknown>((from, to) => db.from('race_results').select('*').is('deleted_at', null).order('id').range(from, to)).then((rows) => ({ data: rows, error: null }))
    : await db.from('race_results').select('*').is('deleted_at', null).limit(5000);
  if (error) {
    if (isMissing163(error)) return { ready: false, rows: [] };
    throw error;
  }
  const raw = (data || []) as Array<{ id: string; athlete_id: string | null; runner_name?: string | null; runner_gender?: string | null; distance: ChampDistance; seconds: number; race_name: string | null; race_date: string; activity_id?: string | null; created_at?: string | null; created_by?: string | null }>;
  let whole = true;
  const who = await people(db, [...new Set(raw.flatMap((r) => (r.athlete_id ? [r.athlete_id] : [])))], () => { whole = false; });
  return {
    ready: true,
    whole,
    cut: !o.all && raw.length >= PAGE_SIZE,
    meta: new Map(raw.map((r) => [r.id, { activityId: r.activity_id ?? null, createdAt: r.created_at ?? null, createdBy: r.created_by ?? null }])),
    rows: raw.flatMap((r) => {
      // A club runner who isn't in the app (408): named, no profile, one identity per name.
      if (!r.athlete_id) {
        const name = (r.runner_name || '').trim();
        if (!name) return [];
        return [{ id: r.id, athleteId: externalRunnerId(name), name, avatarUrl: null, gender: r.runner_gender ?? null, pack: null, external: true, distance: r.distance, seconds: r.seconds, raceName: r.race_name, raceDate: r.race_date }];
      }
      const p = who.get(r.athlete_id);
      if (!p) return [];
      return [{ id: r.id, athleteId: r.athlete_id, name: p.name || '', avatarUrl: p.avatar_url, gender: p.gender, pack: p.pack, distance: r.distance, seconds: r.seconds, raceName: r.race_name, raceDate: r.race_date }];
    }),
  };
}

export interface Suggestion { activityId: string; athleteId: string; name: string; avatarUrl: string | null; distance: ChampDistance; watchSeconds: number; raceName: string | null; raceDate: string; gender?: string | null; location?: string | null }

/** Race-day runs at a race distance, not yet a result — newest first. */
export async function readSuggestions(db: Db, taken: Set<string>): Promise<Suggestion[]> {
  // The calendar's runs and the results are read beside the matches, not after them.
  const derivedRead = recentRaceDayRuns(db).catch(() => []);
  const resultsRead = readResults(db);
  resultsRead.catch(() => {});
  const { data } = await db.from('race_matches')
    .select('activity_id, athlete_id, evidence, athlete_activities(distance, duration, start_time), events(name, location)')
    .eq('is_race', true).order('created_at', { ascending: false }).limit(300);
  const matched = (data || []) as unknown as MatchRow[];
  // race_matches is filled lazily — only when someone opens that runner's race history
  // (GET /api/athletes/races). Valencia '26: 21 club marathons on 2026-12-06, 2 matched, so
  // 19 never reached staff and the champions card had no marathon at all. Race-day runs are
  // therefore also read straight off the calendar for recent races.
  const rows = mergeMatches(matched, await derivedRead);
  const fit = rows.flatMap((r) => {
    const a = r.athlete_activities;
    const d = distanceOf(a?.distance);
    if (!a || !d || !a.duration || taken.has(r.activity_id)) return [];
    return [{ r, a, d }];
  });
  const who = await people(db, [...new Set(fit.map((x) => x.r.athlete_id))]);
  const { data: active } = await db.from('athletes').select('id').eq('coach_id', COACH_ID).neq('status', 'removed').in('id', [...who.keys()]);
  const ok = new Set(((active || []) as { id: string }[]).map((x) => x.id));
  const all = fit.filter((x) => ok.has(x.r.athlete_id)).map(({ r, a, d }) => ({
    activityId: r.activity_id, athleteId: r.athlete_id, name: who.get(r.athlete_id)?.name || '', avatarUrl: who.get(r.athlete_id)?.avatar_url ?? null,
    distance: d, watchSeconds: Math.round(a.duration!), raceName: r.events?.name ?? r.evidence?.eventName ?? null,
    // start_time is the athlete's wall clock in UTC parts; converting it to Israel time
    // again moved a late race onto the next day.
    raceDate: activityLocalDateStr(a.start_time),
    gender: who.get(r.athlete_id)?.gender ?? null,
    location: r.events?.location ?? null,
  }));
  // Only what is worth an approval (Ofer 10-20): a runner's fastest per distance, and
  // only when it enters a top 10 (table.ts relevantSuggestions). Here, so the admin's
  // list, the pending count and the 20:00 push all count the same thing.
  const { rows: results } = await resultsRead;
  return relevantSuggestions(results, all, israelToday());
}

type MatchRow = { activity_id: string; athlete_id: string; evidence: { eventName?: string } | null; athlete_activities: { distance: number | null; duration: number | null; start_time: string } | null; events: { name: string; location: string | null } | null };

/** How far back a race's day still yields suggestions without a race_matches row. */
export const RACE_DAY_LOOKBACK_DAYS = 60;

/**
 * PURE: runs that fall on the local calendar day of a race event, shaped like race_matches rows.
 * `notRace` = activities a person marked "not a race" (manual is_race=false) — never suggested.
 */
export function raceDayMatches(
  events: Array<{ id: string; name: string; date: string; location: string | null }>,
  runs: Array<{ id: string; athlete_id: string; distance: number | null; duration: number | null; start_time: string }>,
  notRace: Set<string>,
): MatchRow[] {
  const byDate = new Map(events.map((e) => [e.date, e]));
  return runs.flatMap((a) => {
    const ev = byDate.get(activityLocalDateStr(a.start_time));
    if (!ev || notRace.has(a.id)) return [];
    return [{ activity_id: a.id, athlete_id: a.athlete_id, evidence: { eventName: ev.name }, athlete_activities: { distance: a.distance, duration: a.duration, start_time: a.start_time }, events: { name: ev.name, location: ev.location } }];
  });
}

/** race_matches rows first (they carry manual tags), then calendar-derived ones for activities not already there. */
export function mergeMatches(matched: MatchRow[], derived: MatchRow[]): MatchRow[] {
  const seen = new Set(matched.map((m) => m.activity_id));
  return [...matched, ...derived.filter((d) => !seen.has(d.activity_id))];
}

async function recentRaceDayRuns(db: Db): Promise<MatchRow[]> {
  const today = israelToday();
  const from = addDaysToDateStr(today, -RACE_DAY_LOOKBACK_DAYS);
  const { data: evs, error } = await db.from('events').select('id, name, date, location').eq('kind', 'race').gte('date', from).lte('date', today);
  if (error || !evs?.length) return [];
  const events = evs as Array<{ id: string; name: string; date: string; location: string | null }>;
  const dates = events.map((e) => e.date).sort();
  // start_time is wall-clock-as-UTC, so a day either side covers the local date.
  const lo = addDaysToDateStr(dates[0], -1), hi = addDaysToDateStr(dates[dates.length - 1], 2);
  const offRead = Promise.resolve(db.from('race_matches').select('activity_id').eq('is_race', false));
  offRead.catch(() => {});
  const runs = await fetchAllRows<{ id: string; athlete_id: string; distance: number | null; duration: number | null; start_time: string }>((f, t) =>
    db.from('athlete_activities').select('id, athlete_id, distance, duration, start_time').or(RUNS_ONLY_OR)
      .gte('start_time', lo).lt('start_time', hi).gte('distance', 4800).order('id').range(f, t));
  const { data: off } = await offRead;
  return raceDayMatches(events, runs, new Set(((off || []) as { activity_id: string }[]).map((r) => r.activity_id)));
}
