import type { createServerClient } from '@/lib/supabase/server';
import { isRosterTrainee } from '@/lib/academy/report';
import { testAccountIds } from '@/lib/athletes/test-accounts';
import { isFeatureEnabled } from '@/lib/features/server';
import type { FeatureKey } from '@/lib/features/flags';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * R5: the feed narrowed to one academy level (academy_bands), for STAFF only, behind `native_feed_levels_staff`. A trainee
 * and any other member are told nothing here: levels in the feed for them were not approved.
 * GET /api/groups lists the levels, GET /api/feed?squad=band:<id|none> reads one. Both ask this file, so they agree on who
 * is in a level. It picks authors only: whoever is hidden from this caller in the feed stays hidden.
 */
export const FEED_LEVELS_SWITCH = 'native_feed_levels_staff' satisfies FeatureKey;

/** The id of "in the academy, with no (active) level". */
export const NO_LEVEL = 'none';

type Db = ReturnType<typeof createServerClient>;
type Caller = { isStaff?: boolean; isSuperUser?: boolean; athleteId?: string | null };
type Person = { id: string; is_academy?: boolean | null; approved?: boolean | null; status?: string | null; academy_band_id?: string | null };
type LevelRow = { id: string; band_number: number | null; name: string | null };
export type FeedLevel = { id: string; bandNumber: number | null; name: string | null };

/** Staff, with the switch on for them. A switch that was not read is off. Nobody else costs a read. */
export async function mayFilterByLevel(db: Db, caller: Caller): Promise<boolean> {
  if (!caller.isStaff && !caller.isSuperUser) return false;
  return isFeatureEnabled(FEED_LEVELS_SWITCH, caller.athleteId, db).catch(() => false);
}

/** The trainees of now with their level, and the active levels. Throws when either was not read. */
async function readLevels(db: Db): Promise<{ levels: LevelRow[]; levelOf: Map<string, string> }> {
  const [people, bands] = await Promise.all([
    db.from('athletes').select('id, is_academy, approved, status, academy_band_id').eq('is_academy', true),
    db.from('academy_bands').select('id, band_number, name').eq('active', true),
  ]);
  if (people.error) throw people.error;
  if (bands.error) throw bands.error;
  const levels = (bands.data ?? []) as LevelRow[];
  const active = new Set(levels.map((b) => b.id));
  const levelOf = new Map<string, string>();
  for (const a of (people.data ?? []) as Person[]) {
    if (!isRosterTrainee(a)) continue;
    levelOf.set(a.id, a.academy_band_id && active.has(a.academy_band_id) ? a.academy_band_id : NO_LEVEL);
  }
  return { levels, levelOf };
}

/** The trainees of one level. A level that is closed or unknown has nobody. */
export async function athletesInLevel(db: Db, levelId: string): Promise<string[]> {
  const { levelOf } = await readLevels(db);
  return [...levelOf].filter(([, level]) => level === levelId).map(([id]) => id);
}

/**
 * The levels somebody is in, by number, "no level" last; a test account alone makes no level appear. null = nothing is
 * said (not staff, switched off, or not read): the app then keeps its one "academy" choice.
 */
export async function feedLevelsFor(db: Db, caller: Caller): Promise<FeedLevel[] | null> {
  if (!(await mayFilterByLevel(db, caller))) return null;
  try {
    const [{ levels, levelOf }, tests] = await Promise.all([readLevels(db), testAccountIds(db)]);
    const used = new Set([...levelOf].filter(([id]) => !tests.has(id)).map(([, level]) => level));
    const list: FeedLevel[] = levels
      .filter((b) => used.has(b.id))
      .map((b) => ({ id: b.id, bandNumber: b.band_number ?? null, name: b.name ?? null }))
      .sort((a, b) => (a.bandNumber ?? Infinity) - (b.bandNumber ?? Infinity) || (a.name ?? '').localeCompare(b.name ?? ''));
    if (used.has(NO_LEVEL)) list.push({ id: NO_LEVEL, bandNumber: null, name: null });
    return list;
  } catch (err) {
    console.error('[feed-levels] not read:', errorCode(err));
    return null;
  }
}
