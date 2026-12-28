import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase/paginate';
import { isMissingTable } from '@/lib/supabase/schema-drift';
import type { Decision } from './rule';
import { APPROVALS, DECISION_COLS, toDecision } from './store';
import { errorCode } from '@/lib/errors/swallowed';

/**
 * Two rows of one person became one (lib/auth/merge-athletes). `result_approvals` has no key to `athletes`, on purpose (migration
 * 468), so the merge in the database does not find it: what was decided about the row that went moves here.
 *
 * A stated time has the person's id in its key. When both rows had stated the same time there are two decisions for one key: the
 * latest one that an admin or the first day made keeps it, else the one that is there. The other is kept beside it under a key
 * nothing looks up, and waits for nobody. Nothing is deleted.
 *
 * Carries on where a failed try stopped, so it is tried twice. Never throws: the accounts are already one.
 */
export async function moveApprovals(db: SupabaseClient, fromId: string, toId: string): Promise<void> {
  for (let i = 0; i < 2; i += 1) {
    try { await move(db, fromId, toId); return; } catch (err) {
      if (isMissingTable(err)) return;
      if (i) console.error(`merge: result approvals not moved from ${fromId} to ${toId}:`, errorCode(err));
    }
  }
}

const decided = (d: Decision) => (d.status === 'approved' || d.status === 'rejected' ? Date.parse(d.decidedAt ?? d.waitingSince) || 1 : 0);

async function move(db: SupabaseClient, fromId: string, toId: string): Promise<void> {
  const rows = (await fetchAllRows<unknown>((from, to) => db.from(APPROVALS).select(DECISION_COLS).eq('athlete_id', fromId).order('id').range(from, to) as never)).map(toDecision);
  const old = `stated:${fromId}:`;
  const plain = rows.filter((d) => !d.resultKey.startsWith(old)).map((d) => d.id);
  for (let i = 0; i < plain.length; i += 100) {
    const { error } = await db.from(APPROVALS).update({ athlete_id: toId }).in('id', plain.slice(i, i + 100)).eq('athlete_id', fromId);
    if (error) throw error;
  }
  const aside = async (d: Decision, key: string) => {
    const { error } = await db.from(APPROVALS).update({ athlete_id: toId, result_key: `${key}:merged:${d.id}`, ...(d.status === 'waiting' ? { status: 'withdrawn', version: d.version + 1 } : {}) }).eq('id', d.id);
    if (error) throw error;
  };
  for (const d of rows.filter((x) => x.resultKey.startsWith(old))) {
    const key = `stated:${toId}:${d.resultKey.slice(old.length)}`;
    const { data, error } = await db.from(APPROVALS).select(DECISION_COLS).eq('table_key', d.table).eq('bucket_key', d.bucket).eq('result_key', key).limit(1);
    if (error) throw error;
    const there = (data ?? []).map((r) => toDecision(r))[0];
    if (there && decided(there) >= decided(d)) { await aside(d, key); continue; }
    if (there) await aside(there, key);
    const { error: moveError } = await db.from(APPROVALS).update({ athlete_id: toId, result_key: key }).eq('id', d.id);
    if (moveError) throw moveError;
  }
}
