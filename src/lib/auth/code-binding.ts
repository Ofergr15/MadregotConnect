import { codeMatches } from '@/lib/auth/email-code';
import { DEVICE_COOKIE, readDeviceToken } from '@/lib/auth/device-token';
import { keyed } from '@/lib/join-flow/limits';

/**
 * A sign-in code belongs to the device that asked for it. The app makes a random key once and sends it with the
 * request for a code and with every try (`device` in the body). The code's row is marked with a keyed tag of that
 * key, and only a try with the same key may compare against it, use up one of its tries or count towards its quarter
 * hour. A request without a key (an older app) asks for and tries only codes without one, as before.
 *
 * Stored in login_codes.code_hash, ahead of the code's own HMAC, so no column is added: `b1.<tag>.<hmac>`. A row
 * without the prefix is a code without a key. The key itself is never stored, only the tag.
 */
const BOUND = 'b1.';
const KEY = /^[A-Za-z0-9_-]{22,128}$/;

/** The device key of a request, or null when there is none or it is not one. */
export function deviceKey(input: unknown): string | null {
  return typeof input === 'string' && KEY.test(input) ? input : null;
}

function tagOf(email: string, key: string): string {
  return keyed('code-device-v1', `${email.toLowerCase().trim()}|${key}`).slice(0, 22);
}

/** The value to store for a code's HMAC, marked with the device's tag when there is a key. */
export function boundHash(email: string, hash: string, key: string | null): string {
  return key ? `${BOUND}${tagOf(email, key)}.${hash}` : hash;
}

/** Whether a request with this key (or none) may use the code stored as `stored`. */
export function sameDevice(email: string, stored: string, key: string | null): boolean {
  if (!stored.startsWith(BOUND)) return key === null;
  return key !== null && stored.startsWith(`${BOUND}${tagOf(email, key)}.`);
}

/** The typed code against a stored one, for a request with this key (or none). */
export function deviceCodeMatches(email: string, code: string, stored: string, key: string | null): boolean {
  if (!sameDevice(email, stored, key)) return false;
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
