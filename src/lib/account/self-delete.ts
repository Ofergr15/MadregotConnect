import type { SupabaseClient } from '@supabase/supabase-js';
import { STAFF_ROLES, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isProtectedEmail } from '@/lib/constants';
import { decrypt } from '@/lib/encryption';
import { getValidStravaToken } from '@/lib/strava/enrich';
import { stravaOAuthFetch } from '@/lib/outbound/strava-gateway';
import { claimOwnRequests, eraseIdentityCopies, eraseSignInTraces } from '@/lib/account/leftovers';
import { DELETED_EMAIL, eraseYouthData, youthFormsToErase } from '@/lib/account/youth-data';
import { provenAddresses } from '@/lib/account/proven-address';
import { WATCH_TABLES } from '@/lib/watch/schema';
import { dropHistoryCursor } from '@/lib/garmin/history-schedule';
import { releaseBeforeLeaving } from '@/lib/academy/release-trainees';
import { ownLogins } from '@/lib/admin/logins';
import { deleteAuthUsersByEmail, softRemove, stravaLoginEmail } from '@/lib/admin/purge-athlete';

/**
 * A member deletes their own account, in the app, at once (App Store guideline 5.1.1(v)).
 * Until now `POST /api/account/delete-request` only filed a request and an admin ran
 * `anonymise_athlete()` by hand (review-2026-11-20/APPSTORE-SERVER-PLAN.md §2).
 *
 * What it does, in order — the same building blocks the admin paths already use:
 *  00. Their own join requests get their athlete_id (lib/account/leftovers), while the address is known.
 *     Fails → stop, nothing changed, the login still works.
 *  01. The answers of their characterization call (academy_characterizations: injuries in free text, weekly km,
 *     best time, race) are deleted. They hang on the academy card, which stays without a name, so nothing
 *     cascades. The nightly job does not know them and nobody can ask again without a login, so this is
 *     before the login goes. Fails → stop, the account as it was.
 *  02. eraseYouthData: the under-21 forms on their address that are surely theirs (lib/account/youth-data), youth_health,
 *     youth_guardian_consent, youth_messages. Before the login goes and the address is rewritten. Fails → stop, so a
 *     retry still finds the address. A form that may be somebody else's stays, and staff are told (`youthFormsKept`).
 *     With `provenOnly` (`self_delete_proven_address`) the forms are looked for only at an address of theirs that was proven
 *     (lib/account/proven-address). None, or not known: no form is looked for and none is erased.
 *  1. Strava is told (`oauth/deauthorize`), best effort, BEFORE the token is erased.
 *  2. `anonymise_athlete(self)` (migration 193): name, contact, avatar, provider tokens,
 *     GPS traces, feed presence and web-push subscriptions go; the run numbers stay in
 *     coach and club stats under an anonymous name. It also marks a pending request done.
 *  2a. The copies of their name, email and phone in other tables are blanked (lib/account/leftovers).
 *     Fails → tried twice, logged, and NOT a failed deletion: the login is gone by now, and the
 *     nightly job finds the same rows again.
 *  3. `softRemove` (lib/admin/purge-athlete): status 'removed', so every club-facing read
 *     drops them; tokens and push subscriptions again (idempotent).
 *  4. Face-recognition rows (athlete_faces / detected_faces) deleted.
 *  5. Native devices revoked (athlete_devices + device_tokens): no more APNs pushes and the
 *     phone's device credentials stop working.
 *  5b. eraseMemberContent: activity_streams traces, comment text, avatar + feed uploads.
 *  0. (first, see below) The Supabase auth user(s) deleted — the session's address, the row's, the Strava one —
 *     so the refresh token dies and the next sign-in creates nobody.
 * Garmin has no deregistration call in this codebase; its credential is erased (2 + 3).
 * Any failed step → ok:false (the route answers 500); a retry resumes after the anonymise step.
 */

export type Refusal = { status: number; code: string; error: string };

export interface SelfRow {
  id: string;
  email: string | null;
  role: string | null;
  extra_roles?: string[] | null;
  is_super_user: boolean | null;
  strava_athlete_id: number | null;
  strava_auth: string | null;
}

export const CONFIRM_WORD = 'DELETE';
export { DELETED_EMAIL };

/** Pure: may this caller delete this row (their own) now? null = yes. */
export function selfDeleteRefusal(
  caller: Pick<VerifiedCaller, 'athleteId' | 'isStaff' | 'isSuperUser' | 'roles' | 'role' | 'viewingAsBy'>,
  row: SelfRow | null,
  confirm: unknown,
): Refusal | null {
  if (caller.viewingAsBy) return { status: 403, code: 'view_as', error: 'view-as cannot delete an account' };
  if (!caller.athleteId) return { status: 403, code: 'no_athlete', error: 'no athlete' };
  if (!row || row.id !== caller.athleteId) return { status: 404, code: 'not_found', error: 'athlete not found' };
  const roles = [caller.role, ...(caller.roles ?? []), row.role, ...(row.extra_roles ?? [])];
  if (caller.isStaff || caller.isSuperUser || row.is_super_user || roles.some((r) => !!r && STAFF_ROLES.includes(r)) || isProtectedEmail(row.email)) {
    return { status: 403, code: 'staff_account', error: 'חשבון צוות נמחק דרך מנהל המועדון.' };
  }
  if (confirm !== CONFIRM_WORD) return { status: 400, code: 'confirm_required', error: `send { confirm: "${CONFIRM_WORD}" }` };
  return null;
}

const missing = (e: { code?: string } | null) => !!e && (e.code === '42P01' || e.code === 'PGRST205' || e.code === '42703' || e.code === 'PGRST204');

/** Migration 193 (table + anonymise_athlete) present? Probed before anything is changed. */
export async function anonymiseAvailable(db: SupabaseClient): Promise<boolean> {
  const { error } = await db.from('account_deletion_requests').select('id').limit(1);
  return !missing(error);
}

async function deauthorizeStrava(db: SupabaseClient, row: SelfRow): Promise<boolean | null> {
  if (!row.strava_auth) return null;
  try {
    const token = await getValidStravaToken(db as never, row.id, decrypt(row.strava_auth) as never);
    if (!token) return false;
    const res = await stravaOAuthFetch('oauth_deauthorize', 'deauthorize', { method: 'POST', headers: { Authorization: `Bearer ${token}` } }, row.id);
    return res.ok;
  } catch {
    return false;
  }
}

export interface SelfDeleteResult {
  ok: boolean;
  error?: string;
  stravaDeauthorized: boolean | null;
  devicesRevoked: number;
  authUsers: number;
  /** Garmin plan pushes that were waiting to retry, now closed. */
  garminRetriesCancelled?: number;
  /** The audit row in account_deletion_requests: an existing request closed, or a new one. */
  audit?: 'request_closed' | 'inserted' | 'failed';
  failed: string[];
  /** Under-21 forms on their address that stayed: not surely theirs. Staff look at them. */
  youthFormsKept?: string[];
  youthFormsErased?: number;
}

/** One `list` call that finds a member's objects: the folder, an optional search, and which names are theirs. */
interface Listing { prefix: string; search?: string; owns: (name: string) => boolean }

/** Buckets that hold a member's own uploads, and where an object of theirs can be. */
export const MEMBER_STORAGE: Array<{ bucket: string; listings: (athleteId: string) => Listing[] }> = [
  {
    // api/athletes/avatar. Q-190: `${athleteId}/${uuid}.${ext}` + `${athleteId}/sized/…`; uploads
    // before it were `${athleteId}.${ext}` + `sized/${athleteId}@<size>.webp` at the bucket root.
    bucket: 'avatars',
    listings: (id) => [
      { prefix: '', search: id, owns: (n) => n.startsWith(`${id}.`) },
      { prefix: 'sized', search: id, owns: (n) => n.startsWith(`${id}@`) },
      { prefix: id, owns: () => true },
      { prefix: `${id}/sized`, owns: () => true },
    ],
  },
  {
    // api/feed/media: `${athleteId}/${uuid}.${ext}` + its variants under `${athleteId}/sized/`.
    bucket: 'feed-media',
    listings: (id) => [
      { prefix: id, owns: () => true },
      { prefix: `${id}/sized`, owns: () => true },
    ],
  },
];

/** Delete every object a member uploaded to `bucket`. Returns an error string, or null. */
async function removeMemberObjects(db: SupabaseClient, athleteId: string, bucket: string, listings: Listing[]): Promise<string | null> {
  if (!db.storage) return 'storage client unavailable';
  const store = db.storage.from(bucket);
  for (const { prefix, search, owns } of listings) {
    let done = false;
    for (let round = 0; round < 50 && !done; round++) {
      const { data, error } = await store.list(prefix, search ? { limit: 1000, search } : { limit: 1000 });
      if (error) return error.message;
      // A sub-folder comes back as an entry with `id: null`: not an object, and removing it
      // is a no-op that would find it again every round. Its files have their own listing.
      const paths = ((data ?? []) as Array<{ name: string; id?: string | null }>)
        .filter((o) => o.id !== null && !o.name.includes('/') && owns(o.name))
        .map((o) => (prefix ? `${prefix}/${o.name}` : o.name));
      if (paths.length === 0) { done = true; break; }
      const { error: rmError } = await store.remove(paths);
      if (rmError) return rmError.message;
    }
    if (!done) return 'too many objects';
  }
  return null;
}

/**
 * What `anonymise_athlete` (193) leaves behind and a self-delete must not:
 *  - `activity_streams`: the full per-second traces (lat/lng) of every run;
 *  - the text of the member's feed comments (the row stays, soft-deleted, so threads read);
 *  - the member's uploads in storage (avatar, feed photos).
 * The `athlete_activities` rows stay (gps already nulled by 193) — the anonymous numbers in club stats.
 */
export async function eraseMemberContent(db: SupabaseClient, athleteId: string): Promise<string[]> {
  const failed: string[] = [];
  const { data: acts, error: actErr } = await db.from('athlete_activities').select('id').eq('athlete_id', athleteId);
  if (actErr && !missing(actErr)) failed.push(`activities: ${actErr.message}`);
  const ids = ((acts ?? []) as Array<{ id: string }>).map((a) => a.id);
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await db.from('activity_streams').delete().in('activity_id', ids.slice(i, i + 200));
    if (error && !missing(error)) { failed.push(`activity_streams: ${error.message}`); break; }
  }

  const at = new Date().toISOString();
  const { error: c1 } = await db.from('feed_comments').update({ body: '', deleted_at: at }).eq('athlete_id', athleteId).is('deleted_at', null);
  const { error: c2 } = c1 ? { error: null } : await db.from('feed_comments').update({ body: '' }).eq('athlete_id', athleteId);
  const cErr = c1 ?? c2;
  if (cErr && !missing(cErr)) failed.push(`feed_comments: ${cErr.message}`);

  for (const { bucket, listings } of MEMBER_STORAGE) {
    const e = await removeMemberObjects(db, athleteId, bucket, listings(athleteId));
    if (e) failed.push(`storage ${bucket}: ${e}`);
  }
  return failed;
}

/**
 * `resume`: the row is already anonymised (an earlier call got that far and then failed) — skip
 * Strava and the RPC, redo every idempotent step after it. Any step that fails makes the result
 * `ok: false`: a member is never told their account is gone while their login or traces remain.
 */
export const SELF_DELETE_REASON = 'self-service: deleted in the app (api/account/delete)';

/**
 * Cut the member's Garmin connection on our side (step 6). Idempotent: a second run finds no
 * credential and nothing pending. Never throws; problems go to `failed`.
 */
export async function stopGarminSync(db: SupabaseClient, athleteId: string, failed: string[]): Promise<number> {
  const { error: credErr } = await db.from('athletes').update({ garmin_auth: null }).eq('id', athleteId);
  if (credErr && !missing(credErr)) failed.push(`garmin_auth: ${credErr.message}`);

  let cancelled = 0;
  const { data, error } = await db.from('plan_push_status')
    .update({ state: 'skipped', error_code: 'account_deleted', retry_at: null, updated_at: new Date().toISOString() })
    .eq('athlete_id', athleteId)
    .in('state', ['pending', 'backoff'])
    .select('version_id');
  if (error && !missing(error)) failed.push(`plan_push_status: ${error.message}`);
  else cancelled = ((data ?? []) as unknown[]).length;

  await dropHistoryCursor(db as never, athleteId);
  return cancelled;
}

/** The member's open deletion request(s), read BEFORE anonymise closes them (step 8 claims them). */
export async function pendingRequestIds(db: SupabaseClient, athleteId: string): Promise<string[]> {
  const { data, error } = await db.from('account_deletion_requests').select('id').eq('athlete_id', athleteId).eq('status', 'pending');
  return error ? [] : ((data ?? []) as Array<{ id: string }>).map((r) => r.id);
}

/**
 * Step 8: write the deletion to the deletion ledger. `requestIds` = the requests that were pending
 * before anonymise closed them: they get `handled_by` = the member; with none, a new `done` row is
 * inserted. Never throws.
 */
export async function auditSelfDelete(db: SupabaseClient, athleteId: string, requestIds: string[], startedAt: string): Promise<'request_closed' | 'inserted' | 'failed'> {
  const now = new Date().toISOString();
  try {
    if (requestIds.length > 0) {
      const { error } = await db.from('account_deletion_requests')
        .update({ status: 'done', handled_by: athleteId, handled_at: now })
        .in('id', requestIds)
        .eq('athlete_id', athleteId);
      return error ? 'failed' : 'request_closed';
    }
    // A retry (resume path) finds nothing pending: don't write a second ledger row.
    const { data: existing } = await db.from('account_deletion_requests').select('id').eq('athlete_id', athleteId).eq('reason', SELF_DELETE_REASON).limit(1);
    if (((existing ?? []) as unknown[]).length > 0) return 'request_closed';
    const { error } = await db.from('account_deletion_requests').insert({
      athlete_id: athleteId, reason: SELF_DELETE_REASON, status: 'done', created_at: startedAt, handled_at: now, handled_by: athleteId,
    });
    return error ? 'failed' : 'inserted';
  } catch {
    return 'failed';
  }
}

/**
 * What the member told the academy in the characterization call or the four questions. Found by the card, the only key
 * there is. The row is nothing but the answers (migration 111), so it goes; the card stays, as with the form's answers.
 */
export async function eraseCharacterization(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { data: cards, error: cardError } = await db.from('academy_candidates').select('id').eq('athlete_id', athleteId);
  if (cardError) return missing(cardError) ? null : `academy_characterizations: ${cardError.message}`;
  const ids = ((cards ?? []) as Array<{ id: string }>).map((c) => c.id);
  if (!ids.length) return null;
  const { error } = await db.from('academy_characterizations').delete().in('candidate_id', ids);
  return error && !missing(error) ? `academy_characterizations: ${error.message}` : null;
}

export async function selfDeleteAccount(db: SupabaseClient, row: SelfRow, sessionEmail: string | null, opts: { resume?: boolean; provenOnly?: boolean } = {}): Promise<SelfDeleteResult> {
  const failed: string[] = [];
  const startedAt = new Date().toISOString();
  // Staff are refused before this, but somebody who used to coach may still have trainees. While nothing has changed, so
  // they can try again. On a resume the login is gone: `softRemove` below does it, and a failure there is reported.
  const stop = opts.resume ? null : await releaseBeforeLeaving(db, { id: row.id }, row.id);
  if (stop) return { ok: false, error: stop.code, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: [stop.code] };
  const requestIds = await pendingRequestIds(db, row.id);
  // Not on a resume: this already succeeded, and a request with the same address may by now be a new one.
  const claimError = opts.resume ? null : await claimOwnRequests(db, row.id, [sessionEmail, row.email]);
  if (claimError) return { ok: false, error: claimError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: [claimError] };
  const answersError = await eraseCharacterization(db, row.id) && await eraseCharacterization(db, row.id); // asked again once
  if (answersError && !opts.resume) return { ok: false, error: answersError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: [answersError] };
  if (answersError) failed.push(answersError); // a resume has more to finish
  // On a resume this was done, and the row no longer has the birth date to tell whose a form is.
  const lookAt = async () => (opts.provenOnly ? provenAddresses(db, row.id, [sessionEmail, row.email]) : [sessionEmail, row.email]);
  const forms = opts.resume ? { forms: [], kept: [], error: undefined } : await youthFormsToErase(db, row.id, await lookAt());
  const youth = forms.error ? { failed: [forms.error], erased: 0 } : await eraseYouthData(db, row.id, forms.forms);
  if (youth.failed.length && !opts.resume) return { ok: false, error: youth.failed.join('; '), stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: youth.failed };
  failed.push(...youth.failed);
  const stravaDeauthorized = opts.resume ? null : await deauthorizeStrava(db, row);

  // Logins go FIRST, while row.email is still the real address: anonymise rewrites it, and a retry
  // after that could only find the session's address. A failure here stops before anything else changes.
  // Only addresses no OTHER row signs in with (lib/admin/logins). Their own are always theirs alone, so a
  // member can always delete themselves; staff are refused before this, so a `coaches` row is not a reason.
  const own = await ownLogins(db, row, { coachRowGoes: true, also: [sessionEmail] });
  const auth = own.error ? { deleted: 0, error: own.error } : await deleteAuthUsersByEmail(db, own.emails);
  if (auth.error) return { ok: false, error: `auth: ${auth.error}`, stravaDeauthorized, devicesRevoked: 0, authUsers: auth.deleted, failed: [`auth: ${auth.error}`], youthFormsKept: forms.kept, youthFormsErased: youth.erased };

  if (!opts.resume) {
    const { error: rpcError } = await db.rpc('anonymise_athlete', { target: row.id, admin_id: null });
    if (rpcError) return { ok: false, error: `anonymise: ${rpcError.message}`, stravaDeauthorized, devicesRevoked: 0, authUsers: 0, failed, youthFormsKept: forms.kept, youthFormsErased: youth.erased };
  }

  // Right after the anonymise, before anything that asks whether they still have a join request waiting.
  const leftovers = [...(await eraseIdentityCopies(db, row.id)).failed, ...(await eraseSignInTraces(db, [sessionEmail, row.email], [stravaLoginEmail(row.strava_athlete_id)]))];
  if (leftovers.length) console.error(`[account/delete] ${row.id}: copies left for the nightly job:`, leftovers.join('; '));

  const soft = await softRemove(db, row.id, row.id, { evenUnread: true });
  if (!soft.ok) failed.push(`softRemove: ${soft.error}`);

  failed.push(...(await eraseMemberContent(db, row.id)));

  for (const table of ['athlete_faces', 'detected_faces']) {
    const { error } = await db.from(table).delete().eq('athlete_id', row.id);
    if (error && !missing(error)) failed.push(`${table}: ${error.message}`);
  }

  let devicesRevoked = 0;
  const at = new Date().toISOString();
  const { data: devices, error: devErr } = await db.from(WATCH_TABLES.devices).select('id').eq('athlete_id', row.id).is('revoked_at', null);
  if (devErr && !missing(devErr)) failed.push(`devices: ${devErr.message}`);
  for (const d of (devices ?? []) as Array<{ id: string }>) {
    const { error: e1 } = await db.from(WATCH_TABLES.devices).update({ revoked_at: at }).eq('id', d.id);
    const { error: e2 } = await db.from(WATCH_TABLES.tokens).update({ revoked_at: at }).eq('device_id', d.id).is('revoked_at', null);
    if (e1 || e2) failed.push(`device ${d.id}: ${(e1 ?? e2)!.message}`); else devicesRevoked++;
  }

  const garminRetriesCancelled = await stopGarminSync(db, row.id, failed);

  const audit = await auditSelfDelete(db, row.id, requestIds, startedAt);
  if (audit === 'failed') failed.push('audit');

  const ok = failed.length === 0;
  return { ok, ...(ok ? {} : { error: failed.join('; ') }), stravaDeauthorized, devicesRevoked, authUsers: auth.deleted, garminRetriesCancelled, audit, failed, youthFormsKept: forms.kept, youthFormsErased: youth.erased };
}
