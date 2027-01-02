import { mailPerson } from '@/lib/onboarding/mail-person';
import { copySignupGender } from '@/lib/join/copy-gender';
import { errorCode } from '@/lib/errors/swallowed';
import { NextResponse } from 'next/server';
import { accountOfRequest, forgetDeclinedPassword } from '@/lib/join-flow/account';
import { carryAppleSubToAthlete } from '@/lib/auth/apple-signup';
import { BACK_IN, writeDated } from '@/lib/admin/leaving-date';
import { removedBackInRefusal } from '@/lib/admin/member-status';
import { randomBytes } from 'crypto';
import { createServerClient } from '@/lib/supabase/server';
import { APP_URL, COACH_ID } from '@/lib/constants';
import { authError, requireSession } from '@/lib/auth-session';
import { ONBOARDING_V2_FOR_ALL, joinLinkV2 } from '@/lib/install/flag';
import { whatsappNumber } from '@/lib/email/academy-new-applicant';

/**
 * The name and phone the v2 form asked for (migration 131), for the queue's
 * WhatsApp send. Its own read so a database without the columns yet answers
 * "none" instead of failing the approval.
 */
async function contactOf(supabase: ReturnType<typeof createServerClient>, id: string) {
  const { data, error } = await supabase.from('signup_requests').select('full_name, phone').eq('id', id).maybeSingle();
  if (error || !data) return {};
  return { fullName: data.full_name ?? null, whatsapp: whatsappNumber(data.phone) };
}
import { notifyUserApproved, notifyRegistrationApproved } from '@/lib/email';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { notifyAthlete } from '@/lib/push';
import { approvalCopy } from '@/lib/notifications/copy';
import { recordPackChange } from '@/lib/groups/pack-history';
import { groupDisplayName, israelToday } from '@/lib/utils';
import { placeholderNameFromEmail } from '@/lib/signup';
import { nameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { reopenForInvite } from '@/lib/auth/account-inactive';
import { keepsPause } from '@/lib/auth/pause';
import { isRejectReason, withoutReasonColumns } from '@/lib/signup-decisions';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { sendWaitingAfterApproval } from '@/lib/watch/after-approval';
import { appApprovalMail } from '@/lib/onboarding/app-mail';
import { approvedAppLink } from '@/lib/onboarding/app-link';
import { askWhereFirst } from '@/lib/academy/also-academy';
import { requestMark } from '@/lib/onboarding/request-mark';
import { releaseFromMaintenance } from '@/lib/maintenance-release';

export const dynamic = 'force-dynamic';
// The workouts that waited for the approval go to the watch after the answer (lib/watch/after-approval.ts).
export const maxDuration = 300;

/**
 * POST /api/admin/registrations/approve
 * Body: { id, action?: 'approve' | 'reject', groupId?: string | null, reasonCode?: RejectReason }
 *
 * Approving a signup_request (migration 083) is the moment the applicant becomes
 * an athlete: it creates the row, mints an invite token, and mails them the
 * /join/{token} link that asks for their name and watch. Rejecting only stamps
 * the request: no athlete row is created, and nothing is mailed from here. With
 * the switch for that mail on, cron/tick mails one answer after the undo time
 * (lib/onboarding/declined-mail). `reasonCode` 'spam' or 'duplicate' = no mail; no
 * code is an ordinary "no".
 *
 * `shownEmail`: the address on the approver's screen. The applicant may have corrected it since: then 409 `request-changed`
 * and nothing is approved. Not sent = as before.
 * `shownMark`: the same check for a screen that shows no address, with the mark its list gave (lib/onboarding/request-mark).
 * `release`: also let them through the maintenance window, as /api/admin/approve does (same guard). For the card of somebody
 * who already had a row here; the answer then carries `released` and `maintenance`.
 *
 * `place`: 'club' or 'academy', the answer to 409 `waits_for_academy` (lib/academy/also-academy).
 *
 * `groupId` lets the approver set or correct the group in the same action as
 * approving, and it is REQUIRED: approving without a resolvable group is a 400
 * (`group-required` / `group-invalid`). See the check below for why.
 *
 * This does NOT reuse /api/admin/approve: that route flips `approved` on an
 * existing athlete row, and here there isn't one yet. The two must stay in step
 * on what approval implies (approved / approved_at / approved_by / status).
 */
function approvedRosterName(req: { email: string; full_name?: string | null }): string {
  const typed = (req.full_name || '').trim();
  return typed && nameProblem(typed) === null ? normalizeDisplayName(typed) : placeholderNameFromEmail(req.email);
}

const requestChanged = () =>
  NextResponse.json({ error: 'request-changed', message: 'הפרטים בבקשה השתנו עכשיו. כדאי לרענן ולבדוק אותה שוב.' }, { status: 409 });

export async function POST(request: Request) {
  try {
    const auth = await requireSession(request);
    if (!auth.ok) return authError(auth);

    // Authoritative gate. The UI also hides the buttons, but that is cosmetic.
    // Off the session (which also counts `is_approver`, migration 084), not
    // recomputed from the address — see the GET beside this for what that cost.
    const approverEmail = auth.user.email;
    if (!auth.user.canApprove) {
      return NextResponse.json({ error: 'You are not authorized to approve registrations.' }, { status: 403 });
    }

    const body = (await request.json().catch(() => ({}))) as {
      id?: string;
      action?: 'approve' | 'reject';
      groupId?: string | null;
      reasonCode?: unknown;
      shownEmail?: unknown;
      shownMark?: unknown;
      release?: unknown;
      place?: unknown;
    };
    const { id } = body;
    const action = body.action || 'approve';
    if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 });

    const reason = action === 'reject' ? body.reasonCode ?? null : null;
    if (reason !== null && !isRejectReason(reason)) return NextResponse.json({ error: 'bad-reason', code: 'bad-reason' }, { status: 400 });

    const supabase = createServerClient();

    const { data: reqRow, error: findError } = await supabase
      .from('signup_requests')
      .select('id, email, group_id, status, athlete_id, full_name, notify_email, invite_token')
      .eq('id', id)
      .maybeSingle();
    if (findError) throw findError;
    if (!reqRow) return NextResponse.json({ error: 'Registration not found' }, { status: 404 });

    // Idempotent: two approvers on their phones at once, or a double-tap, must
    // not create a second athlete row or send a second link.
    if (reqRow.status !== 'pending') {
      return NextResponse.json({ ok: true, alreadyHandled: reqRow.status });
    }

    if (action === 'reject') {
      const patch = { status: 'rejected', rejected_at: new Date().toISOString(), rejected_by: approverEmail || null, ...(reason ? { decision_reason: reason } : {}) };
      const decline = (values: Record<string, unknown>) => supabase.from('signup_requests').update(values).eq('id', id).eq('status', 'pending').select('id');
      let { data: declined, error } = await decline(patch);
      // Before migration 240: the decision stands without its reason (and then no mail goes out at all).
      if (reason && isMissingColumn(error)) ({ data: declined, error } = await decline(withoutReasonColumns(patch)));
      if (error) throw error;
      if (!declined?.length) {
        // Somebody else decided between the read above and this write: their decision, not "declined".
        const { data: now, error: nowError } = await supabase.from('signup_requests').select('status').eq('id', id).maybeSingle();
        if (nowError) throw nowError;
        return NextResponse.json({ ok: true, alreadyHandled: now?.status ?? 'missing' });
      }
      await forgetDeclinedPassword(supabase as never, reqRow.email);
      return NextResponse.json({ ok: true, status: 'rejected' });
    }

    if (typeof body.shownEmail === 'string' && body.shownEmail && body.shownEmail !== reqRow.email) return requestChanged();
    if (typeof body.shownMark === 'string' && body.shownMark) {
      const mark = requestMark(reqRow);
      if (mark && mark !== body.shownMark) return requestChanged();
    }

    // The approver's correction wins over what the applicant picked. `undefined`
    // means "leave as submitted", which is why this tests for the key rather than
    // for truthiness.
    const requestedGroupId = 'groupId' in body ? body.groupId ?? null : reqRow.group_id;

    // ── A GROUP IS MANDATORY TO APPROVE ──────────────────────────────────────
    //
    // Most applicants pick "לא בטוח/ה" and arrive with group_id NULL, so this is
    // the common case, not an edge one. Approving without a group used to be
    // allowed and it produced a member who belongs to nothing: no band pace, no
    // group plan, invisible in every group-scoped screen — and nothing anywhere
    // that says they need fixing, because from the queue's point of view they were
    // handled. Assigning the group has to happen at the approval, so the gate is
    // here rather than only in the UI.
    if (!requestedGroupId) {
      return NextResponse.json(
        { error: 'group-required', message: 'צריך לשייך דבוקה לפני אישור.' },
        { status: 400 },
      );
    }

    const { data: group, error: groupNotRead } = await supabase
      .from('groups')
      .select('id, name')
      .eq('id', requestedGroupId)
      .eq('coach_id', COACH_ID)
      .maybeSingle();
    if (groupNotRead) throw groupNotRead;

    // A group id that does not resolve — a stale id, or one belonging to another
    // coach — is a failure, NOT a fallback to "no group". This used to silently
    // null it out and approve anyway, which is the same broken member as above but
    // arrived at while the caller believed it had set a group.
    if (!group) {
      return NextResponse.json(
        { error: 'group-invalid', message: 'הדבוקה שנבחרה לא נמצאה.' },
        { status: 400 },
      );
    }

    const groupId: string = group.id;
    const groupName: string | null = group.name ? groupDisplayName(group.name) : null;

    // The account this would let in, found as below, before the request is claimed.
    const notByThem = await removedBackInRefusal(supabase, auth.user, { id: reqRow.athlete_id, email: reqRow.email });
    if (notByThem) return NextResponse.json(notByThem, { status: 403 });

    // The same person also waits for the academy: whoever approves says where they belong (`place`), before anybody is let in.
    const first = await askWhereFirst(supabase, { requestId: id, athleteId: reqRow.athlete_id }, body.place, auth.user);
    if (first) return first;

    const token = randomBytes(16).toString('hex');
    const nowIso = new Date().toISOString();

    // status stays 'invited', NOT 'active': they have not finished registering.
    // /api/athletes/connect flips it to active when they complete /join/{token},
    // and it only does that because `approved` is true here.
    const insertPayload: Record<string, unknown> = {
      coach_id: COACH_ID,
      // The name they typed on /register when it is a usable roster name (Latin
      // letters, lib/names/latin), else placeholderNameFromEmail(): /join/{token}
      // asks again either way. It used to be the placeholder even when the form
      // had a real name, so /join came up blank (2026-10-10, Ofer's own test).
      name: approvedRosterName(reqRow as { email: string; full_name?: string | null }),
      email: reqRow.email,
      status: 'invited',
      invite_token: token,
      approved: true,
      approved_at: nowIso,
      approved_by: approverEmail || null,
      group_id: groupId,
    };

    // ── CLAIM THE REQUEST FIRST (Q-178) ──────────────────────────────────────
    //
    // Two approvers tapping at once (or a double tap) both read `pending` above. The
    // close at the end was conditional but its row count went unchecked, so BOTH went
    // on: both wrote the athlete — the second overwriting the first's invite_token — and
    // both mailed, so the applicant got two mails and the first one's /join link was
    // dead. Now the pending → approved flip comes first, conditional, and only the
    // request whose write lands goes on; the other answers like a replay. If the athlete
    // write then fails, the claim is handed back (to `pending`) so it can be tried again.
    const { data: claimed, error: claimError } = await supabase
      .from('signup_requests')
      .update({
        status: 'approved',
        approved_at: nowIso,
        approved_by: approverEmail || null,
        invite_token: token,
        group_id: groupId,
      })
      .eq('id', id)
      .eq('status', 'pending')
      // The applicant may correct a waiting request (lib/onboarding/signup-correction): the account and
      // the mail below use the address read above, so an address changed since then is not approved.
      .eq('email', reqRow.email)
      .select('id')
      .maybeSingle();
    if (claimError) throw claimError;
    if (!claimed) {
      const { data: now } = await supabase.from('signup_requests').select('status').eq('id', id).maybeSingle();
      if ((now as { status?: string } | null)?.status === 'pending') {
        return requestChanged();
      }
      return NextResponse.json({ ok: true, alreadyHandled: (now as { status?: string } | null)?.status || 'approved' });
    }
    const unclaim = async () => {
      const { error } = await supabase
        .from('signup_requests')
        .update({
          status: 'pending',
          approved_at: null,
          approved_by: null,
          invite_token: (reqRow as { invite_token?: string | null }).invite_token ?? null,
          group_id: reqRow.group_id ?? null,
        })
        .eq('id', id)
        .eq('status', 'approved')
        .eq('invite_token', token);
      if (error) console.error('registration approve: could not hand the claim back:', errorCode(error));
    };

    // ── IS THERE ALREADY AN ATHLETE ROW FOR THIS PERSON? ─────────────────────
    //
    // Two ways there can be, and both end up in the same branch:
    //
    //  - `signup_requests.athlete_id` is set, because the row CREATED the request.
    //    A Strava sign-in queues itself that way (src/lib/signup-queue.ts) — the
    //    account exists, waiting on the AccessBlocked screen.
    //  - the insert collides on the address (23505 on athletes.email, migration
    //    079): they came in through another door — a Google/Strava login, the
    //    academy form — between registering here and being approved.
    //
    // It matters beyond bookkeeping. Someone who ALREADY has a way to sign in does
    // not need /join/{token} at all: the only things that flow would still collect
    // are a name they gave Strava and a group this approval just set. So approving
    // them ACTIVATES them outright, and the whole join works with no mail in it —
    // which is the point, since the club's sender is not verified yet. A form
    // applicant has neither a name nor a watch, so they stay 'invited' until they
    // finish /join, exactly as before.
    const readAthlete = async (column: 'id' | 'email', value: string) => {
      const { data, error } = await supabase
        .from('athletes')
        // PRESENCE only (has_strava, migration 165): the OAuth credential is never read.
        .select('id, name, status, group_id, strava_auth:has_strava')
        .eq(column, value)
        .maybeSingle();
      // Not read is not "no account": a second one would be made for the same person.
      if (error) throw error;
      return (data || null) as { id: string; name: string | null; status?: string | null; group_id: string | null; strava_auth: boolean | null } | null;
    };

    let existing: Awaited<ReturnType<typeof readAthlete>> = null;
    let athleteId: string | undefined;
    // Whether this approval also let them straight in. Reported back, because the
    // queue's whole "copy the link and WhatsApp it" flow is pointless for them.
    let activated = false;

    try {
      existing = reqRow.athlete_id ? await readAthlete('id', reqRow.athlete_id) : null;

      if (!existing) {
        const { data: athlete, error: insertError } = await supabase
          .from('athletes')
          .insert(insertPayload)
          .select('id')
          .single();
        athleteId = athlete?.id as string | undefined;
        if (insertError) {
          if (insertError.code !== '23505') throw insertError;
          existing = await readAthlete('email', reqRow.email);
          if (!existing) throw insertError;
        }
      }

      if (existing) {
        athleteId = existing.id;
        // Somebody who is in their waiting account already comes in with it, as a Strava sign-in does (`join_account_first`).
        const own = existing.strava_auth ? null : await accountOfRequest(supabase as never, reqRow);
        const inAccount = own?.id === existing.id;
        activated = !!existing.strava_auth || inAccount;
        const values = {
          approved: true,
          approved_at: nowIso,
          approved_by: approverEmail || null,
          invite_token: token,
          group_id: groupId,
          // The account was opened before anybody typed a name.
          ...(inAccount ? { name: approvedRosterName(reqRow as { email: string; full_name?: string | null }) } : {}),
          // Not written when they are NOT connected: an academy applicant adopted
          // here still owes us a watch, and 'active' would end the onboarding
          // before it started.
          ...(activated ? { status: 'active', ...BACK_IN } : {}),
          // Where only staff end a pause, this is staff ending it: the link must let them in.
          ...(!activated && await keepsPause(supabase, existing.status) ? { status: 'invited' } : {}),
        };
        const row = (v: Record<string, unknown>) => supabase.from('athletes').update(v).eq('id', existing!.id);
        // First on the condition that they are not approved yet, so that it is known whether this request let them in
        // (/api/admin/approve may have, a moment ago). If not, the same write without the condition.
        const letIn = await writeDated(values, (v) => row(v).not('approved', 'is', true).select('id'));
        if (letIn.error) throw letIn.error;
        const thisLetThemIn = !!letIn.data?.length;
        if (!thisLetThemIn) {
          const { error: athleteUpdateError } = await writeDated(values, (v) => row(v));
          if (athleteUpdateError) throw athleteUpdateError;
        }
        // Removed once, approved again now: the link mailed below must let them in.
        if (!activated && existing.status === 'removed') await reopenForInvite(supabase, { id: existing.id });
        // Out or paused until now, and let back by a link they have not opened yet: nothing goes to their watch before they do.
        const backByLink = !activated && (existing.status === 'removed' || 'status' in values);
        if (thisLetThemIn && !backByLink) sendWaitingAfterApproval(existing.id);
        // Best effort inside: a row that was not written never fails the approval.
        await recordPackChange(supabase, { athleteId: existing.id, fromGroupId: existing.group_id ?? null, toGroupId: groupId, fromDate: israelToday(), by: 'coach' });
      }
    } catch (athleteWriteError) {
      // The request must stay pending if the athlete write failed, so it can be tried again.
      await unclaim();
      throw athleteWriteError;
    }

    // The request was closed by the claim above; the athlete it now belongs to goes on it.
    // A row this approval took over (it existed already) is not this request's to sign in
    // to from the status poll: the grant is marked used, so only sign-in by code gets in.
    if (athleteId) {
      const link = (patch: Record<string, unknown>) => supabase.from('signup_requests').update(patch).eq('id', id);
      let { error: linkError } = await link({ athlete_id: athleteId, ...(existing ? { status_grant_used_at: nowIso } : {}) });
      // Pre-189 there is no grant column (and no status secret, so no poll to mint on): link alone.
      if (linkError && existing && (linkError.code === 'PGRST204' || linkError.code === '42703')) {
        ({ error: linkError } = await link({ athlete_id: athleteId }));
      }
      if (linkError) console.error('registration approve: athlete_id not linked:', errorCode(linkError));
    }

    // Sign in with Apple joiner (migration 422): the verified sub captured at signup goes
    // onto the athlete, unless another athlete already holds it. Never fails the approval.
    if (athleteId) await carryAppleSubToAthlete(supabase, id, athleteId);

    // What they picked on the website's form, only onto the account this approval opened. Never fails it either.
    if (!existing) await copySignupGender(supabase, id, athleteId);

    // Approved is not yet in while a maintenance window is open. Never fails the approval: the card keeps its release button.
    let letThrough: { released: boolean; maintenance: boolean } | null = null;
    if (body.release === true && existing) {
      letThrough = { released: false, maintenance: false };
      try {
        const outcome = await releaseFromMaintenance({ id: existing.id, email: reqRow.email });
        letThrough = { released: outcome.released, maintenance: outcome.on };
      } catch (releaseErr) {
        console.error('registration approve: not released from maintenance:', errorCode(releaseErr));
      }
    }

    // Isolated: the approval is already committed, and a Resend outage must not undo
    // it or make the queue look like nothing happened. If this fails, the link is
    // still on the row and can be re-sent (or copied out of the queue).
    //
    // `emailed` used to be a guess dressed as a fact — true unless something threw,
    // and nothing threw, because Resend's SDK resolves refusals as `{ error }`. So the
    // queue reported a link delivered to somebody who never got one. It is now
    // whatever the one send path actually observed, and the refusal itself travels out
    // as `emailReason`, because "Resend won't send to that address from this sender"
    // is not something anyone can guess from "failed".
    let emailed = false;
    let emailReason: string | null = null;
    // Onboarding v2 (lib/install/flag): the new mail and a link that opens the new
    // guide, while it is tried — whenever the super user is the one approving.
    const v2 = ONBOARDING_V2_FOR_ALL || !!auth.user.isSuperUser;

    if (isSyntheticAuthEmail(reqRow.email)) {
      // There is no address to send to. They signed in with Strava, so the one on
      // the row is `strava_1234@strava.madregot.local` — ours, not theirs. Calling
      // Resend with it would produce a refusal that reads on the queue as a delivery
      // problem to go and fix, when the truth is that nothing needed sending: this
      // person is already inside (see `activated`) and got a push instead.
      //
      // …unless they left a real address on the waiting screen (notify_email,
      // migration 140): an iPhone Safari tab can't take a push, and they are the
      // members who waited and were lost. The same "you're in" mail as
      // /api/admin/approve sends them.
      const left = (reqRow as { notify_email?: string | null }).notify_email;
      if (left) {
        const mail = await notifyUserApproved({ name: existing?.name || reqRow.full_name || '', email: left, groupName, via: 'strava', gender: (await mailPerson(supabase as never, athleteId, id)).gender, appLink: await approvedAppLink(supabase as never, athleteId) });
        emailed = mail.ok;
        emailReason = mail.ok ? null : mail.code;
      } else {
        emailReason = 'no-address';
      }
    } else {
      const person = await mailPerson(supabase as never, athleteId, id);
      const mail = await notifyRegistrationApproved({
        email: reqRow.email,
        token,
        groupName,
        athleteId: athleteId || null,
        signupRequestId: id,
        v2,
        name: person.name || reqRow.full_name,
        gender: person.gender,
        app: await appApprovalMail(supabase as never, id, athleteId),
        appLink: await approvedAppLink(supabase as never, athleteId),
      });
      emailed = mail.ok;
      emailReason = mail.ok ? null : mail.code === 'email-not-configured' ? mail.code : mail.reason;
    }

    // The push that replaces the mail for anyone already connected. They are sitting
    // on the waiting screen — this is the ping that tells them to come in, and it is
    // the one notification an account in that state is allowed to receive (the
    // recipient filter in lib/push.ts keys off `status`, which the write above just
    // set to 'active').
    //
    // Isolated, and after the request is marked: the approval is committed either
    // way, and the shell's own 30s re-check lets them in even if this never lands.
    if (activated && athleteId) {
      try {
        await notifyAthlete({
          athleteId,
          kind: 'approval',
          copy: (locale) => approvalCopy(locale, { name: existing?.name || null }),
          // /feed, not /dashboard: it is the app's landing page and the one screen
          // that means something on the first visit.
          url: '/feed',
          tag: 'approval',
          // No category — this is the moment they have been waiting for since they
          // signed in, and it must not be mutable.
        });
      } catch (pushErr) {
        console.error('Approval push notification failed:', errorCode(pushErr));
      }
    }

    // The link rides back regardless of the mail. It is the only thing the
    // approver can act on when delivery fails, and going to look it up means a
    // trip to the SQL editor.
    return NextResponse.json({
      ok: true,
      status: 'approved',
      athleteId,
      activated,
      emailed,
      emailReason,
      inviteToken: token,
      joinUrl: joinLinkV2(APP_URL, token, v2),
      v2,
      groupName,
      ...(letThrough ?? {}),
      ...(await contactOf(supabase, id)),
    });
  } catch (err) {
    console.error('Failed to approve registration:', errorCode(err));
    return NextResponse.json({ error: 'Failed to approve registration' }, { status: 500 });
  }
}
