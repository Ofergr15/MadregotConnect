import { mailPerson } from '@/lib/onboarding/mail-person';
import { errorCode } from '@/lib/errors/swallowed';
import { randomBytes } from 'crypto';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { createServerClient } from '@/lib/supabase/server';
import { notifyRegistrationApproved, notifyUserApproved } from '@/lib/email';
import { appApprovalMail } from '@/lib/onboarding/app-mail';
import { approvedAppLink } from '@/lib/onboarding/app-link';
import { notifyAthlete } from '@/lib/push';
import { approvalCopy } from '@/lib/notifications/copy';
import { ONBOARDING_V2_FOR_ALL } from '@/lib/install/flag';
import { isSyntheticAuthEmail } from '@/lib/auth/athlete-identity';
import { groupDisplayName } from '@/lib/utils';
import { recordOnbEvent } from '@/lib/onboarding/events';
import { reopenForInvite } from '@/lib/auth/account-inactive';
import { type PROTECTED, removedBackInRefusal } from '@/lib/admin/member-status';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

interface OpenRequest { id: string; created_at?: string | null }

/**
 * One approval, whichever door it came through (2026-10-19).
 *
 * The club had three ways to let somebody in, and only one of them finished the job:
 *  - the entry queue's request approve (/api/admin/registrations/approve): closes the
 *    request, mints the link, mails it — the complete one;
 *  - the member approve (/api/admin/approve): flipped the athlete row, closed only
 *    requests that carried its athlete_id;
 *  - the coach's "invite a runner" (POST /api/athletes): created a pre-approved row
 *    with a link the coach was meant to pass on by hand, and touched no request.
 *
 * Yoav Shachaf (10-13) went through the third seven minutes after filling in the
 * form: approved on his row, his request still "pending", no link ever sent. This is
 * the part every door now runs after its own write: close every open request that
 * is this person (by athlete_id, or by address when the request predates the row),
 * stamp who approved them, and — when they have not signed in yet — mail them the
 * personal link, the same mail the queue sends. Best-effort; never throws.
 */
export interface SyncResult {
  closedRequests: number;
  emailed: boolean;
  /** Why no mail: already signed in, no real address, or the send failed. */
  emailReason: 'signed-in' | 'no-address' | 'failed' | null;
  /** A removed row that runs the club, and the approver is not a super user: nothing was written or mailed. */
  refused?: typeof PROTECTED;
}


/**
 * Somebody who signed in before, was removed, and is approved again: the same mail and push
 * /api/admin/approve sends an approved member who has an account. Once, because only the call that
 * reopened the row gets here.
 */
async function tellLetBackIn(
  db: ReturnType<typeof createServerClient>,
  athlete: { id: string; email: string | null; name: string | null; group_id: string | null },
  realEmail: boolean,
  out: SyncResult,
): Promise<SyncResult> {
  let to = realEmail ? athlete.email : null;
  if (!to) {
    // A Strava member's own address is synthetic: the one they left on the waiting screen (140).
    const { data } = await db.from('signup_requests').select('notify_email').eq('athlete_id', athlete.id)
      .not('notify_email', 'is', null).order('created_at', { ascending: false }).limit(1).maybeSingle();
    to = (data as { notify_email?: string | null } | null)?.notify_email ?? null;
  }
  if (to) {
    const mail = await notifyUserApproved({ name: athlete.name || '', email: to, ...(realEmail ? {} : { via: 'strava' as const }), gender: (await mailPerson(db as never, athlete.id)).gender, appLink: await approvedAppLink(db as never, athlete.id) });
    out.emailed = mail.ok;
    out.emailReason = mail.ok ? null : 'failed';
  } else out.emailReason = 'no-address';
  try {
    await notifyAthlete({ athleteId: athlete.id, kind: 'approval', copy: (locale) => approvalCopy(locale, { name: athlete.name }), url: '/dashboard', tag: 'approval' });
  } catch (err) {
    console.error('Approval push notification failed:', errorCode(err));
  }
  return out;
}

export async function syncApprovedJoiner(input: {
  athleteId: string;
  approverEmail: string | null;
  /** The v2 install mail is for everyone once ONBOARDING_V2_FOR_ALL is on, and for the super user's approvals until then. */
  approverIsSuperUser: boolean;
  /** Skip the mail — the caller sends the right one itself. `emailReason` then says nothing. */
  noEmail?: boolean;
}): Promise<SyncResult> {
  const out: SyncResult = { closedRequests: 0, emailed: false, emailReason: null };
  try {
    const db = createServerClient();
    const { data: a } = await db.from('athletes')
      .select('id, email, name, status, approved, approved_at, approved_by, invite_token, group_id, created_at, first_seen_at, strava_auth:has_strava')
      .eq('id', input.athleteId).maybeSingle();
    const athlete = a as {
      id: string; email: string | null; name: string | null; status: string | null; approved: boolean | null;
      approved_at: string | null; approved_by: string | null; invite_token: string | null; group_id: string | null;
      created_at?: string | null; first_seen_at: string | null; strava_auth: boolean | null;
    } | null;
    if (!athlete || athlete.approved === false) return out;
    if (athlete.status === 'removed') {
      let refused: typeof PROTECTED | null = null;
      try { refused = await removedBackInRefusal(db, { isSuperUser: input.approverIsSuperUser }, { id: athlete.id }); } catch (err) {
        // Not read: nobody is brought back, and staff are told that no mail went.
        if (!input.noEmail) out.emailReason = 'failed';
        throw err;
      }
      if (refused) return { ...out, refused };
    }
    const nowIso = new Date().toISOString();
    const email = (athlete.email || '').toLowerCase().trim();
    const realEmail = !!email && !isSyntheticAuthEmail(email);

    if (!athlete.approved_at) {
      await db.from('athletes').update({ approved_at: nowIso, approved_by: athlete.approved_by ?? input.approverEmail ?? null }).eq('id', athlete.id);
    }

    // Every open request that is this person: theirs by id, or the form they filled in by address.
    const open: OpenRequest[] = [];
    const byId = await db.from('signup_requests').select('id, created_at').eq('athlete_id', athlete.id).eq('status', 'pending');
    open.push(...((byId.data ?? []) as OpenRequest[]));
    if (realEmail) {
      const byMail = await rowsAtAddress<OpenRequest>(db.from('signup_requests').select('id, email, created_at').eq('status', 'pending').is('athlete_id', null), 'email', email);
      // Not read is not "never asked": nothing is closed or mailed, and staff are told the mail did not go.
      if (byMail.error) {
        // With `noEmail` the caller sends the mail and says how it went.
        if (!input.noEmail) out.emailReason = 'failed';
        throw new Error(`open requests not read: ${byMail.error.message}`);
      }
      open.push(...byMail.data);
    }
    const ids = [...new Set(open.map((r) => r.id))];
    const signedIn = !!athlete.first_seen_at || !!athlete.strava_auth;
    let letBackIn = false;
    let token = athlete.invite_token;
    if (ids.length) {
      // Staff answered an open request of somebody who was removed: they may come in again. One who
      // signed in before needs no link, so they are active at once and told so below.
      if (athlete.status === 'removed') {
        const back = await reopenForInvite(db, { id: athlete.id }, signedIn ? 'active' : 'invited');
        letBackIn = back && signedIn;
      }
      // Someone who has not signed in needs a link to get in; one that exists is kept,
      // so a link already passed on by hand keeps working.
      if (!token && !athlete.first_seen_at && !athlete.strava_auth) {
        token = randomBytes(16).toString('hex');
        await db.from('athletes').update({ invite_token: token }).eq('id', athlete.id);
      }
      // An account that was here before the request is not the sender's to open: the form proved no address. Written before
      // the approval shows, so that no poll of theirs comes in between. They sign in by code.
      const before = open.filter((r) => Date.parse(athlete.created_at ?? '') < Date.parse(r.created_at ?? '')).map((r) => r.id);
      if (before.length) {
        const { error: grantError } = await db.from('signup_requests').update({ status_grant_used_at: nowIso }).in('id', before);
        // Before migration 189 there is no such column, and nothing to give. Otherwise the poll's own check still stands.
        if (grantError && !isMissingColumn(grantError, 'status_grant_used_at')) console.error('Approval: the one-time entry was not closed:', grantError.code ?? '');
      }
      const { error } = await db.from('signup_requests').update({
        status: 'approved', approved_at: nowIso, approved_by: input.approverEmail ?? null,
        athlete_id: athlete.id, ...(token ? { invite_token: token } : {}),
      }).in('id', ids);
      if (!error) out.closedRequests = ids.length;
      await recordOnbEvent({ step: 'approved', athleteId: athlete.id, signupRequestId: ids[0], meta: { by: input.approverEmail ?? null, sync: true } });
    }

    if (input.noEmail) return out;
    if (letBackIn) return await tellLetBackIn(db, athlete, realEmail, out);
    if (signedIn) { out.emailReason = 'signed-in'; return out; }
    if (!realEmail || !token) { out.emailReason = 'no-address'; return out; }
    // Mail the link only when this approval is news: a request was open, or nobody
    // has been sent one yet (the coach-invite door never sent anything).
    const { count: sentBefore, error: sentError } = await db.from('email_log').select('id', { count: 'exact', head: true })
      .eq('template', 'registration_approved').eq('athlete_id', athlete.id);
    if (!ids.length && (sentBefore ?? 0) > 0) return out;
    // Not known whether they have it: no second mail. Staff are told it did not go, and approving again asks again.
    if (!ids.length && sentError) {
      out.emailReason = 'failed';
      throw new Error(`mails sent before not read: ${sentError.message}`);
    }

    let groupName: string | null = null;
    if (athlete.group_id) {
      const { data: g } = await db.from('groups').select('name').eq('id', athlete.group_id).maybeSingle();
      groupName = (g as { name?: string } | null)?.name ? groupDisplayName((g as { name: string }).name) : null;
    }
    const mail = await notifyRegistrationApproved({
      email, token, groupName, athleteId: athlete.id, signupRequestId: ids[0] ?? null,
      v2: ONBOARDING_V2_FOR_ALL || input.approverIsSuperUser,
      ...(await mailPerson(db as never, athlete.id, ids[0])),
      app: await appApprovalMail(db as never, ids[0], athlete.id),
      appLink: await approvedAppLink(db as never, athlete.id),
    });
    out.emailed = mail.ok;
    out.emailReason = mail.ok ? null : 'failed';
    return out;
  } catch (err) {
    console.error('Failed to sync an approval:', errorCode(err));
    return out;
  }
}
