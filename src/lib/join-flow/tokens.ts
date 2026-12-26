import { createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { keyed } from './limits';

/**
 * Two signed notes, kept nowhere on the server. Neither ever opens a session.
 *
 *  - `proof`: this phone typed the right code for this address. An hour, tied to the first request it makes.
 *  - `key`: this phone may see and correct one request, while the request still has the address it was given for.
 *
 * Each has its own label, so one is never accepted in place of the other.
 */
const PROOF_MS = 3_600_000;
const KEY_MS = 90 * 86_400_000;
/** After this, a declined person proves the address again before a new request. */
export const CODE_FRESH_MS = 86_400_000;

export interface Proof { email: string; id: string; provenAt: number }
export interface Key { requestId: string; emailHash: string; provenAt: number }

const LABEL = { p1: 'join-proof-v1', k1: 'join-key-v1' } as const;
type Kind = keyof typeof LABEL;

function mac(kind: Kind, body: string): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key || key.length < 32) throw new Error('no key');
  return createHmac('sha256', `${key}:${LABEL[kind]}`).update(body).digest('base64url');
}

function sign(kind: Kind, value: unknown): string {
  const body = `${kind}.${Buffer.from(JSON.stringify([Date.now(), value])).toString('base64url')}`;
  return `${body}.${mac(kind, body)}`;
}

function read<T>(kind: Kind, token: unknown, maxAge: number): T | null {
  if (typeof token !== 'string' || token.length > 2000) return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== kind) return null;
  const given = Buffer.from(parts[2]);
  const real = Buffer.from(mac(kind, `${parts[0]}.${parts[1]}`));
  if (given.length !== real.length || !timingSafeEqual(given, real)) return null;
  try {
    const [at, value] = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as [number, T];
    const age = Date.now() - at;
    return age <= maxAge && age >= -60_000 ? value : null;
  } catch {
    return null;
  }
}

export const hashOfEmail = (email: string) => keyed('join-email-v1', email);

export const signProof = (email: string, provenAt = Date.now()) => sign('p1', { email, id: randomUUID(), provenAt } satisfies Proof);
export const readProof = (token: unknown) => read<Proof>('p1', token, PROOF_MS);
export const signKey = (requestId: string, email: string, provenAt: number) => sign('k1', { requestId, emailHash: hashOfEmail(email), provenAt } satisfies Key);
export const readKey = (token: unknown) => read<Key>('k1', token, KEY_MS);
