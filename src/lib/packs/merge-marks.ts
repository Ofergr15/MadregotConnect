import type { SupabaseClient } from '@supabase/supabase-js';
import { errorCode } from '@/lib/errors/swallowed';
import { RANGE_KEY, rangeWithout } from '@/lib/packs/pace-range-model';
import { fetchAllRows } from '@/lib/supabase/paginate';

/**
 * Two rows of one person became one (lib/auth/merge-athletes). The pack card keeps ids inside `app_settings`, where the merge in the database
 * does not find them: `pack_hidden:<person>:<run>` and `by` in `pack_pace_range:<pack>` move here.
 *
 * Carries on where a failed try stopped, so it is tried twice. Never throws: the accounts are already one. A mark that did not move still
 * hides its run (./result-hidden looks it up by the run).
 */
export async function movePackMarks(db: SupabaseClient, fromId: string, toId: string): Promise<void> {
  for (let i = 0; i < 2; i += 1) {
    try { await move(db, fromId, toId); return; } catch (err) {
      if (i) console.error(`merge: pack marks not moved from ${fromId} to ${toId}:`, errorCode(err));
    }
  }
}

async function move(db: SupabaseClient, fromId: string, toId: string): Promise<void> {
  const settings = <T>(columns: string, pattern: string) => fetchAllRows<T>((from, to) => db.from('app_settings').select(columns).like('key', pattern).order('key').range(from, to) as never);
  const old = `pack_hidden:${fromId}:`;
  for (const { key } of (await settings<{ key: string }>('key', `${old}%`)).filter((s) => s.key.startsWith(old))) {
    // The key itself changes, in one write: there is no moment without a mark.
    const { error } = await db.from('app_settings').update({ key: `pack_hidden:${toId}:${key.slice(old.length)}` }).eq('key', key);
    if (error && error.code !== '23505') throw error;
    if (error) {
      // The row that stays has the same mark already.
      const { error: notRemoved } = await db.from('app_settings').delete().eq('key', key);
      if (notRemoved) throw notRemoved;
    }
  }
  for (const s of await settings<{ key: string; value: string | null; updated_at: string | null }>('key, value, updated_at', `${RANGE_KEY}:%`)) {
    const value = rangeWithout(s.value, fromId, toId);
    if (value === null) continue;
    // Only while it is what was read. A save made meanwhile is not overwritten: the second try reads it.
    const same = db.from('app_settings').update({ value }).eq('key', s.key);
    const { data, error } = await (s.updated_at === null ? same.is('updated_at', null) : same.eq('updated_at', s.updated_at)).select('key');
    if (error) throw error;
    if (!data?.length) throw Object.assign(new Error('the range was saved meanwhile'), { code: 'changed' });
  }
}
