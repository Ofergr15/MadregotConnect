import { randomBytes, scrypt, timingSafeEqual } from 'crypto';

/** Characters, not bytes. No rule about capitals or signs. */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

/** One of the settings OWASP lists for scrypt: 32 MB for each check. */
const COST = { N: 2 ** 15, r: 8, p: 3 } as const;
const KEY_BYTES = 32;
const MAX_MEM = 64 * 1024 * 1024;
/** Each check takes 32 MB on purpose, so only a few run at once on one server. */
export const AT_ONCE = 4;
let running = 0;

/** No place for another check now: the person tries again in a moment. */
export class PasswordBusy extends Error {
  constructor() { super('password checks are full'); this.name = 'PasswordBusy'; }
}

/** The same letters typed on another keyboard are the same password. */
const plain = (typed: string) => typed.normalize('NFKC');

export function passwordProblem(typed: unknown): 'too_short' | 'too_long' | null {
  if (typeof typed !== 'string') return 'too_short';
  if (typed.length > PASSWORD_MAX * 4) return 'too_long';
  const length = [...plain(typed)].length;
  return length < PASSWORD_MIN ? 'too_short' : length > PASSWORD_MAX ? 'too_long' : null;
}

async function derive(typed: string, salt: Buffer, cost: { N: number; r: number; p: number }): Promise<Buffer> {
  if (running >= AT_ONCE) throw new PasswordBusy();
  running++;
  try {
    return await new Promise<Buffer>((done, fail) => {
      scrypt(plain(typed), salt, KEY_BYTES, { ...cost, maxmem: MAX_MEM }, (err, key) => (err ? fail(err) : done(key)));
    });
  } finally { running--; }
}

/** `scrypt$N$r$p$salt$key`: the settings are kept with it, so they can be raised later. */
export async function scramble(typed: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(typed, salt, COST);
  return ['scrypt', COST.N, COST.r, COST.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

/**
 * Is it this password? `kept` null = there is none: the same work is done and the answer is no, so the time says nothing.
 * Throws PasswordBusy when full.
 */
export async function isPassword(typed: string, kept: string | null): Promise<boolean> {
  const [kind, n, r, p, salt, key] = (kept ?? '').split('$');
  const known = kind === 'scrypt' && !!salt && !!key;
  const cost = known ? { N: Number(n), r: Number(r), p: Number(p) } : COST;
  const got = await derive(typed, known ? Buffer.from(salt, 'base64url') : randomBytes(16), cost);
  const want = known ? Buffer.from(key, 'base64url') : randomBytes(KEY_BYTES);
  return got.length === want.length && timingSafeEqual(got, want) && known;
}
