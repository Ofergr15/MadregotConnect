import { createHash } from 'node:crypto';
import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { errorCode } from '@/lib/errors/swallowed';
import { israelToday } from '@/lib/utils';
import { NOT_REMOVED } from '@/lib/auth/account-inactive';
import { afterPackMove } from './pack-move';
import type { MoveRpcResult } from './pack-move-api';

type Db = ReturnType<typeof createServerClient>;
/** `meanwhile` = somebody else changed their pack first (only with `audited`): nothing of this move stands. */
interface PackMoveAnswer { row: Record<string, unknown> | null; error: unknown; moved: boolean; meanwhile?: true }

/**
 * A move to another pack, from today: the write and everything that follows it. Shared by
 * a move made on the roster (PUT /api/athletes) and an approved request (POST
 * /api/admin/group-change-requests), so an approve can never again do less than a move.
 *
 * The caller has already decided that this person may make the move, and runs
 * `syncClubFollows` itself (the roster has an academy write to finish first).
 *
 * `row` is null when nothing matched: not an athlete of this club or, with `onlyFrom`,
 * no longer in that pack.
 */
export async function writePackMove(
  supabase: Db,
  p: {
    athleteId: string;
    toGroupId: string | null;
    byAthleteId: string | null;
    /** What to read back from the written row. */
    columns: string;
    /** Other fields of the same edit, written with the move. */
    alsoWrite?: Record<string, unknown>;
    /** Move only while the member is still in this pack: of two at once, one matches. */
    onlyFrom?: string | null;
    /** Leave the watch alone (a member the club has not approved; a member changing their own pack, update-group). */
    skipWatch?: boolean;
    /** A member's own move: never on a row staff removed meanwhile. */
    notRemoved?: boolean;
    /**
     * Written with its audit row (athlete_group_moves), both or neither: the function of POST /api/admin/pack-move, which locks the row, so
     * of two at once each is recorded from the pack it really found. A failure is an error and nothing is written. `alsoWrite` and
     * `notRemoved` are not for it.
     */
    audited?: { email: string | null };
  },
): Promise<PackMoveAnswer> {
  if (p.audited) return auditedMove(supabase, { ...p, byEmail: p.audited.email });
  const updates: Record<string, unknown> = { ...p.alsoWrite };
  updates.group_id = p.toGroupId;
  // A move made here is final: it cancels a change the member scheduled for
  // Saturday (#96). Left in place, the tick applied the pending group on top
  // of the coach's move and quietly undid it.
  updates.pending_group_id = null;
  updates.pending_group_from = null;

  // The pack before the move, for its history row (lib/groups/pack-history.ts).
  let fromGroupId = p.onlyFrom;
  if (fromGroupId === undefined) {
    const { data: before, error: notRead } = await supabase.from('athletes').select('group_id').eq('id', p.athleteId).maybeSingle();
    // Not read is not "had no pack": the history would lose the pack their earlier runs were with. Nothing is moved.
    if (notRead) return { row: null, error: notRead, moved: false };
    fromGroupId = (before?.group_id as string | null | undefined) ?? null;
  }

  let write = supabase.from('athletes').update(updates).eq('id', p.athleteId).eq('coach_id', COACH_ID);
  if (p.onlyFrom === null) write = write.is('group_id', null);
  else if (p.onlyFrom !== undefined) write = write.eq('group_id', p.onlyFrom);
  if (p.notRemoved) write = write.or(NOT_REMOVED);
  // `status` is read back only for the filter (see NOT_REMOVED), and is no part of the answer.
  const { data, error } = await write.select(p.notRemoved ? `${p.columns}, status` : p.columns).maybeSingle();
  const read = data as unknown as Record<string, unknown> | null;
  const row = read && p.notRemoved ? { ...read } : read;
  if (row && p.notRemoved) delete row.status;
  if (error || !row) return { row: null, error, moved: false };

  // A move lands today: runs before it keep the old pack, the watch is checked,
  // and a member moved by someone else is told. After the response — none of it
  // may hold up, or fail, the move itself.
  const toGroupId = p.toGroupId || null;
  const moved = fromGroupId !== toGroupId;
  if (moved) {
    const move = {
      athleteId: p.athleteId,
      fromGroupId,
      toGroupId,
      fromDate: israelToday(),
      by: p.byAthleteId === p.athleteId ? 'self' as const : 'coach' as const,
      byAthleteId: p.byAthleteId,
      ...(p.skipWatch ? { skipWatch: true } : {}),
    };
    after(() => afterPackMove(supabase, move));
  }
  return { row, error: null, moved };
}

async function auditedMove(
  supabase: Db,
  p: { athleteId: string; toGroupId: string | null; byAthleteId: string | null; byEmail: string | null; onlyFrom?: string | null; columns: string; skipWatch?: boolean },
): Promise<PackMoveAnswer> {
  const toGroupId = p.toGroupId || null;
  const fromDate = israelToday();
  const { result, error, meanwhile } = await movePack(supabase, { ...p, toGroupId, fromDate, reason: null });
  if (meanwhile) return { row: null, error: null, moved: false, meanwhile };
  if (error || !result) return { row: null, error: error ?? new Error('move_athlete_group: no answer'), moved: false };
  if (result.status === 'not_found') return { row: null, error: null, moved: false };
  const moved = result.status === 'moved';
  if (moved) {
    const move = {
      athleteId: p.athleteId, fromGroupId: result.from_group_id ?? null, toGroupId, fromDate,
      by: 'coach' as const, byAthleteId: p.byAthleteId, historyWritten: true, ...(p.skipWatch ? { skipWatch: true } : {}),
    };
    after(() => afterPackMove(supabase, move));
  } else {
    // In this pack already: a move made here still cancels a change that waits for Saturday, as above.
    const cancelled = await saveSaturday(supabase, { ...p, toGroupId: null, day: null, from: toGroupId });
    if (cancelled.state === 'failed') return { row: null, error: cancelled.error, moved: false };
    if (cancelled.state === 'meanwhile') return { row: null, error: null, moved: false, meanwhile: true };
  }
  // The move stands: a row that cannot be read back is still a move.
  const { data: row } = await supabase.from('athletes').select(p.columns).eq('id', p.athleteId).eq('coach_id', COACH_ID).maybeSingle();
  return { row: (row as unknown as Record<string, unknown> | null) ?? { id: p.athleteId, group_id: toGroupId }, error: null, moved };
}

/**
 * The function of migration 326. With `onlyFrom` the move is made only from that pack: `meanwhile` = somebody else moved them first, they are
 * where that put them and nobody is told. The function itself does not ask from where, so it is asked before, and what the function found under
 * its lock is compared after: another pack = they are put back at once, with its own audit row.
 */
export async function movePack(
  supabase: Db,
  p: { athleteId: string; toGroupId: string | null; fromDate: string; byAthleteId: string | null; byEmail: string | null; reason: string | null; onlyFrom?: string | null },
): Promise<{ result: MoveRpcResult | null; error: { code?: string; message?: string } | null; meanwhile?: true }> {
  const run = async (to: string | null, reason: string | null) => {
    const { data, error } = await supabase.rpc('move_athlete_group', {
      p_athlete_id: p.athleteId, p_to_group_id: to, p_coach_id: COACH_ID, p_from_date: p.fromDate,
      p_by_athlete_id: p.byAthleteId, p_by_email: p.byEmail, p_reason: reason,
    });
    return { result: data as MoveRpcResult | null, error };
  };
  if (p.onlyFrom === undefined) return run(p.toGroupId, p.reason);
  const read = () => supabase.from('athletes').select('group_id, pending_group_id, pending_group_from').eq('id', p.athleteId).eq('coach_id', COACH_ID).maybeSingle();
  const { data: before, error: unread } = await read();
  if (unread) return { result: null, error: unread };
  if (before && before.group_id !== p.onlyFrom && before.group_id !== p.toGroupId) return { result: null, error: null, meanwhile: true };

  const first = await run(p.toGroupId, p.reason);
  const found = first.result?.from_group_id ?? null;
  if (first.error || first.result?.status !== 'moved' || found === p.onlyFrom) return first;

  const { data: now, error: nowUnread } = await read();
  // Moved once more since: that one stands.
  if (!nowUnread && now?.group_id !== p.toGroupId) return { result: null, error: null, meanwhile: true };
  const back = nowUnread ? { result: null, error: nowUnread } : await run(found, 'moved meanwhile, put back');
  if (back.error) {
    // They stay in the new pack, and it is recorded so: what follows a move follows this one too. The answer is a failure.
    const move = { athleteId: p.athleteId, fromGroupId: found, toGroupId: p.toGroupId, fromDate: p.fromDate, by: 'coach' as const, byAthleteId: p.byAthleteId, historyWritten: true };
    after(() => afterPackMove(supabase, move));
    return back;
  }
  // The function clears a change that waits for Saturday; the one that was there comes back with them.
  const waited = first.result.cancelled_pending_group_id;
  if (waited && waited === before?.pending_group_id && before.pending_group_from) {
    let write = supabase.from('athletes').update({ pending_group_id: waited, pending_group_from: before.pending_group_from })
      .eq('id', p.athleteId).eq('coach_id', COACH_ID).is('pending_group_id', null);
    write = found === null ? write.is('group_id', null) : write.eq('group_id', found);
    const { error } = await write;
    if (error) console.error('[pack-move] a change for Saturday was not put back:', errorCode(error));
  }
  return { result: null, error: null, meanwhile: true };
}

/** The audit row of a Saturday change until its write has answered: nobody knows yet that it happened. It stays so when the write fails. */
const UNCONFIRMED = 'saturday-unconfirmed';
const idOf = (...of: unknown[]): string => {
  const h = createHash('sha256').update(JSON.stringify(of)).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

/**
 * A change that waits for Saturday (`toGroupId` and its `day`), or the one that waits taken back (null), with its audit row.
 *
 *   saved      written and recorded
 *   already    nothing to write: this change waits already, or none does
 *   meanwhile  they are not in `from` any more, or another change was made since: nothing was written
 *   failed     `error`
 *
 * The row is written first, as unconfirmed: with no row there is no change. Its id is made of the change and of the last change that is on record,
 * so a second tap at the same moment, or a retry of one that failed, finds the same row. The write matches only what was read, so one of two wins.
 */
export async function saveSaturday(
  supabase: Db,
  p: { athleteId: string; toGroupId: string | null; day: string | null; from: string | null; byAthleteId: string | null; byEmail: string | null },
): Promise<{ state: 'saved' | 'already' | 'meanwhile' } | { state: 'failed'; error: unknown }> {
  const failed = (error: unknown) => ({ state: 'failed' as const, error });
  const read = () => supabase.from('athletes').select('group_id, pending_group_id, pending_group_from').eq('id', p.athleteId).eq('coach_id', COACH_ID).maybeSingle();
  const waitsAlready = (r: { pending_group_id: unknown; pending_group_from: unknown }) => (r.pending_group_id ?? null) === p.toGroupId && (!p.toGroupId || !!r.pending_group_from);
  const { data: is, error } = await read();
  if (error) return failed(error);
  if (!is || (is.group_id ?? null) !== p.from) return { state: 'meanwhile' };
  if (waitsAlready(is)) return { state: 'already' };
  const waited = (is.pending_group_id as string | null) ?? null;

  const { data: last, error: lastError } = await supabase.from('athlete_group_moves').select('id').eq('athlete_id', p.athleteId)
    .or(`reason.is.null,reason.neq.${UNCONFIRMED}`).order('created_at', { ascending: false }).order('id').limit(1).maybeSingle();
  if (lastError) return failed(lastError);
  const day = p.day ?? israelToday();
  const by = { moved_by_athlete_id: p.byAthleteId, moved_by_email: p.byEmail };
  const record = {
    athlete_id: p.athleteId, from_group_id: p.from, to_group_id: p.toGroupId ?? p.from, from_date: day, cancelled_pending_group_id: waited, ...by,
  };
  const id = idOf('saturday', p.athleteId, p.from, p.toGroupId, waited, day, last?.id ?? null);
  const { error: unrecorded } = await supabase.from('athlete_group_moves').insert({ id, ...record, reason: UNCONFIRMED });
  if (unrecorded && unrecorded.code !== '23505') return failed(unrecorded);

  let write = supabase.from('athletes').update({ pending_group_id: p.toGroupId, pending_group_from: p.toGroupId ? p.day : null }).eq('id', p.athleteId).eq('coach_id', COACH_ID);
  write = p.from === null ? write.is('group_id', null) : write.eq('group_id', p.from);
  write = waited === null ? write.is('pending_group_id', null) : write.eq('pending_group_id', waited);
  const { data: written, error: writeError } = await write.select('id');
  if (writeError) return failed(writeError);
  if (!written?.length) {
    const { data: now, error: nowError } = await read();
    if (nowError) return failed(nowError);
    return { state: now && waitsAlready(now) ? 'already' : 'meanwhile' };
  }

  const reason = p.toGroupId ? 'scheduled' : 'scheduled change cancelled';
  const { data: confirmed, error: unconfirmed } = await supabase.from('athlete_group_moves').update({ ...by, reason }).eq('id', id).eq('reason', UNCONFIRMED).select('id');
  // The same change was saved and taken back in between, with this row as its record: this one gets a row of its own.
  const { error: noRow } = !unconfirmed && !confirmed?.length ? await supabase.from('athlete_group_moves').insert({ ...record, reason }) : { error: unconfirmed };
  // The change is saved and its row is there, as unconfirmed.
  if (noRow) console.error('[pack-move] the record of a Saturday change was not confirmed:', errorCode(noRow));
  return { state: 'saved' };
}
