import { randomInt } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { SessionUser } from '@/lib/auth-session';
import { SUPER_USER_EMAIL, isSuperUser } from '@/lib/constants';
import { isClosedRow } from '@/lib/auth/closed-row';
import { authUserIdOf, isPhoneAdmin, personKey } from '@/lib/auth/phone-step';
import { heldRoles } from '@/lib/auth/roles';
import { SIGN_IN_TABLE, signInAddressHash } from '@/lib/auth/sign-in-erase';
import { deviceOf, sessionIdOf } from '@/lib/auth/sign-in-record';

/**
 * The approval of a new phone (lib/auth/phone-step), as POST and GET /api/auth/phone do it.
 *
 * The new phone shows a number. An approved phone of the same person, or an admin's, types it. One open request for each
 * person; three wrong numbers end it. From the fourth request of one sign-in within an hour only another person, an admin,
 * may approve; the person still sees it and may decline it. A declined sign-in is ended: that phone signs in again.
 */
export const REQUESTS_TABLE = 'sign_in_phone_requests';
export const REQUEST_TTL_MS = 10 * 60_000;
export const MAX_WRONG = 3;
const HOUR_MS = 3_600_000;
/** Of one sign-in: after these only an admin answers, and after ten it waits for the hour to pass. */
const OWN_PER_HOUR = 3;
const PHONE_PER_HOUR = 10;
/** Of one person, all their new phones together. An approved phone never asks, so this does not touch it. */
const PERSON_PER_HOUR = 30;

const LAST_PHONE = {
  he: 'זה הטלפון המאושר האחרון של מנהלי המועדון. קודם צריך לאשר טלפון נוסף, ואז אפשר לסיים את זה.',
  en: 'This is the last approved phone among the club admins. Approve another one first, then end this one.',
} as const;
const OWNER_PHONE = {
  he: 'את הטלפון הזה אפשר לסיים רק מהחשבון שלו.',
  en: 'This phone can only be ended from its own account.',
} as const;

export interface PhoneCaller { user: SessionUser; token: string; userAgent: string | null }
export type Answer = { status: number; body: Record<string, unknown> };
type Req = { id: string; session_id: string; person_key: string; athlete_id: string | null; number: number; tries: number; admin_only: boolean; created_at: string; expires_at: string };
type SignIn = { session_id: string; athlete_id: string | null; auth_email_hash: string; way: string; device: string | null; created_at: string; approved_at: string | null; ended_at: string | null };

const REQ = 'id, session_id, person_key, athlete_id, number, tries, admin_only, created_at, expires_at';
const SIGN_IN = 'session_id, athlete_id, auth_email_hash, way, device, created_at, approved_at, ended_at';
const no = (status: number, error: string, extra: Record<string, unknown> = {}): Answer => ({ status, body: { error, code: error, ...extra } });
const GONE = no(409, 'request_gone');

/** A failed read or write is thrown: the route answers "try again". */
async function ask<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw error;
  return data as T;
}
const now = () => new Date().toISOString();
const live = (r: Req) => Date.parse(r.expires_at) > Date.now();
const keyOf = (c: PhoneCaller) => personKey(c.user.athleteId, c.user.email);

/** Only a phone that was itself approved, and not ended, approves or ends another one: rights alone are not enough. */
export async function mayApprove(db: SupabaseClient, c: PhoneCaller): Promise<boolean> {
  const id = sessionIdOf(c.token);
  if (!id || c.user.phone === 'waiting') return false;
  const row = await ask<SignIn | null>(db.from(SIGN_IN_TABLE).select(SIGN_IN).eq('session_id', id).maybeSingle());
  return !!row?.approved_at && !row.ended_at;
}

/** Sees it, and may decline or end it: the person it belongs to, always, and an admin. */
const maySee = (c: PhoneCaller, r: Req): boolean => r.person_key === keyOf(c) || isPhoneAdmin(c.user);
/** An `admin_only` one is approved by another person, an admin. */
const mayApproveIt = (c: PhoneCaller, r: Req): boolean => maySee(c, r) && !(r.admin_only && r.person_key === keyOf(c));

const close = (db: SupabaseClient, id: string, result: string, by: string | null = null) =>
  ask<Array<{ id: string }>>(db.from(REQUESTS_TABLE).update({ closed_at: now(), result, closed_by: by }).eq('id', id).is('closed_at', null).select('id'));

const shown = (r: Req): Answer => ({ status: 200, body: { state: 'waiting', number: r.number, expiresAt: r.expires_at, adminOnly: r.admin_only } });

async function openRequest(db: SupabaseClient, key: string): Promise<Req | null> {
  const open = await ask<Req[]>(db.from(REQUESTS_TABLE).select(REQ).eq('person_key', key).is('closed_at', null).limit(1));
  if (open[0] && !live(open[0])) { await close(db, open[0].id, 'expired'); return null; }
  return open[0] ?? null;
}

/** The new phone asks. Asked again, it gets the same number. */
export async function askForApproval(db: SupabaseClient, c: PhoneCaller): Promise<Answer> {
  if (c.user.phone !== 'waiting') return { status: 200, body: { state: 'open' } };
  const sessionId = sessionIdOf(c.token);
  const authUserId = authUserIdOf(c.token);
  const key = keyOf(c);
  const hash = signInAddressHash(c.user.email);
  if (!sessionId || !authUserId || !key || !hash) return no(503, 'unavailable');

  // A sign-in from before the recording, or one that was not recorded: written now, not approved.
  const known = await ask<{ session_id: string } | null>(db.from(SIGN_IN_TABLE).select('session_id').eq('session_id', sessionId).maybeSingle());
  if (!known) {
    const { error } = await db.from(SIGN_IN_TABLE).insert({
      session_id: sessionId, auth_user_id: authUserId, auth_email_hash: hash, athlete_id: c.user.athleteId, way: 'not_recorded', device: deviceOf(c.userAgent),
    });
    if (error && error.code !== '23505') throw error;
  }

  const open = await openRequest(db, key);
  if (open) return open.session_id === sessionId ? shown(open) : no(409, 'another_phone_waits', { expiresAt: open.expires_at });
  const lastHour = (column: 'session_id' | 'person_key', value: string, most: number) =>
    ask<Array<{ id: string }>>(db.from(REQUESTS_TABLE).select('id').eq(column, value).gte('created_at', new Date(Date.now() - HOUR_MS).toISOString()).limit(most));
  const [mine, all] = await Promise.all([lastHour('session_id', sessionId, PHONE_PER_HOUR), lastHour('person_key', key, PERSON_PER_HOUR)]);
  if (mine.length >= PHONE_PER_HOUR || all.length >= PERSON_PER_HOUR) return no(429, 'rate_limited');
  const { data, error } = await db.from(REQUESTS_TABLE).insert({
    session_id: sessionId, person_key: key, athlete_id: c.user.athleteId, number: randomInt(10, 100), tries: 0,
    admin_only: mine.length >= OWN_PER_HOUR, expires_at: new Date(Date.now() + REQUEST_TTL_MS).toISOString(),
  }).select(REQ).maybeSingle();
  if (error?.code === '23505') return no(409, 'another_phone_waits');
  if (error) throw error;
  return shown(data as Req);
}

/** The state of the phone that asks. An approved one also gets who waits for it, never with the number. */
export async function phoneStatus(db: SupabaseClient, c: PhoneCaller): Promise<Answer> {
  if (c.user.phone === 'waiting') {
    const key = keyOf(c);
    const open = key ? await openRequest(db, key) : null;
    return open && open.session_id === sessionIdOf(c.token) ? shown(open) : { status: 200, body: { state: 'waiting', number: null } };
  }
  if (!(await mayApprove(db, c))) return { status: 200, body: { state: 'open', canApprove: false, waiting: [] } };
  const open = (await ask<Req[]>(db.from(REQUESTS_TABLE).select(REQ).is('closed_at', null).order('created_at', { ascending: true }).limit(100)))
    .filter((r) => live(r) && maySee(c, r));
  const [names, phones] = open.length ? await Promise.all([
    ask<Array<{ id: string; name: string | null }>>(db.from('athletes').select('id, name').in('id', open.map((r) => r.athlete_id).filter((x): x is string => !!x))),
    ask<SignIn[]>(db.from(SIGN_IN_TABLE).select(SIGN_IN).in('session_id', open.map((r) => r.session_id))),
  ]) : [[], []];
  return { status: 200, body: { state: 'open', canApprove: true, waiting: open.map((r) => {
    const phone = phones.find((p) => p.session_id === r.session_id);
    return { id: r.id, signInId: r.session_id, name: names.find((n) => n.id === r.athlete_id)?.name ?? null, own: r.person_key === keyOf(c), adminOnly: r.admin_only, way: phone?.way ?? null, device: phone?.device ?? null, askedAt: r.created_at, expiresAt: r.expires_at };
  }) } };
}

/** `number` = approve; none = decline, which also ends the sign-in that asked. */
export async function answerRequest(db: SupabaseClient, c: PhoneCaller, id: string, number: number | null): Promise<Answer> {
  if (!(await mayApprove(db, c))) return no(403, 'forbidden');
  const r = await ask<Req | null>(db.from(REQUESTS_TABLE).select(REQ).eq('id', id).is('closed_at', null).maybeSingle());
  // One that is not theirs to see reads as one that is not there.
  if (!r || !live(r) || !maySee(c, r)) return GONE;
  if (number === null) {
    // The sign-in first: if the second write fails, declining again finishes it. One approved meanwhile stays approved.
    const ended = await ask<Array<{ session_id: string }>>(db.from(SIGN_IN_TABLE).update({ ended_at: now(), ended_by: c.user.athleteId })
      .eq('session_id', r.session_id).is('approved_at', null).is('ended_at', null).select('session_id'));
    const closed = await close(db, r.id, 'declined', c.user.athleteId);
    return ended.length || closed.length ? { status: 200, body: { ok: true } } : GONE;
  }

  if (!mayApproveIt(c, r)) return no(403, 'admin_only');
  // The try is taken before the number is compared, and only from the count just read: many at once cannot all try.
  const taken = await ask<Array<{ id: string }>>(db.from(REQUESTS_TABLE).update({ tries: r.tries + 1 }).eq('id', r.id).eq('tries', r.tries).lt('tries', MAX_WRONG).is('closed_at', null).select('id'));
  if (!taken.length) return no(409, 'try_again');
  if (number !== r.number) {
    const left = MAX_WRONG - r.tries - 1;
    if (left <= 0) await close(db, r.id, 'wrong_number');
    return no(400, 'wrong_number', { left });
  }
  if (!(await close(db, r.id, 'approved', c.user.athleteId)).length) return GONE;
  const opened = await ask<Array<{ session_id: string }>>(db.from(SIGN_IN_TABLE).update({ approved_at: now(), approved_by: c.user.athleteId })
    .eq('session_id', r.session_id).is('approved_at', null).is('ended_at', null).select('session_id'));
  return opened.length ? { status: 200, body: { ok: true } } : GONE;
}

const ownSignIn = (c: PhoneCaller, s: SignIn): boolean =>
  s.athlete_id ? s.athlete_id === c.user.athleteId : !c.user.athleteId && s.auth_email_hash === signInAddressHash(c.user.email);

/** The approved phones of one person: one's own, or a member's for an admin. */
export async function listPhones(db: SupabaseClient, c: PhoneCaller, athleteId: string | null): Promise<Answer> {
  if (!(await mayApprove(db, c)) || (athleteId && athleteId !== c.user.athleteId && !isPhoneAdmin(c.user))) return no(403, 'forbidden');
  const who = athleteId ?? c.user.athleteId;
  const hash = signInAddressHash(c.user.email);
  if (!who && !hash) return no(503, 'unavailable');
  const base = db.from(SIGN_IN_TABLE).select(SIGN_IN);
  const rows = await ask<SignIn[]>((who ? base.eq('athlete_id', who) : base.eq('auth_email_hash', hash as string).is('athlete_id', null))
    .not('approved_at', 'is', null).is('ended_at', null).order('created_at', { ascending: false }).limit(50));
  const current = sessionIdOf(c.token);
  return { status: 200, body: { phones: rows.map((s) => ({ id: s.session_id, way: s.way, device: s.device, since: s.created_at, current: s.session_id === current })) } };
}

type Rights = { id: string; email: string | null; status: string | null; role: string | null; extra_roles: unknown; is_super_user: boolean | null };
const isOwnerRow = (a: Rights): boolean => isSuperUser(a.email) || (a.is_super_user === true && !isClosedRow(a));
const isAdminRow = (a: Rights): boolean => isOwnerRow(a) || (!isClosedRow(a) && heldRoles(a.role, a.extra_roles).includes('admin'));

/**
 * Ends one sign-in and its open request: one's own, or a member's for an admin. An approved phone of the owner is ended by
 * the owner only, and the last approved phone among the admins stays. It holds within a minute (lib/auth/session-cache).
 */
export async function endPhone(db: SupabaseClient, c: PhoneCaller, sessionId: string): Promise<Answer> {
  if (!(await mayApprove(db, c))) return no(403, 'forbidden');
  const s = await ask<SignIn | null>(db.from(SIGN_IN_TABLE).select(SIGN_IN).eq('session_id', sessionId).maybeSingle());
  if (!s || !(ownSignIn(c, s) || isPhoneAdmin(c.user))) return no(404, 'not_found');

  const approved = await ask<Array<{ athlete_id: string }>>(db.from(SIGN_IN_TABLE).select('athlete_id')
    .not('approved_at', 'is', null).is('ended_at', null).not('athlete_id', 'is', null));
  const ids = [...new Set([...approved.map((a) => a.athlete_id), ...(s.athlete_id ? [s.athlete_id] : [])])];
  const people = ids.length ? await ask<Rights[]>(db.from('athletes').select('id, email, status, role, extra_roles, is_super_user').in('id', ids)) : [];
  const owner = s.athlete_id ? people.some((a) => a.id === s.athlete_id && isOwnerRow(a)) : s.auth_email_hash === signInAddressHash(SUPER_USER_EMAIL);

  // Decided and written in one step in the database: two ends that arrive together are taken one after the other.
  const result = await ask<string>(db.rpc('end_sign_in', {
    p_session: sessionId, p_by: c.user.athleteId, p_admins: people.filter(isAdminRow).map((a) => a.id), p_owner_only: owner && !ownSignIn(c, s),
  }));
  if (result === 'ended') return { status: 200, body: { ok: true } };
  if (result === 'last_admin_phone') return no(409, result, { message: LAST_PHONE });
  if (result === 'owner_only') return no(403, result, { message: OWNER_PHONE });
  if (result === 'not_found') return no(404, result);
  throw new Error('end_sign_in: unknown answer');
}
