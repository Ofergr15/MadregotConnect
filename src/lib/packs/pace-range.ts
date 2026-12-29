/**
 * How far from the target pace still counts as in range on a pack's card: its leader or staff set it.
 * docs/contracts/pack-pace-view.md, "The range". Part of `pack_pace_view`: the routes and the card ask the switch.
 *
 * Not the pack layer of `pace_band_setting`: that one has no date and is read when a run is graded, so a new number grades every past run
 * again, and turning it on narrows everybody's band. Here each range has the day it starts on, always the day after it was saved, and every
 * workout goes by the one of its own day. The card alone goes by it: the runner's own score does not change.
 */
import { storedRow } from '@/lib/access/stored-json';
import { isRangeList, RANGE_DEFAULT, RANGE_KEY, RANGE_LIMITS, type Range, type RangeEntry } from '@/lib/packs/pace-range-model';
import type { createServerClient } from '@/lib/supabase/server';
import { addDaysToDateStr, israelToday } from '@/lib/utils';

type Db = ReturnType<typeof createServerClient>;
const keyOf = (packId: string) => `${RANGE_KEY}:${packId}`;
const plain = (e: Range): Range => ({ steady: e.steady, repeats: e.repeats });

/** The last one that started by that day. */
function inForce(list: RangeEntry[], date: string): Range {
  const last = list.filter((e) => e.from <= date).sort((a, b) => a.from.localeCompare(b.from)).at(-1);
  return plain(last ?? RANGE_DEFAULT);
}

/** The pack's range of a day. Not read throws. */
export async function paceRangeOf(db: Db, packId: string, date: string): Promise<Range> {
  return inForce((await storedRow(db, keyOf(packId), isRangeList))?.value ?? [], date);
}

export interface PaceRange extends Range {
  next: ({ from: string } & Range) | null;
  changed: { at: string; byName: string | null } | null;
  /** Goes back as it came with the save. null = nothing was ever saved. */
  version: string | null;
  limits: typeof RANGE_LIMITS;
}

async function shaped(db: Db, list: RangeEntry[], version: string | null): Promise<PaceRange> {
  const today = israelToday();
  const later = list.find((e) => e.from > today);
  const last = [...list].sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  let byName: string | null = null;
  if (last?.by) {
    const { data, error } = await db.from('athletes').select('name').eq('id', last.by).maybeSingle();
    if (error) throw error;
    byName = (data as { name?: string | null } | null)?.name?.trim() || null;
  }
  return { ...inForce(list, today), next: later ? { from: later.from, ...plain(later) } : null, changed: last ? { at: last.at, byName } : null, version, limits: RANGE_LIMITS };
}

export async function readPaceRange(db: Db, packId: string): Promise<PaceRange> {
  const row = await storedRow(db, keyOf(packId), isRangeList);
  return shaped(db, row?.value ?? [], row?.updatedAt ?? null);
}

/** From tomorrow on, over the version that the writer saw. Null = somebody saved since, and nothing was written. */
export async function savePaceRange(db: Db, packId: string, range: Range, version: string | null, by: string | null): Promise<PaceRange | null> {
  const key = keyOf(packId);
  const row = await storedRow(db, key, isRangeList);
  if ((row?.updatedAt ?? null) !== version) return null;
  const from = addDaysToDateStr(israelToday(), 1);
  const at = new Date(Math.max(Date.now(), Date.parse(row?.updatedAt ?? '') + 1 || 0)).toISOString();
  const list: RangeEntry[] = [...(row?.value ?? []).filter((e) => e.from < from), { from, ...plain(range), by, at }];
  const next = { value: JSON.stringify(list), updated_at: at };
  if (!row) {
    const { error } = await db.from('app_settings').insert({ key, ...next });
    if (error?.code === '23505') return null;
    if (error) throw error;
  } else {
    const same = db.from('app_settings').update(next).eq('key', key);
    const { data, error } = await (row.updatedAt === null ? same.is('updated_at', null) : same.eq('updated_at', row.updatedAt)).select('key');
    if (error) throw error;
    if (!data?.length) return null;
  }
  // Read again: the database may write the time in other letters than these, and the next save sends them back.
  return readPaceRange(db, packId);
}
