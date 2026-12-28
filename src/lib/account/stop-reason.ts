/** The reasons a member's own deletion writes on its request (lib/account/self-delete). A screen never shows them. */
export const SELF_DELETE_REASON = 'self-service: deleted in the app (api/account/delete)';
export const SELF_DELETE_BLOCKED_REASON = 'self-service: stopped at the face data, to be finished (api/account/delete)';
export const SELF_DELETE_UNFINISHED_REASON = 'self-service: a last step did not finish, to be finished (api/account/delete)';
/** The login was gone and the face rows were not read: the rest is finished, and they are what is left. It does not hold a later try (`holds`). */
export const SELF_DELETE_UNREAD_REASON = 'self-service: the face rows were not read, to be finished (api/account/delete)';

/** Without the full deletion: the login is gone and a later step has not ended well yet. Open until every step has. Holds no face rows. */
export const SELF_DELETE_LOGIN_GONE_REASON = 'self-service: the login is gone and a step is left, to be finished (api/account/delete)';
/** The login was deleted and `anonymise_athlete` failed: the row still has its name and address, so signing in again and asking again finishes it. */
export const SELF_DELETE_NOT_ANONYMISED_REASON = 'self-service: the login is gone and the name is not, to be finished (api/account/delete)';

/** For a `like`: every reason above, also with the member's words after it. Then ask `stoppedBy`. */
export const OUR_REASONS = 'self-service: %';

/** Our reason first, then what they had written themselves, on the next line. */
export const besideWords = (ours: string, words: string | null | undefined): string => (words?.trim() ? `${ours}\n${words.trim()}` : ours);

/** Which of our reasons it is, whatever the member's words after it. Null = all of it is theirs, also when it begins like ours. */
export function ourReason(reason: string | null | undefined): string | null {
  const ours = reason?.split('\n')[0];
  return [SELF_DELETE_REASON, SELF_DELETE_BLOCKED_REASON, SELF_DELETE_UNFINISHED_REASON, SELF_DELETE_UNREAD_REASON, SELF_DELETE_LOGIN_GONE_REASON, SELF_DELETE_NOT_ANONYMISED_REASON].find((r) => r === ours) ?? null;
}

/** What they wrote themselves, without a reason of ours before it. Null = nothing. */
export const theirWords = (reason: string | null | undefined): string | null => (ourReason(reason) ? reason!.split('\n').slice(1).join('\n') : reason ?? '').trim() || null;

/** Our reason, only for a deletion that stopped. */
export function stoppedBy(reason: string | null | undefined): string | null {
  const ours = ourReason(reason);
  return ours === SELF_DELETE_REASON ? null : ours;
}

/** A stop after which face data may still be there: the technical team finishes it, never a person by hand from the report list. */
export const facesMayBeLeft = (reason: string | null | undefined): boolean => holds(reason) || stoppedBy(reason) === SELF_DELETE_UNREAD_REASON;

/** A stop after which face rows may be the only record of what is still at Amazon (holdFaces). Only the full deletion stops like that. */
export const holds = (reason: string | null | undefined): boolean => [SELF_DELETE_BLOCKED_REASON, SELF_DELETE_UNFINISHED_REASON].includes(stoppedBy(reason) ?? '');
