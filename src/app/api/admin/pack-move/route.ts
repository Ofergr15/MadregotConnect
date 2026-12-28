import { NextResponse, after } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { israelToday } from '@/lib/utils';
import { inAcademyNow, packMoveRight } from '@/lib/groups/pack-move-right';
import { refuseClubPerson } from '@/lib/groups/pack-manage-right';
import { packsBothOn } from '@/lib/groups/packs-both';
import { afterPackMove, hearsLeftPack, previewWatchEffect } from '@/lib/groups/pack-move';
import { movePack } from '@/lib/groups/write-pack-move';
import { MIGRATION_326, MIGRATION_326_TEXT, isMissingMoveFunction, readMoveBody, summariseMove } from '@/lib/groups/pack-move-api';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * POST /api/admin/pack-move  { athleteId, toGroupId: packId | null, dryRun?: boolean, reason?: string }
 *
 * A coach moves one runner to another pack, from today (task 152). An admin or a club coach
 * (role sweep M8, matching iOS CoachPacksModel.swift:20 A / C); an academy manager only for people
 * who are in the academy now (RR-23, 403 `not_in_academy`), read again right before the move, and, while
 * `academy_manages_club_packs` is on, for club people from one of packs 1-3 to another (lib/groups/pack-manage-right.ts); an
 * academy coach not at all (lib/groups/pack-move-right.ts). Never while viewing as someone. Always answers with the effect summary — what changes on the watch
 * (lib/groups/pack-move.ts previewWatchEffect), whether a Saturday change of the member's
 * own is cancelled, and that the runner is told. `dryRun: true` stops there: nothing written.
 *
 * `tellRunner: false` (only while `packs_both` is on for the caller, else 409 `tell_choice_off` and nothing moves): no message to the runner.
 *
 * The move itself is one transaction (move_athlete_group, migration 326): group_id, the pack
 * history row and the audit row together or not at all. Without the function: 409, never a
 * half move. The watch check and the push run after the response, as PUT /api/athletes does.
 */
export async function POST(request: Request) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as', code: 'view_as_read_only' }, { status: 403 });
  const right = packMoveRight(caller);
  if (right === 'none') return NextResponse.json({ error: 'Admin or club coach access required', code: 'staff_required' }, { status: 403 });
  const body = readMoveBody(await request.json().catch(() => null));
  if ('error' in body) return NextResponse.json({ error: body.error, code: 'bad_request' }, { status: 400 });

  const db = createServerClient();
  // Never a move that writes to somebody after the coach asked it not to.
  if (body.untold && !(await packsBothOn(db, caller.athleteId))) return NextResponse.json({ error: 'The message cannot be left out', code: 'tell_choice_off' }, { status: 409 });
  try {
    const [{ data: athlete, error: aErr }, { data: groups, error: gErr }] = await Promise.all([
      db.from('athletes').select('id, name, status, approved, is_academy, group_id, pending_group_id, pending_group_from').eq('id', body.athleteId).eq('coach_id', COACH_ID).maybeSingle(),
      db.from('groups').select('id, name').eq('coach_id', COACH_ID),
    ]);
    if (aErr || gErr) throw aErr ?? gErr;
    if (!athlete) return NextResponse.json({ error: 'Athlete not in this club', code: 'not_found' }, { status: 404 });
    // An academy manager and somebody who is not in the academy: the answer to send, or null = go on.
    const refuseClub = async (p: Parameters<typeof inAcademyNow>[0]) => {
      const no = right === 'academy' && !inAcademyNow(p) ? await refuseClubPerson(db, caller, body.athleteId, body.toGroupId, 'Only people in the academy can be moved') : null;
      return no && NextResponse.json(no.body, { status: no.status });
    };
    const refused = await refuseClub(athlete);
    if (refused) return refused;
    if (athlete.status === 'removed') return NextResponse.json({ error: 'Athlete was removed from the club', code: 'conflict' }, { status: 409 });
    const packs = (groups ?? []) as Array<{ id: string; name: string | null }>;
    if (body.toGroupId && !packs.some((g) => g.id === body.toGroupId)) return NextResponse.json({ error: 'Unknown pack', code: 'bad_request' }, { status: 400 });
    const fromGroupId = (athlete.group_id as string | null) ?? null;
    if (fromGroupId === body.toGroupId) return NextResponse.json({ error: 'Already in this pack', code: 'conflict' }, { status: 409 });

    const fromDate = israelToday();
    const watch = await previewWatchEffect(db, { athleteId: body.athleteId, fromGroupId, toGroupId: body.toGroupId, fromDate });
    const summary = summariseMove({
      packs, fromGroupId, toGroupId: body.toGroupId, fromDate, watch,
      pending: athlete.pending_group_id ? { groupId: athlete.pending_group_id as string, from: (athlete.pending_group_from as string | null) ?? null } : null,
    });
    // The coach is told who hears about it: also somebody who leaves their pack for no other, once that message is on.
    if (!body.toGroupId) summary.notifiesRunner = await hearsLeftPack(db, body.athleteId, athlete.status);
    if (body.untold) summary.notifiesRunner = false;
    if (body.dryRun) return NextResponse.json({ dryRun: true, moved: false, ...summary });

    if (right === 'academy') {
      // The watch was checked in between: whoever left the academy meanwhile is not moved.
      const { data: now, error: nowErr } = await db.from('athletes').select('status, approved, is_academy').eq('id', body.athleteId).eq('coach_id', COACH_ID).maybeSingle();
      if (nowErr) throw nowErr;
      const refusedNow = await refuseClub(now);
      if (refusedNow) return refusedNow;
    }
    const { result, error, meanwhile } = await movePack(db, {
      athleteId: body.athleteId, toGroupId: body.toGroupId, fromDate, byAthleteId: caller.athleteId, byEmail: caller.email || null, reason: body.reason,
      ...(right === 'academy' && !inAcademyNow(athlete) ? { onlyFrom: fromGroupId } : {}),
    });
    if (meanwhile) return NextResponse.json({ error: 'moved-meanwhile', code: 'conflict' }, { status: 409 });
    if (isMissingMoveFunction(error)) return NextResponse.json({ error: MIGRATION_326, message: MIGRATION_326_TEXT, code: 'conflict' }, { status: 409 });
    if (error) throw error;
    if (!result || result.status === 'not_found') return NextResponse.json({ error: 'Athlete not in this club', code: 'not_found' }, { status: 404 });
    // Somebody else moved them between the read and the lock: nothing written, say so.
    if (result.status === 'unchanged') return NextResponse.json({ error: 'Already in this pack', code: 'conflict' }, { status: 409 });

    const move = {
      athleteId: body.athleteId, fromGroupId: result.from_group_id ?? null, toGroupId: body.toGroupId, fromDate,
      by: 'coach' as const, byAthleteId: caller.athleteId, historyWritten: true, ...(body.untold ? { untold: true } : {}),
    };
    after(() => afterPackMove(db, move));
    return NextResponse.json({ dryRun: false, moved: true, moveId: result.move_id ?? null, ...summary });
  } catch (err) {
    console.error('[api/admin/pack-move]', errorCode(err));
    return NextResponse.json({ error: 'Failed', code: 'internal' }, { status: 500 });
  }
}
