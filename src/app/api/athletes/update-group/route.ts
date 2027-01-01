import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@/lib/supabase/server';
import { COACH_ID } from '@/lib/constants';
import { syncClubFollows } from '@/lib/follows/club-sync';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { NOT_REMOVED, accountNotActiveResponse } from '@/lib/auth/account-inactive';
import { keepsPause } from '@/lib/auth/pause';
import { readPackHistory } from '@/lib/groups/pack-history';
import { writePackMove } from '@/lib/groups/write-pack-move';
import { personEdit } from '@/lib/groups/pack-manage-right';

/**
 * Sets an athlete's pace group during sign-up. Session-gated since 2026-11-22: its
 * sign-up caller, /join/onboard, runs AFTER a Supabase sign-in (/auth/resolve) and sends
 * its bearer; the page signs out only on its own done/back buttons. (The note below
 * predates that and describes the earlier narrowing.)
 *
 * It is narrowed instead. The athlete is looked up by an `email` taken straight
 * from a query string, so ungated this was an open write on any member's row:
 * a POST naming someone else's address moved them to another pace group, which
 * silently changes the paces prescribed by every workout they're given.
 *
 * The narrowing is that the open path only covers the state onboarding is
 * actually in. /auth/resolve only routes to /join/onboard for a row its final
 * branch just created with `status: 'invited'` (resolve-role/route.ts:170) — an
 * existing athlete is sent to /dashboard or /pending-approval instead, never
 * here. So an already-`active` row means this isn't first-time onboarding, and
 * that case now requires a verified self-or-staff caller. Nothing is lost:
 * staff change `group_id` through /api/athletes (route.ts:209).
 */
async function gateEstablishedMember(req: Request, athleteId: string): Promise<Response | null> {
  const { denied, caller } = await resolveVerifiedCaller(req);
  if (denied) return denied;
  if (!mayActFor(caller, athleteId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return null;
}

const COLUMNS = 'id, name, email, group_id';

/**
 * An approved member changes their own pack (R131-02): the same write as every other move, so earlier runs keep the
 * pack they were run in and a change waiting for Saturday is cancelled. Nobody is notified (it is their own change).
 * The watch is left alone: whether this replaces a workout already on it is the owner's decision.
 */
async function moveOwnPack(
  supabase: ReturnType<typeof createServerClient>,
  p: { athleteId: string; from: string | null; to: string; alsoWrite: Record<string, unknown> },
): Promise<{ row: Record<string, unknown> } | { refused: Response }> {
  // Not readable = nothing is written: without its history row the move would re-score their earlier runs.
  await readPackHistory(supabase, [p.athleteId], { orThrow: true });
  const { row, error } = await writePackMove(supabase, {
    athleteId: p.athleteId, toGroupId: p.to, byAthleteId: p.athleteId, columns: COLUMNS,
    alsoWrite: p.alsoWrite, onlyFrom: p.from, skipWatch: true, notRemoved: true,
  });
  if (error) throw error;
  if (row) return { row };
  // Moved between the read and the write: by a second tap to the same pack, or by a coach to another one.
  const { data: now, error: nowError } = await supabase.from('athletes').select(`${COLUMNS}, status`).eq('id', p.athleteId).maybeSingle();
  if (nowError) throw nowError;
  if (now?.status === 'removed') return { refused: accountNotActiveResponse() }; // removed since the read
  if (now && now.group_id === p.to) return { row: { id: now.id, name: now.name, email: now.email, group_id: now.group_id } };
  return { refused: NextResponse.json({ error: 'The pack changed meanwhile', code: 'conflict' }, { status: 409 }) };
}

export async function POST(req: NextRequest) {
  try {
    const { email, groupId, weekStartDay } = await req.json();

    if (!email) {
      return NextResponse.json({ error: 'email is required' }, { status: 400 });
    }

    // Authenticate first: an anonymous caller learns nothing, not even whether the address exists.
    const { denied: unverified, caller } = await resolveVerifiedCaller(req);
    if (unverified) return unverified;
    const ownEmail = (caller.email || '').toLowerCase().trim();
    const ownsAddress = !!ownEmail && ownEmail === String(email).toLowerCase().trim();

    const supabase = createServerClient();

    const { data: athlete, error: findError } = await supabase
      .from('athletes')
      .select('id, name, email, group_id, approved, status, coach_id')
      .eq('email', email.toLowerCase())
      .maybeSingle();

    if (!athlete) {
      // Only the owner of the address hears "not found"; anyone else gets the same 403 as for
      // someone else's row.
      return ownsAddress
        ? NextResponse.json({ error: 'Athlete not found' }, { status: 404 })
        : NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    if (athlete.status === 'active') {
      const denied = await gateEstablishedMember(req, athlete.id);
      if (denied) return denied;
    } else {
      // A not-yet-active row (2026-11-22): a verified session that OWNS the address, is
      // already linked to the row, or is staff. Before, any caller could regroup a pending
      // applicant — and activate an approved-null one — by naming an email. /join/onboard
      // (reached after a Supabase sign-in) sends its bearer; same rule as
      // /api/athletes/connect (bcce5059).
      if (!ownsAddress && caller.athleteId !== athlete.id && !mayActFor(caller, athlete.id)) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
    }

    // Removed by staff: only staff bring them back.
    if (athlete.status === 'removed') return accountNotActiveResponse();

    // Staff for somebody else: as PUT /api/athletes (`pack_manage_right`). It may also make them active, so with no pack it is a status.
    let clubPack = false;
    let onlyFrom: string | null = null;
    if (!ownsAddress && caller.athleteId !== athlete.id) {
      const edit = await personEdit(supabase, caller, athlete.id, groupId ? { toGroupId: groupId } : { status: true });
      if (edit.refused) return NextResponse.json(edit.refused.body, { status: edit.refused.status });
      if (edit.clubPack) [clubPack, onlyFrom] = [true, edit.from];
    }

    // Onboarding must NOT self-activate. A public sign-up only becomes 'active'
    // once the coach approves them (/api/admin/approve). Setting status='active'
    // here let unapproved sign-ups appear as full members (workout push, roster,
    // stats). Only block when approval is explicitly false — legacy rows with a
    // null 'approved' stay active for backward compatibility.
    const updates: Record<string, any> = {};
    // An academy manager in a club pack: the pack alone, so a pause stays and so does the week.
    if (!clubPack && athlete.approved !== false && !(await keepsPause(supabase, athlete.status))) updates.status = 'active';
    if (groupId) updates.group_id = groupId;
    // The member's own week boundary, chosen on the same sign-up screen as the
    // pace group (migration 119). Written here rather than left to a later visit to
    // the profile, because it decides how every weekly number they are shown from
    // now on is cut. Checked against 0/1 rather than coerced, so a junk body leaves
    // the column alone instead of writing a day nobody picked. Not a new surface:
    // same row, same gate.
    if (!clubPack && (weekStartDay === 0 || weekStartDay === 1)) updates.week_start_day = weekStartDay;

    // A member's own change. Sign-up, an applicant who waits, and staff acting for somebody else keep the write below.
    // So does a row that is not under the club's coach_id: the move writes only the club's rows, and would refuse every try.
    const ownChange = athlete.coach_id === COACH_ID && athlete.status === 'active' && athlete.approved !== false && caller.athleteId === athlete.id && !!groupId;
    const from = (athlete.group_id as string | null) ?? null;
    let updated: Record<string, unknown> | null;
    if (ownChange && groupId !== from) {
      // Not `status`: they are active, and somebody removed meanwhile must not come back by it.
      const alsoWrite = 'week_start_day' in updates ? { week_start_day: updates.week_start_day } : {};
      const moved = await moveOwnPack(supabase, { athleteId: athlete.id, from, to: groupId, alsoWrite });
      if ('refused' in moved) return moved.refused;
      updated = moved.row;
    } else if (clubPack) {
      const { row, error: moveError, meanwhile } = await writePackMove(supabase, {
        athleteId: athlete.id, toGroupId: groupId, byAthleteId: caller.athleteId, columns: COLUMNS, audited: { email: caller.email || null }, onlyFrom,
      });
      if (moveError) return NextResponse.json({ error: 'Failed to update', code: 'internal' }, { status: 500 });
      if (meanwhile) return NextResponse.json({ error: 'moved-meanwhile', code: 'conflict' }, { status: 409 });
      if (!row) return accountNotActiveResponse(); // gone since the read
      updated = row;
    } else {
      // The pack they are in already: not written, so a coach's move meanwhile stands, and so does a change for Saturday.
      if (ownChange) delete updates.group_id;
      // Nothing to write (a kept pause, no pack and no week day): an empty update matches no row, and would
      // read as "removed". The row is only read, with the same condition.
      const { data, error: updateError } = Object.keys(updates).length
        ? await supabase.from('athletes').update(updates).eq('id', athlete.id).or(NOT_REMOVED).select(`${COLUMNS}, status`).maybeSingle()
        : await supabase.from('athletes').select(COLUMNS).eq('id', athlete.id).or(NOT_REMOVED).maybeSingle();

      if (updateError) {
        return NextResponse.json({ error: 'Failed to update' }, { status: 500 });
      }
      if (!data) return accountNotActiveResponse(); // removed since the read
      updated = data;
    }

    try {
      await syncClubFollows(supabase, athlete.id);
    } catch { /* best-effort — never break the group update itself */ }

    if (updated) delete updated.status; // read back only for the filter
    if (clubPack) delete updated?.email;
    return NextResponse.json({ success: true, athlete: updated });
  } catch (error: any) {
    return NextResponse.json({ error: 'Internal error' }, { status: 500 });
  }
}
