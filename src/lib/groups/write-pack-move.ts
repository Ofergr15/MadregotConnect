import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { NOT_REMOVED } from '@/lib/auth/account-inactive';
import { afterPackMove } from './pack-move';
import type { MoveRpcResult } from './pack-move-api';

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
  supabase: ReturnType<typeof createServerClient>,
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
     * of two at once each is recorded from the pack it really found. A failure is an error and nothing is written. `alsoWrite`, `onlyFrom`
     * and `notRemoved` are not for it.
     */
    audited?: { email: string | null };
  },
): Promise<{ row: Record<string, unknown> | null; error: unknown; moved: boolean }> {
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
  const { data, error } = await write.select(p.columns).maybeSingle();
  const row = data as unknown as Record<string, unknown> | null;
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
  supabase: ReturnType<typeof createServerClient>,
  p: { athleteId: string; toGroupId: string | null; byAthleteId: string | null; byEmail: string | null; columns: string; skipWatch?: boolean },
): Promise<{ row: Record<string, unknown> | null; error: unknown; moved: boolean }> {
  const toGroupId = p.toGroupId || null;
  const fromDate = israelToday();
  const { data, error } = await supabase.rpc('move_athlete_group', {
    p_athlete_id: p.athleteId, p_to_group_id: toGroupId, p_coach_id: COACH_ID, p_from_date: fromDate,
    p_by_athlete_id: p.byAthleteId, p_by_email: p.byEmail, p_reason: null,
  });
  const result = data as MoveRpcResult | null;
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
    // In this pack already: a move made here still cancels a change that waits for Saturday, as below.
    const cancelled = await auditSaturday(supabase, { ...p, toGroupId: null, from: null });
    if (cancelled) return { row: null, error: cancelled, moved: false };
    const { error: clearError } = await supabase.from('athletes').update({ pending_group_id: null, pending_group_from: null })
      .eq('id', p.athleteId).eq('coach_id', COACH_ID);
    if (clearError) return { row: null, error: clearError, moved: false };
  }
  // The move stands: a row that cannot be read back is still a move.
  const { data: row } = await supabase.from('athletes').select(p.columns).eq('id', p.athleteId).eq('coach_id', COACH_ID).maybeSingle();
  return { row: (row as unknown as Record<string, unknown> | null) ?? { id: p.athleteId, group_id: toGroupId }, error: null, moved };
}

/**
 * The audit row of a change that waits for Saturday (`toGroupId` and its day), or of one that is cancelled (null). Before the write itself: with
 * no row there is no change. Nothing to say (the same change waits already, or none does) = no row. The answer is the error, or null.
 */
export async function auditSaturday(
  supabase: ReturnType<typeof createServerClient>,
  p: { athleteId: string; toGroupId: string | null; from: string | null; byAthleteId: string | null; byEmail: string | null },
): Promise<unknown> {
  const { data, error } = await supabase.from('athletes').select('group_id, pending_group_id').eq('id', p.athleteId).eq('coach_id', COACH_ID).maybeSingle();
  if (error || !data) return error;
  const waits = (data.pending_group_id as string | null) ?? null;
  if (waits === p.toGroupId) return null;
  const { error: failed } = await supabase.from('athlete_group_moves').insert({
    athlete_id: p.athleteId, from_group_id: data.group_id ?? null, to_group_id: p.toGroupId ?? data.group_id ?? null, from_date: p.from ?? israelToday(),
    moved_by_athlete_id: p.byAthleteId, moved_by_email: p.byEmail, reason: p.toGroupId ? 'scheduled' : 'scheduled change cancelled',
    cancelled_pending_group_id: waits,
  });
  return failed;
}
