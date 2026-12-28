import { CODE_TTL_MS, MAX_ATTEMPTS, codeMatches } from '@/lib/auth/email-code';
import { DEVICE_COOKIE, readDeviceToken } from '@/lib/auth/device-token';
import { keyed } from '@/lib/join-flow/limits';

/**
 * A sign-in code belongs to the device that asked for it. The app makes a random key once and sends it with the
 * request for a code and with every try (`device` in the body). The code's row is marked with a keyed tag of that
 * key, and only a try with the same key may use up one of its tries or count towards its quarter hour. A try is made
 * only while the device's newest code is live and has tries left (once it is spent, the device asks for a new one),
 * and is charged to the device's own codes; it is compared with the device's own
 * codes and with the address's newest one, so the newest mail works on the device that asked for it and on one that
 * asked earlier (the app and the browser each asking, say). A request without a key (an older app) is one device:
 * the codes without a key, as before.
 *
 * Stored in login_codes.code_hash, ahead of the code's own HMAC, so no column is added: `b1.<tag>.<hmac>`. A row
 * without the prefix is a code without a key. The key itself is never stored, only the tag.
 */
const BOUND = 'b1.';
const KEY = /^[A-Za-z0-9_-]{22,128}$/;

/** The device key of a request, or null when there is none or it is not one. */
export function deviceKey(input: unknown): string | null {
  if (typeof input !== 'string' || !KEY.test(input)) return null;
  // Without the server's key no tag can be made: the request is read as one without a key (a preview, say).
  try { tagOf('', input); } catch { return null; }
  return input;
}

function tagOf(email: string, key: string): string {
  return keyed('code-device-v1', `${email.toLowerCase().trim()}|${key}`).slice(0, 22);
}

/** The value to store for a code's HMAC, marked with the device's tag when there is a key. */
export function boundHash(email: string, hash: string, key: string | null): string {
  return key ? `${BOUND}${tagOf(email, key)}.${hash}` : hash;
}

/** Whether a code stored as `stored` was asked for by the device with this key (or by one without a key). The tag is
 * made once per call, not once per row. */
export function deviceOf(email: string, key: string | null): (stored: string) => boolean {
  if (key === null) return (stored) => !stored.startsWith(BOUND);
  const prefix = `${BOUND}${tagOf(email, key)}.`;
  return (stored) => stored.startsWith(prefix);
}

/** Whether a request with this key (or none) asked for the code stored as `stored`. */
export function sameDevice(email: string, stored: string, key: string | null): boolean {
  return deviceOf(email, key)(stored);
}

/** The typed code against a stored one, whichever device asked for it. */
export function storedCodeMatches(email: string, code: string, stored: string): boolean {
  const hash = stored.startsWith(BOUND) ? stored.slice(stored.indexOf('.', BOUND.length) + 1) : stored;
  return codeMatches(email, code, hash);
}

/** Whether this browser has signed in to this address before: the server-signed device cookie names it. */
export function signedInHereBefore(request: Request, email: string): boolean {
  const header = request.headers.get('cookie') ?? '';
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at < 0 || part.slice(0, at).trim() !== DEVICE_COOKIE) continue;
    let value = part.slice(at + 1).trim();
    try { value = decodeURIComponent(value); } catch { /* as sent */ }
    const owner = readDeviceToken(value);
    if (owner && owner === email.toLowerCase().trim()) return true;
  }
  return false;
}

/** A row still being sent by the sign-in route: written with no life (it ends as it is made), made live once the day
 * lets the mail go. Not a code yet. A closed account's notice is written spent, so it is never one. */
export function beingSent(r: { expires_at: string; created_at: string; attempts: number }): boolean {
  return r.attempts < MAX_ATTEMPTS && Date.parse(r.expires_at) - Date.parse(r.created_at) < CODE_TTL_MS / 2;
}
