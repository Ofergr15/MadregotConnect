import { academyThreadUrl } from '@/lib/academy/deep-links';
import { teammateHref } from '@/lib/athletes/profile-link';

// Where a `coach_message` (POST /api/coach/message) opens, for the runner who got it (Q-011).
// It used to be the inbox itself, so tapping the row in the inbox did nothing.
//
//   an academy trainee → their own thread with the coach, where they can answer
//   anyone else        → the runner screen of the coach who wrote: a club runner has no
//                        thread (POST /api/academy/threads refuses a non-trainee), and the
//                        academy page would show them "not a member"
//   no known sender    → the inbox, as before
//
// A staff recipient never gets `?thread=mine`: the academy page reads it in the trainee lens only.

export const INBOX_PATH = '/dashboard/notifications';

export interface CoachMessageRecipient {
  isAcademy: boolean;
  isStaff: boolean;
}

export function coachMessageUrl(recipient: CoachMessageRecipient, senderAthleteId: string | null | undefined): string {
  if (recipient.isAcademy && !recipient.isStaff) return academyThreadUrl({ recipientIsStaff: false, traineeId: null });
  return teammateHref(senderAthleteId) ?? INBOX_PATH;
}

/** A row stored before Q-011, rewritten on read. Only the exact inbox url of this kind is touched. */
export function upgradeCoachMessageUrl(
  kind: string,
  url: string,
  recipient: CoachMessageRecipient,
  senderAthleteId: string | null | undefined,
): string {
  return kind === 'coach_message' && url === INBOX_PATH ? coachMessageUrl(recipient, senderAthleteId) : url;
}
