import { mailPerson } from '@/lib/onboarding/mail-person';
import { randomBytes } from 'crypto';
import type { createServerClient } from '@/lib/supabase/server';
import { APP_URL } from '@/lib/constants';
import { ONBOARDING_V2_FOR_ALL, joinLinkV2 } from '@/lib/install/flag';
import { notifyRegistrationApproved } from '@/lib/email';
import { appApprovalMail } from '@/lib/onboarding/app-mail';
import { approvedAppLink } from '@/lib/onboarding/app-link';
import { groupDisplayName } from '@/lib/utils';
import { reopenForInvite } from '@/lib/auth/account-inactive';
import { type PROTECTED, removedBackInRefusal } from './member-status';

// The join-link resend (the approval mail again, for a request that is ALREADY approved), moved out of
// POST /api/admin/registrations/resend so POST /api/admin/joiners/remind sends the very same mail.
// The why is in that route's header.

export type ResendResult =
  | { found: false; approved?: undefined }
  /** `refused`: a removed row that runs the club, and the caller is not a super user. Nothing was written or mailed. */
  | { found: true; approved: false; refused?: typeof PROTECTED }
  | { found: true; approved: true; emailed: boolean; emailReason?: string; joinUrl: string };

export async function resendJoinLink(
  supabase: ReturnType<typeof createServerClient>,
  id: string,
  superUser: boolean,
  /** false = a reminder from a list, which never brings a removed person back: nothing is sent to them. */
  { reopen = true }: { reopen?: boolean } = {},
): Promise<ResendResult> {
  const { data: reqRow, error: findError } = await supabase
    .from('signup_requests')
    .select('id, email, status, group_id, invite_token, athlete_id')
    .eq('id', id)
    .maybeSingle();
  if (findError) throw findError;
  if (!reqRow) return { found: false };
  if (reqRow.status !== 'approved') return { found: true, approved: false };

  if (!reopen) {
    const q = supabase.from('athletes').select('status');
    const { data: who, error: whoError } = await (reqRow.athlete_id ? q.eq('id', reqRow.athlete_id) : q.eq('email', reqRow.email)).maybeSingle();
    if (whoError) throw whoError;
    if ((who as { status?: string | null } | null)?.status === 'removed') return { found: true, approved: false };
  }

  if (reopen) {
    const refused = await removedBackInRefusal(supabase, { isSuperUser: superUser }, reqRow.athlete_id ? { id: reqRow.athlete_id } : { email: reqRow.email });
    if (refused) return { found: true, approved: false, refused };
  }

  // A row approved before the token was stamped on the request has none, and a
  // link cannot be conjured from nothing — so mint one and put it on BOTH rows.
  // The athlete row is what /join/{token} actually looks the token up on; a token
  // that only exists on the request would 404 on the join page.
  let token = reqRow.invite_token as string | null;
  if (!token) {
    token = randomBytes(16).toString('hex');
    const target = reqRow.athlete_id
      ? supabase.from('athletes').update({ invite_token: token }).eq('id', reqRow.athlete_id)
      : supabase.from('athletes').update({ invite_token: token }).eq('email', reqRow.email);
    const { error: stampError } = await target;
    if (stampError) throw stampError;
    await supabase.from('signup_requests').update({ invite_token: token }).eq('id', id);
  }

  // Staff send the link again to somebody who was removed: it is an invitation, so it must work.
  if (reopen) await reopenForInvite(supabase, reqRow.athlete_id ? { id: reqRow.athlete_id } : { email: reqRow.email });

  let groupName: string | null = null;
  if (reqRow.group_id) {
    const { data: group } = await supabase.from('groups').select('name').eq('id', reqRow.group_id).maybeSingle();
    groupName = group?.name ? groupDisplayName(group.name) : null;
  }

  const v2 = ONBOARDING_V2_FOR_ALL || superUser;
  const mail = await notifyRegistrationApproved({
    email: reqRow.email,
    token,
    groupName,
    athleteId: reqRow.athlete_id,
    signupRequestId: id,
    v2,
    ...(await mailPerson(supabase as never, reqRow.athlete_id, id)),
    app: await appApprovalMail(supabase as never, id, reqRow.athlete_id),
    appLink: await approvedAppLink(supabase as never, reqRow.athlete_id),
  });
  return {
    found: true,
    approved: true,
    emailed: mail.ok,
    emailReason: mail.ok ? undefined : mail.code === 'email-not-configured' ? mail.code : mail.reason,
    joinUrl: joinLinkV2(APP_URL, token, v2),
  };
}
