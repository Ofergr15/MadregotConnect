import type { SupabaseClient } from '@supabase/supabase-js';
import { pickAthleteRow, stravaIdFromAuthEmail, type IdentityRow } from '@/lib/auth/athlete-identity';
import { rowGivesMore } from '@/lib/auth/row-powers';
import { rowsAtAddress } from '@/lib/db/exact-address';
import { SIGN_IN_TABLE, signInAddressHash } from '@/lib/auth/sign-in-erase';
import { resolveFeature, type FeatureKey } from '@/lib/features/flags';
import { athleteFacts, readEnablementRows } from '@/lib/features/server';
import { deviceFromUa } from '@/lib/onboarding/events';
import { isMissingTable } from '@/lib/supabase/schema-drift';

/**
 * One row of `sign_in_sessions` for each sign-in this server finishes: which way, when, on what kind of device
 * (`signin_ledger`, off by default, resolved for the person who signs in). Nothing reads the rows yet.
 *
 * Off, not known, no table yet or no key: a sign-in is exactly as without it. On: one that could not be recorded fails.
 * Its mail code or parked login is used up by then, so the person asks for a new code, or goes round once more.
 */

export type SignInWay =
  | 'email_code' | 'join_code' | 'approved_request' | 'strava' | 'strava_join' | 'strava_parked' | 'parked_login' | 'apple'
  | 'staff_password' | 'remembered_browser' | 'reviewer' | 'dev';

/** Signed in with Strava itself. `strava_parked` = the same for the app, which collects it right after. */
const WITH_STRAVA: readonly string[] = ['strava', 'strava_parked'] satisfies SignInWay[];
/** A parked login counts as that only while it is this new; it is then this much older than its row says. */
export const PARKED_FRESH_MS = 2 * 60_000;
export const FRESH_SIGN_IN_MS = 10 * 60_000;

/** Said by every route that makes a session; the type asks for it, and signInRecord.test.ts lists the routes. */
export interface SignInMade { way: SignInWay; headers?: Pick<Headers, 'get'> | null; athleteId?: string | null }
export type SignInRecorded = 'recorded' | 'off' | 'failed';

/** The switch is read beside the work of the sign-in; this is the most it may add when the database is slow. */
export const SWITCH_WAIT_MS = 300;
/** The remembered browser waits longer for its switch: only a database that does not answer at all is taken for off. */
export const REMEMBERED_WAIT_MS = 1500;
/** For whoever it is on for: a row not written by then is not recorded. */
export const RECORD_WAIT_MS = 3000;

type SwitchRead = Awaited<ReturnType<typeof readEnablementRows>>;
const UNREAD: SwitchRead = { rows: [], failed: true };

const readSwitch = async (feature: FeatureKey, db: SupabaseClient): Promise<SwitchRead> => {
  try { return await readEnablementRows([feature], db); } catch { return UNREAD; }
};

async function within<T, L = T>(work: Promise<T>, ms: number, late: L): Promise<T | L> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<L>((done) => { timer = setTimeout(() => done(late), ms); })]);
  } finally { clearTimeout(timer); }
}

export interface Decision { on: boolean; unread: boolean; athleteId: string | null }

/**
 * Is it on for this person? Nobody on = one read. On for people by name only = nothing more is read about anybody else.
 * Somebody with no member row gets what is on for the whole club.
 */
export async function switchedOn(feature: FeatureKey, db: SupabaseClient, who: () => Promise<string | null>): Promise<Decision> {
  const { rows, failed } = await readSwitch(feature, db);
  const off = (athleteId: string | null = null): Decision => ({ on: false, unread: failed, athleteId });
  const enabled = (rows ?? []).filter((r) => r.enabled);
  if (failed || !enabled.length) return off();
  const athleteId = await who();
  const own = athleteId ? rows?.find((r) => r.scope_type === 'athlete' && r.scope_id === athleteId) : undefined;
  if (own) return { on: !!own.enabled, unread: false, athleteId };   // the most specific row decides
  if (enabled.every((r) => r.scope_type === 'athlete')) return off(athleteId);
  const facts = athleteId ? await athleteFacts(athleteId, db).catch(() => null) : null;
  const on = resolveFeature(feature, rows ?? [], facts ?? { id: athleteId ?? '', groupId: null, role: null, isAcademy: false }).enabled;
  return { on, unread: false, athleteId };
}
const LATE: Decision = { on: false, unread: true, athleteId: null };

/** The member a sign-in address belongs to, chosen as the sign-in itself chooses. */
export async function memberAt(db: SupabaseClient, email: string): Promise<string | null> {
  const stravaId = stravaIdFromAuthEmail(email);
  const query = db.from('athletes').select('id, name, email, role, status, created_at, strava_athlete_id, strava_auth, garmin_auth');
  const { data, error } = await (stravaId
    ? query.or(`email.eq.${email},strava_athlete_id.eq.${stravaId}`)
    : rowsAtAddress<IdentityRow>(query as never, 'email', email));
  if (error) throw Object.assign(new Error('member not read'), { code: error.code });
  return pickAthleteRow((data ?? []) as unknown as IdentityRow[], stravaId)?.id ?? null;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The `session_id` of an access token this server was just given. Not a check of the token. */
export function sessionIdOf(accessToken: string): string | null {
  try {
    const claims = JSON.parse(Buffer.from(accessToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { session_id?: unknown };
    return typeof claims.session_id === 'string' && UUID.test(claims.session_id) ? claims.session_id : null;
  } catch { return null; }
}

/**
 * Did this very session begin with a Strava sign-in of this member in the last ten minutes? By its own row, written once when
 * it was made: a renewal keeps the id and writes nothing. No row, another way = 'stale'. Sign-ins are not recorded for this
 * member (`signin_ledger`, or no table) = 'unknown': signing in again would not help. Not read = throws.
 * `accessToken` = the one the caller was just let in with.
 */
export async function freshWithStrava(db: SupabaseClient, accessToken: string, athleteId: string): Promise<'fresh' | 'stale' | 'unknown'> {
  const { on, unread } = await switchedOn('signin_ledger', db, async () => athleteId);
  if (unread) throw new Error('switch not read');
  if (!on) return 'unknown';
  const sessionId = sessionIdOf(accessToken);
  if (!sessionId) return 'stale';
  const { data, error } = await db.from(SIGN_IN_TABLE).select('way, created_at').eq('session_id', sessionId).eq('athlete_id', athleteId).is('ended_at', null).maybeSingle();
  if (error) {
    if (isMissingTable(error)) return 'unknown';
    throw error;
  }
  const row = data as { way: string; created_at: string } | null;
  if (!row || !WITH_STRAVA.includes(row.way)) return 'stale';
  const most = FRESH_SIGN_IN_MS - (row.way === 'strava_parked' ? PARKED_FRESH_MS : 0);
  return Date.now() - Date.parse(row.created_at) <= most ? 'fresh' : 'stale';   // a time that cannot be read is no
}

/** The app sends the system's own agent (`<app>/<build> CFNetwork/… Darwin/…`), which does not say iPhone or iPad. */
export function deviceOf(ua: string | null | undefined): string | null {
  return ua && /CFNetwork\/.*Darwin\//i.test(ua) ? 'ios_app' : deviceFromUa(ua);
}

/** Called before the session is made, so that the switch is decided meanwhile; the answer is asked for with the new session. */
export function openSignInRecord(db: SupabaseClient, email: string, made: SignInMade) {
  const address = email.toLowerCase().trim();
  const deciding = switchedOn('signin_ledger', db, async () => made.athleteId ?? await memberAt(db, address).catch(() => {
    console.warn('[sign-in] the member was not read; only a switch for the whole club counts', { way: made.way });
    return null;   // it may be on for somebody else only: their switch must not stop this sign-in
  })).catch(() => LATE);
  return async (accessToken: string, authUserId: string): Promise<SignInRecorded> => {
    const { on, unread, athleteId } = await within(deciding, SWITCH_WAIT_MS, LATE);
    if (unread) console.warn('[sign-in] the switch was not read; not recorded', { way: made.way });
    if (!on) return 'off';
    const hash = signInAddressHash(address);
    if (!hash) { console.warn('[sign-in] no key; not recorded', { way: made.way }); return 'off'; }
    const sessionId = sessionIdOf(accessToken);
    if (!sessionId) { console.error('[sign-in] not recorded: the token names no session', { way: made.way }); return 'failed'; }
    const row = {
      session_id: sessionId, auth_user_id: authUserId, auth_email_hash: hash, athlete_id: athleteId,
      way: made.way, device: deviceOf(made.headers?.get('user-agent')),
    };
    const write = async (): Promise<SignInRecorded> => {
      for (let tries = 0; ; tries++) {
        const { error } = await db.from(SIGN_IN_TABLE).insert(row);
        if (!error || error.code === '23505') return 'recorded';   // the first try was written and its answer lost
        if (isMissingTable(error)) { console.warn('[sign-in] no table yet; not recorded', { way: made.way }); return 'off'; }
        if (tries) { console.error('[sign-in] not recorded', { way: made.way, code: error.code ?? '' }); return 'failed'; }
      }
    };
    const done = await within(write().catch((): SignInRecorded => 'failed'), RECORD_WAIT_MS, 'late' as const);
    if (done === 'late') console.error('[sign-in] not recorded: no answer', { way: made.way });
    return done === 'late' ? 'failed' : done;
  };
}

/**
 * A remembered browser opens no new session for whoever holds a right in the club (`staff_old_browser_refused`, off by
 * default, resolved for that person): they sign in again. Called before the member is read, asked with the member.
 * 'unread' = it is on for them, and their rights could not be read. A switch that was not read is off.
 */
export function openRememberedBrowser(db: SupabaseClient) {
  let tell: (athleteId: string) => void = () => {};
  const member = new Promise<string>((done) => { tell = done; });
  const deciding = switchedOn('staff_old_browser_refused', db, () => member).catch(() => LATE);
  return async (athleteId: string): Promise<'open' | 'refused' | 'unread'> => {
    tell(athleteId);
    const { on, unread } = await within(deciding, REMEMBERED_WAIT_MS, LATE);
    if (unread) console.warn('[sign-in] the remembered browser switch was not read');
    if (!on) return 'open';
    // Every right a row can give, not only the staff roles.
    const rights = rowGivesMore(db, athleteId, null).then((more) => (more ? 'refused' as const : 'open' as const), () => 'unread' as const);
    return within<'open' | 'refused' | 'unread'>(rights, REMEMBERED_WAIT_MS, 'unread');
  };
}
