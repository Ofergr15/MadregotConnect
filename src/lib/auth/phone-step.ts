import type { SupabaseClient } from '@supabase/supabase-js';
import type { SessionUser } from '@/lib/auth-session';
import { hasRole } from '@/lib/auth/roles';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { SIGN_IN_TABLE, signInAddressHash } from '@/lib/auth/sign-in-erase';
import { sessionIdOf, switchedOn } from '@/lib/auth/sign-in-record';
import { isMissingTable } from '@/lib/supabase/schema-drift';

/**
 * A new phone or browser of whoever holds a right in the club waits until it is approved from an approved one
 * (`staff_new_device_step`, resolved for that person, and only together with `signin_ledger`). Until then it opens nothing
 * but its own waiting page and signing out (PHONE_WAIT_OPEN). It is asked in requireSession, for every request.
 *
 * Nothing here is asked, and nothing is read, before the server's own setting STAFF_PHONE_STEP is exactly `on`.
 *
 * A sign-in with no row waits too, and is never refused for it: a row can be missing though the sign-in was a real one, and
 * asking for the approval writes it. And a row alone opens nothing: only `approved_at` does.
 */
export const phoneStepArmed = (): boolean => process.env.STAFF_PHONE_STEP === 'on';

/** Exact paths. Renewing the session does not pass requireSession. */
const PHONE_WAIT_OPEN = ['/api/auth/phone', '/api/auth/sign-out'];
export const openWhilePhoneWaits = (path: string): boolean => PHONE_WAIT_OPEN.includes((path || '').toLowerCase());

export type PhoneState = 'open' | 'waiting' | 'ended' | 'unread';

export const bearerOf = (request: Request): string => (request.headers.get('authorization') || '').replace(/^bearer\s+/i, '').trim();

/** `sub` of a token requireSession already verified. */
export function authUserIdOf(token: string): string | null {
  try {
    const sub = (JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: unknown }).sub;
    return typeof sub === 'string' && sub ? sub : null;
  } catch { return null; }
}

/** Call it with a verified token only, and the person it belongs to. Never throws. */
export async function phoneState(db: SupabaseClient, user: SessionUser, token: string): Promise<PhoneState> {
  try {
    // A removed row has no rights and its own closed door (lib/auth/closed-row).
    if (user.athleteStatus === 'removed' && !user.isSuperUser) return 'open';
    const knownStaff = user.isStaff || user.isSuperUser || user.canApprove;
    for (const feature of ['staff_new_device_step', 'signin_ledger'] as const) {
      const { on, unread } = await switchedOn(feature, db, async () => user.athleteId);
      // Not known whether it is on: whoever is surely staff asks again, and nobody else is stopped.
      if (unread) return knownStaff ? 'unread' : 'open';
      if (!on) return 'open';
    }
    if (!knownStaff && !(user.athleteId && await rowGivesMore(db, user.athleteId, null))) return 'open';
    const sessionId = sessionIdOf(token);
    if (!sessionId) return 'waiting';
    const { data, error } = await db.from(SIGN_IN_TABLE).select('approved_at, ended_at').eq('session_id', sessionId).maybeSingle();
    if (error && isMissingTable(error)) { console.warn('[phone-step] no table yet; as if off'); return 'open'; }
    if (error) return 'unread';
    if (data?.ended_at) return 'ended';
    return data?.approved_at ? 'open' : 'waiting';
  } catch (err) {
    console.error('[phone-step] not read', { code: (err as { code?: string })?.code ?? (err as Error)?.name });
    return 'unread';
  }
}

/** Was this sign-in ended by its owner or by an admin? For the renewal. Not known = false: the next request asks again. */
export async function signInEnded(db: SupabaseClient, accessToken: unknown): Promise<boolean> {
  const sessionId = typeof accessToken === 'string' ? sessionIdOf(accessToken) : null;
  if (!sessionId) return false;
  const { data, error } = await db.from(SIGN_IN_TABLE).select('ended_at').eq('session_id', sessionId).maybeSingle();
  return !error && !!data?.ended_at;
}

/** Who a request or a sign-in belongs to: the member, or the address where there is no member row. */
export function personKey(athleteId: string | null, email: string): string | null {
  if (athleteId) return `athlete:${athleteId}`;
  const hash = signInAddressHash(email);
  return hash ? `address:${hash}` : null;
}

export const isPhoneAdmin = (user: Pick<SessionUser, 'isSuperUser' | 'role' | 'roles'>): boolean => user.isSuperUser || hasRole(user, 'admin');
