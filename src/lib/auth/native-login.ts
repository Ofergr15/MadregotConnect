import { createHmac, timingSafeEqual } from 'crypto';
import { NATIVE_SCHEME } from '@/lib/data-sources/native';
import { enablementRows } from '@/lib/features/server';
import { resolveClubScope } from '@/lib/features/flags';

/**
 * "Sign in with Strava" started by the iPhone app (contract: docs/native-contracts/strava-signin.md).
 *
 * The app opens Strava in the system's sign-in sheet, and that sheet ends only on the app's own
 * address. So a login the app started ends on `madregot://auth/strava`, and never on a web page:
 *
 *  1. The mark that the app started it is inside the OAuth `state`, signed here and good for ten
 *     minutes. The address it ends on is fixed; nothing the caller sends chooses it.
 *  2. No session ever travels in that address. The login is parked (lib/auth/login-handoff-server),
 *     and the address carries the grant that collects it, together with the verifier the app kept.
 *  3. Whatever else happens, the answer is a word the app knows how to say (`nativeLoginAnswer`).
 */
export const NATIVE_LOGIN_RETURN = `${NATIVE_SCHEME}://auth/strava`;

const PREFIX = 'nlogin.';
const LABEL = 'strava-native-login-state-v1';
export const NATIVE_LOGIN_MAX_AGE_SECONDS = 10 * 60;
const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (t: string) => any };

/** The club-wide `native_strava_signin` switch. Fails closed: no table or any error = off. */
export async function nativeStravaSignInOn(db: Db): Promise<boolean> {
  try {
    const rows = await enablementRows('native_strava_signin', db as never);
    return rows ? resolveClubScope('native_strava_signin', rows) : false;
  } catch {
    return false;
  }
}

function secret(): string | null {
  const key = process.env.ENCRYPTION_KEY;
  return key && key.length >= 32 ? `${key}:${LABEL}` : null;
}

const mac = (s: string, body: string) => createHmac('sha256', s).update(body).digest('base64url');

/** The signed state for a login under `challenge`, or null (a bad challenge, or no usable key). */
export function signNativeLoginState(challenge: string, nowSeconds = Math.floor(Date.now() / 1000)): string | null {
  const s = secret();
  if (!s || !CHALLENGE.test(challenge)) return null;
  const body = `${challenge}.${nowSeconds}`;
  return `${PREFIX}${body}.${mac(s, body)}`;
}

/** What a state this server signed for the app says, or null for any other state. */
export function readNativeLoginState(
  state: string | null,
  nowSeconds = Math.floor(Date.now() / 1000),
): { challenge: string; expired: boolean } | null {
  if (!state?.startsWith(PREFIX)) return null;
  const s = secret();
  const parts = state.slice(PREFIX.length).split('.');
  if (!s || parts.length !== 3) return null;
  const [challenge, issuedPart, sig] = parts;
  if (!CHALLENGE.test(challenge) || !/^\d{1,12}$/.test(issuedPart)) return null;
  const expected = Buffer.from(mac(s, `${challenge}.${issuedPart}`));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const age = nowSeconds - Number(issuedPart);
  return { challenge, expired: age > NATIVE_LOGIN_MAX_AGE_SECONDS || age < -60 };
}

/** The login is parked: the grant that collects it, once, with the app's verifier. */
export function nativeLoginParked(grant: string): string {
  return `${NATIVE_LOGIN_RETURN}?result=ok&grant=${encodeURIComponent(grant)}`;
}

export function nativeLoginFailed(reason: string): string {
  return reason === 'denied'
    ? `${NATIVE_LOGIN_RETURN}?result=denied`
    : `${NATIVE_LOGIN_RETURN}?result=error&reason=${/^[a-z_]{1,40}$/.test(reason) ? reason : 'unknown'}`;
}

/**
 * Where a login the app started ends, given where the callback was going to send it. The app's own
 * address stays; from any web page only its `reason` word is kept, so nothing else a web answer may
 * hold (a session in its fragment above all) can reach the app's address.
 */
export function nativeLoginAnswer(location: string | null): string {
  if (location?.startsWith(`${NATIVE_LOGIN_RETURN}?`)) return location;
  try {
    return nativeLoginFailed(new URL(location ?? '').searchParams.get('reason') ?? 'unknown');
  } catch {
    return nativeLoginFailed('unknown');
  }
}
