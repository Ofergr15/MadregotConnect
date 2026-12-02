/**
 * The App Review sign-in (owner decision 01.12): ONE allow-listed address may sign in on
 * production with a password, so an Apple reviewer gets in without Garmin, Strava or an inbox.
 *
 * Shape of the door, all of it checked here and pinned by src/__tests__/reviewerLogin.test.ts:
 *   - off (the route answers 404) unless REVIEWER_LOGIN_EMAIL is set to one address, and, when
 *     REVIEWER_LOGIN_UNTIL is set, only until that instant (a time box that needs no redeploy);
 *   - an address that lib/constants treats as privileged (super user, approver, admin granter,
 *     protected) is never accepted as the reviewer address, even if the env names it;
 *   - the address is compared in constant time; any other address gets the same 401 as a wrong
 *     password, so the form does not confirm which address is the reviewer's. Timing says nothing
 *     either: both paths run the same lockout reads, then ONE password step — a fixed-cost scrypt
 *     against a dummy hash on every path, plus the Supabase grant for the right address — and every
 *     answer is held to at least MIN_RESPONSE_MS (reviewerTiming), which covers the grant's
 *     round-trip;
 *   - the password is NOT in the code, the repo or the env: it is the Supabase Auth password
 *     the owner sets on that one auth user (Dashboard → Authentication → Users). It is checked
 *     with Supabase's own password grant and that throwaway session is revoked at once (admin
 *     signOut, scope local);
 *   - the athletes row must be approved, not removed/disconnected, `is_test_account = true`,
 *     role 'runner' with no extra roles and not a super user. A staff row is refused even with
 *     the right password: this door can never open a staff account;
 *   - lockout persists across instances: every failure with the RIGHT address writes an unusable
 *     `login_codes` row (`code_hash = 'reviewer-fail:<ip hash>'`, already expired, attempts at
 *     the max — the same placeholder trick the email-code route uses for a closed account).
 *     5 failures per IP in 15 min, or 20 from anywhere in an hour, lock the door until the window
 *     passes. Failures with a wrong address don't count toward it (that would let anyone lock
 *     the reviewer out); they hit the per-instance IP limiter only;
 *   - never creates an account: no row → refused, and the auth user must already exist (the
 *     owner created it with the password);
 *   - the session is minted by mintMemberSession, the same path as the 6-digit code and Apple;
 *   - every attempt writes one `[auth/reviewer]` audit line (outcome, ip hash, athlete id).
 *     Never the password, never the address.
 *
 * Deliberately NOT done: the `mc_device` cookie the email-code route sets. Silent re-auth from
 * that cookie would outlive a password change, which is the owner's kill switch.
 */
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'crypto';
import { normaliseEmail } from '@/lib/signup';
import { canApprove, canGrantAdmin, isProtectedEmail, isSuperUser } from '@/lib/constants';

type Env = Record<string, string | undefined>;

export const REVIEWER_FAIL_PREFIX = 'reviewer-fail:';
export const IP_FAIL_LIMIT = 5;
export const IP_FAIL_WINDOW_MS = 15 * 60_000;
export const GLOBAL_FAIL_LIMIT = 20;
export const GLOBAL_FAIL_WINDOW_MS = 60 * 60_000;
export const MAX_PASSWORD_CHARS = 256;

/**
 * Every answer of reviewerSignIn takes at least this long, so a wrong address (no Supabase call)
 * and a wrong password (one password grant, typically 200–800 ms from Vercel) can't be told
 * apart by the clock. An object so tests can stub the sleep; never an env knob.
 */
export const reviewerTiming = {
  minResponseMs: 1_500,
  sleep: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

// A hash no password matches: the wrong-address path pays the same CPU as a real check, then fails.
const DUMMY_SALT = randomBytes(16);
const DUMMY_HASH = randomBytes(32);

/** The wrong-address password step: scrypt against a dummy hash. Always 'wrong'. */
export function fixedCostCheck(password: string): Promise<PasswordCheck> {
  return new Promise((resolve) => {
    scrypt(password, DUMMY_SALT, 32, (err, key) => {
      if (!err) timingSafeEqual(key, DUMMY_HASH);
      resolve('wrong');
    });
  });
}

export interface ReviewerConfig {
  email: string;
}

/** null → the route is 404. One address only: a list, a blank or a malformed value is "off". */
export function reviewerLoginConfig(env: Env = process.env, now = Date.now()): ReviewerConfig | null {
  const raw = (env.REVIEWER_LOGIN_EMAIL || '').trim();
  if (!raw || /[,;\s]/.test(raw)) return null;
  const email = normaliseEmail(raw);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return null;
  // A privileged address hard-coded in lib/constants is never a reviewer, whatever the env says:
  // a typo in REVIEWER_LOGIN_EMAIL must not turn the owner's account into a password account.
  if (isSuperUser(email) || canApprove(email) || canGrantAdmin(email) || isProtectedEmail(email)) return null;
  const until = (env.REVIEWER_LOGIN_UNTIL || '').trim();
  if (until) {
    const t = Date.parse(until);
    // A value that doesn't parse closes the door rather than leaving it open forever.
    if (!Number.isFinite(t) || now >= t) return null;
  }
  return { email };
}

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Constant-time on equal-length digests, so the compare time says nothing about the address. */
export function sameAddress(a: string, b: string): boolean {
  return timingSafeEqual(digest(normaliseEmail(a)), digest(normaliseEmail(b)));
}

/** The IP as it goes into the lockout rows and the audit line: hashed, never stored raw. */
export function ipKey(ip: string): string {
  return createHash('sha256').update(`reviewer-login:${ip}`).digest('hex').slice(0, 16);
}

export interface ReviewerRow {
  id: string;
  email: string;
  name: string | null;
  group_id?: string | null;
  status?: string | null;
  approved?: boolean | null;
  role?: string | null;
  extra_roles?: unknown;
  is_super_user?: boolean | null;
  is_test_account?: boolean | null;
  is_academy?: boolean | null;
}

/** Why a row may not use this door, or null when it may. */
export function rowRefusal(row: ReviewerRow | null): string | null {
  if (!row) return 'no-row';
  if (row.approved !== true) return 'not-approved';
  if (row.status === 'removed' || row.status === 'disconnected') return 'closed';
  if (row.is_test_account !== true) return 'not-test-account';
  if ((row.role || 'runner') !== 'runner') return 'not-runner';
  if (Array.isArray(row.extra_roles) && row.extra_roles.length > 0) return 'extra-roles';
  if (row.is_super_user === true) return 'super-user';
  return null;
}

export type PasswordCheck = 'ok' | 'wrong' | 'unavailable';

export interface ReviewerDeps {
  /** Failures recorded for this address since `sinceIso`; `ip` narrows to one IP key. null = store unreadable. */
  countFailures(email: string, sinceIso: string, ip?: string): Promise<number | null>;
  recordFailure(email: string, ip: string): Promise<void>;
  clearFailures(email: string): Promise<void>;
  /** Supabase password grant for the allow-listed address; revokes the session it gets. */
  checkPassword(email: string, password: string): Promise<PasswordCheck>;
  /** The wrong-address password step (default fixedCostCheck). Never sees the reviewer address. */
  dummyCheck?(password: string): Promise<PasswordCheck>;
  /** Holds the answer to the response-time floor (default reviewerTiming.sleep). */
  sleep?(ms: number): Promise<void>;
  loadRow(email: string): Promise<ReviewerRow | null>;
  mint(row: ReviewerRow): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; error: string }>;
  audit(line: Record<string, unknown>): void;
  now?: () => number;
}

export interface ReviewerResult {
  status: number;
  body: Record<string, unknown>;
}

const INVALID = { status: 401, body: { error: 'invalid-credentials' } } as const;

export async function reviewerSignIn(
  config: ReviewerConfig,
  input: { email: unknown; password: unknown; ip: string },
  deps: ReviewerDeps,
): Promise<ReviewerResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const result = await signInSteps(config, input, deps);
  // The floor: whatever path ran, the caller waits at least minResponseMs from the start.
  const left = reviewerTiming.minResponseMs - (now() - started);
  if (left > 0) await (deps.sleep ?? reviewerTiming.sleep)(left);
  return result;
}

/**
 * The one password step both paths take. EVERY path pays the same fixed-cost scrypt
 * (fixedCostCheck); the right address additionally asks the Supabase grant, whose round-trip
 * the MIN_RESPONSE_MS floor covers. The password itself is never compared here — the only
 * verdict comes from Supabase — and the reviewer address is never sent anywhere for a
 * stranger's guess.
 */
export async function passwordStep(addressOk: boolean, config: ReviewerConfig, password: string, deps: ReviewerDeps): Promise<PasswordCheck> {
  const dummy = (deps.dummyCheck ?? fixedCostCheck)(password);
  if (!addressOk) return dummy;
  const [check] = await Promise.all([deps.checkPassword(config.email, password), dummy]);
  return check;
}

async function signInSteps(
  config: ReviewerConfig,
  input: { email: unknown; password: unknown; ip: string },
  deps: ReviewerDeps,
): Promise<ReviewerResult> {
  const now = deps.now ?? Date.now;
  const ip = ipKey(input.ip);
  const email = typeof input.email === 'string' ? input.email : '';
  const password = typeof input.password === 'string' ? input.password : '';
  const audit = (outcome: string, extra: Record<string, unknown> = {}) => deps.audit({ event: 'reviewer-login', outcome, ip, ...extra });

  if (!email || !password || password.length > MAX_PASSWORD_CHARS) {
    audit('bad-body');
    return { status: 400, body: { error: 'bad-body' } };
  }
  const addressOk = sameAddress(email, config.email);

  // Lockout before the password is even tried. Read on BOTH paths (same queries, same cost), so a
  // wrong address isn't the fast one. Only the right address can be locked or see the store state.
  const [byIp, all] = await Promise.all([
    deps.countFailures(config.email, new Date(now() - IP_FAIL_WINDOW_MS).toISOString(), ip),
    deps.countFailures(config.email, new Date(now() - GLOBAL_FAIL_WINDOW_MS).toISOString()),
  ]);
  if (!addressOk) {
    await passwordStep(false, config, password, deps);
    audit('wrong-address');
    return { ...INVALID };
  }
  if (byIp === null || all === null) {
    audit('store-unavailable');
    return { status: 503, body: { error: 'not-ready' } };
  }
  if (byIp >= IP_FAIL_LIMIT || all >= GLOBAL_FAIL_LIMIT) {
    audit('locked', { byIp, all });
    return { status: 429, body: { error: 'locked' } };
  }

  const check = await passwordStep(true, config, password, deps);
  if (check === 'unavailable') {
    audit('auth-unavailable');
    return { status: 503, body: { error: 'auth-unavailable' } };
  }
  if (check === 'wrong') {
    await deps.recordFailure(config.email, ip);
    audit('wrong-password', { left: Math.max(0, Math.min(IP_FAIL_LIMIT - byIp, GLOBAL_FAIL_LIMIT - all) - 1) });
    return { ...INVALID };
  }

  const row = await deps.loadRow(config.email);
  const refusal = rowRefusal(row);
  if (refusal || !row) {
    // The password was right, so this is the owner's setup, not a guess: say so plainly.
    audit('refused', { reason: refusal, athleteId: row?.id ?? null });
    return { status: 403, body: { error: 'not-allowed' } };
  }

  const minted = await deps.mint({ ...row, email: config.email });
  if (!minted.ok) {
    audit('mint-failed', { athleteId: row.id, error: minted.error });
    return { status: 500, body: { error: 'failed' } };
  }
  await deps.clearFailures(config.email);
  audit('ok', { athleteId: row.id });
  return { status: 200, body: minted.body };
}
