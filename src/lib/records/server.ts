import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { pendingAthleteIds, seesPending } from '@/lib/auth/pending-athletes';
import { resolveGroup } from '@/lib/utils';
import { ageBand, hidesPace, type BoardPerson, type RecordFacts } from './board';
import { handEnteredTimeProblem } from '@/lib/prs/plausible-time';

type Db = ReturnType<typeof createServerClient>;

/** The athletes columns readRoster selects; the 195/193 columns are absent pre-migration. */
interface RosterRow {
  id: string;
  name: string | null;
  avatar_url: string | null;
  group_id: string | null;
  gender: string | null;
  birth_date: string | null;
  default_hidden_fields?: unknown;
  leaderboard_opt_out?: boolean | null;
  squad_compare?: boolean | null;
  groups?: { name: string | null } | null;
}

interface BenchmarkRow { id?: string; athlete_id: string; time_seconds: number | string | null; recorded_on: string | null; status?: string | null }

export interface RosterPerson extends BoardPerson, RecordFacts {
  squadCompare: boolean;
}

/**
 * The active roster with everything the boards filter on. Migration 195
 * (leaderboard_opt_out, squad_compare) may not be pasted yet: a missing column
 * reads as `false`, never as an error.
 */
export async function readRoster(
  db: Db,
  todayIso: string,
  opts: { keepId?: string | null; viewer?: { athleteId?: string | null; isStaff?: boolean } } = {},
): Promise<RosterPerson[]> {
  // Test accounts (migration 201, e.g. the App Review account) are on nobody's board but their
  // own: every board, champion list and podium reads this roster. `keepId` is the caller.
  // `viewer` (App Review, 01.12): a test-account caller's roster is only itself + its demo group,
  // so no board, champion list or podium it reads names a real member.
  const testRead = testAccountIds(db);
  const pendingRead = pendingAthleteIds(db as never);
  const base = 'id, name, avatar_url, group_id, gender, birth_date, default_hidden_fields, groups!group_id(name)';
  let rows: RosterRow[] | null = null;
  const first = await db.from('athletes').select(`${base}, leaderboard_opt_out, squad_compare`)
    .eq('coach_id', COACH_ID).eq('status', 'active');
  if (first.error && isMissingColumn(first.error)) {
    // Pre-195 (and possibly pre-193 for default_hidden_fields).
    const second = await db.from('athletes').select(base).eq('coach_id', COACH_ID).eq('status', 'active');
    if (second.error && isMissingColumn(second.error)) {
      const third = await db.from('athletes').select('id, name, avatar_url, group_id, gender, birth_date, groups!group_id(name)')
        .eq('coach_id', COACH_ID).eq('status', 'active');
      if (third.error) throw third.error;
      rows = third.data as unknown as RosterRow[] | null;
    } else if (second.error) throw second.error;
    else rows = second.data as unknown as RosterRow[] | null;
  } else if (first.error) throw first.error;
  else rows = first.data as unknown as RosterRow[] | null;

  // Unapproved runners (#77) are on no board, champion list or podium but their own (and staff's).
  const pending = await pendingRead;
  const all = (rows || []).filter((a) => !pending.has(String(a.id)) || String(a.id) === opts.keepId
    || (!!opts.viewer && seesPending(opts.viewer, String(a.id))));
  const test = await testRead;
  // Y6: the viewer's whole visibility, not only a test caller's scope. Before, it was asked only when
  // test accounts existed and only `.scope` was read, so an adult's roster (scope null, the youth in
  // `hidden`) still carried every U21 youth onto the pack page, champions, weekly and podium boards.
  const vis = opts.viewer ? await callerVisibility(db as never, opts.viewer, test) : null;
  const scope = vis?.scope ?? null;
  if (scope) rows = all.filter((a) => scope.athleteIds.has(String(a.id)));
  else {
    rows = test.size > 0 ? all.filter((a) => !test.has(String(a.id)) || String(a.id) === opts.keepId) : all;
    if (vis) rows = rows.filter((a) => String(a.id) === opts.keepId || vis.sees(String(a.id)));
  }

  return (rows || []).map((a) => {
    const g = resolveGroup(a.groups?.name ?? null);
    return {
      id: String(a.id),
      name: a.name ?? '',
      avatarUrl: typeof a.avatar_url === 'string' && a.avatar_url ? a.avatar_url : null,
      groupId: a.group_id ? String(a.group_id) : null,
      groupIndex: g.index >= 0 ? g.index + 1 : null,
      optOut: !!a.leaderboard_opt_out,
      hidesPace: hidesPace(a.default_hidden_fields),
      squadCompare: !!a.squad_compare,
      gender: a.gender === 'male' || a.gender === 'female' ? a.gender : null,
      ageBand: ageBand(a.birth_date ?? null, todayIso),
    };
  });
}

/** The caller's own privacy switches, for the tab and Settings → Privacy. */
export function myPrivacy(me: RosterPerson | undefined) {
  return {
    leaderboardOptOut: !!me?.optOut,
    squadCompare: !!me?.squadCompare,
    hidesPace: !!me?.hidesPace,
  };
}

/** activity ids that are an approved official race (race_results, 163). Empty pre-163. */
export async function officialActivityIds(db: Db): Promise<Set<string>> {
  try {
    const { data, error } = await db.from('race_results').select('activity_id').is('deleted_at', null).not('activity_id', 'is', null);
    if (error) return new Set();
    return new Set(((data || []) as { activity_id: string }[]).map((r) => String(r.activity_id)));
  } catch {
    return new Set();
  }
}

/**
 * Best 2000 m benchmark per athlete: every result, also one that waits for an approval. For the runner's own screen; a list for others
 * reads publicBenchmarkBests (test2000.ts). `shown`: only these results.
 */
export async function benchmarkBests(db: Db, shown?: (id: string, status: string) => boolean): Promise<Array<{ athleteId: string; seconds: number; date: string | null }>> {
  const { data, error } = await db.from('benchmark_results')
    .select(shown ? 'id, athlete_id, time_seconds, test_name, recorded_on, status' : 'athlete_id, time_seconds, test_name, recorded_on, status')
    .eq('coach_id', COACH_ID).eq('test_name', '2000m').not('athlete_id', 'is', null);
  if (error) return [];
  const best = new Map<string, { athleteId: string; seconds: number; date: string | null }>();
  for (const r of (data || []) as unknown as BenchmarkRow[]) {
    // A rejected result is kept so staff can undo it (benchmarks PATCH), and is nobody's best.
    if (r.status === 'rejected') continue;
    if (shown && !shown(String(r.id), r.status ?? 'approved')) continue;
    const s = Number(r.time_seconds);
    if (!Number.isFinite(s) || s <= 0) continue;
    // A typed benchmark faster than the 2000 m world record or slower than a walk is a typo, not
    // their best (d0112 item 4, lib/prs/plausible-time.ts) — their next-best real result counts.
    if (handEnteredTimeProblem(2000, Math.round(s))) continue;
    const cur = best.get(r.athlete_id);
    if (!cur || s < cur.seconds) best.set(r.athlete_id, { athleteId: String(r.athlete_id), seconds: Math.round(s), date: r.recorded_on ?? null });
  }
  return [...best.values()];
}

/**
 * App Review (01.12): the club-records snapshot narrowed to the athletes a test-account caller may
 * see (callerVisibility().sees). The record tables treat "no roster facts" as visible, so the
 * narrowed roster alone would still let a real member's snapshot row (name, time) through.
 */
export function scopeRecordsSnapshot<
  S extends { buckets: Array<{ entries: Array<{ athleteId: string }> }>; breaks?: Record<string, Record<string, unknown>> },
>(snapshot: S, sees: (id: string) => boolean): S {
  return {
    ...snapshot,
    buckets: snapshot.buckets.map((b) => ({ ...b, entries: b.entries.filter((e) => sees(e.athleteId)) })),
    ...(snapshot.breaks
      ? { breaks: Object.fromEntries(Object.entries(snapshot.breaks).map(([k, by]) => [k, Object.fromEntries(Object.entries(by).filter(([id]) => sees(id)))])) }
      : {}),
  };
}
