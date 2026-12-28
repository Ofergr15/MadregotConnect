// Kept apart from ./events so the many route tests that mock events stay valid.

/**
 * The door a sign-up came through — `signup_requests.channel` and `onboarding_events.channel` (migration 207).
 * `source` says what KIND of request it is (public form / Strava login / backfill) and can't tell the web form
 * from the native app, which post the same form to the same route. An allowlist: anything else reads as 'web',
 * because the web form has never sent the field.
 */
export const SIGNUP_CHANNELS = ['web', 'app_ios', 'invite'] as const;
export type SignupChannel = (typeof SIGNUP_CHANNELS)[number];
/** The iPhone app's own user agent ("Madregot/48 CFNetwork/… Darwin/…"), which it sends without being asked. */
export const isAppAgent = (ua: string | null | undefined): boolean => /^Madregot\w*\/\d[\d.]{0,15} CFNetwork\//.test(ua ?? '');
/** `ua`: the app posted this form for months without saying who it is; its user agent says it. What the body names wins. */
export function signupChannel(v: unknown, ua?: string | null): SignupChannel {
  return eventChannel(v, ua) ?? 'web';
}
/** For a client-reported event: the channel when it says one, else null (unknown, not 'web'). */
export function eventChannel(v: unknown, ua?: string | null): SignupChannel | null {
  if (typeof v === 'string' && (SIGNUP_CHANNELS as readonly string[]).includes(v)) return v as SignupChannel;
  return isAppAgent(ua) ? 'app_ios' : null;
}
