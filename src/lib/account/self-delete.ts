import type { SupabaseClient } from '@supabase/supabase-js';
import { STAFF_ROLES, type VerifiedCaller } from '@/lib/auth/self-or-staff';
import { isProtectedEmail } from '@/lib/constants';
import { decrypt } from '@/lib/encryption';
import { getValidStravaToken } from '@/lib/strava/enrich';
import { stravaOAuthFetch } from '@/lib/outbound/strava-gateway';
import { forgetOwnAppleLink } from '@/lib/account/apple-link';
import { closeChats, eraseChatMessages, type ChatEraseReport } from '@/lib/account/chat-erase';
import { selfDeleteErasesChats } from '@/lib/account/chat-switch';
import { claimOwnRequests, eraseIdentityCopies, eraseSignInTraces } from '@/lib/account/leftovers';
import { eraseEverything, erasePlacesAgain } from '@/lib/account/self-erase';
import { OUT_OF_TIME } from '@/lib/account/self-erase/steps';
import { DELETED_EMAIL, eraseYouthData, youthFormsToErase } from '@/lib/account/youth-data';
import { provenAddresses } from '@/lib/account/proven-address';
import { eraseFaces } from '@/lib/photos/erase-faces';
import { getStreamServerClient } from '@/lib/stream/server';
import { WATCH_TABLES } from '@/lib/watch/schema';
import { fetchAllRows } from '@/lib/supabase/paginate';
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
 *  02a. What they signed about their health (health_declarations). Fails → stop, the account as it was.
 *  02b. What was decided about their results, with the admins' notes (result_approvals, its log goes along). Fails → stop, the same.
 *  02c. Their session and week feedback (session_reviews: RPE, a note, answers). Fails → stop, the same.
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
 *  5b. eraseMemberContent: activity_streams traces, the laps of the runs, sleep and resting heart rate, comment text, avatar + feed uploads.
 *  0. (first, see below) The Supabase auth user(s) deleted — the session's address, the row's, the Strava one —
 *     so the refresh token dies and the next sign-in creates nobody.
 * With `everything` (the switch `self_delete_everything`, read by the route; off = exactly the list above) also:
 *  00a. eraseFaces (lib/photos/erase-faces): the face templates at Amazon, the selfie and crops, then the rows. Before the answers
 *     (01), so before anything the member needs to try again. Fails → stop: the login works, and trying again carries on.
 *     It looks again at the very end, for a face saved meanwhile; step 4 is not done, it would lose the template ids.
 *  00b. eraseChatMessages (lib/account/chat-erase): their words in every chat become "הודעה נמחקה", their name and picture at
 *     Stream go, and they are taken out of every chat. Only with SELF_DELETE_CHATS=on as well (lib/account/chat-switch).
 *     Out of time, or Stream is down → stop, as with the faces. A message refused for good never stops it: `chatsLeft`, for
 *     the staff (lib/account/chat-staff).
 *  03. (after 02) Their own pack leader rows go: the leaders of a pack are put in its chat whatever their status. Fails → stop.
 *  04. eraseEverything (lib/account/self-erase): places of the runs, health and free text, copies of the name, pictures. It needs
 *     the name that is still on the row. Not the chats: those are 00b's, behind its own lock. Fails → stop.
 *  05. A look at the clock before Strava, and one right before the login goes. Too late → stop with the login alive: every try has
 *     less left to do.
 *  2b. Always, also without `everything`: the Apple ID comes off their row and their join requests (lib/account/apple-link).
 *     Apple itself is not told.
 *     Not when the staff had removed them before: that stays as it was.
 *  3a. closeChats, with the same two locks as 00b: chat tokens, name and membership at Stream once more, now that nobody can
 *     put them back. What fails is in `chatsLeft`.
 *  4a. The places once more (erasePlacesAgain): a run can arrive before the watch and Strava are cut off.
 * Garmin has no deregistration call in this codebase; its credential is erased (2 + 3).
 * With `everything`, a step that fails after the login: the request stays open and the staff are told (the route).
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
  /** As it was when the request came in. */
  status?: string | null;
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
  /** Chat messages that held their words, per chat, how many were erased, and how many chats they were taken out of. */
  chats?: Pick<ChatEraseReport, 'found' | 'erased' | 'leftChats'>;
  /** What a chat refuses to erase, by id. The staff are told (the route). */
  chatsLeft?: string[];
  /** The audit row in account_deletion_requests: an existing request closed, or a new one. */
  audit?: 'request_closed' | 'inserted' | 'failed';
  failed: string[];
  /** With `everything`: the row has no name and the login is gone, so what is in `failed` is for the staff. */
  loginGone?: true;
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
 *  - `athlete_activities.laps`: Garmin's own rows, each with the place it started;
 *  - `athlete_wellness`: sleep and resting heart rate by day;
 *  - the text of the member's feed comments (the row stays, soft-deleted, so threads read);
 *  - the member's uploads in storage (avatar, feed photos).
 * The `athlete_activities` rows stay (gps already nulled by 193) — the anonymous numbers in club stats.
 */
export async function eraseMemberContent(db: SupabaseClient, athleteId: string): Promise<string[]> {
  const failed: string[] = [];
  // All of them: one answer holds 1,000 runs, and most of the active members have more.
  let ids: string[] = [];
  try {
    ids = (await fetchAllRows<{ id: string }>((from, to) => db.from('athlete_activities').select('id').eq('athlete_id', athleteId).order('id').range(from, to) as never)).map((a) => a.id);
  } catch (e) {
    if (!missing(e as { code?: string })) failed.push(`activities: ${(e as Error)?.message ?? 'failed'}`);
  }
  for (let i = 0; i < ids.length; i += 200) {
    const { error } = await db.from('activity_streams').delete().in('activity_id', ids.slice(i, i + 200));
    if (error && !missing(error)) { failed.push(`activity_streams: ${error.message}`); break; }
  }
  // In parts, and only runs that still hold laps: one write over years of runs could run out of time after the login is gone.
  try {
    const held = (await fetchAllRows<{ id: string }>((from, to) => db.from('athlete_activities').select('id').eq('athlete_id', athleteId).not('laps', 'is', null).order('id').range(from, to) as never)).map((a) => a.id);
    for (let i = 0; i < held.length; i += 200) {
      const { error } = await db.from('athlete_activities').update({ laps: null }).in('id', held.slice(i, i + 200)).eq('athlete_id', athleteId);
      if (error) throw error;
    }
  } catch (e) {
    if (!missing(e as { code?: string })) failed.push(`laps: ${(e as Error)?.message ?? 'failed'}`);
  }
  const { error: bodyErr } = await db.from('athlete_wellness').delete().eq('athlete_id', athleteId);
  if (bodyErr && !missing(bodyErr)) failed.push(`athlete_wellness: ${bodyErr.message}`);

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

export const SELF_DELETE_BLOCKED_REASON = 'self-service: stopped at the face data, to be finished (api/account/delete)';
/** It stopped (or, on a resume, ended) with the face data still there. */
export const facesLeft = (r: Pick<SelfDeleteResult, 'failed'>): boolean => r.failed.some((f) => f.startsWith('faces: '));

const AFTER_LOGIN = 'faces: after the login: ';
/** Only the second look failed: the login is gone and they are out of the club, so they cannot finish it themselves. */
export const facesLeftAfterLogin = (r: Pick<SelfDeleteResult, 'failed'>): boolean => r.failed.some((f) => f.startsWith(AFTER_LOGIN));

const PLACES_AGAIN = 'places after the login: ';
/** The login is gone and a later step failed: nobody can finish it from the app. Only known with `everything`. */
export const leftAfterLogin = (r: SelfDeleteResult): boolean => !!r.loginGone && r.failed.length > 0;
/** Everything was done, and only the time for the second look at the places was over. For the member the account is deleted. */
export const onlyPlacesLate = (r: SelfDeleteResult): boolean => leftAfterLogin(r) && r.failed.every((f) => f === `${PLACES_AGAIN}${OUT_OF_TIME}`);
export const SELF_DELETE_UNFINISHED_REASON = 'self-service: a last step did not finish, to be finished (api/account/delete)';

/** The deletion could not be finished now: one open request says so, until it is. false = it could not be written. */
export async function keepRequestOpen(db: SupabaseClient, athleteId: string, reason = SELF_DELETE_BLOCKED_REASON): Promise<boolean> {
  try {
    if ((await pendingRequestIds(db, athleteId)).length) return true;
    const { error } = await db.from('account_deletion_requests').insert({ athlete_id: athleteId, reason, status: 'pending' });
    return !error || error.code === '23505'; // one pending per member (193): somebody just wrote it
  } catch {
    return false;
  }
}

/** Their own request, which `anonymise_athlete` has just closed, is open again until the last step; with none, a new one. */
async function openUntilDone(db: SupabaseClient, athleteId: string, requestIds: string[]): Promise<void> {
  try {
    if (requestIds.length) {
      const { error } = await db.from('account_deletion_requests').update({ status: 'pending', reason: SELF_DELETE_UNFINISHED_REASON }).in('id', requestIds.slice(0, 1)).eq('athlete_id', athleteId);
      if (!error) return;
    }
    await keepRequestOpen(db, athleteId, SELF_DELETE_UNFINISHED_REASON);
  } catch { /* the deletion goes on without it */ }
}

/**
 * Step 8: write the deletion to the deletion ledger. `requestIds` = the requests that were pending
 * before anonymise closed them: they get `handled_by` = the member; with none, a new `done` row is
 * inserted. `own`: the reason becomes ours too, over what they wrote or "did not finish". Never throws.
 */
export async function auditSelfDelete(db: SupabaseClient, athleteId: string, requestIds: string[], startedAt: string, own = false): Promise<'request_closed' | 'inserted' | 'failed'> {
  const now = new Date().toISOString();
  try {
    if (requestIds.length > 0) {
      const { error } = await db.from('account_deletion_requests')
        .update({ status: 'done', handled_by: athleteId, handled_at: now, ...(own ? { reason: SELF_DELETE_REASON } : {}) })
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

/** What they signed about their health (migration 466): their name and the words. The person's row stays, so nothing cascades. */
export async function eraseHealthDeclarations(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { error } = await db.from('health_declarations').delete().eq('athlete_id', athleteId);
  return error && !missing(error) ? `health_declarations: ${error.message}` : null;
}

/** What was decided about their results (migration 468), with the admins' own words in its log: the log goes with the row. */
export async function eraseResultApprovals(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { error } = await db.from('result_approvals').delete().eq('athlete_id', athleteId);
  return error && !missing(error) ? `result_approvals: ${error.message}` : null;
}

/** Their feedback on sessions and weeks (migration 453): RPE, a note, answers. The person's row stays, so nothing cascades. */
export async function eraseSessionReviews(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { error } = await db.from('session_reviews').delete().eq('athlete_id', athleteId);
  return error && !missing(error) ? `session_reviews: ${error.message}` : null;
}

/** The packs they lead. Their own rows only; who leads a pack with them stays. */
export async function dropPackLeader(db: SupabaseClient, athleteId: string): Promise<string | null> {
  const { error } = await db.from('pack_leaders').delete().eq('athlete_id', athleteId);
  return error && !missing(error) ? `pack_leaders: ${error.message}` : null;
}

/** With `everything`: the time for what is at other companies, before the login goes; and no call for a face starts after the second. */
const OUTSIDE_MS = 20_000;
const SECOND_LOOK_MS = 52_000;
/** The second look at the places ends before that of the faces, so that a slow one leaves the faces their time. */
const PLACES_AGAIN_MS = 44_000;
/** With `everything`: the login goes before this or not in this request, so that the 60 s limit never falls between it and the anonymise. */
const LOGIN_BY_MS = 30_000;
const TOO_LATE = 'time: too late to go on, the next try has less to do';

export async function selfDeleteAccount(db: SupabaseClient, row: SelfRow, sessionEmail: string | null, opts: { resume?: boolean; everything?: boolean; provenOnly?: boolean } = {}): Promise<SelfDeleteResult> {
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
  const from = Date.now();
  const faces = opts.everything ? (await eraseFaces(db, row.id, { until: from + OUTSIDE_MS })).failed.map((f) => `faces: ${f}`) : [];
  if (faces.length && !opts.resume) return { ok: false, error: faces.join('; '), stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, failed: faces };
  failed.push(...faces); // on a resume the login is gone: reported, and the rest goes on
  // The faces were first: the chats get what is left of the time. A retry finds the faces gone, and has all of it.
  const budgetMs = Math.max(0, OUTSIDE_MS - (Date.now() - from));
  const chats = opts.everything && selfDeleteErasesChats() ? await eraseChatMessages(db, getStreamServerClient, row.id, { write: true, budgetMs }) : null;
  const chatsFailed = (chats?.failed ?? []).map((f) => `chats: ${f}`);
  const chatPart: Pick<SelfDeleteResult, 'chats' | 'chatsLeft'> = chats ? { chats: { found: chats.found, erased: chats.erased, leftChats: chats.leftChats }, chatsLeft: chats.left } : {};
  if (chatsFailed.length && !opts.resume) return { ok: false, error: chatsFailed.join('; '), stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: chatsFailed };
  failed.push(...chatsFailed);
  const answersError = await eraseCharacterization(db, row.id) && await eraseCharacterization(db, row.id); // asked again once
  if (answersError && !opts.resume) return { ok: false, error: answersError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: [answersError] };
  if (answersError) failed.push(answersError); // a resume has more to finish
  // On a resume this was done, and the row no longer has the birth date to tell whose a form is.
  const lookAt = async () => (opts.provenOnly ? provenAddresses(db, row.id, [sessionEmail, row.email]) : [sessionEmail, row.email]);
  const forms = opts.resume ? { forms: [], kept: [], error: undefined } : await youthFormsToErase(db, row.id, await lookAt());
  const youth = forms.error ? { failed: [forms.error], erased: 0 } : await eraseYouthData(db, row.id, forms.forms);
  if (youth.failed.length && !opts.resume) return { ok: false, error: youth.failed.join('; '), stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: youth.failed, ...(opts.everything ? { youthFormsKept: forms.kept, youthFormsErased: youth.erased } : {}) };
  failed.push(...youth.failed);
  const declarationError = await eraseHealthDeclarations(db, row.id) && await eraseHealthDeclarations(db, row.id); // asked again once
  if (declarationError && !opts.resume) return { ok: false, error: declarationError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: [declarationError], ...(opts.everything ? { youthFormsKept: forms.kept, youthFormsErased: youth.erased } : {}) };
  if (declarationError) failed.push(declarationError);
  const approvalError = await eraseResultApprovals(db, row.id) && await eraseResultApprovals(db, row.id); // asked again once
  if (approvalError && !opts.resume) return { ok: false, error: approvalError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: [approvalError], ...(opts.everything ? { youthFormsKept: forms.kept, youthFormsErased: youth.erased } : {}) };
  if (approvalError) failed.push(approvalError);
  const reviewError = await eraseSessionReviews(db, row.id) && await eraseSessionReviews(db, row.id); // asked again once
  if (reviewError && !opts.resume) return { ok: false, error: reviewError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: [reviewError], ...(opts.everything ? { youthFormsKept: forms.kept, youthFormsErased: youth.erased } : {}) };
  if (reviewError) failed.push(reviewError);
  const leaderError = opts.everything ? await dropPackLeader(db, row.id) && await dropPackLeader(db, row.id) : null; // asked again once
  if (leaderError && !opts.resume) return { ok: false, error: leaderError, stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: [leaderError], youthFormsKept: forms.kept, youthFormsErased: youth.erased };
  if (leaderError) failed.push(leaderError);
  const rest = opts.everything ? await eraseEverything(db, row.id, from + LOGIN_BY_MS) : [];
  if (rest.length && !opts.resume) return { ok: false, error: rest.join('; '), stravaDeauthorized: null, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: rest, youthFormsKept: forms.kept, youthFormsErased: youth.erased };
  failed.push(...rest);
  const tooLate = (stravaDeauthorized: boolean | null): SelfDeleteResult | null => (opts.everything && !opts.resume && Date.now() - from > LOGIN_BY_MS
    ? { ok: false, error: TOO_LATE, stravaDeauthorized, devicesRevoked: 0, authUsers: 0, ...chatPart, failed: [TOO_LATE], youthFormsKept: forms.kept, youthFormsErased: youth.erased } : null);
  const late = tooLate(null); // before Strava: an account that stays keeps its connection
  if (late) return late;
  const stravaDeauthorized = opts.resume ? null : await deauthorizeStrava(db, row);
  const slow = tooLate(stravaDeauthorized); // Strava has no time limit of its own
  if (slow) return slow;

  // Logins go FIRST, while row.email is still the real address: anonymise rewrites it, and a retry
  // after that could only find the session's address. A failure here stops before anything else changes.
  // Only addresses no OTHER row signs in with (lib/admin/logins). Their own are always theirs alone, so a
  // member can always delete themselves; staff are refused before this, so a `coaches` row is not a reason.
  const own = await ownLogins(db, row, { coachRowGoes: true, also: [sessionEmail] });
  const auth = own.error ? { deleted: 0, error: own.error } : await deleteAuthUsersByEmail(db, own.emails);
  if (auth.error) return { ok: false, error: `auth: ${auth.error}`, stravaDeauthorized, devicesRevoked: 0, authUsers: auth.deleted, ...chatPart, failed: [`auth: ${auth.error}`], youthFormsKept: forms.kept, youthFormsErased: youth.erased };

  if (!opts.resume) {
    const { error: rpcError } = await db.rpc('anonymise_athlete', { target: row.id, admin_id: null });
    if (rpcError) return { ok: false, error: `anonymise: ${rpcError.message}`, stravaDeauthorized, devicesRevoked: 0, authUsers: 0, ...chatPart, failed, youthFormsKept: forms.kept, youthFormsErased: youth.erased };
    // From here they cannot ask again, and the step above closed their request. If this process is cut off, an open one says so;
    // the last step closes it.
    if (opts.everything) await openUntilDone(db, row.id, requestIds);
  }

  // Right after the anonymise, before anything that asks whether they still have a join request waiting.
  const leftovers = [...(await eraseIdentityCopies(db, row.id)).failed, ...(await eraseSignInTraces(db, [sessionEmail, row.email], [stravaLoginEmail(row.strava_athlete_id)]))];
  if (leftovers.length) console.error(`[account/delete] ${row.id}: copies left for the nightly job:`, leftovers.join('; '));

  // The nightly job does not know this one, so with `everything` a failure here is a failed deletion: the staff are told and finish
  // it. Without it nobody is told and the login is gone, so it is only logged: the account is deleted, and Apple still says closed.
  const apple = await forgetOwnAppleLink(db, row.id, row.status);
  if (opts.everything) failed.push(...apple);
  else if (apple.length) console.error(`[account/delete] ${row.id}: the Apple link stayed:`, apple.join('; '));

  const soft = await softRemove(db, row.id, row.id, { evenUnread: true });
  if (!soft.ok) failed.push(`softRemove: ${soft.error}`);

  if (chats) chatPart.chatsLeft = await closeChats(db, getStreamServerClient, row.id, chats.left);

  failed.push(...(await eraseMemberContent(db, row.id)));
  if (opts.everything && !opts.resume) failed.push(...(await erasePlacesAgain(db, row.id, from + PLACES_AGAIN_MS)).map((f) => `${PLACES_AGAIN}${f}`));

  // Not with `everything`: these rows are the only record of the templates at Amazon (eraseFaces).
  for (const table of opts.everything ? [] : ['athlete_faces', 'detected_faces']) {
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

  if (opts.everything) {
    // A phone's name is often its owner's. Also on the ones that were signed out before.
    const { error } = await db.from(WATCH_TABLES.devices).update({ device_name: null, apns_token: null }).eq('athlete_id', row.id);
    if (error && !missing(error)) failed.push(`devices: ${error.message}`);
  }

  const garminRetriesCancelled = await stopGarminSync(db, row.id, failed);

  // Again: a face saved while all this ran (a selfie on its way, a photo being processed) goes too.
  const lateFaces = opts.everything && !faces.length ? (await eraseFaces(db, row.id, { until: from + SECOND_LOOK_MS })).failed.map((f) => `${AFTER_LOGIN}${f}`) : [];
  failed.push(...lateFaces);

  // Not `done` while something of theirs is still here: the request stays open (keepRequestOpen).
  const audit = opts.everything && failed.length ? undefined : await auditSelfDelete(db, row.id, opts.everything ? [...new Set([...requestIds, ...(await pendingRequestIds(db, row.id))])] : requestIds, startedAt, !!opts.everything);
  if (audit === 'failed') failed.push('audit');

  const ok = failed.length === 0;
  return { ok, ...(ok ? {} : { error: failed.join('; ') }), ...(opts.everything ? { loginGone: true as const } : {}), stravaDeauthorized, devicesRevoked, authUsers: auth.deleted, garminRetriesCancelled, ...chatPart, audit, failed, youthFormsKept: forms.kept, youthFormsErased: youth.erased };
}
