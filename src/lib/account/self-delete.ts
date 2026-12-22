import type { SupabaseClient } from '@supabase/supabase-js';
import { STAFF_ROLES, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isProtectedEmail } from '@/lib/constants';
import { DELETED_EMAIL } from '@/lib/account/deleted-email';
import { decrypt } from '@/lib/encryption';
import { getValidStravaToken } from '@/lib/strava/enrich';
import { stravaOAuthFetch } from '@/lib/outbound/strava-gateway';
import { readAppleSub, releaseAppleIdentity } from '@/lib/auth/apple-tokens';
import { WATCH_TABLES } from '@/lib/watch/schema';
import { dropHistoryCursor } from '@/lib/garmin/history-schedule';
import { deleteAuthUsersByEmail, softRemove, stravaLoginEmail } from '@/lib/admin/purge-athlete';

/**
 * A member deletes their own account, in the app, at once (App Store guideline 5.1.1(v)).
 * Until now `POST /api/account/delete-request` only filed a request and an admin ran
 * `anonymise_athlete()` by hand (review-2026-11-20/APPSTORE-SERVER-PLAN.md §2).
 *
 * What it does, in order — the same building blocks the admin paths already use:
 *  1. Strava is told (`oauth/deauthorize`), best effort, BEFORE the token is erased.
 *  2. `anonymise_athlete(self)` (migration 193): name, contact, avatar, provider tokens,
 *     GPS traces, feed presence and web-push subscriptions go; the run numbers stay in
 *     coach and club stats under an anonymous name. It also marks a pending request done.
 *  2b. Sign in with Apple: the stored token is queued for revocation and apple_sub erased, so the
 *     same person can join again. The route asks Apple after it has answered; Apple being down
 *     never fails a deletion (lib/auth/apple-tokens retries from the cron).
 *     Nothing in this step can fail the deletion: the login is already gone, so a 500 would strand the member.
 *  3. `softRemove` (lib/admin/purge-athlete): status 'removed', so every club-facing read
 *     drops them; tokens and push subscriptions again (idempotent).
 *  4. Face-recognition rows (athlete_faces / detected_faces) deleted.
 *  5. Native devices revoked (athlete_devices + device_tokens): no more APNs pushes and the
 *     phone's device credentials stop working.
 *  1b. eraseYouthData: u21_registrations (by address, before anonymise rewrites it), youth_health,
 *      youth_guardian_consent, youth_messages.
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
  /** Sign in with Apple: null = none on the account; 'queued' = we revoke it; 'manual' = no token stored, only the member can. */
  apple?: 'queued' | 'manual' | null;
  failed: string[];
}

/** Buckets that hold a member's own uploads, and how an object is theirs. */
export const MEMBER_STORAGE: Array<{ bucket: string; layout: 'file' | 'folder' }> = [
  { bucket: 'avatars', layout: 'file' },      // `${athleteId}.${ext}` (api/athletes/avatar)
  { bucket: 'feed-media', layout: 'folder' }, // `${athleteId}/${uuid}.${ext}` (api/feed/media)
];

/** Delete every object a member uploaded to `bucket`. Returns an error string, or null. */
async function removeMemberObjects(db: SupabaseClient, athleteId: string, bucket: string, layout: 'file' | 'folder'): Promise<string | null> {
  if (!db.storage) return 'storage client unavailable';
  const store = db.storage.from(bucket);
  for (let round = 0; round < 50; round++) {
    const { data, error } = layout === 'folder'
      ? await store.list(athleteId, { limit: 1000 })
      : await store.list('', { limit: 1000, search: athleteId });
    if (error) return error.message;
    const paths = ((data ?? []) as Array<{ name: string }>)
      .filter((o) => layout === 'folder' || o.name.startsWith(`${athleteId}.`))
      .map((o) => (layout === 'folder' ? `${athleteId}/${o.name}` : o.name));
    if (paths.length === 0) return null;
    const { error: rmError } = await store.remove(paths);
    if (rmError) return rmError.message;
  }
  return 'too many objects';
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

  for (const { bucket, layout } of MEMBER_STORAGE) {
    const e = await removeMemberObjects(db, athleteId, bucket, layout);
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

/** On a ledger row's `reason`: the account used Sign in with Apple and no token was stored. */
export const APPLE_MANUAL_NOTE = ' [apple: member must remove the app in Apple settings]';

/** Was the member already owed the "remove it in your Apple settings" answer by an earlier, retried call? */
async function appleManualNoted(db: SupabaseClient, athleteId: string): Promise<boolean> {
  const { data } = await db.from('account_deletion_requests').select('reason').eq('athlete_id', athleteId).eq('status', 'done');
  return ((data ?? []) as Array<{ reason: string | null }>).some((r) => !!r.reason?.endsWith(APPLE_MANUAL_NOTE));
}

/**
 * Step 8: write the deletion to the deletion ledger. `requestIds` = the requests that were pending
 * before anonymise closed them: they get `handled_by` = the member; with none, a new `done` row is
 * inserted. Never throws.
 */
export async function auditSelfDelete(db: SupabaseClient, athleteId: string, requestIds: string[], startedAt: string, appleManual = false): Promise<'request_closed' | 'inserted' | 'failed'> {
  const now = new Date().toISOString();
  try {
    if (requestIds.length > 0) {
      const { error } = await db.from('account_deletion_requests')
        .update({ status: 'done', handled_by: athleteId, handled_at: now })
        .in('id', requestIds)
        .eq('athlete_id', athleteId);
      if (!error && appleManual) {
        const { data } = await db.from('account_deletion_requests').select('reason').eq('id', requestIds[0]).maybeSingle();
        await db.from('account_deletion_requests').update({ reason: `${(data as { reason?: string | null } | null)?.reason ?? ''}${APPLE_MANUAL_NOTE}` }).eq('id', requestIds[0]);
      }
      return error ? 'failed' : 'request_closed';
    }
    // A retry (resume path) finds nothing pending: don't write a second ledger row.
    const { data: existing } = await db.from('account_deletion_requests').select('id').eq('athlete_id', athleteId).in('reason', [SELF_DELETE_REASON, SELF_DELETE_REASON + APPLE_MANUAL_NOTE]).limit(1);
    if (((existing ?? []) as unknown[]).length > 0) return 'request_closed';
    const { error } = await db.from('account_deletion_requests').insert({
      athlete_id: athleteId, reason: SELF_DELETE_REASON + (appleManual ? APPLE_MANUAL_NOTE : ''), status: 'done', created_at: startedAt, handled_at: now, handled_by: athleteId,
    });
    return error ? 'failed' : 'inserted';
  } catch {
    return 'failed';
  }
}

/** Youth tables keyed by athlete_id (migrations 414, 415). They cascade from athletes, but the
 *  account is anonymised, not deleted, so the cascade never fires: delete them explicitly. */
export const YOUTH_ATHLETE_TABLES = ['youth_health', 'youth_guardian_consent', 'youth_messages'] as const;

/** Escape LIKE wildcards so an address is matched literally (case-insensitively) by ilike. */
const likeLiteral = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/**
 * Youth data: the U21 registration form (migration 199 — guardian name/phone/consent, health
 * answers) has no athlete_id, so it is matched by the member's real address(es), case-insensitively.
 * Runs BEFORE anonymise rewrites row.email. A missing table (unapplied migration) is nothing to delete.
 */
export async function eraseYouthData(db: SupabaseClient, athleteId: string, emails: Array<string | null | undefined>): Promise<string[]> {
  const failed: string[] = [];
  const real = [...new Set(emails
    .filter((e): e is string => !!e && !DELETED_EMAIL.test(e) && !/@strava\.madregot\.local$/i.test(e))
    .map((e) => e.trim().toLowerCase()))];
  for (const email of real) {
    const { error } = await db.from('u21_registrations').delete().ilike('email', likeLiteral(email));
    if (error && !missing(error)) failed.push(`u21_registrations: ${error.message}`);
  }
  for (const table of YOUTH_ATHLETE_TABLES) {
    const { error } = await db.from(table).delete().eq('athlete_id', athleteId);
    if (error && !missing(error)) failed.push(`${table}: ${error.message}`);
  }
  return failed;
}

export async function selfDeleteAccount(db: SupabaseClient, row: SelfRow, sessionEmail: string | null, opts: { resume?: boolean } = {}): Promise<SelfDeleteResult> {
  const failed: string[] = [];
  const startedAt = new Date().toISOString();
  const requestIds = await pendingRequestIds(db, row.id);
  const stravaDeauthorized = opts.resume ? null : await deauthorizeStrava(db, row);

  // Logins go FIRST, while row.email is still the real address: anonymise rewrites it, and a retry
  // after that could only find the session's address. A failure here stops before anything else changes.
  const auth = await deleteAuthUsersByEmail(db, [sessionEmail, row.email, stravaLoginEmail(row.strava_athlete_id)]);
  if (auth.error) return { ok: false, error: `auth: ${auth.error}`, stravaDeauthorized, devicesRevoked: 0, authUsers: auth.deleted, failed: [`auth: ${auth.error}`] };

  failed.push(...(await eraseYouthData(db, row.id, [sessionEmail, row.email])));

  const appleSub = await readAppleSub(db, row.id); // before anonymise: from migration 460 it erases this too
  if (!opts.resume) {
    const { error: rpcError } = await db.rpc('anonymise_athlete', { target: row.id, admin_id: null });
    if (rpcError) return { ok: false, error: `anonymise: ${rpcError.message}`, stravaDeauthorized, devicesRevoked: 0, authUsers: 0, failed };
  }

  let apple: SelfDeleteResult['apple'] = null;
  if (appleSub) {
    apple = (await releaseAppleIdentity(db, appleSub)).queued ? 'queued' : 'manual';
  } else if (opts.resume && await appleManualNoted(db, row.id)) {
    apple = 'manual'; // the Apple ID is erased by now; the ledger remembers that the member has to be told
  }

  const soft = await softRemove(db, row.id);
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

  const audit = await auditSelfDelete(db, row.id, requestIds, startedAt, apple === 'manual');
  if (audit === 'failed') failed.push('audit');

  const ok = failed.length === 0;
  return { ok, ...(ok ? {} : { error: failed.join('; ') }), stravaDeauthorized, devicesRevoked, authUsers: auth.deleted, garminRetriesCancelled, audit, apple, failed };
}
