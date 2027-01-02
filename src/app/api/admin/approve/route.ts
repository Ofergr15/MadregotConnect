import { mailPerson } from '@/lib/onboarding/mail-person';
import { NextRequest, NextResponse } from 'next/server';
import { accountsSetAsTwin } from '@/lib/admin/signup-twins-server';
import { accountsMovedToU21 } from '@/lib/u21/move-server';
import { createServerClient } from '@/lib/supabase/server';
import { randomBytes } from 'crypto';
import { authError, requireSession } from '@/lib/auth-session';
import { BACK_IN, writeDated } from '@/lib/admin/leaving-date';
import { removedBackInRefusal } from '@/lib/admin/member-status';
import { releaseFromMaintenance } from '@/lib/maintenance-release';
import { notifyUserApproved, notifyAcademyApproved } from '@/lib/email';
import { notifyAthlete } from '@/lib/push';
import { academyLeftAddress } from '@/lib/onboarding/academy-left-address';
import { isSynthetic } from '@/lib/onboarding/join-reminder';
import { approvalCopy } from '@/lib/notifications/copy';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';
import { askWhereFirst } from '@/lib/academy/also-academy';
import { canAdmitToAcademy } from '@/lib/academy/pairing-server';
import { addressesDiffer, emailChangedResponse, emailInUseResponse, emailMismatchResponse, managerAcceptsResponse, sameAddress } from '@/lib/academy/accept-address';
import { addressCarriesPowers, privilegedEmailResponse } from '@/lib/auth/invite-token';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { syncApprovedJoiner, type SyncResult } from '@/lib/onboarding/approval-sync';
import { requestMark } from '@/lib/onboarding/request-mark';
import { sendWaitingAfterApproval } from '@/lib/watch/after-approval';
import { errorCode } from '@/lib/errors/swallowed';
import { approvedAppLink } from '@/lib/onboarding/app-link';

export const dynamic = 'force-dynamic';
// The workouts that waited for the approval go to the watch after the answer (lib/watch/after-approval.ts).
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  try {
    const auth = await requireSession(req);
    if (!auth.ok) return authError(auth);

    const supabase = createServerClient();
    // `confirmedEmail`: which address is right, when an academy card and its account hold two.
    // `shownMark`: the mark the approver's list gave (lib/onboarding/request-mark). Not sent = not checked.
    // `place`: 'club' or 'academy', the answer to `waits_for_academy` (lib/academy/also-academy).
    const { athleteId, confirmedEmail, shownMark, place } = await req.json();

    if (!athleteId) {
      return NextResponse.json({ error: 'athleteId is required' }, { status: 400 });
    }

    // Only approvers may accept new registrations. This is the authoritative
    // check — the UI also hides the button, but that's cosmetic. The actor is the
    // VERIFIED session; it used to be read from the request body, so any anonymous
    // caller could self-approve an account by naming an approver (and
    // APPROVER_EMAILS is public — it ships in the client bundle).
    //
    // `auth.user.canApprove`, NOT canApprove(auth.user.email). The second is a
    // check against an email LITERAL and login is Strava-only, so the JWT address
    // is always the synthetic `strava_<id>@…local`: it could never match anybody,
    // and this endpoint 403'd for every approver in the club. Same bug that stuck
    // maintenance mode on with no way to turn it off. The session flag reads the
    // row's `is_approver` (migration 084) and handles exactly this.
    if (!auth.user.canApprove) {
      return NextResponse.json(
        { error: 'You are not authorized to approve registrations.' },
        { status: 403 }
      );
    }
    // The address a human would recognise — the row's, not the token's — because
    // this one is stamped into `approved_by` and emailed to the admin.
    const approverEmail = auth.user.athleteEmail || auth.user.email;

    // Select is_academy/garmin_auth too (guarded — may be older schema).
    let athlete: any = null;
    const primary = await supabase
      .from('athletes')
      .select('id, name, email, approved, is_academy, garmin_auth:has_garmin, invite_token, group_id, first_seen_at, strava_auth:has_strava')
      .eq('id', athleteId)
      .single();
    if (primary.error) {
      const fb = await supabase.from('athletes').select('id, name, email, approved, group_id').eq('id', athleteId).single();
      athlete = fb.data;
    } else {
      athlete = primary.data;
    }

    if (!athlete) {
      return NextResponse.json({ error: 'User not found' }, { status: 404 });
    }

    // Approved before or not: both ways below bring a removed row back.
    const notByThem = await removedBackInRefusal(supabase, auth.user, { id: athlete.id });
    if (notByThem) return NextResponse.json(notByThem, { status: 403 });

    // Staff moved this applicant to the U21 track, which has no way into the app. Moved back first, they can be approved.
    if (!athlete.approved && athlete.is_academy && (await accountsMovedToU21(supabase, athlete.id)).size) {
      return NextResponse.json({ error: 'u21_track', code: 'u21_track', message: 'הועברו למסלול UNDER 21, ואין שם כניסה לאפליקציה.' }, { status: 409 });
    }

    // This form was joined with another sign-up of the same person, and that one waits.
    if (!athlete.approved && athlete.is_academy && (await accountsSetAsTwin(supabase, athlete.id)).size) {
      return NextResponse.json({ error: 'joined_twin', code: 'joined_twin', message: 'ההרשמה הזו אוחדה עם הרשמה אחרת של אותו אדם. מאשרים את השנייה.' }, { status: 409 });
    }

    // The row holds another address or name than the one on the approver's list: nobody is approved.
    if (!athlete.approved && typeof shownMark === 'string' && shownMark) {
      // Through Strava: the mail goes to the address they left, so it is part of the mark (the same rows the list reads).
      const left = isSynthetic(athlete.email) ? await supabase.from('signup_requests').select('notify_email').eq('athlete_id', athlete.id)
        .neq('source', 'club-backfill').not('notify_email', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle() : null;
      const notify_email = !left || left.error ? undefined : (left.data as { notify_email?: string | null } | null)?.notify_email ?? null;
      const mark = requestMark({ id: athlete.id, email: athlete.email, full_name: athlete.name, notify_email });
      if (mark && mark !== shownMark) {
        return NextResponse.json({ error: 'request-changed', code: 'request-changed', message: 'הפרטים בבקשה השתנו עכשיו. כדאי לרענן ולבדוק אותה שוב.' }, { status: 409 });
      }
    }

    // A club runner is let in to a pack, never to none: the pack decides the plan,
    // the feed and the roster they appear on. Academy applicants are exempt — they
    // are admitted from the academy, and their training runs on the band, not a pack.
    // Checked first, so a refused approve changes nothing (not even the release).
    if (!athlete.approved && !athlete.is_academy && !athlete.group_id) {
      return NextResponse.json({ error: 'group_required', message: 'Pick a pack before approving.' }, { status: 400 });
    }

    // The same person also waits for the academy: whoever approves says where they belong, before anybody is let in.
    if (!athlete.approved && !athlete.is_academy) {
      const first = await askWhereFirst(supabase, { athleteId: athlete.id }, place, auth.user);
      if (first) return first;
    }

    // A waiting academy account: the card and the account can hold two addresses, and the accept lets in one
    // (lib/academy/accept-address). Which one is right is for whoever may accept to the academy, here as on the card.
    const mayAdmit = canAdmitToAcademy(auth.user);
    let card: { id: string; email: string | null } | null = null;
    let newEmail: string | null = null;
    let forCard: string | null = null;
    if (!athlete.approved && athlete.is_academy) {
      const read = await supabase.from('academy_candidates').select('id, email').eq('athlete_id', athlete.id).maybeSingle();
      if (read.error) throw read.error;
      card = read.data as { id: string; email: string | null } | null;
      const chosen = mayAdmit ? sameAddress(confirmedEmail) : '';
      const [onCard, onAccount] = [sameAddress(card?.email), sameAddress(athlete.email)];
      if (addressesDiffer(onCard, onAccount)) {
        if (!mayAdmit) return managerAcceptsResponse();
        if (chosen === onCard) newEmail = chosen;
        else if (chosen === onAccount) forCard = chosen;
        else return emailMismatchResponse(onCard, onAccount);
      } else if (chosen && chosen !== onCard && chosen !== onAccount) return emailChangedResponse();
      if (newEmail && (await addressCarriesPowers(supabase, newEmail) || await rowGivesMore(supabase, athlete.id, auth.user))) return privilegedEmailResponse();
    }

    // Let them through the maintenance window too, whether or not there is any approving left to do, and only
    // once they are approved: an address whose write was refused is not let through.
    //
    // Approving somebody during a window used to change nothing they could feel:
    // they went from "not approved" to "approved and still blocked", the same
    // closed door on their phone, and the two gates lived on two different screens
    // so nobody suspected it. The club keeps a window open for days at a time, so
    // this is the normal case. `released` goes back so the panel can say so.
    let released = false;
    let maintenanceOn = false;
    const release = async (email: string | null) => {
      try {
        const outcome = await releaseFromMaintenance({ id: athlete.id, email });
        released = outcome.released;
        maintenanceOn = outcome.on;
      } catch (releaseErr) {
        // Never fails the approval: the row change is the durable half and the
        // allowlist can be edited from the roster. Reported, so it isn't silent.
        console.error('Failed to release from maintenance:', errorCode(releaseErr));
      }
    };

    if (athlete.approved) {
      await release(athlete.email);
      // Not an error, and now not a no-op either — this is the path a
      // blocked-but-already-approved member takes out of the queue, and the one
      // that heals an approval another door left half done: a request still open,
      // a link never sent (Yoav, 2026-10-13 — see lib/onboarding/approval-sync).
      const sync = await syncApprovedJoiner({ athleteId: athlete.id, approverEmail: approverEmail || null, approverIsSuperUser: !!auth.user.isSuperUser });
      return NextResponse.json({ message: 'Already approved', approved: true, released, maintenance: maintenanceOn, sync });
    }

    const updates: Record<string, any> = {
      approved: true,
      approved_at: new Date().toISOString(),
      approved_by: approverEmail || null,
      status: 'active',
      ...BACK_IN,
    };

    // Academy applicants who haven't connected Garmin yet get a fresh onboarding
    // token so the approval email can link them straight to the Garmin step.
    const isAcademyPending = athlete.is_academy && !athlete.garmin_auth;
    const token = athlete.invite_token || randomBytes(16).toString('hex');
    if (isAcademyPending) updates.invite_token = token;
    if (newEmail) updates.email = newEmail;

    // Conditional on `approved = false`, so of two approvers tapping at once only
    // the request whose write flips the row goes on to mail and push; the other
    // finds the row already approved and answers like a replay (B30). And only while the account still holds
    // the address read above: a form sent at the same moment may be changing it.
    const { data: flipped, error: updateError } = await writeDated(updates, (values) => {
      const write = supabase.from('athletes').update(values).eq('id', athleteId);
      return (athlete.email ? write.eq('email', athlete.email) : write).not('approved', 'is', true).select('id');
    });

    if (updateError) {
      if (newEmail && (updateError as { code?: string }).code === '23505') return emailInUseResponse();
      throw updateError;
    }
    if (!flipped || flipped.length === 0) {
      const { data: now, error: nowError } = await supabase.from('athletes').select('approved, email').eq('id', athleteId).maybeSingle();
      if (nowError) throw nowError;
      const seen = now as { approved: boolean | null; email: string | null } | null;
      if (!seen) return NextResponse.json({ error: 'User not found' }, { status: 404 });
      if (!seen.approved) {
        if (!addressesDiffer(card?.email, seen.email)) return emailChangedResponse();
        return mayAdmit ? emailMismatchResponse(card?.email, seen.email) : managerAcceptsResponse();
      }
      await release(seen.email);
      return NextResponse.json({ message: 'Already approved', approved: true, released, maintenance: maintenanceOn, sync: null });
    }
    if (newEmail) athlete.email = newEmail;
    await release(athlete.email);
    if (card && forCard) {
      const { error: cardError } = await supabase.from('academy_candidates').update({ email: forCard }).eq('id', card.id);
      if (cardError) console.error('Approve: the chosen address is not on the card:', card.id, errorCode(cardError));
    }
    // This request let them in: what the club sent while they waited.
    sendWaitingAfterApproval(athleteId);

    // Close every request that is this person — by athlete_id, or the form they
    // filled in by address — and, for someone who has not signed in yet, mail the
    // personal link (lib/onboarding/approval-sync). This route used to close only
    // requests carrying the athlete_id, so a form applicant approved from here
    // stayed "pending" and was never sent a way in.
    const signedIn = !!athlete.first_seen_at || !!athlete.strava_auth;
    const sync = await syncApprovedJoiner({
      athleteId, approverEmail: approverEmail || null, approverIsSuperUser: !!auth.user.isSuperUser,
      noEmail: isAcademyPending || signedIn,
    });
    await recordOnbEvent({ step: 'approved', athleteId, meta: { by: updates.approved_by ?? null } });

    // When the mail is this route's own (`noEmail` above), the answer says how that one went. Until it did, it has not gone.
    let own: Pick<SyncResult, 'emailed' | 'emailReason'> | null = isAcademyPending || signedIn ? { emailed: false, emailReason: 'failed' } : null;
    // Email and push are independent channels for the same event — send
    // concurrently rather than one after the other. Each is isolated in its
    // own try/catch so a failure in one can't block or skip the other.
    await Promise.all([
      (async () => {
        try {
          // Whether a mail to them really went: the answer says so (`sync.emailed`).
          let mailed = !!sync?.emailed;
          if (isAcademyPending) {
            // Came in through Strava: no address of their own on the row, only the one they left.
            const standIn = isSynthetic(athlete.email);
            const left = standIn ? await academyLeftAddress(supabase, athleteId) : null;
            const to = left ? left.to : athlete.email;
            const { gender } = await mailPerson(supabase as never, athleteId);
            // Signed in already, so no join link: the mail that opens the app.
            mailed = !!to && !!(await notifyAcademyApproved({ name: athlete.name, email: to, token: standIn && signedIn ? null : token, athleteId, gender, appLink: await approvedAppLink(supabase as never, athleteId) }))?.ok;
            // Told before is not a mail that did not go: no reason then.
            own = { emailed: mailed, emailReason: mailed || left?.why === 'told' ? null : left?.why === 'none' || (!left && !to) ? 'no-address' : 'failed' };
          } else if (signedIn) {
            // Already signed in: the "you're in, open the app" mail. Somebody who
            // has not signed in got the link mail from the sync above instead.
            const appLink = await approvedAppLink(supabase as never, athleteId);
            const { gender } = await mailPerson(supabase as never, athleteId);
            mailed = !!(await notifyUserApproved({ name: athlete.name, email: athlete.email, appLink, gender }))?.ok;
            let nowhere = !athlete.email;
            // A Strava member's address is synthetic, so the mail above is skipped;
            // the address they left on the waiting screen is the one that reaches
            // them (POST /api/onboarding/notify-email, migration 140).
            if (isSynthetic(athlete.email)) {
              const { data: reqRow, error: reqError } = await supabase.from('signup_requests').select('notify_email')
                .eq('athlete_id', athleteId).not('notify_email', 'is', null)
                .order('created_at', { ascending: false }).limit(1).maybeSingle();
              const to = (reqRow as { notify_email?: string | null } | null)?.notify_email;
              nowhere = !to && !reqError;
              if (to) {
                const { data: g } = athlete.group_id
                  ? await supabase.from('groups').select('name').eq('id', athlete.group_id).maybeSingle()
                  : { data: null };
                mailed = !!(await notifyUserApproved({ name: athlete.name, email: to, groupName: (g as { name?: string } | null)?.name ?? null, appLink, gender, via: 'strava' }))?.ok;
              }
            }
            own = { emailed: mailed, emailReason: mailed ? null : nowhere ? 'no-address' : 'failed' };
          }
        } catch (emailErr) {
          console.error('Email notification failed:', errorCode(emailErr));
        }
      })(),
      // Push as a second, faster channel — email can sit unread for hours, and
      // this is the one moment a pending athlete has been waiting for since
      // signup (no other way today for them to learn they were approved short
      // of guessing and signing back in). No category, so it can't be muted.
      (async () => {
        try {
          await notifyAthlete({
            athleteId,
            kind: 'approval',
            copy: (locale) => approvalCopy(locale, { name: athlete.name }),
            url: '/dashboard',
            tag: 'approval',
            // No category — this is the one moment a pending athlete has been
            // waiting for since signup; it must never be mutable.
          });
        } catch (pushErr) {
          console.error('Approval push notification failed:', errorCode(pushErr));
        }
      })(),
    ]);

    return NextResponse.json({
      success: true,
      released,
      maintenance: maintenanceOn,
      // The account signs in with another address from now on: a phone already in with the old one has to sign in again.
      ...(newEmail ? { signInEmailChanged: true } : {}),
      athlete: { id: athlete.id, email: athlete.email, approved: true },
      sync: own ? { ...sync, ...own } : sync,
    });
  } catch (error) {
    console.error('Failed to approve user:', errorCode(error));
    return NextResponse.json({ error: 'Failed to approve user' }, { status: 500 });
  }
}
