import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { hideWaiting } from '@/lib/admin/not-let-in';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { COACH_ID } from '@/lib/constants';
import { syncClubFollows } from '@/lib/follows/club-sync';
import { writePackMove } from '@/lib/groups/write-pack-move';
import { isFeatureEnabled } from '@/lib/features/server';
import { packRequestDeclinedCopy } from '@/lib/notifications/copy';
import { openToNewMessage } from '@/lib/notifications/new-message';
import { notifyAthlete } from '@/lib/push';
import { inAcademyNow, packMoveRight, type PackMoveRight } from '@/lib/groups/pack-move-right';
import { managesClubPacks, refuseClubPerson, type ManageCaller } from '@/lib/groups/pack-manage-right';
import { errorCode } from '@/lib/errors/swallowed';

export const dynamic = 'force-dynamic';

/**
 * Staff decide pack-change requests (BUILD-BRIEF gap 4, decision: decided in the app).
 *   GET                                   → { requests: [{ id, athleteId, name, fromGroupId, toGroupId, note, createdAt }], approveNotifies: true }
 *   POST { id, decision: 'approve'|'decline' } → { ok, status, moved? }
 *        already decided → { ok, alreadyHandled: true, decision: 'approved'|'declined'|null }
 *        approve that cannot be done → 409 { error, code: 'conflict' }, the request stays open:
 *        'pack-gone' | 'member-gone' (removed, or access revoked) | 'moved-meanwhile'
 * Staff-gated from the verified JWT. Approving is a move like any other
 * (lib/groups/write-pack-move.ts): history, chats, watch, and the pack_moved push. So it takes the right to make one by hand
 * (pack-move-right.ts, as POST /api/admin/pack-move): 403 'staff_required', or 'not_in_academy' for an academy manager and
 * somebody outside the academy; 400 'request_not_allowed' or 'between_packs_only' for an academy manager who moves club people and
 * may not move this one. The other staff still read the list and decline.
 * `approveNotifies` tells the app so. Declining tells the runner once, while `pack_request_declined_push` is on (off by
 * default: nobody is told); never somebody under 21 or waiting for approval.
 */
export async function GET(request: Request) {
  const gate = await requireStaffCaller(request);
  if (gate.denied) return gate.denied;
  const supabase = createServerClient();
  const { data, error } = await supabase
    .from('group_change_requests')
    .select('id, athlete_id, from_group_id, to_group_id, note, created_at, athletes!athlete_id(name)')
    .eq('status', 'pending')
    .order('created_at', { ascending: true });
  if (error) {
    if (error.code === '42P01' || error.code === 'PGRST205') return NextResponse.json({ requests: [], notReady: true, approveNotifies: true });
    console.error('[api/admin/group-change-requests]', errorCode(error));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
  return NextResponse.json({
    requests: await hideWaiting(supabase, gate.caller, (data || []).map((r) => ({
      id: r.id, athleteId: r.athlete_id, name: (r.athletes as { name?: string } | null)?.name ?? null,
      fromGroupId: r.from_group_id, toGroupId: r.to_group_id, note: r.note, createdAt: r.created_at,
    })), (r) => r.athleteId),
    approveNotifies: true,
  });
}

export async function POST(request: Request) {
  const gate = await requireStaffCaller(request);
  if (gate.denied) return gate.denied;
  const body = (await request.json().catch(() => ({}))) as { id?: unknown; decision?: unknown };
  const id = typeof body.id === 'string' ? body.id : '';
  if (!id || (body.decision !== 'approve' && body.decision !== 'decline')) return NextResponse.json({ error: 'bad-request' }, { status: 400 });
  const right = packMoveRight(gate.caller);
  if (body.decision === 'approve' && right === 'none') {
    return NextResponse.json({ error: 'Admin or club coach access required', code: 'staff_required' }, { status: 403 });
  }
  const supabase = createServerClient();
  const decidedBy = gate.caller.athleteId;
  try {
    return NextResponse.json(...(body.decision === 'approve' ? await approve(supabase, id, decidedBy, right, gate.caller) : await decline(supabase, id, decidedBy)));
  } catch (error) {
    console.error('[api/admin/group-change-requests]', errorCode(error));
    return NextResponse.json({ error: 'failed' }, { status: 500 });
  }
}

type Db = ReturnType<typeof createServerClient>;
type Answer = [body: Record<string, unknown>, init?: { status: number }];
const conflict = (error: string): Answer => [{ error, code: 'conflict' }, { status: 409 }];

/** Somebody was here first: which way it went, or null when the request is gone (or was asked again). */
async function alreadyHandled(supabase: Db, id: string): Promise<Answer> {
  const { data } = await supabase.from('group_change_requests').select('status').eq('id', id).maybeSingle();
  return [{ ok: true, alreadyHandled: true, decision: data && data.status !== 'pending' ? data.status : null }];
}

async function decline(supabase: Db, id: string, decidedBy: string | null): Promise<Answer> {
  const { data, error } = await supabase
    .from('group_change_requests')
    .update({ status: 'declined', decided_at: new Date().toISOString(), decided_by: decidedBy })
    .eq('id', id).eq('status', 'pending')
    .select('id, athlete_id');
  if (error) throw error;
  if (!data?.length) return alreadyHandled(supabase, id);
  // Only the call that closed the request is here, so the runner hears it once.
  await tellDeclined(supabase, data[0].athlete_id as string, decidedBy);
  return [{ ok: true, status: 'declined' }];
}

/** The answer stands whether or not the message goes. */
async function tellDeclined(supabase: Db, athleteId: string, decidedBy: string | null): Promise<void> {
  if (!athleteId || athleteId === decidedBy) return;
  try {
    if (!(await isFeatureEnabled('pack_request_declined_push', athleteId, supabase))) return;
    if (!(await openToNewMessage(supabase, [athleteId])).has(athleteId)) return;
    await notifyAthlete({
      athleteId, kind: 'pack_moved', actorAthleteId: decidedBy, copy: packRequestDeclinedCopy,
      url: '/dashboard/profile?tab=group', tag: 'pack-request-declined',
    });
  } catch (err) {
    console.error('[api/admin/group-change-requests] the runner was not told of the answer', errorCode(err));
  }
}

/**
 * The move first, then the request: a move that fails leaves the request open, to be
 * approved again. Two staff at once are settled by the move itself, which only matches
 * while the member is still in the pack that was read, so one of them moves and notifies.
 */
async function approve(supabase: Db, id: string, decidedBy: string | null, right: PackMoveRight, caller: ManageCaller): Promise<Answer> {
  const { data: asked, error: askedError } = await supabase
    .from('group_change_requests').select('athlete_id, to_group_id').eq('id', id).eq('status', 'pending').maybeSingle();
  if (askedError) throw askedError;
  if (!asked) return alreadyHandled(supabase, id);
  const athleteId = asked.athlete_id as string;
  const toGroupId = asked.to_group_id as string;

  const readMember = () => supabase.from('athletes').select('group_id, status, approved, is_academy').eq('id', athleteId).eq('coach_id', COACH_ID).maybeSingle();
  const [pack, member] = await Promise.all([
    supabase.from('groups').select('id').eq('id', toGroupId).eq('coach_id', COACH_ID).maybeSingle(),
    readMember(),
  ]);
  if (pack.error || member.error) throw pack.error ?? member.error;
  if (!pack.data) return conflict('pack-gone');
  if (!member.data || member.data.status === 'removed' || member.data.status === 'inactive') return conflict('member-gone');
  const clubPack = right === 'academy' && !inAcademyNow(member.data);
  const refused = clubPack ? await refuseClubPerson(supabase, caller, athleteId, toGroupId, 'Only people in the academy can be moved') : null;
  // This member alone, not the account: 400, because the apps say of every 403 here that the account may not decide requests at all.
  if (refused && await managesClubPacks(supabase, caller)) {
    return [refused.body.code === 'between_packs_only' ? refused.body : { error: 'This request is not yours to approve', code: 'request_not_allowed' }, { status: 400 }];
  }
  if (refused) return [refused.body, { status: refused.status }];

  // From the pack they are in now, which a move by hand may have changed since they asked.
  // Already in the pack they asked for: nothing moves, and a Saturday change is still cancelled.
  const { row, error, moved, meanwhile } = await writePackMove(supabase, {
    athleteId, toGroupId, byAthleteId: decidedBy, columns: 'id',
    onlyFrom: (member.data.group_id as string | null) ?? null,
    ...(clubPack ? { audited: { email: caller.email || null } } : {}),
    skipWatch: member.data.approved === false,
  });
  if (error) throw error;
  if (meanwhile) return conflict('moved-meanwhile');
  if (!row) {
    // Moved between the read and the write: by the other approve, or by hand to somewhere else.
    const now = await readMember();
    if (now.error) throw now.error;
    if (now.data?.group_id !== toGroupId) return conflict('moved-meanwhile');
  }

  // A request asked again for another pack meanwhile is a new question and stays open. A decline
  // that landed after this move is overwritten: the member has moved and the record must say so.
  const { data: closed, error: closeError } = await supabase
    .from('group_change_requests')
    .update({ status: 'approved', decided_at: new Date().toISOString(), decided_by: decidedBy })
    .eq('id', id).eq('to_group_id', toGroupId).in('status', moved ? ['pending', 'declined'] : ['pending'])
    .select('id');
  if (moved) {
    try { await syncClubFollows(supabase, athleteId); } catch { /* best-effort, as in PUT /api/athletes */ }
  }
  // The move stands. Approving again only closes the request; nobody is told twice.
  if (closeError) throw closeError;
  if (!moved && !closed?.length) return alreadyHandled(supabase, id);
  return [{ ok: true, status: 'approved', moved }];
}
