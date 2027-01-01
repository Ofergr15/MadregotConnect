import { NextResponse, after } from 'next/server';
import { randomBytes } from 'crypto';
import { hasStar, STAR_HE } from '@/lib/signup';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { clearMark } from '@/lib/watch/monitor-only';
import { createServerClient } from '@/lib/supabase/server';
import { easyWeekEnds } from '@/lib/plans/easy-week-end';
import { releaseBeforeLeaving } from '@/lib/academy/release-trainees';
import { removeOwnLogins } from '@/lib/admin/logins';
import { BACK_IN, leavingDate, writeDated } from '@/lib/admin/leaving-date';
import { endLeaveOnRecord } from '@/lib/lifecycle/events';
import { athleteDeleteBlock, deleteTargetRefusal, isReferenceError, UNKNOWN_BLOCK } from '@/lib/admin/delete-guard';
import { type ClubRunnerRow, keepSomebody, leavesNobody, statusRefusal } from '@/lib/admin/member-status';
import { hasDeletedAddress } from '@/lib/account/deleted-proof';
import { APPROVE_FIRST, DELETED_NO_RESTORE, REMOVED_USE_RESTORE, REMOVED_STATUS } from '@/lib/admin/entry-queue';
import { HIDDEN_NAME, neverLetIn, OPEN, waitingView } from '@/lib/admin/not-let-in';
import { endChatSession } from '@/lib/stream/end-chat';
import { APP_URL, COACH_ID, isProtectedEmail } from '@/lib/constants';
import { groupDisplayName, israelToday } from '@/lib/utils';
import { syncClubFollows } from '@/lib/follows/club-sync';
import { authError, requireSession, type SessionUser } from '@/lib/auth-session';
import { callerVisibility } from '@/lib/athletes/test-caller-scope';
import { athleteWriteError, denyAthleteWrite } from '@/lib/auth/athlete-write-scope';
import { groupChangeDate } from '@/lib/groups/pending-change';
import { personEdit, refuseClubOnly } from '@/lib/groups/pack-manage-right';
import { notifyPackScheduled } from '@/lib/groups/pack-move';
import { saveSaturday, writePackMove } from '@/lib/groups/write-pack-move';
import { applyAcademyMembership } from '@/lib/academy/membership-server';
import { notifyMembershipChange } from '@/lib/academy/membership-notify';
import { coachIdsOf } from '@/lib/academy/trainee-coaches';
import { addressCarriesPowers, privilegedEmailResponse } from '@/lib/auth/invite-token';
import { mayDeleteAthlete } from '@/lib/auth/delete-athlete-policy';
import { hasRole } from '@/lib/auth/roles';
import { syncApprovedJoiner } from '@/lib/onboarding/approval-sync';
import { eraseHealthDeclarations, eraseResultApprovals } from '@/lib/account/self-delete';
import { eraseStoredIdsAfterDelete } from '@/lib/account/stored-ids';
import { stravaLoginEmail } from '@/lib/admin/purge-athlete';
import { eraseSignInsAfterDelete } from '@/lib/auth/sign-in-erase';
import { ASK_ADMIN, eraseYouthData, SHARED_ADDRESS, youthFormsToErase } from '@/lib/account/youth-data';
import { errorCode } from '@/lib/errors/swallowed';

/** One roster row, as whichever of the three selects below succeeded read it. */
interface RosterDbRow {
  id: string;
  name?: string | null;
  email?: string | null;
  status?: string | null;
  created_at?: string | null;
  garmin_auth?: boolean | null;
  strava_auth?: boolean | null;
  data_source?: string | null;
  strava_enabled?: boolean | null;
  onboarding_status?: string | null;
  is_academy?: boolean | null;
  group_id?: string | null;
  groups?: { name?: string | null } | null;
  garmin_last_sync_at?: string | null;
  strava_last_sync_at?: string | null;
}

export const dynamic = 'force-dynamic';

const DEMO_COACH_ID = COACH_ID;

// What POST and PUT answer about the row they wrote. Named, never a bare `.select()`: that
// returned every column, so both sent the encrypted Garmin/Strava credentials and the
// `invite_token` to the browser. The invite link is in POST's own `inviteLink`.
const WRITTEN_COLUMNS = 'id, coach_id, name, email, status, approved, group_id, is_academy, created_at';

function latestSync(...stamps: Array<string | null | undefined>): string | null {
  const ms = stamps.map((x) => (x ? Date.parse(x) : NaN)).filter((n) => !Number.isNaN(n));
  return ms.length ? new Date(Math.max(...ms)).toISOString() : null;
}

/**
 * Staff gate for creating and deleting athletes. GET requires a session but not
 * staff: the athletes, academy, profile and plan screens all read the roster, and
 * they are all inside the signed-in shell.
 */
async function requireStaff(request: Request) {
  const auth = await requireSession(request);
  if (!auth.ok) return { denied: authError(auth), user: null };
  if (!auth.user.isStaff) {
    return {
      denied: NextResponse.json({ error: 'Staff access required' }, { status: 403 }),
      user: null,
    };
  }
  return { denied: null, user: auth.user as SessionUser };
}

// GET - List all athletes for the coach
export async function GET(request: Request) {
  try {
    // Was fully open. It returns the club's entire roster with email addresses and
    // onboarding state, which is not something an anonymous request should get.
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);

    const { searchParams } = new URL(request.url);
    const coachId = searchParams.get('coach_id') || DEMO_COACH_ID;

    const supabase = createServerClient();

    let athletes: RosterDbRow[] | null = null;
    let error: unknown = null;

    const ROSTER = `id, name, email, status, created_at, garmin_auth:has_garmin, strava_auth:has_strava, data_source, strava_enabled, onboarding_status, is_academy, group_id,
        groups!group_id(name)`;
    // The real sync stamps (migration 101) first; a database without them keeps
    // every other column rather than dropping to the core fallback below.
    let result = await supabase
      .from('athletes')
      .select(`${ROSTER}, garmin_last_sync_at, strava_last_sync_at`)
      .eq('coach_id', coachId)
      .order('created_at', { ascending: false });
    // Without the stamps every lastSynced reads null — which a client would show as "never synced" for the whole
    // club. Say so in the answer instead of letting null carry two meanings.
    const syncKnown = !result.error;
    if (result.error) {
      result = await supabase
        .from('athletes')
        .select(ROSTER)
        .eq('coach_id', coachId)
        .order('created_at', { ascending: false }) as typeof result;
    }

    let providerKnown = true;
    if (result.error) {
      providerKnown = false;
      const fallback = await supabase
        .from('athletes')
        .select(`id, name, email, status, created_at, garmin_auth:has_garmin, group_id, groups!group_id(name)`)
        .eq('coach_id', coachId)
        .order('created_at', { ascending: false });
      athletes = fallback.data as unknown as RosterDbRow[] | null;
      error = fallback.error;
    } else {
      athletes = result.data as unknown as RosterDbRow[] | null;
      error = null;
    }

    if (error) throw error;

    // Test accounts (migration 201) leave the roster for other members; staff keep them.
    const hiddenTest = (await callerVisibility(supabase, auth.user)).hidden;
    if (hiddenTest.size) athletes = (athletes || []).filter((a: { id: string }) => !hiddenTest.has(a.id));

    // Transform data to include group name and last synced
    // Who was never let in: by the caller (behind a switch, lib/admin/not-let-in.ts).
    const view = await waitingView(supabase, auth.user);
    const transformedAthletes = athletes?.filter((athlete) => view(athlete.id) !== 'gone').map(athlete => ({
      id: athlete.id,
      name: view(athlete.id) === 'dash' ? HIDDEN_NAME : athlete.name,
      // Staff only — see the same split in GET /api/groups. The non-staff callers
      // of this route (academy, profile) use the id and the name.
      email: auth.user.isStaff && view(athlete.id) === 'open' ? athlete.email : null,
      status: athlete.status,
      groupName: athlete.groups?.name ? groupDisplayName(athlete.groups.name) : null,
      groupId: athlete.group_id,
      group_id: athlete.group_id,
      // On the core fallback the Strava columns were not read, so the source is
      // only known when Garmin is the one connected; otherwise it is unknown (null),
      // not a confident 'garmin'.
      dataSource: providerKnown
        ? (athlete.data_source || 'garmin')
        : (athlete.garmin_auth ? 'garmin' : null),
      isAcademy: !!athlete.is_academy,
      hasGarmin: !!athlete.garmin_auth,
      hasStrava: providerKnown ? !!athlete.strava_auth : null,
      stravaEnabled: providerKnown ? !!athlete.strava_enabled : null,
      onboardingStatus: athlete.onboarding_status || null,
      // The latest REAL sync stamp of a connected provider, or null when none is
      // recorded. It used to be `new Date()` for anyone connected: "synced just now".
      lastSynced: latestSync(
        athlete.garmin_auth ? athlete.garmin_last_sync_at : null,
        athlete.strava_auth ? athlete.strava_last_sync_at : null,
      ),
      createdAt: athlete.created_at,
    }));

    return NextResponse.json({ athletes: transformedAthletes || [], syncKnown });
  } catch (error) {
    console.error('Failed to fetch athletes:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to fetch athletes' },
      { status: 500 }
    );
  }
}

// POST - Create a new athlete invitation
export async function POST(request: Request) {
  try {
    const { denied, user: caller } = await requireStaff(request);
    if (denied) return denied;

    const supabase = createServerClient();
    // An invitation makes a new person of the club (`pack_manage_right`). The academy invites from its own screen (/api/academy/candidates).
    const refused = await refuseClubOnly(supabase, caller ?? {});
    if (refused) return NextResponse.json(refused.body, { status: refused.status });
    const body = await request.json();
    const { name, email, publicLink, groupId, sendEmail } = body;

    // Public link mode — generate a reusable token without creating an athlete record
    if (publicLink) {
      const inviteToken = randomBytes(16).toString('hex');

      // Store as a placeholder athlete entry so the token is valid when someone joins
      const { error } = await supabase
        .from('athletes')
        .insert({
          coach_id: DEMO_COACH_ID,
          name: 'Public Invite',
          email: `public-${inviteToken}@invite.madregot.app`,
          status: 'invited',
          invite_token: inviteToken,
        });

      if (error) throw error;

      const inviteLink = `${APP_URL}/join/${inviteToken}`;
      return NextResponse.json({ inviteLink });
    }

    if (!name || !email) {
      return NextResponse.json(
        { error: 'Name and email are required' },
        { status: 400 }
      );
    }
    if (hasStar(email)) return NextResponse.json({ error: STAR_HE, code: 'invalid-email' }, { status: 400 });

    // The owner's, approvers' and old coaches' powers come with the address, and this answer holds the join
    // link: only somebody with the approval right puts one on a row.
    if (!caller?.canApprove && await addressCarriesPowers(supabase, String(email))) return privilegedEmailResponse();

    const inviteToken = randomBytes(16).toString('hex');

    // Create athlete record with invited status. Store email normalized
    // (lowercase+trim) so it always matches the Google sign-in email later —
    // otherwise the user is treated as new and asked to re-register.
    // A named coach invite IS the approval — the coach deliberately chose this
    // person — so pre-approve it. They go active as soon as they connect, with
    // no second approval click. Only self-registrants (public link / academy
    // form / new Google sign-in) stay approved=false and wait in the queue.
    const { data: athlete, error } = await supabase
      .from('athletes')
      .insert({
        coach_id: DEMO_COACH_ID,
        name,
        email: email.toLowerCase().trim(),
        status: 'invited',
        approved: true,
        invite_token: inviteToken,
        ...(groupId ? { group_id: groupId } : {}),
      })
      .select(WRITTEN_COLUMNS)
      .single();

    // The address is on a row already. When that person was removed, an invite is not the way back.
    if (error?.code === '23505') {
      const { data: taken } = await supabase.from('athletes').select('status').eq('email', email.toLowerCase().trim()).maybeSingle();
      if ((taken as { status?: string } | null)?.status === REMOVED_STATUS) {
        return NextResponse.json({ error: REMOVED_USE_RESTORE, code: 'removed_use_restore' }, { status: 409 });
      }
    }
    if (error) throw error;

    // Generate invite link
    const inviteLink = `${APP_URL}/join/${inviteToken}`;

    // Somebody who already asked to join (the public form) is being let in by this
    // invite: close their request and mail them the link, as the entry queue would.
    // Without it they stayed "pending" with nothing sent (Yoav Shachaf, 2026-10-13).
    // A plain invite still hands the link to the coach to pass on, as before.
    const { data: asked, error: askedUnread } = await rowsAtAddress(supabase.from('signup_requests').select('id, email')
      .eq('status', 'pending').is('athlete_id', null), 'email', email.toLowerCase().trim());
    // The invite exists, so not a failure of the whole: say that nothing was mailed, and staff pass the link on.
    if (askedUnread) console.error('invite: open requests not read:', askedUnread.code ?? '');
    // …or the invite asked for it outright (People → "+ הזמנה", 2026-10-20): the same
    // personal-link mail an approval sends.
    const sync = asked.length || sendEmail === true
      ? await syncApprovedJoiner({ athleteId: athlete.id, approverEmail: caller?.athleteEmail || caller?.email || null, approverIsSuperUser: !!caller?.isSuperUser })
      : askedUnread ? { emailed: false, emailReason: 'failed' } : null;

    return NextResponse.json({
      athlete,
      inviteLink,
      ...(sync ? { emailed: sync.emailed, emailReason: sync.emailReason } : {}),
    });
  } catch (error) {
    // The code only: for an address that is on a row already, the database puts the address in the error.
    console.error('Failed to create athlete invitation:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to create invitation' },
      { status: 500 }
    );
  }
}

// PUT - Update athlete (group, status, etc.)
//
// Deliberately self-OR-staff rather than staff-only: this same handler serves
// the coach moving someone between groups AND an athlete picking their own group
// on /dashboard/profile. Athletes are limited to their own row and to `groupId`;
// `status` (activate/suspend) and `isAcademy` stay staff-only, or anyone could
// reinstate a suspended account or grant themselves academy access.
/** Somebody else changed their pack since it was read: nothing was written. As approving a request (/api/admin/group-change-requests). */
const movedMeanwhile = () => NextResponse.json({ error: 'moved-meanwhile', code: 'conflict' }, { status: 409 });

export async function PUT(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);

    const supabase = createServerClient();
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'invalid body' }, { status: 400 });
    }
    const { id, groupId, status, isAcademy } = body;

    if (!id) {
      return NextResponse.json(
        { error: 'Athlete ID is required' },
        { status: 400 }
      );
    }

    // A group change waiting for Saturday (#96): the member's own, from the profile,
    // or a coach's "from Saturday" in the pack sheet. A coach's move "from today" is
    // the immediate path below (and that cancels this). `null` cancels.
    if (body.pendingGroupId !== undefined) {
      if (auth.user.athleteId !== id && !auth.user.isStaff) {
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
      const groupId = body.pendingGroupId || null;
      // It goes into the filter below as text.
      if (groupId && !/^[\w-]+$/.test(String(groupId))) return NextResponse.json({ error: 'Unknown pack' }, { status: 400 });
      const edit = await personEdit(supabase, auth.user, id, { toGroupId: groupId, cancels: !groupId });
      if (edit.refused) return NextResponse.json(edit.refused.body, { status: edit.refused.status });
      const from = groupId ? groupChangeDate(israelToday()) : null;
      // An academy manager and a club member: the change and its audit row, and only from the pack the right was asked for.
      const saved = edit.clubPack
        ? await saveSaturday(supabase, { athleteId: id, toGroupId: groupId, day: from, from: edit.from, byAthleteId: auth.user.athleteId, byEmail: auth.user.email || null })
        : null;
      if (saved?.state === 'failed') throw saved.error;
      if (saved?.state === 'meanwhile') return movedMeanwhile();
      // The same move sent again (a retry, a second tap) writes nothing and tells nobody. Each UPDATE below
      // matches only while this move is not waiting yet: of two at once, the database lets one match.
      const write = () => supabase
        .from('athletes')
        .update({ pending_group_id: groupId, pending_group_from: from })
        .eq('id', id)
        .eq('coach_id', DEMO_COACH_ID);
      // Plain conditions, tried in turn, and not one `.or()`: that is run again on the row handed back, where the move already waits (see NOT_REMOVED).
      const tries = groupId
        ? [() => write().is('pending_group_id', null), () => write().neq('pending_group_id', groupId), () => write().is('pending_group_from', null)]
        : [write];
      let written: Array<{ id: string }> | null = saved?.state === 'saved' ? [{ id }] : [];
      let error: { message: string } | null = null;
      for (const attempt of saved ? [] : tries) {
        ({ data: written, error } = await attempt().select('id'));
        if (error || written?.length) break;
      }
      if (error) throw error;
      if (groupId && !written?.length) {
        const { data: now, error: nowError } = await supabase
          .from('athletes').select('pending_group_id, pending_group_from').eq('id', id).eq('coach_id', DEMO_COACH_ID).maybeSingle();
        if (nowError) throw nowError;
        if (!now) return NextResponse.json({ error: 'Athlete not in this club' }, { status: 403 });
        // What waits now, with the day it was first given.
        return NextResponse.json({
          pendingGroup: now.pending_group_id && now.pending_group_from ? { groupId: now.pending_group_id, from: now.pending_group_from } : null,
          alreadyWaiting: true,
        });
      }
      // Scheduled by somebody else: the member hears it now, not on Saturday.
      if (groupId && from && auth.user.athleteId !== id) {
        const scheduled = { athleteId: id, groupId, from, byAthleteId: auth.user.athleteId };
        after(() => notifyPackScheduled(supabase, scheduled));
      }
      return NextResponse.json({ pendingGroup: groupId ? { groupId, from } : null });
    }

    const requested = Object.entries({ groupId, status, isAcademy })
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k);
    const denial = denyAthleteWrite(
      { isStaff: auth.user.isStaff, athleteId: auth.user.athleteId },
      id,
      requested,
    );
    if (denial) {
      const { error, status: code } = athleteWriteError(denial);
      return NextResponse.json({ error }, { status: code });
    }

    // The academy's staff: the pack and the status of academy people, and nobody of the club into the academy (`pack_manage_right`).
    let clubPack = false;
    let onlyFrom: string | null = null;
    if (auth.user.isStaff) {
      const asked = { ...(groupId !== undefined ? { toGroupId: groupId || null } : {}), status: !!status, academy: isAcademy !== undefined };
      const edit = await personEdit(supabase, auth.user, id, asked);
      if (edit.refused) return NextResponse.json(edit.refused.body, { status: edit.refused.status });
      if (edit.clubPack) [clubPack, onlyFrom] = [true, edit.from];
    }

    // The other way back into the club: same rule as the restore button (entry-queue/remove).
    let statusOf: (ClubRunnerRow & { status?: string | null }) | null = null;
    if (status) {
      const { data: row, error: rowError } = await supabase.from('athletes').select('id, email, status, approved, role, extra_roles, is_super_user').eq('id', id).maybeSingle();
      if (rowError) throw rowError;
      // Who may change the status of whom, before anything is written.
      const refusal = row && statusRefusal(auth.user, id, row, status);
      if (refusal) return NextResponse.json(refusal, { status: 403 });
      const nobody = row && await leavesNobody(supabase, id, row, status);
      if (nobody) return NextResponse.json(nobody, { status: 400 });
      statusOf = row;
      if (row && status !== 'removed' && hasDeletedAddress(row)) return NextResponse.json({ error: DELETED_NO_RESTORE, code: 'deleted_account' }, { status: 409 });
      // Letting somebody in is an approval (/api/admin/approve), an admin's too: it also mails them and closes the request.
      if (status === 'active' && row && neverLetIn(row)) return NextResponse.json({ error: APPROVE_FIRST, code: 'approve_first' }, { status: 409 });
    }

    // In or out of the academy: who is told, read before the write. The value they already have
    // tells nobody, so a client that also calls the bulk route sends one message, not two.
    let academyChange: { name: string; joined: boolean; leavingCoaches: string[] } | null = null;
    let leaves = false;
    if (isAcademy !== undefined) {
      const { data: now, error: nowError } = await supabase
        .from('athletes').select('name, is_academy, academy_coach_id, approved, status').eq('id', id).eq('coach_id', DEMO_COACH_ID).maybeSingle();
      // Taking them out writes before the row does (below), so it needs to know that they are in this club.
      if (nowError && !isAcademy) throw nowError;
      if (nowError) console.warn('academy change not told, the row was not read:', errorCode(nowError));
      leaves = !isAcademy && !!now;
      if (now && !!now.is_academy !== !!isAcademy) {
        // Letting somebody in: an approved club member only, as members/bulk 'add'. They would be told they joined, and could not enter.
        if (isAcademy && (now.approved === false || ['removed', 'invited', 'disconnected'].includes(status || now.status))) {
          return NextResponse.json({ error: 'Not an approved club member', code: 'not_club_member' }, { status: 409 });
        }
        academyChange = {
          name: now.name || '',
          joined: !!isAcademy,
          leavingCoaches: isAcademy ? [] : await coachIdsOf(supabase, id, now.academy_coach_id ?? null).catch(() => []),
        };
      }
    }

    // A coach who leaves the club leaves their trainees first. Not all of them: nothing is written.
    if (status === 'removed') {
      const { data: ours, error: oursError } = await supabase.from('athletes').select('id, name').eq('id', id).eq('coach_id', DEMO_COACH_ID).maybeSingle();
      if (oursError) throw oursError;
      if (!ours) return NextResponse.json({ error: 'Athlete not in this club' }, { status: 403 });
      const stop = await releaseBeforeLeaving(supabase, { id, name: ours.name ?? null }, auth.user.athleteId);
      if (stop) return NextResponse.json(stop, { status: 500 });
      await endLeaveOnRecord(supabase, id, auth.user.athleteId);
    }

    // The pairing first and the flag last, as members/bulk: whatever fails they are still a member here, the answer is a
    // failure, nobody is told, and the same request again finishes it. One gap: when only the write of the row fails, the
    // coaches are unlinked already, so the request that finishes it tells the person and not those coaches.
    if (leaves && await applyAcademyMembership(supabase, id, false, { stopOnFailure: true })) {
      return NextResponse.json({ error: 'Failed to update athlete', code: 'academy_not_removed' }, { status: 500 });
    }

    // Out of the club, or back in it after leaving: an easy week does not go on from before (asked before the write). Another status changes nothing of it.
    let endEasy: (() => Promise<void>) | null = null;
    if (status) {
      const { data: was } = status === 'removed' ? { data: null } : await supabase.from('athletes').select('status').eq('id', id).eq('coach_id', DEMO_COACH_ID).maybeSingle();
      if (status === 'removed' || was?.status === 'removed') endEasy = await easyWeekEnds(supabase, id, auth.user.athleteId);
    }

    const updates: Record<string, unknown> = {};
    // The day they left goes with the status: written on the way out, cleared on the way back.
    if (status) Object.assign(updates, { status }, status === 'removed' ? await leavingDate(supabase, id) : BACK_IN);
    if (isAcademy !== undefined) updates.is_academy = isAcademy;

    // A new pack brings its history row, the watch check and the member's push with it.
    const { row: athlete, error, meanwhile } = await writeDated<{ row: Record<string, unknown> | null; error: unknown; meanwhile?: true }>(updates, (values) => groupId !== undefined
      ? writePackMove(supabase, {
          athleteId: id, toGroupId: groupId, byAthleteId: auth.user.athleteId, columns: WRITTEN_COLUMNS, alsoWrite: values,
          ...(clubPack ? { audited: { email: auth.user.email || null }, onlyFrom } : {}),
        })
      : supabase
          .from('athletes')
          .update(values)
          .eq('id', id)
          .eq('coach_id', DEMO_COACH_ID)
          .select(WRITTEN_COLUMNS)
          .maybeSingle()
          .then(({ data, error }) => ({ row: data as unknown as Record<string, unknown> | null, error })));

    if (error) throw error;
    if (meanwhile) return movedMeanwhile();
    // No row matched: the id is not an athlete of this club. A refusal, not a crash.
    if (!athlete) return NextResponse.json({ error: 'Athlete not in this club' }, { status: 403 });
    const nobodyLeft = statusOf && await keepSomebody(supabase, auth.user, id, statusOf, status);
    if (nobodyLeft) return NextResponse.json(nobodyLeft, { status: nobodyLeft.code === 'protected' ? 403 : 400 });
    if (status === 'removed') await endChatSession(id, supabase); // best effort, logged there

    await endEasy?.();
    // The joined-on stamp (see membership-server.ts).
    if (isAcademy) await applyAcademyMembership(supabase, id, true);
    if (leaves) await clearMark(supabase, id);
    if (academyChange) {
      const change = { athleteId: id, actorId: auth.user.athleteId, ...academyChange };
      after(() => notifyMembershipChange(supabase, change));
    }

    try {
      await syncClubFollows(supabase, id);
    } catch { /* best-effort — never break the athlete update itself */ }

    if (clubPack) delete athlete.email;
    // Written already: when who waits cannot be read, the answer hides and does not say "failed".
    const seen = athlete.approved === false ? await waitingView(supabase, auth.user).then((view) => view(id), () => 'dash' as const) : OPEN(id);
    return NextResponse.json({ athlete: seen === 'open' ? athlete : { ...athlete, name: HIDDEN_NAME, email: null } });
  } catch (error) {
    console.error('Failed to update athlete:', errorCode(error));
    return NextResponse.json(
      { error: 'Failed to update athlete' },
      { status: 500 }
    );
  }
}

// DELETE - Remove an athlete
export async function DELETE(request: Request) {
  try {
    const { denied, user } = await requireStaff(request);
    if (denied) return denied;

    const supabase = createServerClient();
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');

    if (!id) {
      return NextResponse.json(
        { error: 'Athlete ID is required' },
        { status: 400 }
      );
    }

    // Never allow deleting a protected account (e.g. the club/admin account).
    let { data: target, error: targetError } = await supabase
      .from('athletes')
      .select('email, approved, onboarding_status, strava_athlete_id, role, extra_roles, is_super_user')
      .eq('id', id)
      .eq('coach_id', DEMO_COACH_ID)
      .maybeSingle();
    if (targetError) {
      // A schema without onboarding_status: the target reads as an ordinary member.
      ({ data: target, error: targetError } = (await supabase.from('athletes').select('email, approved, strava_athlete_id, role, extra_roles, is_super_user').eq('id', id).eq('coach_id', DEMO_COACH_ID).maybeSingle()) as unknown as { data: typeof target; error: typeof targetError });
      // Not knowing who this is means not knowing their login: stop, rather than delete around it.
      if (targetError) throw targetError;
    }

    // Deleting a person is a club decision, not any staff session's (launch BL9 / N8a).
    if (!user || !mayDeleteAthlete(user, target ?? null)) {
      return NextResponse.json({ error: 'Not allowed to delete this athlete' }, { status: 403 });
    }

    if (isProtectedEmail(target?.email)) {
      return NextResponse.json(
        { error: 'This account is protected and cannot be deleted.' },
        { status: 403 }
      );
    }

    // An admin or a super user is not deleted (the role goes first), and nobody deletes themselves here (POST /api/account/delete).
    const refusal = deleteTargetRefusal(user, id, target ?? null);
    if (refusal) return NextResponse.json(refusal, { status: 403 });

    // Would the database refuse? Asked before the login goes, or the member would be left without one.
    if (target) {
      const block = await athleteDeleteBlock(supabase, id);
      if (block.error) throw new Error(`references not read: ${block.error}`);
      if (block.blocked) return NextResponse.json({ error: block.blocked, code: 'blocked' }, { status: 409 });
    }

    // The under-21 form is found by the address only. It may be somebody else's: nothing is deleted. Only an admin may
    // see those forms, so only an admin is told about them.
    const isAdmin = user.isSuperUser || hasRole(user, 'admin');
    const own21 = await youthFormsToErase(supabase, id, target ? [target.email] : []);
    if (own21.error) throw new Error(`under-21 forms not read: ${own21.error}`);
    if (own21.unsure) return NextResponse.json({ error: isAdmin ? SHARED_ADDRESS : ASK_ADMIN, code: 'blocked' }, { status: 409 });

    if (target) {
      const stop = await releaseBeforeLeaving(supabase, { id }, user.athleteId);
      if (stop) return NextResponse.json(stop, { status: 500 });
    }

    // The form (health answers, a parent's details), while the address is known: it fails → the person and the login stay.
    const youth = target ? await eraseYouthData(supabase, id, own21.forms) : { failed: [], erased: 0 };
    if (youth.failed.length) throw new Error(`youth data not erased: ${youth.failed.join('; ')}`);
    // No key ties these to the person's row, so they would stay. Before the login, for the same reason.
    const approvals = target && await eraseResultApprovals(supabase, id) && await eraseResultApprovals(supabase, id); // asked again once
    if (approvals) throw new Error(`not erased: ${approvals}`);
    // The files of a health declaration do not go with its rows. The same place, for the same reason.
    const health = target && await eraseHealthDeclarations(supabase, id) && await eraseHealthDeclarations(supabase, id); // asked again once
    if (health) throw new Error(`not erased: ${health}`);

    // Their login before the row (lib/admin/logins says why): it fails → the person is still there (a youth's forms
    // and health answers are already gone), try again. No target (wrong id, another coach's row) → the delete below
    // matches nothing, so no login goes.
    if (target) {
      const loginError = await removeOwnLogins(supabase, { id, email: target.email, strava_athlete_id: target.strava_athlete_id });
      if (loginError) throw new Error(`login not removed: ${loginError}`);
    }

    // The funnel card that pointed at this person is archived first (launch N16): deleting
    // the athlete left it live on the board, an applicant with no account behind it.
    // Best-effort, and harmless where the funnel tables are not there.
    try {
      await supabase
        .from('academy_candidates')
        .update({ archived_at: new Date().toISOString(), archived_reason: 'נדחה והוסר' })
        .eq('athlete_id', id)
        .is('archived_at', null);
    } catch { /* no funnel */ }

    const { error } = await supabase
      .from('athletes')
      .delete()
      .eq('id', id)
      .eq('coach_id', DEMO_COACH_ID);

    if (error) throw error;
    if (target) await eraseStoredIdsAfterDelete(supabase, id);
    if (target) await eraseSignInsAfterDelete(supabase, id, [target.email, stravaLoginEmail(target.strava_athlete_id)]);
    if (youth.erased) console.log(`[athletes] deleted ${id}: under-21 forms erased: ${youth.erased}`);

    return NextResponse.json({ success: true, ...(youth.erased && isAdmin ? { youthForms: youth.erased } : {}) });
  } catch (error) {
    console.error('Failed to delete athlete:', errorCode(error));
    if (isReferenceError(error)) return NextResponse.json({ error: UNKNOWN_BLOCK, code: 'blocked' }, { status: 409 });
    return NextResponse.json(
      { error: 'Failed to delete athlete' },
      { status: 500 }
    );
  }
}
