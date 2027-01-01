import { NextRequest, NextResponse } from 'next/server';
import { hasStar, STAR_HE } from '@/lib/signup';
import { createServerClient } from '@/lib/supabase/server';
import { isTestAccount } from '@/lib/athletes/test-accounts';
import { COACH_ID } from '@/lib/constants';
import { recordPackChange } from '@/lib/groups/pack-history';
import { israelToday } from '@/lib/utils';
import { syncClubFollows } from '@/lib/follows/club-sync';
import { mayActFor, resolveVerifiedCaller } from '@/lib/auth/self-or-staff';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { inviteTokenSpent, isPrivilegedEmail, privilegedEmailResponse } from '@/lib/auth/invite-token';
import { memberInOtherLetters } from '@/lib/auth/email-row';
import { nameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { NOT_REMOVED, accountNotActiveResponse } from '@/lib/auth/account-inactive';
import { errorCode } from '@/lib/errors/swallowed';
import { keepsPause } from '@/lib/auth/pause';

/**
 * Public sign-up / invite redemption. Deliberately NOT session-gated as a
 * whole: it runs before the athlete has an account to hold a session, so
 * requiring one would make joining the club impossible. Three paths, and only
 * one of them needed narrowing:
 *
 *  - With `inviteToken` — the token IS the credential, until its member has signed in
 *    once (lib/auth/invite-token). Unguessable, scoped to exactly one row, 404s when it
 *    doesn't match. After the first sign-in it writes nothing here, and naming another
 *    email is refused: the link never expires, so it used to be enough to take over a
 *    long-time member's account.
 *  - Token-less, no such email — an INSERT of a fresh row (status 'invited',
 *    approved false). Can't touch anyone else. Left open.
 *  - Token-less, email already on file — an UPDATE of that row, which is the
 *    one that needed gating (see `gateEstablishedMember`).
 *
 * A row staff REMOVED is refused on every path (403 `account_not_active`), before
 * anything is written or sent: removal keeps `approved` and the invite token, so
 * without this a removed member's old link let them straight back in.
 *
 * In all three, approval (/api/admin/approve) and not this route is what admits
 * anyone to the club.
 */

/** What the join screens show: they print `message` before `error`. */
const NOT_SAVED = 'משהו אצלנו לא עבד ולא הצלחנו לשמור. אפשר לנסות שוב בעוד רגע.';

/** The saved row as the client has always had it: `status` is read back only for the filter. */
function answered(row: { id: string; name: string; email: string; group_id: string | null } | null) {
  return row && { id: row.id, name: row.name, email: row.email, group_id: row.group_id };
}

/**
 * The token-less update path, narrowed to the state onboarding is actually in.
 *
 * That branch overwrites `name` and `group_id` (and, until 2026-11-21, `garmin_auth`) on whatever row
 * matches the email in the body — and the email is just a string the caller
 * picks. Ungated, a POST naming an existing member could repoint their Garmin
 * credentials at another account, which doesn't lock them out so much as start
 * feeding a stranger's runs into their training history.
 *
 * Open only while the row is not yet `active`: that's the state resolve-role
 * creates for a brand-new sign-up (resolve-role/route.ts:170) and the only one
 * /join/onboard is ever reached in. An already-active row means a signed-in
 * member — the in-app "connect Garmin" button on the profile page — who can
 * therefore be asked for their session.
 */
async function gateEstablishedMember(req: Request, athleteId: string): Promise<Response | null> {
  const { denied, caller } = await resolveVerifiedCaller(req);
  if (denied) return denied;
  if (!mayActFor(caller, athleteId)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  }
  return null;
}

/** Also for a row with staff rights nobody has entered yet: the way out is the same, write to the staff. */
const emailLockedResponse = () => NextResponse.json(
  { error: 'email-locked', message: 'אי אפשר להחליף מייל דרך קישור ההצטרפות. כתבו לצוות ונסדר.' },
  { status: 409 },
);

export async function POST(req: NextRequest) {
  try {
    // No `garminAuth` any more (2026-11-21): the Garmin credential is written by
    // the exchange routes themselves (lib/garmin/store-auth.ts) and never
    // round-trips through the browser. A body that still carries one is ignored.
    const { inviteToken, name, email, groupId, weekStartDay } = await req.json();

    const supabase = createServerClient();

    // If inviteToken provided, update existing athlete record
    if (inviteToken) {
      const { data: athlete, error: findError } = await supabase
        .from('athletes')
        .select('id, email, name, is_academy, approved, garmin_auth, status, group_id')
        .eq('invite_token', inviteToken)
        .single();

      if (findError || !athlete) {
        return NextResponse.json(
          { error: 'Invalid or expired invite link' },
          { status: 404 }
        );
      }
      if (athlete.status === 'removed') return accountNotActiveResponse();

      const wantedEmail = email ? String(email).toLowerCase().trim() : '';
      const changesEmail = !!wantedEmail && wantedEmail !== (athlete.email || '').toLowerCase().trim();

      // The member already signed in: this link changes nothing on their row — not the email
      // (it decides who the account belongs to), and not the name, pack, week or status either.
      // The app has its own signed-in routes for those. The same email, or none, still
      // answers success so an old open tab goes on to the code sign-in; no member details
      // come back with it.
      if (await inviteTokenSpent(supabase, athlete.id)) {
        if (changesEmail) {
          return emailLockedResponse();
        }
        return NextResponse.json({ success: true, alreadyJoined: true });
      }
      // The owner's and approvers' powers come with the address on the row (lib/auth-session),
      // and the Strava step of the join opens a session without proving the address. So nobody
      // may type one of those in.
      if (changesEmail && isPrivilegedEmail(wantedEmail)) return privilegedEmailResponse();
      if (changesEmail && hasStar(wantedEmail)) return NextResponse.json({ error: 'invalid-email', code: 'invalid-email', message: STAR_HE }, { status: 400 });
      // Nor move a row that gives staff rights to another address: a code to that address would open it.
      if (changesEmail && await rowGivesMore(supabase, athlete.id, null)) return emailLockedResponse();

      // The club's roster is in English letters, as on the join form. A name that is there already stays as it is, and the
      // academy takes a Hebrew one (lib/names/latin formNameProblem).
      if (name && !athlete.is_academy && nameProblem(name) === 'not-latin' && normalizeDisplayName(name) !== normalizeDisplayName(athlete.name)) {
        return NextResponse.json({ error: 'name-not-latin', code: 'name-not-latin', message: 'השם באנגלית, כמו ב-Strava — למשל Dana Levi' }, { status: 400 });
      }

      // Connecting a watch does not grant access — only coach approval flips a
      // user to 'active' (/api/admin/approve). Academy join links are issued
      // AFTER approval (approved=true) so they stay active here; a not-yet-
      // approved invite waits in the pending queue. Gate on explicit false so
      // legacy rows with a null 'approved' keep working.
      // Not `encryptedAuth ? … : 'google_authed'`: an athlete whose watch is
      // ALREADY connected walks through this same flow (the join screen shows
      // Garmin as connected and posts no credentials), and writing
      // 'google_authed' over their 'garmin_authed' would report them as
      // watch-less in User Manager's Garmin filter while the credential is
      // still sitting on the row. Onboarding status only ever moves forward.
      const updateData: Record<string, any> = {
        onboarding_status: athlete.garmin_auth ? 'garmin_authed' : 'google_authed',
      };
      if (athlete.approved !== false && !(await keepsPause(supabase, athlete.status))) updateData.status = 'active';
      if (name) updateData.name = name;
      if (wantedEmail) updateData.email = wantedEmail;
      if (groupId) updateData.group_id = groupId;
      // The member's own week boundary, chosen on the same sign-up screen as the
      // pace group (migration 119). Written here rather than left to a later visit to
      // the profile, because it decides how every weekly number they are shown from
      // now on is cut. Checked against 0/1 rather than coerced, so a junk body leaves
      // the column alone instead of writing a day nobody picked. Not a new surface:
      // same row, same gate.
      if (weekStartDay === 0 || weekStartDay === 1) updateData.week_start_day = weekStartDay;

      const { data: updated, error: updateError } = await supabase
        .from('athletes')
        .update(updateData)
        .eq('id', athlete.id)
        .or(NOT_REMOVED)
        .select('id, name, email, group_id, status') // status: see NOT_REMOVED
        .maybeSingle();

      if (!updateError && !updated) return accountNotActiveResponse(); // removed since the read
      if (updateError) {
        console.error('connect: the account was not saved:', errorCode(updateError));
        return NextResponse.json({ error: 'Failed to save connection', message: NOT_SAVED }, { status: 500 });
      }

      // Best effort inside: a row that was not written never fails the sign-in.
      if (groupId) await recordPackChange(supabase, { athleteId: athlete.id, fromGroupId: athlete.group_id ?? null, toGroupId: groupId, fromDate: israelToday(), by: 'self' });

      try {
        await syncClubFollows(supabase, athlete.id);
      } catch { /* best-effort — never break the connect flow itself */ }

      // "New user" means new: a member who is already in walking the join screen again (a
      // second invite link, a re-connect) is not news to the admin inbox. Nor is an approved one
      // on the way in: the mail says "waiting for approval", and nobody has to approve them.
      if (athlete.status !== 'active' && athlete.approved === false) {
        try {
          const { notifyAdminNewUser } = await import('@/lib/email');
          if (!(await isTestAccount(supabase, athlete.id))) await notifyAdminNewUser({ name: updated?.name || email, email: updated?.email || email, onboardingStatus: updateData.onboarding_status, hasGarmin: !!athlete.garmin_auth });
        } catch {}
      }
      return NextResponse.json({ success: true, athlete: answered(updated) });
    }

    // No token — create new athlete (onboard flow from main page sign-in)
    if (!name || !email) {
      return NextResponse.json({ error: 'name and email are required' }, { status: 400 });
    }

    // The token-less path writes the row named by `email` — a string the caller picks. Since
    // 2026-11-22 it needs a verified session that OWNS that address (or is already linked to
    // the row): /join/onboard, its only caller, is reached from /auth/resolve after a Supabase
    // sign-in and sends its bearer. Before, anyone could rename, regroup, re-mark onboarding
    // and (approved null) ACTIVATE another applicant's pending row, read back its id/email,
    // and fire the admin "new user" mail and the follow sync — all by naming an address.
    // Invite redemption (above) is unaffected: the token is the credential.
    if (!req.headers.get('authorization')) {
      return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 });
    }
    const { denied: unverified, caller } = await resolveVerifiedCaller(req);
    if (unverified) return unverified;
    const wantedEmail = String(email).toLowerCase().trim();
    const ownEmail = (caller.email || '').toLowerCase().trim();

    // Check if athlete already exists by email
    const { data: exact, error: readError } = await supabase
      .from('athletes')
      .select('id, group_id, approved, status, garmin_auth')
      .eq('email', email.toLowerCase())
      .maybeSingle();
    let existing = exact;
    if (!existing && !readError) {
      // The same address in other letters is that member (`signin_any_case`, lib/auth/email-row). Two of them: nobody,
      // and no row is added beside them.
      const other = await memberInOtherLetters(supabase, wantedEmail);
      if (other === 'many') return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      if (other) {
        const { data, error } = await supabase.from('athletes').select('id, group_id, approved, status, garmin_auth').eq('id', other.id).maybeSingle();
        if (error || !data) throw error ?? new Error('member not read');
        existing = data;
      }
    }

    // The pace group is OPTIONAL at sign-up — a new athlete may register without
    // one, and the coach assigns/adjusts it later. (group_id is nullable.)

    if (existing) {
      if (existing.status === 'active') {
        const denied = await gateEstablishedMember(req, existing.id);
        if (denied) return denied;
      } else if (!(ownEmail && ownEmail === wantedEmail) && caller.athleteId !== existing.id) {
        // Someone else's pending row: refused exactly like an unknown address would be by
        // the insert check below — same status, same body, nothing written, nothing sent.
        return NextResponse.json({ error: 'forbidden' }, { status: 403 });
      }
      if (existing.status === 'removed') return accountNotActiveResponse();

      const updatePayload: Record<string, any> = {
        name,
        // Same forward-only rule as the invite branch above: a returning member
        // signing in again must not be demoted to 'google_authed'.
        onboarding_status: existing.garmin_auth ? 'garmin_authed' : 'google_authed',
        ...(groupId ? { group_id: groupId } : {}),
        ...(weekStartDay === 0 || weekStartDay === 1 ? { week_start_day: weekStartDay } : {}),
      };
      // Self-onboarding must not activate an unapproved user — coach approval
      // owns the active flip. Legacy rows (approved null) keep going active.
      if (existing.approved !== false && !(await keepsPause(supabase, existing.status))) updatePayload.status = 'active';

      const { data: updated, error: updateError } = await supabase
        .from('athletes')
        .update(updatePayload)
        .eq('id', existing.id)
        .or(NOT_REMOVED)
        .select('id, name, email, group_id, status') // status: see NOT_REMOVED
        .maybeSingle();

      if (!updateError && !updated) return accountNotActiveResponse();
      if (updateError) {
        console.error('connect: the account was not saved:', errorCode(updateError));
        return NextResponse.json({ error: 'Failed to save connection', message: NOT_SAVED }, { status: 500 });
      }

      // Best effort inside: a row that was not written never fails the sign-in.
      if (groupId) await recordPackChange(supabase, { athleteId: existing.id, fromGroupId: existing.group_id ?? null, toGroupId: groupId, fromDate: israelToday(), by: 'self' });

      try {
        await syncClubFollows(supabase, existing.id);
      } catch { /* best-effort — never break the connect flow itself */ }

      // Same as the invite branch: an active member signing in again is not a new user.
      if (existing.status !== 'active' && existing.approved === false) {
        try {
          const { notifyAdminNewUser } = await import('@/lib/email');
          if (!(await isTestAccount(supabase, existing.id))) await notifyAdminNewUser({ name: updated?.name || email, email: updated?.email || email, onboardingStatus: updatePayload.onboarding_status, hasGarmin: !!existing.garmin_auth });
        } catch {}
      }
      return NextResponse.json({ success: true, athlete: answered(updated) });
    }

    // A new row only for the caller's own address (no pre-registering someone else's).
    if (!(ownEmail && ownEmail === wantedEmail)) {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }

    // Create new athlete — a brand-new public sign-up. Start pending (not
    // 'active') and unapproved; the coach approves in Settings, which flips
    // status to 'active'. Previously this inserted status='active', letting
    // self-registrants bypass approval entirely.
    const insertPayload: Record<string, any> = {
      coach_id: COACH_ID,
      name,
      email: email.toLowerCase(),
      status: 'invited',
      approved: false,
      onboarding_status: 'google_authed',
      ...(groupId ? { group_id: groupId } : {}),
      ...(weekStartDay === 0 || weekStartDay === 1 ? { week_start_day: weekStartDay } : {}),
    };

    const { data: created, error: createError } = await supabase
      .from('athletes')
      .insert(insertPayload)
      .select('id, name, email, group_id')
      .single();

    if (createError) {
      return NextResponse.json({ error: 'Failed to create athlete' }, { status: 500 });
    }

    try {
      await syncClubFollows(supabase, created.id);
    } catch { /* best-effort — never break the connect flow itself */ }

    try {
      const { notifyAdminNewUser } = await import('@/lib/email');
      await notifyAdminNewUser({ name, email, onboardingStatus: insertPayload.onboarding_status, hasGarmin: false });
    } catch {}
    return NextResponse.json({ success: true, athlete: created });
  } catch (error: any) {
    return NextResponse.json(
      { error: 'Internal error' },
      { status: 500 }
    );
  }
}
