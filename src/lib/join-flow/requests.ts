import type { SupabaseClient } from '@supabase/supabase-js';
import { appleSignInOn, isSignInEligible } from '@/lib/auth/apple-signin';
import { accountFirstOn } from '@/lib/auth/one-account';
import { appleAudiences, verifyAppleIdentityToken } from '@/lib/auth/apple-identity';
import { notifyAdminNewSignupRequest, notifyRegistrationReceived } from '@/lib/email';
import { nameProblem, normalizeDisplayName } from '@/lib/names/latin';
import { signupRequestCopy } from '@/lib/notifications/copy';
import { notifyStaff } from '@/lib/notifications/staff';
import { deviceFromUa, recordOnbEvent } from '@/lib/onboarding/events';
import { appMailOn } from '@/lib/onboarding/app-mail';
import { signupChannel } from '@/lib/onboarding/channel';
import { mayTryAgain } from '@/lib/onboarding/signup-correction';
import { hashStatusSecret, newStatusSecret } from '@/lib/onboarding/signup-status';
import { signupAlertName } from '@/lib/signup';
import { entryQueueSignupUrl } from '@/lib/signup-queue';
import { isMissingColumn } from '@/lib/supabase/schema-drift';
import { waitingAccountAt } from './account';
import { answer, refuse, type Body } from './http';
import { REPLACED_BY, checkAge, cleanPhone, readJoiner, withJoiner, type Joiner } from './joiner';
import { REQUEST_COLUMNS, plainAddress, standingOf, waitingBody, type RequestRow } from './person';
import { hashOfEmail, readKey, readProof, type Proof } from './tokens';

export const REQUESTS_PER_DAY = 3;

interface Sender { email: string; provenAt: number; proof: Proof | null; apple: { sub: string; fullName: string | null } | null }

/** The address behind a proof, or the one Apple signed. */
async function senderOf(db: SupabaseClient, body: Body): Promise<Sender | Response> {
  if (body.apple === undefined) {
    const proof = readProof(body.proof);
    return proof ? { email: proof.email, provenAt: proof.provenAt, proof, apple: null } : refuse('proof', 401);
  }
  const a = (body.apple && typeof body.apple === 'object' ? body.apple : {}) as Body;
  if (!(await appleSignInOn(db as never))) return refuse('apple', 401);
  const r = await verifyAppleIdentityToken(a.identityToken, { audiences: appleAudiences(), rawNonce: typeof a.nonce === 'string' ? a.nonce : '' });
  if (!r.ok) {
    if (r.error === 'jwks-unavailable') throw new Error('apple keys');
    return refuse('apple', 401);
  }
  if (!r.claims.email || !r.claims.emailVerified || !plainAddress(r.claims.email)) return refuse('apple-email', 422);
  const fullName = normalizeDisplayName(a.fullName).slice(0, 80) || null;
  return { email: r.claims.email, provenAt: Date.now(), proof: null, apple: { sub: r.claims.sub, fullName } };
}

/** An Apple ID already on an account, whatever its address. */
async function appleAccount(db: SupabaseClient, sub: string): Promise<'member' | 'closed' | 'waiting' | null> {
  const { data, error } = await db.from('athletes').select('id, status, approved').eq('apple_sub', sub).limit(2);
  if (error && isMissingColumn(error, 'apple_sub')) return null;
  if (error) throw error;
  const row = (data ?? [])[0] as { status: string; approved: boolean | null } | undefined;
  if (!row) return null;
  return isSignInEligible(row) ? 'member' : row.approved === true ? 'closed' : 'waiting';
}

/** Written without a column this database does not have yet; the private answers are never dropped. */
async function writing(row: Record<string, unknown>, write: (row: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>) {
  let r = await write(row);
  for (const c of ['channel', 'apple_sub', 'notify_email', 'notify_opt_in_at']) {
    if (!isMissingColumn(r.error, c) || !(c in row)) continue;
    const { [c]: _gone, ...rest } = row;
    row = rest;
    r = await write(row);
  }
  return r;
}

async function requestOf(db: SupabaseClient, proof: Proof): Promise<RequestRow | null> {
  const { data, error } = await db.from('signup_requests').select(REQUEST_COLUMNS).eq('intake->joiner->>via', proof.id).limit(1);
  if (error) throw error;
  return ((data ?? [])[0] as RequestRow | undefined) ?? null;
}

/** POST /api/public/join/request */
export async function sendRequest(db: SupabaseClient, body: Body, request: Request): Promise<Response> {
  const who = await senderOf(db, body);
  if (who instanceof Response) return who;
  const { email, provenAt } = who;
  const waits = (row: RequestRow | null) => answer({ ...waitingBody(row, email, provenAt), created: false });

  // A proof belongs to the first request it made, and ends with it.
  const made = who.proof && await requestOf(db, who.proof);
  if (made) return made.status === 'pending' ? waits(made) : refuse('proof', 401);

  const account = who.apple && await appleAccount(db, who.apple.sub);
  if (account === 'member' || account === 'closed') return answer({ ok: true, state: account });
  if (account === 'waiting') return waits(null);
  let standing = await standingOf(db, email);
  if (standing.is === 'member' || standing.is === 'closed') return answer({ ok: true, state: standing.is });
  if (standing.is === 'waiting') return waits(standing.row);

  // Nothing before this point is written, and a refused form leaves no trace of what was typed.
  if (!who.apple && nameProblem(body.fullName)) return refuse('name', 422);
  const phone = body.phone == null || body.phone === '' ? null : cleanPhone(body.phone);
  if (body.phone && !phone) return refuse('phone', 422);
  const age = checkAge(body.birthDate, body.guardianPhone);
  if ('error' in age) return refuse(age.error, 422);

  const { count, error: countError } = await db.from('signup_requests').select('id', { count: 'exact', head: true })
    .eq('email', email).neq('status', 'member').gte('created_at', new Date(Date.now() - 86_400_000).toISOString());
  if (countError || typeof count !== 'number') throw countError ?? new Error('not counted');
  if (count >= REQUESTS_PER_DAY) return refuse('too-many', 429);

  const fullName = who.apple ? who.apple.fullName : normalizeDisplayName(body.fullName).slice(0, 80);
  const channel = signupChannel(body.channel);
  const secret = newStatusSecret();
  const joiner: Joiner = { birthDate: age.birthDate, guardianPhone: age.guardianPhone, proven: hashOfEmail(email), ...(who.proof ? { via: who.proof.id } : {}) };
  const base = { email, group_id: null, status: 'pending', source: 'public-form', channel, full_name: fullName, phone, status_secret_hash: hashStatusSecret(secret), apple_sub: who.apple?.sub ?? null };

  let created: RequestRow | null = null;
  for (let turn = 0; turn < 2 && !created; turn++) {
    const old = standing.is === 'new' ? standing.unproven : null;
    const values = { ...base, ...(standing.hasRow ? { apple_sub: null } : {}) };
    if (old) {
      // Somebody else's unproven form with this address: nothing of it stays, not even their key.
      const taken = await writing(
        { ...values, intake: withJoiner(null, { ...joiner, replaced: true }), notify_email: null, notify_opt_in_at: null, created_at: new Date().toISOString() },
        (row) => {
          const q = db.from('signup_requests').update(row).eq('id', old.id).eq('status', 'pending').eq('email', old.email).is('athlete_id', null);
          return (old.status_secret_hash ? q.eq('status_secret_hash', old.status_secret_hash) : q.is('status_secret_hash', null)).select(REQUEST_COLUMNS);
        },
      );
      if (taken.error) throw taken.error;
      created = (taken.data as RequestRow[])[0] ?? null;
    } else {
      const r = await writing({ ...values, intake: withJoiner(null, joiner) }, (row) => db.from('signup_requests').insert(row).select(REQUEST_COLUMNS));
      // One waiting request for an address (083): another one landed first.
      if (r.error && r.error.code !== '23505') throw r.error;
      created = r.error ? null : (r.data as RequestRow[])[0] ?? null;
    }
    if (created) break;
    standing = await standingOf(db, email);
    if (standing.is === 'member' || standing.is === 'closed') return answer({ ok: true, state: standing.is });
    if (standing.is === 'waiting') return waits(standing.row);
  }
  if (!created) throw new Error('not created');

  await tellEverybody(db, created, fullName, channel, request);
  return answer({ ...waitingBody(created, email, provenAt), created: true, request: { id: created.id, secret, createdAt: created.created_at } });
}

/** The approvers and the sender, as today's form tells them. Never fails a request that is saved; no age anywhere. */
async function tellEverybody(db: SupabaseClient, row: RequestRow, fullName: string | null, channel: ReturnType<typeof signupChannel>, request: Request): Promise<void> {
  const name = fullName || signupAlertName({ email: row.email });
  const quietly = async (what: () => Promise<unknown>) => {
    try { await what(); } catch { console.error('[join/request] a notice was not sent'); }
  };
  await recordOnbEvent({ step: 'register_submitted', signupRequestId: row.id, device: deviceFromUa(request.headers.get('user-agent')), channel });
  await quietly(() => notifyAdminNewSignupRequest({ email: row.email, name, groupName: null, signupRequestId: row.id }));
  await quietly(async () => {
    const { count } = await db.from('signup_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending');
    await notifyStaff({
      kind: 'signup_request', approversOnly: true, category: 'management',
      url: entryQueueSignupUrl(row.id), tag: `signup-request-${row.email}`,
      copy: (locale) => signupRequestCopy(locale, { name, pending: count ?? 1 }),
    });
  });
  // `signup_received_mail_app`: whoever wrote from the app is not told to install it.
  const app = channel === 'app_ios' && await appMailOn('signup_received_mail_app', db);
  await quietly(() => notifyRegistrationReceived({ email: row.email, name: fullName, signupRequestId: row.id, ...(app ? { via: 'app' as const } : {}) }));
}

/** The request a key opens, or null. Not readable = throws. */
export async function rowOfKey(db: SupabaseClient, token: unknown): Promise<{ row: RequestRow; provenAt: number } | null> {
  const key = readKey(token);
  if (!key) return null;
  const { data, error } = await db.from('signup_requests').select(REQUEST_COLUMNS).eq('id', key.requestId).maybeSingle();
  if (error) throw error;
  const row = data as RequestRow | null;
  return row && hashOfEmail(row.email) === key.emailHash ? { row, provenAt: key.provenAt } : null;
}

/** POST /api/public/join/correct */
export async function correctRequest(db: SupabaseClient, body: Body): Promise<Response> {
  const open = await rowOfKey(db, body.key);
  if (!open) return refuse('key', 401);
  const { row } = open;
  if (row.status !== 'pending') return refuse('decided', 409);
  let provenAt = open.provenAt;
  const patch: Record<string, unknown> = {};

  if (body.fullName !== undefined) {
    if (nameProblem(body.fullName)) return refuse('name', 422);
    patch.full_name = normalizeDisplayName(body.fullName).slice(0, 80);
  }
  if (body.phone !== undefined) {
    const phone = body.phone === '' || body.phone === null ? null : cleanPhone(body.phone);
    if (body.phone && !phone) return refuse('phone', 422);
    patch.phone = phone;
  }
  const had = readJoiner(row.intake);
  let joiner: Joiner = had ?? { birthDate: null, guardianPhone: null, proven: hashOfEmail(row.email) };
  if (body.birthDate !== undefined || body.guardianPhone !== undefined) {
    const age = checkAge(body.birthDate ?? joiner.birthDate, body.guardianPhone ?? joiner.guardianPhone);
    if ('error' in age) return refuse(age.error, 422);
    const was = joiner.birthDate;
    joiner = {
      ...joiner,
      birthDate: age.birthDate,
      // Somebody of 16 or 17 who now says 18: the parent's phone stays for staff to see, with the change.
      guardianPhone: age.guardianPhone ?? joiner.guardianPhone,
      ...(was && was !== age.birthDate ? { birthDateChanged: true as const } : {}),
    };
  }

  const proof = body.proof === undefined ? null : readProof(body.proof);
  if (body.proof !== undefined && !proof) return refuse('proof', 401);
  if (!(await mayTryAgain(db as never, row.id.toLowerCase()))) return refuse('too-many', 429);

  let stranger: RequestRow | null = null;
  if (proof && proof.email !== row.email) {
    // The request belongs to the account at its address: moved to another one, it would open a second account.
    if (await accountFirstOn(db) && await waitingAccountAt(db, row.email)) return refuse('address-taken', 409);
    const made = await requestOf(db, proof);
    if (made && made.id !== row.id) return refuse('proof', 401);
    const standing = await standingOf(db, proof.email);
    if (row.athlete_id || (standing.is !== 'new' && standing.is !== 'declined')) return refuse('address-taken', 409);
    if (standing.is === 'new') stranger = standing.unproven;
    patch.email = proof.email;
    // The approval will find the row that is there: no Apple ID goes onto it, and it is opened by a code only.
    if (standing.hasRow) Object.assign(patch, { apple_sub: null, status_grant_used_at: new Date().toISOString() });
    joiner = { ...joiner, proven: hashOfEmail(proof.email), via: proof.id };
  }
  if (proof) provenAt = proof.provenAt;
  if (joiner !== had) patch.intake = withJoiner(row.intake, joiner);
  if (!Object.keys(patch).length) return answer(waitingBody(row, row.email, provenAt));

  if (stranger) {
    const { error } = await db.from('signup_requests').update({ status: 'rejected', rejected_at: new Date().toISOString(), rejected_by: REPLACED_BY })
      .eq('id', stranger.id).eq('status', 'pending').is('athlete_id', null);
    if (error) throw error;
  }
  // Conditions in the write itself: a decision, or another phone's new address, stands.
  const { data, error } = await writing(patch, (p) => db.from('signup_requests').update(p).eq('id', row.id).eq('status', 'pending').eq('email', row.email).select(REQUEST_COLUMNS));
  if (error?.code === '23505') return refuse('address-taken', 409);
  if (error) throw error;
  const now = (data as RequestRow[])[0];
  return now ? answer(waitingBody(now, now.email, provenAt)) : refuse('decided', 409);
}
