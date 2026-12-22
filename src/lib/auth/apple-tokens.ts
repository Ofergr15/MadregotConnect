import { createPrivateKey, sign, type KeyObject } from 'crypto';
import { after } from 'next/server';
import { APPLE_ISSUER, sha256Hex } from '@/lib/auth/apple-identity';
import { DELETED_PROOF_COLUMNS, isProvenDeleted, type DeletedProofRow } from '@/lib/account/deleted-proof';
import { decrypt, encrypt } from '@/lib/encryption';
import { isMissingColumn, isMissingTable } from '@/lib/supabase/schema-drift';

// ═════════════════════════════════════════════════════════════════════════════
// Sign in with Apple — the token half (App Store guideline 5.1.1(v), Apple TN3194).
//
// Deleting an account must also tell Apple the person is no longer ours
// (POST /auth/revoke). Apple only accepts a refresh or access token for that, and the
// only way to get one is the one-time `authorizationCode` the app receives beside the
// identity token (valid five minutes). So: exchange the code when the app sends it, keep
// the refresh token encrypted in `apple_auth_tokens` (migration 460), and use it exactly
// once, when the account is really deleted.
//
// OFF until the three key env vars AND APPLE_BUNDLE_ID are set: without them nothing here
// calls Apple or reads the table. Nothing here ever throws into its caller, and nothing
// here can refuse a sign-in, a signup or a deletion.
//
// One row per Apple ID, keyed by a hash of the `sub`. The sub itself is only inside the encrypted
// value, beside the token: before ANY revocation the run asks the database whether an account or a
// waiting join request uses that Apple ID now, and an unanswered question is never a yes to revoking.
//   live    an account holds this Apple ID.
//   held    exchanged for somebody with no account yet (not-linked, or a join request
//           waiting). Looked at again at `next_attempt_at`, and revoked if still nobody's.
//   revoke  the account was deleted; due at `next_attempt_at`, retried with a backoff.
// A row is deleted as soon as Apple confirms. The token is never logged or returned.
// docs/apple-sign-in.md has the owner steps and the failure table.
// ═════════════════════════════════════════════════════════════════════════════

export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
export const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke';
const TABLE = 'apple_auth_tokens';
const TIMEOUT_MS = 5_000;
const CLIENT_SECRET_TTL_S = 300;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Tapped Apple, has no account and never asked to join. */
export const HOLD_SIGNIN_MS = 2 * DAY;
/** Asked to join; long enough for any approval, and a rejected request does not keep a token for good. */
export const HOLD_SIGNUP_MS = 90 * DAY;
/** A revocation that still fails after this is dropped with an error log, so a deleted person's token does not stay. */
export const GIVE_UP_MS = 30 * DAY;
/** …and never before a few real tries: the key may have been missing for all of those 30 days. */
const MIN_ATTEMPTS = 5;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any };
type DbError = { code?: string; message?: string } | null;

const notMigrated = (e: unknown) => isMissingTable(e) || isMissingColumn(e);

// ── Configuration ────────────────────────────────────────────────────────────

export interface AppleTokenConfig { teamId: string; keyId: string; key: KeyObject }

/** Accepts the .p8 as is, with literal "\n", or base64 of the whole file. */
function readKey(raw: string): KeyObject | null {
  let pem = raw.trim().replace(/\\n/g, '\n');
  if (!pem.includes('BEGIN')) pem = Buffer.from(pem, 'base64').toString('utf8');
  try {
    const key = createPrivateKey(pem);
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
  } catch {
    return null;
  }
}

/** null = the feature is off (a value missing, or a key that is not a P-256 private key). */
export function appleTokenConfig(env: Record<string, string | undefined> = process.env): AppleTokenConfig | null {
  const teamId = env.APPLE_TEAM_ID?.trim();
  const keyId = env.APPLE_SIGNIN_KEY_ID?.trim();
  const raw = env.APPLE_SIGNIN_PRIVATE_KEY;
  if (!teamId || !keyId || !raw?.trim() || !env.APPLE_BUNDLE_ID?.trim()) return null;
  const key = readKey(raw);
  if (!key) {
    console.error('[apple-tokens] APPLE_SIGNIN_PRIVATE_KEY is not a usable P-256 key; token revocation is off');
    return null;
  }
  return { teamId, keyId, key };
}

/** Apple's `client_secret`: an ES256 JWT, made per call and good for five minutes. */
export function appleClientSecret(cfg: AppleTokenConfig, clientId: string, nowMs: number = Date.now()): string {
  const iat = Math.floor(nowMs / 1000);
  const part = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${part({ alg: 'ES256', kid: cfg.keyId })}.${part({ iss: cfg.teamId, iat, exp: iat + CLIENT_SECRET_TTL_S, aud: APPLE_ISSUER, sub: clientId })}`;
  const signature = sign('sha256', Buffer.from(body), { key: cfg.key, dsaEncoding: 'ieee-p1363' });
  return `${body}.${signature.toString('base64url')}`;
}

function jwtPayload(token: unknown): Record<string, unknown> | null {
  try {
    const v = JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

/** The client id an ALREADY VERIFIED identity token was issued to: the code only works with the same one. */
export function identityTokenClientId(verifiedToken: unknown, audiences: string[]): string | null {
  const aud = jwtPayload(verifiedToken)?.aud;
  return (Array.isArray(aud) ? aud : [aud]).find((a): a is string => typeof a === 'string' && audiences.includes(a)) ?? null;
}

// ── Apple's two endpoints ────────────────────────────────────────────────────

/** `down` = no usable answer (network, timeout, 429, 5xx). Otherwise Apple's own `error` value. */
type AppleAnswer = { ok: true; body: Record<string, unknown> } | { ok: false; error: string; down: boolean };

async function askApple(url: string, form: Record<string, string>, timeoutMs: number = TIMEOUT_MS): Promise<AppleAnswer> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(form).toString(),
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown> | null;
    if (res.ok) return { ok: true, body: body ?? {} };
    // Only a short code is kept, never the body.
    const error = typeof body?.error === 'string' ? body.error.slice(0, 40) : `http_${res.status}`;
    return { ok: false, error, down: res.status === 429 || res.status >= 500 };
  } catch {
    return { ok: false, error: 'unreachable', down: true };
  }
}

export type ExchangeResult = { ok: true; refreshToken: string } | { ok: false; error: string };

/** One authorization code → a refresh token for `sub`. Tried twice when Apple does not answer. */
export async function exchangeAppleCode(cfg: AppleTokenConfig, input: { code: string; clientId: string; sub: string }): Promise<ExchangeResult> {
  const ask = () => askApple(APPLE_TOKEN_URL, {
    client_id: input.clientId, client_secret: appleClientSecret(cfg, input.clientId), code: input.code, grant_type: 'authorization_code',
  });
  let r = await ask();
  if (!r.ok && r.down) r = await ask();
  if (!r.ok) return { ok: false, error: r.error };
  // The id_token comes from Apple over TLS. A code that belongs to another Apple ID must never be
  // stored under this one: deleting this account would then cut somebody else's.
  if (jwtPayload(r.body.id_token)?.sub !== input.sub) return { ok: false, error: 'sub_mismatch' };
  const refreshToken = r.body.refresh_token;
  return typeof refreshToken === 'string' && refreshToken ? { ok: true, refreshToken } : { ok: false, error: 'no_refresh_token' };
}

// ── Whose is it now ──────────────────────────────────────────────────────────

const failure = (err: unknown): NonNullable<DbError> => ({ message: (err as Error)?.message || 'failed' });

/** One database call, asked again once when it fails for any reason but "not migrated". Never throws. */
async function twice(what: () => PromiseLike<{ data?: unknown; error: DbError }>): Promise<{ data?: unknown; error: DbError }> {
  const once = async () => { try { return await what(); } catch (err) { return { error: failure(err) }; } };
  const first = await once();
  return first.error && !notMigrated(first.error) ? once() : first;
}

export type AppleHolder = 'account' | 'request' | 'nobody' | 'unknown';

/**
 * Living unless PROVEN deleted (lib/account/deleted-proof): the `deleted+` address alone is not proof, a
 * Strava sign-in adopts such a row. `gone` = the row the caller has just deleted, whose status is not
 * written yet: the caller is the proof.
 */
const isLiving = (gone?: string) => (r: DeletedProofRow) => r.id !== gone && !isProvenDeleted(r);

/**
 * The join requests carrying this Apple ID, split: `inUse` = still waiting, or approved for an athlete who
 * is still here (approved while the old account held the Apple ID, so it was never copied over); `spent` =
 * everything else. null = a read failed.
 */
async function requestsOf(db: Db, sub: string, gone?: string): Promise<{ inUse: string[]; spent: string[] } | null> {
  const r = await twice(() => db.from('signup_requests').select('id, status, athlete_id').eq('apple_sub', sub));
  if (r.error) return notMigrated(r.error) ? { inUse: [], spent: [] } : null;
  const rows = (r.data ?? []) as Array<{ id: string; status: string; athlete_id: string | null }>;
  const approvedFor = rows.filter((x) => x.status === 'approved' && x.athlete_id).map((x) => x.athlete_id as string);
  let living = new Set<string>();
  if (approvedFor.length) {
    const a = await twice(() => db.from('athletes').select(DELETED_PROOF_COLUMNS).in('id', approvedFor));
    if (a.error) return null;
    living = new Set(((a.data ?? []) as DeletedProofRow[]).filter(isLiving(gone)).map((x) => x.id));
  }
  const used = (x: (typeof rows)[number]) => x.status === 'pending' || (x.status === 'approved' && !!x.athlete_id && living.has(x.athlete_id));
  return { inUse: rows.filter(used).map((x) => x.id), spent: rows.filter((x) => !used(x)).map((x) => x.id) };
}

/**
 * Who uses this Apple ID now: an account (removed ones too, they can be restored; a row proven
 * deleted does not count), else a join request in use (`requestsOf`), else nobody. `unknown` = a read
 * failed; callers must never revoke or erase on it.
 */
export async function appleHolder(db: Db, sub: string, gone?: string): Promise<AppleHolder> {
  const a = await twice(() => db.from('athletes').select(DELETED_PROOF_COLUMNS).eq('apple_sub', sub).limit(5));
  if (a.error) return 'unknown';
  if (((a.data ?? []) as DeletedProofRow[]).some(isLiving(gone))) return 'account';
  const requests = await requestsOf(db, sub, gone);
  if (!requests) return 'unknown';
  return requests.inUse.length > 0 ? 'request' : 'nobody';
}

// ── Storing ──────────────────────────────────────────────────────────────────

const MAX_CODE_CHARS = 2_048;

export interface AppleAuthorization {
  /** A sub WE verified (lib/auth/apple-identity). Never one from a request body. */
  sub: string;
  clientId: string | null;
  /** The client's `authorizationCode`, unvalidated. Absent on app versions that do not send it. */
  code?: unknown;
  /** `account`: signed in or linked. `signin`: no account. `signup`: a join request was just created. */
  from: 'account' | 'signin' | 'signup';
}

export type RememberResult = 'live' | 'held' | 'revoke' | 'nothing' | 'not-configured' | 'not-migrated' | 'failed';

/**
 * Remember a verified Apple authorization. Exchanges the code when there is one, and keeps the row's
 * state right either way: an Apple ID that belongs to an account again leaves the revocation queue
 * (someone who deleted their account and came back must not be cut off by the old request).
 * A failed exchange never replaces a token already stored. Never throws.
 */
export async function rememberAppleAuthorization(db: Db, a: AppleAuthorization): Promise<RememberResult> {
  try {
    const cfg = appleTokenConfig();
    if (!cfg) return 'not-configured';
    const subHash = sha256Hex(a.sub);
    // Read first: with no table there is nowhere to keep a token, so none is asked for.
    const found = await db.from(TABLE).select('state, next_attempt_at').eq('sub_hash', subHash).maybeSingle();
    if (found.error) {
      if (notMigrated(found.error)) return 'not-migrated';
      throw found.error;
    }
    const existing = found.data as { state: string; next_attempt_at: string | null } | null;

    let fresh: { token_enc: string; client_id: string } | null = null;
    if (typeof a.code === 'string' && a.code && a.code.length <= MAX_CODE_CHARS && a.clientId) {
      const r = await exchangeAppleCode(cfg, { code: a.code, clientId: a.clientId, sub: a.sub });
      if (r.ok) fresh = { token_enc: encrypt({ refresh_token: r.refreshToken, sub: a.sub }), client_id: a.clientId };
      else console.warn('[apple-tokens] code exchange failed:', r.error);
    }
    if (!fresh && !existing) return 'nothing';

    // Asked AFTER the exchange: an account deleted meanwhile no longer holds the Apple ID.
    // An approval landing between this read and the write leaves a `held` row for a member; the run
    // that would revoke it asks again and makes it live.
    const holder = await appleHolder(db, a.sub);
    const owned = holder === 'account' || (holder === 'unknown' && a.from === 'account');

    const now = Date.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    let next: Record<string, unknown>;
    if (owned) next = { state: 'live', next_attempt_at: null, revoke_requested_at: null };
    else if (a.from === 'account' && holder === 'nobody') next = { state: 'revoke', next_attempt_at: iso(now), revoke_requested_at: iso(now) };
    // A second tap by somebody with no account changes nothing unless it brought a new token.
    else if (!fresh && a.from === 'signin') return 'nothing';
    else {
      const until = now + (a.from !== 'signin' ? HOLD_SIGNUP_MS : HOLD_SIGNIN_MS);
      const before = existing?.state === 'held' && existing.next_attempt_at ? Date.parse(existing.next_attempt_at) : 0;
      next = { state: 'held', next_attempt_at: iso(Math.max(until, before)), revoke_requested_at: null };
    }
    const row = { ...next, ...(fresh ?? {}), attempts: 0, last_error: null, updated_at: iso(now) };
    const { error } = fresh
      ? await db.from(TABLE).upsert({ sub_hash: subHash, ...row }, { onConflict: 'sub_hash' })
      : await db.from(TABLE).update(row).eq('sub_hash', subHash);
    if (error) throw error;
    return next.state as RememberResult;
  } catch (err) {
    console.error('[apple-tokens] could not store the authorization:', (err as { message?: string })?.message ?? 'failed');
    return 'failed';
  }
}

// ── Deleting ─────────────────────────────────────────────────────────────────

/** The Apple ID on a row, read BEFORE the row is anonymised or deleted. null when none / no column. */
export async function readAppleSub(db: Db, athleteId: string): Promise<string | null> {
  const { data, error } = await twice(() => db.from('athletes').select('apple_sub').eq('id', athleteId).maybeSingle());
  if (error) {
    if (!notMigrated(error)) console.error('[apple-tokens] could not read the Apple ID before a deletion; it may stay unrevoked:', error.message);
    return null;
  }
  const sub = (data as { apple_sub?: unknown } | null)?.apple_sub;
  return typeof sub === 'string' && sub ? sub : null;
}

/** Forget the Apple ID of a deleted account. Never touches a living row or a request still in use. */
async function eraseAppleSub(db: Db, sub: string, gone?: string): Promise<void> {
  const report = (table: string, error: DbError) => {
    if (error && !notMigrated(error)) console.error(`[apple-tokens] Apple ID NOT erased from ${table}:`, error.message);
  };
  const rows = await twice(() => db.from('athletes').select(DELETED_PROOF_COLUMNS).eq('apple_sub', sub));
  const living = isLiving(gone);
  const dead = gone ? [gone] : ((rows.data ?? []) as DeletedProofRow[]).filter((r) => !living(r)).map((r) => r.id);
  if (rows.error && !gone) report('athletes', rows.error);
  else if (dead.length) report('athletes', (await twice(() => db.from('athletes').update({ apple_sub: null }).in('id', dead).eq('apple_sub', sub))).error);
  const requests = await requestsOf(db, sub, gone);
  if (!requests) report('signup_requests', { message: 'could not read them' });
  else if (requests.spent.length) {
    report('signup_requests', (await twice(() => db.from('signup_requests').update({ apple_sub: null }).in('id', requests.spent))).error);
  }
}

/** Is a token stored, and is it now waiting to be revoked (or kept for a join request in use)? */
async function queueRevocation(db: Db, sub: string, state: 'revoke' | 'held'): Promise<boolean> {
  const at = new Date();
  const { data, error } = await twice(() => db.from(TABLE).update({
    state, attempts: 0, last_error: null, updated_at: at.toISOString(),
    revoke_requested_at: state === 'revoke' ? at.toISOString() : null,
    next_attempt_at: new Date(at.getTime() + (state === 'revoke' ? 0 : HOLD_SIGNUP_MS)).toISOString(),
  }).eq('sub_hash', sha256Hex(sub)).select('sub_hash'));
  if (error && !notMigrated(error)) console.error('[apple-tokens] revocation NOT queued:', error.message);
  return !error && ((data ?? []) as unknown[]).length > 0;
}

/**
 * The account behind `sub` is GONE (anonymised or deleted, not merely removed): queue the revocation
 * and erase the Apple ID, so the same person can join again. If a join request of theirs is still
 * waiting, or was approved for another living account, that request keeps it and the token is held for it instead.
 * Call it after the point of no return. Database only, idempotent, never throws, never fails the deletion.
 *
 * `gone` = the id of a row that was anonymised, not deleted, by the caller just now.
 * `queued: false` = no token was stored: only the person can cut it, in their Apple settings.
 */
export async function releaseAppleIdentity(db: Db, sub: string, gone?: string): Promise<{ queued: boolean }> {
  const holder = await appleHolder(db, sub, gone);
  // A living account has it (a delete that matched no row, or they are back already): nothing to release.
  if (holder === 'account') {
    console.error('[apple-tokens] a living account holds this Apple ID; left as it is');
    return { queued: true };
  }
  // On `unknown` it is still queued: the run proves nobody holds it before it asks Apple.
  const queued = await queueRevocation(db, sub, holder === 'request' ? 'held' : 'revoke');
  await eraseAppleSub(db, sub, gone);
  return { queued };
}

/** 5 min, 10, 20 … at most a day. */
export function revokeBackoffMs(attempts: number): number {
  return Math.min(5 * MINUTE * 2 ** Math.max(0, attempts - 1), DAY);
}

export interface RevocationReport { revoked: number; retry: number; gaveUp: number }

interface DueRow { sub_hash: string; client_id: string; token_enc: string; state: string; attempts: number; revoke_requested_at: string | null }

/**
 * Work through what is due. Runs right after a deletion and at the end of every cron tick. Never throws.
 * Each row is revoked only once a read has PROVED nobody uses the Apple ID: an account → live, a request
 * in use → held again, a failed read → asked again later.
 * Apple answers 200 both for "revoked" and for "was already invalid"; `invalid_grant` means the token
 * is dead. Either way there is nothing left to revoke and the row goes.
 */
export async function processAppleRevocations(db: Db, opts: { limit?: number; budgetMs?: number } = {}): Promise<RevocationReport> {
  const report: RevocationReport = { revoked: 0, retry: 0, gaveUp: 0 };
  try {
    const cfg = appleTokenConfig();
    if (!cfg) return report;
    const deadline = Date.now() + (opts.budgetMs ?? TIMEOUT_MS);
    const { data, error } = await db.from(TABLE)
      .select('sub_hash, client_id, token_enc, state, attempts, revoke_requested_at')
      .in('state', ['revoke', 'held']).lte('next_attempt_at', new Date().toISOString())
      .order('next_attempt_at', { ascending: true }).limit(opts.limit ?? 10);
    if (error) {
      if (!notMigrated(error)) console.error('[apple-tokens] queue read failed:', error.message);
      return report;
    }
    for (const row of (data || []) as DueRow[]) {
      if (deadline - Date.now() < 500) break;
      const now = Date.now();
      const iso = (ms: number) => new Date(ms).toISOString();
      const attempts = row.attempts + 1;
      // Take it first, on the exact state read, so two runs never do the same row. Every write below
      // names this attempt too: a person who came back meanwhile reset it, and wins.
      const taken = await db.from(TABLE)
        .update({ attempts, next_attempt_at: iso(now + revokeBackoffMs(attempts)), updated_at: iso(now) })
        .eq('sub_hash', row.sub_hash).eq('state', row.state).eq('attempts', row.attempts).select('sub_hash');
      if (taken.error || !(taken.data || []).length) continue;
      const write = async (patch: Record<string, unknown>) => {
        await db.from(TABLE).update(patch).eq('sub_hash', row.sub_hash).eq('state', row.state).eq('attempts', attempts);
      };

      let secret: { refresh_token?: string; sub?: string } = {};
      try { secret = decrypt(row.token_enc) as typeof secret; } catch { /* handled as undecryptable */ }
      const holder = secret.sub ? await appleHolder(db, secret.sub) : 'unknown';
      if (holder === 'account') {
        await write({ state: 'live', attempts: 0, next_attempt_at: null, revoke_requested_at: null, last_error: null });
        continue;
      }
      if (holder === 'request') {
        await write({ state: 'held', attempts: 0, next_attempt_at: iso(now + HOLD_SIGNUP_MS), revoke_requested_at: null, last_error: null });
        continue;
      }

      let answer: AppleAnswer;
      if (holder === 'unknown') answer = { ok: false, error: secret.sub ? 'holder_unknown' : 'undecryptable', down: true };
      else {
        answer = await askApple(APPLE_REVOKE_URL, {
          client_id: row.client_id, client_secret: appleClientSecret(cfg, row.client_id), token: secret.refresh_token ?? '', token_type_hint: 'refresh_token',
        }, Math.max(500, Math.min(TIMEOUT_MS, deadline - Date.now())));
      }

      const done = answer.ok || answer.error === 'invalid_grant';
      const requestedAt = row.revoke_requested_at ?? (holder === 'nobody' ? iso(now) : null);
      const giveUp = !done && attempts >= MIN_ATTEMPTS && !!requestedAt && now - Date.parse(requestedAt) > GIVE_UP_MS;
      if (done || giveUp) {
        await db.from(TABLE).delete().eq('sub_hash', row.sub_hash).eq('state', row.state).eq('attempts', attempts);
        // Normally long gone; this catches a deletion whose own erase failed.
        if (secret.sub && holder === 'nobody') await eraseAppleSub(db, secret.sub);
        if (done) report.revoked++;
        else { report.gaveUp++; console.error('[apple-tokens] gave up on a revocation after 30 days:', (answer as { error: string }).error); }
        continue;
      }
      const code = (answer as { error: string }).error;
      report.retry++;
      await write({ last_error: code, revoke_requested_at: requestedAt });
      console.error('[apple-tokens] revocation failed, will retry:', code);
      // Our own key or client id is wrong: the rest of the queue would get the same answer.
      if (code === 'invalid_client' || code === 'unauthorized_client') break;
    }
  } catch (err) {
    console.error('[apple-tokens] revocation run failed:', (err as Error)?.message ?? 'failed');
  }
  return report;
}

/** After the response, so Apple's speed is never the member's wait. Outside a request it just starts. */
export function afterResponse(job: () => Promise<unknown>): void {
  const safe = async () => { try { await job(); } catch { /* every job above reports its own failure */ } };
  try { after(safe); } catch { void safe(); }
}

/** For the hard-delete paths: the row is gone; queue, erase, and try Apple once the answer is out. */
export async function releaseDeletedAppleAccount(db: Db, sub: string | null): Promise<void> {
  if (!sub) return;
  const { queued } = await releaseAppleIdentity(db, sub);
  if (queued) afterResponse(() => processAppleRevocations(db));
}
