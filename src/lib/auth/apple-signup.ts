import { appleAudiences, verifyAppleIdentityToken, type VerifyOptions } from '@/lib/auth/apple-identity';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { isMissingColumn } from '@/lib/supabase/schema-drift';

/**
 * Carrying a Sign in with Apple identity through the join queue (migration 422).
 *
 * A new person who taps "Sign in with Apple" gets 403 not-linked, lands on the join form
 * and submits POST /api/public/signup. Before this, nothing of the Apple attempt reached
 * the request, so after approval the next Apple sign-in still failed for anyone who chose
 * Hide My Email or typed a different address (matching is by sub, else verified non-relay
 * email — lib/auth/apple-signin).
 *
 * Rules:
 *  - Only a `sub` we VERIFIED ourselves is ever stored. A client-sent sub is never read.
 *    Bad / missing token → no sub, the signup proceeds exactly as before.
 *  - The sub never leaves the server: no route returns signup_requests.apple_sub.
 *  - Copying to athletes.apple_sub at approval never steals: if another athlete holds it
 *    (unique index, migration 398) it is skipped and logged, and the approval stands.
 *  - Pre-migration (column missing) every step is a silent no-op.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };

/** The verified Apple `sub` from a signup body, or null. Never throws. */
export async function verifiedSignupAppleSub(
  body: { appleIdentityToken?: unknown; appleNonce?: unknown },
  opts: { audiences?: string[]; keyFor?: VerifyOptions['keyFor']; nowSeconds?: number } = {},
): Promise<string | null> {
  if (typeof body.appleIdentityToken !== 'string' || !body.appleIdentityToken) return null;
  const audiences = opts.audiences ?? appleAudiences();
  if (audiences.length === 0) return null;
  const rawNonce = typeof body.appleNonce === 'string' ? body.appleNonce : '';
  try {
    const r = await verifyAppleIdentityToken(body.appleIdentityToken, {
      audiences,
      rawNonce,
      keyFor: opts.keyFor,
      nowSeconds: opts.nowSeconds,
    });
    if (!r.ok) {
      console.warn('[signup] apple token refused, signing up without it:', r.error);
      return null;
    }
    return typeof r.claims.sub === 'string' && r.claims.sub ? r.claims.sub : null;
  } catch {
    return null;
  }
}

/**
 * Stamp the verified sub on the request this submission created. Never throws.
 *
 * Only while the row is still this submission's: it has the secret hash set by it, or none (that write
 * failed). The owner of the address may take the row over in between (lib/join-flow/requests), which always
 * sets another hash; the sub of whoever typed the address first must not reach the owner's account.
 * Before migration 189 there is no hash and no taking over: by id alone, as ever.
 */
export async function stampSignupAppleSub(db: Db, requestId: string, sub: string, secretHash: string): Promise<boolean> {
  try {
    const write = () => db.from('signup_requests').update({ apple_sub: sub }).eq('id', requestId);
    let { data, error } = await write().or(`status_secret_hash.is.null,status_secret_hash.eq.${secretHash}`).select('id');
    if (error && isMissingColumn(error, 'status_secret_hash')) ({ data, error } = await write().select('id'));
    if (error) {
      if (!isMissingColumn(error, 'apple_sub')) console.error('[signup] failed to store apple sub:', error);
      return false;
    }
    return !!data?.length;
  } catch (err) {
    console.error('[signup] failed to store apple sub:', err);
    return false;
  }
}

export type AppleCarryResult = 'linked' | 'none' | 'clash' | 'not-ready' | 'not-allowed' | 'failed';

/**
 * At approval: copy the request's apple_sub onto the athlete, only if no other athlete
 * holds it and the athlete has none yet. Never throws — the approval must not fail on it.
 */
export async function carryAppleSubToAthlete(db: Db, requestId: string, athleteId: string): Promise<AppleCarryResult> {
  try {
    const req = await db.from('signup_requests').select('apple_sub').eq('id', requestId).maybeSingle();
    if (req.error) return isMissingColumn(req.error, 'apple_sub') ? 'not-ready' : 'failed';
    const sub = req.data?.apple_sub;
    if (typeof sub !== 'string' || !sub) return 'none';

    const taken = await db.from('athletes').select('id').eq('apple_sub', sub).limit(2);
    if (taken.error) return isMissingColumn(taken.error, 'apple_sub') ? 'not-ready' : 'failed';
    const holders = (taken.data || []) as Array<{ id: string }>;
    if (holders.some((h) => h.id === athleteId)) return 'linked';
    if (holders.length > 0) {
      console.warn('[approve] apple sub already held by another athlete; not linked', { requestId, athleteId });
      return 'clash';
    }

    // The address on a request is only typed: it proves nothing about a row with staff rights.
    if (await rowGivesMore(db as never, athleteId, null)) {
      console.warn('[approve] apple sub not linked: the athlete has staff rights', { requestId, athleteId });
      return 'not-allowed';
    }

    const upd = await db.from('athletes').update({ apple_sub: sub }).eq('id', athleteId).is('apple_sub', null).select('id');
    if (upd.error) {
      if (upd.error.code === '23505') {
        console.warn('[approve] apple sub clash on write; not linked', { requestId, athleteId });
        return 'clash';
      }
      return isMissingColumn(upd.error, 'apple_sub') ? 'not-ready' : 'failed';
    }
    if (!upd.data || upd.data.length === 0) {
      console.warn('[approve] athlete already holds a different apple sub; not linked', { requestId, athleteId });
      return 'clash';
    }
    return 'linked';
  } catch (err) {
    console.error('[approve] failed to carry apple sub:', err);
    return 'failed';
  }
}
