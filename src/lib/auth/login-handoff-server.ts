import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { HANDOFF_TTL_MS } from '@/lib/auth/login-handoff';
import { pickAthleteRow, stravaIdFromAuthEmail, type IdentityRow } from '@/lib/auth/athlete-identity';
import { livingRows } from '@/lib/auth/closed-row';

/**
 * The server half of handing a Strava login back to the app that started it
 * (lib/auth/login-handoff explains why the handoff exists).
 *
 * A login that the Strava callback parks carries a short code. The page that ends the
 * login shows it, and the app types it in before it can collect the login. The code
 * never travels anywhere else: only its hash is stored (`grant_hash`, migration 469),
 * and a few wrong tries end the parked login for good (`grant_attempts`).
 *
 * A login the iPhone app started is the same, except that nobody types anything: its sign-in sheet
 * hands the app a long random grant in place of the short code (lib/auth/native-login).
 *
 * Rows that `/api/auth/install-key` parks have no code: the member was already signed
 * in when the row was made, and the verifier is the server's own. `grant_hash` null
 * means exactly that row; the Strava callback always writes one.
 *
 * Before migration 469 is pasted, the callback's insert fails, so no Strava login is
 * parked at all (the callback then signs in where the login finished, as it did before
 * migration 082), and `claimHandoff` still serves the install-key rows.
 */

export const HANDOFF_CODE_LENGTH = 6;
/** Wrong codes a parked login takes before it is spent. */
export const HANDOFF_CODE_TRIES = 5;

type Db = { from: (t: string) => any };

export function newHandoffCode(): string {
  return String(randomInt(0, 10 ** HANDOFF_CODE_LENGTH)).padStart(HANDOFF_CODE_LENGTH, '0');
}

/** What the iPhone app gets in place of a code: 32 random bytes, as 64 hex digits. */
export function newAppGrant(): string {
  return randomBytes(32).toString('hex');
}

/** The app's grant as it is, or a typed code: HANDOFF_CODE_LENGTH digits after spaces and dashes are dropped. */
export function normalizeHandoffCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (/^[0-9a-f]{64}$/.test(raw)) return raw;
  const s = raw.replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${HANDOFF_CODE_LENGTH}}$`).test(s) ? s : null;
}

/** Bound to the row's challenge, so one code is worth nothing for any other login. */
export function handoffGrantHash(challenge: string, code: string): string {
  return createHash('sha256').update(`${challenge}:${code}`).digest('hex');
}

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * Parks a finished Strava login under `challenge` and returns what collects it: the code a page shows
 * and the member types, or the grant the iPhone app is handed (`to`). Null when it could not be parked.
 */
export async function parkStravaLogin(db: Db, challenge: string, authEmail: string, to: 'page' | 'app' = 'page', now = Date.now()): Promise<string | null> {
  try {
    // Self-cleaning, so no cron has to remember this table exists.
    await db.from('login_handoffs').delete().lt('expires_at', new Date(now).toISOString());
  } catch { /* the insert below still decides */ }
  const code = to === 'app' ? newAppGrant() : newHandoffCode();
  try {
    const { error } = await db.from('login_handoffs').insert({
      challenge,
      auth_email: authEmail,
      expires_at: new Date(now + HANDOFF_TTL_MS).toISOString(),
      grant_hash: handoffGrantHash(challenge, code),
      grant_attempts: 0,
    });
    if (error) {
      console.error('login-handoff: park failed', error.message || error);
      return null;
    }
  } catch (err) {
    console.error('login-handoff: park failed', err);
    return null;
  }
  return code;
}

export type ClaimResult =
  | { kind: 'none' }
  /** The database did not answer: the login may still be waiting, so the app may ask again. */
  | { kind: 'unavailable' }
  | { kind: 'code_required'; attemptsLeft: number }
  | { kind: 'wrong_code'; attemptsLeft: number }
  | { kind: 'claimed'; authEmail: string; createdAt: string | null; expiresAt: string | null };

interface Row { auth_email: string; grant_hash?: string | null; grant_attempts?: number | null }

/** Postgres' undefined_column and PostgREST's schema cache: the only errors that mean 469 is not pasted yet. */
const MISSING_COLUMN = ['42703', 'PGRST204'];
/** The same two for the table itself (migration 082): nothing can be waiting. */
const MISSING_TABLE = ['42P01', 'PGRST205'];

/** Logged here, because the caller only learns that there was no answer. Never the challenge or a code. */
function unavailable(step: string, error: { code?: string; message?: string }): { kind: 'unavailable' } {
  console.error(`login-handoff: ${step} failed`, error.code ?? '', error.message ?? '');
  return { kind: 'unavailable' };
}

/** The live row, and whether the code columns exist yet (migration 469). */
async function readLive(db: Db, challenge: string, nowIso: string): Promise<{ row: Row | null; codeColumns: boolean } | { error: { code?: string; message?: string } }> {
  const withCode = await db.from('login_handoffs').select('auth_email, grant_hash, grant_attempts')
    .eq('challenge', challenge).is('claimed_at', null).gt('expires_at', nowIso).maybeSingle();
  if (!withCode.error) return { row: withCode.data ?? null, codeColumns: true };
  if (MISSING_TABLE.includes(withCode.error.code ?? '')) return { row: null, codeColumns: false };
  // Any other failure says nothing about the row, so nothing is handed over on it.
  if (!MISSING_COLUMN.includes(withCode.error.code ?? '')) return { error: withCode.error };
  // Before 469 the code columns are missing: only install-key rows can be waiting then.
  const plain = await db.from('login_handoffs').select('auth_email')
    .eq('challenge', challenge).is('claimed_at', null).gt('expires_at', nowIso).maybeSingle();
  if (plain.error) return { error: plain.error };
  return { row: plain.data ?? null, codeColumns: false };
}

/**
 * Collects the login parked under `challenge`, once. A row with a code needs that code. Every
 * try is counted before the code is looked at, and the last allowed wrong one spends the row.
 */
export async function claimHandoff(db: Db, challenge: string, code: string | null, now = Date.now()): Promise<ClaimResult> {
  const nowIso = new Date(now).toISOString();
  // A try that lost its turn to another one reads the row again. Each lost turn is a counted try of
  // somebody, so after this many the row is spent anyway.
  for (let turn = 0; turn <= HANDOFF_CODE_TRIES; turn++) {
    const live = await readLive(db, challenge, nowIso);
    if ('error' in live) return unavailable('read', live.error);
    if (!live.row?.auth_email) return { kind: 'none' };
    const { row, codeColumns } = live;

    // An install-key row: the verifier alone, as before. Claim and read in ONE statement;
    // `claimed_at IS NULL` in the WHERE clause is what makes the row single-use.
    if (!codeColumns || !row.grant_hash) {
      let q = db.from('login_handoffs').update({ claimed_at: nowIso })
        .eq('challenge', challenge).is('claimed_at', null).gt('expires_at', nowIso);
      if (codeColumns) q = q.is('grant_hash', null);
      const { data, error } = await q.select('auth_email, created_at, expires_at').maybeSingle();
      if (error) return unavailable('claim', error);
      if (!data?.auth_email) return { kind: 'none' };
      return claimedRow(data);
    }

    const attempts = Math.max(0, Number(row.grant_attempts) || 0);
    if (attempts >= HANDOFF_CODE_TRIES) {
      // The last try may be under way and right: the row is only refused here, and it expires by itself.
      return { kind: 'none' };
    }
    if (!code) return { kind: 'code_required', attemptsLeft: HANDOFF_CODE_TRIES - attempts };

    // Take the try first, against the count that was read: of two tries at once only one takes it.
    const next = attempts + 1;
    const taken = await db.from('login_handoffs').update({ grant_attempts: next })
      .eq('challenge', challenge).is('claimed_at', null).gt('expires_at', nowIso)
      .eq('grant_hash', row.grant_hash).eq('grant_attempts', attempts)
      .select('challenge').maybeSingle();
    if (taken.error) return unavailable('count', taken.error);
    if (!taken.data) continue;

    if (!sameHash(handoffGrantHash(challenge, code), row.grant_hash)) {
      if (next >= HANDOFF_CODE_TRIES) {
        await db.from('login_handoffs').update({ claimed_at: nowIso }).eq('challenge', challenge).is('claimed_at', null);
      }
      return { kind: 'wrong_code', attemptsLeft: HANDOFF_CODE_TRIES - next };
    }

    const { data, error } = await db.from('login_handoffs').update({ claimed_at: nowIso })
      .eq('challenge', challenge).is('claimed_at', null).gt('expires_at', nowIso).eq('grant_hash', row.grant_hash)
      .select('auth_email, created_at, expires_at').maybeSingle();
    if (error) return unavailable('claim', error);
    if (!data?.auth_email) return { kind: 'none' };
    return claimedRow(data);
  }
  return { kind: 'none' };
}

function claimedRow(data: { auth_email: string; created_at?: string | null; expires_at?: string | null }): ClaimResult {
  return { kind: 'claimed', authEmail: data.auth_email, createdAt: data.created_at ?? null, expiresAt: data.expires_at ?? null };
}

/**
 * The athlete a collected login belongs to, chosen as requireSession chooses it. For the session's own
 * metadata: the iPhone app reads its member's id there. Best effort, null when it can't be told.
 */
export async function athleteOfLogin(db: Db, authEmail: string): Promise<string | null> {
  const email = authEmail.toLowerCase().trim();
  try {
    const stravaId = stravaIdFromAuthEmail(email);
    const base = db.from('athletes').select('id, email, role, status, created_at, strava_athlete_id');
    // `.or` only for an address of our own shape (digits), so nothing can be smuggled into the filter.
    const { data, error } = await (stravaId ? base.or(`email.eq.${email},strava_athlete_id.eq.${stravaId}`) : base.eq('email', email));
    if (error || !Array.isArray(data)) return null;
    const rows = data as IdentityRow[];
    const row = stravaId ? pickAthleteRow(rows, stravaId) : rows.find((r) => r.status === 'active') ?? livingRows(rows)[0];
    return row?.id ?? null;
  } catch {
    return null;
  }
}
