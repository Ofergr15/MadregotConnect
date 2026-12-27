import { NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { canApprove, canGrantAdmin, isProtectedEmail, isSuperUser } from '@/lib/constants';
import { isMissingTable } from '@/lib/supabase/schema-drift';

/**
 * When a personal join link (`athletes.invite_token`) stops being a credential.
 *
 * The link has no expiry and is mailed, forwarded and pasted into WhatsApp. Until 2026-12-23
 * whoever held one could, with no session and no code, change the email of a member who had been
 * in the club for months and then sign in as them. The rule: the token opens a row only
 * until its member has signed in once. After that it is good for ONE thing, asking for a sign-in
 * code to the address already on the row (/api/auth/email-code, /api/join/phone-link).
 *
 * How "has signed in" is known:
 *  - `last_seen_at`: written by /api/auth/me and /api/notifications/seen, both for a verified
 *    session, and by `stampSignedIn` as a session is handed out. Nothing else sets it, so it is
 *    the mark to trust.
 *  - `first_seen_at`, but NOT when it equals `created_at`: migration 102 backfilled
 *    COALESCE(last_seen_at, created_at) onto every row, including people who never came in.
 *  - a sign-in event the server recorded (`SIGN_IN_STEPS`): covers the moments between the
 *    session being minted and the app's first /api/auth/me. A browser cannot post these steps.
 * `status = 'active'` is deliberately not a mark: approving an academy trainee and saving the join
 * form both set it before anybody has signed in, and the Strava step of the join comes after.
 *
 * A row whose access was taken away (`removed`, `disconnected`) is closed to its token as well.
 */
export const SIGN_IN_STEPS = ['code_verified', 'strava_login', 'strava_connected'] as const;

type SeenRow = { status?: string | null; created_at?: string | null; first_seen_at?: string | null; last_seen_at?: string | null };

/**
 * May this row no longer be opened by its token? Throws when it cannot be read: a caller must
 * never take "could not check" for "still open".
 */
export async function inviteTokenSpent(supabase: SupabaseClient, athleteId: string): Promise<boolean> {
  const { data, error } = await supabase
    .from('athletes')
    .select('status, created_at, first_seen_at, last_seen_at')
    .eq('id', athleteId)
    .maybeSingle();
  if (error || !data) throw Object.assign(new Error(`invite token: member unreadable (${error?.code ?? 'no row'})`), { code: error?.code });
  const row = data as SeenRow;
  if (row.status === 'removed' || row.status === 'disconnected') return true;
  if (row.last_seen_at) return true;
  if (row.first_seen_at && row.first_seen_at !== row.created_at) return true;

  const { data: signIns, error: eventsError } = await supabase
    .from('onboarding_events')
    .select('id')
    .eq('athlete_id', athleteId)
    .in('step', [...SIGN_IN_STEPS])
    .limit(1);
  if (eventsError) {
    if (isMissingTable(eventsError)) return false;
    throw Object.assign(new Error(`invite token: sign-ins unreadable (${eventsError.code})`), { code: eventsError.code });
  }
  return (signIns ?? []).length > 0;
}

/**
 * Mark the member as signed in the moment their session is handed out, for the two doors that
 * record no sign-in event (Sign in with Apple, the approval grant). Without it their old link
 * stayed open until the app's first /api/auth/me. Never fails the sign-in: that call stamps too.
 */
export async function stampSignedIn(supabase: SupabaseClient, athleteId: string): Promise<void> {
  try {
    const { error } = await supabase.from('athletes').update({ last_seen_at: new Date().toISOString() }).eq('id', athleteId);
    if (error) console.error('[invite-token] sign-in not stamped:', error.code);
  } catch (err) {
    console.error('[invite-token] sign-in not stamped:', (err as Error)?.name);
  }
}

/**
 * The owner's and approvers' powers come with the address on the row (lib/auth-session), so an
 * address nobody has proved yet may never become one of theirs.
 */
export function isPrivilegedEmail(email: string | null | undefined): boolean {
  return isSuperUser(email) || canApprove(email) || canGrantAdmin(email) || isProtectedEmail(email);
}

/**
 * The same, with the old `coaches` table: an address there is staff whenever no athletes row has it
 * (lib/auth-session). For the doors where somebody else names the address, and for the join link that
 * opens a session without proving it. Throws when it cannot be read; a table that does not exist is empty.
 */
export async function addressCarriesPowers(supabase: SupabaseClient, email: string | null | undefined): Promise<boolean> {
  if (isPrivilegedEmail(email)) return true;
  const address = (email || '').toLowerCase().trim();
  if (!address) return false;
  const { data, error } = await supabase.from('coaches').select('id').eq('email', address).limit(1);
  if (error) {
    if (isMissingTable(error)) return false;
    throw Object.assign(new Error(`address: coaches unreadable (${error.code})`), { code: error.code });
  }
  return (data ?? []).length > 0;
}

export function privilegedEmailResponse(): Response {
  return NextResponse.json(
    { error: 'email-not-allowed', message: 'אי אפשר להירשם עם המייל הזה. בחרו כתובת אחרת או כתבו לצוות.' },
    { status: 409 },
  );
}

/** The refusal for a write that needs a live token. `error` is the code, `message` is what the join screens show. */
export function inviteTokenSpentResponse(): Response {
  return NextResponse.json(
    { error: 'invite-already-used', message: 'הקישור הזה כבר שימש לכניסה. נכנסים עם המייל שרשום במועדון, ואת החיבורים והפרטים מעדכנים מתוך האפליקציה.' },
    { status: 409 },
  );
}
