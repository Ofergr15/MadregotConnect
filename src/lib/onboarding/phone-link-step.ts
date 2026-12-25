/**
 * The row `/api/join/phone-link` writes before it mails (`onboarding_events.step`). It becomes
 * 'phone_link_mailed' once the mail went; left as this, nothing is known to have gone, so the
 * staff's screens leave it out.
 */
export const PHONE_LINK_ASKED = 'phone_link_asked';
