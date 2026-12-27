import { after } from 'next/server';
import type { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { NOT_REMOVED } from '@/lib/auth/account-inactive';
import { afterPackMove } from './pack-move';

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
  },
): Promise<{ row: Record<string, unknown> | null; error: unknown; moved: boolean }> {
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
    const { data: before } = await supabase.from('athletes').select('group_id').eq('id', p.athleteId).maybeSingle();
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
