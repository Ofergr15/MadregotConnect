import type { createServerClient } from '@/lib/supabase/server';
import { byNameRank } from './rank';

type Db = ReturnType<typeof createServerClient>;
export interface RosterRow { id: string; name: string; avatar_url: string | null; group_id?: string | null; approved?: boolean | null }

const COLUMNS = 'id, name, avatar_url, group_id, approved';
/**
 * How long the names are kept in this process. The two scripts can't be compared in the database, so the names are matched
 * here; without this every letter typed read the whole active roster, and twice, as the app asks for the names alone too.
 * It is also how long a member who was just let in, or renamed, can take to be found.
 */
const KEEP_MS = 20_000;
/** Rows read again by id in one search. More answers than this (a very short text): the roster is read whole. */
const BY_ID = 60;
let kept: { at: number; rows: Promise<RosterRow[]> } | null = null;

/** Tests only: forget the names. */
export function clearSearchRoster(): void { kept = null; }

async function read(db: Db, ids?: string[]): Promise<RosterRow[]> {
  const active = db.from('athletes').select(COLUMNS).eq('status', 'active');
  const { data, error } = await (ids ? active.in('id', ids) : active.order('name').limit(1000));
  if (error) throw new Error(`search roster not read: ${error.message}`);
  return (data ?? []) as RosterRow[];
}

/** The rows that may answer `q`, as they are now. Names kept from an earlier search only choose which rows to read. */
async function candidates(db: Db, q: string): Promise<RosterRow[]> {
  if (kept && Date.now() - kept.at < KEEP_MS) {
    const ids = byNameRank(await kept.rows, q).map((r) => r.id);
    if (!ids.length) return [];
    if (ids.length <= BY_ID) {
      const now = new Map((await read(db, ids)).map((r) => [r.id, r]));
      return ids.flatMap((id) => now.get(id) ?? []);
    }
  }
  const mine = { at: Date.now(), rows: read(db) };
  kept = mine;
  mine.rows.catch(() => { if (kept === mine) kept = null; });
  return mine.rows;
}

/**
 * The members whose name answers `q`, the closest first, at most `limit`. Whoever this caller may not see (`visible`) and
 * whoever waits to be let in (approved = false) are taken out before anybody is ranked or counted.
 * Throws when a read fails: that is not "nobody found".
 */
export async function findByName(db: Db, q: string, visible: Promise<{ hidden: { has(id: string): boolean } }>, limit: number): Promise<RosterRow[]> {
  const [rows, { hidden }] = await Promise.all([candidates(db, q), visible]);
  return byNameRank(rows.filter((r) => r.approved !== false && !hidden.has(r.id)), q).slice(0, limit);
}
