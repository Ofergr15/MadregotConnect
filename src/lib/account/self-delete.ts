import type { SupabaseClient } from '@supabase/supabase-js';
import { STAFF_ROLES, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isProtectedEmail } from '@/lib/constants';
import { decrypt } from '@/lib/encryption';
import { getValidStravaToken } from '@/lib/strava/enrich';
import { WATCH_TABLES } from '@/lib/watch/schema';
import { deleteAuthUsersByEmail, softRemove, stravaLoginEmail } from '@/lib/admin/purge-athlete';
import { dropHistoryCursor } from '@/lib/garmin/history-schedule';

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
 *  3. `softRemove` (lib/admin/purge-athlete): status 'removed', so every club-facing read
 *     drops them; tokens and push subscriptions again (idempotent).
 *  4. Face-recognition rows (athlete_faces / detected_faces) deleted.
 *  5. Native devices revoked (athlete_devices + device_tokens): no more APNs pushes and the
 *     phone's device credentials stop working.
 *  6. Garmin stopped (stopGarminSync): there is no Garmin deregistration call in this codebase,
 *     so the connection is cut on our side — `garmin_auth` null (2 already did; repeated so the
 *     sync's `not garmin_auth is null` gate never depends on the RPC's column loop), the plan
 *     pushes still waiting to retry (`plan_push_status` pending/backoff) closed as
 *     skipped/account_deleted, and the history walk's cursor dropped. Every Garmin cron also
 *     skips status 'removed' (3), so the member is never pulled again.
 *  7. The Supabase auth user(s) deleted — the session's address, the row's, the Strava one —
 *     so the refresh token dies and the next sign-in creates nobody.
 *  8. Audit: the deletion is written to `account_deletion_requests` (migration 193, the
 *     deletion ledger staff already read): the pending request anonymise just closed gets
 *     `handled_by` = the member, or — no request filed — a new `done` row says it was
 *     self-service. Ids and timestamps only.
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
export const DELETED_EMAIL = /^deleted\+[0-9a-f-]+@invalid$/i;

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
    const res = await fetch('https://www.strava.com/oauth/deauthorize', { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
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
}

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
    const { error } = await db.from('account_deletion_requests').insert({
      athlete_id: athleteId, reason: SELF_DELETE_REASON, status: 'done', created_at: startedAt, handled_at: now, handled_by: athleteId,
    });
    return error ? 'failed' : 'inserted';
  } catch {
    return 'failed';
  }
}

export async function selfDeleteAccount(db: SupabaseClient, row: SelfRow, sessionEmail: string | null): Promise<SelfDeleteResult> {
  const failed: string[] = [];
  const startedAt = new Date().toISOString();
  const requestIds = await pendingRequestIds(db, row.id);
  const stravaDeauthorized = await deauthorizeStrava(db, row);

  const { error: rpcError } = await db.rpc('anonymise_athlete', { target: row.id, admin_id: null });
  if (rpcError) return { ok: false, error: `anonymise: ${rpcError.message}`, stravaDeauthorized, devicesRevoked: 0, authUsers: 0, failed };

  const soft = await softRemove(db, row.id);
  if (!soft.ok) failed.push(`softRemove: ${soft.error}`);

  for (const table of ['athlete_faces', 'detected_faces']) {
    const { error } = await db.from(table).delete().eq('athlete_id', row.id);
    if (error && !missing(error)) failed.push(`${table}: ${error.message}`);
  }

  let devicesRevoked = 0;
  const at = new Date().toISOString();
  const { data: devices, error: devErr } = await db.from(WATCH_TABLES.devices).select('id').eq('athlete_id', row.id).is('revoked_at', null);
  if (devErr && !missing(devErr)) failed.push(`devices: ${devErr.message}`);
  for (const d of (devices ?? []) as Array<{ id: string }>) {
    await db.from(WATCH_TABLES.devices).update({ revoked_at: at }).eq('id', d.id);
    await db.from(WATCH_TABLES.tokens).update({ revoked_at: at }).eq('device_id', d.id).is('revoked_at', null);
    devicesRevoked++;
  }

  const garminRetriesCancelled = await stopGarminSync(db, row.id, failed);

  // row.email is the address read BEFORE anonymise rewrote it.
  const auth = await deleteAuthUsersByEmail(db, [sessionEmail, row.email, stravaLoginEmail(row.strava_athlete_id)]);
  if (auth.error) failed.push(`auth: ${auth.error}`);

  const audit = await auditSelfDelete(db, row.id, requestIds, startedAt);
  if (audit === 'failed') failed.push('audit');

  return { ok: true, stravaDeauthorized, devicesRevoked, authUsers: auth.deleted, garminRetriesCancelled, audit, failed };
}
