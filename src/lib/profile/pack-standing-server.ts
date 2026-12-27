import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { leaderboardOptOutIds } from '@/lib/records/opt-out';
import { resolveGroup } from '@/lib/utils';
import { youthAthleteIds } from '@/lib/youth/world';
import { readEnablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';
import { PACK_STANDING_FEATURE, withoutPrivateRuns, type PackMember, type PackRun } from './pack-standing';

type Db = ReturnType<typeof createServerClient>;

export interface PackContext { packIndex: number | null; members: PackMember[]; runs: PackRun[] }

/**
 * The pack's run rows, kept for a minute: a year is two years of runs. Only these heavy rows,
 * and only in this process.
 * Who is in the pack, who is off the boards, who hides pace and which runs are private are read
 * on every request. Two requests at once share one read; a failed read is never kept.
 */
export const PACK_CACHE_MS = 60_000;
const kept = new Map<string, { at: number; value: Promise<unknown> }>();
export function clearPackCache(): void { kept.clear(); }
function keep<T>(key: string, load: () => Promise<T>): Promise<T> {
  const now = Date.now();
  const c = kept.get(key);
  if (c && now - c.at < PACK_CACHE_MS) return c.value as Promise<T>;
  for (const [k, v] of kept) if (now - v.at >= PACK_CACHE_MS) kept.delete(k);
  const value = load();
  kept.set(key, { at: now, value });
  value.catch(() => { if (kept.get(key)?.value === value) kept.delete(key); });
  return value;
}
const keyOf = (what: string, ids: string[], from: string) => `${what}|${from}|${[...ids].sort().join(',')}`;

/** The server switch of the route (club scope, off by default). An unreadable switch is off. */
export async function packStandingOn(db: Db): Promise<boolean> {
  try {
    const { rows, failed } = await readEnablementRows([PACK_STANDING_FEATURE], db as never);
    return !failed && resolveClubScope(PACK_STANDING_FEATURE, rows ?? []);
  } catch {
    return false;
  }
}

/**
 * The teammates' runs marked "רק אני" (`feed_items.visibility = 'private'`), by member rather than by
 * run: a year of a pack is thousands of runs and few marks. A deleted card's mark counts too.
 * THROWS when it can't be read: every teammate's run would then count as private, and a ranking
 * against nobody is a wrong answer, so the route gives no numbers at all.
 */
async function privateRunIds(db: Db, teammateIds: string[]): Promise<Set<string>> {
  if (!teammateIds.length) return new Set();
  return cardIds(await fetchAllRows<CardRow>((from, to) => db.from('feed_items')
    .select('activity_id').in('author_athlete_id', teammateIds).eq('visibility', 'private').order('id').range(from, to)));
}

type CardRow = { activity_id: string | null };
const cardIds = (rows: CardRow[]) => new Set(rows.map((r) => r.activity_id).filter((x): x is string => !!x));

/**
 * The athlete's OWN pack (`athletes.group_id`) — the only pack the route ever reads, which is
 * the same-pack rule: a member reaches this only for themself (requireCallerForAthlete), so the
 * pack is always the viewer's. Null when the athlete has no pack. Members: active, approved,
 * not test accounts, not under-21 members (their closed world, lib/youth/world), not off the
 * boards (`leaderboard_opt_out`, as lib/records/board.ts); the athlete themself always. Null too for an under-21 athlete, and when who is under 21 cannot be read. Runs from
 * `from` on, without the teammates' "רק אני" runs. No name is read.
 * Any other failed read throws: no numbers rather than wrong ones.
 */
export async function loadPackContext(db: Db, athleteId: string, from: string): Promise<PackContext | null> {
  const { data: me, error } = await db.from('athletes').select('id, group_id').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error) throw error;
  const groupId = (me as { group_id?: string | null } | null)?.group_id;
  if (!groupId) return null;
  const youth = await youthAthleteIds(db as never);
  if (youth.failed || youth.ids.has(athleteId)) return null;
  const [{ data: group }, { data: rows, error: mErr }] = await Promise.all([
    db.from('groups').select('id, name').eq('id', groupId).maybeSingle(),
    db.from('athletes').select('id, status, approved, is_test_account, default_hidden_fields')
      .eq('group_id', groupId).eq('coach_id', COACH_ID),
  ]);
  if (mErr) throw mErr;
  const optedOut = await leaderboardOptOutIds(db, ((rows || []) as Array<{ id: string }>).map((r) => String(r.id)));
  const g = resolveGroup((group as { name?: string | null } | null)?.name ?? '');
  const members: PackMember[] = ((rows || []) as Array<Record<string, unknown>>)
    .filter((r) => r.id === athleteId || (r.status === 'active' && r.approved !== false && r.is_test_account !== true && !youth.ids.has(String(r.id)) && !optedOut.has(String(r.id))))
    .map((r) => ({
      id: String(r.id),
      defaultHiddenFields: r.default_hidden_fields,
    }));
  const ids = members.map((m) => m.id);
  const [runs, privateIds] = await Promise.all([
    keep(keyOf('runs', ids, from), () => packRuns(db, ids, from)),
    privateRunIds(db, ids.filter((x) => x !== athleteId)),
  ]);
  return { packIndex: g.index >= 0 ? g.index + 1 : null, members, runs: withoutPrivateRuns(runs, privateIds, athleteId) };
}

async function packRuns(db: Db, ids: string[], from: string): Promise<PackRun[]> {
  const got = await fetchAllRows<{ id: string; athlete_id: string; start_time: string; activity_type: string | null; distance: number | null; duration: number | null }>((a, b) =>
    db.from('athlete_activities')
      .select('id, athlete_id, start_time, activity_type, distance, duration')
      .in('athlete_id', ids)
      .gte('start_time', `${from}T00:00:00`)
      .order('id')
      .range(a, b));
  return got.map((r) => ({ id: r.id, athleteId: r.athlete_id, startTime: r.start_time, activityType: r.activity_type, distance: Number(r.distance) || 0, duration: Number(r.duration) || 0 }));
}
