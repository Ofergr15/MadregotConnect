/**
 * What a screen that approved somebody says when the mail to them did not go: the message key under `entryQueue`, or null when
 * the screen's own words are right. One rule for every caller of POST /api/admin/approve
 * (and of registrations/approve, through `requestAnswer`). 'signed-in' is not a failure, and
 * no reason (sent, or told before) is not one either.
 */
export type MailNotSentKey = 'resultReleasedMailFailed' | 'resultApprovedMailFailed';

export function mailNotSentKey(answer: unknown): MailNotSentKey | null {
  const a = answer as { released?: unknown; sync?: { emailReason?: unknown } | null } | null | undefined;
  const reason = a?.sync?.emailReason;
  if (reason !== 'failed' && reason !== 'no-address') return null;
  return a?.released ? 'resultReleasedMailFailed' : 'resultApprovedMailFailed';
}

/** The answer says that a mail to them went. An answer that says nothing about it is not one. */
export const mailWent = (answer: unknown): boolean =>
  (answer as { sync?: { emailed?: unknown } | null } | null | undefined)?.sync?.emailed === true;

/**
 * The answer of POST /api/admin/registrations/approve, read as the one above: `emailed` and `emailReason` are on it directly,
 * and the reason can be the mail service's own text, so any mail that did not go is 'failed' here. Also for whoever
 * the approval let straight in (`activated`): nothing in the answer says that a notification reached them. Without `emailed`
 * (decided before) nothing is said.
 */
export function requestAnswer(answer: unknown): { sync: { emailed: boolean; emailReason: string | null } | null } {
  const a = answer as { emailed?: unknown; emailReason?: unknown } | null | undefined;
  if (typeof a?.emailed !== 'boolean') return { sync: null };
  return { sync: { emailed: a.emailed, emailReason: a.emailed ? null : a.emailReason === 'no-address' ? 'no-address' : 'failed' } };
}

/** What a screen may say after an approval. `linkSent` = a mail went, to somebody who still needs its link: whoever is in already does not. */
export interface RequestMail { notSent: MailNotSentKey | null; went: boolean; linkSent: boolean }
export function requestMail(answer: unknown): RequestMail {
  const read = requestAnswer(answer);
  const went = mailWent(read);
  return { notSent: mailNotSentKey(read), went, linkSent: went && (answer as { activated?: unknown }).activated !== true };
}

/** A reminder, or the link again: whether the answer says that it reached a device (`reachable`) or went by mail (`emailed`). */
export function reminderWent(answer: unknown): boolean {
  const a = answer as { reachable?: unknown; emailed?: unknown } | null | undefined;
  return a?.reachable === true || a?.emailed === true;
}
