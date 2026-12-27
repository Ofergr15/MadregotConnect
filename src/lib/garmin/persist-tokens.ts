import type { SupabaseClient } from '@supabase/supabase-js';
import { decrypt, encrypt } from '@/lib/encryption';
import type { GarminAuth } from './types';

/**
 * Q-188 PR 2 (gateway doc gap 3): write a refreshed Garmin token back to `athletes.garmin_auth`.
 *
 * garmin-connect refreshes OAuth2 (`exchange`, the step Garmin 429s most) whenever the loaded
 * token's `expires_at` has passed, but nothing saved the new one: every later client loaded the
 * same expired token from the row and paid for another refresh — per athlete, per cron tick.
 *
 * Call this once after a client is done (sync, member sync, details, segments, pushes, backfills,
 * wellness). It compares what the library holds now with what the client was built from and:
 *  - writes nothing when neither oauth1 nor oauth2 changed (no DB call at all);
 *  - otherwise encrypts with the same `encrypt` (same ENCRYPTION_KEY, same `{ email, tokens,
 *    lastAuth }` blob) that connect uses in store-auth.ts, keeping the row's email and lastAuth;
 *  - never throws and never logs token content: a failure is one warning line with the athlete
 *    id and a stage name, and the caller's sync carries on.
 *
 * Concurrency (two instances using one athlete's token at once). Last writer wins, with two guards:
 *  1. the write is a compare-and-swap on the ciphertext just read, so nothing written in between
 *     is overwritten blindly. `garmin_auth` is JSONB and holds the ciphertext as a JSON string, so
 *     the filter must be JSON too (quotes included): the bare text is "invalid input syntax for
 *     type json" (22P02), and from 18.12 to 23.12 no refreshed token was ever stored because of it;
 *  2. an older token never replaces a newer one: if the row's oauth2 `expires_at` is the same or
 *     later than ours (and oauth1 is the same), the row is newer or equal → skip. If the row's
 *     oauth1 is no longer the one we loaded, the athlete reconnected meanwhile → skip.
 *  A row whose credential is gone (disconnected) is never written back.
 */

type TokenPair = { oauth1?: unknown; oauth2?: unknown };

/** What GarminClient exposes for this; anything without it (a test fake) is skipped. */
export interface GarminTokenHolder {
  garminTokenSnapshot(): { loaded: GarminAuth; current: TokenPair | null };
  adoptTokens(tokens: TokenPair): void;
}

export type PersistOutcome = 'skipped' | 'unchanged' | 'written' | 'stale' | 'gone' | 'error';

type Db = Pick<SupabaseClient, 'from'>;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** oauth2 `expires_at` (epoch seconds, set by garmin-connect), when present. */
function expiry(oauth2: unknown): number | null {
  const v = (oauth2 as { expires_at?: unknown } | null | undefined)?.expires_at;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isHolder(client: unknown): client is GarminTokenHolder {
  const c = client as Partial<GarminTokenHolder> | null;
  return !!c && typeof c.garminTokenSnapshot === 'function' && typeof c.adoptTokens === 'function';
}

function warn(athleteId: string, stage: string, err?: unknown) {
  // Never the error message: a DB/driver message can echo the value it was handed.
  const code = (err as { code?: unknown } | null | undefined)?.code;
  console.warn('[garmin-tokens] refreshed token not stored', {
    athleteId,
    stage,
    ...(typeof code === 'string' ? { code } : {}),
    ...(err instanceof Error ? { error: err.name } : {}),
  });
}

export async function persistRefreshedGarminTokens(
  supabase: Db,
  athleteId: string | null | undefined,
  client: unknown,
): Promise<PersistOutcome> {
  if (!athleteId || !isHolder(client)) return 'skipped';
  let stage = 'snapshot';
  try {
    const { loaded, current } = client.garminTokenSnapshot();
    if (!current) return 'unchanged';
    const was = (loaded?.tokens ?? {}) as TokenPair;
    if (same(current.oauth1, was.oauth1) && same(current.oauth2, was.oauth2)) return 'unchanged';

    stage = 'read';
    const { data, error } = await supabase.from('athletes').select('garmin_auth').eq('id', athleteId).maybeSingle();
    if (error) { warn(athleteId, stage, error); return 'error'; }
    const raw = (data as { garmin_auth?: unknown } | null)?.garmin_auth;
    if (!raw) return 'gone';

    stage = 'decrypt';
    const stored = (typeof raw === 'string' ? decrypt(raw) : raw) as GarminAuth;
    const row = (stored?.tokens ?? {}) as TokenPair;

    // Someone else wrote the row since this client loaded it.
    if (!same(row, was) && !same(row.oauth1, was.oauth1)) return 'stale';
    const ours = expiry(current.oauth2);
    const theirs = expiry(row.oauth2);
    if (same(current.oauth1, row.oauth1) && ours != null && theirs != null && ours <= theirs) return 'stale';
    if (same(current.oauth1, row.oauth1) && same(current.oauth2, row.oauth2)) return 'unchanged';

    stage = 'write';
    const tokens = { ...(stored?.tokens ?? {}), oauth1: current.oauth1, oauth2: current.oauth2 };
    let update = supabase.from('athletes').update({ garmin_auth: encrypt({ ...stored, tokens }) }).eq('id', athleteId);
    if (typeof raw === 'string') update = update.eq('garmin_auth', JSON.stringify(raw));
    const { data: wrote, error: writeError } = await update.select('id');
    if (writeError) { warn(athleteId, stage, writeError); return 'error'; }
    if (!wrote || (Array.isArray(wrote) && wrote.length === 0)) return 'stale';

    // Later calls on this same client load the fresh token rather than the stale one again.
    client.adoptTokens({ oauth1: current.oauth1, oauth2: current.oauth2 });
    console.log('[garmin-tokens] refreshed token stored', {
      athleteId,
      oauth1: !same(current.oauth1, was.oauth1),
      oauth2: !same(current.oauth2, was.oauth2),
    });
    return 'written';
  } catch (err) {
    warn(athleteId, stage, err);
    return 'error';
  }
}

/** The same for a request's `Map<athleteId, client>` (backfills that keep one client per athlete). */
export async function persistRefreshedGarminTokensForAll(
  supabase: Db,
  clients: Map<string, unknown>,
): Promise<void> {
  for (const [athleteId, client] of clients) {
    await persistRefreshedGarminTokens(supabase, athleteId, client);
  }
}
