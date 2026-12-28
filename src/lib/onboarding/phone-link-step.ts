/**
 * The row `/api/join/phone-link` writes before it mails (`onboarding_events.step`). It becomes
 * 'phone_link_mailed' once the mail went; left as this, nothing is known to have gone, so the
 * staff's screens leave it out.
 */
export const PHONE_LINK_ASKED = 'phone_link_asked';

/** A member gave an address of their own (lib/account/email-added.ts): who and when, no address. Not a step of joining. */
export const EMAIL_ADDED = 'email_added';

/** Rows of `onboarding_events` that the staff's screens leave out. */
export const NOT_SHOWN: ReadonlySet<string> = new Set([PHONE_LINK_ASKED, EMAIL_ADDED, 'garmin_connect_failed']);
