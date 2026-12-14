import { createHash, createPublicKey, timingSafeEqual, verify as verifySignature, type JsonWebKey } from 'crypto';

// ═════════════════════════════════════════════════════════════════════════════
// Sign in with Apple — verifying the identity token the native app hands us.
//
// The app runs ASAuthorizationAppleIDProvider with `nonce = sha256(raw)` and sends
// us `{ identityToken, nonce: raw }`. The token is a JWT signed by Apple (RS256)
// with one of the keys at https://appleid.apple.com/auth/keys. We accept it only if:
//   - the signature verifies against that key (kid + alg from the header, RS256 only)
//   - iss = https://appleid.apple.com
//   - aud = our bundle id (APPLE_BUNDLE_ID; comma-separated for a second build)
//   - exp is in the future (60 s skew), iat not in the future
//   - nonce = sha256(raw nonce) hex — so a token lifted from one sign-in can't be replayed
//     by someone who never had the raw nonce
//
// No dependency: node's crypto reads a JWK directly. The key set is cached for an hour and
// refetched once when a token names a kid we haven't seen (Apple rotates keys).
// ═════════════════════════════════════════════════════════════════════════════

export const APPLE_ISSUER = 'https://appleid.apple.com';
export const APPLE_JWKS_URL = 'https://appleid.apple.com/auth/keys';
const CLOCK_SKEW_S = 60;
const JWKS_TTL_MS = 60 * 60 * 1000;
/** A kid-miss refetch at most this often, so a flood of junk kids can't hammer Apple. */
const JWKS_MISS_REFETCH_MS = 60 * 1000;
const MAX_TOKEN_CHARS = 8_192;

export interface AppleJwk extends JsonWebKey {
  kid: string;
  kty: string;
  alg?: string;
  use?: string;
  n?: string;
  e?: string;
}

export interface AppleClaims {
  sub: string;
  email: string | null;
  emailVerified: boolean;
  isPrivateEmail: boolean;
}

export type AppleVerifyError =
  | 'malformed'
  | 'bad-alg'
  | 'unknown-key'
  | 'bad-signature'
  | 'bad-issuer'
  | 'bad-audience'
  | 'expired'
  | 'bad-nonce'
  | 'jwks-unavailable';

export type AppleVerifyResult = { ok: true; claims: AppleClaims } | { ok: false; error: AppleVerifyError };

export type JwksFetcher = () => Promise<AppleJwk[]>;

/** The audiences we accept: APPLE_BUNDLE_ID, comma-separated. Empty = not configured. */
export function appleAudiences(env: string | undefined = process.env.APPLE_BUNDLE_ID): string[] {
  return (env || '').split(',').map((s) => s.trim()).filter(Boolean);
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function b64urlJson(part: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Apple sends booleans as `true` or as the string "true" depending on the claim's age. */
function truthy(v: unknown): boolean {
  return v === true || v === 'true';
}

export async function fetchAppleJwks(fetchImpl: typeof fetch = fetch): Promise<AppleJwk[]> {
  const res = await fetchImpl(APPLE_JWKS_URL, { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
  if (!res.ok) throw new Error(`apple_jwks_${res.status}`);
  const body = (await res.json()) as { keys?: unknown };
  return Array.isArray(body.keys) ? (body.keys as AppleJwk[]).filter((k) => k && typeof k.kid === 'string') : [];
}

/** One cache per process. `fetcher` is injectable so tests never touch the network. */
export function createJwksCache(fetcher: JwksFetcher = () => fetchAppleJwks(), now: () => number = Date.now) {
  let keys: AppleJwk[] = [];
  let fetchedAt = 0;
  let lastMissFetch = 0;

  async function load(): Promise<void> {
    keys = await fetcher();
    fetchedAt = now();
  }

  return async function keyFor(kid: string): Promise<AppleJwk | null> {
    if (keys.length === 0 || now() - fetchedAt > JWKS_TTL_MS) await load();
    let key = keys.find((k) => k.kid === kid) || null;
    if (!key && now() - lastMissFetch > JWKS_MISS_REFETCH_MS) {
      lastMissFetch = now();
      await load();
      key = keys.find((k) => k.kid === kid) || null;
    }
    return key;
  };
}

const defaultKeyFor = createJwksCache();

export interface VerifyOptions {
  audiences: string[];
  rawNonce: string;
  keyFor?: (kid: string) => Promise<AppleJwk | null>;
  nowSeconds?: number;
}

export async function verifyAppleIdentityToken(token: unknown, opts: VerifyOptions): Promise<AppleVerifyResult> {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_TOKEN_CHARS) return { ok: false, error: 'malformed' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, error: 'malformed' };
  const [h, p, s] = parts;
  const header = b64urlJson(h);
  const payload = b64urlJson(p);
  if (!header || !payload) return { ok: false, error: 'malformed' };
  // RS256 only: an "alg: none" or HS256 header is refused before any key is looked up.
  if (header.alg !== 'RS256') return { ok: false, error: 'bad-alg' };
  if (typeof header.kid !== 'string' || !header.kid) return { ok: false, error: 'malformed' };

  let jwk: AppleJwk | null;
  try {
    jwk = await (opts.keyFor ?? defaultKeyFor)(header.kid);
  } catch {
    return { ok: false, error: 'jwks-unavailable' };
  }
  if (!jwk || jwk.kty !== 'RSA' || (jwk.alg && jwk.alg !== 'RS256')) return { ok: false, error: 'unknown-key' };

  let valid = false;
  try {
    const key = createPublicKey({ key: jwk, format: 'jwk' });
    valid = verifySignature('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, error: 'bad-signature' };

  if (payload.iss !== APPLE_ISSUER) return { ok: false, error: 'bad-issuer' };
  const aud = payload.aud;
  const auds = Array.isArray(aud) ? aud : [aud];
  if (opts.audiences.length === 0 || !auds.some((a) => typeof a === 'string' && opts.audiences.includes(a))) {
    return { ok: false, error: 'bad-audience' };
  }
  const nowS = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp + CLOCK_SKEW_S < nowS) return { ok: false, error: 'expired' };
  if (typeof payload.iat === 'number' && payload.iat - CLOCK_SKEW_S > nowS) return { ok: false, error: 'expired' };

  if (typeof opts.rawNonce !== 'string' || opts.rawNonce.length < 16 || opts.rawNonce.length > 256) return { ok: false, error: 'bad-nonce' };
  if (typeof payload.nonce !== 'string' || !safeEqual(payload.nonce, sha256Hex(opts.rawNonce))) return { ok: false, error: 'bad-nonce' };

  if (typeof payload.sub !== 'string' || !payload.sub) return { ok: false, error: 'malformed' };
  const email = typeof payload.email === 'string' && payload.email ? payload.email.trim().toLowerCase() : null;
  return {
    ok: true,
    claims: {
      sub: payload.sub,
      email,
      emailVerified: truthy(payload.email_verified),
      // Hide My Email: `is_private_email`, and the relay domain itself in case the claim is missing.
      isPrivateEmail: truthy(payload.is_private_email) || (email?.endsWith('@privaterelay.appleid.com') ?? false),
    },
  };
}
