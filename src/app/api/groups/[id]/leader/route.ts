import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { mayAssignPaceLeader } from '@/lib/auth/role-scope';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

export const dynamic = 'force-dynamic';

// PUT /api/groups/{id}/leader { athleteId: string | null } — מוביל דבוקה (Q-107a, migration 451).
// One leader per pace group, picked by a coach, the club manager or an admin (not an academy
// or U21 coach). The leader must be an active member of THAT group. Being leader gives the
// runner nothing beyond what a member sees (Q-107b is separate), so the answer carries no
// member data: just the group id and the leader id.
export async function PUT(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied, caller } = await requireStaffCaller(request);
  if (denied) return denied;
  if (!mayAssignPaceLeader(caller)) return NextResponse.json({ error: 'forbidden', code: 'forbidden' }, { status: 403 });
  if (caller.viewingAsBy) return NextResponse.json({ error: 'read-only while viewing as' }, { status: 403 });
  const { id } = await params;
  const body = (await request.json().catch(() => null)) as { athleteId?: unknown } | null;
  const athleteId = body?.athleteId;
  if (!body || !(athleteId === null || (typeof athleteId === 'string' && athleteId))) {
    return NextResponse.json({ error: 'athleteId (string or null) required' }, { status: 400 });
  }
  try {
    const db = createServerClient();
    const { data: group, error: gErr } = await db.from('groups').select('id').eq('id', id).maybeSingle();
    if (gErr) throw gErr;
    if (!group) return NextResponse.json({ error: 'group not found' }, { status: 404 });
    if (typeof athleteId === 'string') {
      const { data: a, error: aErr } = await db.from('athletes').select('id, group_id, status').eq('id', athleteId).maybeSingle();
      if (aErr) throw aErr;
      if (!a || a.group_id !== id || a.status !== 'active') {
        return NextResponse.json({ error: 'the leader must be an active member of this group', code: 'not_in_group' }, { status: 400 });
      }
      // One group per leader (UNIQUE index): release any other group they led.
      const { error: clr } = await db.from('groups').update({ leader_athlete_id: null }).eq('leader_athlete_id', athleteId).neq('id', id);
      if (clr) throw clr;
    }
    const { error } = await db.from('groups').update({ leader_athlete_id: athleteId }).eq('id', id);
    if (error) throw error;
    return NextResponse.json({ groupId: id, leaderAthleteId: athleteId });
  } catch (err) {
    if (isMissingColumn(err, 'leader_athlete_id')) {
      return NextResponse.json({ error: 'migration 451 pending', code: 'migration_pending' }, { status: 503 });
    }
    console.error('[groups/leader] failed', err);
    return NextResponse.json({ error: 'Failed to set the group leader' }, { status: 500 });
  }
}
