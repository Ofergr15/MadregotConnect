import { NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { requireStaffCaller } from '@/lib/auth/self-or-staff';
import { clearMaintenanceCache, readMaintenance } from '@/lib/maintenance';
import { REMOVED_STATUS, entryHandles } from '@/lib/admin/entry-queue';
import { hasRole } from '@/lib/auth/roles';
import { keepSomebody, runsTheClub, STATUS_PROTECTED } from '@/lib/admin/member-status';
import { releaseBeforeLeaving } from '@/lib/academy/release-trainees';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { DELETED_NO_RESTORE } from '@/lib/admin/entry-queue';
import { neverLetIn } from '@/lib/admin/not-let-in';
import { BACK_IN, leavingDate, writeDated } from '@/lib/admin/leaving-date';
import { endLeaveOnRecord } from '@/lib/lifecycle/events';
import { errorCode } from '@/lib/errors/swallowed';
import { easyWeekEnds } from '@/lib/plans/easy-week-end';
import { endChatSession } from '@/lib/stream/end-chat';

export const dynamic = 'force-dynamic';

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/admin/entry-queue/remove  { athleteId, action?: 'remove' | 'restore' }
//
// Take somebody out of the club, or put them back. SOFT, and deliberately so:
// 25 tables cascade off `athletes(id)`, so a hard delete would take their runs,
// badges, attendance, orders and feed posts with it, irreversibly. This writes
// `status = 'removed'` with the day they left, and putting them back clears that day — every club-facing query already filters
// `status = 'active'`, and `membershipFor` already turns a non-active status into
// the AccessBlocked screen. See the block in lib/admin/entry-queue.ts.
//
// The hard delete still exists at DELETE /api/admin/users, reachable from the
// settings screen. This is not that, on purpose: the queue is where you look at
// somebody who never got in, and "never got in" is the worst possible moment to
// offer an irreversible button.
//
// ADMIN-ONLY, unlike everything else on this screen. Approving, releasing and
// nudging are all recoverable in one tap; ending a membership is not the kind of
// thing a coach should reach by mis-tapping next to it. `isSuperUser` is checked
// as well as the role because the club's own owner account carries role 'runner'
// with the super-user flag set — gating on the role alone would lock out the one
// person this is for.
// ═════════════════════════════════════════════════════════════════════════════

export async function POST(request: Request) {
  try {
    const { denied, caller } = await requireStaffCaller(request);
    if (denied) return denied;
    if (!caller.isSuperUser && !hasRole(caller, 'admin')) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 });
    }

    const { athleteId, action } = (await request.json().catch(() => ({}))) as {
      athleteId?: string;
      action?: 'remove' | 'restore';
    };
    if (!athleteId) return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });

    const restoring = action === 'restore';
    const supabase = createServerClient();

    const { data: athlete, error: notRead } = await supabase
      .from('athletes')
      .select('id, name, email, role, extra_roles, status, approved, is_super_user')
      .eq('id', athleteId)
      .maybeSingle();
    if (notRead) throw notRead;
    if (!athlete) return NextResponse.json({ error: 'User not found' }, { status: 404 });

    // Two rows nobody gets to remove from a phone: an admin (as the role or beside it) or a super user, and the caller
    // themselves. Locking yourself out of the screen that grants access is not a
    // recoverable mistake — it needs somebody else, or the SQL editor.
    if (!restoring) {
      if (runsTheClub(athlete)) {
        return NextResponse.json({ error: 'Cannot remove an admin' }, { status: 400 });
      }
      if (caller.athleteId && caller.athleteId === athleteId) {
        return NextResponse.json({ error: 'Cannot remove yourself' }, { status: 400 });
      }
      // A coach's trainees go first, as on the people screen. Not all of them: nobody is removed.
      const stop = await releaseBeforeLeaving(supabase, { id: athlete.id, name: athlete.name ?? null }, caller.athleteId);
      if (stop) return NextResponse.json(stop, { status: 500 });
      await endLeaveOnRecord(supabase, athlete.id, caller.athleteId);
    }

    // Bringing one of those back gives the powers back with it: the same rule as for every status on such a row.
    if (restoring && runsTheClub(athlete) && !caller.isSuperUser) {
      return NextResponse.json({ error: STATUS_PROTECTED, code: 'protected' }, { status: 403 });
    }

    // A deleted account is not a removed one: the person, their history's name and their login are gone.
    // Its row can look alive again (a Strava sign-in writes a name on it), so the address decides.
    if (restoring && hasDeletedAddress(athlete)) {
      return NextResponse.json({ error: DELETED_NO_RESTORE, code: 'deleted_account' }, { status: 409 });
    }

    // Never let in = back to waiting, where every such account starts: only an approval makes somebody `active`. (What they
    // were before the removal is not kept.) Approved since the read: this matches nobody, and the approval stands.
    const waits = restoring && neverLetIn(athlete);
    const { data: written, error } = await writeDated(
      waits ? { status: 'invited', ...BACK_IN } : restoring ? { status: 'active', ...BACK_IN } : { status: REMOVED_STATUS, ...(await leavingDate(supabase, athleteId)) },
      (values) => {
        const write = supabase.from('athletes').update(values).eq('id', athleteId);
        return (waits ? write.eq('approved', false) : write).select('id');
      },
    );
    if (error) throw error;
    // Given a role that runs the club between the read and the write: they stay.
    if (!restoring && written?.length && await keepSomebody(supabase, caller, athleteId, athlete, REMOVED_STATUS)) {
      return NextResponse.json({ error: 'Cannot remove an admin', code: 'protected' }, { status: 400 });
    }
    // Out of the club, or back in it: an easy week does not go on from before.
    if (written?.length) await (await easyWeekEnds(supabase, athlete.id, caller.athleteId))();
    if (!restoring) await endChatSession(athleteId, supabase); // best effort, logged there

    // Their exemption from an open maintenance window goes with them. Leaving it
    // behind would mean a removed member is still on the list that lets people in,
    // and the next window would quietly hold the door open for somebody who is no
    // longer in the club.
    let allowlistTrimmed = false;
    if (!restoring) {
      const state = await readMaintenance();
      const handles = entryHandles({ id: athlete.id, email: athlete.email });
      const next = (state.allow || []).filter((entry) => !handles.includes(entry));
      if (next.length !== (state.allow || []).length) {
        // Same upsert shape as PUT /api/maintenance, and the cache has to be
        // dropped with it or this screen reads its own stale allowlist for 15s.
        await supabase
          .from('app_settings')
          .upsert([{ key: 'maintenance_allow', value: next.join(',') }], { onConflict: 'key' });
        clearMaintenanceCache();
        allowlistTrimmed = true;
      }
    }

    console.log(
      // Ids only: this can be somebody who only asked to join.
      `[entry-queue] ${caller.athleteId ?? 'staff with no row'} ${restoring ? 'restored' : 'removed'} athlete ${athleteId}`,
    );

    // `waiting`: brought back to wait for an approval, so they are not in the club yet.
    return NextResponse.json({ ok: true, removed: !restoring, allowlistTrimmed, waiting: waits && !!written?.length });
  } catch (err) {
    console.error('Failed to update club membership:', errorCode(err));
    return NextResponse.json({ error: 'Failed to update club membership' }, { status: 500 });
  }
}
